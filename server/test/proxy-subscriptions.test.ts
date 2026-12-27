/** 订阅刷新与机场信息节点过滤单元测试（纯函数，不依赖数据库）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Proxy } from '../src/db/schema.js';
import { filterRealNodes, isInfoNode, isSubscriptionDue, planSubscriptionRefresh, type ParsedNode } from '../src/services/proxy-subscriptions.js';

// 测试里 passwordEnc 直接存明文配置，用透传 decrypt 验证「密文不同但明文一致」不触发更新
const decrypt = (p: string | null) => p ?? '';

function proxyRow(partial: Partial<Proxy> & Pick<Proxy, 'id' | 'name'>): Proxy {
  return {
    protocol: 'vless',
    host: 'example.com',
    port: 443,
    username: null,
    passwordEnc: 'secret-a',
    groupId: null,
    subscriptionId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...partial,
  };
}

function node(partial: Partial<ParsedNode> & Pick<ParsedNode, 'name'>): ParsedNode {
  return {
    protocol: 'vless',
    host: 'example.com',
    port: 443,
    username: null,
    passwordEnc: 'secret-a',
    ...partial,
  };
}

test('机场流量/到期/官网等提示节点被识别过滤，正常节点不受影响', () => {
  const info = [
    node({ name: '剩余流量：102.4 GB', host: '127.0.0.1', port: 12345 }),
    node({ name: '🇺🇸 距离下次重置剩余：12 天', host: '127.0.0.1', port: 12346 }),
    node({ name: '套餐到期：2027-05-01', host: 'example.com' }),
    node({ name: '官网：https://example.com', host: '127.0.0.1' }),
    node({ name: '【VIP】流量剩余 80GB', host: '0.0.0.0', port: 80 }),
  ];
  for (const item of info) assert.equal(isInfoNode(item), true, item.name);

  const real = [
    node({ name: '流量专线-美国01' }),
    node({ name: '美国洛杉矶 02' }),
    node({ name: '日本东京-到期低延迟' }), // 非开头关键词，不应误杀
  ];
  for (const item of real) assert.equal(isInfoNode(item), false, item.name);

  const out = filterRealNodes([...info, ...real]);
  assert.equal(out.filtered, info.length);
  assert.equal(out.nodes.length, real.length);
});

test('首次绑定分组刷新：新节点进目标组并打上 subscriptionId，清理本订阅消失的旧节点，不动手动节点', () => {
  const existing = [
    proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: 10, groupId: 3 }),
    proxyRow({ id: 2, name: '美国 02 旧下线', host: 'us2-old.com', subscriptionId: 10, groupId: 3 }),
    proxyRow({ id: 3, name: '手动美国节点', host: 'manual.com', subscriptionId: null, groupId: 3 }),
    proxyRow({ id: 4, name: '别的订阅节点', host: 'other.com', subscriptionId: 99, groupId: 3 }),
  ];
  const incoming = [
    node({ name: '美国 01', host: 'us1.com' }),
    node({ name: '美国 03 新节点', host: 'us3.com' }),
    node({ name: '剩余流量：99 GB', host: '127.0.0.1', port: 1 }),
  ];
  const plan = planSubscriptionRefresh({ incoming, existing, subscriptionId: 10, groupId: 3, decrypt });
  assert.equal(plan.insert.length, 1);
  assert.equal(plan.insert[0]!.host, 'us3.com');
  assert.deepEqual(plan.deleteIds, [2]); // 只删本订阅下线的 #2，手动 #3 和别的订阅 #4 保留
  assert.equal(plan.unchanged, 1); // #1 完全没变
  assert.deepEqual(plan.update, []); // 未变化且 groupId 已是 3，不重复写
});

test('密码/UUID 变化原地更新保留 ID；节点改名按密钥匹配原地改名', () => {
  const existing = [
    proxyRow({ id: 1, name: '美国 01', host: 'us1.com', passwordEnc: 'old-pass', subscriptionId: 10, groupId: null }),
    proxyRow({ id: 2, name: '美国-旧名字', host: 'us2.com', passwordEnc: 'same-pass', subscriptionId: 10, groupId: 3 }),
  ];
  const incoming = [
    node({ name: '美国 01', host: 'us1.com', passwordEnc: 'new-pass' }),
    node({ name: '🇺🇸 美国-新名字', host: 'us2.com', passwordEnc: 'same-pass' }),
  ];
  const plan = planSubscriptionRefresh({ incoming, existing, subscriptionId: 10, groupId: 3, decrypt });
  assert.equal(plan.insert.length, 0);
  assert.equal(plan.deleteIds.length, 0);
  assert.equal(plan.update.length, 2);
  assert.equal(plan.update[0]!.id, 1);
  assert.equal(plan.update[0]!.set.passwordEnc, 'new-pass');
  assert.equal(plan.update[0]!.set.groupId, 3); // groupId 为 null 的已有节点刷新后被归入目标组
  assert.equal(plan.update[1]!.id, 2);
  assert.equal(plan.update[1]!.set.name, '🇺🇸 美国-新名字');
  assert.equal(plan.update[1]!.set.passwordEnc, undefined); // 明文没变则不改写密文，避免无谓重启隧道
});

test('pruneGroup=true 只把组内非本次订阅节点移出组（groupId 置 null），不删除节点记录', () => {
  const existing = [
    proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: 10, groupId: 3 }),
    proxyRow({ id: 3, name: '历史手动死节点', host: 'dead.com', subscriptionId: null, groupId: 3 }),
    proxyRow({ id: 5, name: '组外手动节点', host: 'other.com', subscriptionId: null, groupId: 5 }),
    proxyRow({ id: 6, name: '复用节点', host: 'reuse.com', subscriptionId: null, groupId: null }),
  ];
  const incoming = [
    node({ name: '美国 01', host: 'us1.com' }),
    node({ name: '复用节点', host: 'reuse.com', passwordEnc: 'secret-a' }), // 与库中 #6 完全一致
    node({ name: '全新节点', host: 'new.com' }),
  ];
  const plan = planSubscriptionRefresh({ incoming, existing, subscriptionId: 10, groupId: 3, pruneGroup: true, decrypt });
  assert.deepEqual(plan.deleteIds, []); // 没有任何节点被删除
  assert.deepEqual(plan.removeFromGroupIds, [3]); // 只有组内 #3 被移出该组；#1、#6 保留，#5 不在本组不受影响
  assert.equal(plan.insert.length, 1);
  assert.equal(plan.reused, 1);
  // #6 复用的未归属节点被认领进本订阅并拉进目标组（不新增重复行，后续刷新可自动管理/清理它）
  const reuseUpdate = plan.update.find((u) => u.id === 6);
  assert.deepEqual(reuseUpdate?.set, { subscriptionId: 10, groupId: 3 });
});

test('认领历史手动导入的同名同配置节点：首次刷新后归入本订阅，第二次订阅消失时能被自动清理', () => {
  const existing = [proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: null, groupId: null })];
  const first = planSubscriptionRefresh({ incoming: [node({ name: '美国 01', host: 'us1.com' })], existing, subscriptionId: 10, groupId: 3, decrypt });
  assert.equal(first.insert.length, 0);
  assert.equal(first.deleteIds.length, 0);
  assert.deepEqual(first.update, [{ id: 1, set: { subscriptionId: 10, groupId: 3 } }]);

  // 模拟认领后的库状态：订阅再刷新一次空订阅节点已消失时（若有其它节点保留不至于整单为空），#1 会被清理
  const ownedRow = proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: 10, groupId: 3 });
  const next = planSubscriptionRefresh({ incoming: [node({ name: '美国 02', host: 'us2.com' })], existing: [ownedRow], subscriptionId: 10, groupId: 3, decrypt });
  assert.deepEqual(next.deleteIds, [1]);
});

test('识别 subconverter 拼前缀的提示节点（机场名 - 套餐到期/剩余流量）', () => {
  const fake = [
    node({ name: 'GA 赔钱机场 - 剩余流量：70.59 GB', host: 'pq.aws63.yydjc.top' }),
    node({ name: '🌐 赔钱机场 - 距离下次重置剩余：21 天', host: 'pq.aws63.yydjc.top' }),
    node({ name: '🌐 赔钱机场 - 套餐到期：2027-01-16', host: 'pq.aws63.yydjc.top' }),
  ];
  for (const f of fake) assert.equal(isInfoNode(f), true, f.name);
});

test('属于其它订阅的同配置节点：绝不抢占归属或把它搬进本订阅分组，而是独立插入本订阅行', () => {
  const existing = [
    proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: 99, groupId: 5 }),
  ];
  const incoming = [node({ name: '美国 01', host: 'us1.com' })];
  const plan = planSubscriptionRefresh({ incoming, existing, subscriptionId: 10, groupId: 6, pruneGroup: true, decrypt });
  assert.equal(plan.insert.length, 1);
  assert.deepEqual(plan.update, []); // 绝不把 #1 改 groupId 到 6 或抢走归属
  assert.deepEqual(plan.deleteIds, []);
  assert.deepEqual(plan.removeFromGroupIds, []); // pruneGroup 也不动组内属于其它订阅的节点
});

test('手动节点已停在其它分组时不被搬走；未分组或就在本组的手动重复节点仍被认领，不留 0 节点订阅', () => {
  const existing = [
    proxyRow({ id: 1, name: '美国 01', host: 'us1.com', subscriptionId: null, groupId: 5 }), // 手动放在分组 5
    proxyRow({ id: 2, name: '美国 02', host: 'us2.com', subscriptionId: null, groupId: null }), // 未分组手动节点
  ];
  const incoming = [
    node({ name: '美国 01', host: 'us1.com' }),
    node({ name: '美国 02', host: 'us2.com' }),
  ];
  const plan = planSubscriptionRefresh({ incoming, existing, subscriptionId: 10, groupId: 3, decrypt });
  assert.equal(plan.insert.length, 1);
  assert.equal(plan.insert[0]!.name, '美国 01'); // 给分组 3 独立插一行，不动分组 5 的 #1
  assert.deepEqual(plan.update, [{ id: 2, set: { subscriptionId: 10, groupId: 3 } }]);
  assert.equal(plan.reused, 1);
});

test('isSubscriptionDue 按间隔判断到期：关闭则永不自动刷新，从未刷新过立即到期', () => {
  const now = new Date('2026-12-27T12:00:00Z').getTime();
  assert.equal(isSubscriptionDue({ autoRefreshMin: null, lastSyncAt: null }, now), false);
  assert.equal(isSubscriptionDue({ autoRefreshMin: 30, lastSyncAt: null }, now), true);
  assert.equal(isSubscriptionDue({ autoRefreshMin: 60, lastSyncAt: new Date(now - 59 * 60_000) }, now), false);
  assert.equal(isSubscriptionDue({ autoRefreshMin: 60, lastSyncAt: new Date(now - 60 * 60_000) }, now), true);
  assert.equal(isSubscriptionDue({ autoRefreshMin: 360, lastSyncAt: new Date(now - 2 * 3600_000) }, now), false);
});
