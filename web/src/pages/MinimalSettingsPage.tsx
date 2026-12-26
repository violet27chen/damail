import { ArrowLeftOutlined, GlobalOutlined, KeyOutlined, LogoutOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Flex } from 'antd';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../api';
import { AccountSettingsModal } from '../components/AccountSettings';
import { t, useLocale } from '../i18n';
import { publishIdentity } from '../lib/liveSession';
import { AccountsPage } from './settings/AccountsPage';
import { ProxiesPage } from './settings/ProxiesPage';

/** 极简设置页：免登录模式下直接进入账号与代理管理，并显示明确警告 */
export function MinimalSettingsPage({ noAuth }: { noAuth: boolean }) {
  const navigate = useNavigate();
  const proxies = useLocation().pathname === '/settings/proxies';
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
        <Flex gap={8} wrap>
          <Button icon={<GlobalOutlined />} onClick={() => navigate(proxies ? '/settings/accounts' : '/settings/proxies')}>
            {proxies ? t.accounts.title : t.proxies.title}
          </Button>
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

      <div className="minimal-settings-card">
        {proxies ? <ProxiesPage /> : <AccountsPage minimal />}
      </div>
      <AccountSettingsModal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
      />
    </div>
  );
}
