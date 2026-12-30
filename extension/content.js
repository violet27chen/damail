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

  const BOUNCE_URL = 'https://accounts.google.com/signin/v2/identifier?flowName=GlifWebSignIn&flowEntry=AddSession&hl=en';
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
      if (txt && txt.length < 40 && regex.test(txt)) {
        return b.closest('button, a, [role="button"]') || b;
      }
    }
    return null;
  }

  // 已登录谷歌账号时打开的可能是账号选择页：找到「使用其他账号 / Add another account」入口
  const ADD_ACCOUNT_TEXT_RE = /^(使用其他账号|使用其他帳號|添加其他账号|新增其他帳號|添加账号|添加帳號|Use another account|Add another account|Add account)$/i;

  function findAddAccountControl() {
    if (detectCurrentStep() !== 'none') return null;
    for (const el of document.querySelectorAll('button, a, [role="button"], [role="link"], li, div, span')) {
      if (!isVisible(el)) continue;
      const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (!ADD_ACCOUNT_TEXT_RE.test(txt)) continue;
      return el.closest('button, a, [role="button"], [role="link"], li') || el;
    }
    return null;
  }

  function clickAddAccountInPage() {
    const el = findAddAccountControl();
    if (!el) return { clicked: false };
    el.click();
    return { clicked: true };
  }

  function isNonTotpVerificationPage() {
    if (location.pathname.includes('/challenge/totp') || isPasswordStepUrl()) return false;
    const hasEntry = Boolean(findButtonByText(/^(试试其他方式|尝试其他方式|更多验证方式|Try another way|Use another method)/i));
    const selectionPage = location.pathname.includes('/challenge/selection') || location.pathname.includes('/challenge/');
    return selectionPage && hasEntry;
  }

  // 登录后的可选推广/引导页：如「更快登录 / 创建通行密钥」「Add a selfie for sign-in」「添加辅助手机/邮箱」等，
  // 特征是存在「以后再说 / Not now / Skip」按钮、不在 /challenge/ 验证页且没有「试试其他方式」。
  const SKIP_LATER_TEXT_RE = /^(以后再说|以後再說|稍后再说|稍後再說|下次再说|下次再說|暂不|暫不|跳过|跳過|不用了|暂不添加|暫不添加|Not now|Maybe later|Skip|Skip for now|No thanks)$/i;

  function isPasskeyUpsellPage() {
    if (detectCurrentStep() !== 'none' || hasHumanVerification()) return false;
    if (location.pathname.includes('/challenge/')) return false;
    if (!findButtonByText(SKIP_LATER_TEXT_RE)) return false;
    if (findButtonByText(/^(试试其他方式|尝试其他方式|更多验证方式|Try another way|Use another method)/i)) return false;
    const pathLower = location.pathname.toLowerCase();
    if (/\/(passkey|selfie|speedbump|interstitial|recoveryoptions)/.test(pathLower)) return true;
    const mainEl = document.querySelector('main, [role="main"]');
    const text = ((mainEl && mainEl.textContent) || (document.body && document.body.textContent) || '').slice(0, 8000);
    return /通行密钥|通行金鑰|通行密碼|passkeys?\b|更快登录|更快登入|faster sign-?in|simplify your sign-?in|简化登录|簡化登入|selfie|video of your face|自拍|面部视频|臉部影片|人脸|人臉|protect your account|保护您的账号|保護您的帳戶|recovery (phone|email)|辅助(电话|邮箱)|輔助(電話|電子郵件)|home address|家庭住址|add phone number|添加电话号码|get more from your number/i.test(text);
  }

  function skipPasskeyPromptInPage() {
    const btn = findButtonByText(SKIP_LATER_TEXT_RE);
    if (!btn || !isPasskeyUpsellPage()) return { clicked: null };
    btn.click();
    return { clicked: 'skipLater' };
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

  // ================= 右下角常驻自动登录悬浮卡片 =================
  let autoMode = false;
  const WIDGET_HOST_ID = 'damail-login-widget-host';
  let widgetMode = 'idle'; // idle | picking | running
  let widgetCollapsed = false;
  let widgetAccounts = [];
  let widgetServerUrl = '';
  let widgetFilter = '';
  let widgetError = '';
  let widgetLoading = false;
  let lastTickInfo = {};

  function buildWidgetHost() {
    if (location.hostname !== 'accounts.google.com') return null;
    let host = document.getElementById(WIDGET_HOST_ID);
    if (host) return host;
    host = document.createElement('div');
    host.id = WIDGET_HOST_ID;
    host.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;z-index:2147483646;';
    (document.body || document.documentElement).appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .card {
          position: fixed; right: 20px; bottom: 76px; width: 290px;
          background: #ffffff; color: #0f172a; border-radius: 14px;
          box-shadow: 0 10px 32px rgba(15, 23, 42, 0.22);
          border: 1px solid rgba(15, 23, 42, 0.12);
          font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
          overflow: hidden;
        }
        .hd {
          display: flex; align-items: center; justify-content: space-between;
          padding: 10px 14px; background: #f8fafc; border-bottom: 1px solid #e2e8f0;
        }
        .hd.is-running { background: #eff6ff; border-bottom-color: #bfdbfe; }
        .title { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 800; color: #0f172a; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: #94a3b8; }
        .dot.live { background: #22c55e; box-shadow: 0 0 0 3px rgba(34,197,94,0.2); }
        .min-btn { border: none; background: transparent; color: #64748b; font-size: 15px; cursor: pointer; padding: 0 4px; line-height: 1.2; }
        .bd { padding: 12px 14px; }
        .big-btn {
          width: 100%; height: 38px; border: none; border-radius: 9px; cursor: pointer;
          background: #2563eb; color: #ffffff; font-size: 14px; font-weight: 700;
          font-family: inherit;
        }
        .big-btn:hover { background: #1d4ed8; }
        .big-btn:disabled { opacity: 0.6; cursor: default; }
        .pick-top { display: flex; gap: 6px; margin-bottom: 8px; }
        .search {
          flex: 1; min-width: 0; border: 1px solid #cbd5e1; border-radius: 8px;
          padding: 6px 9px; font-size: 12.5px; font-family: inherit; outline: none;
        }
        .search:focus { border-color: #2563eb; }
        .back-btn {
          flex: none; border: 1px solid #cbd5e1; background: #f8fafc; color: #475569;
          border-radius: 8px; padding: 0 10px; font-size: 12px; cursor: pointer; font-family: inherit;
        }
        .list { max-height: 230px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
        .acc-btn {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          width: 100%; text-align: left; border: 1px solid #e2e8f0; background: #ffffff;
          border-radius: 8px; padding: 8px 10px; cursor: pointer; font-family: inherit;
        }
        .acc-btn:hover { border-color: #2563eb; background: #f0f7ff; }
        .acc-btn.is-vip { border-color: rgba(217,119,6,0.35); background: #fffbeb; }
        .acc-email { font-size: 12px; font-weight: 700; color: #0f172a; word-break: break-all; }
        .vip-tag {
          flex: none; font-size: 10px; font-weight: 800; color: #92400e;
          background: #fde68a; border-radius: 4px; padding: 1px 5px;
        }
        .hint { font-size: 12px; color: #64748b; line-height: 1.5; }
        .err { font-size: 12px; color: #dc2626; line-height: 1.45; margin-top: 8px; word-break: break-word; }
        .run-email { font-size: 12.5px; font-weight: 800; color: #0f172a; word-break: break-all; margin-bottom: 6px; }
        .run-step { font-size: 12.5px; color: #1d4ed8; font-weight: 600; margin-bottom: 10px; line-height: 1.45; }
        .run-step.paused { color: #b91c1c; }
        .run-actions { display: flex; gap: 8px; }
        .small-btn {
          flex: 1; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155;
          border-radius: 8px; padding: 6px 0; font-size: 12.5px; font-weight: 600;
          cursor: pointer; font-family: inherit;
        }
        .small-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
      </style>
      <div class="card" id="card">
        <div class="hd" id="hd">
          <div class="title"><span class="dot" id="dot"></span><span>自动登录</span></div>
          <button class="min-btn" id="minBtn" type="button" title="收起/展开">−</button>
        </div>
        <div class="bd" id="bd"></div>
      </div>
    `;
    shadow.getElementById('minBtn').addEventListener('click', () => {
      widgetCollapsed = !widgetCollapsed;
      renderWidget();
    });
    return host;
  }

  function renderWidget() {
    const host = buildWidgetHost();
    if (!host || !host.shadowRoot) return;
    const s = host.shadowRoot;
    const bd = s.getElementById('bd');
    const hd = s.getElementById('hd');
    const dot = s.getElementById('dot');
    const minBtn = s.getElementById('minBtn');

    hd.className = `hd${widgetMode === 'running' ? ' is-running' : ''}`;
    dot.className = `dot${widgetMode === 'running' ? ' live' : ''}`;
    minBtn.textContent = widgetCollapsed ? '＋' : '−';
    bd.style.display = widgetCollapsed ? 'none' : 'block';
    bd.innerHTML = '';
    widgetError = widgetError || '';

    if (widgetCollapsed) return;

    if (widgetMode === 'idle') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'big-btn';
      btn.id = 'startLoginBtn';
      btn.textContent = widgetLoading ? '正在加载账号…' : '开始登录';
      btn.disabled = widgetLoading;
      btn.addEventListener('click', () => void enterPicking());
      bd.appendChild(btn);
      if (widgetError) {
        const err = document.createElement('div');
        err.className = 'err';
        err.textContent = widgetError;
        bd.appendChild(err);
      }
      return;
    }

    if (widgetMode === 'picking') {
      const top = document.createElement('div');
      top.className = 'pick-top';
      const input = document.createElement('input');
      input.className = 'search';
      input.type = 'text';
      input.placeholder = '搜索邮箱选一个账号…';
      input.value = widgetFilter;
      input.addEventListener('input', () => {
        widgetFilter = input.value;
        renderAccountRows(listEl);
      });
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'back-btn';
      back.textContent = '返回';
      back.addEventListener('click', () => {
        widgetMode = 'idle';
        widgetError = '';
        renderWidget();
      });
      top.appendChild(input);
      top.appendChild(back);
      bd.appendChild(top);

      const listEl = document.createElement('div');
      listEl.className = 'list';
      bd.appendChild(listEl);
      renderAccountRows(listEl);

      if (widgetError) {
        const err = document.createElement('div');
        err.className = 'err';
        err.textContent = widgetError;
        bd.appendChild(err);
      }
      window.setTimeout(() => input.focus({ preventScroll: true }), 20);
      return;
    }

    // running 状态
    const emailEl = document.createElement('div');
    emailEl.className = 'run-email';
    emailEl.id = 'runEmail';
    const stepEl = document.createElement('div');
    stepEl.className = 'run-step';
    stepEl.id = 'runStep';
    const actions = document.createElement('div');
    actions.className = 'run-actions';
    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'small-btn primary';
    resumeBtn.id = 'runResumeBtn';
    resumeBtn.textContent = '继续自动登录';
    resumeBtn.style.display = lastTickInfo.pausedReason ? '' : 'none';
    resumeBtn.addEventListener('click', async () => {
      try { await chrome.runtime.sendMessage({ type: 'AUTO_USER_RESUME', action: 'continue' }); } catch {}
      void tickAuto();
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'small-btn';
    cancelBtn.textContent = '取消登录';
    cancelBtn.addEventListener('click', async () => {
      try { await chrome.runtime.sendMessage({ type: 'STOP_AUTO_LOGIN' }); } catch {}
      autoMode = false;
      hideStatusBanner();
      widgetMode = 'idle';
      renderWidget();
    });
    actions.appendChild(resumeBtn);
    actions.appendChild(cancelBtn);
    bd.appendChild(emailEl);
    bd.appendChild(stepEl);
    bd.appendChild(actions);
    updateRunningLabels();

    function renderAccountRows(container) {
      container.innerHTML = '';
      const q = widgetFilter.trim().toLowerCase();
      const list = widgetAccounts.filter((a) => !q || String(a.email).toLowerCase().includes(q));
      if (!list.length) {
        const h = document.createElement('div');
        h.className = 'hint';
        h.textContent = '没有匹配的邮箱';
        container.appendChild(h);
        return;
      }
      for (const a of list) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `acc-btn${a.vip ? ' is-vip' : ''}`;
        const em = document.createElement('span');
        em.className = 'acc-email';
        em.textContent = a.email;
        item.appendChild(em);
        if (a.vip) {
          const tag = document.createElement('span');
          tag.className = 'vip-tag';
          tag.textContent = 'VIP';
          item.appendChild(tag);
        }
        item.addEventListener('click', () => void startAccountFromWidget(a));
        container.appendChild(item);
      }
    }
  }

  function updateRunningLabels() {
    const host = document.getElementById(WIDGET_HOST_ID);
    if (!host || !host.shadowRoot || widgetMode !== 'running') return;
    const s = host.shadowRoot;
    const emailEl = s.getElementById('runEmail');
    const stepEl = s.getElementById('runStep');
    const resumeBtn = s.getElementById('runResumeBtn');
    if (!emailEl || !stepEl) return;

    emailEl.textContent = lastTickInfo.email || '正在登录…';
    const cur = detectCurrentStep();
    const paused = lastTickInfo.pausedReason || '';
    let text = '正在准备下一步…';
    if (paused === 'captcha') text = '已暂停：请先完成人机验证后继续';
    else if (paused === 'manual') text = '已暂停：请手动选择身份验证器方式';
    else if (cur === 'password') text = '正在填入密码并进入下一步…';
    else if (cur === 'totp') text = '正在填入身份验证码并验证…';
    else if (cur === 'email') text = '正在填入邮箱并进入下一步…';
    else if (isPasskeyUpsellPage()) text = '正在点「以后再说」跳过通行密钥推广…';
    else if (findAddAccountControl()) text = '正在切换到「使用其他账号」…';
    else text = '正在切换到身份验证器方式…';
    if (lastTickInfo.lastError) text += `（${lastTickInfo.lastError}）`;
    stepEl.textContent = text;
    stepEl.className = `run-step${paused ? ' paused' : ''}`;
    if (resumeBtn) resumeBtn.style.display = paused ? '' : 'none';
  }

  async function enterPicking() {
    widgetLoading = true;
    widgetError = '';
    renderWidget();
    try {
      const res = await chrome.runtime.sendMessage({ type: 'EXT_LIST_ACCOUNTS' });
      if (!res || !res.ok) throw new Error((res && res.error) || '拉取账号列表失败');
      widgetServerUrl = res.serverUrl || '';
      // 普通账号排在前，VIP 排在后，避免默认优先看到 VIP
      widgetAccounts = [
        ...(res.accounts || []).filter((a) => !a.vip),
        ...(res.accounts || []).filter((a) => a.vip),
      ];
      widgetMode = 'picking';
    } catch (err) {
      widgetError = err?.message || String(err);
    } finally {
      widgetLoading = false;
      renderWidget();
    }
  }

  async function startAccountFromWidget(account) {
    widgetError = '';
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'START_AUTO_LOGIN',
        fromPage: true,
        accountId: account.id,
        email: account.email,
        serverUrl: widgetServerUrl,
      });
      if (!res || !res.ok) throw new Error((res && res.error) || '启动自动登录失败');
      lastTickInfo = { email: account.email, pausedReason: null };
      widgetMode = 'running';
      autoMode = true;
      renderWidget();
      void tickAuto();
    } catch (err) {
      widgetError = err?.message || String(err);
      renderWidget();
    }
  }

  // 只在谷歌账号登录界面（accounts.google.com）出现右下角悬浮卡片
  if (location.hostname === 'accounts.google.com') {
    const mount = () => { if (location.hostname === 'accounts.google.com') renderWidget(); };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
    window.setInterval(() => {
      if (location.hostname !== 'accounts.google.com') {
        document.getElementById(WIDGET_HOST_ID)?.remove();
        return;
      }
      if (!document.getElementById(WIDGET_HOST_ID)) renderWidget();
      else if (widgetMode === 'running' && !widgetCollapsed) updateRunningLabels();
    }, 1500);
  }

  let autoTimer = null;
  async function tickAuto() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'AUTO_STEP_TICK' });
      const wasActive = autoMode;
      autoMode = Boolean(res && res.active);
      if (autoMode) {
        lastTickInfo = res;
        if (widgetMode !== 'running') {
          widgetMode = 'running';
          widgetCollapsed = false;
          renderWidget();
        } else {
          updateRunningLabels();
        }
      } else if (wasActive) {
        widgetMode = 'idle';
        hideStatusBanner();
        renderWidget();
      }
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
        passkeyPrompt: isPasskeyUpsellPage(),
        addAccountChooser: Boolean(findAddAccountControl()),
      });
      return false;
    }
    if (msg.type === 'CLICK_ADD_ACCOUNT') {
      sendResponse(clickAddAccountInPage());
      return false;
    }
    if (msg.type === 'SKIP_PASSKEY_PROMPT') {
      sendResponse(skipPasskeyPromptInPage());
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
      widgetMode = 'running';
      widgetCollapsed = false;
      renderWidget();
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
