const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { execFile, spawn } = require('child_process');
const vault = require('./vault');
const quota = require('./quota');

const STATE_PBTXT_PATH = path.join(os.homedir(), '.gemini', 'antigravity', 'antigravity_state.pbtxt');
const DEVTOOLS_PORT_PATH = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'Antigravity',
  'DevToolsActivePort'
);
const THEME_LITE_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'theme-patch-lite');
const THEME_LITE_DAEMON = path.join(THEME_LITE_ROOT, 'core', 'daemon.mjs');
const THEME_LITE_PID_FILE = path.join(THEME_LITE_ROOT, '.cache', 'daemon.pid');

const UNIFIED_CRED_TARGET = 'gemini:antigravity-unified';
const UNIFIED_CRED_USER = 'antigravity-unified';
const LEGACY_CRED_TARGET = 'gemini:antigravity';
const LEGACY_CRED_USER = 'antigravity';

function readSystemCredentialDetailed() {
  const parsed = vault.runBridge('read', undefined, '读取系统凭据失败');
  if (!parsed.found || !parsed.payload) return null;
  return {
    payload: parsed.payload,
    targetName: parsed.targetName || UNIFIED_CRED_TARGET,
    userName: parsed.userName || (parsed.targetName === LEGACY_CRED_TARGET ? LEGACY_CRED_USER : UNIFIED_CRED_USER)
  };
}

function readSystemCredential() {
  const info = readSystemCredentialDetailed();
  return info ? info.payload : null;
}

function normalizeCredentialPayloadForTarget(payloadUtf8, targetName) {
  if (targetName !== UNIFIED_CRED_TARGET) return payloadUtf8;
  try {
    const parsed = JSON.parse(payloadUtf8);
    if (parsed && typeof parsed === 'object' && parsed.unified !== true) {
      parsed.unified = true;
      return JSON.stringify(parsed);
    }
  } catch {}
  return payloadUtf8;
}

function writeSystemCredential(payloadUtf8, targetName = UNIFIED_CRED_TARGET) {
  const resolvedTarget = targetName || UNIFIED_CRED_TARGET;
  const resolvedUser = resolvedTarget === LEGACY_CRED_TARGET ? LEGACY_CRED_USER : UNIFIED_CRED_USER;
  const normalizedPayload = normalizeCredentialPayloadForTarget(payloadUtf8, resolvedTarget);
  vault.runBridge(
    'write',
    normalizedPayload,
    '写入系统凭据失败',
    ['-TargetName', resolvedTarget, '-UserName', resolvedUser]
  );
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
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, STATE_PBTXT_PATH);
      return;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
        // Brief sync wait for Windows file handle release right after process exit
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        continue;
      }
      break;
    }
  }
  try {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  } catch {}
  throw lastErr;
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

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, ...options }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function getAntigravityPids() {
  try {
    const { stdout } = await execFileAsync(
      'tasklist',
      ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 8000 }
    );
    const pids = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('"')) continue;
      // CSV format: "Antigravity.exe","12345","Console","1","100,000 K"
      const match = /^"([^"]+)","(\d+)"/.exec(line);
      if (!match) continue;
      if (match[1].toLowerCase() !== 'antigravity.exe') continue;
      const pid = parseInt(match[2], 10);
      if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntilNoAntigravity(timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(intervalMs);
    const pids = await getAntigravityPids();
    if (pids.length === 0) return [];
  }
  return getAntigravityPids();
}

async function closeAntigravityGracefully(timeoutMs = 5000) {
  let pids = await getAntigravityPids();
  if (pids.length === 0) return { hadProcess: false, forced: false };

  // Ask Antigravity windows to close gracefully first (WM_CLOSE via taskkill without /F)
  try {
    await execFileAsync('taskkill', ['/IM', 'Antigravity.exe'], { timeout: 5000 });
  } catch {}

  pids = await waitUntilNoAntigravity(timeoutMs, 250);
  if (pids.length === 0) {
    await sleep(250);
    return { hadProcess: true, forced: false };
  }

  // Force kill remaining Antigravity process trees with retries to handle child respawns & slow OS teardown
  const maxForceRounds = 3;
  for (let round = 0; round < maxForceRounds; round++) {
    try {
      await execFileAsync('taskkill', ['/F', '/T', '/IM', 'Antigravity.exe'], { timeout: 6000 });
    } catch {}

    pids = await getAntigravityPids();
    if (pids.length > 0) {
      for (const pid of pids) {
        try {
          await execFileAsync('taskkill', ['/F', '/T', '/PID', String(pid)], { timeout: 5000 });
        } catch {}
      }
    }

    pids = await waitUntilNoAntigravity(3000, 250);
    if (pids.length === 0) {
      await sleep(250);
      return { hadProcess: true, forced: true };
    }
  }

  throw new Error(
    `仍有 ${pids.length} 个 Antigravity 进程无法关闭（PID: ${pids.join(', ')}），可能以管理员权限运行，请手动关闭后重试。`
  );
}

function clearStaleDevToolsActivePort() {
  try {
    if (fs.existsSync(DEVTOOLS_PORT_PATH)) {
      fs.unlinkSync(DEVTOOLS_PORT_PATH);
    }
  } catch {}
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function resolveNodeExe() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'node';
}

function fetchLocalCdpTargets(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/json/list', timeout: timeoutMs },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > 1024 * 1024) req.destroy();
        });
        res.on('end', () => {
          try {
            const list = JSON.parse(data);
            resolve(Array.isArray(list) ? list : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

async function waitForInjectableCdpPage(timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(DEVTOOLS_PORT_PATH)) {
        const firstLine = fs.readFileSync(DEVTOOLS_PORT_PATH, 'utf8').split(/\r?\n/)[0];
        const port = Number(String(firstLine || '').trim());
        if (Number.isInteger(port) && port > 0 && port < 65536) {
          const targets = await fetchLocalCdpTargets(port, 1000);
          if (
            Array.isArray(targets) &&
            targets.some(
              (t) =>
                t &&
                t.type === 'page' &&
                t.webSocketDebuggerUrl &&
                /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/|vscode-file:\/\/)/i.test(t.url || '')
            )
          ) {
            return port;
          }
        }
      }
    } catch {}
    await sleep(350);
  }
  return null;
}

function ensureThemeDaemonRunning(nodeExe) {
  try {
    if (fs.existsSync(THEME_LITE_PID_FILE)) {
      const pid = Number.parseInt(fs.readFileSync(THEME_LITE_PID_FILE, 'utf8').trim(), 10);
      if (isPidAlive(pid)) return true;
    }
  } catch {}
  try {
    const daemonChild = spawn(
      nodeExe,
      [THEME_LITE_DAEMON, '--keep-alive', '--root', THEME_LITE_ROOT],
      {
        cwd: THEME_LITE_ROOT,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }
    );
    daemonChild.unref();
    return true;
  } catch {
    return false;
  }
}

async function ensureThemePluginSynced(config, onProgress = () => {}) {
  if (!config.enableCdpArgs || !fs.existsSync(THEME_LITE_DAEMON)) {
    return null;
  }
  const nodeExe = resolveNodeExe();
  ensureThemeDaemonRunning(nodeExe);

  onProgress('正在等待客户端就绪并同步美化插件...');
  const readyPort = await waitForInjectableCdpPage(12000);
  if (!readyPort) return false;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { stdout } = await execFileAsync(
        nodeExe,
        [THEME_LITE_DAEMON, '--once', '--root', THEME_LITE_ROOT, '--json'],
        { cwd: THEME_LITE_ROOT, encoding: 'utf8', timeout: 8000 }
      );
      const parsed = JSON.parse(String(stdout || '{}'));
      if (parsed && parsed.ok) return true;
    } catch {}
    if (attempt === 0) await sleep(700);
  }
  return false;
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
    cwd: path.dirname(exe),
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
  return { exe, args };
}

function acquireLock() {
  vault.ensureDirs();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(vault.LOCK_FILE, `${process.pid}:${Date.now()}`, { encoding: 'utf8', flag: 'wx' });
      return;
    } catch (err) {
      if (err && err.code === 'EEXIST' && attempt === 0) {
        try {
          const stat = fs.statSync(vault.LOCK_FILE);
          // Stale lock > 60s
          if (Date.now() - stat.mtimeMs >= 60000) {
            fs.unlinkSync(vault.LOCK_FILE);
            continue;
          }
        } catch {}
        throw new Error('另一个切号操作正在进行中，请稍候。');
      }
      throw err;
    }
  }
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

async function syncCurrentAccountQuota(options = {}) {
  const cur = options.current || getCurrentSystemStatus();
  if (!cur.loggedIn) {
    return { ok: false, loggedIn: false, unmatched: false, source: null, reason: '未检测到登录态', quota: null };
  }
  const res = await quota.readLiveQuotaDetailed({
    timeoutMs: options.timeoutMs ?? 3000,
    forceRefresh: Boolean(options.forceRefresh)
  });
  if (!res.quota) {
    return {
      ok: false,
      loggedIn: true,
      unmatched: false,
      source: null,
      reason: res.reason || '未能读取实时配额',
      quota: null
    };
  }
  const updated = vault.updateQuotaByIdentity({ email: cur.email, fingerprint: cur.fingerprint }, res.quota);
  if (!updated) {
    return {
      ok: false,
      loggedIn: true,
      unmatched: true,
      source: res.source,
      reason: '当前账号尚未存档',
      quota: res.quota
    };
  }
  return {
    ok: true,
    loggedIn: true,
    unmatched: false,
    source: res.source,
    reason: null,
    quota: res.quota
  };
}

async function captureCurrentAccount(label) {
  const credStr = readSystemCredential();
  if (!credStr) {
    throw new Error('当前 Windows 凭据库中未检测到 Antigravity 登录态，请先在原版 Antigravity 中完成登录。');
  }
  const stateBuf = readCurrentStatePbtxt();
  const liveQuota = await quota.readLiveQuota({ timeoutMs: 2500 });
  return vault.upsertAccount({
    label,
    credJsonStr: credStr,
    source: 'capture',
    statePbtxtBuf: stateBuf,
    quota: liveQuota
  });
}

async function switchToAccount(accountId, onProgress = () => {}) {
  acquireLock();
  try {
    const config = vault.loadConfig();
    if (!detectAntigravityExe(config.antigravityExe)) {
      throw new Error('未找到 Antigravity.exe，请在设置中手动指定路径。');
    }
    const target = vault.getAccountCredential(accountId);

    onProgress('正在记录当前账号剩余额度与重置时间...');
    const preSwitchQuota = await quota.readLiveQuota({ timeoutMs: 3000 });

    onProgress('正在优雅关闭 Antigravity 进程...');
    const closeInfo = await closeAntigravityGracefully(5000);

    onProgress('正在同步当前账号最新凭据并生成回滚点...');
    const currentCredInfo = readSystemCredentialDetailed();
    const currentCred = currentCredInfo ? currentCredInfo.payload : null;
    const writeTargetName = currentCredInfo ? currentCredInfo.targetName : UNIFIED_CRED_TARGET;
    const currentState = readCurrentStatePbtxt();

    if (currentCred) {
      // Save rollback snapshot
      if (config.autoBackupBeforeSwitch) {
        vault.saveRollbackSnapshot(currentCred, currentState);
      }
      // Write back latest refreshed token & recorded quota to currently active slot if it exists in vault
      const curEmail = vault.extractEmailFromCredJson(currentCred);
      const curFp = vault.fingerprintCred(currentCred);
      const all = vault.listAccounts();
      const matched = all.find((a) => (curEmail && a.email === curEmail) || a.fingerprint === curFp);
      if (matched) {
        vault.upsertAccount({
          label: matched.label,
          credJsonStr: currentCred,
          source: matched.source,
          statePbtxtBuf: currentState,
          quota: preSwitchQuota
        });
      }
    }

    onProgress('正在写入目标账号本地凭据...');
    writeSystemCredential(target.credJsonStr, writeTargetName);

    if (config.syncStatePbtxt && fs.existsSync(target.statePath)) {
      onProgress('正在还原目标账号本地状态文件...');
      const buf = fs.readFileSync(target.statePath);
      writeCurrentStatePbtxt(buf);
    }

    vault.markSwitched(accountId);

    onProgress('正在拉起原版 Antigravity...');
    clearStaleDevToolsActivePort();
    const launchInfo = launchAntigravity(config);
    const themeSynced = await ensureThemePluginSynced(config, onProgress);

    return {
      ok: true,
      account: vault.listAccounts().find((a) => a.id === accountId),
      recordedQuota: Boolean(preSwitchQuota),
      themeSynced,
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
    if (!detectAntigravityExe(config.antigravityExe)) {
      throw new Error('未找到 Antigravity.exe，请在设置中手动指定路径。');
    }
    const snap = vault.loadRollbackSnapshot();

    onProgress('正在关闭 Antigravity 进程...');
    await closeAntigravityGracefully(5000);

    onProgress('正在还原切换前凭据快照...');
    const currentCredInfo = readSystemCredentialDetailed();
    const writeTargetName = currentCredInfo ? currentCredInfo.targetName : UNIFIED_CRED_TARGET;
    writeSystemCredential(snap.credJsonStr, writeTargetName);

    if (config.syncStatePbtxt && snap.stateBuf) {
      onProgress('正在还原切换前状态文件...');
      writeCurrentStatePbtxt(snap.stateBuf);
    }

    onProgress('正在重新拉起原版 Antigravity...');
    clearStaleDevToolsActivePort();
    const launchInfo = launchAntigravity(config);
    const themeSynced = await ensureThemePluginSynced(config, onProgress);
    return { ok: true, themeSynced, launchInfo };
  } finally {
    releaseLock();
  }
}

module.exports = {
  STATE_PBTXT_PATH,
  detectAntigravityExe,
  getAntigravityPids,
  readSystemCredential,
  readSystemCredentialDetailed,
  getCurrentSystemStatus,
  syncCurrentAccountQuota,
  captureCurrentAccount,
  switchToAccount,
  rollbackLastSwitch
};
