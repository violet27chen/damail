import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { accounts } from '../db/schema.js';
import { getChatGptAuth, saveChatGptAuth, type ChatGptAuth } from './account-vault.js';
import { accountProxyUrl, describeProxyError, fetchVia } from './proxy.js';

/**
 * VIP 账号绑定的 ChatGPT（GPT）额度查询：
 * 用账号保险库里的 ChatGPT 凭证（Codex auth.json 或 access_token）调用
 * https://chatgpt.com/backend-api/wham/usage ，取回 5 小时窗口与每周窗口的真实用量。
 * 凭证过期时用 refresh_token 自动续期并写回保险库。
 */

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const TOKEN_URL = 'https://auth.openai.com/oauth/token';
const DEFAULT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_TTL_MS = 60_000;

export type ChatGptUsageWindow = {
  /** 已用百分比 0~100 */
  usedPercent: number;
  /** 窗口长度（秒）：5 小时 = 18000，每周 = 604800 */
  windowSeconds: number;
  /** 重置时间（Unix 秒），可能为空 */
  resetAt: number | null;
  /** 距重置还剩多少秒 */
  resetAfterSeconds: number | null;
};

export type ChatGptUsage = {
  /** 是否已绑定 ChatGPT 凭证 */
  bound: boolean;
  ok: boolean;
  email: string | null;
  planType: string | null;
  /** 5 小时窗口 */
  primary: ChatGptUsageWindow | null;
  /** 每周窗口 */
  secondary: ChatGptUsageWindow | null;
  fetchedAt: string | null;
  error: string | null;
  /** 凭证本身无效/过期（需要重新绑定） */
  authError: boolean;
  /** 是否保存了 refresh_token（可自动续期） */
  hasRefreshToken: boolean;
};

type JwtPayload = Record<string, unknown>;

function decodeJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as JwtPayload) : null;
  } catch {
    return null;
  }
}

function accessTokenClaims(token: string): { email: string | null; accountId: string | null; clientId: string | null; exp: number | null; planType: string | null } {
  const at = decodeJwt(token) ?? {};
  const auth = (at['https://api.openai.com/auth'] ?? {}) as Record<string, unknown>;
  const profile = (at['https://api.openai.com/profile'] ?? {}) as Record<string, unknown>;
  return {
    email: typeof profile.email === 'string' && profile.email ? profile.email : null,
    accountId: typeof auth.chatgpt_account_id === 'string' && auth.chatgpt_account_id ? auth.chatgpt_account_id : null,
    clientId: typeof at.client_id === 'string' && at.client_id ? at.client_id : null,
    exp: typeof at.exp === 'number' ? at.exp : null,
    planType: typeof auth.chatgpt_plan_type === 'string' ? auth.chatgpt_plan_type : null,
  };
}

function idTokenEmail(token: string | null | undefined): string | null {
  if (!token) return null;
  const p = decodeJwt(token);
  return p && typeof p.email === 'string' && p.email ? p.email : null;
}

/** 解析用户粘贴的内容：Codex auth.json 全文 / 只有 tokens 的对象 / 裸 access_token */
export function parseChatGptAuthInput(raw: string): ChatGptAuth {
  const text = raw.trim();
  if (!text) throw new Error('请粘贴 Codex 的 auth.json 内容或 access_token');
  let accessToken = '';
  let refreshToken: string | null = null;
  let accountId: string | null = null;
  let email: string | null = null;
  let clientId: string | null = null;
  let idToken: string | null = null;

  const readObject = (obj: Record<string, unknown>) => {
    const tokens = (obj.tokens ?? obj) as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = tokens[k];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return '';
    };
    accessToken = pick('access_token', 'accessToken');
    refreshToken = pick('refresh_token', 'refreshToken') || null;
    accountId = pick('account_id', 'accountId') || null;
    idToken = pick('id_token', 'idToken') || null;
    const provenance = (tokens.oauth_provenance ?? obj.oauth_provenance) as Record<string, unknown> | undefined;
    if (provenance && typeof provenance.client_id === 'string' && provenance.client_id) clientId = provenance.client_id;
  };

  if (text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('JSON 格式不对，请粘贴完整的 auth.json 内容');
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('内容里没有找到 ChatGPT 凭证');
    readObject(parsed as Record<string, unknown>);
  } else if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text)) {
    accessToken = text;
  } else {
    // 兼容直接粘贴「Bearer xxx」或带引号的令牌
    const cleaned = text.replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cleaned)) accessToken = cleaned;
  }

  if (!accessToken) throw new Error('内容里没有找到 access_token（需要粘贴 Codex 的 auth.json 全文或 access_token）');
  const claims = accessTokenClaims(accessToken);
  email = idTokenEmail(idToken) ?? claims.email;
  accountId = accountId ?? claims.accountId;
  clientId = clientId ?? claims.clientId;

  return {
    accessToken,
    refreshToken,
    accountId,
    email,
    clientId,
    updatedAt: new Date().toISOString(),
  };
}

function authExpired(auth: ChatGptAuth): boolean {
  const claims = accessTokenClaims(auth.accessToken);
  if (!claims.exp) return false;
  // 提前 60 秒视为过期，避免刚好卡在边界
  return claims.exp * 1000 <= Date.now() + 60_000;
}

async function requestToken(auth: ChatGptAuth, proxy: string | undefined, form: boolean) {
  const clientId = auth.clientId || DEFAULT_CLIENT_ID;
  const init = {
    method: 'POST',
    headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', accept: 'application/json' },
    body: form
      ? new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: auth.refreshToken ?? '', scope: 'openid profile email' })
      : JSON.stringify({ client_id: clientId, grant_type: 'refresh_token', refresh_token: auth.refreshToken ?? '', scope: 'openid profile email' }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  const res = await fetchVia(proxy, TOKEN_URL, init);
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {}
  return { res, data, text };
}

/** 用 refresh_token 换取新的 access_token 并写回保险库 */
async function refreshAuth(accountId: number, auth: ChatGptAuth, proxy: string | undefined): Promise<ChatGptAuth> {
  if (!auth.refreshToken) throw new Error('ChatGPT 凭证已过期，且没有 refresh_token，请重新粘贴 auth.json');
  let lastError = '';
  for (const form of [false, true]) {
    const { res, data, text } = await requestToken(auth, proxy, form);
    if (res.ok) {
      const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
      if (!accessToken) throw new Error('刷新 ChatGPT 凭证失败：返回里没有 access_token');
      const claims = accessTokenClaims(accessToken);
      const next: ChatGptAuth = {
        accessToken,
        refreshToken: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : auth.refreshToken,
        accountId: claims.accountId ?? auth.accountId,
        email: idTokenEmail(typeof data.id_token === 'string' ? data.id_token : null) ?? claims.email ?? auth.email,
        clientId: auth.clientId ?? claims.clientId,
        updatedAt: new Date().toISOString(),
      };
      await saveChatGptAuth(accountId, next);
      return next;
    }
    lastError = `刷新 ChatGPT 凭证失败（HTTP ${res.status}）${text ? `：${text.slice(0, 160)}` : ''}`;
    // 表单/JSON 两种提交方式都 4xx 才说明凭证本身失效
    if (res.status !== 400 && res.status !== 415) break;
  }
  throw new Error(lastError || '刷新 ChatGPT 凭证失败');
}

type UsageFetchResult = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; text: string };

async function fetchUsageRaw(auth: ChatGptAuth, proxy: string | undefined): Promise<UsageFetchResult> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${auth.accessToken}`,
    accept: 'application/json',
    'user-agent': 'codex_cli_rs/0.0.0 (Windows)',
    originator: 'codex_cli_rs',
  };
  if (auth.accountId) headers['chatgpt-account-id'] = auth.accountId;
  const res = await fetchVia(proxy, USAGE_URL, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const text = await res.text();
  if (!res.ok) return { ok: false, status: res.status, text };
  try {
    return { ok: true, body: JSON.parse(text) as Record<string, unknown> };
  } catch {
    return { ok: false, status: res.status, text: `返回内容不是 JSON：${text.slice(0, 120)}` };
  }
}

function normalizeWindow(raw: unknown): ChatGptUsageWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const used = typeof w.used_percent === 'number' ? w.used_percent : Number(w.used_percent);
  if (!Number.isFinite(used)) return null;
  return {
    usedPercent: Math.min(100, Math.max(0, used)),
    windowSeconds: typeof w.limit_window_seconds === 'number' ? w.limit_window_seconds : Number(w.limit_window_seconds) || 0,
    resetAt: typeof w.reset_at === 'number' && Number.isFinite(w.reset_at) ? w.reset_at : null,
    resetAfterSeconds:
      typeof w.reset_after_seconds === 'number' && Number.isFinite(w.reset_after_seconds) ? Math.max(0, Math.round(w.reset_after_seconds)) : null,
  };
}

function normalizeUsage(body: Record<string, unknown>): Pick<ChatGptUsage, 'email' | 'planType' | 'primary' | 'secondary'> {
  const rateLimit = (body.rate_limit ?? {}) as Record<string, unknown>;
  const primaryRaw = rateLimit.primary_window ?? body.primary_window;
  const secondaryRaw = rateLimit.secondary_window ?? body.secondary_window;
  return {
    email: typeof body.email === 'string' ? body.email : null,
    planType: typeof body.plan_type === 'string' ? body.plan_type : null,
    primary: normalizeWindow(primaryRaw),
    secondary: normalizeWindow(secondaryRaw),
  };
}

const cache = new Map<number, { at: number; usage: ChatGptUsage }>();
const inflight = new Map<number, Promise<ChatGptUsage>>();

/** 清掉某个账号的额度缓存（绑定/清除凭证后调用） */
export function clearChatGptUsageCache(accountId?: number) {
  if (accountId === undefined) cache.clear();
  else cache.delete(accountId);
}

/**
 * 查询账号的 ChatGPT 额度（真实调用 wham/usage）。
 * 结果缓存 60 秒；force 强制刷新。失败结果不缓存。
 */
export async function getChatGptUsage(accountId: number, opts: { force?: boolean } = {}): Promise<ChatGptUsage> {
  if (!opts.force) {
    const hit = cache.get(accountId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.usage;
  }
  const running = inflight.get(accountId);
  if (running) return running;

  const task = (async (): Promise<ChatGptUsage> => {
    const account = await db.query.accounts.findFirst({
      where: eq(accounts.id, accountId),
      columns: { id: true, proxyId: true, proxyGroupId: true },
    });
    if (!account) {
      return { bound: false, ok: false, email: null, planType: null, primary: null, secondary: null, fetchedAt: null, error: '账号不存在', authError: false, hasRefreshToken: false };
    }
    let auth = await getChatGptAuth(accountId);
    if (!auth) {
      return { bound: false, ok: false, email: null, planType: null, primary: null, secondary: null, fetchedAt: null, error: '未绑定 ChatGPT 凭证', authError: false, hasRefreshToken: false };
    }

    let proxy: string | undefined;
    try {
      proxy = await accountProxyUrl(account);
    } catch (err) {
      return {
        bound: true,
        ok: false,
        email: auth.email,
        planType: null,
        primary: null,
        secondary: null,
        fetchedAt: null,
        error: `代理不可用：${describeProxyError(err)}`,
        authError: false,
        hasRefreshToken: Boolean(auth.refreshToken),
      };
    }

    const base: ChatGptUsage = {
      bound: true,
      ok: false,
      email: auth.email,
      planType: null,
      primary: null,
      secondary: null,
      fetchedAt: null,
      error: null,
      authError: false,
      hasRefreshToken: Boolean(auth.refreshToken),
    };

    try {
      if (authExpired(auth)) auth = await refreshAuth(accountId, auth, proxy);
      let result = await fetchUsageRaw(auth, proxy);
      if (!result.ok && (result.status === 401 || result.status === 403)) {
        // 令牌被提前吊销/失效时再尝试续期一次
        auth = await refreshAuth(accountId, auth, proxy);
        result = await fetchUsageRaw(auth, proxy);
      }
      if (!result.ok) {
        const authError = result.status === 401 || result.status === 403;
        const usage: ChatGptUsage = {
          ...base,
          error: authError
            ? `ChatGPT 凭证无效或已过期（HTTP ${result.status}），请重新粘贴 auth.json`
            : `ChatGPT 额度接口返回 HTTP ${result.status}${result.text ? `：${result.text.slice(0, 120)}` : ''}`,
          authError,
        };
        cache.set(accountId, { at: Date.now() - CACHE_TTL_MS + 10_000, usage });
        return usage;
      }
      const normalized = normalizeUsage(result.body);
      const usage: ChatGptUsage = {
        bound: true,
        ok: true,
        email: normalized.email ?? auth.email,
        planType: normalized.planType,
        primary: normalized.primary,
        secondary: normalized.secondary,
        fetchedAt: new Date().toISOString(),
        error: null,
        authError: false,
        hasRefreshToken: Boolean(auth.refreshToken),
      };
      cache.set(accountId, { at: Date.now(), usage });
      return usage;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const authError = /invalid_grant|refresh_token|过期|失效|revoked/i.test(message);
      const usage: ChatGptUsage = {
        ...base,
        error: message,
        authError,
      };
      cache.set(accountId, { at: Date.now() - CACHE_TTL_MS + 10_000, usage });
      return usage;
    }
  })().finally(() => inflight.delete(accountId));

  inflight.set(accountId, task);
  return task;
}
