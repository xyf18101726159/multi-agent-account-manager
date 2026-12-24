//! 舰队状态盘 + 额度日历数据源 + 一键健康体检（改造清单第 9、12、15 项）
//!
//! 全部基于本地已存数据聚合，不额外发网络请求：
//! - fleet_overview：每个账号的登录态、额度、Cookie 到期、代理概况，前端一屏总览/日历都用它
//! - health_check：逐账号体检（登录态 / Cookie / 额度 / 代理）+ 全局项（保险库 / 共享库）

use super::SessionManager;
use crate::storage::AuthState;
use serde::Serialize;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FleetAccount {
  pub provider: String,
  pub uuid: String,
  pub alias: String,
  pub auth_state: String,
  pub quota_percent: Option<u8>,
  pub quota_text: Option<String>,
  pub cookie_expires_at_ms: Option<u64>,
  pub cookie_session_only: bool,
  pub has_proxy: bool,
  pub auth_updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckItem {
  pub scope: String,
  pub name: String,
  /// ok | warn | fail
  pub status: String,
  pub detail: String,
}

impl SessionManager {
  pub async fn fleet_overview(&self) -> Result<Vec<FleetAccount>, String> {
    let locked = self.inner.lock().await;
    let out = locked
      .store
      .accounts
      .iter()
      .map(|a| FleetAccount {
        provider: a.provider_id.as_str().to_string(),
        uuid: a.uuid.clone(),
        alias: a.alias.clone(),
        auth_state: match a.auth_state {
          AuthState::Authenticated => "authenticated".to_string(),
          AuthState::LoggedOut => "logged_out".to_string(),
          AuthState::Unknown => "unknown".to_string(),
        },
        quota_percent: a.quota_percent,
        quota_text: a.quota_text.clone(),
        cookie_expires_at_ms: a.cookie_expires_at_ms,
        cookie_session_only: a.cookie_session_only,
        has_proxy: a.proxy_url.as_ref().is_some_and(|s| !s.trim().is_empty())
          || a.proxy_pool_id.as_ref().is_some_and(|s| !s.trim().is_empty()),
        auth_updated_at_ms: a.auth_updated_at_ms,
      })
      .collect();
    Ok(out)
  }

  pub async fn health_check(&self) -> Result<Vec<HealthCheckItem>, String> {
    let now = crate::storage::now_ms();
    let (accounts, app_data_dir) = {
      let locked = self.inner.lock().await;
      (locked.store.accounts.clone(), locked.app_data_dir.clone())
    };
    let mut items: Vec<HealthCheckItem> = Vec::new();
    for a in &accounts {
      let scope = format!("{} · {}", a.provider_id.as_str(), a.alias);
      // 登录态
      items.push(match a.auth_state {
        AuthState::Authenticated => HealthCheckItem {
          scope: scope.clone(),
          name: "登录态".to_string(),
          status: "ok".to_string(),
          detail: "已登录".to_string(),
        },
        AuthState::LoggedOut => HealthCheckItem {
          scope: scope.clone(),
          name: "登录态".to_string(),
          status: "fail".to_string(),
          detail: "已退出登录，需要重新登录或导入 Cookie".to_string(),
        },
        AuthState::Unknown => HealthCheckItem {
          scope: scope.clone(),
          name: "登录态".to_string(),
          status: "warn".to_string(),
          detail: "登录态未知，建议打开该账号确认".to_string(),
        },
      });
      // Cookie
      if let Some(exp) = a.cookie_expires_at_ms {
        if exp <= now {
          items.push(HealthCheckItem {
            scope: scope.clone(),
            name: "Cookie".to_string(),
            status: "fail".to_string(),
            detail: "Cookie 已过期".to_string(),
          });
        } else if exp - now < 3 * 24 * 3600 * 1000 {
          items.push(HealthCheckItem {
            scope: scope.clone(),
            name: "Cookie".to_string(),
            status: "warn".to_string(),
            detail: "Cookie 将在 3 天内过期".to_string(),
          });
        } else {
          items.push(HealthCheckItem {
            scope: scope.clone(),
            name: "Cookie".to_string(),
            status: "ok".to_string(),
            detail: "Cookie 有效".to_string(),
          });
        }
      }
      // 额度
      if let Some(p) = a.quota_percent {
        items.push(HealthCheckItem {
          scope: scope.clone(),
          name: "额度".to_string(),
          status: if p == 0 {
            "fail".to_string()
          } else if p <= 15 {
            "warn".to_string()
          } else {
            "ok".to_string()
          },
          detail: format!("剩余 {p}%"),
        });
      }
    }
    // 隔离体检（架构蓝图 V2 §3）：代理绑定 / 时区对齐 / 出口共用
    {
      let mut exit_groups: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
      for a in &accounts {
        let scope = format!("隔离 · {}", a.alias);
        let exit_key = if let Some(node) = a.proxy_pool_node_id.as_ref().filter(|s| !s.trim().is_empty()) {
          Some(format!("pool:{}", node))
        } else if let Some(url) = a.proxy_url.as_ref().filter(|s| !s.trim().is_empty()) {
          Some(format!("url:{url}"))
        } else {
          None
        };
        match &exit_key {
          None => items.push(HealthCheckItem {
            scope: scope.clone(),
            name: "代理隔离".to_string(),
            status: "warn".to_string(),
            detail: "未绑定代理，与其他账号共用本机出口 IP".to_string(),
          }),
          Some(k) => {
            exit_groups.entry(k.clone()).or_default().push(a.alias.clone());
            items.push(HealthCheckItem {
              scope: scope.clone(),
              name: "代理隔离".to_string(),
              status: "ok".to_string(),
              detail: "已绑定独立出口".to_string(),
            });
          }
        }
        if exit_key.is_some() {
          let tz_set = a.timezone.as_ref().is_some_and(|t| !t.trim().is_empty());
          items.push(HealthCheckItem {
            scope,
            name: "时区对齐".to_string(),
            status: if tz_set { "ok" } else { "warn" }.to_string(),
            detail: if tz_set {
              "已设置账号时区".to_string()
            } else {
              "已绑代理但未设账号时区，建议与出口地区对齐".to_string()
            },
          });
        }
      }
      for (k, members) in exit_groups {
        if members.len() > 1 {
          items.push(HealthCheckItem {
            scope: "隔离".to_string(),
            name: "出口共用".to_string(),
            status: "warn".to_string(),
            detail: format!("{} 共用同一出口（{k}），存在关联风险", members.join("、")),
          });
        }
      }
    }
    // 全局项
    let vault_ready = app_data_dir.join("vault.key").exists();
    items.push(HealthCheckItem {
      scope: "全局".to_string(),
      name: "凭据保险库".to_string(),
      status: if vault_ready { "ok" } else { "warn" }.to_string(),
      detail: if vault_ready {
        "已初始化".to_string()
      } else {
        "尚未初始化（首次存入凭证时自动创建）".to_string()
      },
    });
    let mk = crate::mk_settings::load_from_dir(&app_data_dir);
    items.push(HealthCheckItem {
      scope: "全局".to_string(),
      name: "自动化开关".to_string(),
      status: "ok".to_string(),
      detail: format!(
        "智能派活 {} / 按额度自动选号 {}",
        if mk.smart_dispatch_enabled { "开" } else { "关" },
        if mk.auto_select_by_quota_enabled { "开" } else { "关" }
      ),
    });
    Ok(items)
  }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct AlertState {
  #[serde(default)]
  last_alert_ms: std::collections::HashMap<String, u64>,
}

const ALERT_GAP_MS: u64 = 20 * 3600 * 1000;

fn notif_id_for(uuid: &str, kind: &str) -> i32 {
  let mut h: u64 = 5381;
  for b in uuid.bytes().chain(kind.bytes()) {
    h = h.wrapping_mul(33).wrapping_add(b as u64);
  }
  (h % 900_000_000) as i32 + 10_000
}

impl SessionManager {
  /// 额度/Cookie 预警扫描（改造清单第 11 项）：命中阈值时发系统通知，同账号同类 20 小时内不重复。
  pub async fn run_quota_alert_sweep(self: &Arc<Self>, app: &tauri::AppHandle) {
    let (accounts, app_data_dir) = {
      let locked = self.inner.lock().await;
      (locked.store.accounts.clone(), locked.app_data_dir.clone())
    };
    let mk = crate::mk_settings::load_from_dir(&app_data_dir);
    if !mk.quota_alert_enabled {
      return;
    }
    let now = crate::storage::now_ms();
    let state_path = app_data_dir.join("mk_alert_state.json");
    let mut state: AlertState = std::fs::read_to_string(&state_path)
      .ok()
      .and_then(|raw| serde_json::from_str(&raw).ok())
      .unwrap_or_default();
    let mut dirty = false;
    let mut fire = |state: &mut AlertState, key: &str, uuid: &str, kind: &str, title: String, body: String| {
      let last = state.last_alert_ms.get(key).copied().unwrap_or(0);
      if now.saturating_sub(last) >= ALERT_GAP_MS {
        Self::send_system_notification(app, notif_id_for(uuid, kind), &title, &body);
        state.last_alert_ms.insert(key.to_string(), now);
        dirty = true;
      }
    };
    for a in &accounts {
      if a.auth_state != AuthState::Authenticated {
        continue;
      }
      // 预警通知本身不发网络请求，无需抖动；抖动应用于哨兵等外发任务（见 sentinel.rs）
      if let Some(p) = a.quota_percent {
        if p <= mk.quota_alert_threshold_percent as u8 {
          fire(
            &mut state,
            &format!("{}|quota", a.uuid),
            &a.uuid,
            "quota",
            "AItogether 额度预警".to_string(),
            format!("{}（{}）剩余额度仅 {p}%，注意轮换账号", a.alias, a.provider_id.as_str()),
          );
        }
      }
      if mk.cookie_expiry_warn_days > 0 {
        if let Some(exp) = a.cookie_expires_at_ms {
          let warn_window = mk.cookie_expiry_warn_days as u64 * 24 * 3600 * 1000;
          if exp <= now {
            fire(
              &mut state,
              &format!("{}|cookie_expired", a.uuid),
              &a.uuid,
              "cookie_expired",
              "AItogether 登录过期提醒".to_string(),
              format!("{}（{}）的 Cookie 已过期，请重新登录或导入", a.alias, a.provider_id.as_str()),
            );
          } else if exp - now <= warn_window {
            fire(
              &mut state,
              &format!("{}|cookie_soon", a.uuid),
              &a.uuid,
              "cookie_soon",
              "AItogether Cookie 临期提醒".to_string(),
              format!(
                "{}（{}）的 Cookie 将在约 {} 天内过期",
                a.alias,
                a.provider_id.as_str(),
                (exp - now) / (24 * 3600 * 1000) + 1
              ),
            );
          }
        }
      }
    }
    if dirty {
      if let Ok(raw) = serde_json::to_string(&state) {
        let _ = std::fs::write(&state_path, raw);
      }
    }
  }

  pub fn start_quota_alert_loop(self: &Arc<Self>, app: tauri::AppHandle) {
    let mgr = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(std::time::Duration::from_secs(60)).await;
      loop {
        mgr.run_quota_alert_sweep(&app).await;
        tokio::time::sleep(std::time::Duration::from_secs(30 * 60)).await;
      }
    });
  }
}
