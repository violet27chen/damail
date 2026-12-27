import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeInputEdit } from '../src/lib/inputEdit.ts';

test('computeInputEdit 剪切选区文本并把光标停在剪切处', () => {
  assert.deepEqual(computeInputEdit('hello world', 0, 5, 'cut'), { nextValue: ' world', start: 0, end: 0, changed: true });
  // 空选区剪切不改动文本
  assert.deepEqual(computeInputEdit('abc', 2, 2, 'cut'), { nextValue: 'abc', start: 2, end: 2, changed: false });
});

test('computeInputEdit 粘贴替换选区或按光标插入，并处理越界光标', () => {
  assert.deepEqual(computeInputEdit('hello world', 0, 5, 'paste', 'hi'), { nextValue: 'hi world', start: 2, end: 2, changed: true });
  assert.deepEqual(computeInputEdit('abcd', null, null, 'paste', 'X'), { nextValue: 'abcdX', start: 5, end: 5, changed: true });
  assert.deepEqual(computeInputEdit('ab', -5, 99, 'paste', 'Z'), { nextValue: 'Z', start: 1, end: 1, changed: true });
});

test('computeInputEdit 全选返回完整范围且不修改值', () => {
  assert.deepEqual(computeInputEdit('搜索关键词', 2, 3, 'selectAll'), { nextValue: '搜索关键词', start: 0, end: 5, changed: false });
});
