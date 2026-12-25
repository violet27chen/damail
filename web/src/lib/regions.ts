export type RegionPreset = {
  code: string;
  zh: string;
  en: string;
  aliases: string[];
};

/** 常用国家/地区优先展示，并保留自然中文名称与常用别名 */
const PRIORITY_PRESETS: RegionPreset[] = [
  { code: 'US', zh: '美国', en: 'United States', aliases: ['usa', 'america', '美区'] },
  { code: 'JP', zh: '日本', en: 'Japan', aliases: ['jpn', '日区'] },
  { code: 'TW', zh: '台湾', en: 'Taiwan', aliases: ['tw', 'taiwan', '台区', '中国台湾'] },
  { code: 'HK', zh: '香港', en: 'Hong Kong', aliases: ['hkg', '港区', '中国香港', '中国香港特别行政区'] },
  { code: 'SG', zh: '新加坡', en: 'Singapore', aliases: ['sgp', '坡县', '新加波'] },
  { code: 'GB', zh: '英国', en: 'United Kingdom', aliases: ['uk', 'britain', 'england', '英区'] },
  { code: 'CA', zh: '加拿大', en: 'Canada', aliases: ['can', '加区'] },
  { code: 'AU', zh: '澳大利亚', en: 'Australia', aliases: ['aus', '澳洲', '澳区'] },
  { code: 'DE', zh: '德国', en: 'Germany', aliases: ['deu', '德区'] },
  { code: 'FR', zh: '法国', en: 'France', aliases: ['fra', '法区'] },
  { code: 'KR', zh: '韩国', en: 'South Korea', aliases: ['kor', 'korea', '韩区'] },
  { code: 'TR', zh: '土耳其', en: 'Turkey', aliases: ['tur', 'türkiye', 'turkiye', '土区'] },
  { code: 'IN', zh: '印度', en: 'India', aliases: ['ind', '印区'] },
  { code: 'NG', zh: '尼日利亚', en: 'Nigeria', aliases: ['nga', '尼区'] },
  { code: 'PH', zh: '菲律宾', en: 'Philippines', aliases: ['phl', '菲区'] },
  { code: 'AR', zh: '阿根廷', en: 'Argentina', aliases: ['arg', '阿区'] },
  { code: 'BR', zh: '巴西', en: 'Brazil', aliases: ['bra'] },
  { code: 'ID', zh: '印度尼西亚', en: 'Indonesia', aliases: ['idn', '印尼'] },
  { code: 'MY', zh: '马来西亚', en: 'Malaysia', aliases: ['mys', '大马'] },
  { code: 'TH', zh: '泰国', en: 'Thailand', aliases: ['tha', '泰区'] },
  { code: 'VN', zh: '越南', en: 'Vietnam', aliases: ['vnm', '越区'] },
  { code: 'NL', zh: '荷兰', en: 'Netherlands', aliases: ['nld', 'holland'] },
  { code: 'IE', zh: '爱尔兰', en: 'Ireland', aliases: ['irl'] },
  { code: 'UA', zh: '乌克兰', en: 'Ukraine', aliases: ['ukr'] },
  { code: 'PK', zh: '巴基斯坦', en: 'Pakistan', aliases: ['pak'] },
  { code: 'EG', zh: '埃及', en: 'Egypt', aliases: ['egy'] },
  { code: 'CN', zh: '中国大陆', en: 'China', aliases: ['chn', 'prc', '中国', '国区'] },
  { code: 'MO', zh: '澳门', en: 'Macau', aliases: ['mac', 'macao', '中国澳门', '中国澳门特别行政区'] },
  { code: 'CH', zh: '瑞士', en: 'Switzerland', aliases: ['che'] },
  { code: 'ES', zh: '西班牙', en: 'Spain', aliases: ['esp'] },
  { code: 'IT', zh: '意大利', en: 'Italy', aliases: ['ita'] },
  { code: 'MX', zh: '墨西哥', en: 'Mexico', aliases: ['mex'] },
  { code: 'NZ', zh: '新西兰', en: 'New Zealand', aliases: ['nzl'] },
  { code: 'PL', zh: '波兰', en: 'Poland', aliases: ['pol'] },
  { code: 'IS', zh: '冰岛', en: 'Iceland', aliases: ['isl'] },
  { code: 'AE', zh: '阿联酋', en: 'United Arab Emirates', aliases: ['uae', '阿拉伯联合酋长国'] },
  { code: 'SA', zh: '沙特阿拉伯', en: 'Saudi Arabia', aliases: ['sau', '沙特'] },
  { code: 'SE', zh: '瑞典', en: 'Sweden', aliases: ['swe'] },
  { code: 'NO', zh: '挪威', en: 'Norway', aliases: ['nor'] },
  { code: 'DK', zh: '丹麦', en: 'Denmark', aliases: ['dnk'] },
  { code: 'FI', zh: '芬兰', en: 'Finland', aliases: ['fin'] },
  { code: 'BE', zh: '比利时', en: 'Belgium', aliases: ['bel'] },
  { code: 'AT', zh: '奥地利', en: 'Austria', aliases: ['aut'] },
  { code: 'PT', zh: '葡萄牙', en: 'Portugal', aliases: ['prt'] },
  { code: 'CZ', zh: '捷克', en: 'Czechia', aliases: ['cze', 'czech republic'] },
  { code: 'GR', zh: '希腊', en: 'Greece', aliases: ['grc'] },
  { code: 'IL', zh: '以色列', en: 'Israel', aliases: ['isr'] },
  { code: 'ZA', zh: '南非', en: 'South Africa', aliases: ['zaf'] },
  { code: 'RU', zh: '俄罗斯', en: 'Russia', aliases: ['rus'] },
];

/** flag-icons/flags/4x3 中包含的所有有效 ISO 3166-1 国家/地区两字母代码（排除 XX/CP/DG/EU/IC/PC/UN 等非国家占位符） */
const ALL_ISO_CODES = [
  'AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ',
  'BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ',
  'CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ',
  'DE','DJ','DK','DM','DO','DZ',
  'EC','EE','EG','EH','ER','ES','ET',
  'FI','FJ','FK','FM','FO','FR',
  'GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY',
  'HK','HM','HN','HR','HT','HU',
  'ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT',
  'JE','JM','JO','JP',
  'KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
  'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY',
  'MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ',
  'NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ',
  'OM',
  'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY',
  'QA',
  'RE','RO','RS','RU','RW',
  'SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ',
  'TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ',
  'UA','UG','UM','US','UY','UZ',
  'VA','VC','VE','VG','VI','VN','VU',
  'WF','WS',
  'XK',
  'YE','YT',
  'ZA','ZM','ZW',
] as const;

function displayNameOf(code: string, locale: 'zh-CN' | 'en'): string {
  try {
    const names = new Intl.DisplayNames([locale], { type: 'region' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

const zhNamesCache = (() => {
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'region' });
  } catch {
    return null;
  }
})();

const enNamesCache = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

function buildAllPresets(): RegionPreset[] {
  const seen = new Set(PRIORITY_PRESETS.map((p) => p.code));
  const extra: RegionPreset[] = [];
  for (const code of ALL_ISO_CODES) {
    if (seen.has(code)) continue;
    const zh = zhNamesCache?.of(code) ?? displayNameOf(code, 'zh-CN');
    const en = enNamesCache?.of(code) ?? displayNameOf(code, 'en');
    extra.push({ code, zh, en, aliases: [] });
  }
  extra.sort((a, b) => a.code.localeCompare(b.code));
  return [...PRIORITY_PRESETS, ...extra];
}

export const REGION_PRESETS: RegionPreset[] = buildAllPresets();

const PRESET_BY_KEY = (() => {
  const map = new Map<string, RegionPreset>();
  for (const p of REGION_PRESETS) {
    map.set(p.code.toLowerCase(), p);
    map.set(p.zh.toLowerCase(), p);
    map.set(p.en.toLowerCase(), p);
    for (const a of p.aliases) map.set(a.toLowerCase(), p);
  }
  return map;
})();

export function flagUrl(code: string): string {
  return `/flags/${code.toLowerCase()}.svg`;
}

export function findRegionPreset(raw: string | null | undefined): RegionPreset | null {
  const val = raw?.trim();
  if (!val) return null;
  return PRESET_BY_KEY.get(val.toLowerCase()) ?? null;
}

export function formatRegionLabel(raw: string | null | undefined, locale: 'zh-CN' | 'en'): string {
  const val = raw?.trim();
  if (!val) return '';
  const preset = findRegionPreset(val);
  if (preset) return locale === 'zh-CN' ? preset.zh : preset.en;
  return val;
}

export function matchesRegionQuery(preset: RegionPreset, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    preset.code.toLowerCase().includes(q) ||
    preset.zh.toLowerCase().includes(q) ||
    preset.en.toLowerCase().includes(q) ||
    preset.aliases.some((a) => a.toLowerCase().includes(q))
  );
}
