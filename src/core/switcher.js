const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const vault = require('./vault');

const BRIDGE_SCRIPT = path
  .join(__dirname, 'cred-bridge.ps1')
  .replace('app.asar', 'app.asar.unpacked');
const STATE_PBTXT_PATH = path.join(os.homedir(), '.gemini', 'antigravity', 'antigravity_state.pbtxt');

function getShellExe() {
  // Prefer pwsh (PowerShell 7), fallback to Windows PowerShell
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', timeout: 5000 });
    return 'pwsh';
  } catch {
    return 'powershell';
  }
}

let cachedShell = null;
function shellExe() {
  if (!cachedShell) cachedShell = getShellExe();
  return cachedShell;
}

function readSystemCredential() {
  const out = execFileSync(
    shellExe(),
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE_SCRIPT, '-Action', 'read'],
    { encoding: 'utf8', timeout: 15000, windowsHide: true }
  ).trim();
  const parsed = JSON.parse(out);
  if (!parsed.ok) throw new Error(parsed.error || '读取系统凭据失败');
  return parsed.found ? parsed.payload : null;
}

function writeSystemCredential(payloadUtf8) {
  const out = execFileSync(
    shellExe(),
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE_SCRIPT, '-Action', 'write'],
    { input: payloadUtf8, encoding: 'utf8', timeout: 15000, windowsHide: true }
  ).trim();
  const parsed = JSON.parse(out);
  if (!parsed.ok) throw new Error(parsed.error || '写入系统凭据失败');
  return true;
}

function readCurrentStatePbtxt() {
  if (!fs.existsSync(STATE_PBTXT_PATH)) return null;
  const buf = fs.readFileSync(STATE_PBTXT_PATH);
  if (vault.isAllZeroBuffer(buf)) return null;
  return buf;
}

function writeCurrentStatePbtxt(buf) {
  if (!buf || buf.length === 0 || vault.isAllZeroBuffer(buf)) return;
  const dir = path.dirname(STATE_PBTXT_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${STATE_PBTXT_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, STATE_PBTXT_PATH);
}

function detectAntigravityExe(configExe) {
  if (configExe && fs.existsSync(configExe)) return configExe;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

function getAntigravityPids() {
  try {
    const out = execFileSync(
      shellExe(),
      [
        '-NoProfile',
        '-Command',
        "Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id"
      ],
      { encoding: 'utf8', timeout: 8000, windowsHide: true }
    );
    return out
      .split(/\r?\n/)
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function closeAntigravityGracefully(timeoutMs = 7000) {
  let pids = getAntigravityPids();
  if (pids.length === 0) return { hadProcess: false, forced: false };

  // Ask main windows to close gracefully first
  try {
    execFileSync(
      shellExe(),
      [
        '-NoProfile',
        '-Command',
        "Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }"
      ],
      { stdio: 'ignore', timeout: 5000, windowsHide: true }
    );
  } catch {}

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(400);
    pids = getAntigravityPids();
    if (pids.length === 0) return { hadProcess: true, forced: false };
  }

  // Force kill remaining Antigravity processes
  for (const pid of pids) {
    try {
      execFileSync('taskkill', ['/F', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true
      });
    } catch {}
  }

  await sleep(600);
  const remain = getAntigravityPids();
  if (remain.length > 0) {
    throw new Error(`仍有 ${remain.length} 个 Antigravity 进程无法关闭，请手动关闭后重试。`);
  }
  return { hadProcess: true, forced: true };
}

function launchAntigravity(config) {
  const exe = detectAntigravityExe(config.antigravityExe);
  if (!exe) {
    throw new Error('未找到 Antigravity.exe，请在设置中手动指定路径。');
  }
  const args = [];
  if (config.enableCdpArgs && Array.isArray(config.cdpArgs)) {
    args.push(...config.cdpArgs.filter(Boolean));
  }
  if (Array.isArray(config.extraArgs)) {
    args.push(...config.extraArgs.filter(Boolean));
  }

  const child = spawn(exe, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
  return { exe, args };
}

function acquireLock() {
  vault.ensureDirs();
  if (fs.existsSync(vault.LOCK_FILE)) {
    const stat = fs.statSync(vault.LOCK_FILE);
    // Stale lock > 60s
    if (Date.now() - stat.mtimeMs < 60000) {
      throw new Error('另一个切号操作正在进行中，请稍候。');
    }
    try { fs.unlinkSync(vault.LOCK_FILE); } catch {}
  }
  fs.writeFileSync(vault.LOCK_FILE, `${process.pid}:${Date.now()}`, 'utf8');
}

function releaseLock() {
  try {
    if (fs.existsSync(vault.LOCK_FILE)) fs.unlinkSync(vault.LOCK_FILE);
  } catch {}
}

function getCurrentSystemStatus() {
  const credStr = readSystemCredential();
  if (!credStr) {
    return { loggedIn: false, email: '', fingerprint: '' };
  }
  const email = vault.extractEmailFromCredJson(credStr);
  const fingerprint = vault.fingerprintCred(credStr);
  return { loggedIn: true, email, fingerprint };
}

function captureCurrentAccount(label) {
  const credStr = readSystemCredential();
  if (!credStr) {
    throw new Error('当前 Windows 凭据库中未检测到 Antigravity 登录态，请先在原版 Antigravity 中完成登录。');
  }
  const stateBuf = readCurrentStatePbtxt();
  return vault.upsertAccount({
    label,
    credJsonStr: credStr,
    source: 'capture',
    statePbtxtBuf: stateBuf
  });
}

async function switchToAccount(accountId, onProgress = () => {}) {
  acquireLock();
  try {
    const config = vault.loadConfig();
    const target = vault.getAccountCredential(accountId);

    onProgress('正在同步当前账号最新凭据并生成回滚点...');
    const currentCred = readSystemCredential();
    const currentState = readCurrentStatePbtxt();

    if (currentCred) {
      // Save rollback snapshot
      if (config.autoBackupBeforeSwitch) {
        vault.saveRollbackSnapshot(currentCred, currentState);
      }
      // Write back latest refreshed token to currently active slot if it exists in vault
      const curEmail = vault.extractEmailFromCredJson(currentCred);
      const curFp = vault.fingerprintCred(currentCred);
      const all = vault.listAccounts();
      const matched = all.find((a) => (curEmail && a.email === curEmail) || a.fingerprint === curFp);
      if (matched) {
        vault.upsertAccount({
          label: matched.label,
          credJsonStr: currentCred,
          source: matched.source,
          statePbtxtBuf: currentState
        });
      }
    }

    onProgress('正在优雅关闭 Antigravity 进程...');
    const closeInfo = await closeAntigravityGracefully(7000);

    onProgress('正在写入目标账号本地凭据...');
    writeSystemCredential(target.credJsonStr);

    if (config.syncStatePbtxt && fs.existsSync(target.statePath)) {
      onProgress('正在还原目标账号本地状态文件...');
      const buf = fs.readFileSync(target.statePath);
      writeCurrentStatePbtxt(buf);
    }

    vault.markSwitched(accountId);

    onProgress('正在拉起原版 Antigravity...');
    const launchInfo = launchAntigravity(config);

    return {
      ok: true,
      account: vault.listAccounts().find((a) => a.id === accountId),
      closeInfo,
      launchInfo
    };
  } finally {
    releaseLock();
  }
}

async function rollbackLastSwitch(onProgress = () => {}) {
  acquireLock();
  try {
    const config = vault.loadConfig();
    const snap = vault.loadRollbackSnapshot();

    onProgress('正在关闭 Antigravity 进程...');
    await closeAntigravityGracefully(7000);

    onProgress('正在还原切换前凭据快照...');
    writeSystemCredential(snap.credJsonStr);

    if (config.syncStatePbtxt && snap.stateBuf) {
      onProgress('正在还原切换前状态文件...');
      writeCurrentStatePbtxt(snap.stateBuf);
    }

    onProgress('正在重新拉起原版 Antigravity...');
    const launchInfo = launchAntigravity(config);
    return { ok: true, launchInfo };
  } finally {
    releaseLock();
  }
}

module.exports = {
  STATE_PBTXT_PATH,
  detectAntigravityExe,
  readSystemCredential,
  getCurrentSystemStatus,
  captureCurrentAccount,
  switchToAccount,
  rollbackLastSwitch
};
