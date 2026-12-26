import { ArrowLeftOutlined, KeyOutlined, LogoutOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Flex, Segmented } from 'antd';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../api';
import { AccountSettingsModal } from '../components/AccountSettings';
import { t, useLocale } from '../i18n';
import { publishIdentity } from '../lib/liveSession';
import { AccountsPage } from './settings/AccountsPage';
import { ProxiesPage } from './settings/ProxiesPage';
import { AiSettingsPage } from './ai/AiSettingsPage';

type SettingsTab = 'accounts' | 'proxies' | 'ai';

/** 极简设置页：管理邮箱账号、代理和 AI/翻译模型配置，并显示免登录警告 */
export function MinimalSettingsPage({ noAuth }: { noAuth: boolean }) {
  const navigate = useNavigate();
  const pathname = useLocation().pathname;
  const tab: SettingsTab = pathname === '/settings/proxies' ? 'proxies' : pathname === '/settings/ai' ? 'ai' : 'accounts';
  const qc = useQueryClient();
  const { message } = App.useApp();
  const locale = useLocale();
  const zh = locale === 'zh-CN';
  const [passwordOpen, setPasswordOpen] = useState(false);

  const logout = async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
      publishIdentity(null);
      qc.clear();
      await qc.invalidateQueries({ queryKey: ['auth'] });
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <div>
      <Flex align="center" justify="space-between" gap={12} wrap style={{ marginBottom: 16 }}>
        <Button size="large" icon={<ArrowLeftOutlined />} onClick={() => navigate('/')}>
          {zh ? '返回收件箱' : 'Back to inbox'}
        </Button>
        <Flex gap={8} wrap align="center">
          <Segmented
            value={tab}
            onChange={(val) => {
              const next = val as SettingsTab;
              navigate(next === 'accounts' ? '/settings/accounts' : next === 'proxies' ? '/settings/proxies' : '/settings/ai');
            }}
            options={[
              { value: 'accounts', label: t.accounts.title },
              { value: 'proxies', label: t.proxies.title },
              { value: 'ai', label: zh ? 'AI 与翻译' : 'AI & Translation' },
            ]}
          />
          <Button icon={<KeyOutlined />} onClick={() => setPasswordOpen(true)}>
            {t.auth.changeAdminPassword}
          </Button>
          {!noAuth && (
            <Button danger icon={<LogoutOutlined />} onClick={() => void logout()}>
              {zh ? '退出登录' : 'Sign out'}
            </Button>
          )}
        </Flex>
      </Flex>

      {noAuth && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16, borderRadius: 10 }}
          title={zh ? '免登录已开启，局域网内任何人都能查看全部邮箱' : 'No-auth mode is enabled; anyone on your LAN can view all mailboxes'}
          description={
            zh
              ? '当前设置了 DAMAIL_NO_AUTH=true，请仅在可信局域网内使用，切勿将此服务暴露到公网。'
              : 'DAMAIL_NO_AUTH=true is active. Use only on a trusted LAN and never expose this instance to the public internet.'
          }
        />
      )}

      {tab === 'ai' && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14, borderRadius: 10 }}
          title={zh ? '配置翻译模型的几点提示' : 'Tips for configuring translation models'}
          description={
            zh
              ? '1. 保存时请确保已选好「默认渠道」和「默认模型」（翻译若单独指定渠道，也必须填翻译模型），否则后端会返回 400 拒绝保存。2. 「同步模型」若报错 400，多半是平台不支持自动拉取模型列表，直接在模型输入框里手填模型名（如 tencent/Hunyuan-MT-7B）再保存即可，不影响翻译使用。'
              : '1. Pick a default channel and default model before saving (or fill in the translation model when overriding). 2. If model sync fails, just type the model name manually — sync failure does not affect translation.'
          }
        />
      )}

      <div className="minimal-settings-card">
        {tab === 'proxies' ? <ProxiesPage /> : tab === 'ai' ? <AiSettingsPage /> : <AccountsPage minimal />}
      </div>
      <AccountSettingsModal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
      />
    </div>
  );
}
