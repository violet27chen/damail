'use strict';

const DEFAULT_SERVER = 'http://172.18.27.24:8787';

const $ = (id) => document.getElementById(id);

let serverUrlCache = DEFAULT_SERVER;
let vaultState = { serverTimeMs: 0, receivedAt: 0, accounts: {} };
let allAccounts = [];
let renderedAccounts = [];
let filterTab = 'all';
let searchQuery = '';
let timerHandle = null;
let refreshingTotp = false;
let toastTimer = null;
const copiedUntil = {};

async function getServerUrl() {
  const { serverUrl } = await chrome.storage.local.get('serverUrl');
  const raw = (serverUrl || DEFAULT_SERVER).trim().replace(/\/+$/, '');
  serverUrlCache = raw || DEFAULT_SERVER;
  return serverUrlCache;
}

function setStatus(text, kind = '') {
  const el = $('status');
  el.className = `status${kind ? ` ${kind}` : ''}`;
  el.textContent = text;
}

function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 1400);
}

function headers() {
  return { 'x-damail': '1', 'x-damail-vip-ext': '1' };
}

function serverNow() {
  return Date.now() + (vaultState.serverTimeMs - vaultState.receivedAt);
}

function formatTotp(code) {
  const clean = String(code || '').replace(/\s+/g, '');
  return clean.length === 6 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : clean;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

async function fetchVault() {
  const res = await fetch(`${serverUrlCache}/api/admin/accounts/vault`, {
    headers: headers(),
    credentials: 'omit',
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const data = await res.json();
  vaultState = {
    serverTimeMs: data.serverTimeMs || Date.now(),
    receivedAt: Date.now(),
    accounts: data.accounts || {},
  };
  return vaultState;
}

async function loadAccounts() {
  const server = await getServerUrl();
  $('serverUrl').value = server;
  setStatus('正在加载账号…');
  try {
    const [accRes] = await Promise.all([
      fetch(`${server}/api/v1/accounts`, { headers: headers(), credentials: 'omit', cache: 'no-store' }),
      fetchVault().catch(() => null),
    ]);
    if (!accRes.ok) throw new Error(`接口返回 ${accRes.status}（请确认已连内网且平台处于免登录模式）`);
    const list = await accRes.json();
    allAccounts = Array.isArray(list) ? list.filter((a) => a && a.id && a.email) : [];
    renderedAccounts = allAccounts;
    renderFiltered();
    startTotpTicker();
  } catch (err) {
    setStatus(`连不上平台：${err.message}。请确认电脑已连内网、服务已启动。`, 'error');
    $('list').innerHTML = '';
  }
}

function filteredAccounts() {
  const q = searchQuery.trim().toLowerCase();
  return allAccounts.filter((a) => {
    if (filterTab === 'vip' && !a.vip) return false;
    if (filterTab === 'normal' && a.vip) return false;
    if (q && !String(a.email).toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderFiltered() {
  const container = $('list');
  container.innerHTML = '';
  const filtered = filteredAccounts();
  const vips = filtered.filter((a) => a.vip);
  const normals = filtered.filter((a) => !a.vip);
  renderedAccounts = allAccounts;

  if (!allAccounts.length) {
    setStatus('还没有账号，可先去平台添加邮箱。');
    return;
  }

  if (!filtered.length) {
    setStatus('没有匹配的邮箱账号。');
    return;
  }

  setStatus('');

  const appendGroup = (title, list, isVip) => {
    if (!list.length) return;
    const head = document.createElement('div');
    head.className = `group-head${isVip ? ' is-vip' : ''}`;
    head.textContent = `${title} (${list.length})`;
    container.appendChild(head);
    for (const a of list) container.appendChild(buildCard(a));
  };

  appendGroup('VIP 专属', vips, true);
  appendGroup('普通邮箱', normals, false);
  tickTotpTimers();
}

function buildCard(a) {
  const vaultEntry = vaultState.accounts[String(a.id)] || {};
  const totp = vaultEntry.totp || null;

  const card = document.createElement('div');
  card.className = `card${a.vip ? ' is-vip' : ''}`;
  card.dataset.accountCard = String(a.id);

  const top = document.createElement('div');
  top.className = 'card-top';
  const meta = document.createElement('div');
  meta.className = 'meta';

  const emailRow = document.createElement('div');
  emailRow.className = 'email-row';
  emailRow.title = '点击复制邮箱地址';
  const email = document.createElement('div');
  email.className = 'email';
  email.textContent = a.email;
  emailRow.appendChild(email);
  if (a.vip) {
    const badge = document.createElement('span');
    badge.className = 'vip-badge';
    badge.textContent = 'VIP';
    emailRow.appendChild(badge);
  }
  const copyTag = document.createElement('span');
  copyTag.className = 'copy-email-tag';
  copyTag.textContent = '复制';
  emailRow.appendChild(copyTag);
  emailRow.addEventListener('click', async () => {
    await copyText(a.email);
    showToast(`已复制邮箱 ${a.email}`);
  });
  meta.appendChild(emailRow);

  if (a.geoRegion) {
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `代理出口 · ${a.geoRegion}`;
    meta.appendChild(sub);
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn${a.vip ? '' : ' normal'}`;
  btn.textContent = '自动登录';
  btn.title = '一键自动完成邮箱、密码、身份验证码登录整个账号';
  btn.addEventListener('click', () => void startAutoLogin(a, btn));

  top.appendChild(meta);
  top.appendChild(btn);
  card.appendChild(top);

  const totpRow = document.createElement('div');
  totpRow.className = 'totp-row';
  if (totp) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'totp-pill';
    pill.title = '点击复制身份验证码';
    const codeSpan = document.createElement('span');
    codeSpan.className = 'totp-code';
    codeSpan.dataset.accountId = String(a.id);
    codeSpan.textContent = formatTotp(totp.code);
    const timerSpan = document.createElement('span');
    timerSpan.className = 'totp-timer';
    timerSpan.dataset.timerFor = String(a.id);
    pill.appendChild(codeSpan);
    pill.appendChild(timerSpan);
    pill.addEventListener('click', async () => {
      const clean = String(totp.code || '').replace(/\s+/g, '');
      await copyText(clean);
      copiedUntil[String(a.id)] = Date.now() + 1500;
      timerSpan.textContent = '已复制';
      showToast(`已复制验证码 ${clean}`);
    });
    totpRow.appendChild(pill);
  } else {
    const noTotp = document.createElement('span');
    noTotp.className = 'no-totp';
    noTotp.textContent = '未配置身份验证码';
    totpRow.appendChild(noTotp);
  }

  card.appendChild(totpRow);
  return card;
}

function tickTotpTimers() {
  const now = serverNow();
  let needRefresh = false;
  for (const a of allAccounts) {
    const totp = vaultState.accounts[String(a.id)]?.totp;
    if (!totp) continue;
    const remainingSec = Math.max(0, Math.ceil((totp.expiresAt - now) / 1000));
    if (remainingSec <= 0) needRefresh = true;
    const timerEl = document.querySelector(`[data-timer-for="${a.id}"]`);
    if (timerEl && !(copiedUntil[String(a.id)] && copiedUntil[String(a.id)] > Date.now())) {
      timerEl.textContent = `${remainingSec}s`;
    }
  }
  if (needRefresh && !refreshingTotp) {
    refreshingTotp = true;
    fetchVault()
      .then(() => {
        for (const a of allAccounts) {
          const totp = vaultState.accounts[String(a.id)]?.totp;
          const el = document.querySelector(`.totp-code[data-account-id="${a.id}"]`);
          if (totp && el) el.textContent = formatTotp(totp.code);
        }
        tickTotpTimers();
      })
      .catch(() => {})
      .finally(() => {
        refreshingTotp = false;
      });
  }
}

function startTotpTicker() {
  if (timerHandle) window.clearInterval(timerHandle);
  timerHandle = window.setInterval(tickTotpTimers, 500);
}

async function findGoogleLoginTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && activeTab.url && activeTab.url.startsWith('https://accounts.google.com/')) {
    return activeTab;
  }
  const googleTabs = await chrome.tabs.query({ url: 'https://accounts.google.com/*' });
  if (googleTabs.length) return googleTabs[googleTabs.length - 1];
  return null;
}

async function startAutoLogin(account, btn) {
  btn.disabled = true;
  setStatus('正在启动自动登录…');
  try {
    const server = serverUrlCache || (await getServerUrl());
    let targetTab = await findGoogleLoginTab();
    if (!targetTab) {
      targetTab = await chrome.tabs.create({ url: 'https://accounts.google.com/', active: true });
      await new Promise((r) => setTimeout(r, 1200));
    } else {
      await chrome.tabs.update(targetTab.id, { active: true });
    }

    const res = await chrome.runtime.sendMessage({
      type: 'START_AUTO_LOGIN',
      tabId: targetTab.id,
      accountId: account.id,
      email: account.email,
      serverUrl: server,
    });

    if (res && res.ok) {
      setStatus(`已开始 ${account.email} 全自动登录（邮箱 → 密码 → 验证码），完成后自动进入账号。`, 'ok');
      window.setTimeout(() => window.close(), 650);
    } else {
      throw new Error((res && res.error) || '启动自动登录失败');
    }
  } catch (err) {
    setStatus(err.message || String(err), 'error');
    btn.disabled = false;
  }
}

$('refresh').addEventListener('click', () => void loadAccounts());
$('serverUrl').addEventListener('change', async (e) => {
  const value = (e.target.value || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  await chrome.storage.local.set({ serverUrl: value });
  serverUrlCache = value;
  void loadAccounts();
});
$('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value || '';
  renderFiltered();
});
for (const tabBtn of document.querySelectorAll('.tabs button')) {
  tabBtn.addEventListener('click', () => {
    filterTab = tabBtn.dataset.tab || 'all';
    for (const b of document.querySelectorAll('.tabs button')) {
      b.classList.toggle('active', b === tabBtn);
    }
    renderFiltered();
  });
}

void loadAccounts();
