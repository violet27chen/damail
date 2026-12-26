/**
 * 纯本地正则验证码提取（零外部依赖、零 AI 调用）。
 * 从邮件主题和正文前 6000 字符中识别常见一次性验证码（4–8 位数字、Google G-XXXXXX、Steam Guard 字母数字码等），
 * 覆盖中/英/日/韩/德/法/西/葡/意/荷/俄/波/土/印尼/泰/越/阿/希/捷/匈/瑞等多语言表述，
 * 同时尽量过滤链接 token、优惠码、订单号、邮编、年份、价格等误判。
 */

const MAX_BODY_CHARS = 6000;

const BLOCKED_PREFIX_RE =
  /(?:promo|discount|coupon|voucher|gift|referral|invite|zip|postal|area|country|error|status|http|tracking|color|hex|qr|source|bar|hs|swift|iban|sort|routing|tax|product|item|sku|rabatt|gutschein|aktion|bestell|postleitzahl|réduction|cadeau|commande|promocional|descuento|pedido|desconto|encomenda|sconto|promozionale|ordine|korting|bestelling|скидочн|промокод|заказ|индекс|rabatowy|promocyjny|zamówienia|indirim|kupon|sipariş|diskon|pesanan|giảm giá|khuyến mãi|đơn hàng|クーポン|割引|郵便番号|注文番号|优惠券|优惠|折扣|邀请|推荐|邮编|区号|错误|状态|快递|兑换|激活|쿠폰|할인|우편번호|주문번호|配送|注文)\s*(?:code|码|コード|번호|kod|codigo|código)?\s*[:：\-]?\s*$/i;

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

const NEGATIVE_BEFORE_RE = /(?:[$¥€£#©]|(?:^|[^A-Za-z])(?:No\.|Order|Invoice|Bestell|Commande|Pedido|注文|订单|运单)\s*#?)\s*$/i;

const NEGATIVE_AFTER_RE =
  /^(?::\d{2}|-\d{1,2}-|年|元|美元|円|원|руб|€|\$|£|USD\b|CNY\b|JPY\b|KRW\b|px\b|ms\b|KB\b|MB\b|GB\b|分钟|小时|天|秒|分間|時間|日間|분|시간|일|초|минут|часов|дней|Minuten?\b|Stunden?\b|minutos?\b|horas?\b|días?\b|minuti\b|ore\b|menit\b|jam\b|phút\b|giờ\b|minutes?\b|hours?\b|days?\b|seconds?\b)/i;

const GOOGLE_HINT_RE =
  /google|verify|verification|code|验证|登录|安全|認証|確認|ログイン|인증|확인|로그인|vérification|vérifier|connexion|verificación|verificar|verificação|verifica|verifizierung|bestätigung|anmeldung|подтвержд|верифик|вход|weryfikacj|potwierdze|doğrulama|onay|giriş|verificatiecode|bevestiging|kode verifikasi|mã xác nhận|รหัสยืนยัน|التحقق|सत्यापन/i;

/** 多语言「验证码」关键词（正向匹配锚点） */
const OTP_KEYWORD_TERMS = [
  // 中文
  '验证码', '校验码', '动态码', '安全码', '确认码', '登录码', '验证代码', '一次性密码', '一次性验证码', '一次性口令', '动态口令',
  // 英文
  'verification\\s+code', 'verify\\s+code', 'security\\s+code', 'login\\s+code', 'sign[-\\s]?in\\s+code',
  'confirmation\\s+code', 'confirm\\s+code', 'authentication\\s+code', 'auth\\s+code',
  'one[-\\s]?time\\s+(?:pass)?code', 'one[-\\s]?time\\s+password', 'passcode', '2fa\\s+code',
  'otp(?:\\s+code)?', 'access\\s+code', 'pin\\s+code', 'steam\\s+guard(?:\\s+code)?',
  '(?:your|the)\\s+(?:[a-z0-9-]+\\s+){0,2}code',
  // 日文
  '認証\\s*(?:コード|番号)', '確認\\s*(?:コード|番号)', '検証\\s*(?:コード|番号)',
  'ワンタイム\\s*(?:パスワード|コード)', 'ログイン\\s*コード', 'セキュリティ\\s*コード', 'パスコード', '一次性パスワード',
  // 韩文
  '인증\\s*(?:코드|번호)', '확인\\s*코드', '검증\\s*코드', '로그인\\s*코드', '보안\\s*코드',
  '일회용\\s*(?:비밀번호|코드|암호)', '패스코드', '일회성\\s*(?:비밀번호|코드)',
  // 德文
  'verifizierungs\\s*code', 'bestätigungs\\s*code', 'sicherheits\\s*code', 'anmelde\\s*code',
  'login[-\\s]?code', 'einmal\\s*(?:code|passwort)', 'authentifizierungs\\s*code', 'otp[-\\s]?code',
  // 法文
  'code\\s+de\\s+vérification', 'code\\s+de\\s+confirmation', 'code\\s+de\\s+sécurité',
  'code\\s+de\\s+connexion', 'code\\s+d[\'’]authentification', 'code\\s+à\\s+usage\\s+unique',
  'mot\\s+de\\s+passe\\s+à\\s+usage\\s+unique', 'code\\s+otp',
  // 西班牙文
  'código\\s+de\\s+verificación', 'código\\s+de\\s+confirmación', 'código\\s+de\\s+seguridad',
  'código\\s+de\\s+acceso', 'código\\s+de\\s+inicio\\s+de\\s+sesión', 'código\\s+de\\s+un\\s+solo\\s+uso',
  'contraseña\\s+de\\s+un\\s+solo\\s+uso', 'código\\s+otp',
  // 葡萄牙文
  'código\\s+de\\s+verificação', 'código\\s+de\\s+confirmação', 'código\\s+de\\s+segurança',
  'código\\s+de\\s+acesso', 'código\\s+de\\s+login', 'código\\s+de\\s+uso\\s+único',
  'senha\\s+de\\s+uso\\s+único', 'código\\s+otp',
  // 意大利文
  'codice\\s+di\\s+verifica', 'codice\\s+di\\s+conferma', 'codice\\s+di\\s+sicurezza',
  'codice\\s+di\\s+accesso', 'codice\\s+di\\s+autenticazione', 'password\\s+temporanea', 'codice\\s+otp',
  // 荷兰文
  'verificatiecode', 'bevestigingscode', 'veiligheidscode', 'inlogcode', 'eenmalige\\s*code',
  'eenmalig\\s*wachtwoord', 'authenticatiecode',
  // 俄文 / 乌克兰文
  'код\\s+(?:подтверждения|верификации|безопасности|входа|авторизации|доступа)',
  'одноразовый\\s*(?:код|пароль)',
  'код\\s+(?:підтвердження|верифікації|безпеки|входу)',
  'одноразовий\\s*(?:код|пароль)',
  // 波兰文
  'kod\\s+(?:weryfikacyjny|potwierdzenia|bezpieczeństwa|logowania|dostępu)',
  'jednorazowy\\s*(?:kod|hasło)',
  // 土耳其文
  'doğrulama\\s*kodu', 'onay\\s*kodu', 'güvenlik\\s*kodu', 'giriş\\s*kodu',
  'tek\\s+kullanımlık\\s*(?:kod|şifre)',
  // 印尼文 / 马来文
  'kode\\s+(?:verifikasi|konfirmasi|keamanan|masuk|akses|otp)', 'kata\\s+sandi\\s+sekali\\s+pakai',
  // 泰文
  'รหัส(?:ยืนยัน|ตรวจสอบ|ความปลอดภัย|เข้าสู่ระบบ|ใช้ครั้งเดียว)', 'รหัสผ่านใช้ครั้งเดียว',
  // 越南文
  'mã\\s+(?:xác\\s*nhận|xác\\s*thực|bảo\\s*mật|đăng\\s*nhập|một\\s*lần|otp)',
  'mật\\s+khẩu\\s+một\\s+lần',
  // 阿拉伯文
  'رمز\\s+(?:التحقق|التأكيد|الأمان|الدخول)', 'كلمة\\s+مرور\\s+لمرة\\s+واحدة',
  // 希伯来文 / 希腊文 / 印地文
  'קוד\\s+(?:אימות|אישור|בטיחות|כניסה)',
  'κωδικός\\s+(?:επαλήθευσης|επιβεβαίωσης|ασφαλείας|σύνδεσης)',
  'सत्यापन\\s*कोड', 'पुष्टि\\s*कोड', 'सुरक्षा\\s*कोड', 'लॉगिन\\s*कोड', 'एक\\s*बार\\s*का\\s*पासवर्ड',
  // 北欧 / 捷克 / 匈牙利
  'verifieringskod', 'bekräftelsekod', 'säkerhetskod', 'inloggningskod', 'engångskod',
  'bekræftelseskode', 'engangskode', 'verifiseringskode', 'engangskode',
  'ověřovací\\s*kód', 'potvrzovací\\s*kód', 'bezpečnostní\\s*kód', 'přihlašovací\\s*kód', 'jednorázový\\s*kód',
  'ellenőrző\\s*kód', 'megerősítő\\s*kód', 'biztonsági\\s*kód', 'bejelentkezési\\s*kód', 'egyszer\\s+használatos\\s*kód',
];

const OTP_KEYWORD_PATTERN = `(?:${OTP_KEYWORD_TERMS.join('|')})`;
const OTP_KEYWORD_RE = new RegExp(OTP_KEYWORD_PATTERN, 'gi');
const EXPLICIT_ALNUM_KEYWORD_RE = new RegExp(OTP_KEYWORD_PATTERN, 'i');

const REVERSE_EN_RE =
  /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8}|[A-Z0-9]{5,8})(?![A-Za-z0-9])\s+(?:is|est|es|é|è|lautet|ist)\s+(?:your|the|votre|su|seu|Ihr|Dein|il\s+tuo)\s+(?:[A-Za-zÀ-ÿ0-9-]+\s+){0,4}(?:code|código|codice|kod|passcode|otp)\b/gi;

const REVERSE_LOCAL_RE =
  /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8})(?![A-Za-z0-9])\s*(?:是|为|が|は|이|가)?\s*(?:您|你|お客様の|あなたの|귀하의)?[^\n。！!？?]{0,20}(?:验证码|校验码|动态码|安全码|确认码|登录码|認証\s*(?:コード|番号)|確認\s*(?:コード|番号)|인증\s*(?:코드|번호)|인증번호|код\s+(?:подтверждения|верификации|входа)|одноразовый\s*(?:код|пароль))/gi;

const STRONG_CONTEXT_RE = new RegExp(
  `${OTP_KEYWORD_PATTERN}|verify\\s+your|confirm\\s+your\\s+(?:email|account|identity)|邮箱验证|身份验证|登录验证|ログイン認証|アカウント認証|vérifier\\s+votre|verificar\\s+su|verifique\\s+seu|bestätigen\\s+Sie|подтвердите`,
  'i',
);

const FOOTER_MARKER_RE =
  /(?:unsubscribe|退订|©|all\s+rights\s+reserved|版权所有|mountain\s+view,\s*ca|配信停止|수신거부|désinscription|baja|abmelden|отписаться)/i;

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
  OTP_KEYWORD_RE.lastIndex = 0;
  const codeRe = /(?<![A-Za-z0-9])(\d{4}[-\s]\d{4}|\d{3}[-\s]\d{3}|(?:G-)?\d{4,8}|[A-Za-z0-9]{5,8})(?![A-Za-z0-9])/g;
  const separatorOnlyRe = /^[\s:：,，、。．.·•is为是がは이가est es é è ist lautet如下以下ですます입니다]*$/i;

  let kwMatch: RegExpExecArray | null;
  while ((kwMatch = OTP_KEYWORD_RE.exec(text)) !== null) {
    const kwText = kwMatch[0];
    const kwStart = kwMatch.index;
    const kwEnd = kwStart + kwText.length;

    // 过滤 promo code / discount code / tracking code / 优惠码 / 邮编 / クーポンコード 等前缀
    const prefixWindow = text.slice(Math.max(0, kwStart - 20), kwEnd);
    const trailingWord = kwText.match(/(?:code|码|コード|번호|kod|codigo|código)$/i);
    if (trailingWord) {
      const beforeCodeWord = kwText.slice(0, kwText.length - trailingWord[0].length);
      if (BLOCKED_PREFIX_RE.test(beforeCodeWord + ' ')) continue;
    }
    if (isBlockedPrefix(text, kwStart) || BLOCKED_PREFIX_RE.test(prefixWindow.slice(0, -1))) {
      // 仅检查紧邻关键字前的词汇，避免误伤
      if (isBlockedPrefix(text, kwStart)) continue;
    }

    const allowAlnum = EXPLICIT_ALNUM_KEYWORD_RE.test(kwText);
    const sliceEnd = Math.min(text.length, kwEnd + maxGap);
    const windowText = text.slice(kwEnd, sliceEnd);

    // 限制候选前只能是分隔词/空白/标点，或者简短引导语（如 "to verify your account:"、"Ihr Code lautet"）
    codeRe.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = codeRe.exec(windowText)) !== null) {
      const gap = windowText.slice(0, cMatch.index);
      const absStart = kwEnd + cMatch.index;
      const absEnd = absStart + cMatch[0].length;
      if (cMatch.index > maxGap) break;

      // 如果间隔较长且包含句号/链接残片/非引导语，避免抓到后面的时间/邮编/数字
      const cleanGap = gap.replace(
        /(?:to\s+(?:verify|confirm|sign\s*in|log\s*in|complete|continue)|use\s+the\s+following|enter\s+this|here\s+is|below|please|enter|is|est|es|é|è|lautet|ist|your|the|is|请输入|输入|如下|以下|使用|登录|验证|您的|你|的一次性|は|が|です|お客様の|あなたの|이|가|입니다|귀하의)/gi,
        '',
      );
      if (cMatch.index > 24 && !separatorOnlyRe.test(cleanGap)) {
        continue;
      }
      if (cMatch.index <= 24 && /(?:\d|[=/?&])/.test(gap)) {
        continue;
      }
      if (hasNegativeContext(text, absStart, absEnd)) continue;

      const candidate = normalizeCandidate(cMatch[1]!, allowAlnum, allowAlnum && /[:：is为是がは]\s*$/i.test(gap));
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

  REVERSE_LOCAL_RE.lastIndex = 0;
  while ((m = REVERSE_LOCAL_RE.exec(text)) !== null) {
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
