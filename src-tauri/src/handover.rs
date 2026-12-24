//! 任务交接包（改造清单第 14 项）：把一个会话的上下文与产出打包，
//! 让另一个账号打开就能无缝续干——服务「今天 A 号干、明天 B 号干」的手动轮换。
//!
//! 包内容：岗位与背景、进展摘要、关键结论/产出、下一步清单。
//! 可渲染为 Markdown 全文，粘贴到目标会话即可完成交接。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const PACKS_FILE: &str = "handover_packages.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoverPackage {
  pub id: String,
  pub title: String,
  pub from_account_uuid: String,
  #[serde(default)]
  pub from_session_id: String,
  #[serde(default)]
  pub from_session_title: String,
  /// 岗位卡角色名快照（如有）
  #[serde(default)]
  pub role_name: String,
  /// 背景与目标
  #[serde(default)]
  pub background: String,
  /// 进展摘要
  #[serde(default)]
  pub progress: String,
  /// 关键产出（每行一条，或整段文本）
  #[serde(default)]
  pub outputs: String,
  /// 下一步清单
  #[serde(default)]
  pub next_steps: String,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PacksFile {
  #[serde(default)]
  packs: Vec<HandoverPackage>,
}

fn packs_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))?;
  std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
  Ok(dir.join(PACKS_FILE))
}

fn load_packs(app: &AppHandle) -> Result<PacksFile, String> {
  let path = packs_path(app)?;
  if !path.exists() {
    return Ok(PacksFile::default());
  }
  let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取交接包失败: {e}"))?;
  serde_json::from_str(&raw).map_err(|_| "交接包文件格式损坏".to_string())
}

fn save_packs(app: &AppHandle, file: &PacksFile) -> Result<(), String> {
  let path = packs_path(app)?;
  let raw = serde_json::to_string_pretty(file).map_err(|e| e.to_string())?;
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, raw).map_err(|e| format!("写入交接包失败: {e}"))?;
  std::fs::rename(&tmp, &path).map_err(|e| format!("保存交接包失败: {e}"))
}

fn new_id() -> String {
  use rand::RngCore;
  let mut b = [0u8; 10];
  rand::rngs::OsRng.fill_bytes(&mut b);
  let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
  format!("hov_{hex}")
}

#[tauri::command]
pub async fn handover_list(app: AppHandle) -> Result<Vec<HandoverPackage>, String> {
  Ok(load_packs(&app)?.packs)
}

#[tauri::command]
pub async fn handover_create(
  app: AppHandle,
  title: String,
  from_account_uuid: String,
  from_session_id: Option<String>,
  from_session_title: Option<String>,
  role_name: Option<String>,
  background: Option<String>,
  progress: Option<String>,
  outputs: Option<String>,
  next_steps: Option<String>,
) -> Result<HandoverPackage, String> {
  let pack = HandoverPackage {
    id: new_id(),
    title,
    from_account_uuid,
    from_session_id: from_session_id.unwrap_or_default(),
    from_session_title: from_session_title.unwrap_or_default(),
    role_name: role_name.unwrap_or_default(),
    background: background.unwrap_or_default(),
    progress: progress.unwrap_or_default(),
    outputs: outputs.unwrap_or_default(),
    next_steps: next_steps.unwrap_or_default(),
    created_at_ms: crate::storage::now_ms(),
  };
  let mut file = load_packs(&app)?;
  file.packs.push(pack.clone());
  save_packs(&app, &file)?;
  Ok(pack)
}

#[tauri::command]
pub async fn handover_delete(app: AppHandle, id: String) -> Result<(), String> {
  let mut file = load_packs(&app)?;
  let before = file.packs.len();
  file.packs.retain(|p| p.id != id);
  if file.packs.len() == before {
    return Err("交接包不存在".to_string());
  }
  save_packs(&app, &file)
}

/// 渲染成交接用的 Markdown 全文：粘贴到目标会话开头即可续干。
#[tauri::command]
pub async fn handover_render_markdown(app: AppHandle, id: String) -> Result<String, String> {
  let file = load_packs(&app)?;
  let p = file
    .packs
    .iter()
    .find(|p| p.id == id)
    .ok_or_else(|| "交接包不存在".to_string())?;
  let mut md = String::new();
  md.push_str(&format!("# 任务交接：{}\n\n", p.title));
  if !p.role_name.trim().is_empty() {
    md.push_str(&format!("岗位：{}\n\n", p.role_name.trim()));
  }
  if !p.background.trim().is_empty() {
    md.push_str(&format!("## 背景与目标\n\n{}\n\n", p.background.trim()));
  }
  if !p.progress.trim().is_empty() {
    md.push_str(&format!("## 已完成进展\n\n{}\n\n", p.progress.trim()));
  }
  if !p.outputs.trim().is_empty() {
    md.push_str(&format!("## 关键产出\n\n{}\n\n", p.outputs.trim()));
  }
  if !p.next_steps.trim().is_empty() {
    md.push_str(&format!("## 下一步\n\n{}\n\n", p.next_steps.trim()));
  }
  md.push_str("请基于以上交接内容继续工作，先复述你对现状与下一步的理解，再开始执行。\n");
  Ok(md)
}
