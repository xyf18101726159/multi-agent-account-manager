//! 协议哨兵（改造清单第 24 项）：定时用无害的只读协议调用（拉会话列表）逐号探活，
//! 同一账号连续两轮失败才发系统通知，避免偶发网络抖动误报；通知同账号 20 小时内不重复。

use super::SessionManager;
use crate::storage::{AccountKey, AuthState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SentinelState {
  #[serde(default)]
  consecutive_failures: HashMap<String, u32>,
  #[serde(default)]
  last_notify_ms: HashMap<String, u64>,
  #[serde(default)]
  last_error: HashMap<String, String>,
  #[serde(default)]
  last_ok_ms: HashMap<String, u64>,
  #[serde(default)]
  last_check_ms: HashMap<String, u64>,
}

/// 协议健康灯（蓝图阶段二）：供舰队盘展示每号协议连接状态。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SentinelAccountStatus {
  pub uuid: String,
  /// ok | degraded | down | unknown
  pub health: String,
  pub consecutive_failures: u32,
  pub last_ok_ms: Option<u64>,
  pub last_check_ms: Option<u64>,
  pub last_error: Option<String>,
}

const NOTIFY_GAP_MS: u64 = 20 * 3600 * 1000;

fn notif_id_for(uuid: &str) -> i32 {
  let mut h: u64 = 5381;
  for b in uuid.bytes().chain(b"sentinel".iter().copied()) {
    h = h.wrapping_mul(33).wrapping_add(b as u64);
  }
  (h % 900_000_000) as i32 + 20_000
}

impl SessionManager {
  pub async fn run_sentinel_sweep(self: &Arc<Self>, app: &AppHandle) {
    let (keys, app_data_dir) = {
      let locked = self.inner.lock().await;
      (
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
          .collect::<Vec<_>>(),
        locked.app_data_dir.clone(),
      )
    };
    if keys.is_empty() {
      return;
    }
    let state_path = app_data_dir.join("mk_sentinel_state.json");
    let mut state: SentinelState = std::fs::read_to_string(&state_path)
      .ok()
      .and_then(|raw| serde_json::from_str(&raw).ok())
      .unwrap_or_default();
    let now = crate::storage::now_ms();
    for (key, alias) in keys {
      // 行为隔离（蓝图 §3-3）：逐号随机抖动，避免多号整齐划一地同时发请求
      let jitter_seed = key.uuid.bytes().fold(0u64, |acc, b| acc.wrapping_mul(31).wrapping_add(b as u64)) ^ (now / 86_400_000);
      tokio::time::sleep(std::time::Duration::from_secs(jitter_seed % 9)).await;
      match self.list_muse_side_chats(app, &key).await {
        Ok(_) => {
          state.consecutive_failures.remove(&key.uuid);
          state.last_error.remove(&key.uuid);
          state.last_ok_ms.insert(key.uuid.clone(), crate::storage::now_ms());
          state.last_check_ms.insert(key.uuid.clone(), crate::storage::now_ms());
        }
        Err(e) => {
          let count = {
            let entry = state.consecutive_failures.entry(key.uuid.clone()).or_insert(0);
            *entry += 1;
            *entry
          };
          state
            .last_error
            .insert(key.uuid.clone(), e.chars().take(120).collect::<String>());
          state.last_check_ms.insert(key.uuid.clone(), crate::storage::now_ms());
          if count >= 2 {
            let last = state.last_notify_ms.get(&key.uuid).copied().unwrap_or(0);
            if now.saturating_sub(last) >= NOTIFY_GAP_MS {
              Self::send_system_notification(
                app,
                notif_id_for(&key.uuid),
                "AItogether 协议哨兵",
                &format!("{alias} 的 Muse 协议连接连续异常，可能是平台协议变更或登录失效，请打开一键体检查看"),
              );
              state.last_notify_ms.insert(key.uuid.clone(), now);
            }
          }
        }
      }
    }
    if let Ok(raw) = serde_json::to_string(&state) {
      let _ = std::fs::write(&state_path, raw);
    }
  }

  pub async fn sentinel_status(self: &Arc<Self>) -> Vec<SentinelAccountStatus> {
    let (uuids, app_data_dir) = {
      let locked = self.inner.lock().await;
      (
        locked
          .store
          .accounts
          .iter()
          .filter(|a| a.provider_id.is_muse())
          .map(|a| a.uuid.clone())
          .collect::<Vec<_>>(),
        locked.app_data_dir.clone(),
      )
    };
    let state: SentinelState = std::fs::read_to_string(app_data_dir.join("mk_sentinel_state.json"))
      .ok()
      .and_then(|raw| serde_json::from_str(&raw).ok())
      .unwrap_or_default();
    uuids
      .into_iter()
      .map(|uuid| {
        let failures = state.consecutive_failures.get(&uuid).copied().unwrap_or(0);
        let health = if failures >= 2 {
          "down"
        } else if failures == 1 {
          "degraded"
        } else if state.last_ok_ms.contains_key(&uuid) {
          "ok"
        } else {
          "unknown"
        }
        .to_string();
        SentinelAccountStatus {
          consecutive_failures: failures,
          last_ok_ms: state.last_ok_ms.get(&uuid).copied(),
          last_check_ms: state.last_check_ms.get(&uuid).copied(),
          last_error: state.last_error.get(&uuid).cloned(),
          health,
          uuid,
        }
      })
      .collect()
  }

  pub fn start_sentinel_loop(self: &Arc<Self>, app: AppHandle) {
    let mgr = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(std::time::Duration::from_secs(120)).await;
      loop {
        mgr.run_sentinel_sweep(&app).await;
        tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
      }
    });
  }
}
