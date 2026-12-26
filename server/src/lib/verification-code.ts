/**
 * 纯本地正则验证码提取（零外部依赖、零 AI 调用）。
 * 从邮件主题和正文前 6000 字符中识别常见一次性验证码（4–8 位数字、Google G-XXXXXX、Steam Guard 字母数字码等），
 * 同时尽量过滤链接 token、优惠码、订单号、邮编、年份、价格等误判。
 */

const MAX_BODY_CHARS = 6000;

const BLOCKED_PREFIX_RE =
  /(?:promo|discount|coupon|voucher|gift|referral|invite|zip|postal|area|country|error|status|http|tracking|color|hex|qr|source|bar|hs|swift|iban|sort|routing|tax|product|item|sku|优惠|折扣|邀请|推荐|邮编|区号|错误|状态|快递|兑换|激活)\s*(?:code|码)?\s*[:：\-]?\s*$/i;

const TECH_TOKEN_BLACKLIST = new Set([
  'UTF8',
  'HTML5',
  'OAUTH2',
  'IMAP4',
  'POP3',
  'SHA256',
  'SHA1',
  'SHA512',
  'HTTP2',
  'TLS12',
  'TLS13',
  'BASE64',
  'WIN10',
  'WIN11',
  'IPV4',
  'IPV6',
  'COVID19',
]);

const US_STATE_PREFIX_RE =
  /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s+$/;

const NEGATIVE_BEFORE_RE = /(?:[$¥€£#©]|(?:^|[^A-Za-z])(?:No\.|Order|Invoice)|订单|运单)\s*$/i;

const NEGATIVE_AFTER_RE = /^(?::\d{2}|-\d{1,2}-|年|元|美元|USD\b|CNY\b|px\b|ms\b|KB\b|MB\b|GB\b|分钟|小时|天|秒|minutes?\b|hours?\b|days?\b|seconds?\b)/i;

const GOOGLE_HINT_RE = /google|verify|verification|code|验证|登录|安全/i;

const OTP_KEYWORD_PATTERN =
  '(?:验证码|校验码|动态码|安全码|确认码|登录码|验证代码|一次性密码|一次性验证码|verification\\s+code|verify\\s+code|security\\s+code|login\\s+code|sign[-\\s]?in\\s+code|confirmation\\s+code|confirm\\s+code|authentication\\s+code|auth\\s+code|one[-\\s]?time\\s+(?:pass)?code|one[-\\s]?time\\s+password|passcode|2fa\\s+code|otp(?:\\s+code)?|access\\s+code|pin\\s+code|steam\\s+guard(?:\\s+code)?|(?:your|the)\\s+(?:[a-z0-9-]+\\s+){0,2}code)';

const EXPLICIT_ALNUM_KEYWORD_RE =
  /(?:验证码|校验码|动态码|安全码|确认码|登录码|验证代码|一次性密码|一次性验证码|verification\s+code|verify\s+code|security\s+code|login\s+code|sign[-\s]?in\s+code|confirmation\s+code|confirm\s+code|authentication\s+code|auth\s+code|one[-\s]?time\s+(?:pass)?code|one[-\s]?time\s+password|passcode|2fa\s+code|otp(?:\s+code)?|access\s+code|pin\s+code|steam\s+guard(?:\s+code)?)/i;

const REVERSE_EN_RE =
  /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8}|[A-Z0-9]{5,8})(?![A-Za-z0-9])\s+is\s+(?:your|the)\s+(?:[A-Za-z0-9-]+\s+){0,4}(?:code|passcode|otp)\b/gi;

const REVERSE_ZH_RE =
  /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8})(?![A-Za-z0-9])\s*(?:是|为)(?:您|你)?(?:的)?[^\n。！!]{0,16}(?:验证码|校验码|动态码|安全码|确认码|登录码)/g;

const STRONG_CONTEXT_RE =
  /(?:验证码|校验码|动态码|安全码|一次性密码|登录验证|邮箱验证|身份验证|verification\s+code|verify\s+your|confirm\s+your\s+(?:email|account|identity)|sign[-\s]?in\s+code|login\s+code|security\s+code|one[-\s]?time\s+(?:pass)?code|passcode|\botp\b|steam\s+guard)/i;

const FOOTER_MARKER_RE = /(?:unsubscribe|退订|©|all\s+rights\s+reserved|版权所有|mountain\s+view,\s*ca)/i;

const NUMERIC_TOKEN_RE = /^(?:G-)?(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|\d{4,8})$/;
const ALNUM_TOKEN_RE = /^[A-Za-z0-9]{5,8}$/;

function sanitize(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/https?:\/\/[^\s<>)\]"']+/gi, ' ')
    .replace(/mailto:[^\s<>)\]"']+/gi, ' ')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, ' ')
    .replace(/<[^>]{1,200}>/g, ' ');
}

function isBlockedPrefix(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 24), index);
  return BLOCKED_PREFIX_RE.test(before);
}

function hasNegativeContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 16), start);
  const after = text.slice(end, Math.min(text.length, end + 16));
  if (NEGATIVE_BEFORE_RE.test(before)) return true;
  if (US_STATE_PREFIX_RE.test(before)) return true;
  if (NEGATIVE_AFTER_RE.test(after)) return true;
  return false;
}

function normalizeCandidate(raw: string, allowAlnum: boolean, allowYear = false): string | null {
  const trimmed = raw.trim();
  const numMatch = NUMERIC_TOKEN_RE.exec(trimmed);
  if (numMatch) {
    const digits = numMatch[1]!.replace(/[-\s]/g, '');
    if (digits.length < 4 || digits.length > 8) return null;
    if (!allowYear && digits.length === 4) {
      const n = Number(digits);
      if (n >= 1900 && n <= 2099) return null;
    }
    return digits;
  }

  if (allowAlnum && ALNUM_TOKEN_RE.test(trimmed)) {
    // 允许小写字母数字混合验证码（如 1830df），必须同时包含字母和数字
    if (!/[A-Za-z]/.test(trimmed) || !/\d/.test(trimmed)) return null;
    if (TECH_TOKEN_BLACKLIST.has(trimmed.toUpperCase())) return null;
    return trimmed;
  }

  return null;
}

function matchKeywordForward(text: string, maxGap: number): string | null {
  const kwRe = new RegExp(OTP_KEYWORD_PATTERN, 'gi');
  const codeRe = /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8}|[A-Za-z0-9]{5,8})(?![A-Za-z0-9])/g;
  const separatorOnlyRe = /^[\s:：,，is为是below如下\-—=「」『』【】()（）"'`*#·.。!！]*$/i;

  let kwMatch: RegExpExecArray | null;
  while ((kwMatch = kwRe.exec(text)) !== null) {
    const kwText = kwMatch[0];
    const kwStart = kwMatch.index;
    const kwEnd = kwStart + kwText.length;

    // 过滤 promo code / discount code / tracking code / 优惠码 / 邮编 等前缀
    const prefixWindow = text.slice(Math.max(0, kwStart - 20), kwEnd);
    const trailingWord = kwText.match(/(?:code|码)$/i);
    if (trailingWord) {
      const beforeCodeWord = kwText.slice(0, kwText.length - trailingWord[0].length);
      if (/(?:promo|discount|coupon|voucher|gift|referral|invite|zip|postal|area|country|error|status|http|tracking|color|hex|qr|source|bar|hs|swift|iban|sort|routing|tax|product|item|sku|优惠|折扣|邀请|推荐|邮编|区号|错误|状态|快递|兑换|激活)\s*$/i.test(beforeCodeWord)) {
        continue;
      }
    }
    if (isBlockedPrefix(text, kwStart) || BLOCKED_PREFIX_RE.test(prefixWindow.slice(0, -1))) {
      // 仅检查紧邻关键字前的词汇，避免误伤
      if (isBlockedPrefix(text, kwStart)) continue;
    }

    const allowAlnum = EXPLICIT_ALNUM_KEYWORD_RE.test(kwText);
    const sliceEnd = Math.min(text.length, kwEnd + maxGap);
    const windowText = text.slice(kwEnd, sliceEnd);

    // 限制候选前只能是分隔词/空白/标点，或者简短引导语（如 "to verify your account:"）
    codeRe.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = codeRe.exec(windowText)) !== null) {
      const gap = windowText.slice(0, cMatch.index);
      const absStart = kwEnd + cMatch.index;
      const absEnd = absStart + cMatch[0].length;
      if (gap.length > maxGap) break;

      // 如果间隔较长且包含句号/链接残片/非引导语，避免抓到后面的时间/邮编/数字
      const cleanGap = gap.replace(
        /(?:to\s+(?:verify|confirm|sign\s*in|log\s*in|complete|continue)|use\s+the\s+following|enter\s+this|here\s+is|below|please|enter|请输入|输入|如下|以下|使用|登录|验证|您的|你的|一次性)/gi,
        '',
      );
      if (cMatch.index > 24 && !separatorOnlyRe.test(cleanGap)) {
        continue;
      }
      if (cMatch.index <= 24 && /(?:\d|[=/?&])/.test(gap)) {
        continue;
      }
      if (hasNegativeContext(text, absStart, absEnd)) continue;

      const candidate = normalizeCandidate(cMatch[1]!, allowAlnum, allowAlnum && /[:：is为是]\s*$/i.test(gap));
      if (candidate) return candidate;
    }
  }
  return null;
}

function matchReverse(text: string): string | null {
  REVERSE_EN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REVERSE_EN_RE.exec(text)) !== null) {
    const absStart = m.index;
    const absEnd = absStart + m[1]!.length;
    if (hasNegativeContext(text, absStart, absEnd)) continue;
    const candidate = normalizeCandidate(m[1]!, true);
    if (candidate) return candidate;
  }

  REVERSE_ZH_RE.lastIndex = 0;
  while ((m = REVERSE_ZH_RE.exec(text)) !== null) {
    const absStart = m.index;
    const absEnd = absStart + m[1]!.length;
    if (hasNegativeContext(text, absStart, absEnd)) continue;
    const candidate = normalizeCandidate(m[1]!, false);
    if (candidate) return candidate;
  }
  return null;
}

function matchStandaloneLine(body: string): string | null {
  const lines = body.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (FOOTER_MARKER_RE.test(line)) break;
    if (hasNegativeContext(line, 0, line.length)) continue;
    const candidate = normalizeCandidate(line, true, false);
    if (candidate) return candidate;
  }
  return null;
}

/** 从邮件主题与正文（前 6000 字符）提取验证码；无法可靠识别时返回 null */
export function extractVerificationCode(subject: string | null | undefined, body: string | null | undefined): string | null {
  const cleanSubject = sanitize(subject ?? '');
  const cleanBody = sanitize((body ?? '').slice(0, MAX_BODY_CHARS));
  const combined = `${cleanSubject}\n${cleanBody}`;

  // Stage 1: Google 风格的 G-XXXXXX（区分大小写）
  if (GOOGLE_HINT_RE.test(combined)) {
    const gMatch = /(?<![A-Za-z0-9])G-(\d{6})(?![A-Za-z0-9])/.exec(combined);
    if (gMatch) return gMatch[1]!;
  }

  // Stage 2: 主题中的正向或反向匹配
  if (cleanSubject) {
    const subjHit = matchKeywordForward(cleanSubject, 35) ?? matchReverse(cleanSubject);
    if (subjHit) return subjHit;
  }

  // Stage 3: 正文中紧邻关键词的正向或反向匹配
  if (cleanBody) {
    const bodyHit = matchKeywordForward(cleanBody, 80) ?? matchReverse(cleanBody);
    if (bodyHit) return bodyHit;
  }

  // Stage 4: 强验证码语境下的独立验证码行（页脚标记之前）
  if (cleanBody && STRONG_CONTEXT_RE.test(combined)) {
    const lineHit = matchStandaloneLine(cleanBody);
    if (lineHit) return lineHit;
  }

  return null;
}
