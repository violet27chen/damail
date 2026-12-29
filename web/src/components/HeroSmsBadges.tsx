import { useEffect, useState, type ReactNode } from 'react';
import { findRegionPreset } from '../lib/regions';
import { RegionFlag } from './RegionBadge';

export type HeroSmsCountryLike = {
  id: number;
  eng?: string | null;
  chn?: string | null;
  name?: string | null;
};

/**
 * HeroSMS（兼容 SMS-Activate）国家英文名中常见非标准写法到 ISO 3166-1 alpha-2 的映射
 */
const COUNTRY_NAME_OVERRIDES: Record<string, string> = {
  'usa (virtual)': 'US',
  'usa': 'US',
  'united states': 'US',
  'united states (virtual)': 'US',
  'england': 'GB',
  'uk': 'GB',
  'united kingdom': 'GB',
  'great britain': 'GB',
  'russia': 'RU',
  'russian federation': 'RU',
  'czech': 'CZ',
  'czech republic': 'CZ',
  'ivory coast': 'CI',
  "cote d'ivoire": 'CI',
  'dr congo': 'CD',
  'democratic republic of the congo': 'CD',
  'congo': 'CG',
  'republic of the congo': 'CG',
  'reunion': 'RE',
  'swaziland': 'SZ',
  'eswatini': 'SZ',
  'east timor': 'TL',
  'timor-leste': 'TL',
  'cape verde': 'CV',
  'burma': 'MM',
  'myanmar': 'MM',
  'macao': 'MO',
  'macau': 'MO',
  'hong kong': 'HK',
  'taiwan': 'TW',
  'south korea': 'KR',
  'korea': 'KR',
  'north korea': 'KP',
  'north macedonia': 'MK',
  'macedonia': 'MK',
  'laos': 'LA',
  'syria': 'SY',
  'iran': 'IR',
  'venezuela': 'VE',
  'bolivia': 'BO',
  'tanzania': 'TZ',
  'moldova': 'MD',
  'vietnam': 'VN',
  'viet nam': 'VN',
  'turkey': 'TR',
  'turkiye': 'TR',
  'palestine': 'PS',
  'kosovo': 'XK',
  'curacao': 'CW',
  'bosnia': 'BA',
  'bosnia and herzegovina': 'BA',
  'trinidad and tobago': 'TT',
  'trinidad': 'TT',
  'saint kitts and nevis': 'KN',
  'saint lucia': 'LC',
  'saint vincent and the grenadines': 'VC',
  'antigua and barbuda': 'AG',
  'sao tome and principe': 'ST',
  'central african republic': 'CF',
  'equatorial guinea': 'GQ',
  'papua new guinea': 'PG',
  'solomon islands': 'SB',
  'brunei': 'BN',
  'uae': 'AE',
  'united arab emirates': 'AE',
  'saudi arabia': 'SA',
  'south africa': 'ZA',
  'new zealand': 'NZ',
  'dominican republic': 'DO',
  'el salvador': 'SV',
  'costa rica': 'CR',
  'puerto rico': 'PR',
  'sri lanka': 'LK',
  'netherlands': 'NL',
  'holland': 'NL',
  'philippines': 'PH',
  'indonesia': 'ID',
  'malaysia': 'MY',
  'singapore': 'SG',
  'thailand': 'TH',
  'japan': 'JP',
  'china': 'CN',
  'india': 'IN',
  'germany': 'DE',
  'france': 'FR',
  'italy': 'IT',
  'spain': 'ES',
  'portugal': 'PT',
  'poland': 'PL',
  'ukraine': 'UA',
  'canada': 'CA',
  'mexico': 'MX',
  'brazil': 'BR',
  'argentina': 'AR',
  'colombia': 'CO',
  'chile': 'CL',
  'peru': 'PE',
  'australia': 'AU',
};

export function resolveHeroSmsCountryIso(meta?: HeroSmsCountryLike | null): string | null {
  if (!meta) return null;
  const candidates = [meta.eng, meta.chn, meta.name].filter((s): s is string => Boolean(s && s.trim()));
  for (const raw of candidates) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (COUNTRY_NAME_OVERRIDES[lower]) return COUNTRY_NAME_OVERRIDES[lower];
    // 去掉括号后缀如 "USA (virtual)" / "Canada (virtual)"
    const stripped = lower.replace(/\s*\([^)]*\)\s*/g, '').trim();
    if (stripped && COUNTRY_NAME_OVERRIDES[stripped]) return COUNTRY_NAME_OVERRIDES[stripped];

    const preset = findRegionPreset(trimmed) ?? (stripped ? findRegionPreset(stripped) : null);
    if (preset) return preset.code;
  }
  return null;
}

export function HeroSmsCountryFlag({ id, iso, size = 'sm' }: { id: number; iso: string | null; size?: 'sm' | 'md' }) {
  const [remoteFailed, setRemoteFailed] = useState(false);
  useEffect(() => {
    setRemoteFailed(false);
  }, [id, iso]);

  if (iso) return <RegionFlag code={iso} size={size} />;
  const width = size === 'md' ? 20 : 16;
  const height = size === 'md' ? 15 : 12;
  if (!remoteFailed) {
    return (
      <img
        src={`/api/admin/herosms/icon/country/${id}`}
        alt=""
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        onError={() => setRemoteFailed(true)}
        style={{
          display: 'inline-block',
          flex: 'none',
          width,
          height,
          objectFit: 'cover',
          borderRadius: 2,
          boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.12)',
          verticalAlign: 'middle',
        }}
      />
    );
  }
  return <RegionFlag code={null} size={size} />;
}

export function HeroSmsCountryLabel({
  meta,
  id,
  zh,
  size = 'sm',
}: {
  meta?: HeroSmsCountryLike | null;
  id: number | null | undefined;
  zh: boolean;
  size?: 'sm' | 'md';
}) {
  if (id === null || id === undefined) return <span>—</span>;
  const iso = resolveHeroSmsCountryIso(meta);
  const name = meta ? (zh ? meta.chn || meta.eng || meta.name : meta.eng || meta.chn || meta.name) : null;
  const text = name ? `${name} (${id})` : String(id);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <HeroSmsCountryFlag id={id} iso={iso} size={size} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</span>
    </span>
  );
}

type BrandKey =
  | 'telegram'
  | 'google'
  | 'whatsapp'
  | 'instagram'
  | 'facebook'
  | 'x'
  | 'discord'
  | 'openai'
  | 'claude'
  | 'microsoft'
  | 'apple'
  | 'amazon'
  | 'tiktok'
  | 'vk'
  | 'paypal'
  | 'linkedin'
  | 'uber'
  | 'wechat'
  | 'line'
  | 'viber'
  | 'signal'
  | 'snapchat'
  | 'steam'
  | 'yahoo'
  | 'naver'
  | 'kakao'
  | 'yandex'
  | 'shopee'
  | 'ebay'
  | 'netflix'
  | 'spotify'
  | 'github'
  | 'reddit'
  | 'twitch'
  | 'airbnb'
  | 'tinder'
  | 'binance'
  | 'alipay'
  | 'ok';

const CODE_TO_BRAND: Record<string, BrandKey> = {
  tg: 'telegram',
  go: 'google',
  wa: 'whatsapp',
  ig: 'instagram',
  fb: 'facebook',
  tw: 'x',
  ds: 'discord',
  dr: 'openai',
  oi: 'openai',
  ac: 'claude',
  mm: 'microsoft',
  wx: 'apple',
  am: 'amazon',
  lf: 'tiktok',
  vk: 'vk',
  ts: 'paypal',
  tn: 'linkedin',
  ub: 'uber',
  wb: 'wechat',
  me: 'line',
  vi: 'viber',
  bw: 'signal',
  fu: 'snapchat',
  mt: 'steam',
  mb: 'yahoo',
  nv: 'naver',
  kt: 'kakao',
  ya: 'yandex',
  ka: 'shopee',
  dh: 'ebay',
  nf: 'netflix',
  alj: 'spotify',
  gh: 'github',
  rd: 'reddit',
  hb: 'twitch',
  uk: 'airbnb',
  oi_tinder: 'tinder',
  hw: 'alipay',
  ok: 'ok',
};

const NAME_MATCHERS: Array<[RegExp, BrandKey]> = [
  [/telegram/i, 'telegram'],
  [/google|gmail|youtube/i, 'google'],
  [/whatsapp/i, 'whatsapp'],
  [/instagram/i, 'instagram'],
  [/facebook/i, 'facebook'],
  [/twitter|\bx\.com\b|^x$/i, 'x'],
  [/discord/i, 'discord'],
  [/openai|chatgpt/i, 'openai'],
  [/claude|anthropic/i, 'claude'],
  [/microsoft|outlook|hotmail|azure/i, 'microsoft'],
  [/apple|icloud/i, 'apple'],
  [/amazon/i, 'amazon'],
  [/tiktok|douyin/i, 'tiktok'],
  [/\bvk\b|vkontakte/i, 'vk'],
  [/paypal/i, 'paypal'],
  [/linkedin/i, 'linkedin'],
  [/\buber\b/i, 'uber'],
  [/wechat|weixin/i, 'wechat'],
  [/\bline\b/i, 'line'],
  [/viber/i, 'viber'],
  [/signal/i, 'signal'],
  [/snapchat/i, 'snapchat'],
  [/steam/i, 'steam'],
  [/yahoo/i, 'yahoo'],
  [/naver/i, 'naver'],
  [/kakao/i, 'kakao'],
  [/yandex/i, 'yandex'],
  [/shopee/i, 'shopee'],
  [/ebay/i, 'ebay'],
  [/netflix/i, 'netflix'],
  [/spotify/i, 'spotify'],
  [/github/i, 'github'],
  [/reddit/i, 'reddit'],
  [/twitch/i, 'twitch'],
  [/airbnb/i, 'airbnb'],
  [/tinder/i, 'tinder'],
  [/binance/i, 'binance'],
  [/alipay/i, 'alipay'],
  [/odnoklassniki|\bok\.ru\b/i, 'ok'],
];

function resolveBrandKey(code?: string | null, name?: string | null): BrandKey | null {
  if (name) {
    for (const [re, key] of NAME_MATCHERS) {
      if (re.test(name)) return key;
    }
  }
  if (code) {
    const k = code.trim().toLowerCase();
    if (CODE_TO_BRAND[k]) return CODE_TO_BRAND[k];
  }
  return null;
}

function renderBrandSvg(brand: BrandKey, px: number): ReactNode {
  const base = {
    width: px,
    height: px,
    display: 'inline-block',
    flex: 'none',
    verticalAlign: 'middle',
  } as const;

  switch (brand) {
    case 'telegram':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#26A5E4" />
          <path d="M5.5 11.7l11.6-4.5c.54-.2 1.02.13.84.95l-1.98 9.3c-.15.66-.54.82-1.1.51l-3.03-2.24-1.46 1.41c-.16.16-.3.3-.62.3l.22-3.09 5.63-5.08c.24-.22-.05-.34-.38-.13l-6.96 4.38-3-.94c-.65-.2-.66-.65.14-.97z" fill="#fff" />
        </svg>
      );
    case 'google':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#fff" stroke="#e5e7eb" />
          <path d="M19.8 12.2c0-.6-.05-1.18-.15-1.74H12v3.29h4.38a3.74 3.74 0 0 1-1.62 2.46v2.04h2.63c1.54-1.42 2.41-3.51 2.41-6.05z" fill="#4285F4" />
          <path d="M12 20c2.2 0 4.04-.73 5.39-1.97l-2.63-2.04c-.73.49-1.66.78-2.76.78-2.12 0-3.92-1.43-4.56-3.36H4.72v2.11A8 8 0 0 0 12 20z" fill="#34A853" />
          <path d="M7.44 13.41a4.8 4.8 0 0 1 0-2.82V8.48H4.72a8 8 0 0 0 0 7.04l2.72-2.11z" fill="#FBBC05" />
          <path d="M12 7.23c1.2 0 2.27.41 3.12 1.22l2.34-2.34C16.03 4.78 14.2 4 12 4a8 8 0 0 0-7.28 4.48l2.72 2.11C8.08 8.66 9.88 7.23 12 7.23z" fill="#EA4335" />
        </svg>
      );
    case 'whatsapp':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#25D366" />
          <path d="M12 5a6.9 6.9 0 0 0-5.95 10.38L5.2 19l3.73-.97A6.9 6.9 0 1 0 12 5zm3.78 9.65c-.16.45-.94.86-1.3.91-.34.05-.77.07-1.24-.08-.29-.09-.66-.21-1.13-.42-1.98-.85-3.27-2.84-3.37-2.97-.1-.13-.8-1.07-.8-2.04 0-.97.51-1.45.69-1.65.18-.2.4-.25.53-.25h.38c.12 0 .28-.04.44.34.16.39.55 1.35.6 1.45.05.1.08.22.02.35-.07.13-.1.22-.2.33-.1.12-.21.26-.3.35-.1.1-.2.21-.09.41.12.2.52.86 1.12 1.39.77.69 1.42.9 1.62 1 .2.1.32.08.43-.05.12-.13.5-.58.63-.78.13-.2.26-.17.45-.1.18.07 1.17.55 1.37.65.2.1.33.15.38.23.05.08.05.48-.11.93z" fill="#fff" />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <defs>
            <linearGradient id="ig-g" x1="0" y1="24" x2="24" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FD5949" />
              <stop offset="50%" stopColor="#D6249F" />
              <stop offset="100%" stopColor="#285AEB" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="6" fill="url(#ig-g)" />
          <rect x="6" y="6" width="12" height="12" rx="3.4" fill="none" stroke="#fff" strokeWidth="1.7" />
          <circle cx="12" cy="12" r="2.8" fill="none" stroke="#fff" strokeWidth="1.7" />
          <circle cx="15.7" cy="8.3" r="0.9" fill="#fff" />
        </svg>
      );
    case 'facebook':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#1877F2" />
          <path d="M13.5 19v-6.2h2.1l.32-2.4H13.5V8.86c0-.7.2-1.18 1.2-1.18h1.28V5.54c-.22-.03-.98-.1-1.86-.1-1.84 0-3.1 1.12-3.1 3.18v1.78H8.95v2.4h2.07V19h2.48z" fill="#fff" />
        </svg>
      );
    case 'x':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#111827" />
          <path d="M13.3 10.9L18.1 5.5h-1.15l-4.15 4.7-3.32-4.7H5.6l5.03 7.12-5.03 5.68h1.15l4.38-4.96 3.5 4.96h3.88l-5.21-7.4zm-1.57 1.78l-.51-.72L7.16 6.3h1.76l3.3 4.61.51.72 4.29 6h-1.76l-3.53-4.95z" fill="#fff" />
        </svg>
      );
    case 'discord':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#5865F2" />
          <path d="M17.3 7.4a12.5 12.5 0 0 0-3.1-.96c-.13.24-.29.56-.4.82a11.5 11.5 0 0 0-3.6 0c-.11-.26-.27-.58-.4-.82a12.5 12.5 0 0 0-3.1.96C4.73 10.35 4.2 13.22 4.46 16.05a12.7 12.7 0 0 0 3.8 1.92c.3-.42.58-.86.81-1.33-.44-.17-.87-.37-1.27-.61.11-.08.21-.16.31-.25 2.45 1.13 5.1 1.13 7.52 0 .1.09.2.17.31.25-.4.24-.83.44-1.27.61.23.47.51.91.81 1.33a12.7 12.7 0 0 0 3.8-1.92c.32-3.28-.54-6.12-1.98-8.65zM9.6 14.3c-.74 0-1.34-.68-1.34-1.5s.59-1.5 1.34-1.5c.75 0 1.35.68 1.34 1.5 0 .82-.59 1.5-1.34 1.5zm4.8 0c-.74 0-1.34-.68-1.34-1.5s.59-1.5 1.34-1.5c.75 0 1.35.68 1.34 1.5 0 .82-.59 1.5-1.34 1.5z" fill="#fff" />
        </svg>
      );
    case 'openai':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#10A37F" />
          <g fill="none" stroke="#fff" strokeWidth="1.45" strokeLinejoin="round">
            <circle cx="12" cy="8.5" r="3.2" />
            <circle cx="15" cy="10.25" r="3.2" />
            <circle cx="15" cy="13.75" r="3.2" />
            <circle cx="12" cy="15.5" r="3.2" />
            <circle cx="9" cy="13.75" r="3.2" />
            <circle cx="9" cy="10.25" r="3.2" />
          </g>
        </svg>
      );
    case 'claude':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#D97757" />
          <path d="M12 5v14M5 12h14M7.05 7.05l9.9 9.9M16.95 7.05l-9.9 9.9" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
    case 'microsoft':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#fff" stroke="#e5e7eb" />
          <rect x="5" y="5" width="6.3" height="6.3" fill="#F25022" />
          <rect x="12.7" y="5" width="6.3" height="6.3" fill="#7FBA00" />
          <rect x="5" y="12.7" width="6.3" height="6.3" fill="#00A4EF" />
          <rect x="12.7" y="12.7" width="6.3" height="6.3" fill="#FFB900" />
        </svg>
      );
    case 'apple':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#111827" />
          <path d="M15.4 12.6c0-1.6 1.3-2.4 1.36-2.44-.74-1.08-1.9-1.23-2.31-1.25-.98-.1-1.92.58-2.42.58-.5 0-1.27-.57-2.1-.55-1.08.02-2.08.63-2.63 1.6-1.13 1.96-.29 4.86.8 6.45.54.78 1.18 1.65 2.02 1.62.81-.03 1.12-.52 2.1-.52.98 0 1.26.52 2.11.5.87-.01 1.43-.79 1.96-1.57.62-.9.87-1.77.89-1.82-.02-.01-1.78-.68-1.78-2.6zM13.8 7.8c.45-.54.75-1.3.67-2.05-.64.03-1.43.43-1.89.97-.41.48-.77 1.25-.67 1.99.72.06 1.45-.37 1.89-.91z" fill="#fff" />
        </svg>
      );
    case 'amazon':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#232F3E" />
          <text x="12" y="13.5" textAnchor="middle" fill="#fff" fontSize="11" fontWeight="700" fontFamily="system-ui, sans-serif">a</text>
          <path d="M6.5 16.2c3.2 2 7.8 2 11 0" fill="none" stroke="#FF9900" strokeWidth="1.7" strokeLinecap="round" />
          <path d="M16.2 15.2l1.6.9-.8 1.5" fill="none" stroke="#FF9900" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#010101" />
          <path d="M14.8 6h-2v8.4a2.1 2.1 0 1 1-1.5-2V10.3a4.2 4.2 0 1 0 3.5 4.1V10a5.3 5.3 0 0 0 3.1 1V8.9a3.1 3.1 0 0 1-3.1-2.9z" fill="#25F4EE" transform="translate(-0.6,-0.5)" />
          <path d="M14.8 6h-2v8.4a2.1 2.1 0 1 1-1.5-2V10.3a4.2 4.2 0 1 0 3.5 4.1V10a5.3 5.3 0 0 0 3.1 1V8.9a3.1 3.1 0 0 1-3.1-2.9z" fill="#FE2C55" transform="translate(0.6,0.5)" />
          <path d="M14.8 6h-2v8.4a2.1 2.1 0 1 1-1.5-2V10.3a4.2 4.2 0 1 0 3.5 4.1V10a5.3 5.3 0 0 0 3.1 1V8.9a3.1 3.1 0 0 1-3.1-2.9z" fill="#fff" />
        </svg>
      );
    case 'vk':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#0077FF" />
          <text x="12" y="15.5" textAnchor="middle" fill="#fff" fontSize="10.5" fontWeight="800" fontFamily="system-ui, sans-serif">VK</text>
        </svg>
      );
    case 'paypal':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#003087" />
          <path d="M9.5 6.5h4.3c2.1 0 3.4 1.1 3.1 3.1-.3 2.1-1.8 3.2-4 3.2h-1.6l-.8 4.7H8l1.5-11z" fill="#fff" />
          <path d="M11.6 9.5h3.6c1.6 0 2.6.8 2.4 2.3-.2 1.6-1.4 2.5-3.1 2.5h-1.2l-.6 3.7h-2l.9-8.5z" fill="#009CDE" />
        </svg>
      );
    case 'linkedin':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#0A66C2" />
          <text x="12" y="16" textAnchor="middle" fill="#fff" fontSize="11.5" fontWeight="800" fontFamily="system-ui, sans-serif">in</text>
        </svg>
      );
    case 'uber':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#000" />
          <text x="12" y="15.5" textAnchor="middle" fill="#fff" fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">Uber</text>
        </svg>
      );
    case 'wechat':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#07C160" />
          <ellipse cx="9.8" cy="10.5" rx="4.8" ry="3.8" fill="#fff" />
          <ellipse cx="14.6" cy="13.8" rx="4.2" ry="3.3" fill="#e6f9ef" stroke="#07C160" strokeWidth="0.7" />
          <circle cx="8.3" cy="9.9" r="0.7" fill="#07C160" />
          <circle cx="11.2" cy="9.9" r="0.7" fill="#07C160" />
          <circle cx="13.4" cy="13.4" r="0.6" fill="#07C160" />
          <circle cx="15.8" cy="13.4" r="0.6" fill="#07C160" />
        </svg>
      );
    case 'line':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#06C755" />
          <ellipse cx="12" cy="11.2" rx="6.6" ry="5.2" fill="#fff" />
          <text x="12" y="13.4" textAnchor="middle" fill="#06C755" fontSize="6.4" fontWeight="800" fontFamily="system-ui, sans-serif">LINE</text>
        </svg>
      );
    case 'viber':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#7360F2" />
          <path d="M12 6c-3.6 0-6.2 2.2-6.2 5.4 0 1.8.8 3.2 2.2 4.1V18l2.4-1.3c.5.1 1 .2 1.6.2 3.6 0 6.2-2.2 6.2-5.5C18.2 8.2 15.6 6 12 6z" fill="#fff" />
        </svg>
      );
    case 'signal':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#3A76F0" />
          <circle cx="12" cy="12" r="5.6" fill="#fff" />
          <circle cx="12" cy="12" r="7.5" fill="none" stroke="#fff" strokeWidth="1.2" strokeDasharray="2.5 2" />
        </svg>
      );
    case 'snapchat':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#FFFC00" stroke="#e5e7eb" />
          <path d="M12 6.5c-2.2 0-3.7 1.5-3.7 3.8v1.8c-.5.2-1 .4-1 .8s.7.6 1.1.7c-.2.9-1 1.7-2 2 .3.4 1.3.7 2 .8.3.6 1.1 1.1 3.6 1.1s3.3-.5 3.6-1.1c.7-.1 1.7-.4 2-.8-1-.3-1.8-1.1-2-2 .4-.1 1.1-.3 1.1-.7s-.5-.6-1-.8v-1.8c0-2.3-1.5-3.8-3.7-3.8z" fill="#fff" stroke="#111" strokeWidth="1" />
        </svg>
      );
    case 'steam':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#171A21" />
          <circle cx="15" cy="9.5" r="2.7" fill="none" stroke="#fff" strokeWidth="1.6" />
          <circle cx="9.2" cy="14.8" r="2.1" fill="none" stroke="#fff" strokeWidth="1.5" />
          <path d="M11 13.5l2.5-2.3M5 13l3 1.2" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'yahoo':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#6001D2" />
          <text x="12" y="16" textAnchor="middle" fill="#fff" fontSize="11.5" fontWeight="800" fontFamily="system-ui, sans-serif">y!</text>
        </svg>
      );
    case 'naver':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#03C75A" />
          <path d="M14.3 12.6L9.5 6.5H6.8v11h2.9v-6.1l4.8 6.1h2.7v-11h-2.9v6.1z" fill="#fff" />
        </svg>
      );
    case 'kakao':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#FEE500" />
          <ellipse cx="12" cy="11.3" rx="6.5" ry="5" fill="#3C1E1E" />
          <path d="M9.5 15.2l-.9 3 3-2" fill="#3C1E1E" />
        </svg>
      );
    case 'yandex':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#FC3F1D" />
          <text x="12" y="16.5" textAnchor="middle" fill="#fff" fontSize="13" fontWeight="800" fontFamily="system-ui, sans-serif">Я</text>
        </svg>
      );
    case 'shopee':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#EE4D2D" />
          <text x="12" y="16.2" textAnchor="middle" fill="#fff" fontSize="12.5" fontWeight="800" fontFamily="system-ui, sans-serif">S</text>
        </svg>
      );
    case 'ebay':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#fff" stroke="#e5e7eb" />
          <text x="12" y="15.2" textAnchor="middle" fill="#E53238" fontSize="8.5" fontWeight="800" fontFamily="system-ui, sans-serif">eBay</text>
        </svg>
      );
    case 'netflix':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#141414" />
          <path d="M8 5.5h2.6l3.4 9.2V5.5H16v13h-2.5L10 9.3v9.2H8v-13z" fill="#E50914" />
        </svg>
      );
    case 'spotify':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#1DB954" />
          <path d="M6.8 9.6c3.2-1 7.2-.8 10.4.8M7.6 12.7c2.7-.8 6-.6 8.6.7M8.5 15.6c2.1-.6 4.8-.5 7 .6" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'github':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#181717" />
          <path d="M12 5.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.1c-1.8.39-2.18-.87-2.18-.87-.3-.75-.72-.95-.72-.95-.59-.4.04-.4.04-.4.65.05 1 .67 1 .67.58 1 1.52.71 1.9.54.06-.42.22-.71.41-.87-1.44-.16-2.95-.72-2.95-3.2 0-.71.25-1.29.67-1.74-.07-.16-.29-.82.06-1.71 0 0 .55-.18 1.8.67a6.2 6.2 0 0 1 3.26 0c1.25-.85 1.8-.67 1.8-.67.35.89.13 1.55.06 1.71.42.45.67 1.03.67 1.74 0 2.49-1.52 3.04-2.96 3.2.23.2.44.6.44 1.2v1.78c0 .17.12.37.45.31A6.5 6.5 0 0 0 12 5.5z" fill="#fff" />
        </svg>
      );
    case 'reddit':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <circle cx="12" cy="12" r="12" fill="#FF4500" />
          <ellipse cx="12" cy="13.5" rx="5.5" ry="3.8" fill="#fff" />
          <circle cx="10" cy="13.2" r="0.9" fill="#FF4500" />
          <circle cx="14" cy="13.2" r="0.9" fill="#FF4500" />
          <path d="M12 9.7l1.2-3.2 2.4.5" fill="none" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="16.2" cy="7.1" r="1" fill="#fff" />
        </svg>
      );
    case 'twitch':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#9146FF" />
          <path d="M7.5 6l-1 2.6v8.8h3.1V19l1.8-1.6h2.7l3.4-3.4V6h-10zm8.5 7.3l-1.9 1.9h-3l-1.6 1.5v-1.5H7.8V7.5H16v5.8z" fill="#fff" />
          <rect x="13.2" y="9.2" width="1.2" height="3.2" fill="#fff" />
          <rect x="10.2" y="9.2" width="1.2" height="3.2" fill="#fff" />
        </svg>
      );
    case 'airbnb':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#FF5A5F" />
          <path d="M12 6.5c-1.8 3.2-4.2 6.8-4.2 8.7a3.2 3.2 0 0 0 5.4 2.3l-.2-.2c.4.4.9.7 1.6.7a3.2 3.2 0 0 0 1.6-6c-.7-1.6-2.4-4-4.2-5.5z" fill="none" stroke="#fff" strokeWidth="1.6" />
        </svg>
      );
    case 'tinder':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#FE3C72" />
          <path d="M10.8 11.4c2.4-.9 2.8-3 2.5-5.1 2.5 1.3 4.7 4 4.7 7.1 0 3.3-2.6 5.6-6 5.6s-6-2.3-6-5.6c0-2 1.1-3.9 2.7-4.9-.1 1.4.4 2.5 2.1 2.9z" fill="#fff" />
        </svg>
      );
    case 'binance':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#F3BA2F" />
          <path d="M12 6.2l2.1 2.1-4.2 4.2L7.8 10.4 12 6.2zm0 11.6l-2.1-2.1 4.2-4.2 2.1 2.1L12 17.8zM6.2 12l1.6-1.6 1.6 1.6-1.6 1.6L6.2 12zm11.6 0l-1.6 1.6-1.6-1.6 1.6-1.6 1.6 1.6zM12 10.4l1.6 1.6-1.6 1.6-1.6-1.6 1.6-1.6z" fill="#111" />
        </svg>
      );
    case 'alipay':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#1677FF" />
          <text x="12" y="16" textAnchor="middle" fill="#fff" fontSize="12" fontWeight="700" fontFamily="system-ui, sans-serif">支</text>
        </svg>
      );
    case 'ok':
      return (
        <svg viewBox="0 0 24 24" style={base} aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#EE8208" />
          <circle cx="12" cy="9" r="2.6" fill="none" stroke="#fff" strokeWidth="1.8" />
          <path d="M8.5 13.5c1.1.8 2.3 1.2 3.5 1.2s2.4-.4 3.5-1.2M12 14.7l-2.5 3.3M12 14.7l2.5 3.3" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
  }
}

const FALLBACK_PALETTE = ['#2563eb', '#0891b2', '#059669', '#d97706', '#dc2626', '#7c3aed', '#db2777', '#4f46e5'];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function HeroSmsServiceLogo({
  code,
  name,
  size = 18,
}: {
  code?: string | null;
  name?: string | null;
  size?: number;
}) {
  const cleanCode = code?.trim().toLowerCase() ?? '';
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [cleanCode]);

  if (cleanCode && !imgFailed) {
    return (
      <img
        src={`/api/admin/herosms/icon/service/${encodeURIComponent(cleanCode)}`}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        onError={() => setImgFailed(true)}
        style={{
          display: 'inline-block',
          flex: 'none',
          width: size,
          height: size,
          objectFit: 'contain',
          borderRadius: 4,
          verticalAlign: 'middle',
        }}
      />
    );
  }

  const brand = resolveBrandKey(code, name);
  if (brand) return <>{renderBrandSvg(brand, size)}</>;

  const key = (name || code || '?').trim();
  const bg = FALLBACK_PALETTE[hashString(key.toLowerCase()) % FALLBACK_PALETTE.length];
  const letters = (name || code || '?').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || '?';

  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: size,
        height: size,
        borderRadius: 5,
        background: bg,
        color: '#fff',
        fontSize: Math.max(9, Math.round(size * 0.5)),
        fontWeight: 700,
        lineHeight: 1,
        verticalAlign: 'middle',
        letterSpacing: '-0.02em',
      }}
    >
      {letters}
    </span>
  );
}

export function HeroSmsServiceLabel({
  code,
  name,
  size = 18,
}: {
  code: string | null | undefined;
  name?: string | null;
  size?: number;
}) {
  if (!code) return <span>—</span>;
  const text = name && name !== code ? `${name} (${code})` : code;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <HeroSmsServiceLogo code={code} name={name} size={size} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</span>
    </span>
  );
}
