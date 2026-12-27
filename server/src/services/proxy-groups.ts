import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { accounts, proxies, proxyGroups, type Proxy } from '../db/schema.js';
import { L } from '../i18n/index.js';

/** 节点测试结果只保存在内存，重启后自动清空重新探测 */
export type ProxyHealth = { ok: boolean; at: number; ms?: number; error?: string };
const health = new Map<number, ProxyHealth>();
const cursors = new Map<number, number>();
/** 失败节点的冷却时间：10 分钟内优先不用，到期后允许再试 */
const FAIL_COOLDOWN_MS = 10 * 60_000;

export function recordProxyHealth(id: number, ok: boolean, ms?: number, error?: string) {
  health.set(id, { ok, at: Date.now(), ms, error });
}

export function getProxyHealth(id: number): ProxyHealth | undefined {
  return health.get(id);
}

export function getProxyHealthMap(): Record<string, ProxyHealth> {
  return Object.fromEntries(health);
}

export function clearProxyHealth(ids?: number[]) {
  if (ids?.length) for (const id of ids) health.delete(id);
  else health.clear();
}

export async function listProxyGroups() {
  const rows = await db
    .select({
      id: proxyGroups.id,
      name: proxyGroups.name,
      createdAt: proxyGroups.createdAt,
      nodeCount: sql<number>`(SELECT count(*) FROM "proxies" p WHERE p."group_id" = "proxy_groups"."id")::int`,
      accountCount: sql<number>`(SELECT count(*) FROM "accounts" a WHERE a."proxy_group_id" = "proxy_groups"."id")::int`,
    })
    .from(proxyGroups)
    .orderBy(asc(proxyGroups.id));
  return rows;
}

/**
 * 从代理组里挑一个节点：优先用已测通的，组内轮询分散负载；
 * 刚失败的节点冷却 10 分钟，若整组都在冷却则回退到全部节点。
 */
/** 纯函数：按健康状态与游标从组内候选节点中挑一个，便于单测 */
export function selectGroupCandidate<T extends { id: number }>(
  rows: T[],
  healthOf: (id: number) => ProxyHealth | undefined,
  now: number,
  cursor: number,
): { chosen: T | undefined; nextCursor: number } {
  if (!rows.length) return { chosen: undefined, nextCursor: 0 };
  const usable = rows.filter((p) => {
    const h = healthOf(p.id);
    return !h || h.ok || now - h.at > FAIL_COOLDOWN_MS;
  });
  const pool = usable.length ? usable : rows;
  const healthy = pool.filter((p) => healthOf(p.id)?.ok);
  const candidates = healthy.length ? healthy : pool;
  const nextCursor = (cursor + 1) % candidates.length;
  return { chosen: candidates[cursor % candidates.length], nextCursor };
}

export async function pickGroupProxy(groupId: number): Promise<Proxy | undefined> {
  const rows = await db.select().from(proxies).where(eq(proxies.groupId, groupId)).orderBy(asc(proxies.id));
  if (!rows.length) return undefined;
  const cursor = cursors.get(groupId) ?? 0;
  const { chosen, nextCursor } = selectGroupCandidate(rows, (id) => health.get(id), Date.now(), cursor);
  cursors.set(groupId, nextCursor);
  return chosen;
}

/** 账号实际要用的代理 ID：绑定了代理组时从组内动态选取（组内无节点时报错等待恢复，绝不退回直连），否则用固定代理 */
export async function accountProxyId(account: { proxyId: number | null; proxyGroupId?: number | null }): Promise<number | null> {
  if (account.proxyGroupId) {
    const proxy = await pickGroupProxy(account.proxyGroupId);
    if (!proxy) {
      throw new Error(L('绑定的代理组内暂无可用节点，等待组内加入节点后自动重试', 'No available nodes in the bound proxy group; retrying until nodes are added'));
    }
    return proxy.id;
  }
  return account.proxyId ?? null;
}

/** 账号切换代理时清掉同步连接状态用的辅助判断 */
export function proxySelectionChanged(
  prev: { proxyId: number | null; proxyGroupId?: number | null },
  next: { proxyId: number | null; proxyGroupId?: number | null },
) {
  return prev.proxyId !== next.proxyId || (prev.proxyGroupId ?? null) !== (next.proxyGroupId ?? null);
}
