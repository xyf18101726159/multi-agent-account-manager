//! 旁聊列表面板（改造清单第 7 项）：按账号聚合其全部 Muse 会话。
//!
//! 数据经原生协议实时拉取（/api/session/list），前端面板据此一屏展示
//! 每个账号的主聊与全部旁聊，并区分 AItogether 的功能旁聊（大脑/翻译/网关）。

use super::SessionManager;
use crate::protocol_client::ProtocolOutcome;
use crate::protocol_muse::MuseSessionSummary;
use crate::storage::AccountKey;
use std::sync::Arc;
use tauri::AppHandle;

impl SessionManager {
  pub async fn list_muse_side_chats(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
  ) -> Result<Vec<MuseSessionSummary>, String> {
    if !key.provider_id.is_muse() {
      return Err("旁聊列表目前仅支持 Muse 账号".to_string());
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
    let cookie_header = self
      .read_protocol_cookie_header_for_key(app, key)
      .await
      .map_err(|hint| hint)?;
    if cookie_header.trim().is_empty() {
      return Err("未检测到该账号的有效登录状态，请先完成登录".to_string());
    }
    let _channel_guard = self.acquire_account_protocol_channel(key).await;
    match crate::protocol_muse::list_muse_sessions(proxy_url.as_ref(), &cookie_header).await {
      ProtocolOutcome::Ok(list) => Ok(list),
      ProtocolOutcome::NeedsAuth(msg) => Err(msg),
      ProtocolOutcome::FallbackWebView(msg) => Err(msg),
      ProtocolOutcome::NeedsApproval { .. } => Err("获取会话列表时遇到未预期的审批请求".to_string()),
    }
  }
}
