import {
  ArrowLeftOutlined,
  CheckOutlined,
  CloudServerOutlined,
  CopyOutlined,
  DeleteOutlined,
  KeyOutlined,
  PhoneOutlined,
  ReloadOutlined,
  ShoppingCartOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Card, Descriptions, Empty, Flex, Input, InputNumber, Modal, Select, Spin, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { copyText } from '../lib/clipboard';
import { useLocale } from '../i18n';

type HeroSmsConfig = {
  enabled: boolean;
  configured: boolean;
  hint: string | null;
  balance: number | null;
  currency: string | null;
  balanceAt: string | null;
  usable: boolean;
};

type OfferRow = { country: number; service: string; price: { default: number | null; retail: number | null; min: number | null }; count: number };

type Activation = {
  id: number;
  status: number;
  statusText: string;
  phone: number | string;
  service?: string | null;
  country?: number | null;
  countryPhoneCode?: number | null;
  price?: number | null;
  createdAt?: string | null;
  expiredAt?: string | null;
  otpLast?: { smsCode?: string | null; smsText?: string | null; receivedAt?: string | null } | null;
};

/**
 * HeroSMS 接码页面：余额 → 选国家/服务 → 买号 → 取码 → 完成或取消。
 * 买号是真花钱的操作，所以点购买前一定要经过一次确认弹窗。
 */
export function HeroSmsPage() {
  const navigate = useNavigate();
  const { message, modal } = App.useApp();
  const qc = useQueryClient();
  const locale = useLocale();
  const zh = locale === 'zh-CN';

  const [keyInput, setKeyInput] = useState('');
  const [service, setService] = useState('');
  const [country, setCountry] = useState<number | undefined>();
  const [maxPrice, setMaxPrice] = useState<number | undefined>();
  const [fixedPrice, setFixedPrice] = useState(false);

  const config = useQuery({ queryKey: ['herosms-config'], queryFn: () => api<HeroSmsConfig>('/api/admin/herosms/config') });
  const usable = config.data?.usable === true;

  const offers = useQuery({
    queryKey: ['herosms-offers'],
    queryFn: () => api<{ rows: OfferRow[] }>('/api/admin/herosms/offers'),
    enabled: usable,
  });

  const active = useQuery({
    queryKey: ['herosms-active'],
    queryFn: () => api<{ rows: Activation[] }>('/api/admin/herosms/activations'),
    enabled: usable,
    refetchInterval: 15_000,
  });

  const saveKey = useMutation({
    mutationFn: (apiKey: string) => api<HeroSmsConfig>('/api/admin/herosms/config', { method: 'PUT', body: { apiKey } }),
    onSuccess: () => {
      setKeyInput('');
      message.success(zh ? '已保存 API Key' : 'API key saved');
      qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) => api<HeroSmsConfig>('/api/admin/herosms/config', { method: 'PUT', body: { enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['herosms-config'] }),
    onError: (err: Error) => message.error(err.message),
  });

  const refreshBalance = useMutation({
    mutationFn: () => api<{ balance: number; currency: string | null }>('/api/admin/herosms/balance/refresh', { method: 'POST' }),
    onSuccess: (r) => {
      message.success(zh ? `余额 ${r.balance}${r.currency ? ` ${r.currency}` : ''}` : `Balance ${r.balance} ${r.currency ?? ''}`);
      qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const buy = useMutation({
    mutationFn: () =>
      api<{ rows: Activation[] }>('/api/admin/herosms/activations', {
        method: 'POST',
        body: {
          service,
          country,
          amount: 1,
          ...(maxPrice !== undefined ? { maxPrice } : {}),
          ...(fixedPrice !== undefined ? { fixedPrice } : {}),
        },
      }),
    onSuccess: (r) => {
      const phone = r.rows[0]?.phone;
      message.success(phone ? (zh ? `已买到号码 ${phone}` : `Number ${phone} purchased`) : zh ? '已购买' : 'Purchased');
      qc.invalidateQueries({ queryKey: ['herosms-active'] });
      qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const fetchOtp = useMutation({
    mutationFn: (id: number) => api<{ otp: { smsCode?: string | null; smsText?: string | null } | null }>(`/api/admin/herosms/activations/${id}/otp`),
    onSuccess: (r, id) => {
      const code = r.otp?.smsCode;
      if (!code) {
        message.warning(zh ? '还没有收到验证码，稍后再试一次' : 'No SMS yet; try again in a moment');
        return;
      }
      void copyText(String(code));
      message.success(zh ? `验证码 ${code} 已复制` : `Code ${code} copied`);
      qc.invalidateQueries({ queryKey: ['herosms-active'] });
      void id;
    },
    onError: (err: Error) => message.error(err.message),
  });

  const finish = useMutation({
    mutationFn: (id: number) => api(`/api/admin/herosms/activations/${id}/finish`, { method: 'POST' }),
    onSuccess: () => {
      message.success(zh ? '已标记完成' : 'Marked as finished');
      qc.invalidateQueries({ queryKey: ['herosms-active'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const cancel = useMutation({
    mutationFn: (id: number) => api(`/api/admin/herosms/activations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      message.success(zh ? '已取消' : 'Canceled');
      qc.invalidateQueries({ queryKey: ['herosms-active'] });
      qc.invalidateQueries({ queryKey: ['herosms-config'] });
    },
    onError: (err: Error) => message.error(err.message),
  });

  const confirmBuy = () => {
    if (!service.trim()) return message.warning(zh ? '先填服务代码（如 tg、wa）' : 'Enter a service code first (e.g. tg)');
    if (country === undefined) return message.warning(zh ? '先选国家 ID' : 'Pick a country ID first');
    modal.confirm({
      title: zh ? '确认购买号码？' : 'Purchase a number?',
      content: zh
        ? `将从 HeroSMS 余额中扣费：服务 ${service}，国家 ${country}${maxPrice !== undefined ? `，价格上限 ${maxPrice}` : ''}。这一步会真实扣款。`
        : `This spends your HeroSMS balance: service ${service}, country ${country}${maxPrice !== undefined ? `, max ${maxPrice}` : ''}. This is a real charge.`,
      okText: zh ? '确认购买' : 'Buy',
      cancelText: zh ? '取消' : 'Cancel',
      onOk: () => buy.mutate(),
    });
  };

  const countryOptions = Array.from(new Set((offers.data?.rows ?? []).map((r) => r.country)))
    .sort((a, b) => a - b)
    .map((id) => ({ value: id, label: String(id) }));
  const serviceOptions = Array.from(new Set((offers.data?.rows ?? []).map((r) => r.service)))
    .sort()
    .map((s) => ({ value: s, label: s }));

  const columns = [
    {
      title: zh ? '号码' : 'Number',
      dataIndex: 'phone',
      render: (v: number | string, r: Activation) => (
        <Flex gap={6} align="center">
          <span>{r.countryPhoneCode ? `+${r.countryPhoneCode} ` : ''}{String(v)}</span>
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
      ),
    },
    { title: zh ? '服务' : 'Service', dataIndex: 'service', width: 90 },
    {
      title: zh ? '状态' : 'Status',
      dataIndex: 'statusText',
      width: 130,
      render: (v: string, r: Activation) => <Tag color={r.status === 4 ? 'green' : r.status === 8 ? 'default' : 'blue'}>{v}</Tag>,
    },
    {
      title: zh ? '验证码' : 'Code',
      key: 'code',
      width: 150,
      render: (_: unknown, r: Activation) =>
        r.otpLast?.smsCode ? (
          <Tag color="green" style={{ cursor: 'pointer' }} onClick={() => void copyText(String(r.otpLast?.smsCode))}>
            {r.otpLast.smsCode}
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
          <Button size="small" icon={<ReloadOutlined />} loading={fetchOtp.isPending && fetchOtp.variables === r.id} onClick={() => fetchOtp.mutate(r.id)}>
            {zh ? '取码' : 'Code'}
          </Button>
          <Button size="small" icon={<CheckOutlined />} onClick={() => finish.mutate(r.id)}>
            {zh ? '完成' : 'Finish'}
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            onClick={() =>
              modal.confirm({
                title: zh ? '取消这个号码？' : 'Cancel this activation?',
                content: zh ? '取消后号码会被释放，通常可以退款到余额。' : 'The number is released and is usually refunded to your balance.',
                okText: zh ? '取消号码' : 'Cancel it',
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

  return (
    <div style={{ maxWidth: 1080, margin: '0 auto', padding: '8px 4px 48px' }}>
      <Flex align="center" gap={12} style={{ marginBottom: 16 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/')} />
        <Typography.Title level={4} style={{ margin: 0 }}>
          <PhoneOutlined /> {zh ? 'HeroSMS 接码' : 'HeroSMS numbers'}
        </Typography.Title>
      </Flex>

      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message={zh ? '只在合规场景使用' : 'Use only in compliant scenarios'}
        description={
          zh
            ? '这条链路会真实花钱购买虚拟号码。请只用于自己的产品验证、自动化测试等合法用途；批量注册第三方账号通常违反对方服务条款，号码复用也会被风控识别。'
            : 'This spends real money on virtual numbers. Use it for your own testing or verification only; bulk account signups usually violate third-party terms.'
        }
      />

      <Card
        size="small"
        title={
          <Flex align="center" gap={8}>
            <KeyOutlined />
            {zh ? 'API Key 与余额' : 'API key and balance'}
          </Flex>
        }
        style={{ marginBottom: 16 }}
        extra={
          <Flex gap={8}>
            <Button size="small" icon={<ReloadOutlined />} loading={refreshBalance.isPending} disabled={!config.data?.configured} onClick={() => refreshBalance.mutate()}>
              {zh ? '刷新余额' : 'Refresh'}
            </Button>
            <Button
              size="small"
              type={config.data?.enabled ? 'default' : 'primary'}
              loading={toggleEnabled.isPending}
              onClick={() => toggleEnabled.mutate(!config.data?.enabled)}
            >
              {config.data?.enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          </Flex>
        }
      >
        {config.isPending ? (
          <Spin />
        ) : (
          <Flex vertical gap={12}>
            <Descriptions size="small" column={3}>
              <Descriptions.Item label={zh ? '状态' : 'State'}>
                {config.data?.enabled ? <Tag color="green">{zh ? '已启用' : 'Enabled'}</Tag> : <Tag>{zh ? '未启用' : 'Disabled'}</Tag>}
              </Descriptions.Item>
              <Descriptions.Item label="Key">
                {config.data?.configured ? <Typography.Text code>{config.data.hint}</Typography.Text> : <Typography.Text type="secondary">{zh ? '未配置' : 'Not set'}</Typography.Text>}
              </Descriptions.Item>
              <Descriptions.Item label={zh ? '余额' : 'Balance'}>
                {config.data?.balance !== null && config.data?.balance !== undefined ? (
                  <Typography.Text strong>
                    {config.data.balance}
                    {config.data.currency ? ` ${config.data.currency}` : ''}
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary">—</Typography.Text>
                )}
              </Descriptions.Item>
            </Descriptions>
            <Flex gap={8}>
              <Input.Password
                placeholder={zh ? '粘贴 HeroSMS 后台的 API Key' : 'Paste your HeroSMS API key'}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                style={{ maxWidth: 420 }}
              />
              <Button type="primary" loading={saveKey.isPending} disabled={!keyInput.trim()} onClick={() => saveKey.mutate(keyInput.trim())}>
                {zh ? '保存' : 'Save'}
              </Button>
              {config.data?.configured && (
                <Button
                  danger
                  onClick={() =>
                    modal.confirm({
                      title: zh ? '清除已保存的 API Key？' : 'Remove the stored API key?',
                      onOk: () => saveKey.mutate(''),
                      okButtonProps: { danger: true },
                      okText: zh ? '清除' : 'Remove',
                      cancelText: zh ? '取消' : 'Cancel',
                    })
                  }
                >
                  {zh ? '清除' : 'Remove'}
                </Button>
              )}
            </Flex>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {zh
                ? 'Key 会用主密钥加密后存在本机数据库，不会回显明文。保存后先点「刷新余额」验证是否可用。'
                : 'The key is encrypted with your master key and never echoed back. Refresh the balance to verify it works.'}
            </Typography.Text>
          </Flex>
        )}
      </Card>

      <Card
        size="small"
        title={
          <Flex align="center" gap={8}>
            <ShoppingCartOutlined />
            {zh ? '购买号码' : 'Buy a number'}
          </Flex>
        }
        style={{ marginBottom: 16 }}
        extra={
          <Button size="small" icon={<CloudServerOutlined />} onClick={() => qc.invalidateQueries({ queryKey: ['herosms-offers'] })} disabled={!usable}>
            {zh ? '刷新价目' : 'Refresh offers'}
          </Button>
        }
      >
        <Flex gap={12} wrap align="flex-end">
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{zh ? '服务代码' : 'Service'}</div>
            <Select
              style={{ width: 150 }}
              showSearch
              allowClear
              placeholder="tg / wa / go"
              value={service || undefined}
              options={serviceOptions}
              onChange={(v) => setService(v ?? '')}
              onSearch={(v) => setService(v)}
              notFoundContent={offers.isPending ? <Spin size="small" /> : null}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{zh ? '国家 ID' : 'Country'}</div>
            <Select
              style={{ width: 140 }}
              showSearch
              allowClear
              placeholder={zh ? '如 2' : 'e.g. 2'}
              value={country}
              options={countryOptions}
              onChange={(v) => setCountry(v ?? undefined)}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{zh ? '价格上限（可选）' : 'Max price'}</div>
            <InputNumber style={{ width: 140 }} min={0.0067} step={0.01} value={maxPrice} onChange={(v) => setMaxPrice(typeof v === 'number' ? v : undefined)} />
          </div>
          <Button type={fixedPrice ? 'primary' : 'default'} onClick={() => setFixedPrice(!fixedPrice)}>
            {zh ? `严格上限：${fixedPrice ? '开' : '关'}` : `Strict: ${fixedPrice ? 'on' : 'off'}`}
          </Button>
          <Button type="primary" icon={<ShoppingCartOutlined />} loading={buy.isPending} disabled={!usable} onClick={confirmBuy}>
            {zh ? '购买号码' : 'Buy'}
          </Button>
        </Flex>
        {!usable && (
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 10, fontSize: 12 }}>
            {zh ? '配置好 API Key 并启用后才能购买。' : 'Configure an API key and enable the integration first.'}
          </Typography.Text>
        )}
        {(offers.data?.rows.length ?? 0) > 0 && (
          <div style={{ marginTop: 12, maxHeight: 180, overflow: 'auto' }}>
            <Table
              size="small"
              rowKey={(r) => `${r.service}-${r.country}`}
              dataSource={(offers.data?.rows ?? []).slice(0, 200)}
              pagination={false}
              columns={[
                { title: zh ? '服务' : 'Service', dataIndex: 'service', width: 90 },
                { title: zh ? '国家' : 'Country', dataIndex: 'country', width: 80 },
                { title: zh ? '起价' : 'From', key: 'price', width: 100, render: (_: unknown, r: OfferRow) => r.price.min ?? r.price.default ?? '—' },
                { title: zh ? '库存' : 'Stock', dataIndex: 'count', width: 90 },
                {
                  title: '',
                  key: 'pick',
                  render: (_: unknown, r: OfferRow) => (
                    <Button
                      size="small"
                      type="link"
                      onClick={() => {
                        setService(r.service);
                        setCountry(r.country);
                        if (r.price.min !== null) setMaxPrice(r.price.min);
                      }}
                    >
                      {zh ? '选这个' : 'Pick'}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        )}
      </Card>

      <Card size="small" title={zh ? '进行中的号码' : 'Active activations'}>
        {!usable ? (
          <Empty description={zh ? '先配置 API Key 并启用' : 'Configure an API key first'} />
        ) : (
          <Table
            size="small"
            rowKey="id"
            loading={active.isPending}
            dataSource={active.data?.rows ?? []}
            pagination={false}
            columns={columns}
            locale={{ emptyText: <Empty description={zh ? '当前没有号码' : 'No active numbers'} /> }}
          />
        )}
      </Card>
    </div>
  );
}
