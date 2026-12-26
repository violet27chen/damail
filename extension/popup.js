'use strict';

const DEFAULT_SERVER = 'http://172.18.27.24:8787';

const $ = (id) => document.getElementById(id);

let serverUrlCache = DEFAULT_SERVER;
let vaultState = { serverTimeMs: 0, receivedAt: 0, accounts: {} };
let renderedAccounts = [];
let timerHandle = null;
let refreshingTotp = false;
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

async function loadVipAccounts() {
  const server = await getServerUrl();
  $('serverUrl').value = server;
  setStatus('正在加载 VIP 账号…');
  try {
    const [accRes] = await Promise.all([
      fetch(`${server}/api/v1/accounts`, { headers: headers(), credentials: 'omit', cache: 'no-store' }),
      fetchVault().catch(() => null),
    ]);
    if (!accRes.ok) throw new Error(`接口返回 ${accRes.status}（请确认已连内网且平台处于免登录模式）`);
    const list = await accRes.json();
    const vips = (Array.isArray(list) ? list : []).filter((a) => a && a.vip);
    renderedAccounts = vips;
    renderList(vips);
    setStatus(vips.length ? '' : '还没有标记为 VIP 的邮箱账号，可先去平台把账号标为 VIP。');
    startTotpTicker();
  } catch (err) {
    setStatus(`连不上平台：${err.message}。请确认电脑已连内网、服务已启动。`, 'error');
    $('list').innerHTML = '';
  }
}

function renderList(accounts) {
  const container = $('list');
  container.innerHTML = '';
  for (const a of accounts) {
    const vaultEntry = vaultState.accounts[String(a.id)] || {};
    const totp = vaultEntry.totp || null;

    const card = document.createElement('div');
    card.className = 'card';

    const top = document.createElement('div');
    top.className = 'card-top';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const email = document.createElement('div');
    email.className = 'email';
    email.textContent = a.email;
    meta.appendChild(email);
    if (a.geoRegion) {
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = `代理出口 · ${a.geoRegion}`;
      meta.appendChild(sub);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '填入';
    btn.title = '在谷歌登录当前页填入邮箱/密码/验证码并点下一步';
    btn.addEventListener('click', () => void fillAccount(a, btn));

    top.appendChild(meta);
    top.appendChild(btn);
    card.appendChild(top);

    if (totp) {
      const totpRow = document.createElement('div');
      totpRow.className = 'totp-row';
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
      });

      const hint = document.createElement('span');
      hint.className = 'totp-hint';
      hint.textContent = '点码复制';
      totpRow.appendChild(pill);
      totpRow.appendChild(hint);
      card.appendChild(totpRow);
    }

    container.appendChild(card);
  }
  tickTotpTimers();
}

function tickTotpTimers() {
  const now = serverNow();
  let needRefresh = false;
  for (const a of renderedAccounts) {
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
        for (const a of renderedAccounts) {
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

async function sendFillToTab(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return chrome.tabs.sendMessage(tabId, payload);
  }
}

async function fillAccount(account, btn) {
  btn.disabled = true;
  setStatus('正在准备填入…');
  try {
    const targetTab = await findGoogleLoginTab();
    if (!targetTab) {
      await chrome.tabs.create({ url: 'https://accounts.google.com/', active: true });
      setStatus('已打开一个谷歌登录页。请手动输邮箱进入密码页后，再点本扩展的「填入」。', 'ok');
      btn.disabled = false;
      return;
    }

    const [pwdRes] = await Promise.all([
      fetch(`${serverUrlCache}/api/admin/accounts/${account.id}/password`, {
        method: 'GET',
        headers: headers(),
        credentials: 'omit',
        cache: 'no-store',
      }),
      fetchVault().catch(() => null),
    ]);
    if (!pwdRes.ok) {
      const data = await pwdRes.json().catch(() => ({}));
      throw new Error(data.error || `读取密码失败（${pwdRes.status}）`);
    }
    const { password } = await pwdRes.json();
    const freshTotp = vaultState.accounts[String(account.id)]?.totp?.code || '';

    await chrome.tabs.update(targetTab.id, { active: true });
    const reply = await sendFillToTab(targetTab.id, {
      type: 'VIP_FILL',
      email: account.email,
      password: password || '',
      totp: freshTotp,
    });

    if (reply && reply.ok) {
      const labels = { password: '密码', totp: '身份验证码', email: '邮箱' };
      setStatus(`已填入${labels[reply.step] || '信息'}并进入下一步。`, 'ok');
      window.setTimeout(() => window.close(), 450);
    } else {
      const reason = reply?.reason;
      const msgMap = {
        no_password: '当前在密码页，但该账号没填「网页登录密码」，请先在平台账号保险箱补填。',
        no_totp: '当前在验证码页，但该账号没配置身份验证器密钥（TOTP）。',
        no_input: '当前页面没找到输入框，请切到谷歌邮箱、密码或身份验证码页面再点「填入」。',
      };
      setStatus(msgMap[reason] || reply?.reason || '填入失败，请重试。', 'error');
      btn.disabled = false;
    }
  } catch (err) {
    setStatus(err.message || String(err), 'error');
    btn.disabled = false;
  }
}

$('refresh').addEventListener('click', () => void loadVipAccounts());
$('serverUrl').addEventListener('change', async (e) => {
  const value = (e.target.value || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  await chrome.storage.local.set({ serverUrl: value });
  serverUrlCache = value;
  void loadVipAccounts();
});

void loadVipAccounts();
