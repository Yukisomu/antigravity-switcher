const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const vault = require('./vault');
const quota = require('./quota');

const STATE_PBTXT_PATH = path.join(os.homedir(), '.gemini', 'antigravity', 'antigravity_state.pbtxt');

function readSystemCredential() {
  const parsed = vault.runBridge('read', undefined, '读取系统凭据失败');
  return parsed.found ? parsed.payload : null;
}

function writeSystemCredential(payloadUtf8) {
  vault.runBridge('write', payloadUtf8, '写入系统凭据失败');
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
  const cur = getCurrentSystemStatus();
  if (!cur.loggedIn) return null;
  const liveQuota = await quota.readLiveQuota(options);
  if (!liveQuota) return null;
  vault.updateQuotaByIdentity({ email: cur.email, fingerprint: cur.fingerprint }, liveQuota);
  return liveQuota;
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
    const currentCred = readSystemCredential();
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
      recordedQuota: Boolean(preSwitchQuota),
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
  getAntigravityPids,
  readSystemCredential,
  getCurrentSystemStatus,
  syncCurrentAccountQuota,
  captureCurrentAccount,
  switchToAccount,
  rollbackLastSwitch
};
