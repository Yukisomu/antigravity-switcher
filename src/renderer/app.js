let state = null;
let showFullEmail = false;
let modalCallback = null;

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

async function refresh() {
  try {
    const overview = await window.api.getOverview();
    render(overview);
  } catch (err) {
    showToast(`加载失败：${formatIpcError(err)}`, true);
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
    el('footer-status').textContent = `已切换至 ${acc.label}（原版客户端已带参重启）`;
    showToast(`已切换至「${acc.label}」`);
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
  el('btn-refresh').addEventListener('click', () => refresh());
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
