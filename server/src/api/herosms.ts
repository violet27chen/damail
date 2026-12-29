import { Hono } from 'hono';
import { z } from 'zod';
import { requireSession, type AppEnv } from '../auth/index.js';
import { L } from '../i18n/index.js';
import {
  buyActivation,
  cancelActivation,
  describeActivationStatus,
  fetchCatalog,
  fetchCountryIcon,
  fetchHistory,
  fetchOffers,
  fetchServiceIcon,
  finishActivation,
  HeroSmsError,
  latestOtp,
  listActive,
  listOtps,
  publicConfig,
  refreshBalance,
  saveApiKey,
  setEnabled,
  waitForCode,
} from '../services/herosms.js';

/**
 * HeroSMS 接码后台接口：挂载在 /api/admin 下，内部路径统一带 /herosms 前缀（与 qqbot 约定一致）。
 * 全部走网页会话鉴权（requireSession），不挂 /api/v1、不进 MCP 工具，避免 API Key 顺带获得扣费买号权限。
 */

const countryId = z.number().int().min(0).max(999);
const serviceId = z.string().regex(/^[a-zA-Z]{2,4}$/, '服务代码须为 2-4 位字母');

const buySchema = z.object({
  service: serviceId,
  country: countryId,
  amount: z.number().int().min(1).max(10).optional(),
  operator: z.string().max(64).optional(),
  phoneException: z.string().max(180).optional(),
  // OpenAPI 规定最小 0.0067，低于此值上游会直接 422
  maxPrice: z.number().min(0.0067).optional(),
  fixedPrice: z.boolean().optional(),
  duration: z.union([z.literal(24), z.literal(72), z.literal(168), z.literal(336), z.literal(720), z.literal(1440), z.literal(2160), z.literal(4320)]).optional(),
  verificationType: z.enum(['sms', 'call', 'voice']).optional(),
});

const idParam = (raw: string) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

function fail(c: { json: (body: unknown, status: number) => Response }, err: unknown) {
  if (err instanceof HeroSmsError) {
    const status = (err.status >= 400 && err.status < 600 ? err.status : 502) as 400;
    return c.json({ error: err.message, code: err.code ?? null }, status);
  }
  return c.json({ error: L('HeroSMS 操作失败', 'HeroSMS request failed') }, 502);
}

export const herosmsRoutes = new Hono<AppEnv>()
  .use(requireSession())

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

  .post('/herosms/balance/refresh', async (c) => {
    try {
      const r = await refreshBalance();
      return c.json({ ...r, config: await publicConfig() });
    } catch (err) {
      return fail(c, err);
    }
  })

  .get('/herosms/catalog', async (c) => {
    try {
      const force = c.req.query('refresh') === '1';
      return c.json(await fetchCatalog(force));
    } catch (err) {
      return fail(c, err);
    }
  })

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

  .get('/herosms/activations', async (c) => {
    try {
      const rows = await listActive();
      return c.json({
        rows: rows.map((r) => {
          const hasOtp = Boolean(r.otpLast?.smsCode || r.otpLast?.smsText || (r.otpTotalCount ?? 0) > 0);
          return { ...r, hasOtp, statusText: describeActivationStatus(r.status, hasOtp) };
        }),
      });
    } catch (err) {
      return fail(c, err);
    }
  })

  .post('/herosms/activations', async (c) => {
    const body = buySchema.parse(await c.req.json().catch(() => ({})));
    try {
      const rows = await buyActivation(body);
      if (!rows.length) {
        return c.json(
          { error: L('没有买到号码：可能该国家该服务当前没有库存，或价格超过上限', 'No number purchased: out of stock or above max price') },
          409,
        );
      }
      return c.json({
        rows: rows.map((r) => {
          const hasOtp = Boolean(r.otpLast?.smsCode || r.otpLast?.smsText || (r.otpTotalCount ?? 0) > 0);
          return { ...r, hasOtp, statusText: describeActivationStatus(r.status, hasOtp) };
        }),
      });
    } catch (err) {
      return fail(c, err);
    }
  })

  .get('/herosms/activations/:id/otp', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!id) return c.json({ error: 'not found' }, 404);
    try {
      if (c.req.query('all') === '1') {
        const rows = await listOtps(id);
        return c.json({ rows });
      }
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
      await finishActivation(id);
      return c.json({ ok: true });
    } catch (err) {
      return fail(c, err);
    }
  })

  .delete('/herosms/activations/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!id) return c.json({ error: 'not found' }, 404);
    try {
      await cancelActivation(id);
      return c.json({ ok: true });
    } catch (err) {
      return fail(c, err);
    }
  })

  .get('/herosms/history', async (c) => {
    const q = c.req.query();
    try {
      const page = q.page ? Number(q.page) : 1;
      const size = q.size ? Number(q.size) : 25;
      return c.json(await fetchHistory({ from: q.from, to: q.to, page: Number.isFinite(page) ? page : 1, size: Number.isFinite(size) ? size : 25 }));
    } catch (err) {
      return fail(c, err);
    }
  })

  .get('/herosms/icon/service/:code', async (c) => {
    const icon = await fetchServiceIcon(c.req.param('code'));
    if (!icon) return c.body(null, 404);
    return new Response(new Uint8Array(icon.body), {
      status: 200,
      headers: {
        'content-type': icon.contentType,
        'cache-control': 'private, max-age=86400',
      },
    });
  })

  .get('/herosms/icon/country/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const icon = Number.isInteger(id) ? await fetchCountryIcon(id) : null;
    if (!icon) return c.body(null, 404);
    return new Response(new Uint8Array(icon.body), {
      status: 200,
      headers: {
        'content-type': icon.contentType,
        'cache-control': 'private, max-age=86400',
      },
    });
  });
