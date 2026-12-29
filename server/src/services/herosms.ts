import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { settings } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { OutboundError, safeRequest, type SafeResponse } from '../lib/safe-fetch.js';
import { L } from '../i18n/index.js';
import { z } from 'zod';

/**
 * HeroSMS 接码服务（核心链路）：余额、价目、购买、取码、完成、取消。
 * 照项目里「出网请求都有超时、上限和可读错误」的约定，统一走 safe-fetch，
 * 不直接 new URL().fetch()——否则一个卡住的第三方接口就能拖住整个请求。
 *
 * 接口字段以官方文档 https://hero-sms.com/cn/api 为准：
 * - 金额单位是该账户的货币（响应里的 currency 是数字货币码，840 为美元）
 * - 号码是整数（79991234567），激活 id 也是整数，OTP 的 id 是字符串
 * - 状态是数字枚举，不是字符串
 */

const SETTINGS_KEY = 'herosms-config';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 4 * 1024 * 1024;

/** 激活状态：文档只明确了 4=收到短信，其余按 SMS-Activate 延续的惯例保守解释 */
export const ACTIVATION_STATUS = {
  waitCode: 1,
  waitRetry: 2,
  waitOther: 3,
  received: 4,
  finished: 5,
  canceled: 8,
} as const;

export function describeStatus(code: number): string {
  switch (code) {
    case ACTIVATION_STATUS.waitCode:
      return L('等待验证码', 'Waiting for SMS');
    case ACTIVATION_STATUS.waitRetry:
      return L('等待重发', 'Waiting for resend');
    case ACTIVATION_STATUS.waitOther:
      return L('等待其他操作', 'Waiting for other action');
    case ACTIVATION_STATUS.received:
      return L('已收到验证码', 'Code received');
    case ACTIVATION_STATUS.finished:
      return L('已完成', 'Finished');
    case ACTIVATION_STATUS.canceled:
      return L('已取消', 'Canceled');
    default:
      return L(`状态 ${code}`, `Status ${code}`);
  }
}

/** 服务端记账用的配置：API Key 加密存库，与邮箱凭证同一个主密钥 */
export type HeroSmsConfig = {
  enabled: boolean;
  apiKeyEnc: string | null;
  /** 缓存的余额展示用信息（只在手动刷新时更新） */
  balance: number | null;
  currency: string | null;
  balanceAt: string | null;
};

const EMPTY: HeroSmsConfig = { enabled: false, apiKeyEnc: null, balance: null, currency: null, balanceAt: null };

export async function readConfig(): Promise<HeroSmsConfig> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, SETTINGS_KEY) });
  const v = (row?.value ?? {}) as Partial<HeroSmsConfig>;
  return {
    enabled: v.enabled === true,
    apiKeyEnc: typeof v.apiKeyEnc === 'string' && v.apiKeyEnc ? v.apiKeyEnc : null,
    balance: typeof v.balance === 'number' ? v.balance : null,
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

/** 保存 API Key（传空字符串表示清除）；不会回传明文 */
export async function saveApiKey(rawKey: string) {
  const key = rawKey.trim();
  if (!key) return writeConfig({ apiKeyEnc: null, balance: null, currency: null, balanceAt: null });
  return writeConfig({ apiKeyEnc: encryptSecret(key) });
}

export async function setEnabled(enabled: boolean) {
  return writeConfig({ enabled });
}

/** 给前端看的配置（绝不返回明文 Key，只返回是否已配置和末四位便于核对） */
export async function publicConfig() {
  const c = await readConfig();
  let hint: string | null = null;
  if (c.apiKeyEnc) {
    try {
      const plain = decryptSecret(c.apiKeyEnc);
      hint = plain.length > 4 ? `…${plain.slice(-4)}` : '已配置';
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
    // 余额和 Key 都没有就不用让界面显示一屏空表格
    usable: c.enabled && Boolean(c.apiKeyEnc),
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

/** 服务端里把第三方返回的错误翻成用户能看懂的简体中文 */
function explain(status: number, body: string): string {
  const snippet = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  const map: Record<number, [string, string]> = {
    401: ['HeroSMS 拒绝了请求：API Key 无效或已过期', 'HeroSMS rejected the request: API key invalid or expired'],
    403: ['该 API Key 没有执行这个操作的权限', 'This API key is not allowed to perform this action'],
    404: ['HeroSMS 找不到对应的号码或服务', 'HeroSMS could not find that number or service'],
    422: ['参数不被接受，请检查国家、服务代码和价格上限', 'Parameters rejected; check country, service code and max price'],
    429: ['请求过于频繁，请稍后重试', 'Rate limited by HeroSMS; try again later'],
    500: ['HeroSMS 服务端出错，稍后重试', 'HeroSMS server error; try again later'],
  };
  const hit = map[status];
  const base = hit ? L(hit[0], hit[1]) : L(`HeroSMS 返回 ${status}`, `HeroSMS returned ${status}`);
  return snippet ? `${base}（${snippet}）` : base;
}

async function call(path: string, init: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}): Promise<unknown> {
  const cfg = await readConfig();
  if (!cfg.apiKeyEnc) throw new HeroSmsError(L('还没有配置 HeroSMS API Key', 'HeroSMS API key is not configured'), 400, 'not_configured');
  if (!cfg.enabled) throw new HeroSmsError(L('HeroSMS 接入未启用', 'HeroSMS integration is disabled'), 400, 'disabled');

  let apiKey: string;
  try {
    apiKey = decryptSecret(cfg.apiKeyEnc);
  } catch {
    throw new HeroSmsError(L('API Key 无法解密，请重新填写', 'Stored API key cannot be decrypted; please re-enter it'), 400, 'bad_key');
  }

  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  let res: SafeResponse;
  try {
    res = await safeRequest({
      url: `${config.heroSms.baseUrl}${path}`,
      method: init.method ?? (body ? 'POST' : 'GET'),
      headers: {
        authorization: `ApiKey ${apiKey}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body,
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

  if (res.status < 200 || res.status >= 300) throw new HeroSmsError(explain(res.status, res.text), res.status, 'upstream');

  if (!res.text) return null;
  try {
    return JSON.parse(res.text) as unknown;
  } catch {
    throw new HeroSmsError(L('HeroSMS 返回的不是 JSON，可能被拦截或需要更换网络', 'HeroSMS did not return JSON; the response may be blocked'), 502, 'bad_json');
  }
}

/* ------------------------------ 数据类型 ------------------------------ */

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
  otpLast: otpSchema,
  otpTotalCount: z.number().nullish(),
});

export type HeroSmsActivation = z.infer<typeof activationSchema>;
export type HeroSmsOtp = NonNullable<z.infer<typeof otpSchema>>;

/** 文档里 activeActivation 可能是数组（购买返回 data 数组），也可能是对象，两种都接受 */
function toList(raw: unknown): HeroSmsActivation[] {
  const data = (raw as { data?: unknown })?.data;
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  return rows.flatMap((row) => {
    const parsed = activationSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/* ------------------------------ 业务方法 ------------------------------ */

/**
 * 请求账户余额。
 * 余额在官方文档里归属 SMS-Activate 兼容组（?action=getBalance），新风格没有独立的 /balance，
 * 所以这里直接走兼容接口。兼容组的返回没有 data 信封，就是 { balance, currency }，两种都兼容。
 */
export async function fetchBalance(): Promise<{ balance: number; currency: string | null }> {
  const raw = (await call('/?action=getBalance')) as Record<string, unknown> | null;
  const data = ((raw?.data as Record<string, unknown> | undefined) ?? raw ?? {}) as Record<string, unknown>;
  const balance = typeof data.balance === 'number' ? data.balance : Number(data.balance);
  if (!Number.isFinite(balance)) throw new HeroSmsError(L('无法解析余额响应', 'Could not parse the balance response'), 502, 'bad_payload');
  // 兼容接口的 currency 常是数字币种码（840=USD），不是货币符号；原样返回，由界面决定怎么显示
  const currency = typeof data.currency === 'string' ? data.currency : typeof data.currency === 'number' ? String(data.currency) : null;
  return { balance, currency };
}

/** 刷新并缓存余额 */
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
};

/**
 * 价目/库存：返回按国家与服务分组的可用数量与价格。
 * 文档示例里 data 是 { <service>: { <country>: {...} } }，这里同时兼容 { countries } 包裹，
 * 结构对不上就返回空数组，让界面显示「暂无数据」而不是崩掉。
 */
export async function fetchOffers(params: {
  verificationType?: 'sms' | 'call' | 'voice';
  services?: string;
  countries?: string;
}): Promise<OfferRow[]> {
  const type = params.verificationType ?? 'sms';
  const qs = new URLSearchParams();
  if (params.services) qs.set('services', params.services);
  if (params.countries) qs.set('countries', params.countries);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const raw = (await call(`/activations/offers/${encodeURIComponent(type)}${query}`)) as { data?: unknown } | null;
  const data = (raw?.data ?? {}) as Record<string, unknown>;

  const out: OfferRow[] = [];
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  // data 里除了「服务代码 → 国家 → 价格/数量」，还有 map（价格分布）这类同级元数据，
  // 它的值不是「国家 → 单元格」的形状。只认键为服务代码、且子项里确实带 prices/counts 的，
  // 否则会把 map 当成一个叫 map 的服务渲染出来。
  for (const [service, byCountry] of Object.entries(data)) {
    if (service === 'map' || service === 'prices' || service === 'counts' || service === 'meta') continue;
    if (!byCountry || typeof byCountry !== 'object' || Array.isArray(byCountry)) continue;
    for (const [country, cell] of Object.entries(byCountry as Record<string, unknown>)) {
      if (!cell || typeof cell !== 'object') continue;
      const c = cell as { prices?: Record<string, unknown>; counts?: Record<string, unknown> };
      // 没有价格也没有数量的单元格不是可购买条目，跳过而不是显示一条 0 库存记录
      if (!c.prices && !c.counts) continue;
      const countryId = Number(country);
      if (!Number.isInteger(countryId)) continue;
      out.push({
        country: countryId,
        service,
        price: {
          default: num(c.prices?.default),
          retail: num(c.prices?.retail),
          min: num(c.prices?.min),
        },
        count: num(c.counts?.total) ?? 0,
      });
    }
  }
  return out;
}

export type BuyInput = {
  service: string;
  country: number;
  amount?: number;
  operator?: string;
  maxPrice?: number;
  fixedPrice?: boolean;
  duration?: number;
  verificationType?: 'sms' | 'call' | 'voice';
};

/** 购买激活（锁号）；返回这批号码，通常是 1 个 */
export async function buyActivation(input: BuyInput): Promise<HeroSmsActivation[]> {
  const raw = await call('/activations', {
    method: 'POST',
    body: {
      service: input.service,
      country: input.country,
      amount: input.amount ?? 1,
      ...(input.operator ? { operator: input.operator } : {}),
      ...(input.maxPrice !== undefined ? { maxPrice: input.maxPrice } : {}),
      ...(input.fixedPrice !== undefined ? { fixedPrice: input.fixedPrice } : {}),
      ...(input.duration !== undefined ? { duration: input.duration } : {}),
      ...(input.verificationType ? { verificationType: input.verificationType } : {}),
    },
  });
  return toList(raw);
}

/** 当前活跃激活列表 */
export async function listActive(): Promise<HeroSmsActivation[]> {
  return toList(await call('/activations'));
}

/** 取某次激活最新的验证码；没收到返回 null */
export async function latestOtp(activationId: number): Promise<HeroSmsOtp | null> {
  const raw = (await call(`/activations/${activationId}/otp/last`)) as { data?: unknown } | null;
  const data = raw?.data;
  if (!data || typeof data !== 'object') return null;
  const parsed = otpSchema.safeParse(data);
  return parsed.success ? (parsed.data ?? null) : null;
}

export async function finishActivation(activationId: number) {
  return toList(await call(`/activations/${activationId}/finish`, { method: 'POST' }));
}

export async function cancelActivation(activationId: number) {
  return toList(await call(`/activations/${activationId}`, { method: 'DELETE' }));
}

/** 轮询等待验证码：给「点了取码就等」的交互用，超时就如实说没等到，不伪造 */
export async function waitForCode(activationId: number, opts: { timeoutMs?: number; intervalMs?: number } = {}) {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 5_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const otp = await latestOtp(activationId);
    if (otp?.smsCode) return otp;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}
