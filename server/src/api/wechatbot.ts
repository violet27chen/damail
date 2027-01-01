import { randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { L } from '../i18n/index.js';
import { sha256 } from '../lib/crypto.js';
import {
  cancelWechatQrSession,
  createWechatQrSession,
  deleteWechatbotConnection,
  getWechatQrSession,
  getWechatbotSummary,
  listWechatbotContainers,
  reconnectWechatbotContainer,
  renameWechatbotConnection,
  startWechatbotContainer,
  stopWechatbotContainer,
  submitWechatVerifyCode,
} from '../services/wechatbot.js';

const OWNER_HEADER = 'x-wechatbot-owner';
const idParam = (v: string) => z.coerce.number().int().positive().parse(v);

/** 免用户系统：浏览器本地生成/保存的接入密钥，服务端只保存哈希 */
function ownerHashOf(c: Context): string | null {
  const raw = (c.req.header(OWNER_HEADER) ?? '').trim();
  if (raw.length < 16 || raw.length > 128) return null;
  return sha256(raw);
}

function requireOwner(c: Context): string | null {
  return ownerHashOf(c);
}

/** 微信机器人（官方 ClawBot 插件 / iLink 协议）扫码接入，不要求平台登录 */
export const wechatbotRoutes = new Hono()
  .get('/summary', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json({ ...(await getWechatbotSummary(owner)), roleplayOnly: 'v2' });
  })
  .get('/connections', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json(await listWechatbotContainers(owner));
  })
  .post('/qr', async (c) => {
    let owner = ownerHashOf(c);
    let issuedKey: string | null = null;
    if (!owner) {
      issuedKey = randomBytes(24).toString('hex');
      owner = sha256(issuedKey);
    }
    const session = await createWechatQrSession(owner);
    return c.json(issuedKey ? { ...session, ownerKey: issuedKey } : session);
  })
  .get('/qr/:sessionId', (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    const session = getWechatQrSession(c.req.param('sessionId'), owner);
    if (!session) return c.json({ error: L('扫码会话不存在或已过期', 'QR session not found or expired') }, 404);
    return c.json(session);
  })
  .post('/qr/:sessionId/verify', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    const { code } = z.object({ code: z.string().max(32) }).parse(await c.req.json());
    const session = submitWechatVerifyCode(c.req.param('sessionId'), owner, code);
    if (!session) return c.json({ error: L('扫码会话不存在或已过期', 'QR session not found or expired') }, 404);
    return c.json(session);
  })
  .post('/qr/:sessionId/cancel', (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    const res = cancelWechatQrSession(c.req.param('sessionId'), owner);
    if (!res) return c.json({ error: L('扫码会话不存在或已过期', 'QR session not found or expired') }, 404);
    return c.json(res);
  })
  .post('/connections/:id/start', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json(await startWechatbotContainer(idParam(c.req.param('id')), owner));
  })
  .post('/connections/:id/stop', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json(await stopWechatbotContainer(idParam(c.req.param('id')), owner));
  })
  .post('/connections/:id/reconnect', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json(await reconnectWechatbotContainer(idParam(c.req.param('id')), owner));
  })
  .patch('/connections/:id', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    const { name } = z.object({ name: z.string().max(80) }).parse(await c.req.json());
    return c.json(await renameWechatbotConnection(idParam(c.req.param('id')), owner, name));
  })
  .delete('/connections/:id', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: L('缺少接入凭证', 'Missing access key') }, 401);
    return c.json(await deleteWechatbotConnection(idParam(c.req.param('id')), owner));
  });
