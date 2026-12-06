const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const MAX_JSON_BYTES = 1024 * 1024;

function getJsonLocal(port, resource, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: resource, timeout: timeoutMs },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > MAX_JSON_BYTES) {
            req.destroy(new Error('响应体过大'));
          }
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(new Error('本地调试端点返回无效 JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('本地调试端点超时')));
    req.on('error', reject);
  });
}

async function discoverLocalHost(timeoutMs = 1500) {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [
    path.join(appData, 'Antigravity', 'DevToolsActivePort'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    path.join(os.homedir(), '.config', 'Antigravity', 'DevToolsActivePort')
  ];

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const firstLine = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0];
      const port = Number(String(firstLine || '').trim());
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      const targets = await getJsonLocal(port, '/json/list', timeoutMs);
      if (!Array.isArray(targets)) continue;
      const target =
        targets.find((t) => t && t.type === 'page' && /^https?:\/\/127\.0\.0\.1:\d+\//.test(t.url || '')) ||
        targets.find((t) => t && t.type === 'page');
      const wsUrl = target && target.webSocketDebuggerUrl;
      if (wsUrl && /^ws:\/\/(127\.0\.0\.1|localhost):\d+\//.test(wsUrl)) {
        return { port, wsUrl };
      }
    } catch {
      // Ignore stale port file or unreachable instance
    }
  }
  return null;
}

function evalInLocalCdp(wsUrl, expression, timeoutMs = 3000) {
  if (typeof WebSocket !== 'function') {
    return Promise.reject(new Error('当前运行环境缺少原生 WebSocket'));
  }
  if (!/^ws:\/\/(127\.0\.0\.1|localhost):\d+\//.test(wsUrl)) {
    return Promise.reject(new Error('仅允许连接本机回环调试端口'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let ws = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws) {
        try {
          ws.close();
        } catch {}
      }
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => finish(new Error('CDP 查询超时')), timeoutMs);

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      finish(err);
      return;
    }

    ws.addEventListener('open', () => {
      try {
        ws.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true }
          })
        );
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== 1) return;
        if (msg.error) {
          finish(new Error(msg.error.message || 'CDP 调用失败'));
          return;
        }
        if (msg.result && msg.result.exceptionDetails) {
          const ex = msg.result.exceptionDetails;
          finish(new Error(ex.exception?.description || ex.text || '宿主脚本异常'));
          return;
        }
        finish(null, msg.result?.result?.value);
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener('error', () => finish(new Error('CDP 连接失败')));
    ws.addEventListener('close', () => finish(new Error('CDP 连接已关闭')));
  });
}

function parseResetIso(secondsRaw, nanosRaw) {
  if (secondsRaw == null || secondsRaw === '') return null;
  const sec = Number(secondsRaw);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const nanos = nanosRaw != null ? Number(nanosRaw) : 0;
  const ms = sec * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeQuotaGroups(rawGroups) {
  if (!Array.isArray(rawGroups)) return [];
  const normalized = [];

  for (const g of rawGroups) {
    if (!g || !Array.isArray(g.buckets)) continue;
    const rawName = String(g.displayName || '').trim();
    const lower = rawName.toLowerCase();
    let id = lower || `group_${normalized.length}`;
    let name = rawName || 'Models';

    if (lower.includes('gemini')) {
      id = 'gemini';
      name = 'Gemini';
    } else if (lower.includes('claude') || lower.includes('gpt')) {
      id = 'third_party';
      name = 'Claude / GPT';
    }

    let fiveHour = null;
    let weekly = null;

    for (const b of g.buckets) {
      if (!b || b.disabled) continue;
      if (b.remainingCase !== 'remainingFraction') continue;
      const v = Number(b.remainingValue);
      if (!Number.isFinite(v) || v < 0 || v > 1) continue;

      const pct = Math.round(v * 1000) / 10;
      const resetAt = parseResetIso(b.resetSeconds, b.resetNanos);
      const entry = { remainingPct: pct, resetAt };

      const win = String(b.window || '').toLowerCase();
      const bid = String(b.bucketId || '').toLowerCase();
      if (win === '5h' || bid.includes('5h')) {
        fiveHour = entry;
      } else if (win === 'weekly' || bid.includes('weekly')) {
        weekly = entry;
      }
    }

    if (fiveHour || weekly) {
      normalized.push({ id, name, fiveHour, weekly });
    }
  }

  const order = { gemini: 0, third_party: 1 };
  normalized.sort((a, b) => (order[a.id] ?? 9) - (order[b.id] ?? 9));
  return normalized;
}

function buildHostQuotaExpr(forceRefresh) {
  return `(async () => {
    let service = window.__cloudCodeService;
    if (!service && typeof document !== 'undefined') {
      const seen = new Set();
      for (const el of document.querySelectorAll('*')) {
        const k = Object.keys(el).find((key) => key.startsWith('__reactFiber$'));
        if (!k) continue;
        let f = el[k];
        while (f && !seen.has(f)) {
          seen.add(f);
          if (f.memoizedProps) {
            for (const propKey of Object.keys(f.memoizedProps)) {
              const val = f.memoizedProps[propKey];
              if (val && typeof val.retrieveUserQuotaSummary === 'function') {
                service = val;
                window.__cloudCodeService = service;
                break;
              }
            }
          }
          if (service) break;
          f = f.return;
        }
        if (service) break;
      }
    }
    if (!service || typeof service.retrieveUserQuotaSummary !== 'function') {
      return { ok: false, groups: [] };
    }
    const resp = await service.retrieveUserQuotaSummary(undefined, ${Boolean(forceRefresh)});
    const rawGroups = resp?.response?.groups || resp?.groups || [];
    const groups = rawGroups.map((g) => ({
      displayName: g?.displayName ?? null,
      buckets: (g?.buckets || []).map((b) => ({
        bucketId: b?.bucketId ?? null,
        window: b?.window ?? null,
        disabled: Boolean(b?.disabled),
        remainingCase: b?.remaining?.case ?? null,
        remainingValue: b?.remaining?.value ?? null,
        resetSeconds: b?.resetTime?.seconds != null ? String(b.resetTime.seconds) : null,
        resetNanos: b?.resetTime?.nanos != null ? Number(b.resetTime.nanos) : null
      }))
    }));
    return { ok: true, groups };
  })()`;
}

async function readLiveQuota({ timeoutMs = 3000, forceRefresh = false } = {}) {
  try {
    const host = await discoverLocalHost(Math.min(1500, timeoutMs));
    if (!host) return null;
    const raw = await evalInLocalCdp(host.wsUrl, buildHostQuotaExpr(forceRefresh), timeoutMs);
    if (!raw || !raw.ok) return null;
    const groups = normalizeQuotaGroups(raw.groups);
    if (groups.length === 0) return null;
    return {
      recordedAt: new Date().toISOString(),
      groups
    };
  } catch {
    return null;
  }
}

module.exports = {
  readLiveQuota,
  normalizeQuotaGroups
};
