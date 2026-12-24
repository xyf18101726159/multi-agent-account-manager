//! 本地消息缓存（架构蓝图 V2 阶段二）：协议舞台读过的历史与发送的消息在本地留一份，
//! 落盘整体加密（保险库主密钥 AES-256-GCM；密钥不可用时明文，仅限开发环境）。
//! 用途：历史秒开、断网可翻、跨号全文搜索的本地语料。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const CACHE_FILE: &str = "msg_cache.json";
const MAX_TOTAL: usize = 6000;
const MAX_PER_SESSION: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMessage {
  pub account_uuid: String,
  pub session_id: String,
  pub role: String,
  pub text: String,
  pub seq: Option<i64>,
  pub at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct CacheFile {
  #[serde(default)]
  messages: Vec<CachedMessage>,
}

fn cache_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))?;
  Ok(dir.join(CACHE_FILE))
}

fn load(app: &AppHandle) -> CacheFile {
  let Ok(path) = cache_path(app) else {
    return CacheFile::default();
  };
  let Ok(raw) = std::fs::read_to_string(&path) else {
    return CacheFile::default();
  };
  let trimmed = raw.trim();
  if let Some(rest) = trimmed.strip_prefix("enc:v1:") {
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    if let Ok(key) = crate::vault::master_key_for_dir(&dir) {
      if let Ok(Some(json)) = crate::vault::decrypt_text(&key, &format!("enc:v1:{rest}")) {
        return serde_json::from_str(&json).unwrap_or_default();
      }
    }
    return CacheFile::default();
  }
  serde_json::from_str(trimmed).unwrap_or_default()
}

fn save(app: &AppHandle, file: &CacheFile) {
  let Ok(path) = cache_path(app) else { return };
  let Ok(json) = serde_json::to_string(file) else {
    return;
  };
  let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
  let content = match crate::vault::master_key_for_dir(&dir) {
    Ok(key) => crate::vault::encrypt_text(&key, &json).unwrap_or(json.clone()),
    Err(_) => json,
  };
  let _ = std::fs::write(&path, content);
}

pub fn append(app: &AppHandle, msgs: &[CachedMessage]) {
  if msgs.is_empty() {
    return;
  }
  let mut file = load(app);
  for m in msgs {
    let dup = file.messages.iter().any(|x| {
      x.account_uuid == m.account_uuid
        && x.session_id == m.session_id
        && x.seq.is_some()
        && x.seq == m.seq
        && x.role == m.role
    });
    if !dup {
      file.messages.push(m.clone());
    }
  }
  // 每会话保留最近 MAX_PER_SESSION 条
  let mut counts: std::collections::HashMap<(String, String), usize> = std::collections::HashMap::new();
  let mut kept: Vec<CachedMessage> = Vec::new();
  for m in file.messages.iter().rev() {
    let key = (m.account_uuid.clone(), m.session_id.clone());
    let c = counts.entry(key).or_insert(0);
    if *c < MAX_PER_SESSION {
      *c += 1;
      kept.push(m.clone());
    }
  }
  kept.reverse();
  if kept.len() > MAX_TOTAL {
    kept.drain(0..kept.len() - MAX_TOTAL);
  }
  file.messages = kept;
  save(app, &file);
}

pub fn load_session(app: &AppHandle, account_uuid: &str, session_id: &str) -> Vec<CachedMessage> {
  load(app)
    .messages
    .into_iter()
    .filter(|m| m.account_uuid == account_uuid && m.session_id == session_id)
    .collect()
}

pub fn search(app: &AppHandle, keyword_lower: &str, limit: usize) -> Vec<CachedMessage> {
  let mut hits: Vec<CachedMessage> = load(app)
    .messages
    .into_iter()
    .filter(|m| m.text.to_lowercase().contains(keyword_lower))
    .collect();
  hits.sort_by(|a, b| b.at_ms.cmp(&a.at_ms));
  hits.truncate(limit);
  hits
}
