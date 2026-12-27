import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { accounts, proxies, proxySubscriptions, type Proxy, type ProxySubscription } from '../db/schema.js';
import { decryptSecret } from '../lib/crypto.js';
import { parseNodeInput, readSubscription } from './proxy-subscription.js';
import { releaseProxy, testProxy } from './proxy.js';
import { recordProxyHealth } from './proxy-groups.js';
import { closeImapWriter } from '../sync/imap-writer.js';
import { syncEngine } from '../sync/engine.js';
import { detectAccountGeo } from './account-geo.js';

export type ParsedNode = {
  name: string;
  protocol: string;
  host: string;
  port: number;
  username: string | null;
  passwordEnc: string | null;
};

const INFO_NAME_PATTERN =
  /^(?:剩余流量|流量剩余|可用流量|总流量|套餐到期|到期时间|套餐到期时间|距离下次重置|下次重置|重置时间|订阅信息|订阅地址|官网|官网地址|永久官网|官方地址|使用教程|新手教程|客服|官方群|电报群|TG群|QQ群|交流群|更新订阅|获取订阅)/i;

/** 机场订阅里常见的流量/到期提示假节点（有配 127.0.0.1 的，也有 subconverter 拼机场名前缀配真实地址的） */
export function isInfoNode(node: { name: string; host: string }): boolean {
  const name = node.name.trim();
  // 强特征短语出现即视为提示节点（正常节点名不会叫「剩余流量：xx」「距离下次重置剩余：xx」「套餐到期：xx」）
  if (/剩余流量|流量剩余|套餐到期|距离下次重置|下次重置剩余/.test(name)) return true;
  // 按常见分隔符切分后，任一段以提示词开头（兼容「GA 赔钱机场 - 剩余流量：70 GB」这种前缀）
  const segments = name.split(/[-—|丨–]/);
  for (const seg of segments) {
    const cleaned = seg.replace(/^[^\p{Script=Han}\p{L}\p{N}]+/u, '').trim();
    if (INFO_NAME_PATTERN.test(cleaned)) return true;
  }
  const local = node.host === '127.0.0.1' || node.host === '0.0.0.0' || node.host === 'localhost' || node.host === '::1';
  return local && /流量|到期|重置|官网|套餐|订阅/.test(name);
}

export function filterRealNodes(input: ParsedNode[]): { nodes: ParsedNode[]; filtered: number } {
  const nodes = input.filter((n) => !isInfoNode(n));
  return { nodes, filtered: input.length - nodes.length };
}

type Decrypt = (payload: string | null) => string;

const defaultDecrypt: Decrypt = (payload) => {
  if (!payload) return '';
  try {
    return decryptSecret(payload);
  } catch {
    return '';
  }
};

/** 名称无关的节点身份：用于识别「同一个节点改了名」 */
export function nodeEndpointKey(
  p: { protocol: string; host: string; port: number; username: string | null; passwordEnc: string | null },
  decrypt: Decrypt = defaultDecrypt,
): string {
  return JSON.stringify([p.protocol, p.host.toLowerCase(), p.port, p.username ?? null, decrypt(p.passwordEnc)]);
}

export function nodeFullKey(p: ParsedNode, decrypt: Decrypt = defaultDecrypt): string {
  return JSON.stringify([p.name, p.protocol, p.host.toLowerCase(), p.port, p.username ?? null, decrypt(p.passwordEnc)]);
}

/** 同名同地址身份：用于识别「名称没变但密码/UUID/配置变了」，原地更新保留原 id */
function nodeNameAddressKey(p: { name: string; protocol: string; host: string; port: number; username: string | null }): string {
  return JSON.stringify([p.name, p.protocol, p.host.toLowerCase(), p.port, p.username ?? null]);
}

export type RefreshPlan = {
  insert: ParsedNode[];
  update: Array<{ id: number; set: Partial<ParsedNode> & { groupId?: number | null; subscriptionId?: number } }>;
  deleteIds: number[];
  removeFromGroupIds: number[];
  unchanged: number;
  reused: number;
};

/**
 * 纯函数：计算一次订阅刷新要怎么增/改/删/移出分组。
 * - 只更新、删除属于本订阅（subscriptionId 相同）的节点；手动节点与其它订阅节点绝不误删。
 * - groupId 非 null 时，新节点和本订阅已有节点都会归入该组。
 * - pruneGroup=true 时，把目标组内不属于本次刷新保留集合的其它节点移出该组（groupId 置 null，不删除节点本身）。
 */
export function planSubscriptionRefresh(opts: {
  incoming: ParsedNode[];
  existing: Proxy[];
  subscriptionId: number;
  groupId: number | null;
  pruneGroup?: boolean;
  decrypt?: Decrypt;
}): RefreshPlan {
  const { incoming, existing, subscriptionId, groupId, pruneGroup = false } = opts;
  const decrypt = opts.decrypt ?? defaultDecrypt;

  const seenIncoming = new Set<string>();
  const deduped: ParsedNode[] = [];
  for (const node of filterRealNodes(incoming).nodes) {
    const full = nodeFullKey(node, decrypt);
    if (seenIncoming.has(full)) continue;
    seenIncoming.add(full);
    deduped.push(node);
  }

  const owned = existing.filter((p) => p.subscriptionId === subscriptionId);
  const usedOwned = new Set<number>();
  const keepIds = new Set<number>();
  const insert: ParsedNode[] = [];
  const update: RefreshPlan['update'] = [];
  let unchanged = 0;
  let reused = 0;

  const applyMatch = (row: Proxy, node: ParsedNode) => {
    usedOwned.add(row.id);
    keepIds.add(row.id);
    const set: Partial<ParsedNode> & { groupId?: number | null } = {};
    if (row.name !== node.name) set.name = node.name;
    if (row.protocol !== node.protocol) set.protocol = node.protocol;
    if (row.host !== node.host) set.host = node.host;
    if (row.port !== node.port) set.port = node.port;
    if ((row.username ?? null) !== (node.username ?? null)) set.username = node.username ?? null;
    if (decrypt(row.passwordEnc) !== decrypt(node.passwordEnc)) set.passwordEnc = node.passwordEnc;
    if (groupId !== null && row.groupId !== groupId) set.groupId = groupId;
    if (Object.keys(set).length) update.push({ id: row.id, set });
    else unchanged += 1;
  };

  // 第一轮：按「名称 + 地址」匹配（原地更新配置/密码，保留节点 ID）
  const remaining: ParsedNode[] = [];
  for (const node of deduped) {
    const key = nodeNameAddressKey(node);
    const match = owned.find((row) => !usedOwned.has(row.id) && nodeNameAddressKey(row) === key);
    if (match) applyMatch(match, node);
    else remaining.push(node);
  }

  // 第二轮：剩余未匹配的按「协议 + 地址 + 密钥」匹配（机场改了节点名的场景）
  for (const node of remaining) {
    const epKey = nodeEndpointKey(node, decrypt);
    const match = owned.find((row) => !usedOwned.has(row.id) && nodeEndpointKey(row, decrypt) === epKey);
    if (match) {
      applyMatch(match, node);
      continue;
    }
    // 非本订阅已有节点：只在「它是未归属手动节点、且不会被抢出其它分组」时才原地认领。
    // 若它属于别的订阅，或手动节点已经停在另一个分组里：绝不改它的归属和分组（避免跨订阅/跨分组抽走节点，
    // 也避免被复用节点仍挂在别人名下导致本订阅显示 0 节点），而是给本订阅独立插一行。
    const fullKey = nodeFullKey(node, decrypt);
    const dup = existing.find(
      (row) =>
        !keepIds.has(row.id) &&
        row.subscriptionId === null &&
        (groupId === null || row.groupId === null || row.groupId === groupId) &&
        nodeFullKey(row, decrypt) === fullKey,
    );
    if (dup) {
      keepIds.add(dup.id);
      reused += 1;
      const set: Partial<ParsedNode> & { groupId?: number | null; subscriptionId?: number } = {};
      set.subscriptionId = subscriptionId;
      if (groupId !== null && dup.groupId !== groupId) set.groupId = groupId;
      if (Object.keys(set).length) update.push({ id: dup.id, set });
      continue;
    }
    insert.push(node);
  }

  const deleteIds = owned.filter((row) => !keepIds.has(row.id)).map((row) => row.id);
  const removeFromGroupIds =
    pruneGroup && groupId !== null
      ? existing
          .filter((row) => row.groupId === groupId && !keepIds.has(row.id) && (row.subscriptionId === null || row.subscriptionId === subscriptionId))
          .map((row) => row.id)
      : [];

  return { insert, update, deleteIds, removeFromGroupIds, unchanged, reused };
}

export type SyncNodesResult = {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  reused: number;
  movedOut: number;
  filtered: number;
  total: number;
};

/** 拉取订阅并执行增改删；调用前需确保 subscription 记录存在且 groupId 与之一致 */
export async function applySubscriptionRefresh(opts: {
  subscriptionId: number;
  groupId: number | null;
  rawSource: string;
  pruneGroup?: boolean;
}): Promise<SyncNodesResult> {
  const { subscriptionId, groupId, rawSource, pruneGroup = false } = opts;
  const parsed = parseNodeInput(await readSubscription(rawSource));
  const real = filterRealNodes(parsed.nodes);
  if (!real.nodes.length) throw new Error('EMPTY_SUBSCRIPTION');

  let tunnelStaleRows: Proxy[] = [];
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('damail:proxy-import'))`);
    const existing = await tx.select().from(proxies);
    const plan = planSubscriptionRefresh({
      incoming: real.nodes,
      existing,
      subscriptionId,
      groupId,
      pruneGroup,
    });

    // 先查出受影响的直连账号（删除节点会触发 ON DELETE SET NULL 把 proxy_id 置空，必须提前查）
    const configChangedIds = plan.update
      .filter((u) => 'passwordEnc' in u.set || 'host' in u.set || 'port' in u.set || 'protocol' in u.set)
      .map((u) => u.id);
    const affectedProxyIds = [...new Set([...plan.deleteIds, ...configChangedIds])];
    const directAffected = affectedProxyIds.length
      ? await tx
          .select({ id: accounts.id, enabled: accounts.enabled })
          .from(accounts)
          .where(inArray(accounts.proxyId, affectedProxyIds))
      : [];

    tunnelStaleRows = existing.filter((p) => plan.deleteIds.includes(p.id) || configChangedIds.includes(p.id));

    if (plan.insert.length) {
      await tx.insert(proxies).values(
        plan.insert.map((node) => ({
          ...node,
          groupId,
          subscriptionId,
        })),
      );
    }

    for (const item of plan.update) {
      await tx.update(proxies).set(item.set).where(eq(proxies.id, item.id));
    }

    if (plan.deleteIds.length) {
      await tx.delete(proxies).where(inArray(proxies.id, plan.deleteIds));
    }

    let movedOut = 0;
    if (plan.removeFromGroupIds.length) {
      const rows = await tx
        .update(proxies)
        .set({ groupId: null })
        .where(inArray(proxies.id, plan.removeFromGroupIds))
        .returning({ id: proxies.id });
      movedOut = rows.length;
    }

    await tx.update(proxySubscriptions).set({ lastSyncAt: new Date() }).where(eq(proxySubscriptions.id, subscriptionId));

    return {
      summary: {
        added: plan.insert.length,
        updated: plan.update.length,
        removed: plan.deleteIds.length,
        unchanged: plan.unchanged,
        reused: plan.reused,
        movedOut,
        filtered: real.filtered,
        total: real.nodes.length,
      },
      directToRestart: directAffected.filter((a) => a.enabled).map((a) => a.id),
    };
  });

  // 提交后再停旧隧道、重启直连绑定且启用的账号；绑定代理组的账号会在下次重连时自动换组内健康节点
  for (const row of tunnelStaleRows) releaseProxy(row);
  for (const id of result.directToRestart) {
    await closeImapWriter(id);
    await syncEngine.restartAccount(id);
    void detectAccountGeo(id, { force: true }).catch(() => {});
  }

  return result.summary;
}

export type SubscriptionWithCount = ProxySubscription & { nodeCount: number };

export async function listSubscriptions(): Promise<SubscriptionWithCount[]> {
  const rows = await db
    .select({
      sub: proxySubscriptions,
      nodeCount: sql<number>`(SELECT count(*) FROM proxies p WHERE p.subscription_id = "proxy_subscriptions"."id")::int`,
    })
    .from(proxySubscriptions)
    .orderBy(proxySubscriptions.id);
  return rows.map((r) => ({ ...r.sub, nodeCount: r.nodeCount }));
}

const warmingGroups = new Set<number>();
/** 刷新后后台预热目标组健康缓存（不阻塞接口返回；同组同时只跑一轮） */
export function warmGroupHealth(groupId: number) {
  if (warmingGroups.has(groupId)) return;
  warmingGroups.add(groupId);
  void (async () => {
    try {
      const rows = (await db.select().from(proxies).where(eq(proxies.groupId, groupId))).slice(0, 200);
      let index = 0;
      const workers = Array.from({ length: Math.min(16, rows.length) }, async () => {
        while (index < rows.length) {
          const p = rows[index++]!;
          try {
            const r = await testProxy(p, 'imap.gmail.com:993');
            recordProxyHealth(p.id, r.ok, r.ok ? r.ms : undefined, r.ok ? undefined : r.error);
          } catch {
            recordProxyHealth(p.id, false, undefined, 'warmup failed');
          }
        }
      });
      await Promise.all(workers);
    } catch (err) {
      console.warn('[proxy-subscriptions] background health warmup failed:', err instanceof Error ? err.message : err);
    } finally {
      warmingGroups.delete(groupId);
    }
  })();
}

/** 是否到达自动刷新时间：未开启、间隔非法返回 false；从未刷新过立即视为到期 */
export function isSubscriptionDue(sub: { autoRefreshMin: number | null; lastSyncAt: Date | null }, nowMs = Date.now()): boolean {
  const min = sub.autoRefreshMin;
  if (min === null || !Number.isFinite(min) || min < 15) return false;
  if (!sub.lastSyncAt) return true;
  return nowMs - sub.lastSyncAt.getTime() >= min * 60_000;
}

const inflightRefresh = new Set<number>();
export class SubscriptionRefreshInProgress extends Error {
  constructor() {
    super('SUBSCRIPTION_REFRESH_IN_PROGRESS');
  }
}

/** 手动/定时共用的刷新入口：同一条订阅同一时刻只允许跑一轮 */
export async function refreshSubscriptionRecord(sub: ProxySubscription, pruneGroup = false): Promise<SyncNodesResult> {
  if (inflightRefresh.has(sub.id)) throw new SubscriptionRefreshInProgress();
  inflightRefresh.add(sub.id);
  try {
    const result = await applySubscriptionRefresh({
      subscriptionId: sub.id,
      groupId: sub.groupId,
      rawSource: sub.url,
      pruneGroup,
    });
    if (sub.groupId) warmGroupHealth(sub.groupId);
    return result;
  } finally {
    inflightRefresh.delete(sub.id);
  }
}

let autoTimer: ReturnType<typeof setInterval> | null = null;
let autoFirst: ReturnType<typeof setTimeout> | null = null;

async function tickAutoRefresh() {
  const subs = await db.select().from(proxySubscriptions).where(sql`${proxySubscriptions.autoRefreshMin} IS NOT NULL`);
  const now = Date.now();
  for (const sub of subs) {
    if (!isSubscriptionDue(sub, now) || inflightRefresh.has(sub.id)) continue;
    try {
      const r = await refreshSubscriptionRecord(sub, false);
      console.log(`[proxy-subscriptions] 自动刷新订阅「${sub.name}」：新增 ${r.added}、更新 ${r.updated}、移除 ${r.removed}`);
    } catch (err) {
      if (err instanceof SubscriptionRefreshInProgress) continue;
      console.warn(`[proxy-subscriptions] 自动刷新订阅「${sub.name}」失败：`, err instanceof Error ? err.message : err);
    }
  }
}

export function startSubscriptionAutoRefresh() {
  if (autoTimer) return;
  // 启动 45 秒后先查一次（停机期间到期的订阅会自动补上），之后每分钟检查一次
  autoFirst = setTimeout(() => void tickAutoRefresh().catch(() => {}), 45_000);
  autoFirst.unref?.();
  autoTimer = setInterval(() => void tickAutoRefresh().catch((err) => console.warn('[proxy-subscriptions] auto tick failed:', err)), 60_000);
  autoTimer.unref?.();
}

export function stopSubscriptionAutoRefresh() {
  if (autoFirst) clearTimeout(autoFirst);
  if (autoTimer) clearInterval(autoTimer);
  autoFirst = null;
  autoTimer = null;
}
