'use strict';

/**
 * 全自动登录后台编排器（MV3 service worker）：
 * - 一键「自动登录」自动完成：邮箱 → 密码 → 身份验证码 → 登录成功离开登录域。
 * - 若谷歌要求非身份验证器的验证（如设备验证码 skotp、手机确认、通行密钥验证等），自动点「试试其他方式」并优先选择身份验证器；
 * - 若出现「更快登录 / 创建通行密钥」推广页（部分账号会出现），自动点「以后再说」跳过，不创建通行密钥；
 *   尝试多次仍无身份验证器选项时暂停，并在页面注入显眼提示交给用户处理。
 * - 遇到人机验证（reCAPTCHA/图形验证）立即停止一切自动点击与填入，在页面注入显眼横幅引导用户手动通过验证后继续。
 * - 密码只存内存缓存与单次消息里，绝不写入 storage；storage.session 仅存非敏感会话元数据以便 worker 休眠重启恢复。
 */

const SESSION_KEY = 'autoLoginSession';
const PWD_CACHE = new Map();
let vaultCache = { at: 0, accounts: {} };
let driving = false;

function apiHeaders() {
  return { 'x-damail': '1', 'x-damail-vip-ext': '1' };
}

async function resolveServerUrl(preferred) {
  if (preferred && String(preferred).trim()) return String(preferred).trim().replace(/\/+$/, '');
  const { serverUrl } = await chrome.storage.local.get('serverUrl');
  return String(serverUrl || 'http://172.18.27.24:8787').trim().replace(/\/+$/, '');
}

async function getMeta() {
  const data = await chrome.storage.session.get(SESSION_KEY);
  return data[SESSION_KEY] || null;
}

async function saveMeta(meta) {
  if (meta) await chrome.storage.session.set({ [SESSION_KEY]: meta });
  else await chrome.storage.session.remove(SESSION_KEY);
}

async function fetchPassword(meta) {
  const cached = PWD_CACHE.get(meta.accountId);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.password;
  const res = await fetch(`${meta.serverUrl}/api/admin/accounts/${meta.accountId}/password`, {
    headers: apiHeaders(),
    credentials: 'omit',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.password) throw new Error((data && data.error) || '该账号未配置网页登录密码');
  PWD_CACHE.set(meta.accountId, { password: data.password, at: Date.now() });
  return data.password;
}

async function fetchFreshTotp(serverUrl, accountId) {
  const entry = vaultCache.accounts[String(accountId)]?.totp;
  const expiringSoon = entry ? entry.expiresAt - Date.now() < 6000 : true;
  if (!vaultCache.at || Date.now() - vaultCache.at > 10000 || expiringSoon) {
    const res = await fetch(`${serverUrl}/api/admin/accounts/vault`, {
      headers: apiHeaders(),
      credentials: 'omit',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      vaultCache = { at: Date.now(), accounts: data.accounts || {} };
    }
  }
  return vaultCache.accounts[String(accountId)]?.totp?.code || '';
}

async function sendToContent(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return chrome.tabs.sendMessage(tabId, payload);
  }
}

function showBanner(tabId, kind, title, detail, btnText) {
  return sendToContent(tabId, {
    type: 'AUTO_SHOW_BANNER',
    kind,
    title,
    detail,
    btnText,
  }).catch(() => {});
}

function hideBanner(tabId) {
  return sendToContent(tabId, { type: 'AUTO_HIDE_BANNER' }).catch(() => {});
}

function isGoogleAccountsUrl(url) {
  return Boolean(url && url.startsWith('https://accounts.google.com/'));
}

// 已登录谷歌账号时打开根地址会被重定向到账号管理页，必须走「添加账号」入口
const ADD_ACCOUNT_URL = 'https://accounts.google.com/signin/v2/identifier?flowName=GlifWebSignIn&flowEntry=AddSession&hl=en';

// 已有标签在登录步骤上就直接复用；在首页/账号选择页/其它页面则跳到添加账号入口
async function reuseOrRedirectToAddAccount(tab) {
  const url = tab.url || '';
  const onSignInStep = /accounts\.google\.com\/(signin|v3\/signin|ServiceLogin|AddSession|challenge)/i.test(url);
  if (onSignInStep) return { tab, created: false };
  await chrome.tabs.update(tab.id, { url: ADD_ACCOUNT_URL });
  return { tab, created: true };
}

async function findOrCreateGoogleLoginTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && isGoogleAccountsUrl(activeTab.url)) {
    return reuseOrRedirectToAddAccount(activeTab);
  }
  const googleTabs = await chrome.tabs.query({ url: 'https://accounts.google.com/*' });
  if (googleTabs.length) {
    const target = googleTabs[googleTabs.length - 1];
    if (target.windowId !== undefined) {
      await chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
    }
    await chrome.tabs.update(target.id, { active: true });
    return reuseOrRedirectToAddAccount(target);
  }
  const created = await chrome.tabs.create({ url: ADD_ACCOUNT_URL, active: true });
  return { tab: created, created: true };
}

async function driveStep(tabId) {
  if (driving) return;
  driving = true;
  try {
    const meta = await getMeta();
    if (!meta || meta.tabId !== tabId) return;
    if (Date.now() - meta.startedAt > 180000) {
      await saveMeta(null);
      await hideBanner(tabId);
      return;
    }

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      await saveMeta(null);
      return;
    }
    const effectiveUrl = (tab && (tab.url || tab.pendingUrl)) || '';
    // 新建/刚切到登录页时 url 短暂为空或 about:blank，等待加载完成而不要误清会话
    if (!effectiveUrl || effectiveUrl === 'about:blank') {
      if (tab && tab.status === 'loading' && Date.now() - meta.startedAt < 15000) return;
      await saveMeta(null);
      return;
    }
    if (!isGoogleAccountsUrl(effectiveUrl)) {
      await saveMeta(null);
      await hideBanner(tabId);
      return;
    }
    if (!isGoogleAccountsUrl(tab.url)) {
      // pendingUrl 已指向 accounts.google.com，但主文档尚未提交，等待 onUpdated 触发
      return;
    }

    const probe = await sendToContent(tabId, { type: 'AUTO_PROBE' }).catch(() => null);
    if (!probe || !probe.step) return;

    // 1. 人机验证：立刻停下一切自动操作，注入显眼横幅交给用户
    if (probe.captcha) {
      if (meta.pausedReason !== 'captcha' || !meta.bannerShown) {
        meta.pausedReason = 'captcha';
        meta.bannerShown = true;
        await saveMeta(meta);
      }
      await showBanner(
        tabId,
        'captcha',
        '已暂停自动登录：请先完成人机验证',
        '检测到页面出现验证码/人机验证。为保护账号，扩展已停止所有自动点击和填入。请你手动完成验证，完成后点右侧按钮继续。',
        '我已完成人机验证，继续自动登录',
      );
      return;
    }

    // 1.5 通行密钥（Passkey）创建推广页：部分账号有、部分没有，自动点「以后再说」跳过
    if (probe.passkeyPrompt) {
      if (Date.now() - (meta.lastPasskeySkipAt || 0) < 3000) return;
      meta.lastPasskeySkipAt = Date.now();
      const res = await sendToContent(tabId, { type: 'SKIP_PASSKEY_PROMPT' }).catch(() => null);
      if (res && res.clicked) meta.lastFilledStep = '';
      await saveMeta(meta);
      return;
    }

    // 2.5 账号选择页（已登录其它账号时可能出现）：自动点「使用其他账号」进入添加账号流程
    if (probe.addAccountChooser) {
      if (Date.now() - (meta.lastAddAccountAt || 0) < 2500) return;
      if ((meta.addAccountClicks || 0) >= 4) return;
      const res = await sendToContent(tabId, { type: 'CLICK_ADD_ACCOUNT' }).catch(() => null);
      meta.lastAddAccountAt = Date.now();
      if (res && res.clicked) meta.addAccountClicks = (meta.addAccountClicks || 0) + 1;
      await saveMeta(meta);
      return;
    }

    // 2. 非身份验证器的其它验证方式：优先自动点「试试其他方式」找身份验证器
    if (meta.pausedReason === 'manual') {
      // 用户手动切到了身份验证码/密码/邮箱页时自动恢复；或点横幅按钮继续
      if (probe.step === 'totp' || probe.step === 'password' || probe.step === 'email') {
        meta.pausedReason = null;
        meta.nonTotpClicks = 0;
        meta.bannerShown = false;
        await saveMeta(meta);
        await hideBanner(tabId);
      } else {
        if (!meta.bannerShown) {
          meta.bannerShown = true;
          await saveMeta(meta);
          await showBanner(
            tabId,
            'manual',
            '需要手动选择验证方式（已暂停自动尝试）',
            '谷歌暂未提供身份验证器选项（可能在要求设备验证码或手机确认）。请在页面手动点「试试其他方式」选择「身份验证器」，切到验证码页后扩展会自动继续。',
            '重试「试试其他方式」',
          );
        }
        return;
      }
    }

    if (meta.pausedReason === 'captcha') {
      // 用户完成了人机验证、页面已跳走且不再有人机验证 → 自动恢复继续登录
      meta.pausedReason = null;
      meta.bannerShown = false;
      await saveMeta(meta);
      await hideBanner(tabId);
    }

    const now = Date.now();
    const step = probe.step;

    if (step === 'none') {
      // 非身份验证器的挑战页（如 skotp 设备码、手机确认、通行密钥、验证方式选择页）
      if (probe.nonTotpChallenge) {
        if (now - (meta.lastOtherWayAt || 0) < 3000) return;
        if ((meta.nonTotpClicks || 0) >= 4) {
          meta.pausedReason = 'manual';
          meta.bannerShown = true;
          await saveMeta(meta);
          await showBanner(
            tabId,
            'manual',
            '已暂停自动尝试：谷歌要求额外安全确认',
            '多次切换后谷歌仍未给出身份验证器选项。请你手动点页面上的「试试其他方式」或手动完成当前验证，切到身份验证码页后扩展会自动继续填入验证码。',
            '再试一次其它方式',
          );
          return;
        }
        const res = await sendToContent(tabId, { type: 'TRY_TOTP_METHOD' }).catch(() => null);
        meta.lastOtherWayAt = Date.now();
        if (res && res.clicked) meta.nonTotpClicks = (meta.nonTotpClicks || 0) + 1;
        await saveMeta(meta);
      }
      return;
    }

    // 3. 正常可填步骤：邮箱 / 密码 / 身份验证码
    if (meta.lastFilledStep === step && now - meta.lastFillAt < 3200) return;
    if ((meta.fills || 0) >= 25) {
      await saveMeta(null);
      await hideBanner(tabId);
      return;
    }

    let password = '';
    try {
      password = await fetchPassword(meta);
    } catch (err) {
      meta.lastError = err?.message || String(err);
      meta.lastFillAt = Date.now();
      await saveMeta(meta);
      return;
    }
    let totp = '';
    try {
      totp = await fetchFreshTotp(meta.serverUrl, meta.accountId);
    } catch {}

    meta.lastFilledStep = step;
    meta.lastFillAt = now;
    meta.fills = (meta.fills || 0) + 1;
    await saveMeta(meta);
    await sendToContent(tabId, { type: 'VIP_FILL', email: meta.email, password, totp });
  } catch {
  } finally {
    driving = false;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'START_AUTO_LOGIN') {
    (async () => {
      try {
        const serverUrl = await resolveServerUrl(msg.serverUrl);
        // 先校验并预取密码，避免切走标签页导致 popup 关闭后才报错
        await fetchPassword({ accountId: msg.accountId, serverUrl });

        // 只有内容脚本（悬浮卡片，fromPage=true）发来的才用 sender.tab；弹窗作为普通标签页打开时 sender.tab 是弹窗自身，不能用
        let tabId = msg.tabId || (msg.fromPage && sender.tab && sender.tab.id);
        let created = false;
        if (!tabId) {
          const found = await findOrCreateGoogleLoginTab();
          tabId = found.tab && found.tab.id;
          created = found.created;
        }
        if (!tabId) {
          sendResponse({ ok: false, error: '找不到目标标签页' });
          return;
        }
        const meta = {
          tabId,
          accountId: msg.accountId,
          email: msg.email,
          serverUrl,
          startedAt: Date.now(),
          fills: 0,
          lastFillAt: 0,
          lastFilledStep: '',
          nonTotpClicks: 0,
          lastOtherWayAt: 0,
          addAccountClicks: 0,
          lastAddAccountAt: 0,
          pausedReason: null,
          bannerShown: false,
          lastError: '',
        };
        await saveMeta(meta);
        sendResponse({ ok: true });
        if (!created) {
          void hideBanner(meta.tabId);
          void sendToContent(meta.tabId, { type: 'AUTO_RESUME' }).catch(() => {});
          void driveStep(meta.tabId);
        } else {
          setTimeout(() => void driveStep(meta.tabId), 1500);
        }
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'EXT_LIST_ACCOUNTS') {
    (async () => {
      try {
        const server = await resolveServerUrl();
        const [accRes, vaultRes] = await Promise.all([
          fetch(`${server}/api/v1/accounts`, { headers: apiHeaders(), credentials: 'omit', cache: 'no-store' }),
          fetch(`${server}/api/admin/accounts/vault`, { headers: apiHeaders(), credentials: 'omit', cache: 'no-store' }).catch(() => null),
        ]);
        if (!accRes.ok) {
          sendResponse({ ok: false, error: `拉取账号失败（${accRes.status}），请确认已连内网` });
          return;
        }
        const list = await accRes.json();
        const vaultData = vaultRes && vaultRes.ok ? await vaultRes.json() : { accounts: {} };
        sendResponse({
          ok: true,
          serverUrl: server,
          accounts: (Array.isArray(list) ? list : []).filter((a) => a && a.id && a.email),
          vaultAccounts: vaultData.accounts || {},
        });
      } catch (err) {
        sendResponse({ ok: false, error: `连不上平台：${err?.message || err}` });
      }
    })();
    return true;
  }

  if (msg.type === 'AUTO_STEP_TICK') {
    (async () => {
      const meta = await getMeta();
      if (!meta || !sender.tab || meta.tabId !== sender.tab.id) {
        sendResponse({ active: false });
        return;
      }
      sendResponse({
        active: true,
        email: meta.email,
        pausedReason: meta.pausedReason || null,
        lastError: meta.lastError || '',
      });
      void driveStep(meta.tabId);
    })();
    return true;
  }

  if (msg.type === 'AUTO_USER_RESUME') {
    (async () => {
      const meta = await getMeta();
      if (!meta || !sender.tab || meta.tabId !== sender.tab.id) {
        sendResponse({ ok: false });
        return;
      }
      meta.pausedReason = null;
      meta.bannerShown = false;
      if (msg.action === 'retryOtherWay') {
        meta.nonTotpClicks = 0;
        meta.lastOtherWayAt = 0;
      }
      await saveMeta(meta);
      await hideBanner(meta.tabId);
      sendResponse({ ok: true });
      void driveStep(meta.tabId);
    })();
    return true;
  }

  if (msg.type === 'STOP_AUTO_LOGIN') {
    saveMeta(null).then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  getMeta().then((meta) => {
    if (!meta || meta.tabId !== tabId) return;
    const effectiveUrl = (tab && (tab.url || tab.pendingUrl)) || '';
    if (effectiveUrl && effectiveUrl !== 'about:blank' && !isGoogleAccountsUrl(effectiveUrl)) {
      void saveMeta(null);
      return;
    }
    if (changeInfo.status === 'complete' || (changeInfo.url && isGoogleAccountsUrl(changeInfo.url))) {
      setTimeout(() => {
        void sendToContent(tabId, { type: 'AUTO_RESUME' }).catch(() => {});
        void driveStep(tabId);
      }, 500);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  getMeta().then((meta) => {
    if (meta && meta.tabId === tabId) void saveMeta(null);
  });
});
