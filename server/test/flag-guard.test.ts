import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import {
  FLAG_GUARD_TTL_MS,
  applyLocalFlagGuards,
  clearLocalFlagGuards,
  rememberLocalFlags,
} from '../src/lib/flag-guard.js';

describe('flag-guard 本地标记保护窗口', () => {
  beforeEach(() => clearLocalFlagGuards());

  test('保护期内服务器旧的未读 FLAGS 不会把刚标已读的邮件刷回未读', () => {
    rememberLocalFlags(10, [101, 102], { seen: true }, 1000);
    const serverRows = [
      { uid: 101, seen: false, flagged: true, answered: false },
      { uid: 102, seen: false, flagged: false, answered: false },
      { uid: 103, seen: false, flagged: false, answered: false }, // 未保护的行照常同步服务器值
    ];
    const out = applyLocalFlagGuards(10, serverRows, 5000);
    assert.deepEqual(out[0], { uid: 101, seen: true, flagged: true, answered: false });
    assert.equal(out[1].seen, true);
    assert.equal(out[2].seen, false);
  });

  test('用户随后反向标回未读会覆盖旧保护，旧任务不会挡住新操作', () => {
    rememberLocalFlags(10, [101], { seen: true }, 1000);
    rememberLocalFlags(10, [101], { seen: false }, 2000);
    const out = applyLocalFlagGuards(10, [{ uid: 101, seen: true, flagged: false, answered: false }], 3000);
    assert.equal(out[0].seen, false);
  });

  test('部分字段保护合并：只保护 patch 里出现的字段，其余字段仍跟随服务器', () => {
    rememberLocalFlags(10, [101], { flagged: true }, 1000);
    const out = applyLocalFlagGuards(10, [{ uid: 101, seen: false, flagged: false, answered: true }], 2000);
    assert.deepEqual(out[0], { uid: 101, seen: false, flagged: true, answered: true });
  });

  test('保护窗口到期后清理并恢复以服务器为准；不同文件夹互不影响', () => {
    rememberLocalFlags(10, [101], { seen: true }, 1000);
    assert.equal(applyLocalFlagGuards(10, [{ uid: 101, seen: false, flagged: false, answered: false }], 1000 + FLAG_GUARD_TTL_MS + 1)[0].seen, false);
    // 其它文件夹同 uid 不受影响
    rememberLocalFlags(10, [101], { seen: true }, 2000);
    assert.equal(applyLocalFlagGuards(11, [{ uid: 101, seen: false, flagged: false, answered: false }], 3000)[0].seen, false);
  });
});
