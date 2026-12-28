/**
 * QQ 机器人接入的纯逻辑与毫秒级容器启动测试（不访问数据库、不连接外网）。
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import {
  countQqbotUsers,
  markdownToPlainText,
  splitQqMarkdown,
  splitQqText,
  toQqMarkdown,
} from '../src/services/qqbot.js';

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

test('toQqMarkdown 保留支持的语法并改写 QQ 不支持的表格/代码块/多级标题', () => {
  const src = [
    '### 今日邮件概况',
    '**重要**：你有 *3* 封未读，详见 [邮箱](https://example.com/mail)。运行 `pnpm build` 即可。',
    '* 第一项',
    '+ [x] 已完成',
    '---',
    '| 发件人 | 状态 | 数量 |',
    '| :--- | ---: | ---: |',
    '| Alice | 正常 | 12 |',
    '| Bob | 待处理 | 3 |',
    '```bash',
    'ls -la',
    'echo "hi"',
    '```',
    '![截图](/api/files/local.png)',
  ].join('\n');
  const out = toQqMarkdown(src);
  assert.ok(out.includes('**今日邮件概况**'));
  assert.ok(out.includes('**重要**：你有 *3* 封未读，详见 [邮箱](https://example.com/mail)。运行 pnpm build 即可。'));
  assert.ok(out.includes('- 第一项'));
  assert.ok(out.includes('- ☑ 已完成'));
  assert.ok(out.includes('***'));
  assert.ok(out.includes('- **Alice** ｜ 状态：正常 ｜ 数量：12'));
  assert.ok(out.includes('- **Bob** ｜ 状态：待处理 ｜ 数量：3'));
  assert.ok(!out.includes('|---') && !out.includes(':---'));
  assert.ok(!out.includes('```') && out.includes('> ls -la'));
  assert.ok(!out.includes('/api/files/local.png'));
});

test('splitQqMarkdown 保留链接并按字节预算切块、超长限制条数', () => {
  const parts = splitQqMarkdown('链接 [官网](https://qq.com) 正常\n\n' + '中文段落内容。\n\n'.repeat(800));
  assert.ok(parts.length >= 1 && parts.length <= 4);
  for (const p of parts) {
    assert.ok(Buffer.byteLength(p, 'utf8') <= 3400);
  }
  assert.ok(parts[0]!.includes('[官网](https://qq.com)'));
});

test('markdownToPlainText 降级纯文本不残留 Markdown 标记', () => {
  const plain = markdownToPlainText('## 标题\n\n**加粗** 和 [链接](https://a.b) 以及 > 引用'.replace('> ', '') + '\n> 引用行');
  assert.ok(!plain.includes('**') && !plain.includes('#') && !plain.includes(']('));
  assert.ok(plain.includes('标题') && plain.includes('链接（https://a.b）') && plain.includes('引用行'));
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
