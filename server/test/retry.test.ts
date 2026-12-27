import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runWithRetry } from '../src/lib/retry.js';

const noSleep = () => Promise.resolve();

test('runWithRetry 前几次失败后在次数内成功，返回结果', async () => {
  let calls = 0;
  const res = await runWithRetry({
    maxAttempts: 5,
    budgetMs: 10_000,
    sleep: noSleep,
    run: async () => {
      calls += 1;
      if (calls < 3) throw new Error('connect failed');
      return 'ok';
    },
  });
  assert.equal(res, 'ok');
  assert.equal(calls, 3);
});

test('runWithRetry 达到最大次数仍失败时抛出最后错误', async () => {
  let calls = 0;
  await assert.rejects(
    runWithRetry({
      maxAttempts: 4,
      budgetMs: 10_000,
      sleep: noSleep,
      run: async () => {
        calls += 1;
        throw new Error(`fail-${calls}`);
      },
    }),
    /fail-4/,
  );
  assert.equal(calls, 4);
});

test('runWithRetry 超出时间预算后不再发起新尝试', async () => {
  let nowMs = 1000;
  let calls = 0;
  await assert.rejects(
    runWithRetry({
      maxAttempts: 10,
      budgetMs: 5000,
      sleep: async (ms) => { nowMs += Math.max(ms, 3000); },
      now: () => nowMs,
      run: async () => {
        calls += 1;
        throw new Error('timeout');
      },
    }),
    /timeout/,
  );
  assert.ok(calls < 10 && calls >= 1, `calls=${calls}`);
});
