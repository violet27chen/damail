export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export type ParsedQrAccount = {
  key: string;
  name: string;
  displayName: string;
  issuer: string;
  emailHint: string | null;
  secret: string;
  digits: 6 | 8;
  period: number;
  algorithm: TotpAlgorithm;
  otpType: 'totp' | 'hotp';
  otpauthUri: string | null;
  unsupportedReason: string | null;
};

export type ParsedQrResult = {
  kind: 'migration' | 'single';
  accounts: ParsedQrAccount[];
  batchIndex: number;
  batchSize: number;
};

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const utf8 = new TextDecoder();
const utf8Enc = new TextEncoder();

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  }
  return out;
}

export function decodeBase32(input: string): Uint8Array {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
  if (!cleaned) throw new Error('Invalid Base32 secret');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]!);
    if (idx < 0) throw new Error('Invalid Base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  if (bytes.length < 4) throw new Error('Base32 secret too short');
  return new Uint8Array(bytes);
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const normalized = raw
    .replace(/ /g, '+')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/\s+/g, '');
  if (!normalized || !/^[A-Za-z0-9+/=]+$/.test(normalized)) {
    throw new Error('Invalid Base64 migration payload');
  }
  const padLen = normalized.length % 4;
  if (padLen === 1) throw new Error('Invalid Base64 migration payload length');
  const padded = padLen === 0 ? normalized : normalized + '='.repeat(4 - padLen);
  const bin = globalThis.atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function readVarint(bytes: Uint8Array, start: number): { value: bigint; next: number } {
  let result = 0n;
  let shift = 0n;
  let pos = start;
  for (let i = 0; i < 10; i++) {
    if (pos >= bytes.length) throw new Error('Truncated protobuf varint');
    const b = bytes[pos++]!;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
  }
  throw new Error('Protobuf varint overflow');
}

function skipField(bytes: Uint8Array, pos: number, wireType: number): number {
  if (wireType === 0) return readVarint(bytes, pos).next;
  if (wireType === 1) {
    if (pos + 8 > bytes.length) throw new Error('Truncated protobuf fixed64');
    return pos + 8;
  }
  if (wireType === 2) {
    const len = readVarint(bytes, pos);
    const size = Number(len.value);
    if (!Number.isSafeInteger(size) || size < 0 || len.next + size > bytes.length) {
      throw new Error('Truncated protobuf length-delimited field');
    }
    return len.next + size;
  }
  if (wireType === 5) {
    if (pos + 4 > bytes.length) throw new Error('Truncated protobuf fixed32');
    return pos + 4;
  }
  throw new Error(`Unsupported protobuf wire type: ${wireType}`);
}

function stripIssuerPrefix(name: string, issuer: string): string {
  const trimmedName = name.trim();
  const trimmedIssuer = issuer.trim();
  if (trimmedIssuer && trimmedName.toLowerCase().startsWith(`${trimmedIssuer.toLowerCase()}:`)) {
    return trimmedName.slice(trimmedIssuer.length + 1).trim();
  }
  return trimmedName;
}

function extractEmailHint(displayName: string, name: string): string | null {
  const match = EMAIL_RE.exec(displayName) ?? EMAIL_RE.exec(name);
  return match ? match[0].toLowerCase() : null;
}

function buildOtpauthUri(params: {
  issuer: string;
  displayName: string;
  name: string;
  secret: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
}): string {
  const accountLabel = params.displayName || params.name || 'Account';
  const label = params.issuer ? `${params.issuer}:${accountLabel}` : accountLabel;
  const query = new URLSearchParams({
    secret: params.secret,
    algorithm: params.algorithm,
    digits: String(params.digits),
    period: String(params.period),
  });
  if (params.issuer) query.set('issuer', params.issuer);
  return `otpauth://totp/${encodeURIComponent(label)}?${query.toString()}`;
}

function decodeOtpParameters(bytes: Uint8Array): ParsedQrAccount {
  let secretBytes: Uint8Array = new Uint8Array(0);
  let name = '';
  let issuer = '';
  let algorithmCode = 0;
  let digitsCode = 0;
  let typeCode = 0;

  let pos = 0;
  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    pos = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (fieldNumber === 0) throw new Error('Invalid protobuf field number 0');

    if (wireType === 2 && (fieldNumber === 1 || fieldNumber === 2 || fieldNumber === 3)) {
      const len = readVarint(bytes, pos);
      const size = Number(len.value);
      if (!Number.isSafeInteger(size) || size < 0 || len.next + size > bytes.length) {
        throw new Error('Truncated protobuf OtpParameters field');
      }
      const slice = bytes.subarray(len.next, len.next + size);
      pos = len.next + size;
      if (fieldNumber === 1) secretBytes = slice;
      else if (fieldNumber === 2) name = utf8.decode(slice);
      else issuer = utf8.decode(slice);
      continue;
    }

    if (wireType === 0 && (fieldNumber === 4 || fieldNumber === 5 || fieldNumber === 6 || fieldNumber === 7)) {
      const val = readVarint(bytes, pos);
      pos = val.next;
      if (fieldNumber === 4) algorithmCode = Number(val.value);
      else if (fieldNumber === 5) digitsCode = Number(val.value);
      else if (fieldNumber === 6) typeCode = Number(val.value);
      continue;
    }

    pos = skipField(bytes, pos, wireType);
  }

  const secret = encodeBase32(secretBytes);
  const displayName = stripIssuerPrefix(name, issuer);
  const emailHint = extractEmailHint(displayName, name);

  let algorithm: TotpAlgorithm = 'SHA1';
  let unsupportedReason: string | null = null;
  if (algorithmCode === 0 || algorithmCode === 1) algorithm = 'SHA1';
  else if (algorithmCode === 2) algorithm = 'SHA256';
  else if (algorithmCode === 3) algorithm = 'SHA512';
  else if (algorithmCode === 4) unsupportedReason = '不支持 MD5 算法';
  else unsupportedReason = '不支持的哈希算法';

  let digits: 6 | 8 = 6;
  if (digitsCode === 0 || digitsCode === 1) digits = 6;
  else if (digitsCode === 2) digits = 8;
  else if (!unsupportedReason) unsupportedReason = '仅支持 6 位或 8 位验证码';

  let otpType: 'totp' | 'hotp' = 'totp';
  if (typeCode === 1) {
    otpType = 'hotp';
    unsupportedReason = 'HOTP 暂不支持（仅支持 TOTP）';
  } else if (typeCode !== 0 && typeCode !== 2 && !unsupportedReason) {
    unsupportedReason = '不支持的验证器类型';
  }

  if (secretBytes.length < 4 && !unsupportedReason) {
    unsupportedReason = '验证器密钥过短';
  }

  const period = 30;
  const otpauthUri = unsupportedReason
    ? null
    : buildOtpauthUri({ issuer, displayName, name, secret, algorithm, digits, period });

  return {
    key: `${secret}|${issuer}|${name}|${digits}|${algorithm}|${otpType}`,
    name,
    displayName: displayName || name,
    issuer,
    emailHint,
    secret,
    digits,
    period,
    algorithm,
    otpType,
    otpauthUri,
    unsupportedReason,
  };
}

/** 解码 Google Authenticator 导出的 MigrationPayload protobuf 二进制数据 */
export function decodeGoogleMigrationPayload(bytes: Uint8Array): {
  accounts: ParsedQrAccount[];
  batchIndex: number;
  batchSize: number;
} {
  const accounts: ParsedQrAccount[] = [];
  let batchSize = 1;
  let batchIndex = 0;

  let pos = 0;
  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    pos = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (fieldNumber === 0) throw new Error('Invalid protobuf field number 0');

    if (fieldNumber === 1 && wireType === 2) {
      const len = readVarint(bytes, pos);
      const size = Number(len.value);
      if (!Number.isSafeInteger(size) || size < 0 || len.next + size > bytes.length) {
        throw new Error('Truncated protobuf OtpParameters entry');
      }
      accounts.push(decodeOtpParameters(bytes.subarray(len.next, len.next + size)));
      pos = len.next + size;
      continue;
    }

    if (wireType === 0 && (fieldNumber === 2 || fieldNumber === 3 || fieldNumber === 4 || fieldNumber === 5)) {
      const val = readVarint(bytes, pos);
      pos = val.next;
      if (fieldNumber === 3 && val.value > 0n && val.value <= 1000n) batchSize = Number(val.value);
      else if (fieldNumber === 4 && val.value >= 0n && val.value <= 1000n) batchIndex = Number(val.value);
      continue;
    }

    pos = skipField(bytes, pos, wireType);
  }

  return { accounts, batchIndex, batchSize };
}

/** 解析 otpauth-migration://offline?data=... 或单个 otpauth://totp/... 二维码文本 */
export function parseQrTotpUri(rawText: string): ParsedQrResult {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('Empty QR content');

  if (/^otpauth-migration:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    const data = url.searchParams.get('data');
    if (!data) throw new Error('Missing migration data parameter');
    const bytes = decodeBase64ToBytes(data);
    const decoded = decodeGoogleMigrationPayload(bytes);
    if (decoded.accounts.length === 0) throw new Error('No accounts found in migration payload');
    return {
      kind: 'migration',
      accounts: decoded.accounts,
      batchIndex: decoded.batchIndex,
      batchSize: decoded.batchSize,
    };
  }

  if (/^otpauth:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    if (url.hostname.toLowerCase() !== 'totp') {
      throw new Error('Only time-based TOTP QR codes (otpauth://totp/...) are supported');
    }
    const rawSecret = url.searchParams.get('secret');
    if (!rawSecret) throw new Error('Missing secret parameter');
    const normalizedSecret = rawSecret.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
    decodeBase32(normalizedSecret);

    const digitsParam = url.searchParams.get('digits');
    let digits: 6 | 8 = 6;
    if (digitsParam !== null && digitsParam !== '') {
      const parsedDigits = Number(digitsParam);
      if (parsedDigits !== 6 && parsedDigits !== 8) throw new Error('TOTP digits must be 6 or 8');
      digits = parsedDigits;
    }

    const periodParam = url.searchParams.get('period');
    let period = 30;
    if (periodParam !== null && periodParam !== '') {
      const parsedPeriod = Number(periodParam);
      if (!Number.isInteger(parsedPeriod) || parsedPeriod < 15 || parsedPeriod > 120) {
        throw new Error('TOTP period must be an integer between 15 and 120 seconds');
      }
      period = parsedPeriod;
    }

    const algoParam = url.searchParams.get('algorithm');
    let algorithm: TotpAlgorithm = 'SHA1';
    if (algoParam !== null && algoParam !== '') {
      const upper = algoParam.toUpperCase();
      if (upper !== 'SHA1' && upper !== 'SHA256' && upper !== 'SHA512') {
        throw new Error('TOTP algorithm must be SHA1, SHA256 or SHA512');
      }
      algorithm = upper;
    }

    const rawPath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const paramIssuer = url.searchParams.get('issuer')?.trim() ?? '';
    let issuer = paramIssuer;
    let name = rawPath;
    if (!issuer && rawPath.includes(':')) {
      const sep = rawPath.indexOf(':');
      issuer = rawPath.slice(0, sep).trim();
    }
    const displayName = stripIssuerPrefix(name, issuer) || name;
    const emailHint = extractEmailHint(displayName, name);

    const otpauthUri = buildOtpauthUri({ issuer, displayName, name, secret: normalizedSecret, algorithm, digits, period });
    return {
      kind: 'single',
      batchIndex: 0,
      batchSize: 1,
      accounts: [
        {
          key: `${normalizedSecret}|${issuer}|${name}|${digits}|${algorithm}|totp`,
          name,
          displayName,
          issuer,
          emailHint,
          secret: normalizedSecret,
          digits,
          period,
          algorithm,
          otpType: 'totp',
          otpauthUri,
          unsupportedReason: null,
        },
      ],
    };
  }

  throw new Error('Not a Google Authenticator export or otpauth:// QR code');
}

// ---- 纯 TS SHA-1 / SHA-256 / HMAC（兼容非 HTTPS 的 HTTP 局域网，不依赖 crypto.subtle）----

function rotl(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n));
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function padShaMessage(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const rem = (input.length + 9) % 64;
  const paddedLen = input.length + 9 + (rem === 0 ? 0 : 64 - rem);
  const out = new Uint8Array(paddedLen);
  out.set(input);
  out[input.length] = 0x80;
  const dv = new DataView(out.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  return out;
}

function sha1(input: Uint8Array): Uint8Array {
  const data = padShaMessage(input);
  const dv = new DataView(data.buffer);
  const w = new Uint32Array(80);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(offset + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]!) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30) >>> 0;
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256(input: Uint8Array): Uint8Array {
  const data = padShaMessage(input);
  const dv = new DataView(data.buffer);
  const w = new Uint32Array(64);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);
  return out;
}

function hmac(hashFn: (data: Uint8Array) => Uint8Array, key: Uint8Array, msg: Uint8Array): Uint8Array {
  const blockSize = 64;
  const normalizedKey = key.length > blockSize ? hashFn(key) : key;
  const kPad = new Uint8Array(blockSize);
  kPad.set(normalizedKey);

  const inner = new Uint8Array(blockSize + msg.length);
  const outer = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    inner[i] = kPad[i]! ^ 0x36;
    outer[i] = kPad[i]! ^ 0x5c;
  }
  inner.set(msg, blockSize);
  const innerHash = hashFn(inner);

  const outerInput = new Uint8Array(blockSize + innerHash.length);
  outerInput.set(outer);
  outerInput.set(innerHash, blockSize);
  return hashFn(outerInput);
}

/** 仅用于前端导入弹窗里的实时验证码预览（支持 SHA1/SHA256，纯 JS 不依赖 crypto.subtle） */
export function computePreviewTotp(
  cfg: { secret: string; digits: 6 | 8; period: number; algorithm: TotpAlgorithm },
  nowMs = Date.now(),
): { code: string; remainingSec: number } | null {
  if (cfg.algorithm === 'SHA512') return null;
  let key: Uint8Array;
  try {
    key = decodeBase32(cfg.secret);
  } catch {
    return null;
  }
  const nowSec = Math.floor(nowMs / 1000);
  let counter = BigInt(Math.floor(nowSec / cfg.period));
  const counterBuf = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = Number(counter & 0xffn);
    counter >>= 8n;
  }

  const digest = hmac(cfg.algorithm === 'SHA256' ? sha256 : sha1, key, counterBuf);
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  const code = String(binary % 10 ** cfg.digits).padStart(cfg.digits, '0');
  const remainingSec = cfg.period - (nowSec % cfg.period);
  return { code, remainingSec };
}

export function utf8Bytes(str: string): Uint8Array {
  return utf8Enc.encode(str);
}

const MAIL_PROVIDER_KEYWORDS = [
  'google',
  'gmail',
  'outlook',
  'microsoft',
  'yahoo',
  'icloud',
  'apple',
  'proton',
  'qq',
  '163',
  '126',
  'fastmail',
  'zoho',
];

function mailIssuerScore(entry: ParsedQrAccount, email: string): number {
  const issuer = entry.issuer.trim().toLowerCase();
  if (!issuer) return 2;
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const domainLabel = domain.split('.')[0] ?? '';
  if (domain && (issuer === domain || (domainLabel.length >= 3 && issuer.includes(domainLabel)))) return 3;
  if (MAIL_PROVIDER_KEYWORDS.some((kw) => issuer.includes(kw))) return 2;
  return 1;
}

/** 按邮箱地址自动预填唯一最优绑定建议，不覆盖已有手动选择，也不重复绑定同一邮箱 */
export function suggestAccountBindings(
  entries: ParsedQrAccount[],
  accounts: Array<{ id: number; email: string }>,
  existingBindings: Record<string, number> = {},
): Record<string, number> {
  const next: Record<string, number> = { ...existingBindings };
  const usedAccountIds = new Set<number>(Object.values(next));
  const usedEntryKeys = new Set<string>(Object.keys(next));

  for (const acc of accounts) {
    if (usedAccountIds.has(acc.id)) continue;
    const email = acc.email.toLowerCase();
    const candidates = entries
      .filter((e) => !e.unsupportedReason && e.otpauthUri && !usedEntryKeys.has(e.key) && e.emailHint === email)
      .map((e) => ({ entry: e, score: mailIssuerScore(e, email) }))
      .sort((a, b) => b.score - a.score);

    if (candidates.length === 0) continue;
    if (candidates.length === 1 || candidates[0]!.score > candidates[1]!.score) {
      const winner = candidates[0]!.entry;
      next[winner.key] = acc.id;
      usedAccountIds.add(acc.id);
      usedEntryKeys.add(winner.key);
    }
  }

  return next;
}
