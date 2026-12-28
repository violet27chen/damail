import { Hono } from 'hono';
import { z } from 'zod';
import { requireSession, type AppEnv } from '../auth/index.js';
import { L } from '../i18n/index.js';
import {
  cancelQrSession,
  createQrSession,
  deleteQqbotConnection,
  getQrSession,
  getQqbotSummary,
  listQqbotContainers,
  reconnectQqbotContainer,
  renameQqbotConnection,
  startQqbotContainer,
  stopQqbotContainer,
} from '../services/qqbot.js';

const idParam = (v: string) => z.coerce.number().int().positive().parse(v);

/** 扫码接入 QQ 机器人与多容器管理，仅对网页登录会话开放 */
export const qqbotRoutes = new Hono<AppEnv>()
  .use(requireSession())
  .get('/qqbot/summary', async (c) => c.json(await getQqbotSummary()))
  .get('/qqbot/connections', async (c) => c.json(await listQqbotContainers()))
  .post('/qqbot/qr', async (c) => c.json(await createQrSession(c.var.auth.userId)))
  .get('/qqbot/qr/:sessionId', (c) => {
    const session = getQrSession(c.req.param('sessionId'));
    if (!session) return c.json({ error: L('扫码会话不存在或已过期', 'QR session not found or expired') }, 404);
    return c.json(session);
  })
  .post('/qqbot/qr/:sessionId/cancel', (c) => c.json(cancelQrSession(c.req.param('sessionId'))))
  .post('/qqbot/connections/:id/start', async (c) => c.json(await startQqbotContainer(idParam(c.req.param('id')))))
  .post('/qqbot/connections/:id/stop', async (c) => c.json(await stopQqbotContainer(idParam(c.req.param('id')))))
  .post('/qqbot/connections/:id/reconnect', async (c) => c.json(await reconnectQqbotContainer(idParam(c.req.param('id')))))
  .patch('/qqbot/connections/:id', async (c) => {
    const { name } = z.object({ name: z.string().max(80) }).parse(await c.req.json());
    return c.json(await renameQqbotConnection(idParam(c.req.param('id')), name));
  })
  .delete('/qqbot/connections/:id', async (c) => c.json(await deleteQqbotConnection(idParam(c.req.param('id')))));
