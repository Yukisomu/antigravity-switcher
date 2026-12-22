<div align="center">
  <img src="./build/icon.png" alt="Antigravity switcher" width="88" height="88" />
  <h1>Antigravity switcher</h1>
  <p>A 100% offline, zero-network local account switcher for <strong>Antigravity Desktop 2.x (Windows)</strong>.</p>
  <p><strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a></p>
</div>

---

> Designed to be **strictly local and 100% offline**: no OAuth token refreshing, no quota polling, and no model reverse-proxying. All network authentication is delegated exclusively to the unmodified official `Antigravity.exe`.

---

## Key Features

- **Hardware-Level Zero-Network Design**
  - Zero runtime HTTP, networking, or proxy dependencies.
  - The Electron main process intercepts and aborts every non-`file://` request at the Chromium session layer (`session.defaultSession.webRequest.onBeforeRequest`), blocking outbound traffic at the engine level.
- **No Unofficial Token Refreshing**
  - Does not embed an OAuth login flow, poll quotas, or silently refresh expired tokens in the background.
  - Only performs atomic local credential and state snapshot swaps; after restart, the unmodified official `Antigravity.exe` refreshes the session on its own using `refresh_token`.
- **Native Windows DPAPI Encryption**
  - Credentials are encrypted via Windows native DPAPI (`System.Security.Cryptography.ProtectedData`, `DataProtectionScope.CurrentUser`) bound to the current Windows user and stored at `%USERPROFILE%\.agy_offline_switch\vault.json`.
  - Completely independent of Electron's `userData/Local State` — reinstalling, upgrading, changing install paths, or clearing cache will never invalidate saved credentials.
- **6-Step Atomic Switch + Auto Write-Back + One-Click Rollback**
  1. Process-level mutex lock (`switch.lock`) prevents concurrent write conflicts.
  2. Automatically saves the **currently active account's** latest system credential back to its slot before switching, preventing `refresh_token` rotation loss.
  3. Writes an encrypted `last_before_switch` rollback snapshot for one-click recovery from the bottom bar if anything goes wrong.
  4. Gracefully requests `Antigravity.exe` to exit, then cleanly terminates lingering processes on timeout.
  5. Writes the `gemini:antigravity-unified` (with automatic fallback to legacy `gemini:antigravity`) Windows credential via Win32 `advapi32.dll` (`CredWriteW`) and restores the matching `antigravity_state.pbtxt`.
  6. Relaunches the unmodified official `Antigravity.exe`.
- **Native Dashboard / CDP Debugging Support**
  - Automatically passes `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1` when relaunching Antigravity (toggleable in Settings) so local extensions and dashboards reconnect seamlessly after switching.
- **GUI + CLI & Legacy Offline Migration**
  - Clean dark frameless desktop UI plus silent CLI switching (`--switch "<label>"`).
  - Supports one-click offline migration from legacy `%USERPROFILE%\.antigravity_tools\accounts\`. New or updated accounts are added simply by signing in via official Antigravity and clicking **Capture Current Account**.

---

## Project Structure

```text
antigravity-switcher/
├── build/
│   ├── afterPack.js             # Post-pack hook for electron-builder
│   ├── icon.ico                 # Multi-size Windows application icon
│   └── icon.png                 # Title bar & README icon
├── src/
│   ├── main.js                  # Electron main process: IPC, global network block, single-instance lock, CLI mode
│   ├── preload.js               # contextBridge secure IPC bridge
│   ├── core/
│   │   ├── cred-bridge.ps1      # Win32 CredReadW/CredWriteW & native DPAPI bridge (stdin/stdout only, never via CLI args)
│   │   ├── vault.js             # Encrypted slot storage, settings, and rollback snapshots
│   │   ├── switcher.js          # 6-step atomic switching engine & process management
│   │   └── importer.js          # One-time offline importer for legacy local accounts
│   └── renderer/
│       ├── index.html           # Desktop UI markup
│       ├── styles.css           # Dark theme styling
│       └── app.js               # Frontend interaction logic
├── LICENSE                      # MIT License
└── package.json                 # Electron & electron-builder (NSIS) configuration
```

### Local Data Locations
- Encrypted vault & settings: `%USERPROFILE%\.agy_offline_switch\vault.json`, `config.json`
- Account state snapshots: `%USERPROFILE%\.agy_offline_switch\states\<id>.pbtxt`
- Rollback snapshots: `%USERPROFILE%\.agy_offline_switch\rollback\`
- Isolated Electron userData: `%USERPROFILE%\.agy_offline_switch\electron-userdata\`

---

## Requirements

- **OS**: Windows 10 / Windows 11 (x64)
- **End Users**: Download the prebuilt installer from [GitHub Releases](https://github.com/Yukisomu/antigravity-switcher/releases/latest) — no Node.js or Python required (relies only on built-in Windows PowerShell and .NET `System.Security`).
- **Building from Source**:
  - Node.js `>= 20.x` (verified on `v24.17.0`)
  - npm `>= 10.x`

---

## Build from Source

### 1. Install Dependencies

```powershell
npm install
```

> **Mirror tip (for regions with slow Electron downloads)**:
> ```powershell
> $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
> $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
> npm install
> ```

### 2. Run in Development Mode

```powershell
npm start
```

### 3. Build Windows Installer (NSIS `Setup.exe`)

```powershell
npm run build:win
```

Build outputs are placed in `dist/`:
- **Installer**: `dist/Antigravity_switcher_Setup_v<version>.exe` (custom install path, desktop/Start Menu shortcuts, standard uninstaller)
- **Portable unpacked directory**: `dist/win-unpacked/Antigravity switcher.exe`

### Build Notes
- `src/core/cred-bridge.ps1` is unpacked to `resources/app.asar.unpacked/src/core/cred-bridge.ps1` via `asarUnpack` in `package.json`. Do not remove this entry, as external PowerShell cannot execute scripts inside an `.asar` archive.
- `"signAndEditExecutable": false` is intentionally set in `package.json` so `electron-builder` can build NSIS installers on Windows without Developer Mode or elevated privileges.

---

## Usage

1. **Install & Launch**: Download and run the latest `Antigravity_switcher_Setup_v<version>.exe` from [Releases](https://github.com/Yukisomu/antigravity-switcher/releases/latest).
2. **Add Accounts**:
   - **Capture Current Account (Recommended)**: Sign in normally in the official Antigravity Desktop app, then click **+ Capture Current Account** in the top-right corner and give it a label.
   - **Legacy Migration**: If `%USERPROFILE%\.antigravity_tools\accounts\` exists on your machine, a banner will appear automatically for one-click offline encrypted import.
3. **Switch Accounts**: Click **Switch to this account** on any saved card; the app will safely close and relaunch official Antigravity with the selected account.
4. **CLI Switching**:
   ```powershell
   "Antigravity switcher.exe" --switch "Your Account Label"
   ```

---

## Compliance & Disclaimer

- This tool is strictly for **personal, local management of your own Antigravity Desktop login snapshots**. It contains no API proxying, quota checking, multi-user sharing, or unofficial OAuth token refresh logic.
- Please comply with the [Google Antigravity Terms of Service](https://antigravity.google/terms). Do not use this tool for cross-user account sharing, quota reselling, or abusive automation.

## License

[MIT](./LICENSE)
