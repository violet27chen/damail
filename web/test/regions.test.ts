import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findRegionPreset, flagUrl, formatRegionLabel, matchesRegionQuery, REGION_PRESETS } from '../src/lib/regions.ts';

describe('regions helper', () => {
  test('matches priority presets and extended ISO 3166-1 regions', () => {
    assert.ok(REGION_PRESETS.length >= 240);
    assert.equal(findRegionPreset('US')?.code, 'US');
    assert.equal(findRegionPreset('jp')?.code, 'JP');
    assert.equal(findRegionPreset('UK')?.code, 'GB');
    assert.equal(findRegionPreset('日本')?.code, 'JP');
    assert.equal(findRegionPreset('台湾')?.code, 'TW');
    assert.equal(findRegionPreset('香港')?.code, 'HK');
    assert.equal(findRegionPreset('Hong Kong')?.code, 'HK');
    assert.equal(findRegionPreset('冰岛')?.code, 'IS');
    assert.equal(findRegionPreset('波兰')?.code, 'PL');
    assert.equal(findRegionPreset('瑞士')?.code, 'CH');
    assert.equal(findRegionPreset('自定义节点'), null);
    assert.equal(findRegionPreset(''), null);
    assert.equal(findRegionPreset(null), null);
  });

  test('builds offline flag SVG URL from ISO code', () => {
    assert.equal(flagUrl('US'), '/flags/us.svg');
    assert.equal(flagUrl('tw'), '/flags/tw.svg');
  });

  test('formats preset labels by locale and preserves custom values', () => {
    assert.equal(formatRegionLabel('US', 'zh-CN'), '美国');
    assert.equal(formatRegionLabel('US', 'en'), 'United States');
    assert.equal(formatRegionLabel('tw', 'zh-CN'), '台湾');
    assert.equal(formatRegionLabel('IS', 'zh-CN'), '冰岛');
    assert.equal(formatRegionLabel('自定义节点', 'zh-CN'), '自定义节点');
    assert.equal(formatRegionLabel('  Custom Region  ', 'en'), 'Custom Region');
    assert.equal(formatRegionLabel(undefined, 'zh-CN'), '');
  });

  test('matchesRegionQuery searches code, zh, en, and aliases', () => {
    const sg = REGION_PRESETS.find((p) => p.code === 'SG')!;
    const gb = REGION_PRESETS.find((p) => p.code === 'GB')!;
    const tr = REGION_PRESETS.find((p) => p.code === 'TR')!;
    assert.equal(matchesRegionQuery(sg, 'sg'), true);
    assert.equal(matchesRegionQuery(sg, '新加'), true);
    assert.equal(matchesRegionQuery(sg, 'singa'), true);
    assert.equal(matchesRegionQuery(gb, '英区'), true);
    assert.equal(matchesRegionQuery(tr, 'turkiye'), true);
    assert.equal(matchesRegionQuery(sg, '日本'), false);
  });
});
