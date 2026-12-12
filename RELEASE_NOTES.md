# Antigravity switcher v1.0.3 — 本地守护 RPC 实时配额刷新与切号美化自动同步

## 新增与优化
- **升级纯本地配额读取引擎（Daemon RPC 优先 + CDP 自动回退）**：
  - `src/core/quota.js` 新增本机 `~/.gemini/antigravity/daemon/*.json` 活跃进程发现与 `127.0.0.1` Connect RPC 直连查询（`RetrieveUserQuotaSummary`），严格保持 **100% 纯本地回环通信、零外网连接**。
  - 当本地 Daemon RPC 不可用时自动平滑回退至本地 CDP 端口读取，并兼容多种 `resetTime` 与 `remainingFraction` 数据结构，显著提升实时配额采集成功率与稳定性。
- **手动「刷新状态」支持强制实时刷新与精准反馈**：
  - 点击「刷新状态」按钮时增加防连点锁与「刷新中...」状态提示，向本地接口传递 `forceRefresh` 主动拉取最新额度快照（超时放宽至 5 秒）。
  - 底部状态栏与 Toast 明确反馈刷新时间与配额同步详情（已同步实时配额 / 未登录 / 当前账号未存档 / 具体未就绪原因），不再静默失败。
- **切号 / 回滚重启后自动同步美化插件并清理陈旧调试端口**：
  - 重新拉起原版 `Antigravity.exe` 前自动清理残留的 `DevToolsActivePort`，避免旧调试端口干扰检测。
  - 若开启了 CDP 启动参数且检测到本机已安装 `theme-patch-lite` 美化插件，切号或回滚重启客户端后会自动拉起守护进程、等待页面 CDP 就绪并触发即时注入同步，切号完成提示同步显示「已同步美化插件」。

## 下载与安装
- 下载附件中的 `Antigravity_switcher_Setup_v1.0.3.exe`（Windows x64 NSIS 安装包），双击覆盖安装即可。
- 已有 `%USERPROFILE%\.agy_offline_switch\` 加密库数据的用户可无缝保留全部账号，无需重新导入。

## 校验信息
- **系统要求**：Windows 10 / 11 (x64)，无需额外安装 Node.js 或 Python
- **SHA256** (`Antigravity_switcher_Setup_v1.0.3.exe`)：
  ```text
  856D3042E6F51409878BEAB218ACCD605F67D3AF2D2D79EAF32983A9F56BA43D
  ```
