import { Hono } from 'hono';
import { z } from 'zod';
import { requireSession, type AppEnv } from '../auth/index.js';
import { L } from '../i18n/index.js';
import {
  buyActivation,
  cancelActivation,
  describeStatus,
  finishActivation,
  HeroSmsError,
  latestOtp,
  listActive,
  publicConfig,
  refreshBalance,
  saveApiKey,
  setEnabled,
  fetchOffers,
  waitForCode,
} from '../services/herosms.js';

/**
 * HeroSMS 接码后台接口。全部走网页会话鉴权（requireSession），
 * 不挂到 /api/v1、不进 MCP 工具：买号是真金白银的操作，不该让 API Key 顺带拥有这个能力。
 */

const countryId = z.number().int().min(0).max(999);
const serviceId = z.string().min(2).max(4);

const buySchema = z.object({
  service: serviceId,
  country: countryId,
  amount: z.number().int().min(1).max(10).optional(),
  operator: z.string().max(64).optional(),
  // 文档明确最小 0.0067，低于这个值上游会直接 422
  maxPrice: z.number().min(0.0067).optional(),
  fixedPrice: z.boolean().optional(),
  // 租号时长只能取这几个小时数
  duration: z.union([z.literal(24), z.literal(72), z.literal(168), z.literal(336), z.literal(720), z.literal(1440), z.literal(2160), z.literal(4320)]).optional(),
  verificationType: z.enum(['sms', 'call', 'voice']).optional(),
});

const idParam = (raw: string) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** 把服务层的错误统一翻成响应，避免把第三方原文直接抛给前端 */
function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown) {
  if (err instanceof HeroSmsError) return c.json({ error: err.message, code: err.code ?? null }, err.status === 400 ? 400 : err.status);
  return c.json({ error: L('HeroSMS 操作失败', 'HeroSMS request failed') }, 502);
}

export const herosmsRoutes = new Hono<AppEnv>()
  .use(requireSession())

  /** 配置：只回显是否已配置与 Key 末四位 */
  .get('/herosms/config', async (c) => c.json(await publicConfig()))

  .put('/herosms/config', async (c) => {
    const body = z
      .object({
        apiKey: z.string().max(200).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    if (body.apiKey !== undefined) await saveApiKey(body.apiKey);
    if (body.enabled !== undefined) await setEnabled(body.enabled);
    return c.json(await publicConfig());
  })

  /** 校验 Key 是否可用并顺手刷新余额 */
  .post('/herosms/balance/refresh', async (c) => {
    try {
      const r = await refreshBalance();
      return c.json({ ...r, config: await publicConfig() });
    } catch (err) {
      return fail(c, err);
    }
  })

  /** 价目与库存 */
  .get('/herosms/offers', async (c) => {
    const q = c.req.query();
    try {
      const rows = await fetchOffers({
        verificationType: q.type === 'call' || q.type === 'voice' ? q.type : 'sms',
        services: q.services,
        countries: q.countries,
      });
      return c.json({ rows });
    } catch (err) {
      return fail(c, err);
    }
  })

  /** 活跃激活列表（附带人话状态） */
  .get('/herosms/activations', async (c) => {
    try {
      const rows = await listActive();
      return c.json({ rows: rows.map((r) => ({ ...r, statusText: describeStatus(r.status) })) });
    } catch (err) {
      return fail(c, err);
    }
  })

  /** 购买：花钱的操作，前端必须先确认 */
  .post('/herosms/activations', async (c) => {
    const body = buySchema.parse(await c.req.json().catch(() => ({})));
    try {
      const rows = await buyActivation(body);
      if (!rows.length)
        return c.json({ error: L('没有买到号码：可能该国家该服务当前没有库存，或价格超过上限', 'No number purchased: out of stock for this country/service, or above the max price') }, 409);
      return c.json({ rows: rows.map((r) => ({ ...r, statusText: describeStatus(r.status) })) });
    } catch (err) {
      return fail(c, err);
    }
  })

  /** 取码：默认只查一次；wait=true 时在服务端轮询一段时间 */
  .get('/herosms/activations/:id/otp', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!id) return c.json({ error: 'not found' }, 404);
    try {
      if (c.req.query('wait') === '1') {
        const otp = await waitForCode(id);
        return otp
          ? c.json({ otp })
          : c.json({ otp: null, error: L('还没有收到验证码，可以稍后再取或直接取消这个号码', 'No SMS yet; try again later or cancel this activation') }, 202);
      }
      const otp = await latestOtp(id);
      return c.json({ otp });
    } catch (err) {
      return fail(c, err);
    }
  })

  .post('/herosms/activations/:id/finish', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!id) return c.json({ error: 'not found' }, 404);
    try {
      const rows = await finishActivation(id);
      return c.json({ rows: rows.map((r) => ({ ...r, statusText: describeStatus(r.status) })) });
    } catch (err) {
      return fail(c, err);
    }
  })

  .delete('/herosms/activations/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!id) return c.json({ error: 'not found' }, 404);
    try {
      const rows = await cancelActivation(id);
      return c.json({ rows: rows.map((r) => ({ ...r, statusText: describeStatus(r.status) })) });
    } catch (err) {
      return fail(c, err);
    }
  });
