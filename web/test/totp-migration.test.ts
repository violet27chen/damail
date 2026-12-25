import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  computePreviewTotp,
  decodeBase32,
  decodeGoogleMigrationPayload,
  encodeBase32,
  parseQrTotpUri,
  suggestAccountBindings,
  utf8Bytes,
} from '../src/lib/totpMigration.ts';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function writeVarint(value: bigint): number[] {
  const out: number[] = [];
  let v = value;
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function encodeBytesField(field: number, data: Uint8Array): number[] {
  return [...writeVarint(BigInt((field << 3) | 2)), ...writeVarint(BigInt(data.length)), ...data];
}

function encodeVarintField(field: number, val: bigint | number): number[] {
  return [...writeVarint(BigInt((field << 3) | 0)), ...writeVarint(BigInt(val))];
}

function encodeOtpEntry(entry: {
  secret: string;
  name: string;
  issuer?: string;
  algorithm?: number;
  digits?: number;
  type?: number;
}): Uint8Array {
  const buf: number[] = [
    ...encodeBytesField(1, decodeBase32(entry.secret)),
    ...encodeBytesField(2, utf8Bytes(entry.name)),
  ];
  if (entry.issuer) buf.push(...encodeBytesField(3, utf8Bytes(entry.issuer)));
  if (entry.algorithm !== undefined) buf.push(...encodeVarintField(4, entry.algorithm));
  if (entry.digits !== undefined) buf.push(...encodeVarintField(5, entry.digits));
  if (entry.type !== undefined) buf.push(...encodeVarintField(6, entry.type));
  return new Uint8Array(buf);
}

function buildMigrationUri(
  entries: Parameters<typeof encodeOtpEntry>[0][],
  opts: { version?: number; batchSize?: number; batchIndex?: number; batchId?: bigint } = {},
): string {
  const payload: number[] = [];
  for (const e of entries) payload.push(...encodeBytesField(1, encodeOtpEntry(e)));
  payload.push(...encodeVarintField(2, opts.version ?? 1));
  if (opts.batchSize !== undefined) payload.push(...encodeVarintField(3, opts.batchSize));
  if (opts.batchIndex !== undefined) payload.push(...encodeVarintField(4, opts.batchIndex));
  if (opts.batchId !== undefined) payload.push(...encodeVarintField(5, opts.batchId));
  const b64 = Buffer.from(payload).toString('base64');
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

describe('totpMigration protobuf & URI parser', () => {
  test('decodes real Google Authenticator binary fixture with 10-byte negative batch_id', () => {
    const hex =
      '0a2f0a0a47bb5a7d5dcc17fb0784121b746f74704061757468656e7469636174696f6e746573742e636f6d2001280130020a2a0a14e3ad651f882b811c8023fabd186d2f284ab38ba8120c746573742d6163636f756e7420012801300210011801200028dc80ab8ff8ffffffff01';
    const decoded = decodeGoogleMigrationPayload(hexToBytes(hex));
    assert.equal(decoded.batchSize, 1);
    assert.equal(decoded.batchIndex, 0);
    assert.equal(decoded.accounts.length, 2);
    assert.equal(decoded.accounts[0]!.name, 'totp@authenticationtest.com');
    assert.equal(decoded.accounts[0]!.emailHint, 'totp@authenticationtest.com');
    assert.equal(decoded.accounts[0]!.digits, 6);
    assert.equal(decoded.accounts[0]!.algorithm, 'SHA1');
    assert.equal(decoded.accounts[0]!.otpType, 'totp');
    assert.equal(decoded.accounts[0]!.unsupportedReason, null);
    assert.ok(decoded.accounts[0]!.otpauthUri?.startsWith('otpauth://totp/'));
    assert.equal(decoded.accounts[1]!.name, 'test-account');
    assert.equal(decoded.accounts[1]!.emailHint, null);
    assert.equal(decoded.accounts[1]!.secret, encodeBase32(hexToBytes('e3ad651f882b811c8023fabd186d2f284ab38ba8')));
  });

  test('decodes multi-account migration URI covering SHA1/SHA256/SHA512/HOTP/MD5/batch & unescaped +', () => {
    const uri = buildMigrationUri(
      [
        { secret: 'JBSWY3DPEHPK3PXP', name: 'Google:alice@gmail.com', issuer: 'Google', algorithm: 1, digits: 1, type: 2 },
        { secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', name: 'work@example.com', issuer: 'Corp', algorithm: 2, digits: 2, type: 2 },
        { secret: 'MFRGGZDFMZTWQ2LK', name: 'sha512@example.com', issuer: 'Vault', algorithm: 3, digits: 1, type: 2 },
        { secret: 'JBSWY3DPEHPK3PXP', name: 'hotp-entry', issuer: 'Legacy', algorithm: 1, digits: 1, type: 1 },
        { secret: 'JBSWY3DPEHPK3PXP', name: 'md5-entry', issuer: 'Old', algorithm: 4, digits: 1, type: 2 },
      ],
      { batchSize: 2, batchIndex: 1, batchId: 0xffffffffffffffffn },
    );

    const parsed = parseQrTotpUri(uri);
    assert.equal(parsed.kind, 'migration');
    assert.equal(parsed.batchSize, 2);
    assert.equal(parsed.batchIndex, 1);
    assert.equal(parsed.accounts.length, 5);

    const [a1, a2, a3, a4, a5] = parsed.accounts;
    assert.equal(a1!.displayName, 'alice@gmail.com');
    assert.equal(a1!.emailHint, 'alice@gmail.com');
    assert.equal(a1!.algorithm, 'SHA1');
    assert.equal(a1!.digits, 6);
    assert.ok(a1!.otpauthUri?.includes('issuer=Google'));

    assert.equal(a2!.algorithm, 'SHA256');
    assert.equal(a2!.digits, 8);
    assert.equal(a2!.unsupportedReason, null);

    assert.equal(a3!.algorithm, 'SHA512');
    assert.equal(a3!.digits, 6);
    assert.equal(a3!.unsupportedReason, null);

    assert.equal(a4!.otpType, 'hotp');
    assert.equal(a4!.otpauthUri, null);
    assert.ok(a4!.unsupportedReason?.includes('HOTP'));

    assert.equal(a5!.otpauthUri, null);
    assert.ok(a5!.unsupportedReason?.includes('MD5'));

    // 确认未转义的 + 号（被 URLSearchParams 当成空格）与 URL-safe base64 (- / _) 也能正常解析
    const rawData = decodeURIComponent(new URL(uri).searchParams.get('data')!);
    const rawWithSpaces = rawData.replace(/\+/g, ' ');
    assert.equal(parseQrTotpUri(`otpauth-migration://offline?data=${rawWithSpaces}`).accounts.length, 5);
    const urlSafe = rawData.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    assert.equal(parseQrTotpUri(`otpauth-migration://offline?data=${urlSafe}`).accounts.length, 5);
  });

  test('parses single otpauth://totp URI and rejects HOTP / non-OTP URLs', () => {
    const parsed = parseQrTotpUri('otpauth://totp/GitHub:alice@gmail.com?secret=JBSWY3DPEHPK3PXP&digits=6&period=30&algorithm=SHA1');
    assert.equal(parsed.kind, 'single');
    assert.equal(parsed.accounts.length, 1);
    assert.equal(parsed.accounts[0]!.issuer, 'GitHub');
    assert.equal(parsed.accounts[0]!.displayName, 'alice@gmail.com');
    assert.equal(parsed.accounts[0]!.emailHint, 'alice@gmail.com');

    assert.throws(() => parseQrTotpUri('otpauth://hotp/Test?secret=JBSWY3DPEHPK3PXP&counter=1'));
    assert.throws(() => parseQrTotpUri('https://example.com/not-otp'));
    assert.throws(() => parseQrTotpUri('otpauth-migration://offline'));
  });
});

describe('computePreviewTotp (pure JS RFC 6238)', () => {
  test('matches official RFC 6238 SHA1 and SHA256 test vectors', () => {
    const sha1Secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // 20 bytes "12345678901234567890"
    assert.equal(computePreviewTotp({ secret: sha1Secret, digits: 6, period: 30, algorithm: 'SHA1' }, 59_000)?.code, '287082');
    assert.equal(computePreviewTotp({ secret: sha1Secret, digits: 8, period: 30, algorithm: 'SHA1' }, 59_000)?.code, '94287082');
    assert.equal(computePreviewTotp({ secret: sha1Secret, digits: 6, period: 30, algorithm: 'SHA1' }, 1_111_111_109_000)?.code, '081804');
    assert.equal(computePreviewTotp({ secret: sha1Secret, digits: 8, period: 30, algorithm: 'SHA1' }, 1_111_111_109_000)?.code, '07081804');

    const sha256Secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA'; // 32 bytes "12345678901234567890123456789012"
    assert.equal(computePreviewTotp({ secret: sha256Secret, digits: 8, period: 30, algorithm: 'SHA256' }, 59_000)?.code, '46119246');
    assert.equal(computePreviewTotp({ secret: sha256Secret, digits: 8, period: 30, algorithm: 'SHA256' }, 1_111_111_109_000)?.code, '68084774');

    // SHA512 returns null for lightweight preview (still supported server-side)
    assert.equal(computePreviewTotp({ secret: sha1Secret, digits: 6, period: 30, algorithm: 'SHA512' }, 59_000), null);
  });
});

describe('suggestAccountBindings', () => {
  test('prefers mail-provider issuer over third-party issuer and avoids duplicate bindings', () => {
    const parsed = parseQrTotpUri(
      buildMigrationUri([
        { secret: 'JBSWY3DPEHPK3PXP', name: 'GitHub:alice@gmail.com', issuer: 'GitHub', algorithm: 1, digits: 1, type: 2 },
        { secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', name: 'Google:alice@gmail.com', issuer: 'Google', algorithm: 1, digits: 1, type: 2 },
        { secret: 'MFRGGZDFMZTWQ2LK', name: 'bob@example.com', issuer: 'GitLab', algorithm: 1, digits: 1, type: 2 },
        { secret: 'ONSWG4TFOQQG64ZA', name: 'bob@example.com', issuer: 'AWS', algorithm: 1, digits: 1, type: 2 },
      ]),
    );
    const bindings = suggestAccountBindings(parsed.accounts, [
      { id: 1, email: 'alice@gmail.com' },
      { id: 2, email: 'bob@example.com' },
    ]);
    // Google beats GitHub for alice@gmail.com
    assert.equal(bindings[parsed.accounts[1]!.key], 1);
    assert.equal(bindings[parsed.accounts[0]!.key], undefined);
    // GitLab vs AWS tie for bob@example.com -> leave unbound for manual selection
    assert.equal(bindings[parsed.accounts[2]!.key], undefined);
    assert.equal(bindings[parsed.accounts[3]!.key], undefined);

    // Existing manual selection is preserved and prevents duplicate auto-binding
    const preserved = suggestAccountBindings(
      parsed.accounts,
      [
        { id: 1, email: 'alice@gmail.com' },
        { id: 2, email: 'bob@example.com' },
      ],
      { [parsed.accounts[0]!.key]: 1 },
    );
    assert.equal(preserved[parsed.accounts[0]!.key], 1);
    assert.equal(preserved[parsed.accounts[1]!.key], undefined);
  });
});
