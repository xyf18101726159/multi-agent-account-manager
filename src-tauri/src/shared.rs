//! AItogether 全局共享库（改造清单第 20 项，非敏感部分）
//!
//! 存一次、全账号共用：快捷链接、知识/素材文件（复制进应用数据目录统一保管）。
//! 敏感内容（网站与云服务凭证、API 密钥、TOTP、GitHub 身份）不在这里，
//! 一律存凭据保险库（vault.rs），本模块只管非敏感资源。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const LIB_FILE: &str = "shared_library.json";
const FILES_DIR: &str = "library_files";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedLink {
  pub id: String,
  pub title: String,
  pub url: String,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedFileMeta {
  pub id: String,
  pub title: String,
  /// 应用数据目录内的存储文件名
  pub stored_name: String,
  pub size_bytes: u64,
  #[serde(default)]
  pub tags: Vec<String>,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SharedLibrary {
  #[serde(default)]
  links: Vec<SharedLink>,
  #[serde(default)]
  files: Vec<SharedFileMeta>,
}

fn lib_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))?;
  std::fs::create_dir_all(dir.join(FILES_DIR)).map_err(|e| format!("创建共享库目录失败: {e}"))?;
  Ok(dir)
}

fn load_lib(dir: &PathBuf) -> Result<SharedLibrary, String> {
  let path = dir.join(LIB_FILE);
  if !path.exists() {
    return Ok(SharedLibrary::default());
  }
  let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取共享库失败: {e}"))?;
  serde_json::from_str(&raw).map_err(|_| "共享库文件格式损坏".to_string())
}

fn save_lib(dir: &PathBuf, lib: &SharedLibrary) -> Result<(), String> {
  let raw = serde_json::to_string_pretty(lib).map_err(|e| e.to_string())?;
  let tmp = dir.join(format!("{LIB_FILE}.tmp"));
  std::fs::write(&tmp, raw).map_err(|e| format!("写入共享库失败: {e}"))?;
  std::fs::rename(&tmp, dir.join(LIB_FILE)).map_err(|e| format!("保存共享库失败: {e}"))
}

fn new_id(prefix: &str) -> String {
  use rand::RngCore;
  let mut b = [0u8; 10];
  rand::rngs::OsRng.fill_bytes(&mut b);
  let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
  format!("{prefix}_{hex}")
}

#[tauri::command]
pub async fn shared_list_links(app: AppHandle) -> Result<Vec<SharedLink>, String> {
  let dir = lib_dir(&app)?;
  Ok(load_lib(&dir)?.links)
}

#[tauri::command]
pub async fn shared_add_link(
  app: AppHandle,
  title: String,
  url: String,
) -> Result<SharedLink, String> {
  let dir = lib_dir(&app)?;
  let mut lib = load_lib(&dir)?;
  let link = SharedLink {
    id: new_id("lnk"),
    title,
    url,
    created_at_ms: crate::storage::now_ms(),
  };
  lib.links.push(link.clone());
  save_lib(&dir, &lib)?;
  Ok(link)
}

#[tauri::command]
pub async fn shared_delete_link(app: AppHandle, id: String) -> Result<(), String> {
  let dir = lib_dir(&app)?;
  let mut lib = load_lib(&dir)?;
  let before = lib.links.len();
  lib.links.retain(|l| l.id != id);
  if lib.links.len() == before {
    return Err("链接不存在".to_string());
  }
  save_lib(&dir, &lib)
}

#[tauri::command]
pub async fn shared_list_files(app: AppHandle) -> Result<Vec<SharedFileMeta>, String> {
  let dir = lib_dir(&app)?;
  Ok(load_lib(&dir)?.files)
}

/// 把一个本地文件复制进共享库保管，返回元数据。任何账号的会话都可取用。
#[tauri::command]
pub async fn shared_add_file(
  app: AppHandle,
  source_path: String,
  title: Option<String>,
  tags: Option<Vec<String>>,
) -> Result<SharedFileMeta, String> {
  let dir = lib_dir(&app)?;
  let src = PathBuf::from(&source_path);
  if !src.is_file() {
    return Err("源文件不存在".to_string());
  }
  let ext = src
    .extension()
    .map(|e| format!(".{}", e.to_string_lossy()))
    .unwrap_or_default();
  let id = new_id("fil");
  let stored_name = format!("{id}{ext}");
  let dest = dir.join(FILES_DIR).join(&stored_name);
  let size_bytes = std::fs::copy(&src, &dest).map_err(|e| format!("复制文件失败: {e}"))?;
  let fallback_title = src
    .file_name()
    .map(|n| n.to_string_lossy().to_string())
    .unwrap_or_else(|| "未命名文件".to_string());
  let meta = SharedFileMeta {
    id,
    title: title.filter(|t| !t.trim().is_empty()).unwrap_or(fallback_title),
    stored_name,
    size_bytes,
    tags: tags.unwrap_or_default(),
    created_at_ms: crate::storage::now_ms(),
  };
  let mut lib = load_lib(&dir)?;
  lib.files.push(meta.clone());
  save_lib(&dir, &lib)?;
  Ok(meta)
}

#[tauri::command]
pub async fn shared_delete_file(app: AppHandle, id: String) -> Result<(), String> {
  let dir = lib_dir(&app)?;
  let mut lib = load_lib(&dir)?;
  let pos = lib
    .files
    .iter()
    .position(|f| f.id == id)
    .ok_or_else(|| "文件不存在".to_string())?;
  let meta = lib.files.remove(pos);
  let _ = std::fs::remove_file(dir.join(FILES_DIR).join(&meta.stored_name));
  save_lib(&dir, &lib)
}

/// 返回共享库文件的绝对路径，供前端打开或作为附件发送。
#[tauri::command]
pub async fn shared_file_path(app: AppHandle, id: String) -> Result<String, String> {
  let dir = lib_dir(&app)?;
  let lib = load_lib(&dir)?;
  let meta = lib
    .files
    .iter()
    .find(|f| f.id == id)
    .ok_or_else(|| "文件不存在".to_string())?;
  Ok(dir
    .join(FILES_DIR)
    .join(&meta.stored_name)
    .to_string_lossy()
    .to_string())
}
