import { GiftOutlined, InboxOutlined, MailOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons';
import { Flex, Spin } from 'antd';
import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import type { CurrentUser } from '../api';
import { useLiveEvents } from '../hooks/data';
import { useLocale } from '../i18n';
import { LoadBoundary } from './LoadBoundary';
import { Tooltip } from './Tooltip';

/** 极简外壳：顶部为品牌、免费 AI 配置入口和设置图标，没有侧栏 */
export function MinimalLayout({ user }: { user: CurrentUser; noAuth: boolean }) {
  useLiveEvents(user.id);
  const { pathname } = useLocation();
  const locale = useLocale();
  const inSettings = pathname.startsWith('/settings');
  const inFreeAi = pathname === '/free-ai';
  const inAssistant = pathname === '/assistant';
  const isWide = inSettings || inFreeAi;
  const settingsLabel = locale === 'zh-CN' ? '账号管理' : 'Accounts';
  const backInboxLabel = locale === 'zh-CN' ? '返回收件箱' : 'Back to inbox';
  const freeAiLabel = locale === 'zh-CN' ? '免费 AI' : 'Free AI';

  return (
    <div className="minimal-shell">
      <header className="minimal-header">
        <div className={`minimal-header-inner${isWide ? ' is-wide' : ''}`}>
          <Link to="/" className="minimal-brand">
            <span className="minimal-brand-icon" aria-hidden="true">
              <MailOutlined />
            </span>
            <span className="minimal-brand-name">星云邮箱平台</span>
          </Link>
          <div className="minimal-header-actions">
            <Link
              to="/assistant"
              className={`minimal-ai-btn minimal-assistant-btn${inAssistant ? ' is-active' : ''}`}
              title="站内 AI 助手"
            >
              <RobotOutlined />
              <span>{locale === 'zh-CN' ? 'AI 助手' : 'AI'}</span>
            </Link>
            <Link to="/free-ai" className={`minimal-ai-btn${inFreeAi ? ' is-active' : ''}`} title="免费 AI 客户端配置（Codex / Claude Code / OpenCode）">
              <GiftOutlined />
              <span>{freeAiLabel}</span>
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
        </div>
      </header>
      <main className={`minimal-main${isWide ? ' is-wide' : ''}${inAssistant ? ' is-assistant' : ''}`}>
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
