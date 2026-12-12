let state = null;
let showFullEmail = false;
let modalCallback = null;
let isRefreshing = false;

const el = (id) => document.getElementById(id);

function showToast(msg, isError = false) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), isError ? 5000 : 3200);
}

function setBusy(visible, text = '正在执行本地切号...') {
  el('busy-text').textContent = text;
  el('busy-overlay').classList.toggle('hidden', !visible);
}

function formatTime(iso) {
  if (!iso) return '从未切换';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatShortDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay) return `今天 ${hm}`;
  if (isTomorrow) return `明天 ${hm}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function formatCountdown(msDiff) {
  if (msDiff <= 0) return '已重置';
  const totalMin = Math.floor(msDiff / 60000);
  if (totalMin < 1) return '<1分钟后';
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days >= 1) return hours > 0 ? `${days}天${hours}小时后` : `${days}天后`;
  if (hours >= 1) return mins > 0 ? `${hours}小时${mins}分后` : `${hours}小时后`;
  return `${mins}分钟后`;
}

function formatPct(pct) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '--';
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function renderQuotaBucket(winLabel, bucket, nowMs) {
  if (!bucket) return '';
  const resetMs = bucket.resetAt ? new Date(bucket.resetAt).getTime() : null;
  const hasValidReset = Number.isFinite(resetMs);
  const isReset = hasValidReset && resetMs <= nowMs;
  const displayPct = isReset ? 100 : Math.max(0, Math.min(100, Number(bucket.remainingPct) || 0));
  const levelClass = displayPct >= 50 ? 'high' : displayPct >= 20 ? 'mid' : 'low';

  let resetText = '满额';
  let resetClass = 'quota-reset muted';
  let titleText = `${winLabel} 剩余 ${formatPct(displayPct)}`;

  if (isReset) {
    resetText = '已重置';
    resetClass = 'quota-reset ready';
    titleText = `已超过重置时间（${formatTime(bucket.resetAt)}），当前应已恢复满额`;
  } else if (hasValidReset) {
    resetText = `${formatShortDateTime(bucket.resetAt)} 重置`;
    resetClass = 'quota-reset';
    titleText = `重置时间：${formatTime(bucket.resetAt)}（约 ${formatCountdown(resetMs - nowMs)}重置）`;
  }

  return `
    <div class="quota-bucket" title="${escapeHtml(titleText)}">
      <div class="quota-bucket-top">
        <span class="quota-win">${escapeHtml(winLabel)}</span>
        <span class="quota-pct ${levelClass}">${formatPct(displayPct)}</span>
      </div>
      <div class="quota-bar-track">
        <div class="quota-bar-fill ${levelClass}" style="width: ${displayPct}%"></div>
      </div>
      <div class="${resetClass}">${escapeHtml(resetText)}</div>
    </div>
  `;
}

function renderQuotaPanel(acc) {
  const q = acc.quota;
  if (!q || !Array.isArray(q.groups) || q.groups.length === 0) {
    return `<div class="card-quota empty">暂无配额记录（切号或刷新时自动记录）</div>`;
  }
  const nowMs = Date.now();
  const recordedText = q.recordedAt ? `记录于 ${formatShortDateTime(q.recordedAt)}` : '';
  const groupsHtml = q.groups
    .map((g) => {
      const fiveHtml = renderQuotaBucket('5小时', g.fiveHour, nowMs);
      const weekHtml = renderQuotaBucket('1周', g.weekly, nowMs);
      if (!fiveHtml && !weekHtml) return '';
      return `
        <div class="quota-group">
          <div class="quota-group-name">${escapeHtml(g.name || 'Models')}</div>
          <div class="quota-buckets">${fiveHtml}${weekHtml}</div>
        </div>
      `;
    })
    .filter(Boolean)
    .join('');

  if (!groupsHtml) {
    return `<div class="card-quota empty">暂无配额记录（切号或刷新时自动记录）</div>`;
  }

  return `
    <div class="card-quota">
      <div class="quota-header">
        <span>剩余额度与充值时间</span>
        <span class="quota-recorded" title="${escapeHtml(formatTime(q.recordedAt))}">${escapeHtml(recordedText)}</span>
      </div>
      <div class="quota-groups">${groupsHtml}</div>
    </div>
  `;
}

function render(overview) {
  state = overview;
  const { accounts, current, legacy, rollback } = overview;

  // Current status banner
  if (current.loggedIn) {
    const matched = accounts.find(
      (a) => (current.email && a.email === current.email) || a.fingerprint === current.fingerprint
    );
    const displayMail = showFullEmail
      ? current.email || '未知邮箱'
      : matched?.maskedEmail || current.email || '已登录';
    el('current-account-text').textContent = matched
      ? `${matched.label}  (${displayMail})`
      : `${displayMail}  [未存档]`;
  } else {
    el('current-account-text').textContent = '未检测到 Antigravity 登录凭据';
  }

  // Legacy import banner: show if legacy has accounts and vault has < legacy count
  const showLegacy = legacy.available && accounts.length < legacy.count;
  el('legacy-banner').classList.toggle('hidden', !showLegacy);
  if (showLegacy) {
    el('legacy-desc').textContent = `在 .antigravity_tools 中检测到 ${legacy.count} 个历史账号，一键加密迁入后即可卸载 agy-switch。`;
  }

  // Rollback button
  el('btn-rollback').classList.toggle('hidden', !rollback);
  if (rollback) {
    el('btn-rollback').title = `回滚至 ${formatTime(rollback.savedAt)} (${rollback.maskedEmail})`;
  }

  // Accounts list
  el('account-count').textContent = String(accounts.length);
  const list = el('accounts-list');
  list.innerHTML = '';
  el('empty-state').classList.toggle('hidden', accounts.length > 0);

  for (const acc of accounts) {
    const isActive =
      current.loggedIn &&
      ((current.email && acc.email === current.email) || acc.fingerprint === current.fingerprint);

    const card = document.createElement('div');
    card.className = `account-card${isActive ? ' active' : ''}`;

    const mailText = showFullEmail ? acc.email || '未知邮箱' : acc.maskedEmail;
    const srcText = acc.source === 'imported' ? '迁移导入' : '本地采集';
    const stateChip = acc.hasStateBackup ? '含状态快照' : '纯凭据';

    card.innerHTML = `
      <div class="card-top">
        <div>
          <div class="card-title">
            <span>${escapeHtml(acc.label)}</span>
            ${isActive ? '<span class="active-tag">当前使用中</span>' : ''}
          </div>
          <div class="card-email">${escapeHtml(mailText)}</div>
        </div>
      </div>
      <div class="card-meta">
        <span class="meta-chip">${srcText}</span>
        <span class="meta-chip">${stateChip}</span>
        <span class="meta-chip">上次切换：${formatTime(acc.lastSwitchedAt)}</span>
      </div>
      ${renderQuotaPanel(acc)}
      <div class="card-actions">
        <button class="btn ${isActive ? 'ghost' : 'primary'} small btn-switch" ${isActive ? 'disabled' : ''}>
          ${isActive ? '当前已激活' : '切换到此账号'}
        </button>
        <div class="card-sub-actions">
          <button class="btn ghost small btn-rename">改名</button>
          <button class="btn danger small btn-delete">删除</button>
        </div>
      </div>
    `;

    card.querySelector('.btn-switch').addEventListener('click', () => handleSwitch(acc));
    card.querySelector('.btn-rename').addEventListener('click', () => handleRename(acc));
    card.querySelector('.btn-delete').addEventListener('click', () => handleDelete(acc));
    list.appendChild(card);
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function openTextModal({ title, desc, value = '', placeholder = '', onConfirm }) {
  el('modal-title').textContent = title;
  el('modal-desc').textContent = desc;
  const input = el('modal-input');
  input.value = value;
  input.placeholder = placeholder;
  modalCallback = onConfirm;
  el('modal-overlay').classList.remove('hidden');
  setTimeout(() => input.focus(), 30);
}

function closeTextModal() {
  el('modal-overlay').classList.add('hidden');
  modalCallback = null;
}

function formatClockTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function refresh({ manual = false } = {}) {
  if (isRefreshing) return;
  isRefreshing = true;
  const btn = el('btn-refresh');
  if (manual && btn) {
    btn.disabled = true;
    btn.textContent = '刷新中...';
  }
  try {
    const overview = await window.api.getOverview({ forceRefresh: manual });
    render(overview);
    if (manual) {
      const nowText = formatClockTime();
      const qs = overview.quotaSync;
      if (!overview.current?.loggedIn) {
        el('footer-status').textContent = `已刷新 (${nowText}) · 未检测到 Antigravity 登录态`;
        showToast('已刷新状态（未检测到 Antigravity 登录态）');
      } else if (qs?.ok) {
        el('footer-status').textContent = `已刷新 (${nowText}) · 已同步最新实时配额`;
        showToast('已刷新状态 · 已同步最新配额');
      } else if (qs?.unmatched) {
        el('footer-status').textContent = `已刷新 (${nowText}) · 当前账号尚未存档`;
        showToast('已刷新状态（当前账号尚未存档，可点击右上角采集）');
      } else {
        const reason = qs?.reason || '客户端未运行或尚未就绪';
        el('footer-status').textContent = `已刷新 (${nowText}) · 未获取到实时配额（${reason}）`;
        showToast(`已刷新状态 · 未获取到实时配额（${reason}）`, true);
      }
    }
  } catch (err) {
    showToast(`加载失败：${formatIpcError(err)}`, true);
  } finally {
    isRefreshing = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '刷新状态';
    }
  }
}

function formatIpcError(err) {
  const raw = err?.message ? String(err.message) : String(err || '未知错误');
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '');
}

async function handleSwitch(acc) {
  setBusy(true, `准备切换到「${acc.label}」...`);
  try {
    const res = await window.api.switchAccount(acc.id);
    render(res.overview);
    const quotaNote = res.recordedQuota ? ' · 已记录旧号配额' : '';
    const themeNote = res.themeSynced === true ? ' · 已同步美化插件' : '';
    el('footer-status').textContent = `已切换至 ${acc.label}（原版客户端已带参重启${quotaNote}${themeNote}）`;
    showToast(`已切换至「${acc.label}」${quotaNote}${themeNote}`);
  } catch (err) {
    showToast(`切号失败：${formatIpcError(err)}`, true);
  } finally {
    setBusy(false);
  }
}

function handleRename(acc) {
  openTextModal({
    title: '重命名账号槽位',
    desc: `修改「${acc.label}」的本地显示备注（不影响 Google 账号本身）。`,
    value: acc.label,
    onConfirm: async (val) => {
      const res = await window.api.renameAccount(acc.id, val);
      render(res.overview);
      showToast('备注已更新');
    }
  });
}

async function handleDelete(acc) {
  if (!confirm(`确定删除本地槽位「${acc.label}」？\n仅删除本工具内的加密副本，不会影响你的 Google 账号。`)) {
    return;
  }
  try {
    const res = await window.api.deleteAccount(acc.id);
    render(res.overview);
    showToast(`已移除槽位「${acc.label}」`);
  } catch (err) {
    showToast(`删除失败：${formatIpcError(err)}`, true);
  }
}

function openSettings() {
  if (!state) return;
  el('cfg-exe').value = state.config.antigravityExe || '';
  el('cfg-exe-hint').textContent = state.detectedExe
    ? `当前自动探测路径：${state.detectedExe}`
    : '未自动探测到 Antigravity.exe，请手动选择';
  el('cfg-cdp').checked = Boolean(state.config.enableCdpArgs);
  el('cfg-pbtxt').checked = Boolean(state.config.syncStatePbtxt);
  el('cfg-rollback').checked = Boolean(state.config.autoBackupBeforeSwitch);
  el('settings-overlay').classList.remove('hidden');
}

function bindEvents() {
  el('btn-min').addEventListener('click', () => window.api.minimize());
  el('btn-close').addEventListener('click', () => window.api.close());
  el('btn-refresh').addEventListener('click', () => refresh({ manual: true }));
  el('btn-open-dir').addEventListener('click', () => window.api.openDataDir());
  el('btn-settings').addEventListener('click', openSettings);

  el('btn-toggle-mask').addEventListener('click', () => {
    showFullEmail = !showFullEmail;
    el('btn-toggle-mask').textContent = showFullEmail ? '隐藏完整邮箱' : '显示完整邮箱';
    if (state) render(state);
  });

  el('btn-capture').addEventListener('click', () => {
    const defName = state?.current?.email ? state.current.email.split('@')[0] : '';
    openTextModal({
      title: '采集当前 Antigravity 账号',
      desc: '直接从 Windows 系统凭据库读取当前已登录的账号，并通过 DPAPI 加密存入本地，全程零联网。',
      value: defName,
      placeholder: '例如：主力 Pro / 备用号',
      onConfirm: async (val) => {
        const res = await window.api.captureAccount(val);
        render(res.overview);
        showToast(`已加密保存「${res.saved.label}」`);
      }
    });
  });

  el('btn-import-legacy').addEventListener('click', async () => {
    setBusy(true, '正在纯本地读取并 DPAPI 加密迁入历史账号...');
    try {
      const res = await window.api.importLegacy();
      render(res.overview);
      showToast(`已成功导入 ${res.imported.length} 个账号（纯本地迁移）`);
    } catch (err) {
      showToast(`导入失败：${formatIpcError(err)}`, true);
    } finally {
      setBusy(false);
    }
  });

  el('btn-rollback').addEventListener('click', async () => {
    if (!confirm('确定回滚到上一次切号前的账号凭据并重启 Antigravity？')) return;
    setBusy(true, '正在回滚上次切号...');
    try {
      const res = await window.api.rollbackSwitch();
      render(res.overview);
      showToast('已回滚至切换前状态');
    } catch (err) {
      showToast(`回滚失败：${formatIpcError(err)}`, true);
    } finally {
      setBusy(false);
    }
  });

  // Modal controls
  el('modal-cancel').addEventListener('click', closeTextModal);
  el('modal-confirm').addEventListener('click', async () => {
    const val = el('modal-input').value.trim();
    const cb = modalCallback;
    closeTextModal();
    if (cb) {
      try {
        await cb(val);
      } catch (err) {
        showToast(formatIpcError(err), true);
      }
    }
  });
  el('modal-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el('modal-confirm').click();
    if (e.key === 'Escape') closeTextModal();
  });

  // Settings modal
  el('settings-cancel').addEventListener('click', () => el('settings-overlay').classList.add('hidden'));
  el('btn-pick-exe').addEventListener('click', async () => {
    const picked = await window.api.pickExe();
    if (picked) el('cfg-exe').value = picked;
  });
  el('settings-save').addEventListener('click', async () => {
    try {
      const res = await window.api.saveConfig({
        antigravityExe: el('cfg-exe').value.trim(),
        enableCdpArgs: el('cfg-cdp').checked,
        syncStatePbtxt: el('cfg-pbtxt').checked,
        autoBackupBeforeSwitch: el('cfg-rollback').checked
      });
      render(res.overview);
      el('settings-overlay').classList.add('hidden');
      showToast('设置已保存');
    } catch (err) {
      showToast(`保存失败：${formatIpcError(err)}`, true);
    }
  });

  window.api.onSwitchProgress((text) => {
    el('busy-text').textContent = text;
  });
}

bindEvents();
refresh();
setInterval(() => {
  if (state && !document.hidden) render(state);
}, 60000);
