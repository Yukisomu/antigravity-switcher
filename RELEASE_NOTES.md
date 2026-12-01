# Antigravity switcher v1.0.0 — 首个公开正式版

## 亮点特性
- **100% 纯本地零联网**：无任何网络请求库，并在 Electron Chromium 会话层全局阻断一切非 `file://` 外部连接。
- **不代刷 OAuth Token**：切号后完全交由未修改的原版 `Antigravity.exe` 自行刷新短期令牌，避免非官方客户端联网指纹。
- **Windows 原生 DPAPI 加密**：采用 `.NET ProtectedData (CurrentUser)` 绑定当前 Windows 账户加密本地凭据库（`vault.json`），彻底脱离 Electron `Local State` 依赖，重装/升级/清缓存均不丢号。
- **6 步原子切号与一键回滚**：支持互斥锁防并发、切号前自动回存当前活跃号最新凭据、自动保存回滚快照、优雅关闭并重启原版客户端。
- **Dashboard CDP 调试参数自保**：默认自动携带 `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`，可在设置中随时开关。
- **历史账号一键离线迁移**：自动识别本地 `.antigravity_tools` 账号并离线迁入 DPAPI 加密库，后续日常通过「采集当前账号」管理。

## 下载与安装
- 下载附件中的 `Antigravity_switcher_Setup_v1.0.0.exe`（Windows x64 NSIS 安装包），双击按向导安装即可。
- 已有 `%USERPROFILE%\.agy_offline_switch\` 加密库数据的用户可无缝保留全部已导入账号。

## 校验与系统要求
- 系统：Windows 10 / 11 (x64)
- 依赖：无需额外安装 Node.js 或 Python
