import { ArrowLeftOutlined, LogoutOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Flex } from 'antd';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { useLocale } from '../i18n';
import { publishIdentity } from '../lib/liveSession';
import { AccountsPage } from './settings/AccountsPage';

/** 极简设置页：仅保留账号管理，并在免登录开启时给出明确警告 */
export function MinimalSettingsPage({ noAuth }: { noAuth: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const locale = useLocale();
  const zh = locale === 'zh-CN';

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
        {!noAuth && (
          <Button danger icon={<LogoutOutlined />} onClick={() => void logout()}>
            {zh ? '退出登录' : 'Sign out'}
          </Button>
        )}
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
        <AccountsPage minimal />
      </div>
    </div>
  );
}
