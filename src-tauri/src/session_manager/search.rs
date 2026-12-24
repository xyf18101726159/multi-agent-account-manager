//! 跨号搜索对话（改造清单第 16 项）
//!
//! 两路搜索：
//! - 本地群聊消息全文（store 内的群聊记录，离线可用）
//! - 各 Muse 账号的会话标题（经旁聊列表接口实时拉取，含主聊与旁聊，可跳转）

use super::SessionManager;
use crate::storage::{AccountKey, AuthState};
use serde::Serialize;
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
  /// group_message | session_title
  pub kind: String,
  pub title: String,
  pub snippet: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub group_id: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub message_id: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub account_uuid: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub account_alias: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub session_id: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub thread_url: Option<String>,
  pub created_at_ms: u64,
}

fn snippet_around(content: &str, keyword_lower: &str, radius: usize) -> String {
  let lower = content.to_lowercase();
  let chars: Vec<char> = content.chars().collect();
  let lower_chars: Vec<char> = lower.chars().collect();
  let kw_len = keyword_lower.chars().count();
  let mut pos: Option<usize> = None;
  if kw_len > 0 && lower_chars.len() >= kw_len {
    for i in 0..=(lower_chars.len() - kw_len) {
      if lower_chars[i..i + kw_len].iter().collect::<String>() == keyword_lower {
        pos = Some(i);
        break;
      }
    }
  }
  let center = pos.unwrap_or(0);
  let start = center.saturating_sub(radius);
  let end = (center + kw_len + radius).min(chars.len());
  let mut out: String = chars[start..end].iter().collect();
  if start > 0 {
    out = format!("…{out}");
  }
  if end < chars.len() {
    out.push('…');
  }
  out.replace('\n', " ")
}

impl SessionManager {
  pub async fn search_conversations_with_cache(
    &self,
    app: &AppHandle,
    keyword: &str,
    limit: Option<usize>,
  ) -> Result<Vec<SearchHit>, String> {
    let limit_n = limit.unwrap_or(100).min(500);
    let mut hits = self.search_conversations(keyword, limit).await?;
    let kw = keyword.trim().to_lowercase();
    if !kw.is_empty() {
      let aliases: std::collections::HashMap<String, String> = {
        let locked = self.inner.lock().await;
        locked
          .store
          .accounts
          .iter()
          .map(|a| (a.uuid.clone(), a.alias.clone()))
          .collect()
      };
      for c in crate::msg_cache::search(app, &kw, limit_n) {
        hits.push(SearchHit {
          kind: "cached_message".to_string(),
          title: aliases.get(&c.account_uuid).cloned().unwrap_or_default(),
          snippet: snippet_around(&c.text, &kw, 60),
          group_id: None,
          message_id: None,
          account_uuid: Some(c.account_uuid.clone()),
          account_alias: aliases.get(&c.account_uuid).cloned(),
          session_id: Some(c.session_id.clone()),
          thread_url: Some(crate::protocol_muse::format_muse_session_thread_url(&c.session_id)),
          created_at_ms: c.at_ms,
        });
      }
      hits.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
      hits.truncate(limit_n);
    }
    Ok(hits)
  }

  pub async fn search_conversations(
    &self,
    keyword: &str,
    limit: Option<usize>,
  ) -> Result<Vec<SearchHit>, String> {
    let kw = keyword.trim().to_lowercase();
    if kw.is_empty() {
      return Ok(Vec::new());
    }
    let limit = limit.unwrap_or(100).min(500);
    let locked = self.inner.lock().await;
    let mut hits: Vec<SearchHit> = Vec::new();
    for group in &locked.store.group_chats {
      for msg in &group.messages {
        if msg.content.to_lowercase().contains(&kw) {
          hits.push(SearchHit {
            kind: "group_message".to_string(),
            title: group.name.clone(),
            snippet: snippet_around(&msg.content, &kw, 60),
            group_id: Some(group.id.clone()),
            message_id: Some(msg.id.clone()),
            account_uuid: msg.sender.as_ref().map(|k| k.uuid.clone()),
            account_alias: Some(msg.sender_name.clone()),
            session_id: None,
            thread_url: None,
            created_at_ms: msg.created_at_ms,
          });
        }
      }
    }
    hits.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    hits.truncate(limit);
    Ok(hits)
  }

  pub async fn search_session_titles(
    self: &Arc<Self>,
    app: &AppHandle,
    keyword: &str,
  ) -> Result<Vec<SearchHit>, String> {
    let kw = keyword.trim().to_lowercase();
    if kw.is_empty() {
      return Ok(Vec::new());
    }
    let keys: Vec<(AccountKey, String)> = {
      let locked = self.inner.lock().await;
      locked
        .store
        .accounts
        .iter()
        .filter(|a| a.provider_id.is_muse() && a.auth_state == AuthState::Authenticated)
        .map(|a| {
          (
            AccountKey {
              provider_id: a.provider_id.clone(),
              uuid: a.uuid.clone(),
            },
            a.alias.clone(),
          )
        })
        .collect()
    };
    let mut hits: Vec<SearchHit> = Vec::new();
    for (key, alias) in keys {
      // 单个账号失败不影响其他账号的搜索结果
      if let Ok(sessions) = self.list_muse_side_chats(app, &key).await {
        for s in sessions {
          if s.title.to_lowercase().contains(&kw) {
            hits.push(SearchHit {
              kind: "session_title".to_string(),
              title: s.title.clone(),
              snippet: s.title.clone(),
              group_id: None,
              message_id: None,
              account_uuid: Some(key.uuid.clone()),
              account_alias: Some(alias.clone()),
              thread_url: Some(crate::protocol_muse::format_muse_session_thread_url(&s.session_id)),
              session_id: Some(s.session_id.clone()),
              created_at_ms: s.updated_at_ms.unwrap_or(0),
            });
          }
        }
      }
    }
    hits.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    Ok(hits)
  }
}
