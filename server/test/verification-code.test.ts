/**
 * 纯本地正则验证码提取单元测试 + /api/v1/messages?include=code & /api/v1/messages/:id 集成测试。
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { extractVerificationCode } from '../src/lib/verification-code.js';

describe('extractVerificationCode unit tests', () => {
  test('extracts Google G-XXXXXX and ignores street/zip numbers', () => {
    const body = `Hi Alice,
Please use the code below to verify your Google account.

G-482910

Google LLC, 1600 Amphitheatre Pkwy, Mountain View, CA 94043`;
    assert.equal(extractVerificationCode('Google Verification Code', body), '482910');
  });

  test('extracts OpenAI subject code', () => {
    assert.equal(extractVerificationCode('Your ChatGPT code is 731942', 'Enter this code in your browser.'), '731942');
  });

  test('extracts reverse subject code', () => {
    assert.equal(extractVerificationCode('482910 is your Instagram code', ''), '482910');
  });

  test('extracts GitHub verification code from body', () => {
    assert.equal(extractVerificationCode('Please verify your device', 'Verification code: 591024\nDo not share this code.'), '591024');
  });

  test('extracts Apple standalone line code and ignores copyright year', () => {
    const body = `Use the code below to verify your Apple ID sign-in:

304918

© 2026 Apple Inc. All rights reserved.`;
    assert.equal(extractVerificationCode('Verify your email address', body), '304918');
  });

  test('extracts Microsoft 7-digit security code', () => {
    assert.equal(extractVerificationCode('Microsoft account security info', 'Security code: 4819204'), '4819204');
  });

  test('normalizes dashed and spaced 6-digit and 8-digit codes', () => {
    assert.equal(extractVerificationCode('Sign-in code', 'Your verification code is 412-890.'), '412890');
    assert.equal(extractVerificationCode('Sign-in code', 'Your verification code is 412 890.'), '412890');
    assert.equal(extractVerificationCode('Security code', 'Your one-time code: 1234-5678'), '12345678');
  });

  test('extracts Chinese verification code', () => {
    assert.equal(extractVerificationCode('【阿里云】安全验证', '【阿里云】您的验证码为839201，5分钟内有效，请勿泄露给他人。'), '839201');
  });

  test('extracts Steam Guard alphanumeric code', () => {
    assert.equal(extractVerificationCode('Your Steam account: Access from new computer', 'Steam Guard code: K7M2P'), 'K7M2P');
  });

  test('extracts lowercase alphanumeric Chinese verification code', () => {
    assert.equal(extractVerificationCode('测试邮件', '测试邮件验证码:183061'), '183061');
    assert.equal(extractVerificationCode('测试邮件', '测试邮件验证码:1830df'), '1830df');
    assert.equal(extractVerificationCode('测试邮件', '测试邮件验证码：ab12cd'), 'ab12cd');
  });

  test('extracts code placed past 200-char snippet window', () => {
    const preamble = 'Thank you for using our secure workspace service. '.repeat(10); // ~500 chars
    const body = `${preamble}\n\nYour verification code is 629401.\nPlease enter it within 10 minutes.`;
    assert.ok(preamble.length > 400);
    assert.equal(extractVerificationCode('Action required', body), '629401');
  });

  test('extracts Japanese verification codes', () => {
    assert.equal(extractVerificationCode('認証コードのお知らせ', '認証コード：839201\n5分以内に入力してください。'), '839201');
    assert.equal(extractVerificationCode('ログイン認証', '483920 が認証コードです。'), '483920');
    assert.equal(extractVerificationCode('テスト', '認証コード: 1830df'), '1830df');
  });

  test('extracts Korean verification codes', () => {
    assert.equal(extractVerificationCode('인증 안내', '인증번호 591024를 입력해 주세요.'), '591024');
    assert.equal(extractVerificationCode('로그인 인증', '739104이 인증번호입니다.'), '739104');
  });

  test('extracts European language verification codes', () => {
    assert.equal(extractVerificationCode('Verifizierung', 'Ihr Verifizierungscode lautet 481920.'), '481920');
    assert.equal(extractVerificationCode('Vérification', 'Votre code de vérification est 629401.'), '629401');
    assert.equal(extractVerificationCode('Verificación', 'Su código de verificación es 412890.'), '412890');
    assert.equal(extractVerificationCode('Verificação', 'Código de verificação: 731942'), '731942');
    assert.equal(extractVerificationCode('Verifica', 'Codice di verifica: 591024'), '591024');
    assert.equal(extractVerificationCode('Verificatie', 'Uw verificatiecode is 412890.'), '412890');
    assert.equal(extractVerificationCode('Podtwierdzenie', 'Kod weryfikacyjny: 839201'), '839201');
    assert.equal(extractVerificationCode('Doğrulama', 'Doğrulama kodunuz: 481920'), '481920');
  });

  test('extracts Russian, Arabic, and Southeast Asian verification codes', () => {
    assert.equal(extractVerificationCode('Подтверждение входа', 'Код подтверждения: 839201'), '839201');
    assert.equal(extractVerificationCode('رمز التحقق', 'رمز التحقق الخاص بك هو 839201'), '839201');
    assert.equal(extractVerificationCode('Verifikasi', 'Kode verifikasi Anda adalah 629401'), '629401');
    assert.equal(extractVerificationCode('Xác nhận', 'Mã xác nhận của bạn là 412890'), '412890');
    assert.equal(extractVerificationCode('ยืนยันตัวตน', 'รหัสยืนยันของคุณคือ 591024'), '591024');
  });

  test('rejects non-English promo, discount, and postal codes', () => {
    assert.equal(extractVerificationCode('クーポン', 'クーポンコード 502026 をご利用ください。'), null);
    assert.equal(extractVerificationCode('Rabatt', 'Ihr Rabattcode lautet 502026.'), null);
    assert.equal(extractVerificationCode('Promotion', 'Utilisez le code promo 502026.'), null);
    assert.equal(extractVerificationCode('할인 쿠폰', '할인 코드 502026 적용'), null);
  });

  test('rejects link-only tokens, promo codes, orders, zip codes, prices, and normal mail', () => {
    assert.equal(
      extractVerificationCode(
        'Verify your email',
        'Click the link below to verify your account:\nhttps://example.com/verify?code=998877\n© 2026 Example Inc.',
      ),
      null,
    );
    assert.equal(extractVerificationCode('Weekend Sale!', 'Use promo code 502026 at checkout for 50% off!'), null);
    assert.equal(extractVerificationCode('Your order shipped', 'Order #482910\nTotal: $1299\nTracking code: 98765432\nCA 94043'), null);
    assert.equal(extractVerificationCode('Project Status Update', 'All GreenMail IMAP messages are synced in real time.'), null);
  });
});

let env: Awaited<ReturnType<(typeof import('./helpers.js'))['setup']>>;
let BrowserCtor: (typeof import('./helpers.js'))['Browser'];
let passwordValue: string;

describe('verificationCode API integration tests', () => {
  // 只让集成测试连测试数据库；上面的纯函数单元测试不依赖数据库也能单独跑
  before(async () => {
    const helpers = await import('./helpers.js');
    BrowserCtor = helpers.Browser;
    passwordValue = helpers.PASSWORD;
    env = await helpers.setup();
  });

  after(async () => {
    await env?.close();
  });

  test('returns verificationCode on include=code and message detail without leaking codeBody', async () => {
    const { eq } = await import('drizzle-orm');
    const [inboxFolder] = await env.db
      .select()
      .from(env.schema.folders)
      .where(eq(env.schema.folders.accountId, env.accounts.work.id));
    assert.ok(inboxFolder);

    const preamble = 'Welcome to our platform. Please review the following security notice carefully. '.repeat(5); // ~400 chars
    const longBody = `${preamble}\nVerification code: 629401\nThis code expires in 10 minutes.`;
    const now = Date.now();

    const [otpMsg] = await env.db
      .insert(env.schema.messages)
      .values({
        accountId: env.accounts.work.id,
        folderId: inboxFolder.id,
        uid: 101,
        threadId: 't-otp-long',
        messageId: '<otp-long@local.test>',
        subject: 'Account notice',
        fromAddress: 'security@example.com',
        snippet: longBody.slice(0, 200),
        textBody: longBody,
        date: new Date(now + 10_000),
      })
      .returning();

    const [normalMsg] = await env.db
      .insert(env.schema.messages)
      .values({
        accountId: env.accounts.work.id,
        folderId: inboxFolder.id,
        uid: 102,
        threadId: 't-normal-status',
        messageId: '<normal-status@local.test>',
        subject: 'Project Status Update',
        fromAddress: 'team@example.com',
        snippet: 'All GreenMail IMAP messages are synced in real time.',
        textBody: 'All GreenMail IMAP messages are synced in real time.',
        date: new Date(now + 5_000),
      })
      .returning();

    const web = new BrowserCtor(env.base);
    const loginRes = await web.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.base, 'x-damail': '1' },
      body: JSON.stringify({ username: 'alice', password: passwordValue }),
    });
    assert.equal(loginRes.status, 200);

    // 1. include=code returns verificationCode and never leaks codeBody or truncated
    const withCodeRes = await web.request('/api/v1/messages?limit=10&view=inbox&include=code');
    assert.equal(withCodeRes.status, 200);
    const withCodeBody = (await withCodeRes.json()) as { items: Array<Record<string, unknown>> };
    const foundOtp = withCodeBody.items.find((m) => m.id === otpMsg!.id);
    const foundNormal = withCodeBody.items.find((m) => m.id === normalMsg!.id);
    assert.ok(foundOtp);
    assert.ok(foundNormal);
    assert.equal(foundOtp.verificationCode, '629401');
    assert.equal(foundNormal.verificationCode, null);
    assert.equal('codeBody' in foundOtp, false);
    assert.equal('truncated' in foundOtp, false);

    // 2. Without include=code, verificationCode is omitted
    const plainRes = await web.request('/api/v1/messages?limit=10&view=inbox');
    assert.equal(plainRes.status, 200);
    const plainBody = (await plainRes.json()) as { items: Array<Record<string, unknown>> };
    const plainOtp = plainBody.items.find((m) => m.id === otpMsg!.id);
    assert.ok(plainOtp);
    assert.equal('verificationCode' in plainOtp, false);

    // 3. Detail endpoint includes verificationCode
    const otpDetailRes = await web.request(`/api/v1/messages/${otpMsg!.id}`);
    assert.equal(otpDetailRes.status, 200);
    const otpDetail = (await otpDetailRes.json()) as Record<string, unknown>;
    assert.equal(otpDetail.verificationCode, '629401');

    const normalDetailRes = await web.request(`/api/v1/messages/${normalMsg!.id}`);
    assert.equal(normalDetailRes.status, 200);
    const normalDetail = (await normalDetailRes.json()) as Record<string, unknown>;
    assert.equal(normalDetail.verificationCode, null);
  });
});
