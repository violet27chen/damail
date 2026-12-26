'use strict';

const DEFAULT_SERVER = 'http://172.18.27.24:8787';
const $ = (id) => document.getElementById(id);

let serverUrlCache = DEFAULT_SERVER;
let vaultState = { serverTimeMs: 0, receivedAt: 0, accounts: {} };
let allAccounts = [];
let selectedAccountId = null;
let filterTab = 'all';
let searchQuery = '';
let timerHandle = null;
let refreshingTotp = false;
let detailPwdVisible = false;
const pwdCache = new Map(); // 普通账号密码仅内存缓存供详情展示
const copiedUntil = {};

const REGION_CN = {
  JP: '日本',
  TW: '中国台湾',
  HK: '中国香港',
  US: '美国',
  SG: '新加坡',
  KR: '韩国',
  GB: '英国',
  UK: '英国',
  DE: '德国',
  CA: '加拿大',
  FR: '法国',
  AU: '澳大利亚',
};

function regionLabel(code) {
  if (!code) return '';
  const c = String(code).trim();
  const cn = REGION_CN[c.toUpperCase()];
  return cn ? `${cn} (${c})` : c;
}

try {
  $('verLabel').textContent = `v${chrome.runtime.getManifest().version}`;
} catch {}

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

async function fetchAccountPassword(accountId) {
  if (pwdCache.has(accountId)) return pwdCache.get(accountId);
  const res = await fetch(`${serverUrlCache}/api/admin/accounts/${accountId}/password`, {
    headers: headers(),
    credentials: 'omit',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && data.error) || `读取密码失败（${res.status}）`);
  const pwd = data.password || '';
  pwdCache.set(accountId, pwd);
  return pwd;
}

function mailInboxUrl(account) {
  const base = `${serverUrlCache || DEFAULT_SERVER}/`;
  const params = new URLSearchParams();
  if (account.vip) params.set('vip', '1');
  params.set('account', String(account.id));
  return `${base}?${params.toString()}`;
}

async function openMailboxEmails(account) {
  const url = mailInboxUrl(account);
  await chrome.tabs.create({ url, active: true });
  window.close();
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
    if (!allAccounts.some((a) => a.id === selectedAccountId)) {
      // 默认只选普通账号，避免默认聚焦 VIP 造成额外关联
      const firstNormal = allAccounts.find((a) => !a.vip);
      selectedAccountId = firstNormal ? firstNormal.id : allAccounts[0] ? allAccounts[0].id : null;
    }
    setStatus('');
    renderAll();
    startTotpTicker();
    // 默认选中的普通账号预取密码供固定详情区展示
    void ensureDetailPassword();
  } catch (err) {
    setStatus(`连不上平台：${err.message}。请确认电脑已连内网、服务已启动。`, 'error');
    $('list').innerHTML = '';
    $('detailPanel').innerHTML = '';
  }
}

function filteredAccounts() {
  const q = searchQuery.trim().toLowerCase();
  return allAccounts.filter((a) => {
    if (filterTab === 'vip' && !a.vip) return false;
    if (filterTab === 'normal' && a.vip) return false;
    if (q) {
      const entry = vaultState.accounts[String(a.id)] || {};
      const hay = `${a.email} ${entry.description || ''} ${a.geoRegion || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderAll() {
  renderDetailPanel();
  renderList();
}

function renderDetailPanel() {
  const wrap = $('detailPanel');
  wrap.innerHTML = '';
  const a = allAccounts.find((item) => item.id === selectedAccountId);
  if (!a) {
    wrap.innerHTML = '';
    return;
  }
  const entry = vaultState.accounts[String(a.id)] || {};
  const totp = entry.totp || null;

  const card = document.createElement('div');
  card.className = `detail${a.vip ? ' is-vip' : ''}`;
  card.id = 'accountDetailCard';

  // 第一行：邮箱 + VIP 标识 + 未读徽标
  const head = document.createElement('div');
  head.className = 'detail-head';
  const em = document.createElement('div');
  em.className = 'detail-email';
  em.textContent = a.email;
  em.title = '点击复制邮箱地址';
  em.style.cursor = 'pointer';
  em.addEventListener('click', () => void copyText(a.email));
  head.appendChild(em);
  if (a.vip) {
    const b = document.createElement('span');
    b.className = 'vip-badge';
    b.textContent = 'VIP';
    head.appendChild(b);
  }
  if (a.inboxUnread > 0) {
    const u = document.createElement('span');
    u.className = 'unread-badge';
    u.textContent = `未读 ${a.inboxUnread}`;
    head.appendChild(u);
  }
  card.appendChild(head);

  // 密码行：普通账号可显示/隐藏/复制；VIP 密码不回显
  const pwdRow = document.createElement('div');
  pwdRow.className = 'info-row';
  const pwdLbl = document.createElement('span');
  pwdLbl.className = 'info-label';
  pwdLbl.textContent = '密码';
  const pwdVal = document.createElement('div');
  pwdVal.className = 'info-val';
  pwdVal.style.display = 'flex';
  pwdVal.style.justifyContent = 'flex-end';
  pwdVal.style.alignItems = 'center';
  pwdVal.style.gap = '5px';
  if (a.vip) {
    pwdVal.innerHTML = '<span class="pwd-mask">••••••••</span><span style="font-size:11px;color:#92400e;font-weight:500">自动登录填入</span>';
  } else if (entry.hasPassword === false) {
    pwdVal.textContent = '未配置网页密码';
  } else {
    const cached = pwdCache.get(a.id);
    const span = document.createElement('span');
    span.className = 'pwd-mask';
    span.id = 'detailPwdText';
    span.textContent = cached ? (detailPwdVisible ? cached : '••••••••') : '读取中…';
    pwdVal.appendChild(span);
    if (cached) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'mini-btn';
      toggleBtn.textContent = detailPwdVisible ? '隐藏' : '显示';
      toggleBtn.id = 'detailPwdToggle';
      toggleBtn.addEventListener('click', () => {
        detailPwdVisible = !detailPwdVisible;
        renderDetailPanel();
      });
      pwdVal.appendChild(toggleBtn);
      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'mini-btn';
      cpBtn.textContent = '复制';
      cpBtn.addEventListener('click', async () => {
        await copyText(cached);
        setStatus('已复制密码（注意剪贴板安全）', 'ok');
      });
      pwdVal.appendChild(cpBtn);
    }
  }
  pwdRow.appendChild(pwdLbl);
  pwdRow.appendChild(pwdVal);
  card.appendChild(pwdRow);

  // 身份验证码行
  if (totp) {
    const tRow = document.createElement('div');
    tRow.className = 'info-row';
    const tLbl = document.createElement('span');
    tLbl.className = 'info-label';
    tLbl.textContent = '验证码';
    const tVal = document.createElement('div');
    tVal.className = 'info-val';
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'totp-pill';
    pill.title = '点击复制身份验证码';
    const codeSpan = document.createElement('span');
    codeSpan.className = 'totp-code';
    codeSpan.id = 'detailTotpCode';
    codeSpan.textContent = formatTotp(totp.code);
    const timerSpan = document.createElement('span');
    timerSpan.className = 'totp-timer';
    timerSpan.id = 'detailTotpTimer';
    pill.appendChild(codeSpan);
    pill.appendChild(timerSpan);
    pill.addEventListener('click', async () => {
      const clean = String(totp.code || '').replace(/\s+/g, '');
      await copyText(clean);
      copiedUntil[String(a.id)] = Date.now() + 1500;
      setStatus(`已复制验证码 ${clean}`, 'ok');
    });
    tVal.appendChild(pill);
    tRow.appendChild(tLbl);
    tRow.appendChild(tVal);
    card.appendChild(tRow);
  }

  // 地区 / 代理出口行
  const regionBits = [];
  if (entry.region) regionBits.push(`账号地区 ${regionLabel(entry.region)}`);
  if (a.geoRegion) regionBits.push(`出口 ${regionLabel(a.geoRegion)}`);
  if (a.geoIp) regionBits.push(a.geoIp);
  if (regionBits.length) {
    const rRow = document.createElement('div');
    rRow.className = 'info-row';
    rRow.innerHTML = `<span class="info-label">地区</span><span class="info-val" style="font-size:11px;font-weight:600;word-break:keep-all">${escapeHtml(regionBits.join(' · '))}</span>`;
    card.appendChild(rRow);
  }

  // 备注 / 别名 / 邮件统计行
  const extraBits = [];
  if (entry.description) extraBits.push(`备注：${entry.description}`);
  if (Array.isArray(a.aliases) && a.aliases.length) extraBits.push(`别名：${a.aliases.join(', ')}`);
  if (typeof a.messageCount === 'number') extraBits.push(`邮件 ${a.messageCount}`);
  if (extraBits.length) {
    const eRow = document.createElement('div');
    eRow.className = 'info-row';
    eRow.title = extraBits.join('  |  ');
    eRow.innerHTML = `<span class="info-label">详情</span><span class="info-val" style="font-size:11.5px;font-weight:500;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(extraBits.join(' | '))}">${escapeHtml(extraBits.join(' · '))}</span>`;
    card.appendChild(eRow);
  }

  // 操作按钮行：自动登录 + 进入该邮箱邮件
  const actions = document.createElement('div');
  actions.className = 'detail-actions';
  const loginBtn = document.createElement('button');
  loginBtn.type = 'button';
  loginBtn.className = `act-main${a.vip ? ' gold' : ''}`;
  loginBtn.textContent = '一键自动登录';
  loginBtn.addEventListener('click', (e) => void startAutoLogin(a, e.currentTarget));
  const mailBtn = document.createElement('button');
  mailBtn.type = 'button';
  mailBtn.className = 'act-mail';
  mailBtn.textContent = '查看该邮箱邮件';
  mailBtn.addEventListener('click', () => void openMailboxEmails(a));
  actions.appendChild(loginBtn);
  actions.appendChild(mailBtn);
  card.appendChild(actions);

  wrap.appendChild(card);
  tickTotpTimers();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function ensureDetailPassword() {
  const a = allAccounts.find((item) => item.id === selectedAccountId);
  if (!a || a.vip) return;
  const entry = vaultState.accounts[String(a.id)] || {};
  if (entry.hasPassword === false || pwdCache.has(a.id)) return;
  try {
    await fetchAccountPassword(a.id);
    if (selectedAccountId === a.id) renderDetailPanel();
  } catch {
    if (selectedAccountId === a.id) {
      const el = document.getElementById('detailPwdText');
      if (el) el.textContent = '读取失败（可自动登录尝试）';
    }
  }
}

function renderList() {
  const container = $('list');
  container.innerHTML = '';
  if (!allAccounts.length) {
    setStatus('还没有账号，可先去平台添加邮箱。');
    return;
  }
  const filtered = filteredAccounts();
  if (!filtered.length) {
    setStatus('没有匹配的邮箱账号。');
    return;
  }

  const vips = filtered.filter((a) => a.vip);
  const normals = filtered.filter((a) => !a.vip);
  const addGroup = (title, list, isVip) => {
    if (!list.length) return;
    if (filterTab === 'all' && !searchQuery.trim()) {
      const h = document.createElement('div');
      h.style.cssText = `font-size:11px;font-weight:700;padding:2px 2px 0;flex:none;color:${isVip ? '#b45309' : '#64748b'}`;
      h.textContent = `${title} (${list.length})`;
      container.appendChild(h);
    }
    for (const a of list) container.appendChild(buildRow(a));
  };
  addGroup('普通邮箱', normals, false);
  addGroup('VIP 专属', vips, true);
  tickTotpTimers();
}

function buildRow(a) {
  const entry = vaultState.accounts[String(a.id)] || {};
  const totp = entry.totp || null;
  const card = document.createElement('div');
  card.className = `card${a.vip ? ' is-vip' : ''}${a.id === selectedAccountId ? ' is-selected' : ''}`;
  card.dataset.accountCard = String(a.id);
  card.title = '点击在上方查看完整信息';
  card.addEventListener('click', (e) => {
    if (e.target.closest('.row-btn') || e.target.closest('.card-totp')) return;
    selectedAccountId = a.id;
    detailPwdVisible = false;
    renderDetailPanel();
    renderList();
    void ensureDetailPassword();
  });

  const top = document.createElement('div');
  top.className = 'card-top';
  const em = document.createElement('span');
  em.className = 'card-email';
  em.textContent = a.email;
  top.appendChild(em);

  const acts = document.createElement('div');
  acts.className = 'card-actions';
  const mailBtn = document.createElement('button');
  mailBtn.type = 'button';
  mailBtn.className = 'row-btn mail';
  mailBtn.textContent = '邮件';
  mailBtn.title = '打开该邮箱的邮件列表';
  mailBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    void openMailboxEmails(a);
  });
  const loginBtn = document.createElement('button');
  loginBtn.type = 'button';
  loginBtn.className = 'row-btn login';
  loginBtn.textContent = '登录';
  loginBtn.title = '自动完成邮箱、密码、验证码登录';
  loginBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    void startAutoLogin(a, e.currentTarget);
  });
  acts.appendChild(mailBtn);
  acts.appendChild(loginBtn);
  top.appendChild(acts);
  card.appendChild(top);

  const sub = document.createElement('div');
  sub.className = 'card-sub';
  if (totp) {
    const codeSpan = document.createElement('span');
    codeSpan.className = 'card-totp';
    codeSpan.dataset.cardTotpFor = String(a.id);
    codeSpan.textContent = `${formatTotp(totp.code)} (${Math.max(0, Math.ceil((totp.expiresAt - serverNow()) / 1000))}s)`;
    codeSpan.title = '点击复制身份验证码';
    codeSpan.addEventListener('click', async (e) => {
      e.stopPropagation();
      await copyText(String(totp.code || '').replace(/\s+/g, ''));
      setStatus(`已复制验证码`, 'ok');
    });
    sub.appendChild(codeSpan);
  } else {
    const none = document.createElement('span');
    none.textContent = '无身份验证码';
    sub.appendChild(none);
  }
  const rightText = document.createElement('span');
  const parts = [];
  if (a.inboxUnread > 0) parts.push(`未读 ${a.inboxUnread}`);
  if (entry.description) parts.push(entry.description);
  else if (a.geoRegion) parts.push(a.geoRegion);
  rightText.textContent = parts.join(' · ');
  rightText.style.cssText = 'max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  sub.appendChild(rightText);
  card.appendChild(sub);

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

    if (a.id === selectedAccountId && !(copiedUntil[String(a.id)] > Date.now())) {
      const tEl = $('detailTotpTimer');
      const cEl = $('detailTotpCode');
      if (tEl) tEl.textContent = `${remainingSec}s`;
      if (cEl) cEl.textContent = formatTotp(totp.code);
    }
    const rowTotp = document.querySelector(`[data-card-totp-for="${a.id}"]`);
    if (rowTotp) rowTotp.textContent = `${formatTotp(totp.code)} (${remainingSec}s)`;
  }
  if (needRefresh && !refreshingTotp) {
    refreshingTotp = true;
    fetchVault()
      .then(() => tickTotpTimers())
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
  if (btn) btn.disabled = true;
  setStatus(`正在启动 ${account.email} 自动登录…`);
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
      setStatus('已开始全自动登录（邮箱 → 密码 → 验证码），可在登录页右下角卡片看进度。', 'ok');
      window.setTimeout(() => window.close(), 650);
    } else {
      throw new Error((res && res.error) || '启动自动登录失败');
    }
  } catch (err) {
    setStatus(err.message || String(err), 'error');
    if (btn) btn.disabled = false;
  }
}

$('serverToggle').addEventListener('click', () => {
  const wrap = $('serverWrap');
  wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
});
$('refresh').addEventListener('click', () => {
  pwdCache.clear();
  void loadAccounts();
});
$('serverUrl').addEventListener('change', async (e) => {
  const value = (e.target.value || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  await chrome.storage.local.set({ serverUrl: value });
  serverUrlCache = value;
  pwdCache.clear();
  void loadAccounts();
});
$('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value || '';
  renderList();
});
for (const tabBtn of document.querySelectorAll('.tabs button')) {
  tabBtn.addEventListener('click', () => {
    filterTab = tabBtn.dataset.tab || 'all';
    for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('active', b === tabBtn);
    renderList();
  });
}

void loadAccounts();
