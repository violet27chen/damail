import { Flex, Select } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { REGION_PRESETS, findRegionPreset, flagUrl, formatRegionLabel, matchesRegionQuery } from '../lib/regions';

export function RegionFlag({ code, size = 'sm' }: { code: string | null; size?: 'sm' | 'md' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [code]);

  const width = size === 'md' ? 20 : 16;
  const height = size === 'md' ? 15 : 12;

  if (code && !failed) {
    return (
      <img
        className="region-flag-img"
        src={flagUrl(code)}
        alt=""
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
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

  return (
    <svg
      className="region-flag-svg"
      viewBox="0 0 24 18"
      width={width}
      height={height}
      aria-hidden="true"
      style={{
        display: 'inline-block',
        flex: 'none',
        borderRadius: 2,
        boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.12)',
        verticalAlign: 'middle',
      }}
    >
      <rect width="24" height="18" fill="#eff6ff" />
      <circle cx="12" cy="9" r="5.6" fill="none" stroke="#3b82f6" strokeWidth="1.2" />
      <ellipse cx="12" cy="9" rx="2.7" ry="5.6" fill="none" stroke="#3b82f6" strokeWidth="1" />
      <path d="M6.4 9 H17.6" stroke="#3b82f6" strokeWidth="1" />
    </svg>
  );
}

export function RegionBadge({
  region,
  locale,
  className,
  title,
}: {
  region: string | null | undefined;
  locale: 'zh-CN' | 'en';
  className?: string;
  title?: string;
}) {
  const val = region?.trim();
  if (!val) return null;
  const preset = findRegionPreset(val);
  const label = formatRegionLabel(val, locale);
  return (
    <span
      className={className}
      title={title ?? label}
      style={
        className
          ? undefined
          : {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '1px 6px',
              marginInlineStart: 6,
              borderRadius: 999,
              border: '1px solid #e5e7eb',
              background: '#f3f4f6',
              color: '#374151',
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 1.4,
              verticalAlign: 'middle',
            }
      }
    >
      <RegionFlag code={preset?.code ?? null} size="sm" />
      <span>{label}</span>
    </span>
  );
}

type OptionData = {
  value: string;
  label: string;
  code: string | null;
  isCustom?: boolean;
};

export function RegionSelect({
  value,
  onChange,
  locale,
  placeholder,
}: {
  value?: string | null;
  onChange?: (val: string | undefined) => void;
  locale: 'zh-CN' | 'en';
  placeholder: string;
}) {
  const [searchText, setSearchText] = useState('');
  const zh = locale === 'zh-CN';

  const options = useMemo<OptionData[]>(() => {
    const query = searchText.trim();
    const matched: OptionData[] = REGION_PRESETS.filter((p) => matchesRegionQuery(p, query)).map((p) => ({
      value: p.code,
      label: zh ? p.zh : p.en,
      code: p.code,
    }));

    const cur = value?.trim();
    if (cur && !findRegionPreset(cur) && !matched.some((o) => o.value === cur)) {
      if (!query || cur.toLowerCase().includes(query.toLowerCase())) {
        matched.unshift({ value: cur, label: cur, code: null, isCustom: true });
      }
    }

    if (query) {
      const exactPreset = REGION_PRESETS.some(
        (p) =>
          p.code.toLowerCase() === query.toLowerCase() ||
          p.zh.toLowerCase() === query.toLowerCase() ||
          p.en.toLowerCase() === query.toLowerCase(),
      );
      if (!exactPreset && !matched.some((o) => o.value.toLowerCase() === query.toLowerCase())) {
        matched.push({ value: query, label: query, code: null, isCustom: true });
      }
    }

    return matched;
  }, [searchText, value, zh]);

  const normalizedValue = value?.trim() ? (findRegionPreset(value)?.code ?? value.trim()) : undefined;

  return (
    <Select
      showSearch
      allowClear
      value={normalizedValue}
      placeholder={placeholder}
      filterOption={false}
      onSearch={setSearchText}
      onChange={(next) => {
        setSearchText('');
        onChange?.(next || undefined);
      }}
      onBlur={() => setSearchText('')}
      options={options}
      optionRender={(opt) => {
        const data = opt.data as OptionData;
        return (
          <Flex align="center" justify="space-between" gap={8}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <RegionFlag code={data.code} size="md" />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {data.isCustom ? (zh ? `使用「${data.label}」` : `Use "${data.label}"`) : data.label}
              </span>
            </span>
            {data.code && <span style={{ fontSize: 11, color: '#9ca3af', flex: 'none' }}>{data.code}</span>}
          </Flex>
        );
      }}
      labelRender={(item) => {
        const raw = String(item.value ?? '').trim();
        if (!raw) return null;
        const preset = findRegionPreset(raw);
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <RegionFlag code={preset?.code ?? null} size="sm" />
            <span>{formatRegionLabel(raw, locale)}</span>
          </span>
        );
      }}
    />
  );
}
