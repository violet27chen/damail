import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { requireSession, type AppEnv } from '../auth/index.js';
import { config } from '../config.js';
import { toolCatalog } from '../mcp/server.js';
import { db } from '../db/index.js';
import { accounts, apiKeys, folders, proxies, proxyGroups, proxySubscriptions, settings, type SendAlias } from '../db/schema.js';
import { decryptSecret, encryptSecret, generateApiKey, sha256 } from '../lib/crypto.js';
import { errorMessage } from '../lib/db-errors.js';
import { syncEngine } from '../sync/engine.js';
import { describeGraphError, graphJson } from '../sync/graph.js';
import { testImapConnection } from '../sync/imap.js';
import { accountCredentials, type Credentials } from '../services/oauth.js';
import { testSmtpConnection } from '../services/send.js';
import { accountProxyUrl, accountsUsingProxy, isNode, listProxies, proxyInput, proxyUrlById, proxyValues, publicProxy, releaseProxy, testProxy } from '../services/proxy.js';
import {
  getProxyHealthMap,
  listProxyGroups,
  proxySelectionChanged,
  recordProxyHealth,
} from '../services/proxy-groups.js';
import { nodeTunnelErrors } from '../services/node-tunnel.js';
import { parseNodeInput, readSubscription } from '../services/proxy-subscription.js';
import {
  filterRealNodes,
  listSubscriptions,
  refreshSubscriptionRecord,
  SubscriptionRefreshInProgress,
} from '../services/proxy-subscriptions.js';
import { closeImapWriter } from '../sync/imap-writer.js';
import { providers } from '../sync/providers.js';
import { isGmailAllMail } from '../sync/status.js';
import { iconDomain, senderIcon } from '../services/sender-icons.js';
import { L } from '../i18n/index.js';
import { removeAccountRaw } from '../services/raw-gc.js';
import { accountOrder, saveAccountOrder } from '../services/account-order.js';
import {
  deleteAccountVault,
  getAccountPassword,
  getAccountVaultFlags,
  getAllAccountVaultStatus,
  saveAccountVault,
  saveChatGptAuth,
  saveMuseAuth,
  parseMuseAuthInput,
  CredentialBoundError,
  type AccountVaultFlags,
} from '../services/account-vault.js';
import { clearChatGptUsageCache, getChatGptUsage, parseChatGptAuthInput } from '../services/chatgpt-usage.js';
import { clearMuseUsageCache, getMuseUsage } from '../services/muse-usage.js';
import { parseTotpInput } from '../lib/totp.js';
import { deleteAccountGeo, detectAccountGeo, detectAccountGeoBatch } from '../services/account-geo.js';

const sendAliasInput = z.object({
  email: z
    .string()
    .trim()
    .email({ error: () => L('别名邮箱格式不正确', 'Invalid alias email address') }),
  name: z.string().trim().max(100).nullish(),
});

const accountInput = z.object({
  name: z.string().trim().min(1).max(100),
  email: z
    .string()
    .trim()
    .email({ error: () => L('邮箱格式不正确', 'Invalid email address') }),
  displayName: z.string().trim().max(100).nullish(),
  aliases: z.array(sendAliasInput).max(50).default([]),
  provider: z.string().default('custom'),
  color: z.string().nullish(),
  imapHost: z
    .string()
    .trim()
    .min(1, { error: () => L('请填写 IMAP 服务器', 'Enter the IMAP server') }),
  imapPort: z.coerce.number().int().min(1).max(65535),
  imapSecure: z.boolean(),
  smtpHost: z.string().trim().nullish(),
  smtpPort: z.coerce.number().int().min(1).max(65535).nullish(),
  smtpSecure: z.boolean().nullish(),
  username: z.string().trim().min(1),
  secret: z.string().min(1, { error: () => L('请填写授权码 / 密码', 'Enter the authorization code / password') }),
  // 0 表示全部历史；显式天数仍保留合理上限。
  syncSinceDays: z.coerce.number().int().min(0).max(36500).default(90),
  // 轮询间隔（秒），null 用默认；最短 5 秒
  pollIntervalSec: z
    .number()
    .int()
    .min(5, { error: () => L('同步间隔至少 5 秒', 'The sync interval must be at least 5 seconds') })
    .max(86_400)
    .nullish(),
  proxyId: z.number().int().positive().nullish(),
  proxyGroupId: z.number().int().positive().nullish(),
  vip: z.boolean().optional(),
  gptSubscription: z.boolean().optional(),
  museSubscription: z.boolean().optional(),
  museQuotaTokens: z.number().int().min(0).max(9_000_000_000_000).nullish(),
  enabled: z.boolean().default(true),
  // 网页登录凭据、验证器密钥、国家/地区与描述（单独保存在 settings 表，不影响 IMAP secretEnc）
  accountPassword: z.string().max(500).optional(),
  totpSecret: z.string().max(1000).optional(),
  region: z.string().trim().max(40).nullish(),
  description: z.string().trim().max(200).nullish(),
});

// 汇总文件夹里的邮件都是其他文件夹里的副本，批量开启时跳过。
// Gmail 的「重要」没有识别出用途，但 [Gmail] 下面除了系统文件夹只有它。与 sync/status.ts 的 isAggregateFolder 一致
const isAggregate = sql`(coalesce(${folders.specialUse}, '') IN ('\\All', '\\Flagged')
  OR (${folders.specialUse} IS NULL AND ${folders.path} ~ '^\\[(Gmail|Google Mail)\\]/'))`;

// 与 isGmailAllMail 一致
const isGmailAll = sql`(${folders.specialUse} = '\\All' AND ${folders.path} ~ '^\\[(Gmail|Google Mail)\\]/')`;

/** 开启该邮箱已有的全部文件夹，返回这次开启的数量 */
async function enableAllFolders(tx: Pick<typeof db, 'update'>, accountId: number) {
  const rows = await tx
    .update(folders)
    .set({ syncEnabled: true })
    .where(and(eq(folders.accountId, accountId), eq(folders.syncEnabled, false), sql`NOT ${isAggregate}`))
    .returning({ id: folders.id });
  // Gmail 没有归档文件夹，已归档的邮件不在上面开启的文件夹里，单独开启
  const archived = await tx
    .update(folders)
    .set({ syncArchived: true })
    .where(and(eq(folders.accountId, accountId), eq(folders.syncEnabled, false), eq(folders.syncArchived, false), isGmailAll))
    .returning({ id: folders.id });
  return rows.length + archived.length;
}

const API_SCOPES = ['read', 'organize', 'draft', 'send', 'automation'] as const;

const accountUpdate = accountInput.partial().extend({
  // Zod 4 的 optional 字段仍会应用内层 default；PATCH 缺失字段必须保持原值。
  aliases: accountInput.shape.aliases.unwrap().optional(),
  provider: accountInput.shape.provider.unwrap().optional(),
  syncSinceDays: accountInput.shape.syncSinceDays.unwrap().optional(),
  enabled: accountInput.shape.enabled.unwrap().optional(),
  secret: z.string().optional(),
  clearAccountPassword: z.boolean().optional(),
  clearTotpSecret: z.boolean().optional(),
});

function normalizeAliases(
  list: z.infer<typeof sendAliasInput>[],
  primaryEmail: string,
): { ok: true; aliases: SendAlias[] } | { ok: false; error: string } {
  const primary = primaryEmail.toLowerCase();
  const seen = new Set<string>();
  const out: SendAlias[] = [];
  for (const item of list) {
    const email = item.email.trim().toLowerCase();
    if (email === primary) {
      return { ok: false, error: L(`发件别名不能与主邮箱相同：${email}`, `Sending alias cannot match the primary email: ${email}`) };
    }
    if (seen.has(email)) {
      return { ok: false, error: L(`发件别名重复：${email}`, `Duplicate sending alias: ${email}`) };
    }
    seen.add(email);
    const name = item.name?.trim();
    out.push(name ? { email, name } : { email });
  }
  return { ok: true, aliases: out };
}

/** 并发测试一批节点，并把结果写入内存健康缓存供代理组选节点 */
async function testProxiesBatch(rows: (typeof proxies.$inferSelect)[], target: string, concurrency = 8) {
  const results: Array<{ id: number; name: string; ok: boolean; ms?: number; error?: string; upstream?: string[] }> = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, rows.length) }, async () => {
    while (index < rows.length) {
      const p = rows[index++]!;
      const r = await testProxy(p, target);
      recordProxyHealth(p.id, r.ok, r.ok ? r.ms : undefined, r.ok ? undefined : r.error);
      // 子进程 stderr 可能比连接关闭晚几毫秒到达，稍等一下再读取诊断详情
      if (!r.ok) await new Promise((resolve) => setTimeout(resolve, 150));
      const upstream = r.ok ? undefined : nodeTunnelErrors(p.passwordEnc);
      results.push({
        id: p.id,
        name: p.name,
        ok: r.ok,
        ms: r.ok ? r.ms : undefined,
        error: r.ok ? undefined : r.error,
        ...(upstream?.length ? { upstream } : {}),
      });
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => a.id - b.id);
  return { total: results.length, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

function publicAccount(a: typeof accounts.$inferSelect, flags?: AccountVaultFlags) {
  const { secretEnc: _secret, ...rest } = a;
  return {
    ...rest,
    hasAccountPassword: flags?.hasAccountPassword ?? false,
    hasTotp: flags?.hasTotp ?? false,
    region: flags?.region ?? null,
    description: flags?.description ?? null,
  };
}

function badRequest(err: z.ZodError) {
  return { error: err.issues[0]?.message ?? L('参数错误', 'Invalid parameters') };
}

/** 凭证绑定失败的友好提示：明确指出该凭证属于哪个 Gmail */
async function credentialBindErrorMessage(err: unknown): Promise<string> {
  if (err instanceof CredentialBoundError) {
    const owner = await db.query.accounts.findFirst({
      where: eq(accounts.id, err.ownerAccountId),
      columns: { email: true },
    });
    if (owner) return `该凭证已绑定到 Gmail ${owner.email}，不能重复绑定到其他账号；请先到对应账号设置里清除凭证`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

export const adminRoutes = new Hono<AppEnv>()
  .use(requireSession())
  .get('/providers', (c) => c.json(providers))
  // 邮箱表单里「同步间隔：默认（N 分钟）」用
  .get('/sync-defaults', (c) => c.json({ pollIntervalSec: Math.round(config.pollIntervalMs / 1000) }))

  // 极简收件箱顶部公共说明（所有账号共用一条，与各账号卡片自己的备注互不影响）
  .get('/inbox-note', async (c) => {
    const row = await db.query.settings.findFirst({ where: eq(settings.key, 'minimal-inbox-note') });
    const raw = (row?.value as { text?: unknown } | null | undefined)?.text;
    return c.json({ text: typeof raw === 'string' ? raw : '' });
  })
  .put('/inbox-note', async (c) => {
    const body = z.object({ text: z.string().max(300) }).parse(await c.req.json().catch(() => ({})));
    const value = { text: body.text.trim() };
    await db
      .insert(settings)
      .values({ key: 'minimal-inbox-note', value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    return c.json(value);
  })

  // 发件人品牌图标，查不到时前端显示名字首字母。没有图标返回 204 而不是 404：
  // img 同样触发 onError 回退首字母，但浏览器控制台不会为每个没有图标的域名刷一条 404 红字
  .get('/icons/:domain', async (c) => {
    const domain = iconDomain(c.req.param('domain'));
    const headers = { 'content-security-policy': "default-src 'none'" };
    if (!domain) return c.body(null, 204, { ...headers, 'cache-control': 'private, max-age=604800' });
    try {
      const icon = await senderIcon(domain);
      if (!icon) return c.body(null, 204, { ...headers, 'cache-control': 'private, max-age=86400' });
      return c.body(new Uint8Array(icon.body), 200, { ...headers, 'content-type': icon.type, 'cache-control': 'private, max-age=604800' });
    } catch {
      return c.body(null, 502, { ...headers, 'cache-control': 'private, max-age=300' });
    }
  })

  .get('/accounts', async (c) => {
    const rows = await db.select().from(accounts).orderBy(...accountOrder(c.var.auth.userId));
    const flags = await getAccountVaultFlags(rows.map((r) => r.id));
    return c.json(rows.map((r) => publicAccount(r, flags.get(r.id))));
  })
  // 批量获取账号保险箱状态与实时 TOTP 验证码（仅限网页会话，禁止缓存）
  .get('/accounts/vault', async (c) => {
    const rows = await db.select({ id: accounts.id }).from(accounts).orderBy(...accountOrder(c.var.auth.userId));
    c.header('Cache-Control', 'no-store');
    return c.json(await getAllAccountVaultStatus(rows.map((r) => r.id)));
  })
  // 经账号绑定的代理检测出口地区（默认只补缺失/过期的，force 强制重测）
  .post('/accounts/geo/refresh', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { ids?: unknown; force?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is number => Number.isInteger(x) && (x as number) > 0) : undefined;
    const map = await detectAccountGeoBatch(ids, { force: body.force === true });
    return c.json({ accounts: Object.fromEntries([...map].map(([id, geo]) => [String(id), geo])) });
  })
  // 按需解密单个账号的网页登录密码（仅限网页会话，禁止缓存）
  .get('/accounts/:id/password', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true, vip: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    // VIP 账号密码不在网页展示，只允许带扩展标识的 VIP 登录扩展读取后自动填入谷歌登录页
    if (existing.vip && c.req.header('x-damail-vip-ext') !== '1') {
      return c.json({ error: L('VIP 账号密码不在平台展示，请使用 VIP 登录扩展自动登录', 'VIP passwords are hidden on the web; use the VIP login extension') }, 403);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ password: await getAccountPassword(id) });
  })
  // 查询 GPT 订阅账号绑定的 ChatGPT 额度（5 小时窗口 + 每周窗口），真实调用 ChatGPT 接口
  .get('/accounts/:id/chatgpt-usage', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true, gptSubscription: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    if (!existing.gptSubscription) {
      return c.json({ error: L('该账号未标记为 GPT 订阅账号，请先在设置里勾选', 'This account is not marked as a GPT subscription; enable it in account settings first') }, 400);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(await getChatGptUsage(id, { force: c.req.query('force') === '1' }));
  })
  // 绑定 / 更新账号的 ChatGPT 凭证（粘贴 Codex auth.json 全文或 access_token）
  .put('/accounts/:id/chatgpt-auth', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const parsed = z.object({ content: z.string().min(1).max(20_000), allowEmailMismatch: z.boolean().optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: L('请粘贴 Codex 的 auth.json 内容或 access_token', 'Paste the Codex auth.json content or an access_token') }, 400);
    }
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true, email: true, gptSubscription: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    if (!existing.gptSubscription) {
      return c.json({ error: L('该账号未标记为 GPT 订阅账号，请先在设置里勾选', 'This account is not marked as a GPT subscription; enable it in account settings first') }, 400);
    }
    let auth;
    try {
      auth = parseChatGptAuthInput(parsed.data.content);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
    if (auth.email && !parsed.data.allowEmailMismatch && auth.email.trim().toLowerCase() !== existing.email.trim().toLowerCase()) {
      return c.json(
        { error: `凭证属于 ${auth.email}，与当前绑定的 Gmail ${existing.email} 不一致，请粘贴该 Gmail 对应的 Codex 凭证；确认要继续绑定请勾选「仍要绑定」`, emailMismatch: true },
        400,
      );
    }
    try {
      await saveChatGptAuth(id, { ...auth, boundEmail: existing.email });
    } catch (err) {
      return c.json({ error: await credentialBindErrorMessage(err) }, 400);
    }
    clearChatGptUsageCache(id);
    c.header('Cache-Control', 'no-store');
    return c.json(await getChatGptUsage(id, { force: true }));
  })
  // 清除账号绑定的 ChatGPT 凭证
  .delete('/accounts/:id/chatgpt-auth', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    await saveChatGptAuth(id, null);
    clearChatGptUsageCache(id);
    return c.json({ ok: true });
  })
  // 查询 Muse 订阅账号的真实额度（hatch-api.meta.ai/hatch/subscription）
  .get('/accounts/:id/muse-usage', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true, museSubscription: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    if (!existing.museSubscription) {
      return c.json({ error: L('该账号未标记为 Muse 订阅账号，请先在设置里勾选', 'This account is not marked as a Muse subscription; enable it in account settings first') }, 400);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(await getMuseUsage(id, { force: c.req.query('force') === '1' }));
  })
  // 同步本机 Muse 客户端令牌（裸 abraToken 或 native_credentials_v1 快照 JSON）
  .put('/accounts/:id/muse-auth', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    const parsed = z.object({ content: z.string().min(1).max(100_000), allowEmailMismatch: z.boolean().optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: L('请粘贴 abraToken 或本机凭据快照', 'Paste the abraToken or local credential snapshot') }, 400);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true, email: true, museSubscription: true } });
    if (!existing) return c.json({ error: 'not found' }, 404);
    if (!existing.museSubscription) {
      return c.json({ error: L('该账号未标记为 Muse 订阅账号，请先在设置里勾选', 'This account is not marked as a Muse subscription; enable it in account settings first') }, 400);
    }
    let auth;
    try {
      auth = parseMuseAuthInput(parsed.data.content);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
    if (auth.email && !parsed.data.allowEmailMismatch && auth.email.trim().toLowerCase() !== existing.email.trim().toLowerCase()) {
      return c.json(
        { error: `令牌属于 ${auth.email}，与当前绑定的 Gmail ${existing.email} 不一致，请粘贴该 Gmail 对应的 Muse 令牌；确认要继续绑定请勾选「仍要绑定」`, emailMismatch: true },
        400,
      );
    }
    try {
      await saveMuseAuth(id, { ...auth, boundEmail: existing.email });
    } catch (err) {
      return c.json({ error: await credentialBindErrorMessage(err) }, 400);
    }
    clearMuseUsageCache(id);
    c.header('Cache-Control', 'no-store');
    return c.json(await getMuseUsage(id, { force: true }));
  })
  .delete('/accounts/:id/muse-auth', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'not found' }, 404);
    await saveMuseAuth(id, null);
    clearMuseUsageCache(id);
    return c.json({ ok: true });
  })
  .put('/accounts/order', async (c) => {
    const parsed = z.object({ ids: z.array(z.number().int().positive()) }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const { ids } = parsed.data;
    if (new Set(ids).size !== ids.length) return c.json({ error: L('邮箱不能重复', 'Duplicate mail accounts') }, 400);
    if (!(await saveAccountOrder(c.var.auth.userId, ids))) {
      return c.json({ error: L('邮箱列表已变更，请重新排序', 'The account list has changed. Please reorder it again.') }, 409);
    }
    return c.json({ ok: true });
  })
  .post('/accounts/test', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // 编辑已有账户时可以不重新输入密码
    let creds: Credentials | undefined = body.secret ? { password: String(body.secret) } : undefined;
    if (!creds && body.id) {
      const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, Number(body.id)) });
      // Graph 账户没有 IMAP/SMTP，直接列文件夹试一下（代理按表单里当前选的）
      if (existing?.protocol === 'graph') {
        try {
          const page = await graphJson<{ value: Array<{ displayName: string }> }>(
            { ...existing, proxyId: Number(body.proxyId) || null, proxyGroupId: Number(body.proxyGroupId) || null },
            '/me/mailFolders?$select=displayName&$top=100',
          );
          return c.json({ ok: true, graph: true, folders: page.value.map((f) => ({ path: f.displayName })), idle: false, condstore: false });
        } catch (err) {
          return c.json({ ok: false, error: describeGraphError(err) });
        }
      }
      if (existing) {
        try {
          creds = await accountCredentials(existing);
        } catch (err) {
          return c.json({ ok: false, error: errorMessage(err) });
        }
      }
    }
    if (!body.imapHost || !body.username || !creds)
      return c.json({ ok: false, error: L('请填写服务器、用户名和授权码', 'Enter the server, username and authorization code') }, 400);
    const proxy = await accountProxyUrl({ proxyId: Number(body.proxyId) || null, proxyGroupId: Number(body.proxyGroupId) || null }).catch(() => null);
    if (proxy === null) return c.json({ ok: false, error: L('代理启动失败，请检查节点配置', 'Proxy startup failed. Check the node configuration') });
    const result = await testImapConnection({
      host: String(body.imapHost),
      port: Number(body.imapPort ?? 993),
      secure: body.imapSecure !== false,
      username: String(body.username),
      ...creds,
      proxy,
    });
    if (!result.ok || !body.smtpHost) return c.json(result);
    const smtp = await testSmtpConnection({
      host: String(body.smtpHost),
      port: Number(body.smtpPort ?? 465),
      secure: body.smtpSecure !== false,
      username: String(body.username),
      ...creds,
      proxy,
    });
    return c.json({ ...result, smtp });
  })
  .post('/accounts', async (c) => {
    const parsed = accountInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const { secret, aliases, accountPassword, totpSecret, region, description, ...data } = parsed.data;
    const primaryEmail = data.email.toLowerCase();
    const normalized = normalizeAliases(aliases, primaryEmail);
    if (!normalized.ok) return c.json({ error: normalized.error }, 400);
    if (totpSecret?.trim()) {
      try {
        parseTotpInput(totpSecret);
      } catch (err) {
        return c.json({ error: errorMessage(err) }, 400);
      }
    }
    const [row] = await db
      .insert(accounts)
      .values({ ...data, email: primaryEmail, aliases: normalized.aliases, secretEnc: encryptSecret(secret) })
      .returning();
    let flags: AccountVaultFlags = { hasAccountPassword: false, hasTotp: false, region: null, description: null };
    if (accountPassword || totpSecret?.trim() || region?.trim() || description?.trim()) {
      flags = await saveAccountVault(row!.id, { accountPassword, totpSecret, region, description });
    }
    if (row!.enabled) syncEngine.startAccount(row!.id);
    if (row!.proxyId || row!.proxyGroupId) void detectAccountGeo(row!.id).catch(() => {});
    return c.json(publicAccount(row!, flags), 201);
  })
  .patch('/accounts/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const parsed = accountUpdate.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id) });
    if (!existing) return c.json({ error: 'not found' }, 404);
    const { secret, aliases, accountPassword, clearAccountPassword, totpSecret, clearTotpSecret, region, description, ...data } = parsed.data;
    if (!clearTotpSecret && totpSecret?.trim()) {
      try {
        parseTotpInput(totpSecret);
      } catch (err) {
        return c.json({ error: errorMessage(err) }, 400);
      }
    }
    const patch: Partial<typeof accounts.$inferInsert> = { ...data };
    const effectiveEmail = (data.email ?? existing.email).toLowerCase();
    if (data.email) patch.email = effectiveEmail;
    if (aliases !== undefined) {
      const normalized = normalizeAliases(aliases, effectiveEmail);
      if (!normalized.ok) return c.json({ error: normalized.error }, 400);
      patch.aliases = normalized.aliases;
    } else if (data.email && existing.aliases.some((a) => a.email.toLowerCase() === effectiveEmail)) {
      patch.aliases = existing.aliases.filter((a) => a.email.toLowerCase() !== effectiveEmail);
    }
    // 填了新密码就改回密码认证和 IMAP 收信（OAuth 账户重新授权走 /api/oauth）
    if (secret) Object.assign(patch, { secretEnc: encryptSecret(secret), authType: 'password', protocol: 'imap' });

    const hasAccountChanges = Object.keys(patch).length > 0;
    let row = existing;
    if (hasAccountChanges) {
      const backfill =
        data.syncSinceDays !== undefined && existing.syncSinceDays !== 0 &&
        (data.syncSinceDays === 0 || data.syncSinceDays > existing.syncSinceDays);
      // 等正在运行的同步退出，避免它覆盖重置后的进度。
      if (backfill) await syncEngine.stopAccount(id);
      row = await db.transaction(async (tx) => {
        const [updated] = await tx.update(accounts).set(patch).where(eq(accounts.id, id)).returning();
        // Graph 的 lastUid 是本地 UID 分配计数器（nextUid），归零会让新导入的历史邮件撞上已有 UID，只能清 delta 游标。
        if (backfill) {
          const reset = updated!.protocol === 'graph' ? { deltaLink: null } : { lastUid: 0, highestModseq: null, deltaLink: null };
          await tx.update(folders).set(reset).where(eq(folders.accountId, id));
        }
        return updated!;
      }).catch((err) => {
        if (backfill && existing.enabled) syncEngine.startAccount(id);
        throw err;
      });
      const proxyChanged = proxySelectionChanged(existing, row);
      if (proxyChanged) await closeImapWriter(id);
      if (row.enabled) await syncEngine.restartAccount(id);
      else await syncEngine.stopAccount(id);
      // 换了代理或代理组（或清空）后重新检测出口地区
      if (proxyChanged) void detectAccountGeo(id, { force: true }).catch(() => {});
    }

    const hasVaultChanges = Boolean(
      accountPassword || clearAccountPassword || totpSecret?.trim() || clearTotpSecret || region !== undefined || description !== undefined,
    );
    const flags = hasVaultChanges
      ? await saveAccountVault(id, { accountPassword, clearAccountPassword, totpSecret, clearTotpSecret, region, description })
      : (await getAccountVaultFlags([id])).get(id);
    return c.json(publicAccount(row, flags));
  })
  // 签名单独保存：不需要重启同步
  .put('/accounts/:id/signature', async (c) => {
    const id = Number(c.req.param('id'));
    const parsed = z.object({ signatureHtml: z.string().max(2_000_000).nullable() }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const html = parsed.data.signatureHtml?.trim() || null;
    const [row] = await db.update(accounts).set({ signatureHtml: html }).where(eq(accounts.id, id)).returning();
    if (!row) return c.json({ error: 'not found' }, 404);
    const flags = (await getAccountVaultFlags([id])).get(id);
    return c.json(publicAccount(row, flags));
  })
  .delete('/accounts/:id', async (c) => {
    const id = Number(c.req.param('id'));
    await syncEngine.stopAccount(id);
    await db.delete(accounts).where(eq(accounts.id, id));
    await deleteAccountVault(id);
    await deleteAccountGeo(id);
    // 邮件记录随邮箱级联删除，原始邮件文件也一起删掉
    await removeAccountRaw(id).catch((err) => console.warn(`[raw] 删除邮箱 ${id} 的原始邮件失败`, err));
    return c.json({ ok: true });
  })
  .post('/accounts/sync', async (c) => {
    if (!config.syncEnabled) {
      return c.json({ error: L('同步已关闭（SYNC_ENABLED=false）', 'Sync is disabled (SYNC_ENABLED=false)') }, 409);
    }
    if (c.req.query('wait') === '1') {
      const kind = c.req.query('scope') === 'inbox' ? 'inbox' : 'all';
      const rawWait = Number(c.req.query('waitMs'));
      const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(Math.max(Math.round(rawWait), 500), 15_000) : 8_000;
      const { count, synced } = await syncEngine.syncAllWait({ kind, waitMs });
      return c.json({ ok: true, count, synced });
    }
    const { count } = await syncEngine.syncAll();
    return c.json({ ok: true, count });
  })
  .post('/accounts/:id/sync', async (c) => {
    if (!config.syncEnabled) {
      return c.json({ error: L('同步已关闭（SYNC_ENABLED=false）', 'Sync is disabled (SYNC_ENABLED=false)') }, 409);
    }
    const id = Number(c.req.param('id'));
    if (c.req.query('wait') === '1') {
      const kind = c.req.query('scope') === 'inbox' ? 'inbox' : 'all';
      const rawWait = Number(c.req.query('waitMs'));
      const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(Math.max(Math.round(rawWait), 500), 15_000) : 8_000;
      const synced = await syncEngine.syncNowWait(id, { kind, waitMs });
      return c.json({ ok: true, synced });
    }
    syncEngine.syncNow(id);
    return c.json({ ok: true });
  })
  // 一次开启该邮箱的全部文件夹
  .post('/accounts/:id/folders/enable-all', async (c) => {
    const id = Number(c.req.param('id'));
    const account = await db.query.accounts.findFirst({ where: eq(accounts.id, id), columns: { id: true } });
    if (!account) return c.json({ error: 'not found' }, 404);
    const enabled = await enableAllFolders(db, id);
    if (enabled) syncEngine.syncNow(id);
    return c.json({ enabled });
  })
  // 自动同步所有文件夹：打开时开启已有的文件夹，以后新发现的也自动开启；关闭时不改动已有的文件夹
  .put('/accounts/:id/auto-sync-folders', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const auto = body.data.enabled;
    const enabled = await db.transaction(async (tx) => {
      const [row] = await tx.update(accounts).set({ autoSyncFolders: auto }).where(eq(accounts.id, id)).returning({ id: accounts.id });
      if (!row) return null;
      return auto ? enableAllFolders(tx, id) : 0;
    });
    if (enabled === null) return c.json({ error: 'not found' }, 404);
    // 顺便刷新文件夹列表，刚在服务器上新建的不用等下一轮
    if (auto) syncEngine.syncNow(id);
    return c.json({ autoSyncFolders: auto, enabled });
  })
  .patch('/folders/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z
      .object({ syncEnabled: z.boolean().optional(), syncArchived: z.boolean().optional() })
      .refine((b) => b.syncEnabled !== undefined || b.syncArchived !== undefined, { error: () => L('参数错误', 'Invalid parameters') })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const { syncEnabled, syncArchived } = body.data;
    if (syncArchived) {
      const folder = await db.query.folders.findFirst({ where: eq(folders.id, id), columns: { path: true, specialUse: true } });
      if (folder && !isGmailAllMail(folder)) return c.json({ error: L('只有 Gmail 的「所有邮件」可以只同步已归档的邮件', "Only Gmail's All Mail can sync archived mail alone") }, 400);
    }
    // 不返回整行：uidValidity / highestModseq 是 BigInt，JSON 序列化不了
    const [row] = await db
      .update(folders)
      .set({ syncEnabled, syncArchived })
      .where(eq(folders.id, id))
      .returning({ id: folders.id, accountId: folders.accountId, syncEnabled: folders.syncEnabled, syncArchived: folders.syncArchived });
    if (!row) return c.json({ error: 'not found' }, 404);
    if (syncEnabled || syncArchived) syncEngine.syncNow(row.accountId);
    return c.json(row);
  })

  .get('/proxies', async (c) => c.json(await listProxies()))
  .post('/proxies/import', async (c) => {
    const body = z
      .object({
        subscription: z.string().trim().min(1).max(1024 * 1024),
        groupId: z.number().int().positive().nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: L('请填写订阅地址或节点内容', 'Enter a subscription URL or node list') }, 400);
    const groupId = body.data.groupId ?? null;
    if (groupId) {
      const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, groupId), columns: { id: true } });
      if (!group) return c.json({ error: L('目标分组不存在', 'Target group does not exist') }, 400);
    }
    let parsed: ReturnType<typeof parseNodeInput>;
    try {
      parsed = parseNodeInput(await readSubscription(body.data.subscription));
    } catch {
      return c.json({ error: L('无法读取订阅，请检查地址或内容格式', 'Could not read the subscription. Check the URL or format') }, 400);
    }
    const real = filterRealNodes(parsed.nodes);
    if (!real.nodes.length) return c.json({ error: L('没有找到支持的节点', 'No supported nodes found') }, 400);
    const added = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('damail:proxy-import'))`);
      const existing = await tx.select().from(proxies);
      const identity = (p: { name: string; protocol: string; host: string; port: number; username: string | null; passwordEnc: string | null }) =>
        JSON.stringify([p.name, p.protocol, p.host, p.port, p.username, p.passwordEnc && decryptSecret(p.passwordEnc)]);
      const known = new Set(existing.map(identity));
      const rows = real.nodes.filter((p) => {
        const key = identity(p);
        if (known.has(key)) return false;
        known.add(key);
        return true;
      });
      if (rows.length) await tx.insert(proxies).values(rows.map((r) => ({ ...r, groupId })));
      return rows.length;
    });
    return c.json({ added, duplicates: real.nodes.length - added, skipped: parsed.skipped, filtered: real.filtered });
  })

  // 订阅管理与刷新：保存订阅 URL + 绑定分组，刷新时更新已有、补齐新增、清理本订阅过期节点，不误删手动节点
  .get('/proxy-subscriptions', async (c) => c.json(await listSubscriptions()))
  .post('/proxy-subscriptions', async (c) => {
    const body = z
      .object({
        url: z.string().trim().max(2048).regex(/^https?:\/\/\S+$/i),
        name: z.string().trim().min(1).max(100).optional(),
        groupId: z.number().int().positive().nullable().optional(),
        pruneGroup: z.boolean().default(false),
        autoRefreshMin: z.number().int().min(30).max(10080).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const { url, name, groupId, pruneGroup, autoRefreshMin } = body.data;
    if (groupId) {
      const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, groupId), columns: { id: true } });
      if (!group) return c.json({ error: L('目标分组不存在', 'Target group does not exist') }, 400);
    }
    let defaultName = name;
    if (!defaultName) {
      try { defaultName = new URL(url).hostname; } catch { defaultName = url.slice(0, 60); }
    }
    const existingSub = await db.query.proxySubscriptions.findFirst({ where: eq(proxySubscriptions.url, url) });
    const [saved] = existingSub
      ? await db
          .update(proxySubscriptions)
          .set({
            ...(name !== undefined || !existingSub.name ? { name: name ?? defaultName! } : {}),
            ...(groupId !== undefined ? { groupId } : {}),
            ...(autoRefreshMin !== undefined ? { autoRefreshMin } : {}),
          })
          .where(eq(proxySubscriptions.id, existingSub.id))
          .returning()
      : await db.insert(proxySubscriptions).values({ url, name: defaultName!, groupId: groupId ?? null, autoRefreshMin: autoRefreshMin === undefined ? 360 : autoRefreshMin }).returning();
    try {
      const result = await refreshSubscriptionRecord(saved!, pruneGroup);
      return c.json({ subscription: saved, result, refreshed: true }, existingSub ? 200 : 201);
    } catch (err) {
      if (err instanceof SubscriptionRefreshInProgress) {
        return c.json({ error: L('该订阅正在刷新中，请稍候', 'This subscription is currently refreshing') }, 409);
      }
      if (!existingSub) await db.delete(proxySubscriptions).where(eq(proxySubscriptions.id, saved!.id));
      console.warn('[proxy-subscriptions] save+refresh failed:', err instanceof Error ? err.message : err);
      return c.json({ error: L('订阅刷新失败：无法下载或未解析到有效节点', 'Subscription refresh failed: could not download or no valid nodes found') }, 400);
    }
  })
  .patch('/proxy-subscriptions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const prev = await db.query.proxySubscriptions.findFirst({ where: eq(proxySubscriptions.id, id) });
    if (!prev) return c.json({ error: 'not found' }, 404);
    const body = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        groupId: z.number().int().positive().nullable().optional(),
        autoRefreshMin: z.number().int().min(30).max(10080).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const { name, groupId, autoRefreshMin } = body.data;
    if (groupId) {
      const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, groupId), columns: { id: true } });
      if (!group) return c.json({ error: L('目标分组不存在', 'Target group does not exist') }, 400);
    }
    const [row] = await db
      .update(proxySubscriptions)
      .set({
        ...(name !== undefined ? { name } : {}),
        ...(groupId !== undefined ? { groupId } : {}),
        ...(autoRefreshMin !== undefined ? { autoRefreshMin } : {}),
      })
      .where(eq(proxySubscriptions.id, id))
      .returning();
    // 换绑分组时把该订阅名下的节点一起带过去（解绑 groupId=null 时不动节点当前分组）
    if (groupId !== undefined && groupId !== null && groupId !== prev.groupId) {
      await db.update(proxies).set({ groupId }).where(eq(proxies.subscriptionId, id));
    }
    return c.json(row);
  })
  .delete('/proxy-subscriptions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const prev = await db.query.proxySubscriptions.findFirst({ where: eq(proxySubscriptions.id, id) });
    if (!prev) return c.json({ error: 'not found' }, 404);
    const deleteNodes = c.req.query('deleteNodes') === '1' || c.req.query('deleteNodes') === 'true';
    if (deleteNodes) {
      const owned = await db.select().from(proxies).where(eq(proxies.subscriptionId, id));
      await db.delete(proxies).where(eq(proxies.subscriptionId, id));
      for (const row of owned) releaseProxy(row);
    }
    // 不删节点时，外键 ON DELETE SET NULL 自动把节点的 subscription_id 置空（变成手动节点保留）
    await db.delete(proxySubscriptions).where(eq(proxySubscriptions.id, id));
    return c.json({ ok: true, deleteNodes });
  })
  .post('/proxy-subscriptions/:id/refresh', async (c) => {
    const id = Number(c.req.param('id'));
    const prev = await db.query.proxySubscriptions.findFirst({ where: eq(proxySubscriptions.id, id) });
    if (!prev) return c.json({ error: 'not found' }, 404);
    const body = z.object({ pruneGroup: z.boolean().default(false) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    if (prev.groupId) {
      const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, prev.groupId), columns: { id: true } });
      if (!group) return c.json({ error: L('绑定的目标分组已不存在，请先修改订阅分组', 'Bound target group no longer exists; update subscription group first') }, 400);
    }
    try {
      const result = await refreshSubscriptionRecord(prev, body.data.pruneGroup);
      const [updated] = await db.select().from(proxySubscriptions).where(eq(proxySubscriptions.id, id));
      return c.json({ subscription: updated, result });
    } catch (err) {
      if (err instanceof SubscriptionRefreshInProgress) {
        return c.json({ error: L('该订阅正在刷新中，请稍候', 'This subscription is currently refreshing') }, 409);
      }
      console.warn('[proxy-subscriptions] refresh failed:', err instanceof Error ? err.message : err);
      return c.json({ error: L('刷新失败：订阅下载失败或未解析到有效节点（原有节点未改动）', 'Refresh failed: download failed or no valid nodes found (existing nodes unchanged)') }, 400);
    }
  })
  .post('/proxies', async (c) => {
    const parsed = proxyInput.extend({ groupId: z.number().int().positive().nullable().optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const { groupId, ...basic } = parsed.data;
    const [row] = await db.insert(proxies).values({ ...proxyValues(basic), ...(groupId ? { groupId } : {}) }).returning();
    return c.json(publicProxy(row!), 201);
  })
  .patch('/proxies/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const prev = await db.query.proxies.findFirst({ where: eq(proxies.id, id) });
    if (!prev) return c.json({ error: 'not found' }, 404);
    const body = await c.req.json().catch(() => ({}));
    if (isNode(prev)) {
      const nodeBody = z
        .object({
          name: z.string().trim().min(1).max(100).optional(),
          node: z.string().trim().min(1).max(1024 * 1024).optional(),
          groupId: z.number().int().positive().nullable().optional(),
        })
        .strict()
        .safeParse(body);
      if (!nodeBody.success) return c.json(badRequest(nodeBody.error), 400);
      const set: Partial<typeof proxies.$inferInsert> = {};
      if (nodeBody.data.name) set.name = nodeBody.data.name;
      if (nodeBody.data.groupId !== undefined) set.groupId = nodeBody.data.groupId;
      if (nodeBody.data.node) {
        let parsed: ReturnType<typeof parseNodeInput>;
        try {
          parsed = parseNodeInput(nodeBody.data.node);
        } catch {
          return c.json({ error: L('节点配置格式不对，请检查 JSON 或分享链接', 'Invalid node configuration; check the JSON or share link') }, 400);
        }
        const first = parsed.nodes[0];
        if (!first) return c.json({ error: L('没有找到支持的节点', 'No supported nodes found') }, 400);
        set.protocol = first.protocol;
        set.host = first.host;
        set.port = first.port;
        set.passwordEnc = first.passwordEnc;
        if (!set.name) set.name = first.name;
      }
      if (!Object.keys(set).length) return c.json(publicProxy(prev));
      const nodeConfigChanged = Boolean(nodeBody.data.node);
      const [updated] = await db.update(proxies).set(set).where(eq(proxies.id, id)).returning();
      // 只改分组或名称不影响节点连接，无需重启使用中的邮箱或重启内核
      if (nodeConfigChanged) {
        releaseProxy(prev);
        for (const a of await accountsUsingProxy(id)) {
          await closeImapWriter(a.id);
          if (a.enabled) await syncEngine.restartAccount(a.id);
          void detectAccountGeo(a.id, { force: true }).catch(() => {});
        }
      }
      return c.json(publicProxy(updated!));
    }
    const parsed = proxyInput.extend({ groupId: z.number().int().positive().nullable().optional() }).safeParse(body);
    if (!parsed.success) return c.json(badRequest(parsed.error), 400);
    const { groupId, ...basic } = parsed.data;
    const [row] = await db
      .update(proxies)
      .set({ ...proxyValues(basic, prev), ...(groupId !== undefined ? { groupId } : {}) })
      .where(eq(proxies.id, id))
      .returning();
    // 用这个代理的邮箱换新地址重连
    releaseProxy(prev);
    for (const a of await accountsUsingProxy(id)) {
      await closeImapWriter(a.id);
      if (a.enabled) await syncEngine.restartAccount(a.id);
      void detectAccountGeo(a.id, { force: true }).catch(() => {});
    }
    return c.json(publicProxy(row!));
  })
  .delete('/proxies/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const using = await accountsUsingProxy(id);
    // 外键 ON DELETE SET NULL：删掉后这些邮箱改为直连
    const [deleted] = await db.delete(proxies).where(eq(proxies.id, id)).returning();
    if (deleted) releaseProxy(deleted);
    for (const a of using) {
      await closeImapWriter(a.id);
      if (a.enabled) await syncEngine.restartAccount(a.id);
      void detectAccountGeo(a.id, { force: true }).catch(() => {});
    }
    return c.json({ ok: true });
  })
  // 批量删除节点：一次事务删除并停掉对应 mihomo 隧道；直连绑定这些节点的邮箱在提交后统一重启一次
  .post('/proxies/batch-delete', async (c) => {
    const body = z
      .object({ ids: z.array(z.number().int().positive()).max(1000) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success || !body.data.ids.length) return c.json({ error: L('请选择要删除的节点', 'Select nodes to delete') }, 400);
    const ids = [...new Set(body.data.ids)];
    const { deletedRows, restartIds } = await db.transaction(async (tx) => {
      const rows = await tx.select().from(proxies).where(inArray(proxies.id, ids));
      // 删除前查出直连绑定这些节点的账号（删除时外键 ON DELETE SET NULL 会把 proxy_id 置空）
      const direct = rows.length
        ? await tx.select({ id: accounts.id, enabled: accounts.enabled }).from(accounts).where(inArray(accounts.proxyId, ids))
        : [];
      if (rows.length) await tx.delete(proxies).where(inArray(proxies.id, ids));
      return { deletedRows: rows, restartIds: [...new Set(direct.filter((a) => a.enabled).map((a) => a.id))] };
    });
    for (const row of deletedRows) releaseProxy(row);
    for (const accountId of restartIds) {
      await closeImapWriter(accountId);
      await syncEngine.restartAccount(accountId);
      void detectAccountGeo(accountId, { force: true }).catch(() => {});
    }
    return c.json({ ok: true, deleted: deletedRows.length });
  })
  // 批量调整节点分组：groupId 为 null 表示移出分组（变为未分组）
  .post('/proxies/batch-group', async (c) => {
    const body = z
      .object({
        ids: z.array(z.number().int().positive()).max(1000),
        groupId: z.number().int().positive().nullable(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success || !body.data.ids.length) return c.json({ error: L('请选择节点', 'Select nodes') }, 400);
    const ids = [...new Set(body.data.ids)];
    if (body.data.groupId !== null) {
      const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, body.data.groupId), columns: { id: true } });
      if (!group) return c.json({ error: L('目标分组不存在', 'Target group does not exist') }, 400);
    }
    const rows = await db.update(proxies).set({ groupId: body.data.groupId }).where(inArray(proxies.id, ids)).returning({ id: proxies.id });
    return c.json({ ok: true, updated: rows.length });
  })
  // 测试已保存的代理（id）或表单里还没保存的配置；编辑时密码留空就用已保存的
  .post('/proxies/test', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const target = typeof body.target === 'string' && body.target ? body.target : 'imap.gmail.com:993';
    const id = Number(body.id) || null;
    const prev = id ? await db.query.proxies.findFirst({ where: eq(proxies.id, id) }) : undefined;
    let proxy;
    if (body.host) {
      if (prev && isNode(prev)) return c.json({ ok: false, error: L('请测试已保存的节点', 'Test the saved node') });
      const parsed = proxyInput.safeParse(body);
      if (!parsed.success) return c.json({ ok: false, error: badRequest(parsed.error).error });
      proxy = proxyValues(parsed.data, prev);
    } else if (prev) proxy = prev;
    else return c.json({ ok: false, error: L('代理不存在', 'Proxy not found') });
    const result = await testProxy(proxy, target);
    if (id && !body.host) recordProxyHealth(id, result.ok, result.ok ? result.ms : undefined, result.ok ? undefined : result.error);
    return c.json(result);
  })
  // 批量测试节点：结果写入内存健康缓存，供代理组自动选节点使用
  .post('/proxies/test-batch', async (c) => {
    const body = z
      .object({
        ids: z.array(z.number().int().positive()).max(60).optional(),
        target: z.string().trim().min(1).max(255).optional(),
        groupId: z.number().int().positive().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const target = body.data.target || 'imap.gmail.com:993';
    const rows = body.data.ids?.length
      ? await db.select().from(proxies).where(sql`"proxies"."id" IN (${sql.join(body.data.ids.map((id) => sql`${id}`), sql`, `)})`)
      : body.data.groupId
        ? await db.select().from(proxies).where(eq(proxies.groupId, body.data.groupId))
        : await db.select().from(proxies).limit(60);
    return c.json(await testProxiesBatch(rows, target));
  })

  .get('/proxy-groups', async (c) => c.json({ groups: await listProxyGroups(), health: getProxyHealthMap() }))
  .post('/proxy-groups', async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const [row] = await db.insert(proxyGroups).values({ name: body.data.name }).returning();
    return c.json(row!, 201);
  })
  .patch('/proxy-groups/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const [row] = await db.update(proxyGroups).set({ name: body.data.name }).where(eq(proxyGroups.id, id)).returning();
    if (!row) return c.json({ error: 'not found' }, 404);
    return c.json(row);
  })
  .delete('/proxy-groups/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const affected = await db.select({ id: accounts.id, enabled: accounts.enabled }).from(accounts).where(eq(accounts.proxyGroupId, id));
    const [deleted] = await db.delete(proxyGroups).where(eq(proxyGroups.id, id)).returning();
    if (!deleted) return c.json({ error: 'not found' }, 404);
    for (const a of affected) {
      await closeImapWriter(a.id);
      if (a.enabled) await syncEngine.restartAccount(a.id);
      void detectAccountGeo(a.id, { force: true }).catch(() => {});
    }
    return c.json({ ok: true });
  })
  .post('/proxy-groups/:id/members', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z
      .object({
        proxyIds: z.array(z.number().int().positive()).max(500),
        mode: z.enum(['add', 'set', 'remove']).default('add'),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const group = await db.query.proxyGroups.findFirst({ where: eq(proxyGroups.id, id) });
    if (!group) return c.json({ error: 'not found' }, 404);
    const ids = body.data.proxyIds;
    if (!ids.length) {
      if (body.data.mode === 'set') await db.update(proxies).set({ groupId: null }).where(eq(proxies.groupId, id));
      return c.json({ ok: true, updated: body.data.mode === 'set' ? null : 0 });
    }
    const inIds = sql`"proxies"."id" IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`;
    if (body.data.mode === 'set') {
      await db.update(proxies).set({ groupId: null }).where(eq(proxies.groupId, id));
    }
    const groupId = body.data.mode === 'remove' ? null : id;
    const rows = await db
      .update(proxies)
      .set({ groupId })
      .where(body.data.mode === 'remove' || body.data.mode === 'add' ? inIds : sql`${inIds} OR "proxies"."group_id" = ${id}`)
      .returning({ id: proxies.id });
    return c.json({ ok: true, updated: rows.length });
  })
  .post('/proxy-groups/:id/test', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z.object({ target: z.string().trim().min(1).max(255).optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const rows = await db.select().from(proxies).where(eq(proxies.groupId, id)).limit(60);
    return c.json(await testProxiesBatch(rows, body.data.target || 'imap.gmail.com:993'));
  })

  .get('/mcp-tools', async (c) => c.json(await toolCatalog()))
  .get('/api-keys', async (c) => {
    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        scopes: apiKeys.scopes,
        accountIds: apiKeys.accountIds,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
        copyable: sql<boolean>`${apiKeys.keyEnc} is not null`,
      })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, c.var.auth.userId), isNull(apiKeys.revokedAt)))
      .orderBy(desc(apiKeys.id));
    return c.json(rows);
  })
  // 列表不带密钥，复制时单独取
  .get('/api-keys/:id/secret', async (c) => {
    const [row] = await db
      .select({ keyEnc: apiKeys.keyEnc })
      .from(apiKeys)
      .where(and(eq(apiKeys.id, Number(c.req.param('id'))), eq(apiKeys.userId, c.var.auth.userId), isNull(apiKeys.revokedAt)));
    if (!row) return c.json({ error: L('密钥不存在', 'Key not found') }, 404);
    if (!row.keyEnc)
      return c.json({ error: L('创建时没有保存完整密钥，需要重新创建', 'The full key was not saved when it was created; create a new one') }, 404);
    return c.json({ key: decryptSecret(row.keyEnc) });
  })
  .post('/api-keys', async (c) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(100),
        // read 总是包含；organize 整理邮件，draft 写草稿并提交审批，send 免审批直接发送，automation 管理自动化规则
        scopes: z.array(z.enum(API_SCOPES)).default(['read']),
        accountIds: z.array(z.number().int()).nullish(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json(badRequest(body.error), 400);
    const key = generateApiKey();
    const [row] = await db
      .insert(apiKeys)
      .values({
        userId: c.var.auth.userId,
        name: body.data.name,
        prefix: key.slice(0, 10),
        keyHash: sha256(key),
        keyEnc: encryptSecret(key),
        scopes: [...new Set(['read', ...body.data.scopes])],
        accountIds: body.data.accountIds?.length ? body.data.accountIds : null,
      })
      .returning();
    return c.json({ id: row!.id, name: row!.name, key }, 201);
  })
  // 轮转：名称、权限和账户范围不变，换一个新密钥，旧的立即失效
  .post('/api-keys/:id/rotate', async (c) => {
    const key = generateApiKey();
    const [row] = await db
      .update(apiKeys)
      .set({ prefix: key.slice(0, 10), keyHash: sha256(key), keyEnc: encryptSecret(key), lastUsedAt: null })
      .where(and(eq(apiKeys.id, Number(c.req.param('id'))), eq(apiKeys.userId, c.var.auth.userId), isNull(apiKeys.revokedAt)))
      .returning();
    if (!row) return c.json({ error: L('密钥不存在', 'Key not found') }, 404);
    return c.json({ id: row.id, name: row.name, key });
  })
  .delete('/api-keys/:id', async (c) => {
    await db
      .update(apiKeys)
      .set({ revokedAt: new Date(), keyEnc: null })
      .where(and(eq(apiKeys.id, Number(c.req.param('id'))), eq(apiKeys.userId, c.var.auth.userId)));
    return c.json({ ok: true });
  });
