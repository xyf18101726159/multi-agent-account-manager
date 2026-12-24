# 凭证安全审计（2026-12-24，基于 v0.9.14 源码）

## 结论一览

| 面 | 现状 | 评级 |
| --- | --- | --- |
| 同步数据加密 | AES-256-GCM + PBKDF2-SHA256（随机 salt/nonce，用户口令派生），见 sync_bundle.rs | 良好，不动 |
| 本地账号凭证落盘 | accounts.json / accounts.db 明文存储，含导入的 raw_cookies；storage 层无任何加密 | **主要缺口** → 清单第 8 项保险库解决 |
| 本地 MCP/桥接 token | 随机生成（generate_bridge_token），但明文存于本地配置 | 同上，保险库收编 |
| WebView 会话 Cookie | 由 WebView2 profile 自行管理（系统用户目录） | 平台标准行为，不在改造范围 |
| Gemini 导入路径 | 会读取并 DPAPI 解密 Chrome 的 Cookie 数据库（protocol_gemini.rs） | 功能正常；更说明落盘加密必要 |

## 修复计划（对应改造清单）

- 第 8 项凭据保险库：AES-256-GCM（复用现有 aes-gcm 依赖），主密钥经 Windows DPAPI 保护；accounts 存储中的敏感字段（raw_cookies、token 类）迁移为密文
- 第 20 项全局共享库的敏感部分（网站/云服务凭证、TOTP 种子等）一律存保险库，不落明文
- 附带：Cargo.toml homepage 已由原作者站点改为用户 fork 地址

## 更正与补充（2026-12-24 深夜复核）
- 更正：账号 Cookie **不在** accounts.db/accounts.json 中存储，而是位于各账号独立的 WebView 资料目录，由系统 WebView（WebView2/WKWebView）管理；此前审计中「账号库明文存 raw_cookies」的表述不准确，raw_cookies 仅为批量导入时的入参。
- 本存储内真正的明文敏感面是配置类凭证：WebDAV 密码/令牌、浏览器桥令牌、本地 MCP 令牌、本地网关 API Key、微信/QQ 机器人密钥、MCP 服务 Bearer Token、外部 API 账号的 API Key、自建同步 access_token。
- 已修复（改造清单第 22 项）：上述字段落盘时以保险库主密钥 AES-256-GCM 加密（enc:v1: 前缀），加载时解密；密钥不可用时保持明文兼容（非 Windows 无口令环境），密文无法解密时置空而非误用。
