# Antigravity switcher v1.0.4 — 适配新版 Antigravity 统一登录凭据

## 修复与优化
- **适配新版 Antigravity 统一凭据存储（`gemini:antigravity-unified`）**：
  - 修复 Antigravity 2.42+ 将 Windows 凭据库目标名从 `gemini:antigravity` 迁移至 `gemini:antigravity-unified` 后导致「未检测到 Antigravity 登录凭据」与采集失败的问题。
  - `src/core/cred-bridge.ps1` 读取凭据改为按优先级自动探测 `gemini:antigravity-unified`（用户名 `antigravity-unified`）→ 旧版 `gemini:antigravity`（用户名 `antigravity`），向下兼容旧版客户端。
- **切号与回滚自动对齐凭据目标与 `unified` 标志**：
  - `src/core/switcher.js` 与 `src/core/vault.js` 支持透传并沿用当前系统的凭据目标键名；向 `gemini:antigravity-unified` 写入历史槽位凭据时自动补齐 `"unified": true`，确保旧槽位无缝切号与回滚。
  - `src/core/importer.js` 离线迁移历史账号时同步适配 `unified` 字段。

## 下载与安装
- 下载附件中的 `Antigravity_switcher_Setup_v1.0.4.exe`（Windows x64 NSIS 安装包），双击覆盖安装即可。
- 已有 `%USERPROFILE%\.agy_offline_switch\` 加密库数据的用户可无缝保留全部账号，无需重新导入。

## 校验信息
- **系统要求**：Windows 10 / 11 (x64)，无需额外安装 Node.js 或 Python
- **SHA256** (`Antigravity_switcher_Setup_v1.0.4.exe`)：
  ```text
  AC994E835A781023B58BA85E7E4A20978F4C9229EA4140F7FEEBA84BCD1B7E17
  ```
