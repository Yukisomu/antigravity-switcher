# Antigravity switcher v1.0.1 — 进程退出修复与稳定性优化

## 问题修复
- **彻底修复“仍有 1 个 Antigravity 进程无法关闭”误报 Bug**：
  - 将进程检测切换为 Windows 原生异步 `tasklist`（精确匹配 `Antigravity.exe`、零 PowerShell 启动开销、不阻塞主进程）。
  - 强杀阶段改用 `taskkill /F /T /IM Antigravity.exe` 整树清场 + 最多 3 轮重试与退出轮询，解决 Chromium 多进程架构下子进程重拉与内核句柄回收延迟导致的偶发切号失败。
- **修复切号状态写回时机与路径预检**：
  - 切号与回滚前先校验 `Antigravity.exe` 路径有效性，避免路径无效时误覆写系统凭据。
  - 调整为先彻底关闭 Antigravity，再读取已完整落盘的凭据与 `antigravity_state.pbtxt` 写回原槽位并保存回滚点。
  - 为 `antigravity_state.pbtxt` 原子替换增加短暂句柄重试，规避刚退出瞬间的 `EBUSY`/`EPERM` 抖动。
- **修复 GUI 运行时 CLI `--switch` 被单实例锁拦截的问题**：CLI 模式跳过 GUI 单实例锁，统一由文件级原子锁 `switch.lock` 防并发。
- **修复 PowerShell 桥接异常时错误详情被吞的问题**：正确透传底层 JSON 错误原因，并清理前端提示中的 Electron IPC 内部前缀。

## 性能优化
- **`cred-bridge.ps1` 按需编译 C#**：仅在 `read`/`write` 系统凭据时加载 Win32 C# 桥接，DPAPI 加解密（`protect`/`unprotect`）跳过编译，切号速度明显提升。
- **合并重复的 Shell 探测逻辑**，并延长错误 Toast 停留时长至 5 秒以便查看。

## 下载与安装
- 下载附件中的 `Antigravity_switcher_Setup_v1.0.1.exe`（Windows x64 NSIS 安装包），双击覆盖安装即可。
- 已有 `%USERPROFILE%\.agy_offline_switch\` 加密库数据的用户可无缝保留全部账号，无需重新导入。

## 校验信息
- **系统要求**：Windows 10 / 11 (x64)，无需额外安装 Node.js 或 Python
- **SHA256** (`Antigravity_switcher_Setup_v1.0.1.exe`)：
  ```text
  3FD8220942A19F7325608B3A49DB6F2A0E53FAEB46C9B85A59D0718B00FF049D
  ```
