export const MIN_REFRESH_SEC = 5;

export type RefreshAccountLike = {
  id: number;
  enabled: boolean;
  pollIntervalSec?: number | null;
};

/**
 * 计算极简收件箱邮件列表的自动刷新间隔（毫秒）：
 * - 单账号模式：跟随该账号的同步间隔（未设置用默认），最小 5 秒
 * - 「全部」模式：取已启用账号里的最小同步间隔（无启用账号则看全部，仍无则用默认），最小 5 秒
 */
export function resolveRefreshIntervalMs(
  accounts: RefreshAccountLike[] | undefined,
  selectedAccountId: number | null,
  defaultPollSec = 300,
): number {
  const safeDefault = Math.max(MIN_REFRESH_SEC, defaultPollSec || 300);
  if (!accounts?.length) return safeDefault * 1000;
  if (selectedAccountId !== null) {
    const account = accounts.find((a) => a.id === selectedAccountId);
    const sec = account?.pollIntervalSec ?? safeDefault;
    return Math.max(MIN_REFRESH_SEC, sec) * 1000;
  }
  const enabled = accounts.filter((a) => a.enabled);
  const pool = enabled.length > 0 ? enabled : accounts;
  const minSec = pool.reduce((min, a) => Math.min(min, a.pollIntervalSec ?? safeDefault), safeDefault);
  return Math.max(MIN_REFRESH_SEC, minSec) * 1000;
}

export function formatIntervalLabel(sec: number, locale: 'zh-CN' | 'en'): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return locale === 'zh-CN' ? `${s} 秒` : `${s}s`;
  if (s % 3600 === 0) {
    const h = s / 3600;
    return locale === 'zh-CN' ? `${h} 小时` : `${h}h`;
  }
  if (s % 60 === 0) {
    const m = s / 60;
    return locale === 'zh-CN' ? `${m} 分钟` : `${m}m`;
  }
  return locale === 'zh-CN' ? `${s} 秒` : `${s}s`;
}
