import { GiftOutlined, InboxOutlined, MailOutlined, PhoneOutlined, QqOutlined, RobotOutlined, SettingOutlined, WechatOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Flex, Spin } from 'antd';
import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { api, type CurrentUser } from '../api';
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
  const inHeroSms = pathname === '/herosms';
  const inQqBot = pathname === '/qqbot';
  const isWide = inSettings || inFreeAi || inQqBot || inHeroSms;
  const qqSummary = useQuery({
    queryKey: ['qqbot-summary'],
    queryFn: () => api<{ userCount: number }>('/api/admin/qqbot/summary'),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const qqUsers = qqSummary.data?.userCount ?? 0;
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
            <Link
              to="/herosms"
              className={`minimal-ai-btn${inHeroSms ? ' is-active' : ''}`}
              title={locale === 'zh-CN' ? 'HeroSMS 虚拟号接码' : 'HeroSMS virtual numbers'}
            >
              <PhoneOutlined />
              <span>{locale === 'zh-CN' ? '接码' : 'SMS'}</span>
            </Link>
            <Link
              to="/qqbot"
              className={`minimal-ai-btn minimal-qq-btn${inQqBot ? ' is-active' : ''}`}
              title={locale === 'zh-CN' ? '扫码接入 QQ 机器人（已有 ' + qqUsers + ' 个用户接入 QQ）' : 'QQ Bot integration'}
            >
              <QqOutlined />
              <span>QQ</span>
              {qqUsers > 0 && <span className="minimal-qq-badge">{qqUsers}</span>}
            </Link>
            <Link
              to="/wechatbot"
              className="minimal-ai-btn minimal-wechat-btn"
              title={locale === 'zh-CN' ? '扫码接入微信机器人（官方 ClawBot 插件，免登录）' : 'WeChat Bot integration (ClawBot plugin, no login)'}
            >
              <WechatOutlined />
              <span>微信</span>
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
