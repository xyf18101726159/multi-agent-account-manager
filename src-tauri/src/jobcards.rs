//! 岗位卡（改造清单第 13 项）：身份绑在「旁聊」上，不绑账号。
//!
//! 同一个账号可以身兼数职（例如一个号既操作 WorldQuant Brain 又写小说），
//! 每个旁聊一张卡：角色规矩 + 进度备忘。打开旁聊时前端自动套用对应岗位卡。
//! 卡的 AI 起草（读旁聊历史生成）随前端批次接入，本模块负责存储与模板。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const CARDS_FILE: &str = "job_cards.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobCard {
  pub account_uuid: String,
  pub session_id: String,
  /// 绑定时的会话标题快照（会话改名后用于对照）
  #[serde(default)]
  pub session_title: String,
  /// 岗位名，如「WorldQuant Brain 操作手」「长篇小说作者」
  pub role_name: String,
  /// 角色规矩（Markdown）：这个岗位怎么做事、有什么禁区
  #[serde(default)]
  pub rules: String,
  /// 进度备忘：一两行，随干随更新
  #[serde(default)]
  pub progress_memo: String,
  pub created_at_ms: u64,
  pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobCardTemplate {
  pub id: String,
  pub role_name: String,
  pub rules: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct JobCardsFile {
  #[serde(default)]
  cards: Vec<JobCard>,
}

fn cards_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))?;
  std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
  Ok(dir.join(CARDS_FILE))
}

fn load_cards(app: &AppHandle) -> Result<JobCardsFile, String> {
  let path = cards_path(app)?;
  if !path.exists() {
    return Ok(JobCardsFile::default());
  }
  let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取岗位卡失败: {e}"))?;
  serde_json::from_str(&raw).map_err(|_| "岗位卡文件格式损坏".to_string())
}

fn save_cards(app: &AppHandle, file: &JobCardsFile) -> Result<(), String> {
  let path = cards_path(app)?;
  let raw = serde_json::to_string_pretty(file).map_err(|e| e.to_string())?;
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, raw).map_err(|e| format!("写入岗位卡失败: {e}"))?;
  std::fs::rename(&tmp, &path).map_err(|e| format!("保存岗位卡失败: {e}"))
}

#[tauri::command]
pub async fn job_card_get(
  app: AppHandle,
  account_uuid: String,
  session_id: String,
) -> Result<Option<JobCard>, String> {
  let file = load_cards(&app)?;
  Ok(file
    .cards
    .into_iter()
    .find(|c| c.account_uuid == account_uuid && c.session_id == session_id))
}

#[tauri::command]
pub async fn job_card_list(app: AppHandle) -> Result<Vec<JobCard>, String> {
  Ok(load_cards(&app)?.cards)
}

#[tauri::command]
pub async fn job_card_put(
  app: AppHandle,
  account_uuid: String,
  session_id: String,
  session_title: Option<String>,
  role_name: String,
  rules: Option<String>,
  progress_memo: Option<String>,
) -> Result<JobCard, String> {
  let mut file = load_cards(&app)?;
  let now = crate::storage::now_ms();
  if let Some(card) = file
    .cards
    .iter_mut()
    .find(|c| c.account_uuid == account_uuid && c.session_id == session_id)
  {
    card.role_name = role_name;
    if let Some(t) = session_title {
      card.session_title = t;
    }
    card.rules = rules.unwrap_or_default();
    card.progress_memo = progress_memo.unwrap_or_default();
    card.updated_at_ms = now;
    let out = card.clone();
    save_cards(&app, &file)?;
    Ok(out)
  } else {
    let card = JobCard {
      account_uuid,
      session_id,
      session_title: session_title.unwrap_or_default(),
      role_name,
      rules: rules.unwrap_or_default(),
      progress_memo: progress_memo.unwrap_or_default(),
      created_at_ms: now,
      updated_at_ms: now,
    };
    file.cards.push(card.clone());
    save_cards(&app, &file)?;
    Ok(card)
  }
}

#[tauri::command]
pub async fn job_card_delete(
  app: AppHandle,
  account_uuid: String,
  session_id: String,
) -> Result<(), String> {
  let mut file = load_cards(&app)?;
  let before = file.cards.len();
  file
    .cards
    .retain(|c| !(c.account_uuid == account_uuid && c.session_id == session_id));
  if file.cards.len() == before {
    return Err("岗位卡不存在".to_string());
  }
  save_cards(&app, &file)
}

#[tauri::command]
pub async fn job_card_templates() -> Result<Vec<JobCardTemplate>, String> {
  Ok(vec![
    JobCardTemplate {
      id: "quant".to_string(),
      role_name: "量化研究员".to_string(),
      rules: "围绕因子研究与回测工作：先讲假设再跑数据；结论必须附回测指标（Sharpe、收益、回撤、换手）；不确定的字段定义先查文档，不猜。".to_string(),
    },
    JobCardTemplate {
      id: "novelist".to_string(),
      role_name: "长篇小说作者".to_string(),
      rules: "严格遵循设定集与人物小传；每章先列大纲再写正文；保持既定文风与人称；新增设定先登记到设定集再使用，不吃书。".to_string(),
    },
    JobCardTemplate {
      id: "coder".to_string(),
      role_name: "代码工程师".to_string(),
      rules: "先读现有代码风格再动手；改动最小化并说明影响面；提交前跑通构建与测试；不擅自改接口与数据结构。".to_string(),
    },
    JobCardTemplate {
      id: "assistant".to_string(),
      role_name: "通用助理".to_string(),
      rules: "先给结论再给细节；不确定的信息标注待核实；涉及对外发送的内容先给草稿确认。".to_string(),
    },
  ])
}
