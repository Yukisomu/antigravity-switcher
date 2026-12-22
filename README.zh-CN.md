<div align="center">
  <img src="./build/icon.png" alt="Antigravity switcher" width="88" height="88" />
  <h1>Antigravity switcher</h1>
  <p>面向 <strong>Antigravity Desktop 2.x (Windows)</strong> 的纯本地、100% 零联网桌面端账号切换工具。</p>
  <p><a href="./README.md">English</a> | <strong>简体中文</strong></p>
</div>

---

> 不代刷 OAuth Token、不查询配额、不做模型反代，所有联网认证均交由未修改的原版 `Antigravity.exe` 自行完成。

---

## 核心特性

- **物理级零联网设计**
  - 项目运行时零网络/HTTP/代理依赖；
  - Electron 主进程在 Chromium 会话层（`session.defaultSession.webRequest.onBeforeRequest`）全局拦截并取消一切非 `file://` 请求，从内核层面阻断外网通信。
- **不碰官方接口，彻底规避第三方代刷 Token**
  - 不内置 OAuth 登录流、不执行配额轮询、不在后台替用户刷新过期 Token；
  - 仅在本地完成凭据与状态快照的原子切换，重启后由未修改的原版 `Antigravity.exe` 自行使用 `refresh_token` 刷新会话。
- **Windows 原生 DPAPI 加密存储**
  - 账号凭据通过 Windows 系统原生 DPAPI（`System.Security.Cryptography.ProtectedData`，`DataProtectionScope.CurrentUser`）绑定当前 Windows 用户加密落盘至 `%USERPROFILE%\.agy_offline_switch\vault.json`；
  - 不依赖 Electron `userData/Local State`，重装、升级、更换安装目录或清理缓存均不会导致历史加密凭据无法解密。
- **6 步原子切号 + 自动回存 + 一键回滚**
  1. 进程级互斥锁（`switch.lock`）防止并发写入冲突；
  2. 切号前自动将**当前活跃账号**的最新系统凭据回存至对应槽位，防止 `refresh_token` 滚动失效；
  3. 自动落盘 `last_before_switch` 加密回滚快照，异常时可在界面底部一键恢复；
  4. 优雅通知 `Antigravity.exe` 退出，超时后精准清理残留进程；
  5. 通过 Win32 `advapi32.dll`（`CredWriteW`）写入 `gemini:antigravity-unified`（兼容自动回退旧版 `gemini:antigravity`）系统凭据并同步还原 `antigravity_state.pbtxt`；
  6. 自动拉起未修改的原版 `Antigravity.exe`。
- **原生兼容 Dashboard / CDP 调试端口**
  - 默认在重启原版客户端时注入 `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`（可在设置中自由开关），确保本地扩展或仪表盘切号后无缝重连。
- **双入口支持与历史迁移**
  - 提供深色无边框桌面 UI 与命令行静默切号（`--switch "<备注名>"`）；
  - 支持从旧版 `%USERPROFILE%\.antigravity_tools\accounts\` 一键离线导入已有账号，后续新增/更新账号均通过原版登录后「采集当前账号」完成。

---

## 工作原理与项目结构

```text
antigravity-switcher/
├── build/
│   ├── afterPack.js             # electron-builder 打包后处理钩子
│   ├── icon.ico                 # 应用图标（Windows 多尺寸 ICO）
│   └── icon.png                 # 应用图标（标题栏与文档展示用）
├── src/
│   ├── main.js                  # Electron 主进程：IPC、全局断网拦截、单实例锁、CLI 模式
│   ├── preload.js               # contextBridge 安全通信桥
│   ├── core/
│   │   ├── cred-bridge.ps1      # Win32 CredReadW/CredWriteW 与原生 DPAPI 桥接（通过 stdin/stdout 传输，不经过命令行参数）
│   │   ├── vault.js             # 加密槽位管理、配置读写与回滚快照
│   │   ├── switcher.js          # 6 步原子切号核心引擎与进程管理
│   │   └── importer.js          # 本地历史账号一次性离线迁移
│   └── renderer/
│       ├── index.html           # 桌面界面结构
│       ├── styles.css           # 深色主题样式
│       └── app.js               # 前端交互逻辑
├── LICENSE                      # MIT 开源协议
└── package.json                 # Electron 与 electron-builder (NSIS) 构建配置
```

### 本地数据存储位置
- 加密账号槽位与配置：`%USERPROFILE%\.agy_offline_switch\vault.json`、`config.json`
- 账号状态快照：`%USERPROFILE%\.agy_offline_switch\states\<id>.pbtxt`
- 回滚快照：`%USERPROFILE%\.agy_offline_switch\rollback\`
- 独立 Electron 缓存目录：`%USERPROFILE%\.agy_offline_switch\electron-userdata\`

---

## 环境要求

- **操作系统**：Windows 10 / Windows 11 (x64)
- **运行时依赖（用户侧）**：前往 [GitHub Releases](https://github.com/Yukisomu/antigravity-switcher/releases/latest) 直接下载安装包即可，内置全部运行时，无需安装 Node.js 或 Python（依赖系统自带 PowerShell / .NET `System.Security`）
- **构建依赖（开发者侧）**：
  - Node.js `>= 20.x`（已验证 `v24.17.0`）
  - npm `>= 10.x`

---

## 从源码构建说明

### 1. 安装依赖

```powershell
npm install
```

> **国内网络加速提示**：如果下载 Electron 二进制或 NSIS 构建工具较慢，可先在当前终端设置镜像环境变量：
> ```powershell
> $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
> $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
> npm install
> ```

### 2. 开发模式运行

```powershell
npm start
```

### 3. 编译 Windows 安装包（NSIS `Setup.exe`）

```powershell
npm run build:win
```

构建完成后，产物位于 `dist/` 目录：
- **标准安装程序**：`dist/Antigravity_switcher_Setup_v<version>.exe`（支持自定义安装路径、创建桌面与开始菜单快捷方式、自带标准卸载程序）
- **绿色免安装目录**：`dist/win-unpacked/Antigravity switcher.exe`

### 构建注意事项
- `src/core/cred-bridge.ps1` 通过 `package.json` 中的 `asarUnpack` 自动解包至 `resources/app.asar.unpacked/src/core/cred-bridge.ps1`，切勿移除该配置，否则外部 PowerShell 无法直接执行 `.asar` 内脚本。
- `package.json` 中已配置 `"signAndEditExecutable": false`，确保在未开启开发者模式/非管理员权限的 Windows 环境下也能直接通过 `electron-builder` 完成 NSIS 打包，无需解压 `winCodeSign` 中的 macOS 符号链接。

---

## 使用指南

1. **安装并启动**：前往 [Releases 页面](https://github.com/Yukisomu/antigravity-switcher/releases/latest) 下载运行最新版 `Antigravity_switcher_Setup_v<version>.exe` 完成安装并打开软件。
2. **录入账号**：
   - **新账号采集（推荐）**：先在原版 Antigravity Desktop 中正常登录，再点击本软件右上角 **「＋ 采集当前账号」** 输入备注名即可加密存档。
   - **历史账号迁移**：如本机存在 `%USERPROFILE%\.antigravity_tools\accounts\`，软件会自动展示顶部迁移提示，点击 **「一键离线导入」** 即可纯本地导入并加密。
3. **一键切换**：点击目标账号卡片上的 **「切换到此账号」**，等待自动关闭并重启原版 Antigravity 即可。
4. **命令行切号**：
   ```powershell
   "Antigravity switcher.exe" --switch "你的账号备注名"
   ```

---

## 合规与免责声明

- 本工具仅用于**个人在本地管理自己的 Antigravity Desktop 登录快照**，不包含任何 API 反代、配额查询、多用户共享或非官方 OAuth Token 刷新逻辑。
- 请遵守 [Google Antigravity 服务条款](https://antigravity.google/terms)，切勿用于跨用户共享、转售额度或高频异常自动化调用。

## 开源协议

[MIT](./LICENSE)
