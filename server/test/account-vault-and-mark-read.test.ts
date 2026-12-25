/**
 * 账号保险箱（独立网页密码 + 实时 TOTP 验证码）与一键已读接口回归测试。
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { generateTotp, parseTotpInput } from '../src/lib/totp.js';
import { Browser, PASSWORD, setup, type Env } from './helpers.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"

describe('TOTP unit tests (RFC 6238)', () => {
  test('matches RFC 6238 SHA1 test vectors (6-digit and 8-digit)', () => {
    const cfg6 = parseTotpInput(RFC_SECRET);
    assert.deepEqual(cfg6, { secret: RFC_SECRET, digits: 6, period: 30, algorithm: 'SHA1' });
    const t59 = generateTotp(cfg6, 59_000);
    assert.equal(t59.code, '287082');
    assert.equal(t59.remainingSec, 1);
    assert.equal(t59.expiresAt, 60_000);

    const t1111 = generateTotp(cfg6, 1_111_111_109_000);
    assert.equal(t1111.code, '081804');

    const cfg8 = parseTotpInput(`otpauth://totp/DaMail:test@example.com?secret=${RFC_SECRET}&digits=8&period=30&algorithm=SHA1`);
    assert.equal(generateTotp(cfg8, 59_000).code, '94287082');
    assert.equal(generateTotp(cfg8, 1_111_111_109_000).code, '07081804');
  });

  test('normalizes lowercase, spaces, hyphens, and trailing padding', () => {
    const cfg = parseTotpInput('jbsw y3dp-ehpk 3pxp====');
    assert.equal(cfg.secret, 'JBSWY3DPEHPK3PXP');
    const code = generateTotp(cfg, 1_700_000_000_000);
    assert.match(code.code, /^\d{6}$/);
    assert.ok(code.remainingSec >= 1 && code.remainingSec <= 30);
  });

  test('parses otpauth URI custom period and algorithm', () => {
    const cfg = parseTotpInput('otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=sha256');
    assert.deepEqual(cfg, { secret: 'JBSWY3DPEHPK3PXP', digits: 8, period: 60, algorithm: 'SHA256' });
    const code = generateTotp(cfg, 1_700_000_000_000);
    assert.match(code.code, /^\d{8}$/);
    assert.ok(code.remainingSec >= 1 && code.remainingSec <= 60);
  });

  test('rejects invalid secrets and unsupported otpauth URIs', () => {
    assert.throws(() => parseTotpInput(''));
    assert.throws(() => parseTotpInput('AB')); // too short
    assert.throws(() => parseTotpInput('INVALID!@#$')); // invalid base32 chars
    assert.throws(() => parseTotpInput('otpauth://hotp/Test?secret=JBSWY3DPEHPK3PXP&counter=1'));
    assert.throws(() => parseTotpInput('otpauth://totp/Test?issuer=NoSecret'));
    assert.throws(() => parseTotpInput('otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&digits=7'));
    assert.throws(() => parseTotpInput('otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&period=5'));
    assert.throws(() => parseTotpInput('otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&period=121'));
    assert.throws(() => parseTotpInput('otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&algorithm=MD5'));
  });
});

let env: Env;
let vaultKey: (accountId: number) => string;
before(async () => {
  env = await setup();
  ({ vaultKey } = await import('../src/services/account-vault.js'));
});
after(async () => {
  await env?.close();
});

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json', origin: env.base, 'x-damail': '1' },
  body: JSON.stringify(body),
});

async function loginAlice() {
  const web = new Browser(env.base);
  const res = await web.request('/api/auth/login', jsonInit('POST', { username: 'alice', password: PASSWORD }));
  assert.equal(res.status, 200);
  return web;
}

describe('Account vault and mark-read integration tests', () => {
  test('saves encrypted vault fields, serves live TOTP & password with no-store, and deletes on account removal', async () => {
    const web = await loginAlice();
    const secret = 'JBSWY3DPEHPK3PXP';
    const webPassword = 'MySuperWebLogin!2026';

    // 1. POST creates account with encrypted vault values
    const createRes = await web.request(
      '/api/admin/accounts',
      jsonInit('POST', {
        name: 'Vault Test',
        email: 'vault@local.test',
        imapHost: '127.0.0.1',
        imapPort: 993,
        imapSecure: true,
        username: 'vault@local.test',
        secret: 'imap-app-password-only',
        enabled: false,
        accountPassword: webPassword,
        totpSecret: secret,
        region: 'US',
        description: 'ChatGPT Plus 主力号',
      }),
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as Record<string, unknown>;
    const accId = created.id as number;
    assert.equal(created.hasAccountPassword, true);
    assert.equal(created.hasTotp, true);
    assert.equal(created.region, 'US');
    assert.equal(created.description, 'ChatGPT Plus 主力号');
    assert.equal('accountPassword' in created, false);
    assert.equal('totpSecret' in created, false);
    assert.equal('secretEnc' in created, false);

    // 2. Verify settings row stores ciphertext only (no plaintext)
    const [row] = await env.db.select().from(env.schema.settings).where(eq(env.schema.settings.key, vaultKey(accId)));
    assert.ok(row);
    const rawJson = JSON.stringify(row.value);
    assert.equal(rawJson.includes(webPassword), false);
    assert.equal(rawJson.includes(secret), false);

    // 3. GET /api/admin/accounts exposes boolean flags, region, and description
    const listRes = await web.request('/api/admin/accounts');
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as Array<Record<string, unknown>>;
    const found = list.find((a) => a.id === accId)!;
    assert.equal(found.hasAccountPassword, true);
    assert.equal(found.hasTotp, true);
    assert.equal(found.region, 'US');
    assert.equal(found.description, 'ChatGPT Plus 主力号');
    assert.equal('accountPassword' in found, false);
    assert.equal('totpSecret' in found, false);

    // 4. GET /api/admin/accounts/vault returns Cache-Control: no-store, region, description & matching live TOTP
    const vaultRes = await web.request('/api/admin/accounts/vault');
    assert.equal(vaultRes.status, 200);
    assert.equal(vaultRes.headers.get('cache-control'), 'no-store');
    const vault = (await vaultRes.json()) as {
      serverTimeMs: number;
      accounts: Record<string, { hasPassword: boolean; totp: { code: string; remainingSec: number } | null; region: string | null; description: string | null }>;
    };
    const entry = vault.accounts[String(accId)]!;
    assert.equal(entry.hasPassword, true);
    assert.equal(entry.region, 'US');
    assert.equal(entry.description, 'ChatGPT Plus 主力号');
    assert.ok(entry.totp);
    assert.equal(entry.totp.code, generateTotp(parseTotpInput(secret), vault.serverTimeMs).code);

    // 5. GET /api/admin/accounts/:id/password returns Cache-Control: no-store & decrypted password
    const pwdRes = await web.request(`/api/admin/accounts/${accId}/password`);
    assert.equal(pwdRes.status, 200);
    assert.equal(pwdRes.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await pwdRes.json(), { password: webPassword });
    assert.equal((await web.request('/api/admin/accounts/999999/password')).status, 404);
    assert.equal((await web.request('/api/admin/accounts/not-a-number/password')).status, 404);

    // 6. PATCH invalid totpSecret or overlong description returns 400
    const badPatch = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { totpSecret: 'otpauth://hotp/Bad?secret=JBSWY3DPEHPK3PXP' }));
    assert.equal(badPatch.status, 400);
    const badDescPatch = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { description: 'a'.repeat(201) }));
    assert.equal(badDescPatch.status, 400);

    // 6b. PATCH region only updates region while preserving password, TOTP and description
    const regionPatch = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { region: 'JP' }));
    assert.equal(regionPatch.status, 200);
    const regionPatched = (await regionPatch.json()) as Record<string, unknown>;
    assert.equal(regionPatched.region, 'JP');
    assert.equal(regionPatched.hasAccountPassword, true);
    assert.equal(regionPatched.hasTotp, true);
    assert.equal(regionPatched.description, 'ChatGPT Plus 主力号');

    // 6c. PATCH description trims whitespace while preserving password, TOTP and region
    const descPatch = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { description: '  美区商店 & 备用接码  ' }));
    assert.equal(descPatch.status, 200);
    const descPatched = (await descPatch.json()) as Record<string, unknown>;
    assert.equal(descPatched.description, '美区商店 & 备用接码');
    assert.equal(descPatched.region, 'JP');
    assert.equal(descPatched.hasAccountPassword, true);
    assert.equal(descPatched.hasTotp, true);

    // 7. PATCH vault-only updates with otpauth URI (matching QR migration importer format) & clears password while preserving TOTP, region & description
    const migrationUri = `otpauth://totp/DaMail%3Avault%40local.test?secret=${RFC_SECRET}&algorithm=SHA256&digits=8&period=30&issuer=DaMail`;
    const patchRes = await web.request(
      `/api/admin/accounts/${accId}`,
      jsonInit('PATCH', {
        clearAccountPassword: true,
        totpSecret: migrationUri,
      }),
    );
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as Record<string, unknown>;
    assert.equal(patched.hasAccountPassword, false);
    assert.equal(patched.hasTotp, true);
    assert.equal(patched.region, 'JP');
    assert.equal(patched.description, '美区商店 & 备用接码');
    assert.equal(patched.email, 'vault@local.test');
    assert.deepEqual(await (await web.request(`/api/admin/accounts/${accId}/password`)).json(), { password: null });
    const vaultAfter = (await (await web.request('/api/admin/accounts/vault')).json()) as typeof vault;
    assert.equal(vaultAfter.accounts[String(accId)]!.region, 'JP');
    assert.equal(vaultAfter.accounts[String(accId)]!.description, '美区商店 & 备用接码');
    assert.match(vaultAfter.accounts[String(accId)]!.totp!.code, /^\d{8}$/);
    assert.equal(vaultAfter.accounts[String(accId)]!.totp!.code, generateTotp(parseTotpInput(migrationUri), vaultAfter.serverTimeMs).code);

    // 8. Clearing TOTP preserves region/description row; clearing region preserves description row; clearing description removes the settings row
    const clearTotp = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { clearTotpSecret: true }));
    assert.equal(clearTotp.status, 200);
    const afterClearTotp = (await clearTotp.json()) as Record<string, unknown>;
    assert.equal(afterClearTotp.hasAccountPassword, false);
    assert.equal(afterClearTotp.hasTotp, false);
    assert.equal(afterClearTotp.region, 'JP');
    assert.equal(afterClearTotp.description, '美区商店 & 备用接码');
    const [regionOnlyRow] = await env.db.select().from(env.schema.settings).where(eq(env.schema.settings.key, vaultKey(accId)));
    assert.ok(regionOnlyRow);

    const clearRegion = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { region: null }));
    assert.equal(clearRegion.status, 200);
    const clearedRegion = (await clearRegion.json()) as Record<string, unknown>;
    assert.equal(clearedRegion.region, null);
    assert.equal(clearedRegion.description, '美区商店 & 备用接码');
    const [descOnlyRow] = await env.db.select().from(env.schema.settings).where(eq(env.schema.settings.key, vaultKey(accId)));
    assert.ok(descOnlyRow);

    const clearDesc = await web.request(`/api/admin/accounts/${accId}`, jsonInit('PATCH', { description: null }));
    assert.equal(clearDesc.status, 200);
    const cleared = (await clearDesc.json()) as Record<string, unknown>;
    assert.equal(cleared.description, null);
    const [afterClearRow] = await env.db.select().from(env.schema.settings).where(eq(env.schema.settings.key, vaultKey(accId)));
    assert.equal(afterClearRow, undefined);

    // 9. Corrupt totpEnc does not crash /accounts/vault for other accounts
    await env.db.insert(env.schema.settings).values({ key: vaultKey(accId), value: { totpEnc: 'corrupt-ciphertext' } });
    const corruptRes = await web.request('/api/admin/accounts/vault');
    assert.equal(corruptRes.status, 200);
    const corruptVault = (await corruptRes.json()) as typeof vault;
    assert.equal(corruptVault.accounts[String(accId)]!.totp, null);

    // 10. Deleting account removes vault settings row
    const delRes = await web.request(`/api/admin/accounts/${accId}`, { method: 'DELETE', headers: { origin: env.base, 'x-damail': '1' } });
    assert.equal(delRes.status, 200);
    const [afterDelRow] = await env.db.select().from(env.schema.settings).where(eq(env.schema.settings.key, vaultKey(accId)));
    assert.equal(afterDelRow, undefined);
  });

  test('POST rejects invalid totpSecret or overlong description with 400 and API keys cannot access vault routes', async () => {
    const web = await loginAlice();
    const badCreate = await web.request(
      '/api/admin/accounts',
      jsonInit('POST', {
        name: 'Bad TOTP',
        email: 'bad@local.test',
        imapHost: '127.0.0.1',
        imapPort: 993,
        imapSecure: true,
        username: 'bad@local.test',
        secret: 'pw',
        enabled: false,
        totpSecret: '!!!invalid!!!',
      }),
    );
    assert.equal(badCreate.status, 400);

    const badDescCreate = await web.request(
      '/api/admin/accounts',
      jsonInit('POST', {
        name: 'Bad Desc',
        email: 'baddesc@local.test',
        imapHost: '127.0.0.1',
        imapPort: 993,
        imapSecure: true,
        username: 'baddesc@local.test',
        secret: 'pw',
        enabled: false,
        description: 'x'.repeat(201),
      }),
    );
    assert.equal(badDescCreate.status, 400);

    // API Key Bearer token must get 401 on admin vault routes
    const authHeaders = { authorization: `Bearer ${env.apiKey.value}` };
    assert.equal((await fetch(`${env.base}/api/admin/accounts/vault`, { headers: authHeaders })).status, 401);
    assert.equal((await fetch(`${env.base}/api/admin/accounts/${env.accounts.work.id}/password`, { headers: authHeaders })).status, 401);

    // /api/v1/accounts must never leak vault fields
    const v1Res = await fetch(`${env.base}/api/v1/accounts`, { headers: authHeaders });
    assert.equal(v1Res.status, 200);
    const v1Accounts = (await v1Res.json()) as Array<Record<string, unknown>>;
    for (const acc of v1Accounts) {
      assert.equal('accountPassword' in acc, false);
      assert.equal('totpSecret' in acc, false);
      assert.equal('secretEnc' in acc, false);
      assert.equal('hasAccountPassword' in acc, false);
      assert.equal('hasTotp' in acc, false);
      assert.equal('region' in acc, false);
      assert.equal('description' in acc, false);
    }
  });

  test('POST /api/v1/threads/mark-read returns updated: 0 when no unread messages exist', async () => {
    const web = await loginAlice();
    await env.db.update(env.schema.messages).set({ seen: true });
    const res = await web.request('/api/v1/threads/mark-read', jsonInit('POST', { view: 'inbox' }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { updated: 0 });
  });
});
