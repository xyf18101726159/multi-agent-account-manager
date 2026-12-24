//! AItogether 改造设置（独立于上游设置存储，避免与上游字段互相干扰）
//!
//! 核心原则（用户定）：一切自动化行为都是可选开关，默认关。
//! - 智能派活（指挥模式自动拆解任务）：默认关
//! - 按额度自动选号（群聊渠道自动路由 / 自动选号）：默认关
//! - 权限默认放行的例外名单：全局 auto_approve（上游设置）打开时，
//!   名单内的账号/站点仍需手动确认

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "mk_settings.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MkSettings {
  /// 智能派活：群聊指挥模式自动拆解任务并分派
  #[serde(default)]
  pub smart_dispatch_enabled: bool,
  /// 按额度自动选号：渠道按剩余额度自动挑账号
  #[serde(default)]
  pub auto_select_by_quota_enabled: bool,
  /// 权限默认放行例外：这些账号（uuid）不自动放行
  #[serde(default)]
  pub auto_approve_exempt_accounts: Vec<String>,
  /// 权限默认放行例外：这些站点（host）不自动放行
  #[serde(default)]
  pub auto_approve_exempt_hosts: Vec<String>,
  /// 额度预警通知（Windows 通知）
  #[serde(default = "default_true")]
  pub quota_alert_enabled: bool,
  /// 额度预警阈值（百分比，低于即提醒）
  #[serde(default = "default_threshold")]
  pub quota_alert_threshold_percent: u32,
  /// Cookie 临期提醒（提前天数，0 = 不提醒）
  #[serde(default = "default_cookie_warn_days")]
  pub cookie_expiry_warn_days: u32,
  /// 登录隔离（蓝图 §3-2）：未登录账号打开登录前必须已绑代理，默认开
  #[serde(default = "default_true")]
  pub require_proxy_before_login: bool,
}

fn default_true() -> bool {
  true
}
fn default_threshold() -> u32 {
  15
}
fn default_cookie_warn_days() -> u32 {
  3
}

impl Default for MkSettings {
  fn default() -> Self {
    Self {
      smart_dispatch_enabled: false,
      auto_select_by_quota_enabled: false,
      auto_approve_exempt_accounts: Vec::new(),
      auto_approve_exempt_hosts: Vec::new(),
      quota_alert_enabled: true,
      quota_alert_threshold_percent: 15,
      cookie_expiry_warn_days: 3,
      require_proxy_before_login: true,
    }
  }
}

pub fn load_from_dir(dir: &Path) -> MkSettings {
  let path = dir.join(SETTINGS_FILE);
  if let Ok(raw) = std::fs::read_to_string(&path) {
    if let Ok(mut s) = serde_json::from_str::<MkSettings>(&raw) {
      if s.quota_alert_threshold_percent == 0 {
        s.quota_alert_threshold_percent = 15;
      }
      return s;
    }
  }
  MkSettings::default()
}

pub fn save_to_dir(dir: &Path, settings: &MkSettings) -> Result<(), String> {
  std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
  let raw = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
  let tmp = dir.join(format!("{SETTINGS_FILE}.tmp"));
  std::fs::write(&tmp, raw).map_err(|e| format!("写入改造设置失败: {e}"))?;
  std::fs::rename(&tmp, dir.join(SETTINGS_FILE)).map_err(|e| format!("保存改造设置失败: {e}"))
}

static RUNTIME: std::sync::OnceLock<std::sync::RwLock<MkSettings>> = std::sync::OnceLock::new();

/// 刷新进程内缓存（启动时与设置更新时调用），供审批决策等热路径同步读取。
pub fn refresh_runtime(settings: &MkSettings) {
  let cell = RUNTIME.get_or_init(|| std::sync::RwLock::new(MkSettings::default()));
  if let Ok(mut guard) = cell.write() {
    *guard = settings.clone();
  }
}

pub fn runtime() -> MkSettings {
  let cell = RUNTIME.get_or_init(|| std::sync::RwLock::new(MkSettings::default()));
  cell.read().map(|g| g.clone()).unwrap_or_default()
}

/// 审批内容（作用域/摘要）命中例外站点时返回 true，表示不自动放行。
pub fn is_host_exempt(texts: &[&str]) -> bool {
  let settings = runtime();
  if settings.auto_approve_exempt_hosts.is_empty() {
    return false;
  }
  let hay: Vec<String> = texts.iter().map(|t| t.to_lowercase()).collect();
  settings
    .auto_approve_exempt_hosts
    .iter()
    .map(|h| h.trim().to_lowercase())
    .filter(|h| !h.is_empty())
    .any(|h| hay.iter().any(|t| t.contains(&h)))
}

fn app_dir(app: &AppHandle) -> Result<PathBuf, String> {
  app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))
}

#[tauri::command]
pub async fn mk_settings_get(app: AppHandle) -> Result<MkSettings, String> {
  Ok(load_from_dir(&app_dir(&app)?))
}

#[tauri::command]
pub async fn mk_settings_update(app: AppHandle, settings: MkSettings) -> Result<MkSettings, String> {
  let dir = app_dir(&app)?;
  save_to_dir(&dir, &settings)?;
  refresh_runtime(&settings);
  Ok(settings)
}
