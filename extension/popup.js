'use strict';

const DEFAULT_SERVER = 'http://172.18.27.24:8787';
const STATUS_KEY = 'vipAutoLogin';

const $ = (id) => document.getElementById(id);

async function getServerUrl() {
  const { serverUrl } = await chrome.storage.local.get('serverUrl');
  const raw = (serverUrl || DEFAULT_SERVER).trim().replace(/\/+$/, '');
  return raw || DEFAULT_SERVER;
}

function setStatus(text, kind = '') {
  const el = $('status');
  el.className = `status${kind ? ` ${kind}` : ''}`;
  el.textContent = text;
}

function headers() {
  return { 'x-damail': '1', 'x-damail-vip-ext': '1' };
}

async function loadVipAccounts() {
  const server = await getServerUrl();
  $('serverUrl').value = server;
  setStatus('正在加载 VIP 账号…');
  try {
    const res = await fetch(`${server}/api/v1/accounts`, { headers: headers(), credentials: 'omit', cache: 'no-store' });
    if (!res.ok) throw new Error(`接口返回 ${res.status}（请确认已连内网且平台处于免登录模式）`);
    const list = await res.json();
    const vips = (Array.isArray(list) ? list : []).filter((a) => a && a.vip);
    renderList(vips, server);
    if (!vips.length) setStatus('还没有标记为 VIP 的邮箱账号，可先去平台把账号标为 VIP。');
    else setStatus('', '');
  } catch (err) {
    setStatus(`连不上平台：${err.message}。请确认电脑已连内网、服务已启动。`, 'error');
    $('list').innerHTML = '';
  }
}

function renderList(accounts, server) {
  const container = $('list');
  container.innerHTML = '';
  for (const a of accounts) {
    const card = document.createElement('div');
    card.className = 'card';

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
    btn.textContent = '登录';
    btn.addEventListener('click', () => void startLogin(a, server, btn));

    card.appendChild(meta);
    card.appendChild(btn);
    container.appendChild(card);
  }
}

async function startLogin(account, server, btn) {
  btn.disabled = true;
  setStatus(`正在为 ${account.email} 准备自动登录…`);
  try {
    const res = await fetch(`${server}/api/admin/accounts/${account.id}/password`, {
      method: 'GET',
      headers: headers(),
      credentials: 'omit',
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `无权限读取密码（${res.status}）`);
    }
    if (!res.ok) throw new Error(`读取密码失败（${res.status}）`);
    const { password } = await res.json();
    if (!password) {
      throw new Error('该账号还没在平台保险箱里设置「网页登录密码」，请先在平台账号编辑里补填网页登录密码。');
    }

    // 密码只暂存在浏览器会话存储中，填入密码框后由 content.js 立即删除
    await chrome.storage.session.set({
      [STATUS_KEY]: {
        accountId: account.id,
        email: account.email,
        nonce: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        password,
        createdAt: Date.now(),
        passwordSubmitted: false,
        leftPasswordStep: false,
      },
    });

    setStatus('已打开谷歌登录页，正在自动填入账号密码…', 'ok');
    await chrome.tabs.create({ url: 'https://accounts.google.com/', active: true });
    window.setTimeout(() => window.close(), 900);
  } catch (err) {
    setStatus(err.message || String(err), 'error');
    btn.disabled = false;
  }
}

$('refresh').addEventListener('click', () => void loadVipAccounts());
$('serverUrl').addEventListener('change', async (e) => {
  const value = (e.target.value || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  await chrome.storage.local.set({ serverUrl: value });
  void loadVipAccounts();
});

void loadVipAccounts();
