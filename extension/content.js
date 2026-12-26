'use strict';

/**
 * 谷歌登录页自动填入与防窥保护：
 * 1. 邮箱页自动填邮箱并点下一步；密码页自动填密码并点下一步。
 * 2. 密码输入后立刻从 chrome.storage.session 删除密码原文，只留在 DOM 掩码输入框里直到跳转。
 * 3. 强制 input[type=password] 永远保持掩码，拦截“显示密码”开关，禁止复制剪切。
 * 4. 密码步骤走通后，一旦用户再返回/后退/刷新回到密码页，立即清空输入并弹回 myaccount.google.com。
 */
(() => {
  const KEY = 'vipAutoLogin';
  const ENTRY_TTL_MS = 10 * 60_000;
  const BOUNCE_URL = 'https://myaccount.google.com/';

  let entry = null;
  let identifierClicked = false;
  let fillingPassword = false;
  let bouncing = false;
  let initialized = false;
  const knownPasswordInputs = new WeakSet();

  const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function findEmailInput() {
    const candidates = document.querySelectorAll('input[name="identifier"], input[type="email"]');
    for (const el of candidates) {
      if (isVisible(el)) return el;
    }
    return null;
  }

  function findPasswordInput() {
    for (const el of document.querySelectorAll('input[type="password"], input[name="Passwd"]')) {
      if (el.getAttribute('type') !== 'password' && el.getAttribute('type') !== null) {
        el.setAttribute('type', 'password');
      }
      knownPasswordInputs.add(el);
      if (isVisible(el)) return el;
    }
    return null;
  }

  function setValue(el, value) {
    nativeValueSetter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function clickNext(id) {
    const holder = document.getElementById(id);
    const btn = holder ? (holder.matches('button') ? holder : holder.querySelector('button')) : null;
    const target = btn || holder;
    if (target && isVisible(target)) {
      target.click();
      return true;
    }
    for (const b of document.querySelectorAll('button')) {
      const text = (b.textContent || '').trim();
      if (isVisible(b) && /^(下一步|下一步？|Next)$/i.test(text)) {
        b.click();
        return true;
      }
    }
    return false;
  }

  async function patchEntry(patch) {
    const current = (await chrome.storage.session.get(KEY))[KEY];
    if (!current || !entry || (current.nonce && current.nonce !== entry.nonce)) return;
    const next = { ...current, ...patch };
    entry = next;
    await chrome.storage.session.set({ [KEY]: next });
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

  function hardenPasswordField(pwd) {
    knownPasswordInputs.add(pwd);
    if (pwd.getAttribute('type') !== 'password') {
      pwd.setAttribute('type', 'password');
    }
  }

  // 任何脚本或开关把密码框改成 text 明文时，立刻改回 password
  const domObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes' && m.target instanceof HTMLInputElement) {
        if (knownPasswordInputs.has(m.target) && m.target.getAttribute('type') !== 'password') {
          m.target.setAttribute('type', 'password');
        }
      }
    }
    scheduleTick();
  });

  // 拦截密码框复制、剪切以及“显示密码”开关点击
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

  let scheduled = false;
  function scheduleTick() {
    if (scheduled) return;
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      void tick();
    }, 150);
  }

  async function tick() {
    if (!initialized || bouncing) return;
    if (!entry) return;

    // 未完成的登录单超过 10 分钟作废清理；已完成登录的保持防返回标记由 background 清理密码
    if (!entry.passwordSubmitted && Date.now() - entry.createdAt > ENTRY_TTL_MS) {
      entry = null;
      await chrome.storage.session.remove(KEY);
      return;
    }

    const pwd = findPasswordInput();
    if (pwd) {
      hardenPasswordField(pwd);
      // 已经走过密码步骤后再出现密码输入框（返回、后退、刷新、历史恢复）：立即弹回。
      // 首次刚提交时给页面跳转最多 15 秒宽限，避免打断正在进行的跳转。
      if (entry.passwordSubmitted) {
        const waitedTooLong = Date.now() - (entry.submittedAt || 0) > 15000;
        if (entry.leftPasswordStep || waitedTooLong) {
          bounceAway();
        }
        return;
      }
      if (!fillingPassword && typeof entry.password === 'string' && entry.password) {
        fillingPassword = true;
        try {
          pwd.focus({ preventScroll: true });
          setValue(pwd, entry.password);
          pwd.blur();
          // 填入输入框后立刻从会话存储中抹掉密码原文，仅保留已提交标记供返回拦截使用
          const { password: _pw, ...rest } = entry;
          entry = { ...rest, passwordSubmitted: true, submittedAt: Date.now(), leftPasswordStep: false };
          await chrome.storage.session.set({ [KEY]: entry });
          window.setTimeout(() => {
            clickNext('passwordNext');
          }, 220);
          window.setTimeout(() => {
            fillingPassword = false;
          }, 1200);
        } catch {
          fillingPassword = false;
        }
      }
      return;
    }

    // 密码框已消失：说明已走过密码步骤，记录 leftPasswordStep 并确保存储无密码残留
    if (entry.passwordSubmitted && !entry.leftPasswordStep) {
      await patchEntry({ leftPasswordStep: true });
    }

    // 邮箱输入页：自动填入邮箱并进入下一步（仅未点过时自动点，避免和用户手动操作打架）
    const emailInput = findEmailInput();
    if (emailInput && entry.email && !entry.passwordSubmitted && !identifierClicked) {
      const currentVal = (emailInput.value || '').trim().toLowerCase();
      if (!currentVal || currentVal === entry.email.toLowerCase()) {
        identifierClicked = true;
        emailInput.focus({ preventScroll: true });
        setValue(emailInput, entry.email);
        emailInput.blur();
        window.setTimeout(() => {
          clickNext('identifierNext');
        }, 180);
      }
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !changes[KEY]) return;
    const next = changes[KEY].newValue || null;
    // 用户从弹窗发起了新的一次登录（nonce 变化）：重置状态，允许重新走完整流程
    if (next && (!entry || next.nonce !== entry.nonce)) {
      identifierClicked = false;
      fillingPassword = false;
      bouncing = false;
    }
    entry = next;
    scheduleTick();
  });

  window.addEventListener('popstate', scheduleTick);
  window.addEventListener('hashchange', scheduleTick);
  window.addEventListener('pageshow', scheduleTick);

  chrome.storage.session.get(KEY).then((res) => {
    entry = res[KEY] || null;
    initialized = true;
    domObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['type'],
    });
    void tick();
    window.setInterval(() => void tick(), 600);
  });
})();
