import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { accounts } from '../db/schema.js';
import { getMuseAuth, type MuseAuth } from './account-vault.js';
import { accountProxyUrl, describeProxyError, fetchVia } from './proxy.js';

/**
 * Muse 订阅账号的真实额度查询：
 * 用本机客户端解出的 abraToken（加密存账号保险库）调用
 * https://hatch-api.meta.ai/hatch/subscription?include=agreement
 * 直接展示 Muse 官方返回的套餐名、周限额百分比、重置时间与充值余额标签。
 */

const SUBSCRIPTION_URL = 'https://hatch-api.meta.ai/hatch/subscription?include=agreement';
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_TTL_MS = 60_000;

export type MuseUsage = {
  bound: boolean;
  ok: boolean;
  tierId: string | null;
  tierName: string | null;
  /** 已用百分比 0~100 */
  percentUsed: number | null;
  /** 周限额重置时间（Unix 秒） */
  resetsAt: number | null;
  quotaStatus: string | null;
  usageLabel: string | null;
  usageFooter: string | null;
  statusSubtitle: string | null;
  topupBalance: number | null;
  topupTotal: number | null;
  /** 充值/赠送额度的已用百分比 0~100（对应 topupLabel 那一行的进度条） */
  topupPercentUsed: number | null;
  topupLabel: string | null;
  fetchedAt: string | null;
  error: string | null;
  authError: boolean;
};

const cache = new Map<number, { at: number; usage: MuseUsage }>();
const inflight = new Map<number, Promise<MuseUsage>>();

export function clearMuseUsageCache(accountId?: number) {
  if (accountId === undefined) cache.clear();
  else cache.delete(accountId);
}

function emptyUsage(error: string | null, bound = false, authError = false): MuseUsage {
  return {
    bound,
    ok: false,
    tierId: null,
    tierName: null,
    percentUsed: null,
    resetsAt: null,
    quotaStatus: null,
    usageLabel: null,
    usageFooter: null,
    statusSubtitle: null,
    topupBalance: null,
    topupTotal: null,
    topupPercentUsed: null,
    topupLabel: null,
    fetchedAt: null,
    error,
    authError,
  };
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

async function fetchSubscription(auth: MuseAuth, proxy: string | undefined) {
  return fetchVia(
    proxy,
    SUBSCRIPTION_URL,
    {
      headers: {
        authorization: `Bearer ${auth.abraToken}`,
        accept: 'application/json',
        'user-agent': 'damail/1.0',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
}

/** 查询账号的 Muse 真实额度，结果缓存 60 秒；force 强制刷新。失败结果只短暂缓存。 */
export async function getMuseUsage(accountId: number, opts: { force?: boolean } = {}): Promise<MuseUsage> {
  if (!opts.force) {
    const hit = cache.get(accountId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.usage;
  }
  const running = inflight.get(accountId);
  if (running) return running;

  const task = (async (): Promise<MuseUsage> => {
    const account = await db.query.accounts.findFirst({
      where: eq(accounts.id, accountId),
      columns: { id: true, proxyId: true, proxyGroupId: true },
    });
    if (!account) return emptyUsage('账号不存在');
    const auth = await getMuseAuth(accountId);
    if (!auth) return emptyUsage('未同步 Muse 本机令牌');

    let proxy: string | undefined;
    try {
      proxy = await accountProxyUrl(account);
    } catch (err) {
      return emptyUsage(`代理不可用：${describeProxyError(err)}`, true);
    }

    try {
      const res = await fetchSubscription(auth, proxy);
      const text = await res.text();
      if (!res.ok) {
        const authError = res.status === 401 || res.status === 403;
        const usage = emptyUsage(
          authError
            ? 'Muse 登录已失效，请在 Muse 客户端重新登录后重新同步本机令牌'
            : `Muse 额度接口返回 HTTP ${res.status}${text ? `：${text.slice(0, 120)}` : ''}`,
          true,
          authError,
        );
        cache.set(accountId, { at: Date.now() - CACHE_TTL_MS + 10_000, usage });
        return usage;
      }
      const raw = JSON.parse(text) as Record<string, unknown>;
      const tier = (raw.tier ?? {}) as Record<string, unknown>;
      const usage = (raw.usage ?? {}) as Record<string, unknown>;
      const pct = numOrNull(usage.percent_used);
      if (pct === null) {
        const u = emptyUsage('Muse 额度响应缺少 percent_used', true);
        cache.set(accountId, { at: Date.now() - CACHE_TTL_MS + 10_000, usage: u });
        return u;
      }
      const topupBalance = numOrNull(raw.topup_balance);
      const topupTotal = numOrNull(raw.topup_total);
      let topupPercentUsed: number | null = null;
      if (topupTotal !== null && topupTotal > 0 && topupBalance !== null) {
        // topup_balance 是剩余额度，topup_total 是总额度
        topupPercentUsed = Math.min(100, Math.max(0, ((topupTotal - topupBalance) / topupTotal) * 100));
      } else {
        const labelPct = strOrNull(raw.topup_row_value_label)?.match(/(\d+(?:\.\d+)?)\s*%/);
        if (labelPct) topupPercentUsed = Math.min(100, Math.max(0, Number(labelPct[1])));
      }
      const result: MuseUsage = {
        bound: true,
        ok: true,
        tierId: strOrNull(tier.tier_id),
        tierName: strOrNull(tier.name) ?? strOrNull(raw.usage_row_label),
        percentUsed: Math.min(100, Math.max(0, pct)),
        resetsAt: numOrNull(usage.resets_at),
        quotaStatus: strOrNull(usage.quota_status),
        usageLabel: strOrNull(raw.usage_row_value_label) ?? `已使用 ${pct}%`,
        usageFooter: strOrNull(raw.usage_row_footer),
        statusSubtitle: strOrNull(raw.status_subtitle),
        topupBalance,
        topupTotal,
        topupPercentUsed,
        topupLabel: strOrNull(raw.topup_row_value_label),
        fetchedAt: new Date().toISOString(),
        error: null,
        authError: false,
      };
      cache.set(accountId, { at: Date.now(), usage: result });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const usage = emptyUsage(`查询 Muse 额度失败：${message}`, true);
      cache.set(accountId, { at: Date.now() - CACHE_TTL_MS + 10_000, usage });
      return usage;
    }
  })().finally(() => inflight.delete(accountId));

  inflight.set(accountId, task);
  return task;
}
