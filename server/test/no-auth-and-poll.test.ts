/**
 * 免登录模式（DAMAIL_NO_AUTH）与秒级同步间隔（最短 5 秒）回归测试。
 * 验证网页免登录放行、MCP / OAuth / 无凭证 REST API 隔离、空库创建管理员流程以及开关关闭后立即失效。
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { Browser, PASSWORD, setup, startAuthorize, type Env } from './helpers.js';

let env: Env;
let savedNoAuth: boolean;
before(async () => {
  env = await setup({ DAMAIL_NO_AUTH: 'true' });
  const { config } = await import('../src/config.js');
  savedNoAuth = config.noAuth;
  config.noAuth = true;
});
after(async () => {
  const { config } = await import('../src/config.js');
  config.noAuth = savedNoAuth;
  await env?.close();
});

const webPost = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json', origin: env.base, 'x-damail': '1' },
  body: JSON.stringify(body),
});

describe('DAMAIL_NO_AUTH=true', () => {
  test('GET /api/auth/status 自动以管理员身份签发免登录会话，网页 API 与 SSE 可访问', async () => {
    const web = new Browser(env.base);
    const res = await web.request('/api/auth/status');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { needsSetup: boolean; noAuth: boolean; user: { id: number; username: string } | null };
    assert.equal(body.needsSetup, false);
    assert.equal(body.noAuth, true);
    assert.equal(body.user?.id, env.users.alice.id);
    assert.ok(web.cookies.has('dm_session'));

    assert.equal((await web.request('/api/v1/accounts')).status, 200);
    assert.equal((await web.request('/api/v1/messages')).status, 200);
    assert.equal((await web.request('/api/admin/accounts')).status, 200);

    const abort = new AbortController();
    try {
      const sse = await web.request(`/api/v1/events?userId=${env.users.alice.id}`, { signal: abort.signal });
      assert.equal(sse.status, 200);
      const reader = sse.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      assert.match(first, /event: ready/);
    } finally {
      abort.abort();
    }
  });

  test('无 Cookie 但带 x-damail: 1 的网页请求可自动建立管理员会话', async () => {
    const res1 = await fetch(`${env.base}/api/v1/accounts`, { headers: { 'x-damail': '1' } });
    assert.equal(res1.status, 200);
    const res2 = await fetch(`${env.base}/api/admin/accounts`, { headers: { 'x-damail': '1' } });
    assert.equal(res2.status, 200);
  });

  test('免登录模式下无 Cookie 的 EventSource SSE 可连接并接收状态更新', async () => {
    const { bus } = await import('../src/lib/events.js');
    const { config } = await import('../src/config.js');
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const sse = await fetch(`${env.base}/api/v1/events?userId=${env.users.alice.id}`, {
        headers: { accept: 'text/event-stream' },
        signal: abort.signal,
      });
      assert.equal(sse.status, 200);
      reader = sse.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('event: ready')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        text += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(text, /event: ready/);

      bus.publish({ type: 'account.status', accountId: env.accounts.work.id, status: 'idle', error: null });
      while (!text.includes('event: account.status')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        text += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(text, /event: account\.status/);
    } finally {
      abort.abort();
      await reader?.cancel().catch(() => {});
      reader?.releaseLock();
    }

    // 缺少 Accept: text/event-stream 时拒绝自动放行
    assert.equal((await fetch(`${env.base}/api/v1/events?userId=${env.users.alice.id}`)).status, 401);
    // 缺少 userId 时拒绝自动放行
    assert.equal((await fetch(`${env.base}/api/v1/events`, { headers: { accept: 'text/event-stream' } })).status, 401);

    // 关闭 DAMAIL_NO_AUTH 后，无 Cookie 的 SSE 立即返回 401
    config.noAuth = false;
    try {
      assert.equal(
        (await fetch(`${env.base}/api/v1/events?userId=${env.users.alice.id}`, { headers: { accept: 'text/event-stream' } })).status,
        401,
      );
    } finally {
      config.noAuth = true;
    }
  });

  test('MCP、OAuth 和无凭证外部 REST API 鉴权保持隔离', async () => {
    const web = new Browser(env.base);
    await web.request('/api/auth/status');
    assert.ok(web.cookies.has('dm_session'));

    // MCP：不带 Authorization 时无论是否带免登录 cookie 都返回 401
    const mcpBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const mcpHeaders = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    assert.equal((await fetch(`${env.base}/mcp`, { method: 'POST', headers: mcpHeaders, body: mcpBody })).status, 401);
    assert.equal((await web.request('/mcp', { method: 'POST', headers: { ...mcpHeaders, 'x-damail': '1' }, body: mcpBody })).status, 401);

    // MCP：携带合法 API Key 照常可用
    const mcpOk = await fetch(`${env.base}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, authorization: `Bearer ${env.apiKey.value}` },
      body: mcpBody,
    });
    assert.equal(mcpOk.status, 200);

    // 外部 REST API：无 Authorization、无 cookie、无 x-damail: 1 仍返回 401
    assert.equal((await fetch(`${env.base}/api/v1/messages`)).status, 401);
    assert.equal((await fetch(`${env.base}/api/v1/accounts`, { headers: { authorization: 'Bearer dm_invalid' } })).status, 401);

    // 限定邮箱的 API Key 仍受范围限制
    const { generateApiKey, sha256 } = await import('../src/lib/crypto.js');
    const workKey = generateApiKey();
    await env.db.insert(env.schema.apiKeys).values({
      userId: env.users.alice.id,
      name: 'work-only',
      prefix: workKey.slice(0, 8),
      keyHash: sha256(workKey),
      scopes: ['read'],
      accountIds: [env.accounts.work.id],
    });
    const scopedAccounts = (await (
      await fetch(`${env.base}/api/v1/accounts`, { headers: { authorization: `Bearer ${workKey}` } })
    ).json()) as Array<{ id: number }>;
    assert.deepEqual(scopedAccounts.map((a) => a.id), [env.accounts.work.id]);

    // MCP OAuth 同意流程：即使携带免登录 cookie 也仍要求输入密码登录
    const { res, location } = await startAuthorize(env, web, { scope: 'mail:read' });
    assert.equal(res.status, 303);
    assert.ok(location?.includes('/oauth/interaction/'));
    const interactionHtml = await (await web.request(location!)).text();
    assert.match(interactionHtml, /\/login"/);
  });

  test('免登录可查看邮箱和邮件，但账号管理需要管理员密码，锁定后再次拒绝修改', async () => {
    const web = new Browser(env.base);
    const id = env.accounts.work.id;
    const account = `/api/admin/accounts/${id}`;
    await web.request('/api/auth/status');
    const patch = webPost('PATCH', { name: 'blocked' });
    for (const [path, method] of [
      ['/api/admin/accounts', 'POST'],
      ['/api/admin/accounts/test', 'POST'],
      ['/api/admin/accounts/order', 'PUT'],
      [account, 'PATCH'],
      [account, 'DELETE'],
      [`${account}/signature`, 'PUT'],
      [`${account}/folders/enable-all`, 'POST'],
      [`${account}/auto-sync-folders`, 'PUT'],
      ['/api/admin/folders/1', 'PATCH'],
      ['/api/admin/proxies/1', 'DELETE'],
      ['/api/admin/oauth/google', 'PUT'],
      ['/api/oauth/google/start', 'GET'],
    ] as const) {
      const res = await web.request(path, method === 'GET' ? {} : webPost(method, {}));
      assert.equal(res.status, 403, `${method} ${path}`);
    }
    assert.equal((await web.request('/api/admin/accounts/vault')).status, 200);
    assert.equal((await web.request(`${account}/password`)).status, 200);
    assert.equal((await web.request(`${account}/sync`, webPost('POST', {}))).status, 409); // 测试环境禁用同步
    assert.equal((await web.request('/api/auth/management', webPost('POST', { password: 'wrong' }))).status, 403);
    assert.equal((await web.request(account, patch)).status, 403);
    const grant = await web.request('/api/auth/management', webPost('POST', { password: PASSWORD }));
    assert.equal(grant.status, 200);
    assert.equal(grant.headers.get('cache-control'), 'no-store');
    assert.equal((await web.request(account, webPost('PATCH', { name: 'managed' }))).status, 200);
    const other = new Browser(env.base);
    await other.request('/api/auth/status');
    other.cookies.set('dm_management', web.cookies.get('dm_management')!);
    assert.equal((await other.request(account, patch)).status, 403);
    assert.equal((await web.request('/api/auth/management', webPost('DELETE', {}))).status, 200);
    assert.equal((await web.request(account, patch)).status, 403);
    assert.equal((await web.request('/api/v1/messages')).status, 200);
    const row = await env.db.query.accounts.findFirst({ where: eq(env.schema.accounts.id, id) });
    assert.equal(row?.name, 'managed');
  });

  test('秒级同步间隔支持 5/10/30 秒并持久化，小于 5 秒返回 400', async () => {
    const web = new Browser(env.base);
    await web.request('/api/auth/status');
    assert.equal((await web.request('/api/auth/management', webPost('POST', { password: PASSWORD }))).status, 200);

    for (const sec of [5, 10, 30]) {
      const res = await web.request(`/api/admin/accounts/${env.accounts.work.id}`, webPost('PATCH', { pollIntervalSec: sec }));
      assert.equal(res.status, 200);
      const updated = (await res.json()) as { pollIntervalSec: number };
      assert.equal(updated.pollIntervalSec, sec);

      const v1List = (await (await web.request('/api/v1/accounts')).json()) as Array<{ id: number; pollIntervalSec: number | null }>;
      assert.equal(v1List.find((a) => a.id === env.accounts.work.id)?.pollIntervalSec, sec);

      const adminList = (await (await web.request('/api/admin/accounts')).json()) as Array<{ id: number; pollIntervalSec: number | null }>;
      assert.equal(adminList.find((a) => a.id === env.accounts.work.id)?.pollIntervalSec, sec);
    }

    const tooSmall = await web.request(`/api/admin/accounts/${env.accounts.work.id}`, webPost('PATCH', { pollIntervalSec: 4 }));
    assert.equal(tooSmall.status, 400);

    const dbRow = await env.db.query.accounts.findFirst({ where: eq(env.schema.accounts.id, env.accounts.work.id) });
    assert.equal(dbRow?.pollIntervalSec, 30);
  });

  test('关闭 DAMAIL_NO_AUTH 后，旧免登录 cookie 立即失效且密码登录照常可用', async () => {
    const { config } = await import('../src/config.js');
    const noAuthBrowser = new Browser(env.base);
    const beforeStatus = (await (await noAuthBrowser.request('/api/auth/status')).json()) as { user: { id: number } | null };
    assert.equal(beforeStatus.user?.id, env.users.alice.id);

    config.noAuth = false;
    try {
      const afterStatus = (await (await noAuthBrowser.request('/api/auth/status')).json()) as { user: null; noAuth: boolean };
      assert.equal(afterStatus.user, null);
      assert.equal(afterStatus.noAuth, false);
      assert.equal((await noAuthBrowser.request('/api/v1/accounts')).status, 401);
      assert.equal((await fetch(`${env.base}/api/v1/accounts`, { headers: { 'x-damail': '1' } })).status, 401);
      assert.equal((await fetch(`${env.base}/api/admin/accounts`, { headers: { 'x-damail': '1' } })).status, 401);

      const normal = new Browser(env.base);
      const login = await normal.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: PASSWORD }),
      });
      assert.equal(login.status, 200);
      assert.equal((await normal.request('/api/v1/accounts')).status, 200);
    } finally {
      config.noAuth = true;
    }
  });

  test('修改管理密码需要当前密码，成功后旧密码与所有旧管理授权失效', async () => {
    const web = new Browser(env.base);
    const other = new Browser(env.base);
    const newPassword = 'new administrator password';
    const change = (currentPassword: string, next: string) =>
      web.request('/api/auth/account', webPost('PUT', { currentPassword, newPassword: next }));
    const unlock = (browser: Browser, password: string) =>
      browser.request('/api/auth/management', webPost('POST', { password }));
    await web.request('/api/auth/status');
    await other.request('/api/auth/status');
    assert.equal((await change(PASSWORD, newPassword)).status, 403);
    assert.equal((await unlock(web, PASSWORD)).status, 200);
    assert.equal((await unlock(other, PASSWORD)).status, 200);
    assert.equal((await change('wrong', newPassword)).status, 400);
    assert.equal((await change(PASSWORD, 'short')).status, 400);
    assert.equal((await change(PASSWORD, newPassword)).status, 200);
    assert.equal(web.cookies.has('dm_management'), false);
    const patch = webPost('PATCH', { enabled: true });
    const account = `/api/admin/accounts/${env.accounts.work.id}`;
    assert.equal((await web.request(account, patch)).status, 403);
    assert.equal((await other.request(account, patch)).status, 403);
    assert.equal((await web.request('/api/v1/messages')).status, 200);
    assert.equal((await unlock(web, PASSWORD)).status, 403);
    assert.equal((await unlock(web, newPassword)).status, 200);
    assert.equal((await web.request(account, patch)).status, 200);
  });

  test('没有管理员账号时仍走创建流程，创建后免登录立即生效', async () => {
    await env.db.delete(env.schema.users);
    const fresh = new Browser(env.base);
    const statusBefore = (await (await fresh.request('/api/auth/status')).json()) as {
      needsSetup: boolean;
      user: null;
      noAuth: boolean;
    };
    assert.deepEqual(statusBefore, { needsSetup: true, user: null, noAuth: true });
    assert.equal((await fresh.request('/api/admin/accounts')).status, 401);

    const setupRes = await fresh.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.base, 'x-damail': '1' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD }),
    });
    assert.equal(setupRes.status, 200);
    const created = (await setupRes.json()) as { id: number; username: string };

    const another = new Browser(env.base);
    const statusAfter = (await (await another.request('/api/auth/status')).json()) as {
      needsSetup: boolean;
      user: { id: number; username: string } | null;
      noAuth: boolean;
    };
    assert.equal(statusAfter.needsSetup, false);
    assert.equal(statusAfter.noAuth, true);
    assert.equal(statusAfter.user?.id, created.id);
    assert.equal(statusAfter.user?.username, 'admin');
  });
});
