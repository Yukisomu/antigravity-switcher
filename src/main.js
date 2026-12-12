const path = require('path');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');

// Use a dedicated userData directory so single-instance lock & cache never collide
app.setPath('userData', path.join(os.homedir(), '.agy_offline_switch', 'electron-userdata'));

const vault = require('./core/vault');
const switcher = require('./core/switcher');
const importer = require('./core/importer');

let mainWindow = null;

const isCliMode =
  process.argv.includes('--switch') || process.argv.includes('--self-test-import');

// Enforce strict single instance for GUI mode only (CLI relies on file-based switch.lock)
if (!isCliMode) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}

function enforceZeroNetworkPolicy() {
  // Block ALL external network requests at Chromium session level
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url || '';
    if (url.startsWith('file://') || url.startsWith('devtools://')) {
      callback({ cancel: false });
    } else {
      callback({ cancel: true });
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 820,
    height: 660,
    minWidth: 700,
    minHeight: 540,
    frame: false,
    backgroundColor: '#0c0f16',
    title: 'Antigravity switcher',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function sendProgress(text) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('switch:progress', text);
  }
}

function buildOverview(currentStatus = null) {
  const accounts = vault.listAccounts();
  const current = currentStatus || switcher.getCurrentSystemStatus();
  const config = vault.loadConfig();
  const detectedExe = switcher.detectAntigravityExe(config.antigravityExe);
  const legacy = importer.detectLegacyAccounts();
  const rollback = vault.getRollbackInfo();

  return {
    accounts,
    current,
    config,
    detectedExe,
    legacy,
    rollback,
    dataDir: vault.DATA_DIR
  };
}

function registerIpc() {
  ipcMain.handle('win:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });
  ipcMain.handle('win:close', () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle('app:overview', async (_evt, options = {}) => {
    const forceRefresh = Boolean(options && options.forceRefresh);
    const current = switcher.getCurrentSystemStatus();
    const quotaSync = await switcher.syncCurrentAccountQuota({
      timeoutMs: forceRefresh ? 5000 : 3000,
      forceRefresh,
      current
    });
    return {
      ...buildOverview(current),
      quotaSync
    };
  });

  ipcMain.handle('account:capture', async (_evt, label) => {
    const saved = await switcher.captureCurrentAccount(label);
    return { saved, overview: buildOverview() };
  });

  ipcMain.handle('account:importLegacy', () => {
    const curCred = switcher.readSystemCredential();
    const res = importer.importFromLegacyTools(curCred);
    return { ...res, overview: buildOverview() };
  });

  ipcMain.handle('account:rename', (_evt, id, newLabel) => {
    const saved = vault.renameAccount(id, newLabel);
    return { saved, overview: buildOverview() };
  });

  ipcMain.handle('account:delete', (_evt, id) => {
    vault.deleteAccount(id);
    return { overview: buildOverview() };
  });

  ipcMain.handle('account:switch', async (_evt, id) => {
    const res = await switcher.switchToAccount(id, sendProgress);
    return { ...res, overview: buildOverview() };
  });

  ipcMain.handle('account:rollback', async () => {
    const res = await switcher.rollbackLastSwitch(sendProgress);
    return { ...res, overview: buildOverview() };
  });

  ipcMain.handle('config:save', (_evt, patch) => {
    const saved = vault.saveConfig(patch);
    return { saved, overview: buildOverview() };
  });

  ipcMain.handle('config:pickExe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Antigravity.exe',
      filters: [{ name: 'Executable', extensions: ['exe'] }],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('app:openDataDir', () => {
    vault.ensureDirs();
    shell.openPath(vault.DATA_DIR);
  });
}

async function handleCliModeIfRequested() {
  const argv = process.argv;
  const selfTestIdx = argv.indexOf('--self-test-import');
  if (selfTestIdx !== -1) {
    try {
      const curCred = switcher.readSystemCredential();
      const res = importer.importFromLegacyTools(curCred);
      const overview = buildOverview();
      // Verify every stored slot decrypts cleanly via native Windows DPAPI
      const decryptCheck = overview.accounts.map((a) => {
        const dec = vault.getAccountCredential(a.id);
        const parsed = JSON.parse(dec.credJsonStr);
        return { label: a.label, hasRefreshToken: Boolean(parsed.token?.refresh_token) };
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            importedCount: res.imported.length,
            skippedCount: res.skipped.length,
            decryptCheck,
            currentLoggedIn: overview.current.loggedIn,
            detectedExe: overview.detectedExe
          },
          null,
          2
        )
      );
      app.exit(0);
    } catch (err) {
      console.error('SELF_TEST_ERROR:', err.message);
      app.exit(1);
    }
    return true;
  }

  const switchIdx = argv.indexOf('--switch');
  if (switchIdx !== -1 && argv[switchIdx + 1]) {
    const targetQuery = argv[switchIdx + 1].trim().toLowerCase();
    try {
      const accounts = vault.listAccounts();
      const match = accounts.find(
        (a) =>
          a.label.toLowerCase() === targetQuery ||
          a.email.toLowerCase() === targetQuery ||
          a.id === targetQuery
      );
      if (!match) {
        console.error(`未找到匹配账号：${argv[switchIdx + 1]}`);
        app.exit(1);
        return true;
      }
      await switcher.switchToAccount(match.id, (msg) => console.log(msg));
      console.log(`已切换至：${match.label}`);
      app.exit(0);
    } catch (err) {
      console.error('SWITCH_ERROR:', err.message);
      app.exit(1);
    }
    return true;
  }

  return false;
}

app.whenReady().then(async () => {
  enforceZeroNetworkPolicy();
  const handledCli = await handleCliModeIfRequested();
  if (handledCli) return;

  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});
