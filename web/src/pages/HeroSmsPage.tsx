import {
  ArrowLeftOutlined,
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  ExportOutlined,
  HistoryOutlined,
  KeyOutlined,
  PhoneOutlined,
  ReloadOutlined,
  ShoppingCartOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Select,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import {
  HeroSmsCountryFlag,
  HeroSmsCountryLabel,
  HeroSmsServiceLabel,
  HeroSmsServiceLogo,
  resolveHeroSmsCountryIso,
} from '../components/HeroSmsBadges';
import { useLocale } from '../i18n';
import { copyText } from '../lib/clipboard';

type HeroSmsConfig = {
  enabled: boolean;
  configured: boolean;
  hint: string | null;
  balance: number | null;
  currency: string | null;
  balanceAt: string | null;
  usable: boolean;
  siteUrl?: string;
};

type CountryMeta = { id: number; name: string; eng: string; chn: string; visible: boolean; retry: boolean };
type ServiceMeta = { code: string; name: string };
type OfferRow = {
  country: number;
  service: string;
  price: { default: number | null; retail: number | null; min: number | null };
  count: number;
  physical: number | null;
};

type Activation = {
  id: number;
  status: number;
  statusText: string;
  hasOtp?: boolean;
  otpTotalCount?: number | null;
  phone: number | string;
  service?: string | null;
  country?: number | null;
  countryPhoneCode?: number | null;
  operator?: string | null;
  price?: number | null;
  createdAt?: string | null;
  expiredAt?: string | null;
  verificationType?: string | null;
  otpLast?: { id?: string | number; smsCode?: string | null; smsText?: string | null; receivedAt?: string | null; phoneFrom?: string | null } | null;
};

type HistoryRow = {
  id: number;
  createDate?: string | null;
  service?: string | null;
  country?: number | null;
  phone: number | string;
  moreCodes?: string | null;
  cost?: number | null;
  status: number;
  statusText: string;
  phoneCode?: string | null;
  currencyCode?: string;
};

export function HeroSmsPage() {
  const navigate = useNavigate();
  const { message, modal } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';

  const [keyInput, setKeyInput] = useState('');
  const [service, setService] = useState<string>('');
  const [country, setCountry] = useState<number | undefined>();
  const [amount, setAmount] = useState<number>(1);
  const [maxPrice, setMaxPrice] = useState<number | undefined>();
  const [fixedPrice, setFixedPrice] = useState(false);
  const [verifyType, setVerifyType] = useState<'sms' | 'call' | 'voice'>('sms');
  const [activeTab, setActiveTab] = useState('active');
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [watchingTopUp, setWatchingTopUp] = useState(false);
  const baselineBalanceRef = useRef<number | null>(null);

  const config = useQuery({
    queryKey: ['herosms-config'],
    queryFn: () => api<HeroSmsConfig>('/api/admin/herosms/config'),
  });
  const usable = config.data?.usable === true;
  const topUpUrl = config.data?.siteUrl ? `${config.data.siteUrl}${zh ? '/cn' : ''}` : null;

  // 点击前往充值后，开启 3 分钟快速到账监听（每 10 秒查一次余额），到账自动停止并提示
  useEffect(() => {
    if (!watchingTopUp) return;
    const timer = window.setTimeout(() => setWatchingTopUp(false), 3 * 60_000);
    return () => window.clearTimeout(timer);
  }, [watchingTopUp]);

  // 页面在前台时每分钟自动刷新一次余额；充值监听期间提速为每 10 秒
  useQuery({
    queryKey: ['herosms-balance-auto', watchingTopUp ? 'fast' : 'normal'],
    queryFn: async () => {
      const r = await api<{ balance: number; currency: string | null; config?: HeroSmsConfig }>(
        '/api/admin/herosms/balance/refresh',
        { method: 'POST' },
      );
      if (r.config) qc.setQueryData(['herosms-config'], r.config);
      else void qc.invalidateQueries({ queryKey: ['herosms-config'] });
      if (watchingTopUp && baselineBalanceRef.current !== null && r.balance > baselineBalanceRef.current) {
        const diff = Number((r.balance - baselineBalanceRef.current).toFixed(4));
        setWatchingTopUp(false);
        baselineBalanceRef.current = r.balance;
        message.success(
          zh
            ? `充值已到账（+${diff} ${r.currency ?? 'USD'}），当前余额 ${r.balance} ${r.currency ?? 'USD'}`
            : `Top-up credited (+${diff} ${r.currency ?? 'USD'}), balance ${r.balance} ${r.currency ?? 'USD'}`,
        );
      }
      return r;
    },
    enabled: usable,
    refetchInterval: watchingTopUp ? 10_000 : 60_000,
    refetchIntervalInBackground: false,
    staleTime: watchingTopUp ? 8_000 : 55_000,
    retry: false,
  });

  const openTopUp = () => {
    baselineBalanceRef.current = config.data?.balance ?? null;
    setTopUpOpen(true);
  };

  const launchOfficialTopUp = () => {
    if (!topUpUrl) return;
    baselineBalanceRef.current = config.data?.balance ?? null;
    setWatchingTopUp(true);
    window.open(topUpUrl, '_blank', 'noopener,noreferrer');
  };

  const catalog = useQuery({
    queryKey: ['herosms-catalog'],
    queryFn: () => api<{ countries: CountryMeta[]; services: ServiceMeta[] }>('/api/admin/herosms/catalog'),
    enabled: usable,
    staleTime: 30 * 60_000,
    retry: false,
  });

  const offers = useQuery({
    queryKey: ['herosms-offers', verifyType, service],
    queryFn: () => {
      const qs = new URLSearchParams({ type: verifyType });
      if (service.trim()) qs.set('services', service.trim());
      return api<{ rows: OfferRow[] }>(`/api/admin/herosms/offers?${qs.toString()}`);
    },
    enabled: usable,
    staleTime: 30_000,
    retry: false,
  });

  const active = useQuery({
    queryKey: ['herosms-active'],
    queryFn: () => api<{ rows: Activation[] }>('/api/admin/herosms/activations'),
    enabled: usable,
    refetchInterval: 15_000,
    retry: false,
  });

  const history = useQuery({
    queryKey: ['herosms-history'],
    queryFn: () => api<{ rows: HistoryRow[]; totals: { sum?: number; successCount?: number } }>('/api/admin/herosms/history'),
    enabled: usable && activeTab === 'history',
    staleTime: 30_000,
    retry: false,
  });

  const countryMetaMap = useMemo(() => {
    const map = new Map<number, CountryMeta>();
    for (const c of catalog.data?.countries ?? []) map.set(c.id, c);
    return map;
  }, [catalog.data?.countries]);

  const countryNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of catalog.data?.countries ?? []) map.set(c.id, zh ? c.chn || c.eng || String(c.id) : c.eng || c.chn || String(c.id));
    return map;
  }, [catalog.data?.countries, zh]);

  const serviceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of catalog.data?.services ?? []) map.set(s.code, s.name);
    return map;
  }, [catalog.data?.services]);

  const countryLabel = (id: number | null | undefined) => {
    if (id === null || id === undefined) return '—';
    const name = countryNameMap.get(id);
    return name ? `${name} (${id})` : String(id);
  };

  const serviceLabel = (code: string | null | undefined) => {
    if (!code) return '—';
    const name = serviceNameMap.get(code);
    return name && name !== code ? `${name} (${code})` : code;
  };

  const selectedOffer = useMemo(() => {
    if (!service || country === undefined) return null;
    return (offers.data?.rows ?? []).find((r) => r.service === service && r.country === country) ?? null;
  }, [offers.data?.rows, service, country]);

  const countryOptions = useMemo(() => {
    const fromCatalog = (catalog.data?.countries ?? []).filter((c) => c.visible);
    if (fromCatalog.length) {
      return fromCatalog.map((c) => {
        const iso = resolveHeroSmsCountryIso(c);
        const display = `${zh ? c.chn || c.eng : c.eng || c.chn} (${c.id})`;
        const searchText = [c.chn, c.eng, c.name, iso, String(c.id)].filter(Boolean).join(' ').toLowerCase();
        return { value: c.id, label: display, iso, searchText };
      });
    }
    return Array.from(new Set((offers.data?.rows ?? []).map((r) => r.country)))
      .sort((a, b) => a - b)
      .map((id) => ({ value: id, label: String(id), iso: null as string | null, searchText: String(id) }));
  }, [catalog.data?.countries, offers.data?.rows, zh]);

  const serviceOptions = useMemo(() => {
    const fromCatalog = catalog.data?.services ?? [];
    if (fromCatalog.length) {
      return fromCatalog.map((s) => ({
        value: s.code,
        label: `${s.name} (${s.code})`,
        serviceName: s.name,
        searchText: `${s.name} ${s.code}`.toLowerCase(),
      }));
    }
    return Array.from(new Set((offers.data?.rows ?? []).map((r) => r.service)))
      .sort()
      .map((s) => ({ value: s, label: s, serviceName: s, searchText: s.toLowerCase() }));
  }, [catalog.data?.services, offers.data?.rows]);

  const saveKey = useMutation({
    mutationFn: (apiKey: string) => api<HeroSmsConfig>('/api/admin/herosms/config', { method: 'PUT', body: { apiKey } }),
    onSuccess: () => {
      setKeyInput('');
      message.success(zh ? '已保存 API Key' : 'API key saved');
      void qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) => api<HeroSmsConfig>('/api/admin/herosms/config', { method: 'PUT', body: { enabled } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const refreshBalance = useMutation({
    mutationFn: () => api<{ balance: number; currency: string | null }>('/api/admin/herosms/balance/refresh', { method: 'POST' }),
    onSuccess: (r) => {
      message.success(zh ? `余额 ${r.balance} ${r.currency ?? ''}` : `Balance ${r.balance} ${r.currency ?? ''}`);
      void qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const buy = useMutation({
    mutationFn: () =>
      api<{ rows: Activation[] }>('/api/admin/herosms/activations', {
        method: 'POST',
        body: {
          service: service.trim(),
          country,
          amount,
          verificationType: verifyType,
          ...(maxPrice !== undefined ? { maxPrice } : {}),
          ...(maxPrice !== undefined && fixedPrice ? { fixedPrice: true } : {}),
        },
      }),
    onSuccess: (r) => {
      const phones = r.rows.map((x) => `${x.countryPhoneCode ? `+${x.countryPhoneCode} ` : ''}${x.phone}`).join(', ');
      message.success(zh ? `已购入 ${r.rows.length} 个号码：${phones}` : `Purchased ${r.rows.length}: ${phones}`);
      void qc.invalidateQueries({ queryKey: ['herosms-active'] });
      void qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => {
      message.error(err.message);
      if (/余额不足|insufficient|NO_BALANCE/i.test(err.message)) {
        openTopUp();
      }
    },
  });

  const fetchOtp = useMutation({
    mutationFn: ({ id, wait }: { id: number; wait?: boolean }) =>
      api<{ otp: { smsCode?: string | null; smsText?: string | null } | null }>(
        `/api/admin/herosms/activations/${id}/otp${wait ? '?wait=1' : ''}`,
      ),
    onSuccess: (r) => {
      const code = r.otp?.smsCode || r.otp?.smsText;
      if (!code) {
        message.warning(zh ? '暂未收到验证码，稍后再试' : 'No SMS yet; try again shortly');
        return;
      }
      if (r.otp?.smsCode) {
        void copyText(String(r.otp.smsCode));
        message.success(zh ? `验证码 ${r.otp.smsCode} 已复制` : `Code ${r.otp.smsCode} copied`);
      } else {
        message.info(String(r.otp?.smsText));
      }
      void qc.invalidateQueries({ queryKey: ['herosms-active'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const finish = useMutation({
    mutationFn: (id: number) => api(`/api/admin/herosms/activations/${id}/finish`, { method: 'POST' }),
    onSuccess: () => {
      message.success(zh ? '已标记完成' : 'Marked as finished');
      void qc.invalidateQueries({ queryKey: ['herosms-active'] });
      void qc.invalidateQueries({ queryKey: ['herosms-history'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const cancel = useMutation({
    mutationFn: (id: number) => api(`/api/admin/herosms/activations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      message.success(zh ? '已取消激活' : 'Activation canceled');
      void qc.invalidateQueries({ queryKey: ['herosms-active'] });
      void qc.invalidateQueries({ queryKey: ['herosms-config'] });
      void qc.invalidateQueries({ queryKey: ['herosms-history'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const confirmBuy = () => {
    if (!/^[a-zA-Z]{2,4}$/.test(service.trim())) {
      return message.warning(zh ? '请输入或选择有效的服务代码（2-4 位字母，如 tg、go、wa）' : 'Select or enter a valid service code (2-4 letters)');
    }
    if (country === undefined) return message.warning(zh ? '请选择国家/地区' : 'Select a country first');
    const est = selectedOffer?.price.default ?? selectedOffer?.price.min;
    modal.confirm({
      title: zh ? '确认购买虚拟号码？' : 'Confirm number purchase?',
      content: zh
        ? `服务：${serviceLabel(service)}；国家：${countryLabel(country)}；数量：${amount}${est !== null && est !== undefined ? `；参考单价：${est}` : ''}${maxPrice !== undefined ? `；价格上限：${maxPrice}` : ''}。确认后会真实从余额扣费。`
        : `Service: ${serviceLabel(service)}, Country: ${countryLabel(country)}, Amount: ${amount}${maxPrice !== undefined ? `, Max price: ${maxPrice}` : ''}. This charges your HeroSMS balance.`,
      okText: zh ? '确认购买' : 'Buy',
      cancelText: zh ? '取消' : 'Cancel',
      onOk: () => buy.mutate(),
    });
  };

  const activeColumns = [
    {
      title: zh ? '号码' : 'Number',
      dataIndex: 'phone',
      render: (v: number | string, r: Activation) => {
        const display = `${r.countryPhoneCode ? `+${r.countryPhoneCode} ` : ''}${String(v)}`;
        return (
          <Flex gap={6} align="center">
            <span style={{ fontFamily: 'monospace' }}>{display}</span>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              onClick={() => {
                void copyText(String(v));
                message.success(zh ? '号码已复制' : 'Number copied');
              }}
            />
          </Flex>
        );
      },
    },
    {
      title: zh ? '服务' : 'Service',
      dataIndex: 'service',
      width: 170,
      render: (v: string | null | undefined) => <HeroSmsServiceLabel code={v} name={v ? serviceNameMap.get(v) : null} />,
    },
    {
      title: zh ? '国家' : 'Country',
      dataIndex: 'country',
      width: 165,
      render: (v: number | null | undefined) => (
        <HeroSmsCountryLabel id={v} meta={v !== null && v !== undefined ? countryMetaMap.get(v) : null} zh={zh} />
      ),
    },
    {
      title: zh ? '价格' : 'Price',
      dataIndex: 'price',
      width: 90,
      render: (v: number | null | undefined) => (typeof v === 'number' ? v.toFixed(4).replace(/\.?0+$/, '') : '—'),
    },
    {
      title: zh ? '状态' : 'Status',
      dataIndex: 'statusText',
      width: 120,
      render: (v: string, r: Activation) => {
        const hasOtp = r.hasOtp ?? Boolean(r.otpLast?.smsCode || r.otpLast?.smsText || (r.otpTotalCount ?? 0) > 0);
        const color = hasOtp || r.status === 6 ? 'green' : r.status === 7 || r.status === 8 || r.status === 10 ? 'default' : 'blue';
        return <Tag color={color}>{v}</Tag>;
      },
    },
    {
      title: zh ? '验证码' : 'Code',
      key: 'code',
      width: 170,
      render: (_: unknown, r: Activation) =>
        r.otpLast?.smsCode ? (
          <Tag
            color="green"
            style={{ cursor: 'pointer', fontFamily: 'monospace' }}
            onClick={() => {
              void copyText(String(r.otpLast?.smsCode));
              message.success(zh ? '验证码已复制' : 'Code copied');
            }}
          >
            {r.otpLast.smsCode} <CopyOutlined />
          </Tag>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: zh ? '操作' : 'Actions',
      key: 'ops',
      width: 240,
      render: (_: unknown, r: Activation) => (
        <Flex gap={6} wrap>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={fetchOtp.isPending && fetchOtp.variables?.id === r.id}
            onClick={() => fetchOtp.mutate({ id: r.id })}
          >
            {zh ? '取码' : 'Code'}
          </Button>
          <Button size="small" icon={<CheckOutlined />} loading={finish.isPending && finish.variables === r.id} onClick={() => finish.mutate(r.id)}>
            {zh ? '完成' : 'Finish'}
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            loading={cancel.isPending && cancel.variables === r.id}
            onClick={() =>
              modal.confirm({
                title: zh ? '取消这个号码？' : 'Cancel this activation?',
                content: zh
                  ? '仅当未收到验证码（或租用号在 20 分钟内）且已过 2 分钟冷却期时可取消退款。'
                  : 'Refunds are available only if no OTP was received (after the 2-minute lock window).',
                okText: zh ? '确认取消' : 'Cancel it',
                cancelText: zh ? '先留着' : 'Keep it',
                okButtonProps: { danger: true },
                onOk: () => cancel.mutate(r.id),
              })
            }
          >
            {zh ? '取消' : 'Cancel'}
          </Button>
        </Flex>
      ),
    },
  ];

  const historyColumns = [
    { title: zh ? '时间' : 'Date', dataIndex: 'createDate', width: 170 },
    {
      title: zh ? '号码' : 'Phone',
      dataIndex: 'phone',
      render: (v: number | string, r: HistoryRow) => <span style={{ fontFamily: 'monospace' }}>{r.phoneCode ? `${r.phoneCode} ` : ''}{String(v)}</span>,
    },
    {
      title: zh ? '服务' : 'Service',
      dataIndex: 'service',
      width: 165,
      render: (v: string | null | undefined) => <HeroSmsServiceLabel code={v} name={v ? serviceNameMap.get(v) : null} />,
    },
    {
      title: zh ? '国家' : 'Country',
      dataIndex: 'country',
      width: 160,
      render: (v: number | null | undefined) => (
        <HeroSmsCountryLabel id={v} meta={v !== null && v !== undefined ? countryMetaMap.get(v) : null} zh={zh} />
      ),
    },
    { title: zh ? '费用' : 'Cost', dataIndex: 'cost', width: 100, render: (v: number | null | undefined, r: HistoryRow) => (typeof v === 'number' ? `${v} ${r.currencyCode ?? ''}` : '—') },
    { title: zh ? '状态' : 'Status', dataIndex: 'statusText', width: 110, render: (v: string, r: HistoryRow) => <Tag color={r.status === 6 ? 'green' : 'default'}>{v}</Tag> },
    { title: zh ? '短信' : 'SMS', dataIndex: 'moreCodes', ellipsis: true },
  ];

  return (
    <div style={{ maxWidth: 1120, margin: '0 auto', padding: '8px 4px 48px' }}>
      <Flex align="center" gap={12} style={{ marginBottom: 16 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/')} />
        <Typography.Title level={4} style={{ margin: 0 }}>
          <PhoneOutlined /> {zh ? 'HeroSMS 接码' : 'HeroSMS Numbers'}
        </Typography.Title>
      </Flex>

      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        title={zh ? '费用与合规提示' : 'Billing & Compliance'}
        description={
          zh
            ? '购买号码会真实扣除 HeroSMS 账户余额。本功能仅开放给网页会话（不向 API Key / MCP 暴露），API Key 经主密钥加密存储且不回显明文。'
            : 'Purchasing numbers charges your real HeroSMS balance. Access is restricted to web sessions (not API keys or MCP), and the API key is encrypted at rest.'
        }
      />

      <Card
        size="small"
        style={{ marginBottom: 16 }}
        title={
          <Flex align="center" gap={8}>
            <KeyOutlined />
            <span>{zh ? '配置与余额' : 'Configuration & Balance'}</span>
          </Flex>
        }
        extra={
          <Flex align="center" gap={12}>
            <Switch
              checked={config.data?.enabled === true}
              loading={toggleEnabled.isPending}
              disabled={!config.data?.configured}
              onChange={(checked) => toggleEnabled.mutate(checked)}
              checkedChildren={zh ? '已启用' : 'On'}
              unCheckedChildren={zh ? '已停用' : 'Off'}
            />
            <Button
              size="small"
              type="primary"
              ghost
              icon={<WalletOutlined />}
              disabled={!topUpUrl}
              onClick={openTopUp}
            >
              {zh ? '充值' : 'Top up'}
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              disabled={!usable}
              loading={refreshBalance.isPending}
              onClick={() => refreshBalance.mutate()}
            >
              {zh ? '刷新余额' : 'Refresh balance'}
            </Button>
          </Flex>
        }
      >
        <Descriptions size="small" column={{ xs: 1, sm: 3 }} style={{ marginBottom: 12 }}>
          <Descriptions.Item label={zh ? 'API Key 状态' : 'API Key'}>
            {config.data?.configured ? <Tag color="green">{zh ? `已配置 (${config.data.hint})` : `Configured (${config.data.hint})`}</Tag> : <Tag>{zh ? '未配置' : 'Not set'}</Tag>}
          </Descriptions.Item>
          <Descriptions.Item label={zh ? '当前余额' : 'Balance'}>
            {config.data?.balance !== null && config.data?.balance !== undefined ? (
              <Flex align="center" gap={6} wrap>
                <Typography.Text strong>
                  {config.data.balance} {config.data.currency ?? 'USD'}
                </Typography.Text>
                {config.data.balance < 1 && <Tag color="orange">{zh ? '余额偏低' : 'Low'}</Tag>}
                {watchingTopUp && <Tag color="processing">{zh ? '检测充值到账中…' : 'Checking top-up…'}</Tag>}
              </Flex>
            ) : (
              '—'
            )}
          </Descriptions.Item>
          <Descriptions.Item label={zh ? '余额更新时间' : 'Updated'}>
            {config.data?.balanceAt ? new Date(config.data.balanceAt).toLocaleString() : '—'}
          </Descriptions.Item>
        </Descriptions>

        <Flex gap={8} wrap>
          <Input.Password
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder={zh ? '输入 HeroSMS API Key（留空保存可清除）' : 'Enter HeroSMS API key (save empty to clear)'}
            style={{ maxWidth: 420 }}
          />
          <Button type="primary" loading={saveKey.isPending} onClick={() => saveKey.mutate(keyInput)}>
            {zh ? '保存 Key' : 'Save Key'}
          </Button>
        </Flex>
      </Card>

      {usable && (
        <>
          <Card
            size="small"
            style={{ marginBottom: 16 }}
            title={
              <Flex align="center" gap={8}>
                <ShoppingCartOutlined />
                <span>{zh ? '购买号码' : 'Buy Number'}</span>
              </Flex>
            }
          >
            <Flex gap={10} wrap align="center">
              <Select
                showSearch
                allowClear
                value={service || undefined}
                onChange={(v) => setService(v ?? '')}
                placeholder={zh ? '选择服务（如 Telegram / Google）' : 'Select service'}
                filterOption={(input, option) => {
                  const q = input.trim().toLowerCase();
                  if (!q) return true;
                  const text = (option as { searchText?: string; label?: string } | undefined)?.searchText ?? String(option?.label ?? '').toLowerCase();
                  return text.includes(q);
                }}
                options={serviceOptions}
                optionRender={(opt) => {
                  const data = opt.data as { value: string; label: string; serviceName?: string };
                  return (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <HeroSmsServiceLogo code={data.value} name={data.serviceName} size={18} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data.label}</span>
                    </span>
                  );
                }}
                labelRender={(item) => {
                  const code = String(item.value ?? '');
                  if (!code) return null;
                  return <HeroSmsServiceLabel code={code} name={serviceNameMap.get(code)} size={16} />;
                }}
                style={{ width: 235 }}
              />
              <Select
                showSearch
                allowClear
                value={country}
                onChange={(v) => setCountry(v)}
                placeholder={zh ? '选择国家/地区' : 'Select country'}
                filterOption={(input, option) => {
                  const q = input.trim().toLowerCase();
                  if (!q) return true;
                  const text = (option as { searchText?: string; label?: string } | undefined)?.searchText ?? String(option?.label ?? '').toLowerCase();
                  return text.includes(q);
                }}
                options={countryOptions}
                optionRender={(opt) => {
                  const data = opt.data as { value: number; label: string; iso?: string | null };
                  return (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <HeroSmsCountryFlag id={data.value} iso={data.iso ?? null} size="md" />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data.label}</span>
                    </span>
                  );
                }}
                labelRender={(item) => {
                  const id = Number(item.value);
                  if (!Number.isFinite(id)) return null;
                  return <HeroSmsCountryLabel id={id} meta={countryMetaMap.get(id)} zh={zh} size="sm" />;
                }}
                style={{ width: 235 }}
              />
              <Select
                value={verifyType}
                onChange={(v) => setVerifyType(v)}
                style={{ width: 100 }}
                options={[
                  { value: 'sms', label: 'SMS' },
                  { value: 'call', label: zh ? '来电' : 'Call' },
                  { value: 'voice', label: zh ? '语音' : 'Voice' },
                ]}
              />
              <InputNumber
                min={1}
                max={10}
                value={amount}
                onChange={(v) => setAmount(v ?? 1)}
                addonBefore={zh ? '数量' : 'Qty'}
                style={{ width: 120 }}
              />
              <InputNumber
                min={0.0067}
                step={0.01}
                value={maxPrice}
                onChange={(v) => setMaxPrice(v ?? undefined)}
                placeholder={zh ? '最高单价' : 'Max price'}
                style={{ width: 130 }}
              />
              {maxPrice !== undefined && (
                <Flex align="center" gap={6}>
                  <Switch size="small" checked={fixedPrice} onChange={setFixedPrice} />
                  <span style={{ fontSize: 12 }}>{zh ? '固定价' : 'Fixed'}</span>
                </Flex>
              )}
              <Button type="primary" icon={<ShoppingCartOutlined />} loading={buy.isPending} onClick={confirmBuy}>
                {zh ? '购买' : 'Buy'}
              </Button>
            </Flex>
            {selectedOffer && (
              <div style={{ marginTop: 10, fontSize: 13 }}>
                <Tag color="blue">{zh ? `默认价 ${selectedOffer.price.default ?? '—'}` : `Default ${selectedOffer.price.default ?? '—'}`}</Tag>
                <Tag color="cyan">{zh ? `最低价 ${selectedOffer.price.min ?? '—'}` : `Min ${selectedOffer.price.min ?? '—'}`}</Tag>
                <Tag color={selectedOffer.count > 0 ? 'green' : 'red'}>
                  {zh ? `库存 ${selectedOffer.count}` : `Stock ${selectedOffer.count}`}
                  {selectedOffer.physical !== null ? (zh ? `（实体卡 ${selectedOffer.physical}）` : ` (physical ${selectedOffer.physical})`) : ''}
                </Tag>
              </div>
            )}
          </Card>

          <Card size="small">
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              tabBarExtraContent={
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() =>
                    qc.invalidateQueries({ queryKey: [activeTab === 'history' ? 'herosms-history' : 'herosms-active'] })
                  }
                >
                  {zh ? '刷新' : 'Refresh'}
                </Button>
              }
              items={[
                {
                  key: 'active',
                  label: (
                    <span>
                      <PhoneOutlined /> {zh ? `当前活跃 (${active.data?.rows.length ?? 0})` : `Active (${active.data?.rows.length ?? 0})`}
                    </span>
                  ),
                  children: (
                    <Table<Activation>
                      rowKey="id"
                      size="small"
                      loading={active.isPending}
                      dataSource={active.data?.rows ?? []}
                      columns={activeColumns}
                      pagination={false}
                      locale={{ emptyText: <Empty description={zh ? '暂无活跃号码' : 'No active numbers'} /> }}
                      scroll={{ x: 820 }}
                    />
                  ),
                },
                {
                  key: 'history',
                  label: (
                    <span>
                      <HistoryOutlined /> {zh ? '近 7 天历史' : 'History (7d)'}
                    </span>
                  ),
                  children: (
                    <>
                      {history.data?.totals && (
                        <Flex gap={12} style={{ marginBottom: 10, fontSize: 13 }}>
                          <Tag>{zh ? `成功次数：${history.data.totals.successCount ?? 0}` : `Success: ${history.data.totals.successCount ?? 0}`}</Tag>
                          <Tag color="gold">{zh ? `合计消费：${history.data.totals.sum ?? 0}` : `Total: ${history.data.totals.sum ?? 0}`}</Tag>
                        </Flex>
                      )}
                      <Table<HistoryRow>
                        rowKey="id"
                        size="small"
                        loading={history.isPending}
                        dataSource={history.data?.rows ?? []}
                        columns={historyColumns}
                        pagination={{ pageSize: 25 }}
                        locale={{ emptyText: <Empty description={zh ? '近 7 天无记录' : 'No records in last 7 days'} /> }}
                        scroll={{ x: 820 }}
                      />
                    </>
                  ),
                },
              ]}
            />
          </Card>
        </>
      )}

      <Modal
        open={topUpOpen}
        onCancel={() => setTopUpOpen(false)}
        title={
          <Flex align="center" gap={8}>
            <WalletOutlined />
            <span>{zh ? 'HeroSMS 账户充值' : 'Top Up HeroSMS Balance'}</span>
          </Flex>
        }
        footer={[
          <Button
            key="refresh"
            icon={<ReloadOutlined />}
            disabled={!usable}
            loading={refreshBalance.isPending}
            onClick={() => refreshBalance.mutate()}
          >
            {zh ? '我已充值，立即刷新余额' : 'I paid, refresh balance'}
          </Button>,
          <Button
            key="go"
            type="primary"
            icon={<ExportOutlined />}
            disabled={!topUpUrl}
            onClick={launchOfficialTopUp}
          >
            {zh ? '前往 HeroSMS 官网充值' : 'Open HeroSMS to Top Up'}
          </Button>,
        ]}
      >
        <Flex vertical gap={12} style={{ paddingTop: 4 }}>
          <Alert
            type="info"
            showIcon
            title={zh ? '充值说明' : 'How to top up'}
            description={
              zh
                ? 'HeroSMS 官方 API 仅提供接码、查余额与历史接口，未开放第三方代充值接口。请点击下方按钮前往 HeroSMS 官网，登录后点右上角余额/「充值（Top Up）」完成付款。'
                : 'HeroSMS does not expose a third-party top-up API. Open the official HeroSMS website below, sign in, and click Top Up in the top-right corner.'
            }
          />
          <Descriptions size="small" bordered column={1}>
            <Descriptions.Item label={zh ? '当前余额' : 'Current balance'}>
              {config.data?.balance !== null && config.data?.balance !== undefined ? (
                <Flex align="center" gap={8}>
                  <Typography.Text strong>
                    {config.data.balance} {config.data.currency ?? 'USD'}
                  </Typography.Text>
                  {watchingTopUp && <Tag color="processing">{zh ? '每 10 秒自动检测入账中…' : 'Auto-checking every 10s…'}</Tag>}
                </Flex>
              ) : (
                '—'
              )}
            </Descriptions.Item>
            <Descriptions.Item label={zh ? '上次刷新' : 'Last updated'}>
              {config.data?.balanceAt ? new Date(config.data.balanceAt).toLocaleString() : '—'}
            </Descriptions.Item>
          </Descriptions>
          <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.6 }}>
            {zh
              ? '提示：点击「前往 HeroSMS 官网充值」后，本页会在 3 分钟内自动每 10 秒检测一次余额，到账后自动弹窗提醒；加密货币充值请注意核对币种、网络及最低充值额。'
              : 'Tip: After opening HeroSMS, this page checks your balance every 10 seconds for 3 minutes and notifies you once credited. Verify coin, network, and minimum amount for crypto deposits.'}
          </Typography.Text>
        </Flex>
      </Modal>
    </div>
  );
}
