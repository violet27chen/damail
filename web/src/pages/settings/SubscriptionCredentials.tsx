import { ReloadOutlined, RobotOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Checkbox, Input, Space, Spin, Tag, Typography } from 'antd';
import { useState } from 'react';
import {
  clearChatGptAuth,
  clearMuseAuth,
  getChatGptUsage,
  getMuseUsage,
  saveChatGptAuth,
  saveMuseAuth,
  type Account,
  type ChatGptUsage,
  type MuseUsage,
} from '../../api';
import { useLocale } from '../../i18n';

const EMPTY_GPT: ChatGptUsage = {
  bound: false,
  ok: false,
  email: null,
  planType: null,
  primary: null,
  secondary: null,
  fetchedAt: null,
  error: null,
  authError: false,
  hasRefreshToken: false,
};

const EMPTY_MUSE: MuseUsage = {
  bound: false,
  ok: false,
  tierId: null,
  tierName: null,
  percentUsed: null,
  resetsAt: null,
  quotaStatus: null,
  usageLabel: null,
  usageFooter: null,
  statusSubtitle: null,
  topupBalance: null,
  topupTotal: null,
  topupPercentUsed: null,
  topupLabel: null,
  fetchedAt: null,
  error: null,
  authError: false,
};

/**
 * 按当前绑定的 Gmail 账号分别保存 GPT / Muse 订阅凭证。
 * 凭证只存服务端账号保险库，前端不回显令牌内容。
 */
export function SubscriptionCredentials({
  account,
  gptEnabled,
  museEnabled,
}: {
  account: Account;
  gptEnabled: boolean;
  museEnabled: boolean;
}) {
  const zh = useLocale() === 'zh-CN';
  const { message } = App.useApp();
  const qc = useQueryClient();
  const [gptText, setGptText] = useState('');
  const [museText, setMuseText] = useState('');
  const [gptSaving, setGptSaving] = useState(false);
  const [gptClearing, setGptClearing] = useState(false);
  const [gptRefreshing, setGptRefreshing] = useState(false);
  const [gptMismatch, setGptMismatch] = useState<string | null>(null);
  const [gptAllowMismatch, setGptAllowMismatch] = useState(false);
  const [museSaving, setMuseSaving] = useState(false);
  const [museClearing, setMuseClearing] = useState(false);
  const [museRefreshing, setMuseRefreshing] = useState(false);
  const [museMismatch, setMuseMismatch] = useState<string | null>(null);
  const [museAllowMismatch, setMuseAllowMismatch] = useState(false);

  const gptQuery = useQuery({
    queryKey: ['chatgpt-usage', account.id],
    enabled: gptEnabled,
    queryFn: () => getChatGptUsage(account.id),
    staleTime: 30_000,
    retry: false,
  });
  const museQuery = useQuery({
    queryKey: ['muse-usage', account.id],
    enabled: museEnabled,
    queryFn: () => getMuseUsage(account.id),
    staleTime: 30_000,
    retry: false,
  });

  const gpt = gptQuery.data;
  const muse = museQuery.data;

  const submitGpt = async () => {
    const content = gptText.trim();
    if (!content) {
      message.warning(zh ? '请先粘贴该 Gmail 对应的 Codex 凭证' : 'Paste the Codex credential for this Gmail first');
      return;
    }
    setGptSaving(true);
    try {
      const usage = await saveChatGptAuth(account.id, content, gptAllowMismatch);
      qc.setQueryData(['chatgpt-usage', account.id], usage);
      if (usage.ok) {
        message.success(zh ? '已绑定，正在显示真实 GPT 额度' : 'Bound; showing real GPT usage');
        setGptText('');
        setGptMismatch(null);
        setGptAllowMismatch(false);
      } else {
        message.error(usage.error || (zh ? '凭证校验失败' : 'Credential check failed'));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不一致')) setGptMismatch(msg);
      else message.error(msg);
    } finally {
      setGptSaving(false);
    }
  };

  const clearGpt = async () => {
    setGptClearing(true);
    try {
      await clearChatGptAuth(account.id);
      qc.setQueryData(['chatgpt-usage', account.id], EMPTY_GPT);
      setGptMismatch(null);
      setGptAllowMismatch(false);
      message.success(zh ? '已清除 ChatGPT 凭证' : 'ChatGPT credential cleared');
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGptClearing(false);
    }
  };

  const refreshGpt = async () => {
    setGptRefreshing(true);
    try {
      const usage = await getChatGptUsage(account.id, true);
      qc.setQueryData(['chatgpt-usage', account.id], usage);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGptRefreshing(false);
    }
  };

  const submitMuse = async () => {
    const content = museText.trim();
    if (!content) {
      message.warning(zh ? '请先粘贴该 Gmail 对应的 Muse 令牌' : 'Paste the Muse token for this Gmail first');
      return;
    }
    setMuseSaving(true);
    try {
      const usage = await saveMuseAuth(account.id, content, museAllowMismatch);
      qc.setQueryData(['muse-usage', account.id], usage);
      if (usage.ok) {
        message.success(zh ? '已绑定，正在显示真实 Muse 额度' : 'Bound; showing real Muse usage');
        setMuseText('');
        setMuseMismatch(null);
        setMuseAllowMismatch(false);
      } else {
        message.error(usage.error || (zh ? 'Muse 额度校验失败' : 'Muse usage check failed'));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不一致')) setMuseMismatch(msg);
      else message.error(msg);
    } finally {
      setMuseSaving(false);
    }
  };

  const clearMuse = async () => {
    setMuseClearing(true);
    try {
      await clearMuseAuth(account.id);
      qc.setQueryData(['muse-usage', account.id], EMPTY_MUSE);
      setMuseMismatch(null);
      setMuseAllowMismatch(false);
      message.success(zh ? '已清除 Muse 令牌' : 'Muse token cleared');
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMuseClearing(false);
    }
  };

  const refreshMuse = async () => {
    setMuseRefreshing(true);
    try {
      const usage = await getMuseUsage(account.id, true);
      qc.setQueryData(['muse-usage', account.id], usage);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMuseRefreshing(false);
    }
  };

  if (!gptEnabled && !museEnabled) return null;

  const blockStyle = {
    border: '1px solid #e5e7eb',
    borderRadius: 10,
    padding: '12px 14px',
    marginBottom: 12,
    background: '#fafafa',
  } as const;

  return (
    <div style={{ marginBottom: 16 }}>
      <Typography.Text strong className="form-section-title" style={{ display: 'block' }}>
        {zh ? '订阅额度凭证（按当前 Gmail 绑定）' : 'Subscription credentials (bound to this Gmail)'}
      </Typography.Text>

      {gptEnabled && (
        <div style={blockStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <RobotOutlined />
            <Typography.Text strong>{zh ? 'ChatGPT 凭证（GPT 订阅）' : 'ChatGPT credential (GPT subscription)'}</Typography.Text>
            <Tag color={gpt?.bound ? 'green' : 'default'}>{gpt?.bound ? (zh ? '已绑定' : 'Bound') : zh ? '未绑定' : 'Not bound'}</Tag>
            {gpt?.email && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{gpt.email}</Typography.Text>}
            {gpt?.bound && (
              <Button
                type="text"
                size="small"
                icon={<ReloadOutlined spin={gptRefreshing || gptQuery.isFetching} />}
                onClick={() => void refreshGpt()}
              />
            )}
          </div>
          {gptQuery.isPending ? (
            <div style={{ fontSize: 12, color: '#6b7280' }}><Spin size="small" /> {zh ? '正在查询额度…' : 'Checking usage…'}</div>
          ) : gpt?.ok ? (
            <div style={{ fontSize: 12, color: '#4b5563', marginBottom: 8 }}>
              {gpt.planType ? `${gpt.planType} · ` : ''}
              {gpt.primary ? `${zh ? '5 小时已用' : '5h used'} ${Math.round(gpt.primary.usedPercent)}%` : ''}
              {gpt.secondary ? ` · ${zh ? '每周已用' : 'Weekly used'} ${Math.round(gpt.secondary.usedPercent)}%` : ''}
            </div>
          ) : gpt?.error ? (
            <div style={{ fontSize: 12, color: '#dc2626', marginBottom: 8 }}>{gpt.error}</div>
          ) : null}
          <Input.TextArea
            value={gptText}
            onChange={(e) => setGptText(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder={zh ? `粘贴 ${account.email} 对应的 Codex auth.json 全文或 access_token` : `Paste the Codex auth.json or access_token for ${account.email}`}
          />
          {gptMismatch && (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 8, fontSize: 12 }}
              message={gptMismatch}
              description={
                <Checkbox checked={gptAllowMismatch} onChange={(e) => setGptAllowMismatch(e.target.checked)}>
                  {zh ? '仍要绑定该凭证（再次点击保存）' : 'Bind anyway (click Save again)'}
                </Checkbox>
              }
            />
          )}
          <Space size={8} style={{ marginTop: 8 }}>
            <Button type="primary" size="small" loading={gptSaving} onClick={() => void submitGpt()}>
              {zh ? '保存并查询' : 'Save & check'}
            </Button>
            {gpt?.bound && (
              <Button danger size="small" loading={gptClearing} onClick={() => void clearGpt()}>
                {zh ? '清除凭证' : 'Clear credential'}
              </Button>
            )}
          </Space>
        </div>
      )}

      {museEnabled && (
        <div style={blockStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <RobotOutlined />
            <Typography.Text strong>{zh ? 'Muse 令牌（Muse 订阅）' : 'Muse token (Muse subscription)'}</Typography.Text>
            <Tag color={muse?.bound ? 'green' : 'default'}>{muse?.bound ? (zh ? '已绑定' : 'Bound') : zh ? '未绑定' : 'Not bound'}</Tag>
            {muse?.ok && muse.tierName && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{muse.tierName}</Typography.Text>}
            {muse?.bound && (
              <Button
                type="text"
                size="small"
                icon={<ReloadOutlined spin={museRefreshing || museQuery.isFetching} />}
                onClick={() => void refreshMuse()}
              />
            )}
          </div>
          {museQuery.isPending ? (
            <div style={{ fontSize: 12, color: '#6b7280' }}><Spin size="small" /> {zh ? '正在查询额度…' : 'Checking usage…'}</div>
          ) : muse?.ok ? (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: '#4b5563' }}>
                {muse.usageLabel || ''}{muse.topupLabel ? ` · ${muse.topupLabel}` : ''}
              </div>
              {[
                { pct: muse.percentUsed, color: '#d97706' },
                { pct: muse.topupPercentUsed, color: '#2563eb' },
              ].map((row, idx) =>
                row.pct !== null ? (
                  <div key={idx} style={{ height: 6, borderRadius: 3, background: '#e5e7eb', marginTop: 6, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, Math.max(0, row.pct))}%`, height: '100%', background: row.color }} />
                  </div>
                ) : null,
              )}
              {muse.statusSubtitle && (
                <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>{muse.statusSubtitle}</div>
              )}
            </div>
          ) : muse?.error ? (
            <div style={{ fontSize: 12, color: '#dc2626', marginBottom: 8 }}>{muse.error}</div>
          ) : null}
          <Input.TextArea
            value={museText}
            onChange={(e) => setMuseText(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder={zh ? `粘贴 ${account.email} 对应的 abraToken 或 native_credentials_v1 快照 JSON` : `Paste the abraToken or native_credentials_v1 snapshot for ${account.email}`}
          />
          {museMismatch && (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 8, fontSize: 12 }}
              message={museMismatch}
              description={
                <Checkbox checked={museAllowMismatch} onChange={(e) => setMuseAllowMismatch(e.target.checked)}>
                  {zh ? '仍要绑定该凭证（再次点击保存）' : 'Bind anyway (click Save again)'}
                </Checkbox>
              }
            />
          )}
          <Space size={8} style={{ marginTop: 8 }}>
            <Button type="primary" size="small" loading={museSaving} onClick={() => void submitMuse()}>
              {zh ? '保存并查询' : 'Save & check'}
            </Button>
            {muse?.bound && (
              <Button danger size="small" loading={museClearing} onClick={() => void clearMuse()}>
                {zh ? '清除令牌' : 'Clear token'}
              </Button>
            )}
          </Space>
        </div>
      )}
    </div>
  );
}
