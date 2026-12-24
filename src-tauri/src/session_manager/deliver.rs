//! 交接包一键投递（改造清单第 23 项）：把交接全文经原生协议发送到目标账号的指定会话，
//! 对方会话会按交接全文末尾的约定复述确认接手。服务「今天 A 号干、明天 B 号干」的手动轮换。

use super::SessionManager;
use crate::protocol_client::ProtocolOutcome;
use crate::storage::AccountKey;
use std::sync::Arc;
use tauri::AppHandle;

impl SessionManager {
  pub async fn deliver_handover(
    self: &Arc<Self>,
    app: &AppHandle,
    package_id: &str,
    target: &AccountKey,
    target_session_id: Option<String>,
  ) -> Result<String, String> {
    if !target.provider_id.is_muse() {
      return Err("交接投递目前仅支持 Muse 账号".to_string());
    }
    let markdown = crate::handover::handover_render_markdown(app.clone(), package_id.to_string()).await?;
    let proxy_url = {
      let locked = self.inner.lock().await;
      let acc = locked
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == target.provider_id && a.uuid == target.uuid)
        .ok_or_else(|| "目标账号不存在".to_string())?;
      Self::resolve_account_effective_proxy(&locked.store, acc)
        .ok()
        .flatten()
    };
    let cookie_header = self.read_protocol_cookie_header_for_key(app, target).await?;
    if cookie_header.trim().is_empty() {
      return Err("未检测到目标账号的有效登录状态，请先完成登录".to_string());
    }
    let _channel_guard = self.acquire_account_protocol_channel(target).await;
    let _gate = super::stage::generation_gate().acquire().await.map_err(|_| "并发闸门异常".to_string())?;
    let outcome = crate::protocol_muse::send_and_stream_reply_in_session(
      proxy_url.as_ref(),
      &cookie_header,
      target_session_id.as_deref(),
      &markdown,
      &[],
      None,
      None,
      None,
    )
    .await;
    match outcome {
      ProtocolOutcome::Ok(reply) => Ok(if reply.text.trim().is_empty() {
        "对方已接收交接（无文字回复）".to_string()
      } else {
        reply.text
      }),
      ProtocolOutcome::NeedsApproval { .. } => Err(
        "目标会话弹出了审批，交接没有自动继续，请去目标账号手动确认".to_string(),
      ),
      ProtocolOutcome::NeedsAuth(msg) => Err(msg),
      ProtocolOutcome::FallbackWebView(msg) => Err(msg),
    }
  }
}
