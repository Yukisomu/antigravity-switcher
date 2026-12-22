const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const vault = require('./vault');

const LEGACY_TOOLS_DIR = path.join(os.homedir(), '.antigravity_tools');
const LEGACY_ACCOUNTS_DIR = path.join(LEGACY_TOOLS_DIR, 'accounts');

function toRfc3339WithLocalOffset(unixSec) {
  const d = new Date((Number(unixSec) || Math.floor(Date.now() / 1000)) * 1000);
  const tzMin = -d.getTimezoneOffset();
  const sign = tzMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzMin);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const hh = pad(Math.floor(absMin / 60));
  const mm = pad(absMin % 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.0000000${sign}${hh}:${mm}`;
}

function detectLegacyAccounts() {
  if (!fs.existsSync(LEGACY_ACCOUNTS_DIR)) {
    return { available: false, count: 0, dir: LEGACY_ACCOUNTS_DIR };
  }
  const files = fs.readdirSync(LEGACY_ACCOUNTS_DIR).filter((f) => f.endsWith('.json'));
  return { available: files.length > 0, count: files.length, dir: LEGACY_ACCOUNTS_DIR };
}

function importFromLegacyTools(currentSystemCredStr = null) {
  if (!fs.existsSync(LEGACY_ACCOUNTS_DIR)) {
    throw new Error(`未找到历史目录：${LEGACY_ACCOUNTS_DIR}`);
  }

  // If current system credential exists, prefer matching exact writer_id / auth_method
  let defaultAuthMethod = 'consumer';
  let currentEmail = '';
  let defaultUnified = true;
  if (currentSystemCredStr) {
    try {
      const parsed = JSON.parse(currentSystemCredStr);
      if (parsed.auth_method) defaultAuthMethod = parsed.auth_method;
      currentEmail = (parsed.id_token_email || '').trim().toLowerCase();
      if (typeof parsed.unified === 'boolean') defaultUnified = parsed.unified;
    } catch {}
  }

  const files = fs.readdirSync(LEGACY_ACCOUNTS_DIR).filter((f) => f.endsWith('.json'));
  if (files.length === 0) {
    throw new Error('历史目录中没有可导入的账号文件。');
  }

  const imported = [];
  const skipped = [];

  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(LEGACY_ACCOUNTS_DIR, file), 'utf8'));
      const email = (raw.email || raw.token?.email || '').trim().toLowerCase();
      const refreshToken = raw.token?.refresh_token || '';
      const accessToken = raw.token?.access_token || '';

      if (!email || !refreshToken) {
        skipped.push({ file, reason: '缺少 email 或 refresh_token' });
        continue;
      }

      // If this account is currently active in Windows Credential Manager, use the exact live system credential!
      let credJsonStr;
      if (currentSystemCredStr && currentEmail && currentEmail === email) {
        credJsonStr = currentSystemCredStr;
      } else {
        const writerId =
          raw.device_profile?.machine_id ||
          crypto.randomBytes(32).toString('base64url');
        const desktopCred = {
          token: {
            access_token: accessToken,
            token_type: raw.token?.token_type || 'Bearer',
            refresh_token: refreshToken,
            expiry: toRfc3339WithLocalOffset(raw.token?.expiry_timestamp),
            expires_in: Number(raw.token?.expires_in) || 3599
          },
          auth_method: defaultAuthMethod,
          id_token_email: email,
          writer_id: writerId,
          ...(defaultUnified ? { unified: true } : {})
        };
        credJsonStr = JSON.stringify(desktopCred);
      }

      const tier = raw.quota?.subscription_tier || '';
      const baseName = raw.name && raw.name.trim() ? raw.name.trim() : email.split('@')[0];
      const label = tier ? `${baseName} (${tier})` : baseName;

      const saved = vault.upsertAccount({
        label,
        credJsonStr,
        source: 'imported'
      });
      imported.push(saved);
    } catch (err) {
      skipped.push({ file, reason: err.message });
    }
  }

  return { imported, skipped };
}

module.exports = {
  LEGACY_TOOLS_DIR,
  detectLegacyAccounts,
  importFromLegacyTools
};
