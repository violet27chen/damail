/**
 * QQ 机器人接入的纯逻辑与毫秒级容器启动测试（不访问数据库、不连接外网）。
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { countQqbotUsers, splitQqText } from '../src/services/qqbot.js';

test('接入用户数按 QQ openid 去重，缺失 openid 的按绑定数计', () => {
  assert.equal(countQqbotUsers([]), 0);
  assert.equal(
    countQqbotUsers([
      { id: 1, qqOpenid: 'user-a' },
      { id: 2, qqOpenid: 'user-a' },
      { id: 3, qqOpenid: 'user-b' },
      { id: 4, qqOpenid: null },
      { id: 5, qqOpenid: null },
    ]),
    4,
  );
});

test('回复分段与链接转换保持纯文本可读且不超长', () => {
  assert.deepEqual(splitQqText('  你好   世界  '), ['你好   世界']);
  assert.deepEqual(splitQqText('[官方链接](https://example.com/a)'), ['官方链接（https://example.com/a）']);
  const chunks = splitQqText('段一\n\n'.repeat(1200), 1800);
  assert.ok(chunks.length >= 2 && chunks.length <= 4);
  for (const c of chunks) assert.ok(c.length <= 1800);
});

test('多个 QQBot 容器实例互相隔离且启动调度在毫秒级完成', async () => {
  const t0 = performance.now();
  const bots = Array.from({ length: 8 }, (_, i) =>
    new QQBot({
      appId: `test-app-${i}`,
      appSecret: `secret-${i}`,
      accountId: `test-${i}`,
      tokenPrefetch: 'async',
      logger: { info: () => {}, error: () => {} },
    }),
  );
  // 使用已中止的 signal 调用 start：立即返回 Promise、不发起任何网络连接，验证启动路径不阻塞
  const aborted = new AbortController();
  aborted.abort();
  await Promise.all(bots.map((b) => b.start(aborted.signal)));
  const totalMs = performance.now() - t0;
  assert.ok(totalMs < 50, `8 个容器启动耗时 ${totalMs.toFixed(2)}ms，应远小于 50ms`);
  assert.equal(new Set(bots.map((b) => b.tokenManager)).size, bots.length);
  for (const b of bots) {
    b.stop();
    assert.equal(b.connectionState, 'idle');
  }
});
