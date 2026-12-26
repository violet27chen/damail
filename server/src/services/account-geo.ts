import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { accounts, settings } from '../db/schema.js';
import { describeProxyError, fetchVia, proxyUrlById } from './proxy.js';
import { pickGroupProxy } from './proxy-groups.js';

/** 经账号配置的代理出口检测到的地区（国家/地区代码 + 出口 IP），缓存 12 小时 */
export type AccountGeo = {
  region: string | null;
  ip: string | null;
  checkedAt: string;
  proxyId: number | null;
  proxyGroupId: number | null;
  error: string | null;
};

const KEY_PREFIX = 'account-geo:';
const GEO_TTL_MS = 12 * 3600_000;
/** 检测失败时快速重试，不长期停留在检测中 */
const GEO_ERROR_TTL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

const geoKey = (accountId: number) => `${KEY_PREFIX}${accountId}`;

function parseAccountId(key: string): number | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const id = Number(key.slice(KEY_PREFIX.length));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeRegion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  if (code === 'XX' || code === 'T1' || code === 'ZZ') return null;
  return code;
}

function parseGeoValue(raw: unknown): AccountGeo | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.checkedAt !== 'string') return null;
  return {
    region: normalizeRegion(v.region),
    ip: typeof v.ip === 'string' && v.ip.trim() ? v.ip.trim() : null,
    checkedAt: v.checkedAt,
    proxyId: typeof v.proxyId === 'number' ? v.proxyId : null,
    proxyGroupId: typeof v.proxyGroupId === 'number' ? v.proxyGroupId : null,
    error: typeof v.error === 'string' && v.error ? v.error : null,
  };
}

/** 批量读取账号的代理出口地区缓存（不触发检测） */
export async function getAccountGeoMap(accountIds: number[]): Promise<Map<number, AccountGeo>> {
  const result = new Map<number, AccountGeo>();
  if (!accountIds.length) return result;
  const rows = await db.select().from(settings).where(inArray(settings.key, accountIds.map(geoKey)));
  for (const row of rows) {
    const id = parseAccountId(row.key);
    if (id === null) continue;
    const value = parseGeoValue(row.value);
    if (value) result.set(id, value);
  }
  return result;
}

async function saveAccountGeo(accountId: number, value: AccountGeo) {
  await db
    .insert(settings)
    .values({ key: geoKey(accountId), value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

/** 删除账号时清理其地区缓存 */
export async function deleteAccountGeo(accountId: number): Promise<void> {
  await db.delete(settings).where(eq(settings.key, geoKey(accountId)));
}

function geoNeedsRefresh(geo: AccountGeo | undefined, proxyId: number | null, proxyGroupId: number | null = null): boolean {
  if (!proxyId && !proxyGroupId) return false; // 直连账号没有代理地区
  if (!geo) return true;
  if (geo.proxyId !== proxyId || geo.proxyGroupId !== proxyGroupId) return true;
  const checked = Date.parse(geo.checkedAt);
  if (!Number.isFinite(checked)) return true;
  // 检测失败时 1 分钟后重试，成功结果缓存 12 小时
  const ttl = geo.error ? GEO_ERROR_TTL_MS : GEO_TTL_MS;
  return Date.now() - checked > ttl;
}

async function detectViaCloudflare(proxy: string | undefined, url = 'https://www.cloudflare.com/cdn-cgi/trace'): Promise<{ region: string | null; ip: string | null }> {
  const res = await fetchVia(proxy, url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { accept: 'text/plain' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const fields: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const region = normalizeRegion(fields.loc);
  if (!region) throw new Error('cloudflare trace returned no region');
  return { region, ip: fields.ip || null };
}

async function detectViaIpinfo(proxy: string | undefined): Promise<{ region: string | null; ip: string | null }> {
  const res = await fetchVia(proxy, 'https://ipinfo.io/json', {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { country?: string; ip?: string };
  const region = normalizeRegion(data.country);
  if (!region) throw new Error('ipinfo returned no country');
  return { region, ip: typeof data.ip === 'string' ? data.ip : null };
}

/** 同一节点上依次尝试 Cloudflare 域名、1.1.1.1 直连 trace 和 ipinfo，任一成功即可 */
async function detectWithProxy(proxy: string): Promise<{ region: string | null; ip: string | null }> {
  let firstErr: unknown;
  for (const url of [undefined, 'https://1.1.1.1/cdn-cgi/trace'] as const) {
    try {
      return await detectViaCloudflare(proxy, url);
    } catch (err) {
      firstErr ??= err;
    }
  }
  try {
    return await detectViaIpinfo(proxy);
  } catch {
    throw firstErr;
  }
}

const inflight = new Map<number, Promise<AccountGeo | null>>();

/**
 * 经账号绑定的代理请求 IP 归属地接口，检测真实出口地区；结果缓存 12 小时。
 * 代理被修改（proxyId 变化）或缓存过期后会重新检测。
 */
export async function detectAccountGeo(accountId: number, opts: { force?: boolean } = {}): Promise<AccountGeo | null> {
  const account = await db.query.accounts.findFirst({
    where: eq(accounts.id, accountId),
    columns: { id: true, proxyId: true, proxyGroupId: true },
  });
  if (!account) return null;

  const existing = (await getAccountGeoMap([accountId])).get(accountId);
  if (!opts.force && !geoNeedsRefresh(existing, account.proxyId, account.proxyGroupId)) return existing ?? null;

  const running = inflight.get(accountId);
  if (running) return running;

  const task = (async (): Promise<AccountGeo> => {
    let region: string | null = null;
    let ip: string | null = null;
    let error: string | null = null;

    if (!account.proxyId && !account.proxyGroupId) {
      error = 'direct';
    } else {
      // 代理组：抽到失败节点时自动换组内下一个节点重试，最多试 5 个
      const maxAttempts = account.proxyGroupId ? 5 : 1;
      for (let i = 0; i < maxAttempts && !region; i++) {
        let proxyUrl: string | undefined;
        try {
          if (account.proxyGroupId) {
            const node = await pickGroupProxy(account.proxyGroupId);
            if (!node) {
              error = 'group has no nodes';
              break;
            }
            proxyUrl = await proxyUrlById(node.id);
          } else {
            proxyUrl = await proxyUrlById(account.proxyId);
          }
        } catch (err) {
          error = describeProxyError(err);
          continue;
        }
        if (!proxyUrl) {
          error = 'proxy not found';
          continue;
        }
        try {
          const result = await detectWithProxy(proxyUrl);
          region = result.region;
          ip = result.ip;
          error = null;
        } catch (err) {
          error = describeProxyError(err);
        }
      }
    }

    const value: AccountGeo = {
      region,
      ip,
      checkedAt: new Date().toISOString(),
      proxyId: account.proxyId ?? account.proxyGroupId,
      proxyGroupId: account.proxyGroupId,
      error,
    };
    await saveAccountGeo(accountId, value);
    return value;
  })().finally(() => inflight.delete(accountId));

  inflight.set(accountId, task);
  return task;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++]!;
      await fn(item).catch(() => {});
    }
  });
  await Promise.all(workers);
}

/** 批量检测账号的代理出口地区，返回最新缓存（并发 3，避免同时拉起过多节点隧道） */
export async function detectAccountGeoBatch(ids?: number[], opts: { force?: boolean } = {}): Promise<Map<number, AccountGeo>> {
  const columns = { id: accounts.id, proxyId: accounts.proxyId, proxyGroupId: accounts.proxyGroupId };
  const rows = ids?.length
    ? await db.select(columns).from(accounts).where(inArray(accounts.id, ids))
    : await db.select(columns).from(accounts);
  const accountIds = rows.map((r) => r.id);
  if (!accountIds.length) return new Map();
  let toRun = accountIds;
  // 非强制模式下只检测缺少缓存、代理变了或已过期的账号
  if (!opts.force) {
    const cached = await getAccountGeoMap(accountIds);
    toRun = rows.filter((r) => geoNeedsRefresh(cached.get(r.id), r.proxyId, r.proxyGroupId)).map((r) => r.id);
  }
  if (toRun.length) {
    await mapLimit(toRun, 3, (id) => detectAccountGeo(id, opts));
  }
  return getAccountGeoMap(accountIds);
}

let firstTimer: ReturnType<typeof setTimeout> | null = null;
let repeatTimer: ReturnType<typeof setInterval> | null = null;

/** 启动后台定时检测：启动 15 秒后跑一次，之后每 6 小时刷新一遍 */
export function startAccountGeoRefresh() {
  if (firstTimer || repeatTimer) return;
  const run = () =>
    void detectAccountGeoBatch()
      .then((map) => {
        const detected = [...map.values()].filter((g) => g.region).length;
        if (detected) console.log(`[geo] 已检测 ${detected} 个账号的代理出口地区`);
      })
      .catch((err) => console.warn('[geo] 代理地区检测失败', err));
  firstTimer = setTimeout(() => {
    firstTimer = null;
    run();
  }, 15_000);
  repeatTimer = setInterval(run, 6 * 3600_000);
  firstTimer.unref?.();
  repeatTimer.unref?.();
}

export function stopAccountGeoRefresh() {
  if (firstTimer) clearTimeout(firstTimer);
  if (repeatTimer) clearInterval(repeatTimer);
  firstTimer = null;
  repeatTimer = null;
}

export { geoNeedsRefresh };
