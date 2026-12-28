import { ApiOutlined, CheckCircleFilled, DeleteOutlined, InfoCircleOutlined, KeyOutlined, LinkOutlined, MailOutlined, PlusOutlined, QrcodeOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Checkbox, Flex, Form, Input, InputNumber, Modal, Select, Space, Switch, Tag, Typography } from 'antd';
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ProxyField } from '../../components/ProxyField';
import { RegionSelect } from '../../components/RegionBadge';
import { SenderAvatar } from '../../components/SenderAvatar';
import { SubscriptionCredentials } from './SubscriptionCredentials';
import { providerIconDomain } from '../../lib/format';
import { tip } from '../../lib/form';
import { decodeQrFromImage } from '../../lib/qrDecode';
import { computePreviewTotp, parseQrTotpUri, type ParsedQrAccount } from '../../lib/totpMigration';
import { api, type Account, type OAuthProvider, type Provider, type SendAlias } from '../../api';
import { OAUTH_META, OAUTH_PROVIDERS, oauthProviderOf, startOAuth, useOAuthConfig } from './OAuth';
import { useIsMobile } from '../../hooks/viewport';
import { t, useLocale } from '../../i18n';

type Values = {
  name: string;
  email: string;
  displayName?: string;
  aliases?: SendAlias[];
  provider: string;
  username: string;
  secret?: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  syncSinceDays: number;
  // 0 表示用默认间隔，保存时转成 null
  pollIntervalSec: number;
  proxyId: number | null;
  proxyGroupId: number | null;
  vip: boolean;
  gptSubscription?: boolean;
  museSubscription?: boolean;
  /** Muse 额度，单位「亿 token」（表单用，提交时换算为 token 数） */
  museQuotaYi?: number;
  region?: string | null;
  description?: string | null;
  accountPassword?: string;
  clearAccountPassword?: boolean;
  totpSecret?: string;
  clearTotpSecret?: boolean;
};

// 同步间隔可选值（秒）；最小 5 秒
const POLL_OPTIONS = [5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600];
/** 同步间隔的文字：小于 60 秒显示秒，整小时显示小时，整分钟显示分钟 */
export const minutes = (sec: number) => {
  if (sec < 60) return t.accountForm.seconds(sec);
  if (sec % 3600 === 0) return t.accountForm.hours(sec / 3600);
  if (sec % 60 === 0) return t.accountForm.minutes(sec / 60);
  return t.accountForm.seconds(sec);
};

type Mode = 'direct' | 'oauth';

// 放在「高级设置」里的字段：校验没通过时自动展开，免得错误提示藏在折叠里
const ADVANCED_FIELDS = ['username', 'imapHost', 'imapPort', 'smtpHost', 'smtpPort', 'syncSinceDays'];
const hitsAdvanced = (err: unknown) =>
  !!(err as { errorFields?: Array<{ name: (string | number)[] }> })?.errorFields?.some((f) => ADVANCED_FIELDS.includes(String(f.name[0])));

type SmtpResult = { ok: true } | { ok: false; error: string };
type TestResult =
  { ok: true; graph?: boolean; folders: { path: string }[]; idle: boolean; condstore: boolean; smtp?: SmtpResult } | { ok: false; error: string };

function MethodCard({ active, icon, title, desc, onClick }: { active: boolean; icon: ReactNode; title: string; desc: string; onClick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={active} className={`choice-card${active ? ' is-active' : ''}`} onClick={onClick}>
      <span className="choice-card-icon">{icon}</span>
      <span style={{ minWidth: 0 }}>
        <Typography.Text strong style={{ display: 'block' }}>
          {title}
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {desc}
        </Typography.Text>
      </span>
    </button>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Typography.Text strong className="form-section-title" style={{ display: 'block' }}>
      {children}
    </Typography.Text>
  );
}

function OAuthProviderRow({ provider, onConfigure }: { provider: OAuthProvider; onConfigure: () => void }) {
  const meta = OAUTH_META[provider];
  const cfg = useOAuthConfig(provider);
  const ready = Boolean(cfg.data?.clientId && cfg.data.hasSecret);
  return (
    <div className="oauth-provider">
      <Flex align="center" gap={12} className="oauth-provider-head">
        <span className="channel-type-icon" style={{ width: 40, height: 40, fontSize: 20, background: meta.brand }}>
          {meta.icon}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography.Text strong style={{ display: 'block' }}>
            {meta.account}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {meta.desc}
          </Typography.Text>
        </div>
        <Button type="primary" icon={<LinkOutlined />} disabled={!ready} loading={cfg.isPending} onClick={() => startOAuth(provider)}>
          {t.accountForm.loginAuthorize}
        </Button>
      </Flex>
      {!cfg.isPending && (
        <Flex align="center" gap={8} className="oauth-provider-status">
          {ready ? (
            <>
              <CheckCircleFilled style={{ color: 'var(--ant-color-success)' }} />
              <Typography.Text type="secondary">{t.accountForm.appConfigured(meta.consoleName)}</Typography.Text>
              <Typography.Link onClick={onConfigure}>{t.accountForm.editConfig}</Typography.Link>
            </>
          ) : (
            <>
              <Typography.Text type="warning">{t.accountForm.needApp(meta.consoleName)}</Typography.Text>
              <Typography.Link onClick={onConfigure}>{t.accountForm.configure}</Typography.Link>
            </>
          )}
        </Flex>
      )}
    </div>
  );
}

/** OAuth2 授权：Microsoft（Outlook / Microsoft 365）和 Google（Gmail / Workspace） */
function OAuthPanel({ onConfigure }: { onConfigure: (provider: OAuthProvider) => void }) {
  return (
    <>
      <SectionTitle>{t.accountForm.pickAccountType}</SectionTitle>
      <Flex vertical gap={10}>
        {OAUTH_PROVIDERS.map((p) => (
          <OAuthProviderRow key={p} provider={p} onConfigure={() => onConfigure(p)} />
        ))}
      </Flex>
      <ol className="channel-steps" style={{ marginTop: 16, marginBottom: 0 }}>
        {t.accountForm.oauthSteps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '12px 2px 0' }}>
        {t.accountForm.oauthOthers}
      </Typography.Paragraph>
    </>
  );
}

/** 服务器上配置的默认同步间隔（没给邮箱单独设置时用它） */
export const useSyncDefaults = () =>
  useQuery({
    queryKey: ['sync-defaults'],
    queryFn: () => api<{ pollIntervalSec: number }>('/api/admin/sync-defaults'),
    staleTime: Infinity,
  });

function HistoryRange({ value = 90, onChange }: { value?: number; onChange?: (days: number) => void }) {
  const previousDays = useRef(90);
  if (value > 0) previousDays.current = value;
  return (
    <Flex vertical gap={8}>
      <Checkbox checked={value === 0} onChange={(e) => onChange?.(e.target.checked ? 0 : previousDays.current)}>
        {t.accountForm.allHistory}
      </Checkbox>
      {value !== 0 && (
        <InputNumber
          value={value}
          min={1}
          max={36500}
          prefix={t.accountForm.recent}
          suffix={t.accountForm.daysOfMail}
          onChange={(days) => onChange?.(days ?? 90)}
          style={{ width: '100%' }}
        />
      )}
    </Flex>
  );
}

export function AccountForm({
  open,
  account,
  showHistory = false,
  onClose,
}: {
  open: boolean;
  account: Account | null;
  /** 打开时展开高级设置，并滚动到历史同步范围 */
  showHistory?: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const locale = useLocale();
  const navigate = useNavigate();
  const [form] = Form.useForm<Values>();
  const gptSubscriptionOn = Form.useWatch('gptSubscription', form);
  const museSubscriptionOn = Form.useWatch('museSubscription', form);
  const [mode, setMode] = useState<Mode>('direct');
  const [advanced, setAdvanced] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [qrScanning, setQrScanning] = useState(false);
  const [qrCandidates, setQrCandidates] = useState<ParsedQrAccount[]>([]);
  const qrInputRef = useRef<HTMLInputElement>(null);
  const providers = useQuery({ queryKey: ['providers'], queryFn: () => api<Provider[]>('/api/admin/providers') });
  const defaultPoll = useSyncDefaults().data?.pollIntervalSec;
  const providerId = Form.useWatch('provider', form);
  const email = Form.useWatch('email', form) ?? '';
  const clearAccountPassword = Form.useWatch('clearAccountPassword', form);
  const clearTotpSecret = Form.useWatch('clearTotpSecret', form);
  const provider = providers.data?.find((p) => p.id === providerId);
  // 直连能用的服务商；只能 OAuth 的（Outlook）放在 OAuth2 里
  const directProviders = providers.data?.filter((p) => !p.requiresOAuth) ?? [];
  const isOAuth = account?.authType === 'oauth2';
  const isGraph = account?.protocol === 'graph';
  const domain = email.split('@')[1]?.toLowerCase();
  const needsOAuth = !account && !!domain && !!providers.data?.some((p) => p.requiresOAuth && p.domains.includes(domain));
  // 用户名、显示名称是根据邮箱自动填的，邮箱改了就跟着改；用户自己改过的不动
  const autoFilled = useRef('');

  useEffect(() => {
    if (!open) {
      setQrCandidates([]);
      setQrScanning(false);
      return;
    }
    setResult(null);
    setQrCandidates([]);
    setQrScanning(false);
    setMode('direct');
    setAdvanced(showHistory);
    autoFilled.current = '';
    form.resetFields();
    if (account)
      form.setFieldsValue({
        ...account,
        displayName: account.displayName ?? undefined,
        aliases: account.aliases ?? [],
        smtpHost: account.smtpHost ?? undefined,
        smtpPort: account.smtpPort ?? undefined,
        smtpSecure: account.smtpSecure ?? undefined,
        pollIntervalSec: account.pollIntervalSec ?? 0,
        gptSubscription: Boolean(account.gptSubscription),
        museSubscription: Boolean(account.museSubscription),
        museQuotaYi: account.museQuotaTokens ? account.museQuotaTokens / 100_000_000 : undefined,
        region: account.region ?? undefined,
        description: account.description ?? '',
        accountPassword: '',
        clearAccountPassword: false,
        totpSecret: '',
        clearTotpSecret: false,
      });
  }, [open, account, showHistory, form]);

  const historyRef = useRef<HTMLDivElement>(null);

  const applyProvider = (id: string) => {
    const p = providers.data?.find((x) => x.id === id);
    if (!p) return;
    setResult(null);
    form.setFieldsValue({
      provider: p.id,
      imapHost: p.imap.host,
      imapPort: p.imap.port,
      imapSecure: p.imap.secure,
      smtpHost: p.smtp.host,
      smtpPort: p.smtp.port,
      smtpSecure: p.smtp.secure,
    });
  };

  // 输入邮箱后自动识别服务商、填充用户名和显示名称
  const onEmailBlur = () => {
    const value: string = (form.getFieldValue('email') ?? '').trim();
    const d = value.split('@')[1]?.toLowerCase();
    if (!d) return;
    for (const field of ['username', 'name'] as const) {
      const cur = form.getFieldValue(field);
      if (!cur || cur === autoFilled.current) form.setFieldValue(field, value);
    }
    autoFilled.current = value;
    const match = directProviders.find((p) => p.domains.includes(d));
    if (match && !account) applyProvider(match.id);
  };

  const test = async () => {
    let values: Partial<Values>;
    try {
      values = await form.validateFields(['email', 'imapHost', 'imapPort', 'username', ...(account ? [] : ['secret'])]);
    } catch (err) {
      if (hitsAdvanced(err)) setAdvanced(true);
      return;
    }
    setTesting(true);
    setResult(null);
    try {
      const all = form.getFieldsValue(true);
      setResult(await api<TestResult>('/api/admin/accounts/test', { method: 'POST', body: { ...all, ...values, id: account?.id } }));
    } catch (e) {
      setResult({ ok: false, error: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    let validated: Values;
    try {
      validated = await form.validateFields();
    } catch (err) {
      if (hitsAdvanced(err)) setAdvanced(true);
      return;
    }
    // 隐藏的字段（Graph 账户的服务器设置等）validateFields 不一定返回，从 store 里补齐
    const values = { ...(form.getFieldsValue(true) as Values), ...validated };
    setSaving(true);
    try {
      const aliases = (values.aliases ?? [])
        .filter((a) => a?.email?.trim())
        .map((a) => ({ email: a.email.trim(), ...(a.name?.trim() ? { name: a.name.trim() } : {}) }));
      const body = {
        ...values,
        aliases,
        secret: values.secret || undefined,
        pollIntervalSec: values.pollIntervalSec || null,
        museQuotaTokens: values.museSubscription
          ? Math.max(0, Math.round((values.museQuotaYi || 0) * 100_000_000))
          : null,
        region: account ? (values.region?.trim() || null) : (values.region?.trim() || undefined),
        description: account ? (values.description?.trim() || null) : (values.description?.trim() || undefined),
        accountPassword: values.clearAccountPassword ? undefined : values.accountPassword || undefined,
        clearAccountPassword: values.clearAccountPassword || undefined,
        totpSecret: values.clearTotpSecret ? undefined : values.totpSecret?.trim() || undefined,
        clearTotpSecret: values.clearTotpSecret || undefined,
      };
      if (account) await api(`/api/admin/accounts/${account.id}`, { method: 'PATCH', body });
      else await api('/api/admin/accounts', { method: 'POST', body });
      message.success(account ? t.accountForm.savedReconnecting : t.accountForm.addedSyncing);
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      await qc.invalidateQueries({ queryKey: ['admin-accounts'] });
      await qc.invalidateQueries({ queryKey: ['account-vault'] });
      onClose();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const onQrFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setQrScanning(true);
    setQrCandidates([]);
    try {
      const text = await decodeQrFromImage(file);
      const parsed = parseQrTotpUri(text);
      const usable = parsed.accounts.filter((a) => !a.unsupportedReason && a.otpauthUri);
      if (usable.length === 0) {
        message.error(t.accountForm.qrNoSupportedTotp);
        return;
      }
      if (usable.length === 1) {
        form.setFieldValue('totpSecret', usable[0]!.otpauthUri);
        form.setFieldValue('clearTotpSecret', false);
        message.success(t.accountForm.qrLoaded);
        return;
      }
      setQrCandidates(usable);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(msg === 'QR_NOT_FOUND' ? t.accountForm.qrNotFound : t.accountForm.qrInvalid(msg));
    } finally {
      setQrScanning(false);
    }
  };

  const pickQrCandidate = (entry: ParsedQrAccount) => {
    if (!entry.otpauthUri) return;
    form.setFieldValue('totpSecret', entry.otpauthUri);
    form.setFieldValue('clearTotpSecret', false);
    setQrCandidates([]);
    message.success(t.accountForm.qrLoaded);
  };

  const direct = account ? !isOAuth : mode === 'direct';
  const secretLabel = provider?.secretLabel ?? t.accountForm.password;

  return (
    <Modal
      // 打开动画结束后元素才可见，这时再滚动
      afterOpenChange={(opened) => opened && showHistory && historyRef.current?.scrollIntoView({ block: 'center' })}
      open={open}
      title={account ? t.accountForm.editTitle(account.email) : t.accountForm.addTitle}
      onCancel={onClose}
      width={720}
      destroyOnHidden
      styles={{
        body: {
          maxHeight: isMobile ? 'calc(100dvh - 228px - var(--sat) - var(--sab))' : 'calc(100dvh - 240px)',
          overflowY: 'auto',
          marginInline: -24,
          paddingInline: 24,
        },
      }}
      footer={
        direct || isOAuth ? (
          <Flex justify="space-between" gap={8} wrap>
            {direct ? (
              <Button icon={<ApiOutlined />} loading={testing} onClick={test}>
                {t.accountForm.testConnection}
              </Button>
            ) : (
              <span />
            )}
            <Space wrap>
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button type="primary" loading={saving} onClick={save}>
                {account ? t.common.save : t.accountForm.add}
              </Button>
            </Space>
          </Flex>
        ) : (
          <Button onClick={onClose}>{t.common.cancel}</Button>
        )
      }
    >
      {!account && (
        <div className="choice-cards" role="radiogroup" aria-label={t.accountForm.method}>
          <MethodCard
            active={mode === 'direct'}
            icon={<KeyOutlined />}
            title={t.accountForm.direct}
            desc={t.accountForm.directDesc}
            onClick={() => setMode('direct')}
          />
          <MethodCard
            active={mode === 'oauth'}
            icon={<LinkOutlined />}
            title={t.accountForm.oauth}
            desc={t.accountForm.oauthDesc}
            onClick={() => setMode('oauth')}
          />
        </div>
      )}

      {!account && mode === 'oauth' && <OAuthPanel onConfigure={(p) => navigate(`/settings/oauth#${p}`)} />}
      {/* 切到 OAuth2 时表单只隐藏不卸载，切回来填过的内容还在 */}
      <div style={{ display: direct || isOAuth ? undefined : 'none' }}>
        <Form
          form={form}
          layout="vertical"
          className="account-form"
          requiredMark={false}
          initialValues={{
            provider: 'qq',
            imapHost: 'imap.qq.com',
            imapPort: 993,
            imapSecure: true,
            smtpHost: 'smtp.qq.com',
            smtpPort: 465,
            smtpSecure: true,
            syncSinceDays: 90,
            pollIntervalSec: 0,
            proxyId: null,
            proxyGroupId: null,
            vip: false,
            gptSubscription: false,
            museSubscription: false,
            museQuotaYi: undefined,
            aliases: [],
          }}
        >
          <Form.Item name="provider" hidden>
            <Input />
          </Form.Item>

          {!account && (
            <Form.Item label={t.accountForm.provider}>
              <div className="provider-grid" role="radiogroup" aria-label={t.accountForm.provider}>
                {directProviders.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={p.id === providerId}
                    title={p.name}
                    className={`provider-tile${p.id === providerId ? ' is-active' : ''}`}
                    onClick={() => applyProvider(p.id)}
                  >
                    {providerIconDomain(p.id) ? (
                      <SenderAvatar address={null} name={p.name} size={18} iconDomain={providerIconDomain(p.id)} />
                    ) : (
                      <MailOutlined className="provider-tile-icon" />
                    )}
                    <span className="provider-tile-name">{p.name}</span>
                  </button>
                ))}
              </div>
            </Form.Item>
          )}

          {provider && !isOAuth && (
            <div className="provider-help">
              <InfoCircleOutlined />
              <span>
                {/* 编辑时没有服务商选择，在说明前标出是哪家 */}
                {account && <b>{t.accountForm.providerPrefix(provider.name)}</b>}
                {provider.help}
              </span>
            </div>
          )}
          {isOAuth && (
            <Alert
              type="success"
              showIcon
              title={t.accountForm.oauthConnected(OAUTH_META[oauthProviderOf(account!)].account)}
              description={t.accountForm.oauthConnectedDesc}
              style={{ marginBottom: 16 }}
            />
          )}

          <div className="form-row">
            <Form.Item name="email" label={t.accountForm.email} rules={[{ required: true, type: 'email', message: t.accountForm.emailInvalid }]}>
              <Input placeholder="name@example.com" autoCapitalize="none" onBlur={onEmailBlur} autoComplete="off" disabled={isOAuth} />
            </Form.Item>
            {!isOAuth && (
              <Form.Item
                name="secret"
                label={secretLabel}
                rules={account ? [] : [{ required: true, message: t.accountForm.secretRequired(secretLabel) }]}
                tooltip={tip(t.accountForm.secretTip)}
              >
                <Input.Password autoComplete="new-password" placeholder={account ? t.accountForm.keepSecret : undefined} />
              </Form.Item>
            )}
          </div>
          {needsOAuth && (
            <Alert
              type="warning"
              showIcon
              title={t.accountForm.microsoftNeedsOAuth}
              action={
                <Button size="small" onClick={() => setMode('oauth')}>
                  {t.accountForm.useOAuth}
                </Button>
              }
              style={{ marginTop: -4, marginBottom: 16 }}
            />
          )}
          <div className="form-row">
            <Form.Item
              name="name"
              label={t.accountForm.name}
              rules={[{ required: true, message: t.accountForm.nameRequired }]}
              tooltip={tip(t.accountForm.nameTip)}
            >
              <Input placeholder={t.accountForm.namePlaceholder} />
            </Form.Item>
            <Form.Item name="displayName" label={t.accountForm.senderName} tooltip={tip(t.accountForm.senderNameTip)}>
              <Input placeholder={t.accountForm.senderNamePlaceholder} />
            </Form.Item>
          </div>

          <Form.Item label={t.accountForm.aliases} tooltip={tip(t.accountForm.aliasesTip)} extra={t.accountForm.aliasesHint}>
            <Form.List name="aliases">
              {(fields, { add, remove }) => (
                <Flex vertical gap={8}>
                  {fields.map((field) => (
                    <Flex key={field.key} gap={8} align="start" className="account-alias-row">
                      <Form.Item
                        name={[field.name, 'email']}
                        dependencies={['email', ...fields.filter((f) => f.name !== field.name).map((f) => ['aliases', f.name, 'email'])]}
                        style={{ flex: 1, marginBottom: 0 }}
                        rules={[
                          { required: true, type: 'email', message: t.accountForm.emailInvalid },
                          ({ getFieldValue }) => ({
                            validator(_, val) {
                              const v = String(val ?? '').trim().toLowerCase();
                              if (!v) return Promise.resolve();
                              const primary = String(getFieldValue('email') ?? '').trim().toLowerCase();
                              if (primary && v === primary) return Promise.reject(new Error(t.accountForm.aliasSameAsPrimary));
                              const all: Array<{ email?: string } | undefined> = getFieldValue('aliases') ?? [];
                              const dup = all.some((item, idx) => idx !== field.name && item?.email?.trim().toLowerCase() === v);
                              if (dup) return Promise.reject(new Error(t.accountForm.aliasDuplicate));
                              return Promise.resolve();
                            },
                          }),
                        ]}
                      >
                        <Input placeholder={t.accountForm.aliasEmailPlaceholder} autoCapitalize="none" autoComplete="off" />
                      </Form.Item>
                      <Form.Item name={[field.name, 'name']} style={{ flex: 1, marginBottom: 0 }}>
                        <Input placeholder={t.accountForm.aliasNamePlaceholder} maxLength={100} autoComplete="off" />
                      </Form.Item>
                      <Button type="text" danger icon={<DeleteOutlined />} aria-label={t.common.delete} onClick={() => remove(field.name)} />
                    </Flex>
                  ))}
                  <div>
                    <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({ email: '', name: '' })}>
                      {t.accountForm.addAlias}
                    </Button>
                  </div>
                </Flex>
              )}
            </Form.List>
          </Form.Item>

          <Form.Item name="vip" label="VIP" valuePropName="checked" style={{ marginBottom: 12 }}>
            <Switch />
          </Form.Item>

          <Form.Item
            name="gptSubscription"
            label={locale === 'zh-CN' ? 'GPT 订阅账号' : 'GPT subscription'}
            valuePropName="checked"
            style={{ marginBottom: 12 }}
            tooltip={tip(
              locale === 'zh-CN'
                ? '仅勾选的账号才显示 GPT 额度面板与绑定 ChatGPT 凭证，与 VIP 开关相互独立'
                : 'Only checked accounts show the GPT usage panel and ChatGPT credential binding; independent of the VIP switch',
            )}
          >
            <Switch />
          </Form.Item>

          <Form.Item
            name="museSubscription"
            label={locale === 'zh-CN' ? 'Muse 订阅账号' : 'Muse subscription'}
            valuePropName="checked"
            style={{ marginBottom: 12 }}
            tooltip={tip(
              locale === 'zh-CN'
                ? '仅勾选的账号才显示 Muse 额度面板，与 VIP / GPT 开关相互独立'
                : 'Only checked accounts show the Muse quota panel; independent of VIP and GPT switches',
            )}
          >
            <Switch />
          </Form.Item>

          {museSubscriptionOn && (
            <Form.Item
              name="museQuotaYi"
              label={locale === 'zh-CN' ? 'Muse 额度（亿 token）' : 'Muse quota (100M tokens)'}
              style={{ marginBottom: 12 }}
              tooltip={tip(
                locale === 'zh-CN'
                  ? 'Muse 无公开余额查询接口，填入你在 Muse 账户看到的 Token 总额度，便于在邮箱列表里随时查看'
                  : 'Muse has no public balance API; enter the total token quota shown in your Muse account',
              )}
            >
              <InputNumber
                min={0}
                max={1000}
                step={1}
                precision={2}
                style={{ width: '100%' }}
                placeholder={locale === 'zh-CN' ? '例如 60 表示 60 亿 token' : 'e.g. 60 for 6B tokens'}
              />
            </Form.Item>
          )}

          <ProxyField help={t.accountForm.proxyHelp} withGroups />

          <div className="form-row">
            <Form.Item name="pollIntervalSec" label={t.accountForm.pollInterval} tooltip={tip(isGraph ? t.accountForm.pollTipGraph : t.accountForm.pollTip)}>
              <Select
                options={[
                  { value: 0, label: defaultPoll ? t.accountForm.defaultEvery(minutes(defaultPoll)) : t.accountForm.default },
                  ...POLL_OPTIONS.map((v) => ({ value: v, label: t.accountForm.every(minutes(v)) })),
                ]}
              />
            </Form.Item>
            <Form.Item name="region" label={t.accountForm.region} tooltip={tip(t.accountForm.regionTip)}>
              <RegionSelect locale={locale} placeholder={t.accountForm.regionPlaceholder} />
            </Form.Item>
          </div>

          <Form.Item name="description" label={t.accountForm.description} tooltip={tip(t.accountForm.descriptionTip)}>
            <Input allowClear maxLength={200} placeholder={t.accountForm.descriptionPlaceholder} autoComplete="off" />
          </Form.Item>

          <SectionTitle>{t.accountForm.vaultSection}</SectionTitle>
          <div className="form-row">
            <div>
              <Form.Item name="accountPassword" label={t.accountForm.accountPassword} tooltip={tip(t.accountForm.accountPasswordTip)}>
                <Input.Password
                  autoComplete="new-password"
                  disabled={Boolean(clearAccountPassword)}
                  placeholder={account?.hasAccountPassword ? t.accountForm.keepSaved : t.accountForm.accountPasswordPlaceholder}
                />
              </Form.Item>
              {account?.hasAccountPassword && (
                <Form.Item name="clearAccountPassword" valuePropName="checked" style={{ marginTop: -12, marginBottom: 12 }}>
                  <Checkbox>{t.accountForm.clearAccountPassword}</Checkbox>
                </Form.Item>
              )}
            </div>
            <div>
              <Form.Item
                name="totpSecret"
                label={
                  <Flex align="center" gap={6} wrap>
                    <span>{t.accountForm.totpSecret}</span>
                    <Button
                      size="small"
                      type="link"
                      icon={<QrcodeOutlined />}
                      loading={qrScanning}
                      disabled={Boolean(clearTotpSecret)}
                      style={{ paddingInline: 0, height: 'auto', fontSize: 12 }}
                      onClick={() => qrInputRef.current?.click()}
                    >
                      {t.accountForm.scanTotpQr}
                    </Button>
                  </Flex>
                }
                tooltip={tip(t.accountForm.totpSecretTip)}
              >
                <Input.Password
                  autoComplete="off"
                  disabled={Boolean(clearTotpSecret)}
                  placeholder={account?.hasTotp ? t.accountForm.keepSaved : t.accountForm.totpSecretPlaceholder}
                />
              </Form.Item>
              <input ref={qrInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => void onQrFileChange(e)} />
              {qrCandidates.length > 1 && (
                <div
                  style={{
                    marginTop: -10,
                    marginBottom: 12,
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid #dbeafe',
                    background: '#f8fafc',
                  }}
                >
                  <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                    {t.accountForm.pickQrAccountHint}
                  </Typography.Text>
                  <Flex vertical gap={6}>
                    {qrCandidates.map((cand) => {
                      const preview = computePreviewTotp({
                        secret: cand.secret,
                        digits: cand.digits,
                        period: cand.period,
                        algorithm: cand.algorithm,
                      });
                      return (
                        <button
                          key={cand.key}
                          type="button"
                          onClick={() => pickQrCandidate(cand)}
                          style={{
                            appearance: 'none',
                            border: '1px solid #e5e7eb',
                            borderRadius: 6,
                            background: '#ffffff',
                            padding: '6px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontFamily: 'inherit',
                          }}
                        >
                          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cand.issuer && (
                              <Tag color="blue" style={{ marginInlineEnd: 6, fontSize: 11 }}>
                                {cand.issuer}
                              </Tag>
                            )}
                            <span style={{ fontSize: 13, color: '#111827' }}>{cand.displayName || cand.name}</span>
                          </span>
                          {preview && (
                            <span
                              style={{
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                fontSize: 13,
                                fontWeight: 700,
                                color: '#2563eb',
                                flex: 'none',
                              }}
                            >
                              {preview.code}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </Flex>
                </div>
              )}
              {account?.hasTotp && (
                <Form.Item name="clearTotpSecret" valuePropName="checked" style={{ marginTop: -12, marginBottom: 12 }}>
                  <Checkbox>{t.accountForm.clearTotpSecret}</Checkbox>
                </Form.Item>
              )}
            </div>
          </div>

          {account && (
            <SubscriptionCredentials
              account={account}
              gptEnabled={Boolean(gptSubscriptionOn)}
              museEnabled={Boolean(museSubscriptionOn)}
            />
          )}

          <button type="button" className="form-advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <RightOutlined className="form-advanced-caret" />
            {t.accountForm.advanced}
            <span className="form-advanced-hint">{isGraph ? t.accountForm.advancedHintGraph : t.accountForm.advancedHint}</span>
          </button>
          {/* 收起时只隐藏不卸载，字段值和校验都还在 */}
          <div className="form-advanced-body" hidden={!advanced}>
            <Form.Item
              name="username"
              label={t.accountForm.username}
              rules={[{ required: true, message: t.accountForm.usernameRequired }]}
              tooltip={tip(t.accountForm.usernameTip)}
            >
              <Input autoCapitalize="none" autoComplete="off" disabled={isOAuth} />
            </Form.Item>
            {/* Graph 账户不用 IMAP/SMTP，服务器字段仍保留在表单里（隐藏），保存时原样带回 */}
            <Form.Item label={t.accountForm.imap} tooltip={tip(t.accountForm.imapTip)} hidden={isGraph}>
              <Flex gap={8} align="center" className="account-server-row">
                <Form.Item name="imapHost" noStyle rules={[{ required: true, message: t.accountForm.imapHostRequired }]}>
                  <Input className="account-server-host" placeholder="imap.example.com" autoCapitalize="none" />
                </Form.Item>
                <Form.Item name="imapPort" noStyle rules={[{ required: true, message: t.accountForm.imapPortRequired }]}>
                  <InputNumber className="account-server-port" min={1} max={65535} placeholder={t.accountForm.port} style={{ width: 96, flex: 'none' }} />
                </Form.Item>
                <Form.Item name="imapSecure" valuePropName="checked" noStyle>
                  <Checkbox style={{ flex: 'none' }}>SSL/TLS</Checkbox>
                </Form.Item>
              </Flex>
            </Form.Item>
            <Form.Item label={t.accountForm.smtp} tooltip={tip(t.accountForm.smtpTip)} hidden={isGraph}>
              <Flex gap={8} align="center" className="account-server-row">
                <Form.Item name="smtpHost" noStyle>
                  <Input className="account-server-host" placeholder="smtp.example.com" autoCapitalize="none" />
                </Form.Item>
                <Form.Item name="smtpPort" noStyle>
                  <InputNumber className="account-server-port" min={1} max={65535} placeholder={t.accountForm.port} style={{ width: 96, flex: 'none' }} />
                </Form.Item>
                <Form.Item name="smtpSecure" valuePropName="checked" noStyle>
                  <Checkbox style={{ flex: 'none' }}>SSL/TLS</Checkbox>
                </Form.Item>
              </Flex>
            </Form.Item>
            <div ref={historyRef}>
              <Form.Item name="syncSinceDays" label={t.accountForm.firstSync} tooltip={tip(t.accountForm.firstSyncTip)}>
                <HistoryRange />
              </Form.Item>
            </div>
          </div>

          {result &&
            (result.ok ? (
              <Flex vertical gap={8} style={{ marginTop: 16 }}>
                <Alert
                  type="success"
                  showIcon
                  title={result.graph ? t.accountForm.graphOk(result.folders.length) : t.accountForm.imapOk(result.folders.length, result.idle)}
                />
                {result.smtp && (
                  <Alert
                    type={result.smtp.ok ? 'success' : 'warning'}
                    showIcon
                    title={result.smtp.ok ? t.accountForm.smtpOk : t.accountForm.smtpFailed(result.smtp.error)}
                  />
                )}
              </Flex>
            ) : (
              <Alert type="error" showIcon title={t.accountForm.connectFailed} description={result.error} style={{ marginTop: 16 }} />
            ))}
        </Form>
      </div>
    </Modal>
  );
}
