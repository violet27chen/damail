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

  const SUBMITTED_AT_KEY = 'vipPwdSubmittedAt';
  const LEFT_PWD_KEY = 'vipLeftPasswordStep';
  const BOUNCE_URL = 'https://accounts.google.com/';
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
    if (bouncing) return;
    if (sessionStorage.getItem(LEFT_PWD_KEY) !== '1') return;
    if (isPasswordStepUrl() || findPasswordInput()) bounceAway();
  }

  window.setInterval(() => {
    if (bouncing) return;
    // 出现邮箱输入页说明开始了新一轮登录，清掉上一次遗留的守卫标记
    if (findEmailInput()) {
      sessionStorage.removeItem(SUBMITTED_AT_KEY);
      sessionStorage.removeItem(LEFT_PWD_KEY);
      return;
    }
    const submittedAt = sessionStorage.getItem(SUBMITTED_AT_KEY);
    // 必须真正离开密码页 URL（确认密码已验证通过并跳到下一步），才算走过密码步骤；
    // 密码错误留在 /challenge/pwd 或转圈后退回密码页都不算，绝不误弹。
    if (
      submittedAt &&
      sessionStorage.getItem(LEFT_PWD_KEY) !== '1' &&
      !isPasswordStepUrl() &&
      !findPasswordInput()
    ) {
      sessionStorage.setItem(LEFT_PWD_KEY, '1');
    }
    checkBounceGuard();
  }, 300);

  // 覆盖浏览器前进/后退缓存（bfcache）恢复页面不触发 DOM 变动的情况
  window.addEventListener('pageshow', () => checkBounceGuard());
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
    sessionStorage.removeItem(LEFT_PWD_KEY);
    const pwd = findPasswordInput();
    if (pwd) {
      if (typeof msg.password !== 'string' || !msg.password) {
        return { ok: false, reason: 'no_password' };
      }
      // 用户明确点了填入密码，先清除旧的返回守卫标记以便正常走完流程
      sessionStorage.removeItem(SUBMITTED_AT_KEY);
      sessionStorage.removeItem(LEFT_PWD_KEY);
      knownPasswordInputs.add(pwd);
      pwd.setAttribute('type', 'password');
      pwd.focus({ preventScroll: true });
      setValue(pwd, msg.password);
      pwd.blur();
      sessionStorage.setItem(SUBMITTED_AT_KEY, String(Date.now()));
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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'VIP_FILL') return false;
    handleFill(msg)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, reason: err?.message || String(err) }));
    return true;
  });

  const start = () => domObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['type'] });
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
