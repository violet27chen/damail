/**
 * 本地刚写入的标记保护窗口（进程内内存表）：
 * 标已读/星标现在先立即改本地库、后台异步写 IMAP 服务器。在 IMAP 写入及补偿重试完成之前，
 * 后台 IDLE 推送或增量同步拉到的服务器旧 FLAGS 仍是未读，不能让它把本地刚改的标记盖回去。
 *
 * 键为 `${folderId}:${uid}`（folderId 全局唯一），过期时间覆盖全部补偿重试周期（4s/12s/30s/60s ≈ 106s）。
 */
export type LocalFlagIntent = { seen?: boolean; flagged?: boolean; answered?: boolean };

export const FLAG_GUARD_TTL_MS = 120_000;
const MAX_GUARDS = 50_000;

type Entry = { intent: LocalFlagIntent; expiresAt: number };
const guards = new Map<string, Entry>();
const keyOf = (folderId: number, uid: number) => `${folderId}:${uid}`;

export function rememberLocalFlags(folderId: number, uids: number[], intent: LocalFlagIntent, now = Date.now()): void {
  if (!uids.length) return;
  if (guards.size > MAX_GUARDS) {
    for (const [k, e] of guards) {
      if (e.expiresAt <= now) guards.delete(k);
    }
    while (guards.size > MAX_GUARDS) {
      const oldest = guards.keys().next().value;
      if (oldest === undefined) break;
      guards.delete(oldest);
    }
  }
  const expiresAt = now + FLAG_GUARD_TTL_MS;
  for (const uid of uids) {
    const key = keyOf(folderId, uid);
    const prev = guards.get(key);
    guards.set(key, {
      intent: { ...(prev && prev.expiresAt > now ? prev.intent : {}), ...intent },
      expiresAt,
    });
  }
}

/**
 * 用保护期内的本地目标值覆盖服务器同步值中对应的字段：
 * 用户后来反向标回未读时会再次调用 rememberLocalFlags 覆盖 intent，旧保护不会挡住新操作。
 */
export function applyLocalFlagGuards<T extends { uid: number; seen: boolean; flagged: boolean; answered: boolean }>(
  folderId: number,
  rows: T[],
  now = Date.now(),
): T[] {
  if (!guards.size || !rows.length) return rows;
  return rows.map((r) => {
    const key = keyOf(folderId, r.uid);
    const g = guards.get(key);
    if (!g) return r;
    if (g.expiresAt <= now) {
      guards.delete(key);
      return r;
    }
    return {
      ...r,
      seen: g.intent.seen ?? r.seen,
      flagged: g.intent.flagged ?? r.flagged,
      answered: g.intent.answered ?? r.answered,
    };
  });
}

/** 测试专用：清空保护表 */
export function clearLocalFlagGuards(): void {
  guards.clear();
}
