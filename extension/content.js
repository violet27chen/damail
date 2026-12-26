'use strict';

/**
 * 谷歌登录页一键填入助手（按需填入，不自动循环操作）：
 * - 只在收到 popup 发来的 VIP_FILL 消息时，在当前标签页填入当前步骤（密码 / 身份验证码 / 邮箱）并点击下一步。
 * - 密码只存在本次消息处理内存里，写入掩码输入框后立即丢弃，绝不写入 storage。
 * - 防窥：强制密码框保持 password 掩码、拦截“显示密码”开关与复制剪切。
 * - 防返回偷看：密码验证通过（URL 已离开密码页）后，一旦再回到密码输入页立即清空并跳回 accounts.google.com 登录首页。
 */
(() => {
  if (window.__vipLoginHelperLoaded) return;
  window.__vipLoginHelperLoaded = true;

  const BOUNCE_URL = 'https://accounts.google.com/';
  // 守卫标记只存当前页面内存：F5 刷新或重新打开页面即自动清零，绝不误弹；
  // 只有页内返回（SPA 历史回退 / 浏览器 bfcache 恢复）才保留标记并拦截。
  let passwordSubmitted = false;
  let leftPasswordStep = false;
  let bouncing = false;
  const knownPasswordInputs = new WeakSet();

  const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function findPasswordInput() {
    for (const el of document.querySelectorAll('input[type="password"], input[name="Passwd"]')) {
      knownPasswordInputs.add(el);
      if (el.getAttribute('type') !== 'password') el.setAttribute('type', 'password');
      if (isVisible(el)) return el;
    }
    return null;
  }

  function findEmailInput() {
    for (const el of document.querySelectorAll('input[name="identifier"], input[type="email"]')) {
      if (isVisible(el)) return el;
    }
    return null;
  }

  function findTotpInput() {
    for (const selector of ['input[name="totpPin"]', 'input[autocomplete="one-time-code"]']) {
      for (const el of document.querySelectorAll(selector)) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  function setValue(el, value) {
    nativeValueSetter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function clickNext(ids) {
    for (const id of [].concat(ids)) {
      const holder = document.getElementById(id);
      const btn = holder ? (holder.matches('button') ? holder : holder.querySelector('button')) : null;
      const target = btn || holder;
      if (target && isVisible(target)) {
        target.click();
        return true;
      }
    }
    for (const b of document.querySelectorAll('button')) {
      const text = (b.textContent || '').trim();
      if (isVisible(b) && /^(下一步|验证|确认|Next|Verify)$/i.test(text)) {
        b.click();
        return true;
      }
    }
    return false;
  }

  function bounceAway() {
    if (bouncing) return;
    bouncing = true;
    const pwd = findPasswordInput();
    if (pwd) {
      setValue(pwd, '');
      pwd.blur();
    }
    try {
      window.location.replace(BOUNCE_URL);
    } catch {
      window.location.href = BOUNCE_URL;
    }
  }

  const domObserver = new MutationObserver(() => {
    for (const input of document.querySelectorAll('input')) {
      if ((input.getAttribute('name') === 'Passwd' || input.type === 'password' || knownPasswordInputs.has(input)) && input.getAttribute('type') !== 'password') {
        knownPasswordInputs.add(input);
        input.setAttribute('type', 'password');
      }
    }
    checkBounceGuard();
  });

  function isPasswordStepUrl() {
    return location.pathname.indexOf('/challenge/pwd') !== -1 || location.pathname.indexOf('/signin/password') !== -1;
  }

  function checkBounceGuard() {
    if (bouncing || !leftPasswordStep) return;
    if (isPasswordStepUrl() || findPasswordInput()) bounceAway();
  }

  window.setInterval(() => {
    if (bouncing) return;
    // 出现邮箱输入页说明开始了新一轮登录，清掉上一次遗留的守卫标记
    if (findEmailInput()) {
      passwordSubmitted = false;
      leftPasswordStep = false;
      return;
    }
    // 必须真正离开密码页 URL（确认密码已验证通过并跳到下一步），才算走过密码步骤；
    // 密码错误留在 /challenge/pwd 或转圈后退回密码页都不算，绝不误弹。
    if (passwordSubmitted && !leftPasswordStep && !isPasswordStepUrl() && !findPasswordInput()) {
      leftPasswordStep = true;
    }
    checkBounceGuard();
  }, 300);

  // 覆盖浏览器 bfcache 恢复（按返回键回到缓存页，JS 内存标记仍在）与 SPA 前进后退
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) checkBounceGuard();
  });
  window.addEventListener('popstate', () => window.setTimeout(checkBounceGuard, 50));

  document.addEventListener(
    'copy',
    (e) => {
      if (e.target instanceof HTMLInputElement && knownPasswordInputs.has(e.target)) e.preventDefault();
    },
    true,
  );
  document.addEventListener(
    'cut',
    (e) => {
      if (e.target instanceof HTMLInputElement && knownPasswordInputs.has(e.target)) e.preventDefault();
    },
    true,
  );
  document.addEventListener(
    'click',
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const eye = target.closest('[aria-label*="Show password" i], [aria-label*="显示密码" i], [aria-label*="顯示密碼" i]');
      if (eye) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  async function handleFill(msg) {
    // 用户主动点「填入」，清掉返回守卫标记，允许本次正常操作
    leftPasswordStep = false;
    const pwd = findPasswordInput();
    if (pwd) {
      if (typeof msg.password !== 'string' || !msg.password) {
        return { ok: false, reason: 'no_password' };
      }
      knownPasswordInputs.add(pwd);
      pwd.setAttribute('type', 'password');
      pwd.focus({ preventScroll: true });
      setValue(pwd, msg.password);
      pwd.blur();
      passwordSubmitted = true;
      window.setTimeout(() => {
        clickNext(['passwordNext']);
      }, 200);
      return { ok: true, step: 'password' };
    }

    const totp = findTotpInput();
    if (totp) {
      if (!msg.totp) return { ok: false, reason: 'no_totp' };
      totp.focus({ preventScroll: true });
      setValue(totp, String(msg.totp).replace(/\s+/g, ''));
      totp.blur();
      window.setTimeout(() => {
        clickNext(['totpNext', 'securityCodeNext']);
      }, 180);
      return { ok: true, step: 'totp' };
    }

    const email = findEmailInput();
    if (email && typeof msg.email === 'string' && msg.email) {
      email.focus({ preventScroll: true });
      setValue(email, msg.email);
      email.blur();
      window.setTimeout(() => {
        clickNext(['identifierNext']);
      }, 160);
      return { ok: true, step: 'email' };
    }

    return { ok: false, reason: 'no_input' };
  }

  function detectCurrentStep() {
    if (findPasswordInput()) return 'password';
    if (findTotpInput()) return 'totp';
    if (findEmailInput()) return 'email';
    return 'none';
  }

  function hasHumanVerification() {
    const p = (location.pathname || '').toLowerCase();
    if (p.includes('/challenge/captcha') || p.includes('/challenge/pxp') || p.includes('/challenge/recaptcha')) {
      return true;
    }
    for (const el of document.querySelectorAll('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA" i], iframe[title*="验证码"]')) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || '1') > 0.1 && r.width >= 180 && r.height >= 50) {
        return true;
      }
    }
    return false;
  }

  function findButtonByText(regex) {
    for (const b of document.querySelectorAll('button, [role="button"], a, div[tabindex="0"]')) {
      if (!isVisible(b)) continue;
      const txt = (b.textContent || '').trim().replace(/\s+/g, ' ');
      if (txt && txt.length < 40 && regex.test(txt)) return b;
    }
    return null;
  }

  function isNonTotpVerificationPage() {
    if (location.pathname.includes('/challenge/totp') || isPasswordStepUrl()) return false;
    const hasEntry = Boolean(findButtonByText(/^(试试其他方式|尝试其他方式|更多验证方式|Try another way|Use another method)/i));
    const selectionPage = location.pathname.includes('/challenge/selection') || location.pathname.includes('/challenge/');
    return selectionPage && hasEntry;
  }

  function tryTotpMethodInPage() {
    // 1. 谷歌身份验证器选项类型固定为 data-challengetype="6"，直接点它的可点祖先
    const typed = document.querySelector('[data-challengetype="6"]');
    if (typed && isVisible(typed)) {
      (typed.closest('button, [role="link"], [role="button"]') || typed).click();
      return { clicked: 'option' };
    }
    // 2. 文本兜底：只匹配叶子文字节点，向上找 role=link / button 祖先，绝不点外层 <li> 容器
    for (const el of document.querySelectorAll('strong, span, div')) {
      if (el.children.length > 0 || !isVisible(el)) continue;
      const t = (el.textContent || '').replace(/\s+/g, '').trim();
      if (!/身份验证器|身份驗證器|Authenticator|認証器/i.test(t)) continue;
      const clickable = el.closest('[data-challengetype], [role="link"], [role="button"], button, a');
      if (clickable && isVisible(clickable)) {
        clickable.click();
        return { clicked: 'option' };
      }
    }
    // 否则点「试试其他方式」进入验证方式选择列表
    const otherBtn = findButtonByText(/^(试试其他方式|尝试其他方式|更多验证方式|Try another way|Use another method)$/i)
      || findButtonByText(/试试其他方式|尝试其他方式|Try another way/i);
    if (otherBtn) {
      otherBtn.click();
      return { clicked: 'otherWay' };
    }
    return { clicked: null };
  }

  const BANNER_HOST_ID = 'damail-auto-login-banner-host';
  function showStatusBanner(kind, title, detail, btnText) {
    let host = document.getElementById(BANNER_HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = BANNER_HOST_ID;
      (document.body || document.documentElement).appendChild(host);
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          .wrap {
            position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
            z-index: 2147483647; width: min(760px, calc(100vw - 32px));
            border-radius: 16px; padding: 16px 20px;
            box-shadow: 0 12px 36px rgba(0,0,0,0.35);
            font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
            display: flex; align-items: center; justify-content: space-between; gap: 16px;
            border: 2px solid #fff;
          }
          .wrap.captcha { background: linear-gradient(135deg, #dc2626, #b91c1c); color: #fff; }
          .wrap.manual { background: linear-gradient(135deg, #d97706, #b45309); color: #fff; }
          .title { font-size: 17px; font-weight: 900; margin-bottom: 6px; color: #fff; }
          .detail { font-size: 13px; line-height: 1.5; color: #fff; opacity: 0.95; }
          .btn {
            flex: none; border: none; cursor: pointer; border-radius: 10px;
            background: #fff; color: #b91c1c; font-size: 14px; font-weight: 800;
            padding: 12px 16px; box-shadow: 0 4px 12px rgba(0,0,0,0.18);
            font-family: inherit;
          }
          .wrap.manual .btn { color: #b45309; }
        </style>
        <div class="wrap" id="box">
          <div>
            <div class="title" id="t"></div>
            <div class="detail" id="d"></div>
          </div>
          <button class="btn" id="b" type="button"></button>
        </div>
      `;
      shadow.getElementById('b').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const kindNow = shadow.getElementById('box').dataset.kind || 'captcha';
        btn.textContent = '正在继续…';
        try {
          await chrome.runtime.sendMessage({
            type: 'AUTO_USER_RESUME',
            action: kindNow === 'manual' ? 'retryOtherWay' : 'continue',
          });
        } catch {}
        hideStatusBanner();
      });
    }
    const shadow = host.shadowRoot;
    const box = shadow.getElementById('box');
    box.className = `wrap ${kind === 'manual' ? 'manual' : 'captcha'}`;
    box.dataset.kind = kind;
    shadow.getElementById('t').textContent = title;
    shadow.getElementById('d').textContent = detail;
    shadow.getElementById('b').textContent = btnText;
    if (host.parentNode !== document.documentElement && host.parentNode !== document.body) {
      (document.body || document.documentElement).appendChild(host);
    }
  }

  function hideStatusBanner() {
    const host = document.getElementById(BANNER_HOST_ID);
    if (host && host.parentNode) host.parentNode.removeChild(host);
  }

  let autoMode = false;
  let autoTimer = null;
  async function tickAuto() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'AUTO_STEP_TICK' });
      autoMode = Boolean(res && res.active);
    } catch {
      autoMode = false;
    }
    if (autoMode) {
      if (!autoTimer) {
        autoTimer = window.setInterval(tickAuto, 900);
      }
    } else if (autoTimer) {
      window.clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'AUTO_PROBE') {
      sendResponse({
        ok: true,
        step: detectCurrentStep(),
        captcha: hasHumanVerification(),
        nonTotpChallenge: isNonTotpVerificationPage(),
      });
      return false;
    }
    if (msg.type === 'TRY_TOTP_METHOD') {
      sendResponse(tryTotpMethodInPage());
      return false;
    }
    if (msg.type === 'AUTO_SHOW_BANNER') {
      showStatusBanner(msg.kind, msg.title, msg.detail, msg.btnText);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'AUTO_HIDE_BANNER') {
      hideStatusBanner();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'AUTO_RESUME') {
      autoMode = true;
      void tickAuto();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type !== 'VIP_FILL') return false;
    handleFill(msg)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, reason: err?.message || String(err) }));
    return true;
  });

  // 页面加载/刷新后先探一次后台是否有未完成的自动登录会话，有则恢复自动驱动
  window.setTimeout(() => {
    if (!autoMode) void tickAuto();
  }, 700);

  const start = () => domObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['type'] });
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
