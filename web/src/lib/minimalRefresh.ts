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

export type AvatarTone = { bg: string; fg: string };

export const SENDER_AVATAR_TONES: readonly AvatarTone[] = [
  { bg: '#e8f1ff', fg: '#1d4ed8' },
  { bg: '#ecfdf5', fg: '#047857' },
  { bg: '#f5f3ff', fg: '#6d28d9' },
  { bg: '#fff7ed', fg: '#c2410c' },
  { bg: '#f0fdfa', fg: '#0f766e' },
  { bg: '#fdf2f8', fg: '#be185d' },
];

export function senderAvatarInfo(name: string | null | undefined, address: string | null | undefined): { initial: string; tone: AvatarTone } {
  const source = name?.trim() || address?.trim() || '?';
  const match = source.match(/[A-Za-z0-9\u4e00-\u9fff]/);
  const initial = (match ? match[0] : source[0] || '?').toUpperCase();
  const key = (address?.trim() || source).toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return { initial, tone: SENDER_AVATAR_TONES[hash % SENDER_AVATAR_TONES.length]! };
}

export function shouldAutoLoadRemoteImages(defaultAllowRemote: boolean, verdict?: string | null): boolean {
  return Boolean(defaultAllowRemote && verdict !== 'dangerous');
}

/**
 * 账号管理页轮询兜底间隔（毫秒）：
 * - 有账号处于同步中 / 连接中时每 2 秒检查一次，避免 SSE 断开或漏推导致界面一直卡在「同步中」
 * - 其余状态每 10 秒刷新一次，保持「最后同步」与邮件数持续更新
 */
export function accountsStatusPollIntervalMs(accounts: Array<{ status?: string }> | undefined): number {
  return accounts?.some((a) => a.status === 'syncing' || a.status === 'connecting') ? 2_000 : 10_000;
}
