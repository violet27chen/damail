import { InboxOutlined, MailOutlined, SettingOutlined } from '@ant-design/icons';
import { Flex, Spin } from 'antd';
import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import type { CurrentUser } from '../api';
import { useLiveEvents } from '../hooks/data';
import { useLocale } from '../i18n';
import { LoadBoundary } from './LoadBoundary';
import { Tooltip } from './Tooltip';

/** 极简外壳：顶部只有品牌和单个设置图标，没有侧栏、AI、规则、发信、统计、MCP/OAuth 入口 */
export function MinimalLayout({ user }: { user: CurrentUser; noAuth: boolean }) {
  useLiveEvents(user.id);
  const { pathname } = useLocation();
  const locale = useLocale();
  const inSettings = pathname.startsWith('/settings');
  const settingsLabel = locale === 'zh-CN' ? '账号管理' : 'Accounts';
  const backInboxLabel = locale === 'zh-CN' ? '返回收件箱' : 'Back to inbox';

  return (
    <div className="minimal-shell">
      <header className="minimal-header">
        <div className={`minimal-header-inner${inSettings ? ' is-wide' : ''}`}>
          <Link to="/" className="minimal-brand">
            <span className="minimal-brand-icon" aria-hidden="true">
              <MailOutlined />
            </span>
            <span className="minimal-brand-name">706工坊谷歌邮箱平台</span>
          </Link>
          <Tooltip title={inSettings ? backInboxLabel : settingsLabel}>
            <Link
              to={inSettings ? '/' : '/settings/accounts'}
              className="minimal-settings-btn"
              aria-label={inSettings ? backInboxLabel : settingsLabel}
            >
              {inSettings ? <InboxOutlined /> : <SettingOutlined />}
            </Link>
          </Tooltip>
        </div>
      </header>
      <main className={`minimal-main${inSettings ? ' is-wide' : ''}`}>
        <LoadBoundary>
          <Suspense
            fallback={
              <Flex align="center" justify="center" style={{ padding: 48 }}>
                <Spin />
              </Flex>
            }
          >
            <Outlet />
          </Suspense>
        </LoadBoundary>
      </main>
    </div>
  );
}
