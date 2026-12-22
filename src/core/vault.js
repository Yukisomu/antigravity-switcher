const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const BRIDGE_SCRIPT = path
  .join(__dirname, 'cred-bridge.ps1')
  .replace('app.asar', 'app.asar.unpacked');

let cachedShell = null;
function getShell() {
  if (cachedShell) return cachedShell;
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', timeout: 5000 });
    cachedShell = 'pwsh';
  } catch {
    cachedShell = 'powershell';
  }
  return cachedShell;
}

const DATA_DIR = path.join(os.homedir(), '.agy_offline_switch');
const STATES_DIR = path.join(DATA_DIR, 'states');
const ROLLBACK_DIR = path.join(DATA_DIR, 'rollback');
const VAULT_FILE = path.join(DATA_DIR, 'vault.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const LOCK_FILE = path.join(DATA_DIR, 'switch.lock');

const DEFAULT_CONFIG = {
  antigravityExe: '',
  enableCdpArgs: true,
  cdpArgs: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  extraArgs: [],
  syncStatePbtxt: true,
  autoBackupBeforeSwitch: true
};

function ensureDirs() {
  for (const dir of [DATA_DIR, STATES_DIR, ROLLBACK_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function runBridge(action, inputText, fallbackErr = 'Windows 凭据桥接调用失败', extraArgs = []) {
  const opts = { encoding: 'utf8', timeout: 15000, windowsHide: true };
  if (inputText !== undefined) opts.input = inputText;
  let out = '';
  try {
    out = execFileSync(
      getShell(),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE_SCRIPT, '-Action', action, ...extraArgs],
      opts
    ).trim();
  } catch (err) {
    const rawOut = (err && err.stdout ? String(err.stdout) : '').trim();
    if (rawOut) {
      let parsedErr = null;
      try {
        const parsed = JSON.parse(rawOut);
        if (parsed && parsed.error) parsedErr = parsed.error;
      } catch {}
      if (parsedErr) throw new Error(parsedErr);
    }
    throw new Error(err?.message || fallbackErr);
  }
  const parsed = JSON.parse(out);
  if (!parsed.ok) throw new Error(parsed.error || fallbackErr);
  return parsed;
}

function encryptText(plainText) {
  const parsed = runBridge('protect', plainText, 'Windows DPAPI 加密失败');
  return `dpapi:${parsed.data}`;
}

function decryptText(cipherStr) {
  if (!cipherStr || !cipherStr.startsWith('dpapi:')) {
    throw new Error('该账号槽位为旧版密钥格式，请点击「一键离线导入」或重新「采集当前账号」刷新。');
  }
  const b64 = cipherStr.slice(6);
  const parsed = runBridge('unprotect', b64, 'Windows DPAPI 解密失败');
  return parsed.data;
}

function atomicWriteJson(filePath, obj) {
  ensureDirs();
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadConfig() {
  ensureDirs();
  if (!fs.existsSync(CONFIG_FILE)) {
    atomicWriteJson(CONFIG_FILE, DEFAULT_CONFIG);
    return { ...DEFAULT_CONFIG };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      cdpArgs: Array.isArray(raw.cdpArgs) ? raw.cdpArgs : DEFAULT_CONFIG.cdpArgs,
      extraArgs: Array.isArray(raw.extraArgs) ? raw.extraArgs : []
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(patch) {
  const next = { ...loadConfig(), ...patch };
  atomicWriteJson(CONFIG_FILE, next);
  return next;
}

function loadVaultRaw() {
  ensureDirs();
  if (!fs.existsSync(VAULT_FILE)) {
    const init = { version: 1, accounts: [] };
    atomicWriteJson(VAULT_FILE, init);
    return init;
  }
  const data = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
  if (!Array.isArray(data.accounts)) data.accounts = [];
  return data;
}

function saveVaultRaw(vault) {
  atomicWriteJson(VAULT_FILE, vault);
}

function extractEmailFromCredJson(credJsonStr) {
  try {
    const parsed = JSON.parse(credJsonStr);
    return (parsed.id_token_email || parsed.email || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

function fingerprintCred(credJsonStr) {
  try {
    const parsed = JSON.parse(credJsonStr);
    const seed = `${(parsed.id_token_email || '').toLowerCase()}|${parsed.token?.refresh_token || ''}`;
    return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
  } catch {
    return crypto.createHash('sha256').update(credJsonStr).digest('hex').slice(0, 16);
  }
}

function maskEmail(email) {
  if (!email || !email.includes('@')) return email || '未知账号';
  const [name, domain] = email.split('@');
  if (name.length <= 2) return `${name[0] || '*'}*@${domain}`;
  return `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
}

function toPublicAccount(acc) {
  const statePath = path.join(STATES_DIR, `${acc.id}.pbtxt`);
  return {
    id: acc.id,
    label: acc.label,
    email: acc.email,
    maskedEmail: maskEmail(acc.email),
    fingerprint: acc.fingerprint,
    source: acc.source || 'capture',
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
    lastSwitchedAt: acc.lastSwitchedAt || null,
    hasStateBackup: fs.existsSync(statePath),
    quota: acc.quota || null
  };
}

function listAccounts() {
  const vault = loadVaultRaw();
  return vault.accounts.map(toPublicAccount);
}

function isValidQuotaSnapshot(quota) {
  return Boolean(quota && Array.isArray(quota.groups) && quota.groups.length > 0);
}

function upsertAccount({ label, credJsonStr, source = 'capture', statePbtxtBuf = null, quota = null }) {
  const vault = loadVaultRaw();
  const email = extractEmailFromCredJson(credJsonStr);
  const fp = fingerprintCred(credJsonStr);
  const now = new Date().toISOString();

  let existing = vault.accounts.find((a) => (email && a.email === email) || a.fingerprint === fp);
  if (existing) {
    existing.credEnc = encryptText(credJsonStr);
    existing.fingerprint = fp;
    if (email) existing.email = email;
    if (source && (source === 'capture' || !existing.source)) existing.source = source;
    if (label && label.trim()) existing.label = label.trim();
    if (isValidQuotaSnapshot(quota)) existing.quota = quota;
    existing.updatedAt = now;
  } else {
    existing = {
      id: crypto.randomUUID(),
      label: (label && label.trim()) || (email ? email.split('@')[0] : `账号 ${vault.accounts.length + 1}`),
      email,
      fingerprint: fp,
      source,
      credEnc: encryptText(credJsonStr),
      createdAt: now,
      updatedAt: now,
      lastSwitchedAt: null,
      quota: isValidQuotaSnapshot(quota) ? quota : null
    };
    vault.accounts.push(existing);
  }

  if (statePbtxtBuf && statePbtxtBuf.length > 0 && !isAllZeroBuffer(statePbtxtBuf)) {
    fs.writeFileSync(path.join(STATES_DIR, `${existing.id}.pbtxt`), statePbtxtBuf);
  }

  saveVaultRaw(vault);
  return toPublicAccount(existing);
}

function updateQuotaByIdentity({ email, fingerprint }, quota) {
  if (!isValidQuotaSnapshot(quota)) return null;
  const vault = loadVaultRaw();
  const acc = vault.accounts.find((a) => (email && a.email === email) || (fingerprint && a.fingerprint === fingerprint));
  if (!acc) return null;
  acc.quota = quota;
  acc.updatedAt = new Date().toISOString();
  saveVaultRaw(vault);
  return toPublicAccount(acc);
}

function getAccountCredential(id) {
  const vault = loadVaultRaw();
  const acc = vault.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('目标账号槽位不存在');
  return {
    meta: acc,
    credJsonStr: decryptText(acc.credEnc),
    statePath: path.join(STATES_DIR, `${acc.id}.pbtxt`)
  };
}

function renameAccount(id, newLabel) {
  const vault = loadVaultRaw();
  const acc = vault.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('账号槽位不存在');
  acc.label = (newLabel || '').trim() || acc.label;
  acc.updatedAt = new Date().toISOString();
  saveVaultRaw(vault);
  return toPublicAccount(acc);
}

function deleteAccount(id) {
  const vault = loadVaultRaw();
  const idx = vault.accounts.findIndex((a) => a.id === id);
  if (idx === -1) throw new Error('账号槽位不存在');
  vault.accounts.splice(idx, 1);
  saveVaultRaw(vault);
  const statePath = path.join(STATES_DIR, `${id}.pbtxt`);
  if (fs.existsSync(statePath)) {
    try { fs.unlinkSync(statePath); } catch {}
  }
  return true;
}

function markSwitched(id) {
  const vault = loadVaultRaw();
  const acc = vault.accounts.find((a) => a.id === id);
  if (acc) {
    acc.lastSwitchedAt = new Date().toISOString();
    saveVaultRaw(vault);
  }
}

function saveRollbackSnapshot(credJsonStr, statePbtxtBuf) {
  ensureDirs();
  const meta = {
    savedAt: new Date().toISOString(),
    email: extractEmailFromCredJson(credJsonStr),
    credEnc: encryptText(credJsonStr),
    hasState: false
  };
  const stateFile = path.join(ROLLBACK_DIR, 'last_state.pbtxt');
  if (statePbtxtBuf && statePbtxtBuf.length > 0 && !isAllZeroBuffer(statePbtxtBuf)) {
    fs.writeFileSync(stateFile, statePbtxtBuf);
    meta.hasState = true;
  }
  atomicWriteJson(path.join(ROLLBACK_DIR, 'last_before_switch.json'), meta);
}

function getRollbackInfo() {
  const metaFile = path.join(ROLLBACK_DIR, 'last_before_switch.json');
  if (!fs.existsSync(metaFile)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    return {
      savedAt: meta.savedAt,
      email: meta.email,
      maskedEmail: maskEmail(meta.email),
      hasState: Boolean(meta.hasState)
    };
  } catch {
    return null;
  }
}

function loadRollbackSnapshot() {
  const metaFile = path.join(ROLLBACK_DIR, 'last_before_switch.json');
  if (!fs.existsSync(metaFile)) {
    throw new Error('尚无可用的回滚快照（需至少执行过一次切号）。');
  }
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const stateFile = path.join(ROLLBACK_DIR, 'last_state.pbtxt');
  return {
    credJsonStr: decryptText(meta.credEnc),
    stateBuf: meta.hasState && fs.existsSync(stateFile) ? fs.readFileSync(stateFile) : null
  };
}

function isAllZeroBuffer(buf) {
  if (!buf || buf.length === 0) return true;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

module.exports = {
  DATA_DIR,
  LOCK_FILE,
  getShell,
  runBridge,
  ensureDirs,
  loadConfig,
  saveConfig,
  listAccounts,
  upsertAccount,
  getAccountCredential,
  renameAccount,
  deleteAccount,
  markSwitched,
  updateQuotaByIdentity,
  saveRollbackSnapshot,
  getRollbackInfo,
  loadRollbackSnapshot,
  extractEmailFromCredJson,
  fingerprintCred,
  isAllZeroBuffer
};
