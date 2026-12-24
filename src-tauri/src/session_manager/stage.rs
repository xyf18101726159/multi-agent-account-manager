//! 协议舞台后端（架构蓝图 V2 阶段二）：会话历史读取、会话发送、审批回传。
//! 全部走原生协议，不开 WebView；审批出现时把请求原样回传前端，由用户（或自动放行规则外的人工决定）处理。

use super::SessionManager;
use crate::protocol_client::ProtocolOutcome;
use crate::protocol_muse::MuseHistoryMessage;
use crate::storage::{AccountKey, DirectApprovalRequest};
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

/// 流式转发：协议层的 progress 通道发送的是「累计全文快照」，逐条转成 Tauri 事件推给前端，
/// 前端用最新快照替换正在生成的那条消息，实现逐段刷新。
fn spawn_progress_forwarder(
  app: &AppHandle,
  account_uuid: &str,
  session_id: Option<String>,
) -> tokio::sync::mpsc::UnboundedSender<String> {
  let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
  let app = app.clone();
  let account_uuid = account_uuid.to_string();
  tauri::async_runtime::spawn(async move {
    while let Some(text) = rx.recv().await {
      let _ = app.emit(
        "aitogether-stage-progress",
        serde_json::json!({
          "accountUuid": account_uuid,
          "sessionId": session_id,
          "text": text,
        }),
      );
    }
  });
  tx
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageSendResult {
  /// ok | needs_approval
  pub status: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub text: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub thread_url: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub approval: Option<DirectApprovalRequest>,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub media: Vec<crate::storage::GroupMediaAttachment>,
}

/// 全局并发闸门（蓝图 §8）：同时生成中的会话上限，避免多号齐冲撞满限流。
pub(crate) fn generation_gate() -> &'static tokio::sync::Semaphore {
  static GATE: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
  GATE.get_or_init(|| tokio::sync::Semaphore::new(4))
}

impl SessionManager {
  async fn stage_proxy_cookie(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
  ) -> Result<(Option<url::Url>, String), String> {
    if !key.provider_id.is_muse() {
      return Err("协议舞台目前仅支持 Muse 账号".to_string());
    }
    let proxy_url = {
      let locked = self.inner.lock().await;
      let acc = locked
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
        .ok_or_else(|| "账号不存在".to_string())?;
      Self::resolve_account_effective_proxy(&locked.store, acc)
        .ok()
        .flatten()
    };
    let cookie_header = self.read_protocol_cookie_header_for_key(app, key).await?;
    if cookie_header.trim().is_empty() {
      return Err("未检测到该账号的有效登录状态，请先完成登录".to_string());
    }
    Ok((proxy_url, cookie_header))
  }

  pub async fn stage_fetch_history(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    session_id: &str,
    limit: usize,
  ) -> Result<Vec<MuseHistoryMessage>, String> {
    let (proxy_url, cookie_header) = self.stage_proxy_cookie(app, key).await?;
    let _guard = self.acquire_account_protocol_channel(key).await;
    let mut outcome = crate::protocol_muse::fetch_muse_session_history(
      proxy_url.as_ref(),
      &cookie_header,
      session_id,
      limit,
    )
    .await;
    // 断线重连（蓝图阶段二）：瞬时失败自动重试一次
    if matches!(outcome, ProtocolOutcome::FallbackWebView(_)) {
      tokio::time::sleep(std::time::Duration::from_secs(2)).await;
      outcome = crate::protocol_muse::fetch_muse_session_history(
        proxy_url.as_ref(),
        &cookie_header,
        session_id,
        limit,
      )
      .await;
    }
    match outcome
    {
      ProtocolOutcome::Ok(list) => {
        // 写入本地加密缓存；拉取失败时回退缓存（断网可翻）
        let now = crate::storage::now_ms();
        let cached: Vec<crate::msg_cache::CachedMessage> = list
          .iter()
          .map(|m| crate::msg_cache::CachedMessage {
            account_uuid: key.uuid.clone(),
            session_id: session_id.to_string(),
            role: m.role.clone(),
            text: m.text.clone(),
            seq: m.seq,
            at_ms: now,
          })
          .collect();
        crate::msg_cache::append(app, &cached);
        Ok(list)
      }
      ProtocolOutcome::NeedsAuth(m) => Err(m),
      ProtocolOutcome::FallbackWebView(m) => {
        let cached = crate::msg_cache::load_session(app, &key.uuid, session_id);
        if cached.is_empty() {
          Err(m)
        } else {
          Ok(cached
            .into_iter()
            .map(|c| MuseHistoryMessage {
              role: c.role,
              text: c.text,
              seq: c.seq,
              message_id: None,
            })
            .collect())
        }
      }
      ProtocolOutcome::NeedsApproval { .. } => Err("读取历史时出现审批请求，已中止".to_string()),
    }
  }

  pub async fn stage_send(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    session_id: Option<String>,
    text: &str,
    attachments: &[crate::protocol_client::DirectUploadAttachment],
  ) -> Result<StageSendResult, String> {
    let (proxy_url, cookie_header) = self.stage_proxy_cookie(app, key).await?;
    let _guard = self.acquire_account_protocol_channel(key).await;
    let _gate = generation_gate().acquire().await.map_err(|_| "并发闸门异常".to_string())?;
    let progress_tx = spawn_progress_forwarder(app, &key.uuid, session_id.clone());
    let mut outcome = crate::protocol_muse::send_and_stream_reply_in_session(
      proxy_url.as_ref(),
      &cookie_header,
      session_id.as_deref(),
      text,
      attachments,
      Some(progress_tx),
      None,
      None,
    )
    .await;
    // 断线重连（蓝图阶段二）：瞬时失败自动重试一次（审批/鉴权结果不重试）
    if matches!(outcome, ProtocolOutcome::FallbackWebView(_)) {
      tokio::time::sleep(std::time::Duration::from_secs(2)).await;
      let progress_tx = spawn_progress_forwarder(app, &key.uuid, session_id.clone());
      outcome = crate::protocol_muse::send_and_stream_reply_in_session(
        proxy_url.as_ref(),
        &cookie_header,
        session_id.as_deref(),
        text,
        attachments,
        Some(progress_tx),
        None,
        None,
      )
      .await;
    }
    Ok(match outcome {
      ProtocolOutcome::Ok(reply) => {
        if let Some(sid) = &session_id {
          let now = crate::storage::now_ms();
          crate::msg_cache::append(
            app,
            &[
              crate::msg_cache::CachedMessage {
                account_uuid: key.uuid.clone(),
                session_id: sid.clone(),
                role: "user".to_string(),
                text: text.to_string(),
                seq: None,
                at_ms: now,
              },
              crate::msg_cache::CachedMessage {
                account_uuid: key.uuid.clone(),
                session_id: sid.clone(),
                role: "assistant".to_string(),
                text: reply.text.clone(),
                seq: None,
                at_ms: now,
              },
            ],
          );
        }
        StageSendResult {
          status: "ok".to_string(),
          text: Some(reply.text),
          thread_url: reply.thread_url,
          approval: None,
          media: reply.media,
        }
      }
      ProtocolOutcome::NeedsApproval { approval, .. } => StageSendResult {
        status: "needs_approval".to_string(),
        text: None,
        thread_url: None,
        approval: Some(approval),
        media: Vec::new(),
      },
      ProtocolOutcome::NeedsAuth(m) => return Err(m),
      ProtocolOutcome::FallbackWebView(m) => return Err(m),
    })
  }

  pub async fn stage_resolve_approval(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    session_id: Option<String>,
    approval: &DirectApprovalRequest,
    decision: &str,
  ) -> Result<StageSendResult, String> {
    let (proxy_url, cookie_header) = self.stage_proxy_cookie(app, key).await?;
    let _guard = self.acquire_account_protocol_channel(key).await;
    let outcome = crate::protocol_muse::resolve_approval_and_resume_in_session_with_auto_approve(
      proxy_url.as_ref(),
      &cookie_header,
      session_id.as_deref(),
      &approval.approval_id,
      decision,
      approval.message_revision,
      approval.allow_always_scope.as_deref(),
      None,
      Some(spawn_progress_forwarder(app, &key.uuid, session_id.clone())),
      None,
    )
    .await;
    Ok(match outcome {
      ProtocolOutcome::Ok(reply) => StageSendResult {
        status: "ok".to_string(),
        text: Some(reply.text),
        thread_url: reply.thread_url,
        approval: None,
        media: reply.media,
      },
      ProtocolOutcome::NeedsApproval { approval, .. } => StageSendResult {
        status: "needs_approval".to_string(),
        text: None,
        thread_url: None,
        approval: Some(approval),
        media: Vec::new(),
      },
      ProtocolOutcome::NeedsAuth(m) => return Err(m),
      ProtocolOutcome::FallbackWebView(m) => return Err(m),
    })
  }
}
