import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { settings } from '../db/schema.js';
import { L } from '../i18n/index.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { OutboundError, safeRequest, type SafeResponse } from '../lib/safe-fetch.js';

/**
 * HeroSMS 接码服务（严格对照 api-cn.json OpenAPI 3.2.0 规范）：
 * - REST API: https://hero-sms.com/api/v1（请求头 Authorization: ApiKey <token>）
 * - SMS-Activate 兼容 API: https://hero-sms.com/stubs/handler_api.php（查询参数 api_key=<token>）
 *   用于 getBalance、getCountries、getServicesList 等兼容接口
 * - 所有出网请求统一走 safe-fetch（超时、响应大小上限、禁内网 SSRF、禁跳转）
 * - API Key 使用主密钥加密存 settings 表，绝不回显明文
 */

const SETTINGS_KEY = 'herosms-config';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 4 * 1024 * 1024;
const CATALOG_TTL_MS = 6 * 3600_000;

/** OpenAPI ActivationStatusTypes: [1, 2, 3, 4, 6, 7, 8, 10] */
export const ACTIVATION_STATUS = {
  waitCode: 1,
  waitRetry: 2,
  waitResend: 3,
  received: 4,
  finished: 6,
  expired: 7,
  canceled: 8,
  refunded: 10,
} as const;

/**
 * 激活状态文案：
 * HeroSMS / SMS-Activate 刚买下来时 status 往往就是 4（进行中/等待短信），
 * 不能单靠 status === 4 判定已收码，必须结合是否实际收到 OTP 区分「等待验证码」与「已收到验证码」。
 */
export function describeActivationStatus(code: number, hasOtp: boolean): string {
  switch (code) {
    case ACTIVATION_STATUS.finished:
      return L('已完成', 'Finished');
    case ACTIVATION_STATUS.expired:
      return L('已过期', 'Expired');
    case ACTIVATION_STATUS.canceled:
      return L('已取消', 'Canceled');
    case ACTIVATION_STATUS.refunded:
      return L('已退款', 'Refunded');
    case ACTIVATION_STATUS.waitRetry:
      return hasOtp ? L('已收到验证码', 'Code received') : L('等待重发', 'Waiting for resend');
    case ACTIVATION_STATUS.waitCode:
    case ACTIVATION_STATUS.waitResend:
    case ACTIVATION_STATUS.received:
      return hasOtp ? L('已收到验证码', 'Code received') : L('等待验证码', 'Waiting for SMS');
    default:
      return hasOtp ? L('已收到验证码', 'Code received') : L(`状态 ${code}`, `Status ${code}`);
  }
}

export function describeStatus(code: number): string {
  switch (code) {
    case ACTIVATION_STATUS.waitCode:
      return L('等待验证码', 'Waiting for SMS');
    case ACTIVATION_STATUS.waitRetry:
      return L('等待重发', 'Waiting for resend');
    case ACTIVATION_STATUS.waitResend:
      return L('等待其他操作', 'Waiting for action');
    case ACTIVATION_STATUS.received:
      return L('进行中', 'Active');
    case ACTIVATION_STATUS.finished:
      return L('已完成', 'Finished');
    case ACTIVATION_STATUS.expired:
      return L('已过期', 'Expired');
    case ACTIVATION_STATUS.canceled:
      return L('已取消', 'Canceled');
    case ACTIVATION_STATUS.refunded:
      return L('已退款', 'Refunded');
    default:
      return L(`状态 ${code}`, `Status ${code}`);
  }
}

export function describeCurrency(code: number | string | null | undefined): string {
  const n = typeof code === 'string' ? Number(code) : code;
  if (n === 840) return 'USD';
  if (n === 978) return 'EUR';
  if (n === 156) return 'CNY';
  if (n === 643) return 'RUB';
  return typeof code === 'string' && code ? code : 'USD';
}

export type HeroSmsConfig = {
  enabled: boolean;
  apiKeyEnc: string | null;
  balance: number | null;
  currency: string | null;
  balanceAt: string | null;
};

export async function readConfig(): Promise<HeroSmsConfig> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, SETTINGS_KEY) });
  const v = (row?.value ?? {}) as Partial<HeroSmsConfig>;
  return {
    enabled: v.enabled === true,
    apiKeyEnc: typeof v.apiKeyEnc === 'string' && v.apiKeyEnc ? v.apiKeyEnc : null,
    balance: typeof v.balance === 'number' && Number.isFinite(v.balance) ? v.balance : null,
    currency: typeof v.currency === 'string' ? v.currency : null,
    balanceAt: typeof v.balanceAt === 'string' ? v.balanceAt : null,
  };
}

async function writeConfig(patch: Partial<HeroSmsConfig>) {
  const current = await readConfig();
  const value = { ...current, ...patch };
  await db
    .insert(settings)
    .values({ key: SETTINGS_KEY, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  return value;
}

export async function saveApiKey(rawKey: string) {
  const key = rawKey.trim();
  if (!key) return writeConfig({ apiKeyEnc: null, balance: null, currency: null, balanceAt: null });
  return writeConfig({ apiKeyEnc: encryptSecret(key) });
}

export async function setEnabled(enabled: boolean) {
  return writeConfig({ enabled });
}

export async function publicConfig() {
  const c = await readConfig();
  let hint: string | null = null;
  if (c.apiKeyEnc) {
    try {
      const plain = decryptSecret(c.apiKeyEnc);
      hint = plain.length > 4 ? `…${plain.slice(-4)}` : L('已配置', 'Configured');
    } catch {
      hint = L('无法解密', 'undecryptable');
    }
  }
  return {
    enabled: c.enabled,
    configured: Boolean(c.apiKeyEnc),
    hint,
    balance: c.balance,
    currency: c.currency,
    balanceAt: c.balanceAt,
    usable: c.enabled && Boolean(c.apiKeyEnc),
    siteUrl: new URL(config.heroSms.baseUrl).origin,
  };
}

export class HeroSmsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function requireApiKey(): Promise<string> {
  const cfg = await readConfig();
  if (!cfg.apiKeyEnc) throw new HeroSmsError(L('还没有配置 HeroSMS API Key', 'HeroSMS API key is not configured'), 400, 'not_configured');
  if (!cfg.enabled) throw new HeroSmsError(L('HeroSMS 接入未启用', 'HeroSMS integration is disabled'), 400, 'disabled');
  try {
    return decryptSecret(cfg.apiKeyEnc);
  } catch {
    throw new HeroSmsError(L('API Key 无法解密，请重新填写', 'Stored API key cannot be decrypted; please re-enter it'), 400, 'bad_key');
  }
}

/** 将 OpenAPI BaseErrorResponse.title 与 HTTP 状态码翻译成可读提示 */
const ERROR_TITLES: Record<string, [string, string]> = {
  NO_BALANCE: ['账户余额不足', 'Insufficient HeroSMS balance'],
  NO_NUMBERS: ['当前国家/服务暂时没有可用号码', 'No numbers available for this country/service'],
  NO_KEY: ['缺少 API Key', 'Missing API key'],
  BAD_KEY: ['API Key 无效或已过期', 'API key invalid or expired'],
  BAD_ACTION: ['不支持的接口操作', 'Unsupported API action'],
  BAD_SERVICE: ['服务代码无效', 'Invalid service code'],
  WRONG_SERVICE: ['服务代码无效', 'Invalid service code'],
  WRONG_COUNTRY: ['国家 ID 无效', 'Invalid country ID'],
  WRONG_MAX_PRICE: ['价格上限低于当前最低可购价', 'Max price is below the minimum permitted price'],
  WRONG_ACTIVATION_ID: ['激活 ID 无效', 'Invalid activation ID'],
  NO_ACTIVATION: ['激活记录不存在', 'Activation not found'],
  ACTIVATION_NOT_ACTIVE: ['该激活已结束，无法继续操作', 'Activation is no longer active'],
  EARLY_CANCEL_DENIED: ['刚购买 2 分钟内暂不可取消，请稍后再试', 'Cannot cancel during the first 2 minutes'],
  FREE_CANCELLATION_EXPIRED: ['已超过免费取消时间（20 分钟）', 'Free cancellation window (20 minutes) expired'],
  OTP_RECEIVED: ['已收到验证码，不能取消退款，请点「完成」', 'OTP already received; finish the activation instead of canceling'],
  NEW_OTP_RECEIVED: ['该号码刚收到新验证码，请先查看后确认', 'A new OTP was received on this number'],
  CHANNELS_LIMIT: ['已达到账户并发购买上限', 'Account concurrent activation limit reached'],
  SERVICE_NOT_AVAILABLE: ['该国家/服务当前不可售', 'Service not available for sale'],
  ACCOUNT_INACTIVE: ['HeroSMS 账户尚未激活', 'HeroSMS account needs activation'],
  BANNED: ['账户或该地区服务被临时风控封禁，请稍后再试', 'Temporarily banned by HeroSMS'],
  BANNED_GLOBAL: ['账户被临时封禁，请稍后再试', 'Account temporarily banned by HeroSMS'],
  BANNED_SPECIFIC: ['该国家/服务组合被临时限制购买', 'Temporarily restricted for this country/service'],
  RATE_LIMIT: ['请求过于频繁，请稍后重试', 'Rate limited by HeroSMS'],
  OFFER_NOT_FOUND: ['没有找到匹配的价目报价', 'No matching offer found'],
  SERVER_ERROR: ['HeroSMS 服务端出错，请稍后重试', 'HeroSMS server error'],
};

function explain(status: number, body: string): { message: string; code: string } {
  const trimmed = body.trim();
  // 尝试解析 JSON BaseErrorResponse
  try {
    const parsed = JSON.parse(trimmed) as { title?: unknown; details?: unknown; info?: { min?: unknown } };
    const title = typeof parsed?.title === 'string' ? parsed.title : '';
    const details = typeof parsed?.details === 'string' ? parsed.details : '';
    const hit = ERROR_TITLES[title];
    if (hit) {
      let msg = L(hit[0], hit[1]);
      if (title === 'WRONG_MAX_PRICE' && parsed.info?.min !== undefined) {
        msg += L(`（最低 ${String(parsed.info.min)}）`, ` (min ${String(parsed.info.min)})`);
      }
      return { message: msg, code: title };
    }
    if (details) return { message: `${title ? `${title}: ` : ''}${details.slice(0, 180)}`, code: title || 'upstream' };
  } catch {
    // 非 JSON 文本错误（常见于 compat 接口）
  }
  const colonCode = trimmed.split(':')[0] ?? '';
  const hitText = ERROR_TITLES[trimmed] ?? ERROR_TITLES[colonCode];
  if (hitText) {
    const extra = colonCode === 'WRONG_MAX_PRICE' && trimmed.includes(':') ? `（最低 ${trimmed.split(':')[1]}）` : '';
    return { message: `${L(hitText[0], hitText[1])}${extra}`, code: colonCode || trimmed };
  }
  const snippet = trimmed.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 200);
  const statusMap: Record<number, [string, string]> = {
    401: ['HeroSMS 拒绝了请求：API Key 无效或已过期', 'HeroSMS rejected the request: API key invalid or expired'],
    403: ['该 API Key 没有执行此操作的权限或被临时限制', 'This API key is forbidden or temporarily restricted'],
    404: ['HeroSMS 找不到对应的号码或资源', 'HeroSMS could not find that resource'],
    422: ['参数不被接受，请检查国家、服务代码和价格上限', 'Parameters rejected; check country, service code and max price'],
    429: ['请求过于频繁，请稍后重试', 'Rate limited by HeroSMS; try again later'],
    500: ['HeroSMS 服务端出错，请稍后重试', 'HeroSMS server error; try again later'],
  };
  const fallback = statusMap[status];
  const base = fallback ? L(fallback[0], fallback[1]) : L(`HeroSMS 返回 ${status}`, `HeroSMS returned ${status}`);
  return { message: snippet ? `${base}（${snippet}）` : base, code: 'upstream' };
}

async function execSafe(url: string, init: { method?: 'GET' | 'POST' | 'DELETE'; headers?: Record<string, string>; body?: string }): Promise<SafeResponse> {
  try {
    return await safeRequest({
      url,
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers: init.headers,
      body: init.body,
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      httpsOnly: true,
    });
  } catch (err) {
    if (err instanceof OutboundError) {
      throw new HeroSmsError(
        err.code === 'timeout' || err.code === 'unconfirmed'
          ? L('连接 HeroSMS 超时，请求可能已经生效，请先刷新余额和激活列表确认', 'HeroSMS timed out; the request may have taken effect — refresh before retrying')
          : L(`连接 HeroSMS 失败：${err.message}`, `Failed to reach HeroSMS: ${err.message}`),
        502,
        err.code,
      );
    }
    throw err;
  }
}

/** 调用 REST v1 API（Authorization: ApiKey <token>） */
async function callRest(path: string, init: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}): Promise<unknown> {
  const apiKey = await requireApiKey();
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const res = await execSafe(`${config.heroSms.baseUrl}${path}`, {
    method: init.method ?? (body ? 'POST' : 'GET'),
    headers: {
      authorization: `ApiKey ${apiKey}`,
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body,
  });
  if (res.status < 200 || res.status >= 300) {
    const e = explain(res.status, res.text);
    throw new HeroSmsError(e.message, res.status, e.code);
  }
  if (res.status === 204 || !res.text.trim()) return null;
  try {
    return JSON.parse(res.text) as unknown;
  } catch {
    throw new HeroSmsError(L('HeroSMS 返回的不是 JSON，可能被拦截或需要更换网络', 'HeroSMS did not return JSON; the response may be blocked'), 502, 'bad_json');
  }
}

/** 调用 SMS-Activate 兼容 API（?action=...&api_key=...），支持纯文本与 JSON */
async function callCompat(action: string, params: Record<string, string | number | undefined> = {}): Promise<string> {
  const apiKey = await requireApiKey();
  const qs = new URLSearchParams({ action, api_key: apiKey });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const res = await execSafe(`${config.heroSms.compatUrl}?${qs.toString()}`, {
    method: 'GET',
    headers: { accept: 'application/json, text/plain;q=0.9' },
  });
  if (res.status < 200 || res.status >= 300) {
    const e = explain(res.status, res.text);
    throw new HeroSmsError(e.message, res.status, e.code);
  }
  return res.text.trim();
}

/* ------------------------------ 数据结构 ------------------------------ */

const otpSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    smsCode: z.string().nullish(),
    smsText: z.string().nullish(),
    receivedAt: z.string().nullish(),
    type: z.string().nullish(),
    phoneFrom: z.string().nullish(),
    service: z.string().nullish(),
  })
  .nullable()
  .optional();

const activationSchema = z.object({
  id: z.number(),
  status: z.number(),
  phone: z.union([z.number(), z.string()]),
  service: z.string().nullish(),
  country: z.number().nullish(),
  countryPhoneCode: z.number().nullish(),
  operator: z.string().nullish(),
  price: z.number().nullish(),
  createdAt: z.string().nullish(),
  expiredAt: z.string().nullish(),
  verificationType: z.string().nullish(),
  subtype: z.number().nullish(),
  otpLast: otpSchema,
  otpTotalCount: z.number().nullish(),
});

const historyItemSchema = z.object({
  id: z.number(),
  createDate: z.string().nullish(),
  service: z.string().nullish(),
  country: z.number().nullish(),
  phone: z.union([z.number(), z.string()]),
  moreCodes: z.string().nullish(),
  cost: z.number().nullish(),
  status: z.number(),
  phoneCode: z.string().nullish(),
  currency: z.number().nullish(),
});

export type HeroSmsActivation = z.infer<typeof activationSchema>;
export type HeroSmsOtp = NonNullable<z.infer<typeof otpSchema>>;
export type HeroSmsHistoryItem = z.infer<typeof historyItemSchema>;

function toActivationList(raw: unknown): HeroSmsActivation[] {
  const data = (raw as { data?: unknown })?.data;
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  return rows.flatMap((row) => {
    const parsed = activationSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/* ------------------------------ 字典缓存（国家与服务名） ------------------------------ */

export type CountryMeta = { id: number; name: string; eng: string; chn: string; visible: boolean; retry: boolean };
export type ServiceMeta = { code: string; name: string };

let catalogCache: { at: number; countries: CountryMeta[]; services: ServiceMeta[] } | null = null;

export async function fetchCatalog(force = false): Promise<{ countries: CountryMeta[]; services: ServiceMeta[] }> {
  if (!force && catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) {
    return { countries: catalogCache.countries, services: catalogCache.services };
  }
  const [countriesText, servicesText] = await Promise.all([
    callCompat('getCountries'),
    callCompat('getServicesList', { lang: 'cn' }),
  ]);

  let countries: CountryMeta[] = [];
  try {
    const parsed = JSON.parse(countriesText) as unknown;
    const list = Array.isArray(parsed) ? parsed : Object.values((parsed as Record<string, unknown>) ?? {});
    countries = list
      .map((item) => {
        const o = item as Record<string, unknown>;
        const id = Number(o.id);
        if (!Number.isFinite(id)) return null;
        const chn = typeof o.chn === 'string' ? o.chn : '';
        const eng = typeof o.eng === 'string' ? o.eng : '';
        return {
          id,
          name: chn || eng || String(id),
          eng,
          chn,
          visible: Number(o.visible ?? 1) === 1,
          retry: Number(o.retry ?? 0) === 1,
        };
      })
      .filter((x): x is CountryMeta => x !== null)
      .sort((a, b) => a.id - b.id);
  } catch {
    countries = [];
  }

  let services: ServiceMeta[] = [];
  try {
    const parsed = JSON.parse(servicesText) as { services?: unknown } | unknown[];
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.services) ? parsed.services : [];
    services = list
      .map((item) => {
        const o = item as Record<string, unknown>;
        const code = typeof o.code === 'string' ? o.code : '';
        if (!code) return null;
        const name = typeof o.name === 'string' && o.name ? o.name : code;
        return { code, name };
      })
      .filter((x): x is ServiceMeta => x !== null)
      .sort((a, b) => a.code.localeCompare(b.code));
  } catch {
    services = [];
  }

  if (countries.length || services.length) {
    catalogCache = { at: Date.now(), countries, services };
  }
  return { countries, services };
}

/* ------------------------------ 业务方法 ------------------------------ */

/**
 * 查询账户余额：兼容接口 ?action=getBalance 返回纯文本 `ACCESS_BALANCE:<amount>`，
 * 同时兼容 JSON `{ balance, currency }`。
 */
export async function fetchBalance(): Promise<{ balance: number; currency: string }> {
  const text = await callCompat('getBalance');
  const m = /^ACCESS_BALANCE:(-?\d+(?:\.\d+)?)$/i.exec(text);
  if (m) {
    return { balance: Number(m[1]), currency: 'USD' };
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const data = ((raw?.data as Record<string, unknown> | undefined) ?? raw) as Record<string, unknown>;
    const balance = typeof data.balance === 'number' ? data.balance : Number(data.balance);
    if (Number.isFinite(balance)) {
      return { balance, currency: describeCurrency(data.currency as number | string | null | undefined) };
    }
  } catch {
    // fallback to error below
  }
  const e = explain(400, text);
  throw new HeroSmsError(e.message, 400, e.code);
}

export async function refreshBalance() {
  const { balance, currency } = await fetchBalance();
  await writeConfig({ balance, currency, balanceAt: new Date().toISOString() });
  return { balance, currency };
}

export type OfferRow = {
  country: number;
  service: string;
  price: { default: number | null; retail: number | null; min: number | null };
  count: number;
  physical: number | null;
};

/**
 * GET /activations/offers/{verificationType}
 * 文档响应结构：{ data: { [serviceCode]: { [countryId]: { prices, counts, map } } } }
 */
export async function fetchOffers(params: {
  verificationType?: 'sms' | 'call' | 'voice';
  services?: string;
  countries?: string;
}): Promise<OfferRow[]> {
  const type = params.verificationType ?? 'sms';
  const qs = new URLSearchParams();
  if (params.services?.trim()) qs.set('services', params.services.trim());
  if (params.countries?.trim()) qs.set('countries', params.countries.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const raw = (await callRest(`/activations/offers/${type}${suffix}`)) as { data?: unknown } | null;
  const data = raw?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];

  const rows: OfferRow[] = [];
  for (const [service, byCountry] of Object.entries(data as Record<string, unknown>)) {
    if (!byCountry || typeof byCountry !== 'object' || Array.isArray(byCountry)) continue;
    for (const [countryKey, entry] of Object.entries(byCountry as Record<string, unknown>)) {
      const country = Number(countryKey);
      if (!Number.isFinite(country) || !entry || typeof entry !== 'object') continue;
      const o = entry as {
        prices?: { default?: unknown; retail?: unknown; min?: unknown };
        counts?: { total?: unknown; physical?: unknown };
      };
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      rows.push({
        country,
        service,
        price: {
          default: num(o.prices?.default),
          retail: num(o.prices?.retail),
          min: num(o.prices?.min),
        },
        count: num(o.counts?.total) ?? 0,
        physical: num(o.counts?.physical),
      });
    }
  }
  return rows;
}

/** GET /activations */
export async function listActive(page = 1, size = 25): Promise<HeroSmsActivation[]> {
  const qs = new URLSearchParams({ page: String(page), size: String(Math.min(25, Math.max(1, size))) });
  const raw = await callRest(`/activations?${qs.toString()}`);
  return toActivationList(raw);
}

/** POST /activations */
export async function buyActivation(input: {
  service: string;
  country: number;
  amount?: number;
  operator?: string;
  phoneException?: string;
  maxPrice?: number;
  fixedPrice?: boolean;
  duration?: 24 | 72 | 168 | 336 | 720 | 1440 | 2160 | 4320;
  verificationType?: 'sms' | 'call' | 'voice';
}): Promise<HeroSmsActivation[]> {
  const payload: Record<string, unknown> = {
    service: input.service.trim(),
    country: input.country,
    amount: input.amount ?? 1,
  };
  if (input.operator?.trim()) payload.operator = input.operator.trim();
  if (input.phoneException?.trim()) payload.phoneException = input.phoneException.trim();
  if (input.maxPrice !== undefined) payload.maxPrice = input.maxPrice;
  if (input.fixedPrice !== undefined) payload.fixedPrice = input.fixedPrice;
  if (input.duration !== undefined) payload.duration = input.duration;
  if (input.verificationType) payload.verificationType = input.verificationType;

  const raw = await callRest('/activations', { method: 'POST', body: payload });
  return toActivationList(raw);
}

/** GET /activations/{activationId}/otp/last */
export async function latestOtp(activationId: number): Promise<HeroSmsOtp | null> {
  const raw = (await callRest(`/activations/${activationId}/otp/last`)) as { data?: unknown } | null;
  if (!raw?.data) return null;
  const parsed = otpSchema.safeParse(raw.data);
  return parsed.success && parsed.data ? parsed.data : null;
}

/** 服务端短轮询等待验证码（默认最多等 60 秒，每 4 秒查一次） */
export async function waitForCode(activationId: number, maxWaitMs = 60_000, intervalMs = 4_000): Promise<HeroSmsOtp | null> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const otp = await latestOtp(activationId);
    if (otp?.smsCode || otp?.smsText) return otp;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

/** GET /activations/{activationId}/otp */
export async function listOtps(activationId: number, size = 25): Promise<HeroSmsOtp[]> {
  const qs = new URLSearchParams({ size: String(Math.min(25, Math.max(1, size))) });
  const raw = (await callRest(`/activations/${activationId}/otp?${qs.toString()}`)) as { data?: unknown } | null;
  const list = Array.isArray(raw?.data) ? raw.data : [];
  return list.flatMap((row) => {
    const parsed = otpSchema.safeParse(row);
    return parsed.success && parsed.data ? [parsed.data] : [];
  });
}

/** POST /activations/{activationId}/finish（上游返回 204 No Content） */
export async function finishActivation(activationId: number): Promise<void> {
  await callRest(`/activations/${activationId}/finish`, { method: 'POST' });
}

/** DELETE /activations/{activationId}（上游返回 204 No Content） */
export async function cancelActivation(activationId: number): Promise<void> {
  await callRest(`/activations/${activationId}`, { method: 'DELETE' });
}

/** GET /activations/history */
export async function fetchHistory(params: { from?: string; to?: string; page?: number; size?: number } = {}) {
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 7 * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const defaultTo = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const qs = new URLSearchParams({
    from: params.from || defaultFrom,
    to: params.to || defaultTo,
    page: String(Math.max(1, params.page ?? 1)),
    size: String(Math.min(25, Math.max(1, params.size ?? 25))),
  });
  const raw = (await callRest(`/activations/history?${qs.toString()}`)) as {
    data?: unknown;
    totals?: { sum?: number; successCount?: number };
    meta?: { page?: number | null; size?: number | null; total?: number | null; hasMore?: boolean };
  } | null;
  const list = Array.isArray(raw?.data) ? raw.data : [];
  const rows: HeroSmsHistoryItem[] = list.flatMap((item) => {
    const parsed = historyItemSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  return {
    rows: rows.map((r) => ({ ...r, statusText: describeStatus(r.status), currencyCode: describeCurrency(r.currency) })),
    totals: raw?.totals ?? { sum: 0, successCount: 0 },
    meta: raw?.meta ?? null,
  };
}

/* ------------------------------ 官方图标代理与缓存 ------------------------------ */

type CachedIcon = { body: Buffer; contentType: string; at: number } | { missing: true; at: number };
const ICON_CACHE_TTL_MS = 24 * 3600_000;
const ICON_MISS_TTL_MS = 10 * 60_000;
const ICON_CACHE_MAX = 2000;
const iconCache = new Map<string, CachedIcon>();

function heroSmsCdnOrigin(): string {
  const u = new URL(config.heroSms.baseUrl);
  const host = u.hostname.startsWith('cdn.') ? u.hostname : `cdn.${u.hostname}`;
  return `${u.protocol}//${host}`;
}

async function fetchCdnIcon(cacheKey: string, assetPath: string): Promise<{ body: Buffer; contentType: string } | null> {
  const now = Date.now();
  const hit = iconCache.get(cacheKey);
  if (hit) {
    if ('missing' in hit) {
      if (now - hit.at < ICON_MISS_TTL_MS) return null;
      iconCache.delete(cacheKey);
    } else if (now - hit.at < ICON_CACHE_TTL_MS) {
      return { body: hit.body, contentType: hit.contentType };
    } else {
      iconCache.delete(cacheKey);
    }
  }

  if (iconCache.size >= ICON_CACHE_MAX) {
    const firstKey = iconCache.keys().next().value;
    if (firstKey !== undefined) iconCache.delete(firstKey);
  }

  try {
    const res = await safeRequest({
      url: `${heroSmsCdnOrigin()}${assetPath}`,
      method: 'GET',
      headers: { accept: 'image/webp,image/svg+xml,image/png,image/*;q=0.8' },
      timeoutMs: 8_000,
      maxBytes: 256 * 1024,
      httpsOnly: true,
    });
    const ct = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'].split(';')[0]!.trim() : '';
    if (res.status >= 200 && res.status < 300 && res.body.length > 0 && ct.startsWith('image/')) {
      const entry = { body: res.body, contentType: ct, at: now };
      iconCache.set(cacheKey, entry);
      return { body: entry.body, contentType: entry.contentType };
    }
  } catch {
    // 图标拉取失败不影响主流程，交由前端兜底
  }
  iconCache.set(cacheKey, { missing: true, at: now });
  return null;
}

/** 拉取 HeroSMS 官方服务图标（assets/img/service/<code>0.webp） */
export async function fetchServiceIcon(rawCode: string): Promise<{ body: Buffer; contentType: string } | null> {
  const code = rawCode.trim().toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(code)) return null;
  return fetchCdnIcon(`svc:${code}`, `/assets/img/service/${code}0.webp`);
}

/** 拉取 HeroSMS 官方国家/地区国旗图标（assets/img/country/<id>.svg） */
export async function fetchCountryIcon(id: number): Promise<{ body: Buffer; contentType: string } | null> {
  if (!Number.isInteger(id) || id < 0 || id > 9999) return null;
  return fetchCdnIcon(`cty:${id}`, `/assets/img/country/${id}.svg`);
}
