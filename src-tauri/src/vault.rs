//! AItogether 凭据保险库
//!
//! 条目元数据明文保存在 vault.json，secret 字段一律 AES-256-GCM 加密后落盘。
//! 主密钥随机生成并受平台保护：Windows 用 DPAPI；其他平台用口令
//! （环境变量 AITOGETHER_VAULT_PASSWORD）经 PBKDF2 派生后包裹。
//! 共享库（改造清单第 20 项）的全部敏感内容都应经本模块存储。

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use pbkdf2::pbkdf2_hmac;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::path::PathBuf;
use std::sync::{Mutex as StdMutex, OnceLock};
use tauri::{AppHandle, Manager};

const WRAP_PBKDF2_ITERATIONS: u32 = 120_000;
const VAULT_FILE: &str = "vault.json";
const KEY_FILE: &str = "vault.key";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntryMeta {
  pub id: String,
  /// website | api_key | totp | ssh_key | cloud | other
  pub kind: String,
  pub label: String,
  #[serde(default)]
  pub site: String,
  #[serde(default)]
  pub username: String,
  #[serde(default)]
  pub notes: String,
  pub created_at_ms: u64,
  pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredEntry {
  #[serde(flatten)]
  meta: VaultEntryMeta,
  secret_cipher: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct VaultFile {
  #[serde(default)]
  version: u32,
  #[serde(default)]
  entries: Vec<StoredEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KeyFile {
  version: u32,
  /// 口令包裹时存在；DPAPI 包裹时为空
  salt_b64: Option<String>,
  wrapped_b64: String,
}

static MASTER_KEY: OnceLock<StdMutex<Option<[u8; 32]>>> = OnceLock::new();

fn vault_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法定位数据目录: {e}"))?;
  std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
  Ok(dir)
}

fn encrypt_bytes(key: &[u8; 32], plaintext: &[u8]) -> Result<String, String> {
  let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "初始化加密器失败".to_string())?;
  let mut nonce_bytes = [0u8; 12];
  OsRng.fill_bytes(&mut nonce_bytes);
  let nonce = Nonce::from_slice(&nonce_bytes);
  let ct = cipher
    .encrypt(nonce, plaintext)
    .map_err(|_| "加密失败".to_string())?;
  let mut out = nonce_bytes.to_vec();
  out.extend_from_slice(&ct);
  Ok(B64.encode(out))
}

fn decrypt_bytes(key: &[u8; 32], encoded: &str) -> Result<Vec<u8>, String> {
  let raw = B64.decode(encoded.trim()).map_err(|_| "密文格式损坏".to_string())?;
  if raw.len() <= 12 {
    return Err("密文长度异常".to_string());
  }
  let (nonce_bytes, ct) = raw.split_at(12);
  let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "初始化加密器失败".to_string())?;
  cipher
    .decrypt(Nonce::from_slice(nonce_bytes), ct)
    .map_err(|_| "解密失败（密钥不匹配或数据损坏）".to_string())
}

/// 账号存储字段加密格式：enc:v1:<base64(nonce|ciphertext)>
pub fn encrypt_text(key: &[u8; 32], text: &str) -> Result<String, String> {
  Ok(format!("enc:v1:{}", encrypt_bytes(key, text.as_bytes())?))
}

/// 返回 Ok(Some(明文)) 表示已解密；Ok(None) 表示该值不是密文（明文旧数据）；Err 表示密文损坏/密钥不符。
pub fn decrypt_text(key: &[u8; 32], value: &str) -> Result<Option<String>, String> {
  let Some(rest) = value.strip_prefix("enc:v1:") else {
    return Ok(None);
  };
  let bytes = decrypt_bytes(key, rest)?;
  String::from_utf8(bytes).map(Some).map_err(|_| "密文内容损坏".to_string())
}

#[cfg(windows)]
mod dpapi {
  use windows_sys::Win32::Foundation::LocalFree;
  use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
  };

  fn run(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    let in_blob = CRYPT_INTEGER_BLOB {
      cbData: data.len() as u32,
      pbData: data.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
      cbData: 0,
      pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
      if protect {
        CryptProtectData(
          &in_blob,
          std::ptr::null(),
          std::ptr::null_mut(),
          std::ptr::null_mut(),
          std::ptr::null_mut(),
          CRYPTPROTECT_UI_FORBIDDEN,
          &mut out_blob,
        )
      } else {
        CryptUnprotectData(
          &in_blob,
          std::ptr::null_mut(),
          std::ptr::null_mut(),
          std::ptr::null_mut(),
          std::ptr::null_mut(),
          CRYPTPROTECT_UI_FORBIDDEN,
          &mut out_blob,
        )
      }
    };
    if ok == 0 {
      return Err("DPAPI 操作失败".to_string());
    }
    let out = unsafe {
      std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec()
    };
    unsafe {
      let _ = LocalFree(out_blob.pbData as _);
    }
    Ok(out)
  }

  pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    run(data, true)
  }

  pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    run(data, false)
  }
}

fn wrap_master_key(key: &[u8; 32]) -> Result<KeyFile, String> {
  #[cfg(windows)]
  {
    let wrapped = dpapi::protect(key)?;
    return Ok(KeyFile {
      version: 1,
      salt_b64: None,
      wrapped_b64: B64.encode(wrapped),
    });
  }
  #[cfg(not(windows))]
  {
    let pass = std::env::var("AITOGETHER_VAULT_PASSWORD")
      .map_err(|_| "未设置 AITOGETHER_VAULT_PASSWORD，无法初始化保险库".to_string())?;
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let mut wrap_key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(pass.as_bytes(), &salt, WRAP_PBKDF2_ITERATIONS, &mut wrap_key);
    let wrapped = encrypt_bytes(&wrap_key, key)?;
    Ok(KeyFile {
      version: 1,
      salt_b64: Some(B64.encode(salt)),
      wrapped_b64: wrapped,
    })
  }
}

fn unwrap_master_key(file: &KeyFile) -> Result<[u8; 32], String> {
  #[cfg(windows)]
  {
    let raw = B64
      .decode(file.wrapped_b64.trim())
      .map_err(|_| "密钥文件损坏".to_string())?;
    let plain = dpapi::unprotect(&raw)?;
    return plain
      .try_into()
      .map_err(|_| "主密钥长度异常".to_string());
  }
  #[cfg(not(windows))]
  {
    let pass = std::env::var("AITOGETHER_VAULT_PASSWORD")
      .map_err(|_| "未设置 AITOGETHER_VAULT_PASSWORD，无法解锁保险库".to_string())?;
    let salt = B64
      .decode(file.salt_b64.as_deref().unwrap_or(""))
      .map_err(|_| "密钥文件损坏".to_string())?;
    let mut wrap_key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(pass.as_bytes(), &salt, WRAP_PBKDF2_ITERATIONS, &mut wrap_key);
    let plain = decrypt_bytes(&wrap_key, &file.wrapped_b64)?;
    return plain
      .try_into()
      .map_err(|_| "主密钥长度异常（口令可能不正确）".to_string());
  }
}

fn master_key(app: &AppHandle) -> Result<[u8; 32], String> {
  master_key_for_dir(&vault_dir(app)?)
}

/// 按目录取主密钥（供账号存储加密等无 AppHandle 的场景复用同一主密钥）。
pub fn master_key_for_dir(dir: &std::path::Path) -> Result<[u8; 32], String> {
  let cell = MASTER_KEY.get_or_init(|| StdMutex::new(None));
  if let Some(k) = *cell.lock().map_err(|_| "保险库锁定状态异常")? {
    return Ok(k);
  }
  let key_path = dir.join(KEY_FILE);
  let key = if key_path.exists() {
    let raw = std::fs::read_to_string(&key_path).map_err(|e| format!("读取密钥文件失败: {e}"))?;
    let file: KeyFile = serde_json::from_str(&raw).map_err(|_| "密钥文件格式损坏".to_string())?;
    unwrap_master_key(&file)?
  } else {
    let mut k = [0u8; 32];
    OsRng.fill_bytes(&mut k);
    let wrapped = wrap_master_key(&k)?;
    let raw = serde_json::to_string(&wrapped).map_err(|e| e.to_string())?;
    std::fs::write(&key_path, raw).map_err(|e| format!("写入密钥文件失败: {e}"))?;
    k
  };
  *cell.lock().map_err(|_| "保险库锁定状态异常")? = Some(key);
  Ok(key)
}

fn load_vault(dir: &PathBuf) -> Result<VaultFile, String> {
  let path = dir.join(VAULT_FILE);
  if !path.exists() {
    return Ok(VaultFile::default());
  }
  let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取保险库失败: {e}"))?;
  serde_json::from_str(&raw).map_err(|_| "保险库文件格式损坏".to_string())
}

fn save_vault(dir: &PathBuf, vault: &VaultFile) -> Result<(), String> {
  let raw = serde_json::to_string_pretty(vault).map_err(|e| e.to_string())?;
  let tmp = dir.join(format!("{VAULT_FILE}.tmp"));
  std::fs::write(&tmp, raw).map_err(|e| format!("写入保险库失败: {e}"))?;
  std::fs::rename(&tmp, dir.join(VAULT_FILE)).map_err(|e| format!("保存保险库失败: {e}"))
}

fn new_entry_id() -> String {
  let mut b = [0u8; 12];
  OsRng.fill_bytes(&mut b);
  let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
  format!("vlt_{hex}")
}

#[tauri::command]
pub async fn vault_list_entries(app: AppHandle) -> Result<Vec<VaultEntryMeta>, String> {
  let dir = vault_dir(&app)?;
  let _ = master_key(&app)?; // 首次调用即初始化保险库
  let vault = load_vault(&dir)?;
  Ok(vault.entries.into_iter().map(|e| e.meta).collect())
}

#[tauri::command]
pub async fn vault_put_entry(
  app: AppHandle,
  id: Option<String>,
  kind: String,
  label: String,
  site: Option<String>,
  username: Option<String>,
  notes: Option<String>,
  secret: Option<String>,
) -> Result<VaultEntryMeta, String> {
  let dir = vault_dir(&app)?;
  let key = master_key(&app)?;
  let mut vault = load_vault(&dir)?;
  let now = crate::storage::now_ms();
  if let Some(id) = id {
    let entry = vault
      .entries
      .iter_mut()
      .find(|e| e.meta.id == id)
      .ok_or_else(|| "条目不存在".to_string())?;
    entry.meta.kind = kind;
    entry.meta.label = label;
    entry.meta.site = site.unwrap_or_default();
    entry.meta.username = username.unwrap_or_default();
    entry.meta.notes = notes.unwrap_or_default();
    entry.meta.updated_at_ms = now;
    if let Some(secret) = secret.filter(|s| !s.is_empty()) {
      entry.secret_cipher = encrypt_bytes(&key, secret.as_bytes())?;
    }
    let meta = entry.meta.clone();
    save_vault(&dir, &vault)?;
    Ok(meta)
  } else {
    let secret = secret.filter(|s| !s.is_empty()).ok_or("新建条目必须填写密钥内容")?;
    let meta = VaultEntryMeta {
      id: new_entry_id(),
      kind,
      label,
      site: site.unwrap_or_default(),
      username: username.unwrap_or_default(),
      notes: notes.unwrap_or_default(),
      created_at_ms: now,
      updated_at_ms: now,
    };
    let secret_cipher = encrypt_bytes(&key, secret.as_bytes())?;
    vault.entries.push(StoredEntry {
      meta: meta.clone(),
      secret_cipher,
    });
    save_vault(&dir, &vault)?;
    Ok(meta)
  }
}

#[tauri::command]
pub async fn vault_reveal_entry(app: AppHandle, id: String) -> Result<String, String> {
  let dir = vault_dir(&app)?;
  let key = master_key(&app)?;
  let vault = load_vault(&dir)?;
  let entry = vault
    .entries
    .iter()
    .find(|e| e.meta.id == id)
    .ok_or_else(|| "条目不存在".to_string())?;
  let plain = decrypt_bytes(&key, &entry.secret_cipher)?;
  String::from_utf8(plain).map_err(|_| "条目内容不是文本".to_string())
}

#[tauri::command]
pub async fn vault_delete_entry(app: AppHandle, id: String) -> Result<(), String> {
  let dir = vault_dir(&app)?;
  let mut vault = load_vault(&dir)?;
  let before = vault.entries.len();
  vault.entries.retain(|e| e.meta.id != id);
  if vault.entries.len() == before {
    return Err("条目不存在".to_string());
  }
  save_vault(&dir, &vault)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn secret_roundtrip() {
    let key = [7u8; 32];
    let enc = encrypt_bytes(&key, "ghp_example_token".as_bytes()).unwrap();
    assert!(!enc.contains("ghp_example"));
    let dec = decrypt_bytes(&key, &enc).unwrap();
    assert_eq!(dec, b"ghp_example_token");
  }

  #[test]
  fn wrong_key_fails() {
    let enc = encrypt_bytes(&[1u8; 32], b"secret").unwrap();
    assert!(decrypt_bytes(&[2u8; 32], &enc).is_err());
  }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KeyBackup {
  version: u32,
  kind: String,
  salt_b64: String,
  wrapped_b64: String,
}

/// 导出主密钥备份（口令保护）。主密钥被 DPAPI 绑定在当前 Windows 账户上，
/// 重装系统/换电脑后没有这份备份，保险库与账号库的加密数据将无法解密。
#[tauri::command]
pub async fn vault_export_master_key(app: AppHandle, passphrase: String) -> Result<String, String> {
  if passphrase.chars().count() < 8 {
    return Err("备份口令至少 8 位".to_string());
  }
  let key = master_key(&app)?;
  let mut salt = [0u8; 16];
  OsRng.fill_bytes(&mut salt);
  let mut wrap = [0u8; 32];
  pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, WRAP_PBKDF2_ITERATIONS, &mut wrap);
  let wrapped = encrypt_bytes(&wrap, &key)?;
  let backup = KeyBackup {
    version: 1,
    kind: "aitogether-master-key-backup".to_string(),
    salt_b64: B64.encode(salt),
    wrapped_b64: wrapped,
  };
  serde_json::to_string_pretty(&backup).map_err(|e| e.to_string())
}

/// 导入主密钥备份（换机/重装后恢复）。会先用现有保险库数据校验密钥匹配，不匹配则取消。
#[tauri::command]
pub async fn vault_import_master_key(
  app: AppHandle,
  backup: String,
  passphrase: String,
) -> Result<(), String> {
  let parsed: KeyBackup =
    serde_json::from_str(&backup).map_err(|_| "备份内容格式不正确".to_string())?;
  if parsed.kind != "aitogether-master-key-backup" {
    return Err("这不是 AItogether 的主密钥备份".to_string());
  }
  let salt = B64
    .decode(parsed.salt_b64.trim())
    .map_err(|_| "备份内容损坏".to_string())?;
  let mut wrap = [0u8; 32];
  pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, WRAP_PBKDF2_ITERATIONS, &mut wrap);
  let plain = decrypt_bytes(&wrap, &parsed.wrapped_b64)
    .map_err(|_| "口令不正确或备份已损坏".to_string())?;
  let candidate: [u8; 32] = plain.try_into().map_err(|_| "备份密钥长度异常".to_string())?;
  let dir = vault_dir(&app)?;
  let vault = load_vault(&dir)?;
  if let Some(first) = vault.entries.first() {
    decrypt_bytes(&candidate, &first.secret_cipher)
      .map_err(|_| "该主密钥与现有保险库数据不匹配，已取消导入".to_string())?;
  }
  let wrapped_file = wrap_master_key(&candidate)?;
  let raw = serde_json::to_string(&wrapped_file).map_err(|e| e.to_string())?;
  std::fs::write(dir.join(KEY_FILE), raw).map_err(|e| format!("写入密钥文件失败: {e}"))?;
  let cell = MASTER_KEY.get_or_init(|| StdMutex::new(None));
  *cell.lock().map_err(|_| "保险库锁定状态异常")? = Some(candidate);
  Ok(())
}
