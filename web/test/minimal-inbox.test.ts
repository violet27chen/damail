import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyText } from '../src/lib/clipboard.ts';
import {
  SENDER_AVATAR_TONES,
  accountsStatusPollIntervalMs,
  formatIntervalLabel,
  resolveRefreshIntervalMs,
  senderAvatarInfo,
  shouldAutoLoadRemoteImages,
} from '../src/lib/minimalRefresh.ts';

test('copyText 在安全上下文优先调用 navigator.clipboard.writeText', async () => {
  const prevWindow = globalThis.window;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let written = '';
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: true } });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            written = text;
          },
        },
      },
    });
    const ok = await copyText('alice@gmail.com');
    assert.equal(ok, true);
    assert.equal(written, 'alice@gmail.com');
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
  }
});

test('copyText 在 HTTP 非安全上下文使用 textarea + execCommand fallback 并移除临时节点', async () => {
  const prevWindow = globalThis.window;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevDoc = globalThis.document;
  let copied = '';
  let removed = false;
  let appended = false;
  const fakeTextarea = {
    value: '',
    style: {} as Record<string, string>,
    setAttribute() {},
    focus() {},
    select() {},
    setSelectionRange() {},
    remove() {
      removed = true;
    },
  };
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: false } });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('should not call clipboard API on HTTP');
          },
        },
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: {
          appendChild(el: unknown) {
            assert.equal(el, fakeTextarea);
            appended = true;
          },
        },
        createElement(tag: string) {
          assert.equal(tag, 'textarea');
          return fakeTextarea;
        },
        getSelection() {
          return null;
        },
        execCommand(cmd: string) {
          assert.equal(cmd, 'copy');
          copied = fakeTextarea.value;
          return true;
        },
      },
    });
    const ok = await copyText('test@gmail.com');
    assert.equal(ok, true);
    assert.equal(appended, true);
    assert.equal(removed, true);
    assert.equal(copied, 'test@gmail.com');
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
  }
});

test('resolveRefreshIntervalMs 支持单账号、全部模式及最小值 5 秒保护', () => {
  const accounts = [
    { id: 1, enabled: true, pollIntervalSec: 10 },
    { id: 2, enabled: true, pollIntervalSec: 30 },
    { id: 3, enabled: false, pollIntervalSec: 5 },
    { id: 4, enabled: true, pollIntervalSec: null },
  ];
  assert.equal(resolveRefreshIntervalMs(accounts, 1, 300), 10_000);
  assert.equal(resolveRefreshIntervalMs(accounts, 2, 300), 30_000);
  assert.equal(resolveRefreshIntervalMs(accounts, 4, 300), 300_000);
  assert.equal(resolveRefreshIntervalMs([{ id: 9, enabled: true, pollIntervalSec: 1 }], 9, 300), 5_000);
  // 全部模式：忽略禁用的 5 秒账号，取启用账号中的最小值 10 秒
  assert.equal(resolveRefreshIntervalMs(accounts, null, 300), 10_000);
  assert.equal(resolveRefreshIntervalMs(undefined, null, 300), 300_000);
  assert.equal(formatIntervalLabel(5, 'zh-CN'), '5 秒');
  assert.equal(formatIntervalLabel(10, 'en'), '10s');
  assert.equal(formatIntervalLabel(300, 'zh-CN'), '5 分钟');
  assert.equal(formatIntervalLabel(3600, 'zh-CN'), '1 小时');
});

test('senderAvatarInfo 提取首字符并稳定分配配色', () => {
  const google = senderAvatarInfo('Google', 'no-reply@accounts.google.com');
  assert.equal(google.initial, 'G');
  assert.ok(SENDER_AVATAR_TONES.includes(google.tone));
  assert.deepEqual(google, senderAvatarInfo('Google', 'NO-REPLY@accounts.google.com'));

  const cjk = senderAvatarInfo('“阿里云”通知', 'notice@aliyun.com');
  assert.equal(cjk.initial, '阿');
  assert.ok(SENDER_AVATAR_TONES.includes(cjk.tone));

  const addrOnly = senderAvatarInfo('', 'overleaf@example.com');
  assert.equal(addrOnly.initial, 'O');

  const empty = senderAvatarInfo('   ', null);
  assert.equal(empty.initial, '?');
  assert.ok(SENDER_AVATAR_TONES.includes(empty.tone));
});

test('shouldAutoLoadRemoteImages 仅在开启且非高危钓鱼邮件时默认放行远程图片', () => {
  assert.equal(shouldAutoLoadRemoteImages(false, undefined), false);
  assert.equal(shouldAutoLoadRemoteImages(false, null), false);
  assert.equal(shouldAutoLoadRemoteImages(false, 'safe'), false);
  assert.equal(shouldAutoLoadRemoteImages(false, 'suspicious'), false);
  assert.equal(shouldAutoLoadRemoteImages(false, 'dangerous'), false);

  assert.equal(shouldAutoLoadRemoteImages(true, undefined), true);
  assert.equal(shouldAutoLoadRemoteImages(true, null), true);
  assert.equal(shouldAutoLoadRemoteImages(true, 'safe'), true);
  assert.equal(shouldAutoLoadRemoteImages(true, 'suspicious'), true);
  assert.equal(shouldAutoLoadRemoteImages(true, 'dangerous'), false);
});

test('accountsStatusPollIntervalMs 在同步中/连接中加快轮询，其余状态 10 秒兜底', () => {
  assert.equal(accountsStatusPollIntervalMs(undefined), 10_000);
  assert.equal(accountsStatusPollIntervalMs([]), 10_000);
  assert.equal(accountsStatusPollIntervalMs([{ status: 'idle' }, { status: 'error' }, { status: 'disabled' }]), 10_000);
  assert.equal(accountsStatusPollIntervalMs([{ status: 'idle' }, { status: 'syncing' }]), 2_000);
  assert.equal(accountsStatusPollIntervalMs([{ status: 'connecting' }]), 2_000);
});
