import { publishIdentity } from './lib/liveSession';
import { useQuery } from '@tanstack/react-query';
import { Flex, Spin } from 'antd';
import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { api, type CurrentUser } from './api';
import { getLocale, isLocale, setLocale } from './i18n';
import { hideSplash } from './lib/splash';
import { isServerDown, subscribeServerDown } from './lib/serverDown';
import { MinimalLayout } from './components/MinimalLayout';
import { LoadBoundary } from './components/LoadBoundary';
import { UpdatingPage } from './components/UpdatingPage';
import { AuthPage } from './pages/AuthPage';
import { MinimalInboxPage } from './pages/MinimalInboxPage';

// 设置与 OAuth 回调页按需加载，首屏只下极简收件箱用到的代码
const MinimalSettingsPage = lazy(() => import('./pages/MinimalSettingsPage').then((m) => ({ default: m.MinimalSettingsPage })));
const OAuthResultPage = lazy(() => import('./pages/OAuthResultPage').then((m) => ({ default: m.OAuthResultPage })));

type AuthStatus = { needsSetup: boolean; user: CurrentUser | null; noAuth?: boolean };

/** 首次打开时 index.html 已经和脚本并行发出了请求，直接用；之后（或它失败时）照常请求 */
async function fetchAuthStatus() {
  const early = window.__authStatus;
  window.__authStatus = undefined;
  return (early && (await early)) || api<AuthStatus>('/api/auth/status');
}

export function App() {
  const status = useQuery({ queryKey: ['auth'], queryFn: fetchAuthStatus });
  const serverDown = useSyncExternalStore(subscribeServerDown, isServerDown, isServerDown);
  const userId = status.data?.user?.id;
  useEffect(() => {
    if (userId !== undefined) publishIdentity(userId);
  }, [userId]);
  // 登录后以账号保存的语言为准（换了设备或在别处改过）
  const saved = status.data?.user?.locale;
  useEffect(() => {
    if (isLocale(saved) && saved !== getLocale()) setLocale(saved);
  }, [saved]);
  const { pathname } = useLocation();
  const ready = !status.isPending || pathname === '/oauth/result';
  useEffect(() => {
    if (ready) hideSplash();
  }, [ready]);

  // 授权结果页不经过登录，「登录已过期」这类错误也要能看到
  if (pathname === '/oauth/result')
    return (
      <LoadBoundary>
        <Suspense fallback={null}>
          <OAuthResultPage />
        </Suspense>
      </LoadBoundary>
    );

  if (status.isPending) {
    return (
      <Flex align="center" justify="center" style={{ height: '100%' }}>
        <Spin size="large" />
      </Flex>
    );
  }
  // 后端连不上（重新部署、容器重启中）时不要退回登录页或报「连不上服务器」，
  // 而是提示正在更新系统并自动探测恢复
  if (serverDown || status.isError) return <UpdatingPage />;
  if (!status.data?.user) return <AuthPage mode={status.data?.needsSetup ? 'setup' : 'login'} />;

  const noAuth = Boolean(status.data.noAuth);

  return (
    <Routes>
      <Route element={<MinimalLayout user={status.data.user} noAuth={noAuth} />}>
        <Route path="/" element={<MinimalInboxPage />} />
        <Route path="/settings/*" element={<MinimalSettingsPage noAuth={noAuth} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
