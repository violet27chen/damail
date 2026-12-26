import { ArrowLeftOutlined, GlobalOutlined, KeyOutlined, LockOutlined, LogoutOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Flex, Form, Input } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../api';
import { AccountSettingsModal } from '../components/AccountSettings';
import { t, useLocale } from '../i18n';
import { publishIdentity } from '../lib/liveSession';
import { AccountsPage } from './settings/AccountsPage';
import { ProxiesPage } from './settings/ProxiesPage';

/** 免登录模式下，每次进入设置都要验证管理员密码。 */
export function MinimalSettingsPage({ noAuth }: { noAuth: boolean }) {
  const navigate = useNavigate();
  const proxies = useLocation().pathname === '/settings/proxies';
  const qc = useQueryClient();
  const { message } = App.useApp();
  const locale = useLocale();
  const zh = locale === 'zh-CN';
  const [ttlMs, setTtlMs] = useState<number | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!ttlMs) return;
    const timer = window.setTimeout(lock, ttlMs);
    window.addEventListener('pagehide', lock);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', lock);
      qc.removeQueries({ queryKey: ['admin-accounts'] });
      void api('/api/auth/management', { method: 'DELETE' }).catch(() => {});
    };
  }, [ttlMs, qc]);

  function lock() {
    setPasswordOpen(false);
    setTtlMs(null);
  }

  const unlock = async ({ password }: { password: string }) => {
    setPending(true);
    setError('');
    try {
      const grant = await api<{ ttlMs: number }>('/api/auth/management', { method: 'POST', body: { password } });
      if (mounted.current) setTtlMs(grant.ttlMs);
      else await api('/api/auth/management', { method: 'DELETE' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  };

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
        {(!noAuth || ttlMs) && (
          <Flex gap={8} wrap>
            <Button icon={<GlobalOutlined />} onClick={() => navigate(proxies ? '/settings/accounts' : '/settings/proxies')}>
              {proxies ? t.accounts.title : t.proxies.title}
            </Button>
            <Button icon={<KeyOutlined />} onClick={() => setPasswordOpen(true)}>
              {t.auth.changeAdminPassword}
            </Button>
            {noAuth ? (
              <Button icon={<LockOutlined />} onClick={lock}>
                {zh ? '锁定设置' : 'Lock settings'}
              </Button>
            ) : (
              <Button danger icon={<LogoutOutlined />} onClick={() => void logout()}>
                {zh ? '退出登录' : 'Sign out'}
              </Button>
            )}
          </Flex>
        )}
      </Flex>

      <div className="minimal-settings-card">
        {noAuth && !ttlMs ? (
          <Form
            layout="vertical"
            onFinish={unlock}
            disabled={pending}
            style={{ maxWidth: 400, margin: '32px auto', padding: '0 24px' }}
          >
            <h2>{zh ? '账号管理' : 'Manage accounts'}</h2>
            <Form.Item
              name="password"
              label={zh ? '管理密码' : 'Administrator password'}
              rules={[{ required: true, message: zh ? '请输入管理密码' : 'Enter the administrator password' }]}
            >
              <Input.Password autoFocus autoComplete="current-password" maxLength={200} />
            </Form.Item>
            {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
            <Button block type="primary" htmlType="submit" loading={pending}>
              {zh ? '解锁设置' : 'Unlock settings'}
            </Button>
          </Form>
        ) : proxies ? (
          <ProxiesPage />
        ) : (
          <AccountsPage minimal />
        )}
      </div>
      <AccountSettingsModal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        onPasswordChanged={lock}
      />
    </div>
  );
}
