import { createHmac } from 'node:crypto';
import { L } from '../i18n/context.js';

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';
export type TotpConfig = {
  secret: string;
  digits: 6 | 8;
  period: number;
  algorithm: TotpAlgorithm;
};
export type TotpCode = {
  code: string;
  digits: 6 | 8;
  period: number;
  remainingSec: number;
  expiresAt: number;
  serverTimeMs: number;
};

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const invalidSecretError = () =>
  new Error(L('验证器密钥格式不正确，请填写有效的 Base32 密钥或 otpauth:// 链接', 'Invalid authenticator secret. Enter a valid Base32 secret or otpauth:// URI'));

/** 解析 RFC 4648 Base32 字符串为原始字节（忽略空格、连字符和尾部填充 =） */
export function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
  if (!cleaned) throw invalidSecretError();

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw invalidSecretError();
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  const key = Buffer.from(bytes);
  if (key.length < 4) throw invalidSecretError();
  return key;
}

/** 解析用户输入的 Base32 密钥或 otpauth://totp/... URI */
export function parseTotpInput(raw: string): TotpConfig {
  const trimmed = raw.trim();
  if (!trimmed) throw invalidSecretError();

  let rawSecret = trimmed;
  let digits: 6 | 8 = 6;
  let period = 30;
  let algorithm: TotpAlgorithm = 'SHA1';

  if (/^otpauth:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw invalidSecretError();
    }
    if (url.hostname.toLowerCase() !== 'totp') {
      throw new Error(L('仅支持基于时间的 TOTP 验证器链接（otpauth://totp/...）', 'Only time-based TOTP URIs (otpauth://totp/...) are supported'));
    }
    const secretParam = url.searchParams.get('secret');
    if (!secretParam) throw invalidSecretError();
    rawSecret = secretParam;

    const digitsParam = url.searchParams.get('digits');
    if (digitsParam !== null && digitsParam !== '') {
      const parsedDigits = Number(digitsParam);
      if (parsedDigits !== 6 && parsedDigits !== 8) {
        throw new Error(L('验证器位数仅支持 6 位或 8 位', 'TOTP digits must be 6 or 8'));
      }
      digits = parsedDigits;
    }

    const periodParam = url.searchParams.get('period');
    if (periodParam !== null && periodParam !== '') {
      const parsedPeriod = Number(periodParam);
      if (!Number.isInteger(parsedPeriod) || parsedPeriod < 15 || parsedPeriod > 120) {
        throw new Error(L('验证器周期必须在 15 到 120 秒之间', 'TOTP period must be an integer between 15 and 120 seconds'));
      }
      period = parsedPeriod;
    }

    const algoParam = url.searchParams.get('algorithm');
    if (algoParam !== null && algoParam !== '') {
      const upper = algoParam.toUpperCase();
      if (upper !== 'SHA1' && upper !== 'SHA256' && upper !== 'SHA512') {
        throw new Error(L('验证器算法仅支持 SHA1 / SHA256 / SHA512', 'TOTP algorithm must be SHA1, SHA256 or SHA512'));
      }
      algorithm = upper;
    }
  }

  const normalizedSecret = rawSecret.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
  decodeBase32(normalizedSecret);
  return { secret: normalizedSecret, digits, period, algorithm };
}

/** 按 RFC 6238 / RFC 4226 生成当前 TOTP 动态验证码 */
export function generateTotp(cfg: TotpConfig, nowMs = Date.now()): TotpCode {
  const nowSec = Math.floor(nowMs / 1000);
  const counter = Math.floor(nowSec / cfg.period);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const key = decodeBase32(cfg.secret);
  const hmac = createHmac(cfg.algorithm.toLowerCase(), key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const code = String(binary % 10 ** cfg.digits).padStart(cfg.digits, '0');
  const remainingSec = cfg.period - (nowSec % cfg.period);
  const expiresAt = (counter + 1) * cfg.period * 1000;

  return {
    code,
    digits: cfg.digits,
    period: cfg.period,
    remainingSec,
    expiresAt,
    serverTimeMs: nowMs,
  };
}
