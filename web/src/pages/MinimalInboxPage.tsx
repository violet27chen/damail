import {
  ArrowLeftOutlined,
  CheckOutlined,
  ChromeOutlined,
  CloseOutlined,
  CopyOutlined,
  CrownFilled,
  DesktopOutlined,
  DownloadOutlined,
  InboxOutlined,
  EditOutlined,
  MobileOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  InfoCircleOutlined,
  EyeOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SettingOutlined,
  TagOutlined,
  TranslationOutlined,
} from '@ant-design/icons';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Empty, Flex, Input, Modal, Popover, Select, Spin, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  api,
  ApiError,
  attachmentUrl,
  batchAction,
  clearChatGptAuth,
  clearMuseAuth,
  getChatGptUsage,
  getMuseUsage,
  saveChatGptAuth,
  saveMuseAuth,
  type AccountSummary,
  type AccountVaultResponse,
  type ChatGptUsage,
  type ChatGptUsageWindow,
  type MuseUsage,
  type Folder,
  type MessageDetail,
  type MinimalMessageItem,
  type Translation,
} from '../api';
import { EmailBody } from '../components/EmailBody';
import { TranslationView } from '../components/Translation';
import { RegionBadge, RegionFlag } from '../components/RegionBadge';
import { SenderAvatar } from '../components/SenderAvatar';
import { useAccounts, useFolders } from '../hooks/data';
import { useLocale } from '../i18n';
import { copyText } from '../lib/clipboard';
import { AI_HELP_PROMPT } from '../lib/aiHelpPrompt';
import { folderLabel, formatAddress, formatSize, fullDate, shortDate, sortFolders } from '../lib/format';
import { isAggregateFolder } from '../lib/folderTree';
import { cacheTranslation } from '../lib/readerCache';
import { findRegionPreset, formatRegionLabel } from '../lib/regions';
import { formatIntervalLabel, resolveRefreshIntervalMs } from '../lib/minimalRefresh';
import { useSyncDefaults } from './settings/AccountForm';

type MessagePage = { items: MinimalMessageItem[]; nextCursor: string | null };

/** 标已读时立即更新本地缓存：邮件行去掉未读蓝点/标签，同时扣减对应文件夹未读数（账号卡片「N 未读」随之减少） */
function applyOptimisticReadToCache(qc: ReturnType<typeof useQueryClient>, target: { id: number; accountId: number; folder: string }) {
  qc.setQueriesData<{ pages: MessagePage[]; pageParams: unknown[] }>(
    { queryKey: ['minimal-messages'] },
    (old) =>
      old?.pages
        ? {
            ...old,
            pages: old.pages.map((p) => ({
              ...p,
              items: p.items.map((m) => (m.id === target.id ? { ...m, seen: true } : m)),
            })),
          }
        : old,
  );
  qc.setQueryData<Folder[]>(['folders'], (old) =>
    old?.map((f) =>
      f.accountId === target.accountId && f.path === target.folder && f.unreadCount > 0
        ? { ...f, unreadCount: f.unreadCount - 1 }
        : f,
    ),
  );
}

type MinimalMessageParams = {
  account?: number;
  folder?: number | null;
  view?: AllView;
  vip?: boolean;
  q: string;
};

type MessageListQuery = {
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  data?: { pages: MessagePage[] };
  hasNextPage?: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
};

/** 独立的分页邮件查询：普通邮箱与 VIP 分区各自分页、互不混排 */
function useMinimalMessages(params: MinimalMessageParams, refreshMs: number, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['minimal-messages', params],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams();
      sp.set('limit', '30');
      sp.set('include', 'code');
      // 选了文件夹就按文件夹查；否则显示所有已同步文件夹的邮件（含垃圾箱、已删除）
      if (params.folder != null) sp.set('folder', String(params.folder));
      else {
        if (params.account != null) sp.set('account', String(params.account));
        sp.set('view', params.view ?? 'everything');
      }
      if (params.vip !== undefined) sp.set('vip', params.vip ? '1' : '0');
      if (params.q) sp.set('q', params.q);
      if (pageParam) sp.set('cursor', pageParam);
      return api<MessagePage>(`/api/v1/messages?${sp.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: refreshMs,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 2000,
  });
}

/** 单个列表区块底部的常驻哨兵：接近视口底部时自动加载该区块的下一页 */
function MessageLoadMoreFooter({ query, zh }: { query: MessageListQuery; zh: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const loadingRef = useRef(false);
  const hasNext = Boolean(query.hasNextPage);
  const isFetchingNext = query.isFetchingNextPage;
  const fetchNext = query.fetchNextPage;
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasNext || isFetchingNext) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (loadingRef.current || !entries.some((e) => e.isIntersecting)) return;
        loadingRef.current = true;
        void fetchNext().finally(() => {
          loadingRef.current = false;
        });
      },
      { rootMargin: '0px 0px 400px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNext, isFetchingNext, fetchNext]);

  return (
    <div ref={ref} className="minimal-list-footer" aria-live="polite">
      {!query.isPending && !query.isError &&
        (query.data?.pages.some((p) => p.items.length > 0) ? (
          isFetchingNext ? (
            <span className="minimal-list-status">
              <Spin size="small" />
              {zh ? '正在加载更多…' : 'Loading more…'}
            </span>
          ) : hasNext ? (
            typeof IntersectionObserver === 'undefined' ? (
              <Button size="small" onClick={() => void query.fetchNextPage()}>
                {zh ? '加载更多' : 'Load more'}
              </Button>
            ) : (
              <span className="minimal-list-status">{zh ? '向下滚动自动加载更多' : 'Scroll down to load more'}</span>
            )
          ) : (
            <span className="minimal-list-status">{zh ? '已加载全部邮件' : 'All emails loaded'}</span>
          )
        ) : null)}
    </div>
  );
}

type AllView = 'everything' | 'inbox' | 'junk' | 'trash';
const ALL_VIEWS: AllView[] = ['everything', 'inbox', 'junk', 'trash'];

function formatTotpDisplay(code: string) {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function MinimalInboxPage() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const locale = useLocale();
  const zh = locale === 'zh-CN';
  const [params, setParams] = useSearchParams();

  const accountParam = params.get('account');
  const folderParam = params.get('folder');
  const messageParam = params.get('message');
  const qParam = params.get('q') ?? '';
  const trimmedQ = qParam.trim();
  const parsedMessageId = messageParam && /^\d+$/.test(messageParam) ? Number(messageParam) : null;
  const folderId = folderParam && /^\d+$/.test(folderParam) ? Number(folderParam) : null;

  const syncDefaults = useSyncDefaults();
  const defaultPollSec = syncDefaults.data?.pollIntervalSec ?? 300;

  const accounts = useAccounts((data) => {
    if (!data?.length) return false;
    const matched = accountParam && accountParam !== 'all' ? data.find((a) => String(a.id) === accountParam) ?? null : null;
    return resolveRefreshIntervalMs(data, matched ? matched.id : null, defaultPollSec);
  });
  const accountList = accounts.data ?? [];
  const vipAccounts = accountList.filter((a) => a.vip);
  const regularAccounts = accountList.filter((a) => !a.vip);
  const hasVipAccounts = vipAccounts.length > 0;
  // 默认停留在普通邮箱视图；URL 带 vip=1 时进入 VIP 独立视图。没有 VIP 账号时永远走原版普通视图
  const vipMode = params.get('vip') === '1' && hasVipAccounts;
  const scopeAccounts = hasVipAccounts ? (vipMode ? vipAccounts : regularAccounts) : accountList;

  const folders = useFolders();
  const folderList = folders.data ?? [];
  // 选中的文件夹：同时决定所属邮箱；没有 folder 参数时是收件箱
  const activeFolder = folderId !== null ? folderList.find((f) => f.id === folderId) ?? null : null;

  // 默认展示全部邮箱的收件箱；只有选中某个具体邮箱或文件夹时才按该邮箱过滤
  const matchedAccount = activeFolder
    ? accountList.find((a) => a.id === activeFolder.accountId) ?? null
    : accountParam && accountParam !== 'all'
      ? accountList.find((a) => String(a.id) === accountParam) ?? null
      : null;
  const isAll = !matchedAccount && !folderId;
  const activeAccount = matchedAccount;
  // 全部邮箱视图的分类：全部邮件 / 收件箱 / 垃圾邮件 / 已删除
  const viewParam = params.get('view');
  const allView: AllView = viewParam && ALL_VIEWS.includes(viewParam as AllView) ? (viewParam as AllView) : 'everything';
  const isInboxFolder = (f: Folder) => f.specialUse === '\\Inbox' || f.path.toUpperCase() === 'INBOX';
  // 当前邮箱已同步的文件夹（收件箱、垃圾箱、已删除等），供切换查看
  // 极简界面没有发信功能，不显示已发送和草稿箱
  const visibleFolders = folderList.filter(
    (f) => f.syncEnabled && !isAggregateFolder(f) && !['\\Sent', '\\Drafts'].includes(f.specialUse ?? ''),
  );
  const accountFolders = activeAccount ? sortFolders(visibleFolders.filter((f) => f.accountId === activeAccount.id)) : [];
  // 全部邮箱视图下各分类的邮件数
  const allCounts: Record<AllView, number> = { everything: 0, inbox: 0, junk: 0, trash: 0 };
  if (scopeAccounts.length) {
    const ids = new Set(scopeAccounts.map((a) => a.id));
    for (const f of visibleFolders) {
      if (!ids.has(f.accountId)) continue;
      allCounts.everything += f.localCount;
      if (isInboxFolder(f)) allCounts.inbox += f.localCount;
      if (f.specialUse === '\\Junk') allCounts.junk += f.localCount;
      if (f.specialUse === '\\Trash') allCounts.trash += f.localCount;
    }
  }

  const [descEditId, setDescEditId] = useState<number | null>(null);
  const [descDraft, setDescDraft] = useState('');
  const [savingDesc, setSavingDesc] = useState(false);
  // VIP 账号的 ChatGPT 凭证绑定弹窗与额度刷新状态
  const [gptAuthOpen, setGptAuthOpen] = useState(false);
  const [gptAuthText, setGptAuthText] = useState('');
  const [gptAuthSaving, setGptAuthSaving] = useState(false);
  const [gptAuthClearing, setGptAuthClearing] = useState(false);
  const [gptRefreshing, setGptRefreshing] = useState(false);
  // Muse 订阅账号的真实额度（同步本机客户端令牌后实时展示）
  const [museAuthOpen, setMuseAuthOpen] = useState(false);
  const [museAuthText, setMuseAuthText] = useState('');
  const [museAuthSaving, setMuseAuthSaving] = useState(false);
  const [museAuthClearing, setMuseAuthClearing] = useState(false);
  const [museRefreshing, setMuseRefreshing] = useState(false);
  const inboxStickyBarRef = useRef<HTMLDivElement | null>(null);

  const [searchInput, setSearchInput] = useState(qParam);
  useEffect(() => {
    setSearchInput(qParam);
  }, [qParam]);

  // 区分不同复制按钮的临时对勾反馈：email:<addr> | totp:<id> | pwd:<id> | mailcode:<msgId>
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  // 按需解密显示的账号密码仅保存在组件内存里，隐藏时删除，绝不写入 localStorage
  const [revealedPasswords, setRevealedPasswords] = useState<Record<number, string>>({});
  const [loadingPasswordId, setLoadingPasswordId] = useState<number | null>(null);
  const [copyingPasswordId, setCopyingPasswordId] = useState<number | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [retryingAccountId, setRetryingAccountId] = useState<number | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [extPromoDismissed, setExtPromoDismissed] = useState(() => {
    try {
      return localStorage.getItem('damail_ext_promo_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const dismissExtPromo = () => {
    setExtPromoDismissed(true);
    try {
      localStorage.setItem('damail_ext_promo_dismissed', '1');
    } catch {}
  };
  const markedReadRef = useRef(new Set<number>());

  const refreshMs = resolveRefreshIntervalMs(accountList, activeAccount ? activeAccount.id : null, defaultPollSec);
  const refreshSec = Math.round(refreshMs / 1000);
  // 列表展示所有已同步文件夹的邮件，未读数也按这些文件夹合计（已发送、草稿箱不显示，不计入）
  const unreadOf = (a: AccountSummary) => {
    const own = folderList.filter(
      (f) =>
        f.accountId === a.id &&
        f.syncEnabled &&
        !isAggregateFolder(f) &&
        !['\\Sent', '\\Drafts'].includes(f.specialUse ?? ''),
    );
    return own.length ? own.reduce((n, f) => n + f.unreadCount, 0) : a.inboxUnread || 0;
  };
  const totalUnread = scopeAccounts.reduce((sum, a) => sum + unreadOf(a), 0);
  const scopeUnread = () => {
    const idSet = new Set(scopeAccounts.map((a) => a.id));
    return visibleFolders
      .filter((f) => {
        if (!idSet.has(f.accountId)) return false;
        if (allView === 'everything') return true;
        if (allView === 'inbox') return isInboxFolder(f);
        if (allView === 'junk') return f.specialUse === '\\Junk';
        return f.specialUse === '\\Trash';
      })
      .reduce((sum, f) => sum + f.unreadCount, 0);
  };

  const listEnabled = accounts.isSuccess && accountList.length > 0;

  const vaultQuery = useQuery({
    queryKey: ['account-vault'],
    enabled: listEnabled,
    queryFn: () => api<AccountVaultResponse>('/api/admin/accounts/vault'),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  // 当前选中的 GPT 订阅账号：查询真实 ChatGPT 额度（5 小时窗口 + 每周窗口），每 60 秒自动刷新
  const activeGptId = activeAccount?.gptSubscription ? activeAccount.id : null;
  const gptUsageQuery = useQuery({
    queryKey: ['chatgpt-usage', activeGptId],
    enabled: Boolean(activeGptId),
    queryFn: () => getChatGptUsage(activeGptId as number),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  // 当前选中的 Muse 订阅账号：查询 Muse 官方真实周限额与充值余额，每 60 秒自动刷新
  const activeMuseId = activeAccount?.museSubscription ? activeAccount.id : null;
  const museUsageQuery = useQuery({
    queryKey: ['muse-usage', activeMuseId],
    enabled: Boolean(activeMuseId),
    queryFn: () => getMuseUsage(activeMuseId as number),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  // 绑定了代理/代理组的账号：进入页面和之后每 20 秒检查一次，出口地区没测出来前会持续重试直到测出
  const GEO_TTL_MS = 12 * 3600_000;
  const geoInflightRef = useRef(false);
  useEffect(() => {
    if (!accounts.data) return;
    let mounted = true;
    const tick = () => {
      if (!mounted || geoInflightRef.current || !accounts.data) return;
      const now = Date.now();
      const ids = accounts.data
        .filter((a) => {
          if (!a.proxyId && !a.proxyGroupId) return false;
          const identity = a.proxyId ?? a.proxyGroupId;
          if (!a.geoCheckedAt || a.geoProxyId !== identity) return true;
          const checked = Date.parse(a.geoCheckedAt);
          const ttl = a.geoError && a.geoError !== 'direct' ? 30_000 : GEO_TTL_MS;
          return !Number.isFinite(checked) || now - checked > ttl;
        })
        .map((a) => a.id);
      if (!ids.length) return;
      geoInflightRef.current = true;
      void api<{ accounts: Record<string, unknown> }>('/api/admin/accounts/geo/refresh', { method: 'POST', body: { ids } })
        .then(() => {
          if (mounted) return qc.invalidateQueries({ queryKey: ['accounts'] });
          return undefined;
        })
        .catch(() => {})
        .finally(() => {
          geoInflightRef.current = false;
        });
    };
    tick();
    const timer = window.setInterval(tick, 20_000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [accounts.data, qc]);

  // 公共统一说明：在设置页编辑，这里只负责展示
  const globalNoteQuery = useQuery({
    queryKey: ['inbox-note'],
    queryFn: () => api<{ text: string }>('/api/admin/inbox-note'),
    staleTime: 30_000,
  });
  const globalNoteText = (globalNoteQuery.data?.text ?? '').trim();

  // 卡片上直接编辑账号说明（只更新保险库备注字段，后端不会重启邮箱同步）
  const openDescEditor = (id: number, current?: string | null) => {
    setDescEditId(id);
    setDescDraft(current ?? '');
  };
  const saveAccountDescription = async (a: AccountSummary, nextText: string) => {
    if (savingDesc) return;
    setSavingDesc(true);
    try {
      await api(`/api/admin/accounts/${a.id}`, {
        method: 'PATCH',
        body: { description: nextText.trim() || null },
      });
      await qc.invalidateQueries({ queryKey: ['account-vault'] });
      void qc.invalidateQueries({ queryKey: ['admin-accounts'] });
      setDescEditId(null);
      message.success(zh ? '账号说明已保存' : 'Account note saved');
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSavingDesc(false);
    }
  };
  const renderDescEditor = (a: AccountSummary, current?: string | null) => (
    <div className="minimal-desc-editor" onClick={(e) => e.stopPropagation()}>
      <Input
        autoFocus
        maxLength={200}
        value={descDraft}
        onChange={(e) => setDescDraft(e.target.value)}
        onPressEnter={() => void saveAccountDescription(a, descDraft)}
        placeholder={zh ? '如：ChatGPT 主号 / 只收 Claude 验证码' : 'e.g. ChatGPT main / Claude OTP only'}
      />
      <div className="minimal-desc-editor-actions">
        {current ? (
          <Button
            type="link"
            size="small"
            danger
            disabled={savingDesc}
            onClick={() => void saveAccountDescription(a, '')}
            style={{ paddingInline: 0, marginRight: 'auto' }}
          >
            {zh ? '清空' : 'Clear'}
          </Button>
        ) : null}
        <Button size="small" disabled={savingDesc} onClick={() => setDescEditId(null)}>
          {zh ? '取消' : 'Cancel'}
        </Button>
        <Button type="primary" size="small" loading={savingDesc} onClick={() => void saveAccountDescription(a, descDraft)}>
          {zh ? '保存' : 'Save'}
        </Button>
      </div>
      <div className="minimal-desc-editor-tip">
        {zh ? '建议写这个号独有的用途或限制，共性能力不用每张都重复。' : 'Best for what makes this account different.'}
      </div>
    </div>
  );

  // 两个地区分别显示：账号里手填的「国家/地区」+ 账号绑定的代理经代理出口检测到的真实地区
  const manualRegionOf = (a: AccountSummary | null | undefined): string | null => {
    if (!a) return null;
    return vaultQuery.data?.accounts[String(a.id)]?.region ?? null;
  };
  const hasProxyOf = (a: AccountSummary | null | undefined) => Boolean(a && (a.proxyId || a.proxyGroupId));
  const proxyRegionOf = (a: AccountSummary | null | undefined): string | null => {
    if (!a || !hasProxyOf(a)) return null;
    return a.geoRegion ?? null;
  };
  const proxyRegionTitleOf = (a: AccountSummary | null | undefined): string | undefined => {
    if (!a || !hasProxyOf(a) || !a.geoRegion) return undefined;
    const label = formatRegionLabel(a.geoRegion, locale);
    const suffix = a.geoIp ? ` · ${a.geoIp}` : '';
    return zh ? `代理出口：${label}${suffix}` : `Proxy exit: ${label}${suffix}`;
  };
  // 邮件行等空间有限的地方只放一个：有代理地区用代理地区，否则用账号地区
  const displayRegionOf = (a: AccountSummary | null | undefined): string | null => proxyRegionOf(a) ?? manualRegionOf(a);
  const accountRegionById = new Map<number, string>();
  for (const a of accountList) {
    const r = displayRegionOf(a);
    if (r) accountRegionById.set(a.id, r);
  }
  const renderAccountRegions = (a: AccountSummary) => {
    const manual = manualRegionOf(a);
    const proxy = proxyRegionOf(a);
    return (
      <span className="minimal-account-regions">
        {manual && (
          <RegionBadge
            region={manual}
            locale={locale}
            className="minimal-account-region"
            title={zh ? `账号地区：${formatRegionLabel(manual, locale)}` : `Account region: ${formatRegionLabel(manual, locale)}`}
          />
        )}
        {hasProxyOf(a) &&
          (proxy ? (
            <span className="minimal-account-region minimal-account-proxy-region" title={proxyRegionTitleOf(a)}>
              <span className="minimal-account-region-tag">{zh ? '代理' : 'Proxy'}</span>
              {!manual && <RegionFlag code={findRegionPreset(proxy)?.code ?? null} />}
              <span>{formatRegionLabel(proxy, locale)}</span>
            </span>
          ) : (
            <span
              className="minimal-account-geo-pending"
              title={a.geoError && a.geoError !== 'direct' ? `${zh ? '代理出口检测中' : 'Detecting proxy region'}：${a.geoError}` : undefined}
            >
              {zh ? '检测代理地区…' : 'Detecting proxy region…'}
            </span>
          ))}
      </span>
    );
  };

  // 与服务端时钟对齐，确保浏览器本地时钟偏差时倒计时和自动换码依然准确
  const clockOffsetRef = useRef(0);
  const rolledExpiryRef = useRef<string>('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!vaultQuery.data) return;
    clockOffsetRef.current = vaultQuery.data.serverTimeMs - Date.now();
    setNowMs(Date.now());
  }, [vaultQuery.data]);

  const hasAnyTotp = Boolean(
    vaultQuery.data && Object.values(vaultQuery.data.accounts).some((entry) => entry.totp !== null),
  );

  useEffect(() => {
    if (!hasAnyTotp) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyTotp]);

  // 任意 TOTP 窗口到期后自动拉取新一轮动态验证码
  useEffect(() => {
    const data = vaultQuery.data;
    if (!data || vaultQuery.isFetching) return;
    const serverNow = nowMs + clockOffsetRef.current;
    const expired = Object.entries(data.accounts)
      .filter(([, entry]) => entry.totp && serverNow >= entry.totp.expiresAt + 250)
      .map(([id, entry]) => `${id}:${entry.totp!.expiresAt}`);
    if (!expired.length) return;
    const key = expired.join(',');
    if (rolledExpiryRef.current === key) return;
    rolledExpiryRef.current = key;
    void vaultQuery.refetch();
  }, [nowMs, vaultQuery]);

  // 普通邮箱与 VIP 是互不干扰的两个独立视图：当前视图只拉本范围的邮件，另一范围不占空间也不混入
  const messagesParams: MinimalMessageParams = {
    folder: folderId ?? undefined,
    account: folderId === null && activeAccount ? activeAccount.id : undefined,
    view: isAll ? allView : 'everything',
    vip: isAll && hasVipAccounts ? vipMode : undefined,
    q: trimmedQ,
  };
  const messagesQuery = useMinimalMessages(messagesParams, refreshMs, listEnabled && parsedMessageId === null);
  const messagesFetching = messagesQuery.isFetching;

  const detailQuery = useQuery({
    queryKey: ['minimal-message', parsedMessageId],
    enabled: parsedMessageId !== null,
    queryFn: () => api<MessageDetail>(`/api/v1/messages/${parsedMessageId}`),
    staleTime: 30_000,
  });

  // 打开未读邮件后静默标为已读（本地缓存立即生效，不等后端接口返回）
  useEffect(() => {
    const detail = detailQuery.data;
    if (!detail || detail.seen || markedReadRef.current.has(detail.id)) return;
    markedReadRef.current.add(detail.id);
    qc.setQueryData<MessageDetail>(['minimal-message', detail.id], (old) => (old ? { ...old, seen: true } : old));
    applyOptimisticReadToCache(qc, { id: detail.id, accountId: detail.accountId, folder: detail.folder });
    void batchAction([detail.id], 'read')
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['minimal-messages'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
        void qc.invalidateQueries({ queryKey: ['folders'] });
      })
      .catch(() => {
        markedReadRef.current.delete(detail.id);
        void qc.invalidateQueries({ queryKey: ['minimal-message', detail.id] });
        void qc.invalidateQueries({ queryKey: ['minimal-messages'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
        void qc.invalidateQueries({ queryKey: ['folders'] });
      });
  }, [detailQuery.data, qc]);

  // 已在看邮件列表时切换账号/文件夹：滚到吸顶标题栏处即可，不要把上方邮箱卡片再推回屏幕挡住邮件
  const scrollToInboxTop = () => {
    if (window.scrollY <= 120) return;
    const el = inboxStickyBarRef.current;
    const top = el ? el.getBoundingClientRect().top + window.scrollY - 58 : 0;
    window.scrollTo({ top: Math.max(0, Math.round(top)) });
  };

  const keepMode = (sp: URLSearchParams) => {
    if (vipMode) sp.set('vip', '1');
    return sp;
  };

  const setScopeMode = (nextVip: boolean) => {
    if (nextVip === vipMode) return;
    const sp = new URLSearchParams(params);
    if (nextVip) sp.set('vip', '1');
    else sp.delete('vip');
    sp.delete('account');
    sp.delete('folder');
    sp.delete('view');
    sp.delete('message');
    scrollToInboxTop();
    setParams(sp);
  };

  const setAccount = (next: 'all' | number) => {
    const sp = new URLSearchParams();
    // 显式写入 account=all，避免刷新时又被默认随机选邮箱逻辑改掉
    sp.set('account', next === 'all' ? 'all' : String(next));
    if (trimmedQ) sp.set('q', trimmedQ);
    scrollToInboxTop();
    setParams(keepMode(sp));
  };

  const setFolder = (f: Folder) => {
    const sp = new URLSearchParams();
    sp.set('account', String(f.accountId));
    // 收件箱也带上 folder 参数，才能明确选中它并只显示收件箱
    sp.set('folder', String(f.id));
    if (trimmedQ) sp.set('q', trimmedQ);
    scrollToInboxTop();
    setParams(keepMode(sp));
  };

  const setAllView = (v: AllView) => {
    const sp = new URLSearchParams();
    sp.set('account', 'all');
    if (v !== 'everything') sp.set('view', v);
    if (trimmedQ) sp.set('q', trimmedQ);
    scrollToInboxTop();
    setParams(keepMode(sp));
  };

  const openMessage = (id: number) => {
    const sp = new URLSearchParams(params);
    sp.set('message', String(id));
    setParams(sp);
  };

  const backToList = () => {
    const sp = new URLSearchParams(params);
    sp.delete('message');
    setParams(sp);
  };

  const submitSearch = (val: string) => {
    const next = val.trim();
    const sp = new URLSearchParams(params);
    sp.delete('message');
    if (next) sp.set('q', next);
    else sp.delete('q');
    setParams(sp);
  };

  // 未指定邮箱（或指定的邮箱已不存在）且不在文件夹/邮件详情中时，默认从当前范围随机选中一个邮箱
  useEffect(() => {
    if (!accounts.data?.length) return;
    if (folderId !== null || parsedMessageId !== null) return;
    // 明确选择「全部邮箱」或参数指向一个仍存在的邮箱时保持不动
    if (accountParam === 'all') return;
    if (accountParam && accountList.some((a) => String(a.id) === accountParam)) return;
    if (!scopeAccounts.length) return;
    const picked = scopeAccounts[Math.floor(Math.random() * scopeAccounts.length)];
    if (!picked) return;
    const sp = new URLSearchParams(params);
    sp.set('account', String(picked.id));
    setParams(sp, { replace: true });
  }, [accounts.data, accountParam, accountList, folderId, parsedMessageId, scopeAccounts, params, setParams]);

  const markCopied = (key: string) => {
    setCopiedKey(key);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
  };

  const onCopyAiHelp = async () => {
    const ok = await copyText(AI_HELP_PROMPT);
    if (ok) {
      message.success(zh ? '已复制使用提示词，粘贴发给 AI 即可' : 'Prompt copied — paste it into your AI chat');
    } else {
      message.error(zh ? '复制失败，请检查浏览器剪贴板权限' : 'Copy failed; please check clipboard permission');
    }
  };

  const openGptAuthModal = () => {
    setGptAuthText('');
    setGptAuthOpen(true);
  };
  const refreshGptUsage = async () => {
    if (!activeGptId) return;
    setGptRefreshing(true);
    try {
      const usage = await getChatGptUsage(activeGptId, true);
      qc.setQueryData(['chatgpt-usage', activeGptId], usage);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGptRefreshing(false);
    }
  };
  const submitGptAuth = async () => {
    if (!activeGptId) return;
    const content = gptAuthText.trim();
    if (!content) {
      message.warning(zh ? '请先粘贴 ChatGPT 凭证' : 'Paste the ChatGPT credential first');
      return;
    }
    setGptAuthSaving(true);
    try {
      const usage = await saveChatGptAuth(activeGptId, content);
      qc.setQueryData(['chatgpt-usage', activeGptId], usage);
      if (usage.ok) {
        message.success(zh ? '已绑定，正在显示真实 GPT 额度' : 'Bound; showing real GPT usage');
        setGptAuthOpen(false);
        setGptAuthText('');
      } else {
        message.error(usage.error || (zh ? '凭证校验失败' : 'Credential check failed'));
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGptAuthSaving(false);
    }
  };
  const clearGptAuth = async () => {
    if (!activeGptId) return;
    setGptAuthClearing(true);
    try {
      await clearChatGptAuth(activeGptId);
      qc.setQueryData<ChatGptUsage>(['chatgpt-usage', activeGptId], {
        bound: false,
        ok: false,
        email: null,
        planType: null,
        primary: null,
        secondary: null,
        fetchedAt: null,
        error: '未绑定 ChatGPT 凭证',
        authError: false,
        hasRefreshToken: false,
      });
      message.success(zh ? '已清除 ChatGPT 凭证' : 'ChatGPT credential cleared');
      setGptAuthOpen(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGptAuthClearing(false);
    }
  };

  const onCopyEmail = async (email: string) => {
    const ok = await copyText(email);
    if (ok) {
      message.success(zh ? `已复制 ${email}` : `Copied ${email}`);
      markCopied(`email:${email}`);
    } else {
      message.error(zh ? '复制失败，请手动选中地址复制' : 'Copy failed; please copy the address manually');
    }
  };

  const onCopyTotp = async (accountId: number, code: string) => {
    const ok = await copyText(code);
    if (ok) {
      message.success(zh ? `已复制验证码 ${code}` : `Copied code ${code}`);
      markCopied(`totp:${accountId}`);
    } else {
      message.error(zh ? '复制失败，请手动复制验证码' : 'Copy failed; please copy the code manually');
    }
  };

  // 单封静默标已读：立即去掉未读样式并扣减文件夹/账号未读角标，再同步到服务端
  const markOneRead = (item: Pick<MinimalMessageItem, 'id' | 'accountId' | 'folder'>) => {
    if (markedReadRef.current.has(item.id)) return;
    markedReadRef.current.add(item.id);
    applyOptimisticReadToCache(qc, item);
    void batchAction([item.id], 'read')
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['minimal-messages'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
        void qc.invalidateQueries({ queryKey: ['folders'] });
      })
      .catch(() => {
        markedReadRef.current.delete(item.id);
        void qc.invalidateQueries({ queryKey: ['minimal-messages'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
        void qc.invalidateQueries({ queryKey: ['folders'] });
      });
  };

  const onCopyMailCode = async (item: Pick<MinimalMessageItem, 'id' | 'accountId' | 'folder' | 'seen'>, code: string) => {
    if (!item.seen) markOneRead(item);
    const ok = await copyText(code);
    if (ok) {
      message.success(zh ? `已复制验证码 ${code}` : `Copied code ${code}`);
      markCopied(`mailcode:${item.id}`);
    } else {
      message.error(zh ? '复制失败，请手动复制验证码' : 'Copy failed; please copy the code manually');
    }
  };

  const onRetryAccountSync = async (accountId: number) => {
    if (retryingAccountId !== null) return;
    setRetryingAccountId(accountId);
    try {
      try {
        await api(`/api/admin/accounts/${accountId}/sync`, { method: 'POST' });
        message.success(zh ? '已发起重新同步' : 'Sync triggered');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        message.warning(zh ? '同步功能已关闭' : 'Sync is disabled');
      }
      await qc.invalidateQueries({ queryKey: ['accounts'] });
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setRetryingAccountId(null);
    }
  };

  const fetchPassword = async (accountId: number): Promise<string | null> => {
    const res = await api<{ password: string | null }>(`/api/admin/accounts/${accountId}/password`);
    return res.password;
  };

  const togglePassword = async (accountId: number) => {
    if (accountId in revealedPasswords) {
      setRevealedPasswords((prev) => {
        const next = { ...prev };
        delete next[accountId];
        return next;
      });
      return;
    }
    if (loadingPasswordId !== null) return;
    setLoadingPasswordId(accountId);
    try {
      const pwd = await fetchPassword(accountId);
      if (!pwd) {
        message.warning(zh ? '尚未设置该账号密码' : 'No account password saved yet');
        return;
      }
      setRevealedPasswords((prev) => ({ ...prev, [accountId]: pwd }));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setLoadingPasswordId(null);
    }
  };

  const copyAccountPassword = async (a: AccountSummary) => {
    if (copyingPasswordId !== null) return;
    setCopyingPasswordId(a.id);
    try {
      const pwd = a.id in revealedPasswords ? revealedPasswords[a.id]! : await fetchPassword(a.id);
      if (!pwd) {
        message.warning(zh ? '尚未设置该账号密码' : 'No account password saved yet');
        return;
      }
      const ok = await copyText(pwd);
      if (ok) {
        message.success(zh ? `已复制 ${a.email} 的密码` : `Copied password for ${a.email}`);
        markCopied(`pwd:${a.id}`);
      } else {
        message.error(zh ? '复制失败，请点显示后手动复制' : 'Copy failed; reveal and copy manually');
      }
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setCopyingPasswordId(null);
    }
  };

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const startedAt = Date.now();
    let syncDisabled = false;
    let partialSync = false;
    try {
      // 在垃圾箱、已删除或具体文件夹标签下刷新时，同步范围要覆盖全部已同步文件夹；否则只同步收件箱，当前看的文件夹根本没拉新
      const scope =
        folderId !== null || (isAll && (allView === 'junk' || allView === 'trash')) ? 'all' : 'inbox';
      const syncPath =
        !isAll && activeAccount
          ? `/api/admin/accounts/${activeAccount.id}/sync?wait=1&scope=${scope}`
          : `/api/admin/accounts/sync?wait=1&scope=${scope}`;
      try {
        const syncRes = await api<{ count?: number; synced?: number | boolean }>(syncPath, { method: 'POST' });
        if (!isAll && activeAccount) {
          partialSync = syncRes.synced === false;
        } else {
          partialSync = typeof syncRes.count === 'number' && typeof syncRes.synced === 'number' && syncRes.synced < syncRes.count;
        }
      } catch (err) {
        // SYNC_ENABLED=false 返回 409 时不阻断列表刷新
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        syncDisabled = true;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['accounts'] }),
        qc.invalidateQueries({ queryKey: ['folders'] }),
        vaultQuery.refetch(),
        parsedMessageId !== null ? detailQuery.refetch() : messagesQuery.refetch(),
      ]);
      const elapsed = Date.now() - startedAt;
      if (elapsed < 350) await new Promise((r) => window.setTimeout(r, 350 - elapsed));
      if (syncDisabled) {
        message.success(zh ? '列表已刷新' : 'List refreshed');
      } else if (partialSync) {
        message.info(zh ? '列表已刷新，部分邮箱仍在后台同步' : 'Refreshed; some mailboxes are still syncing');
      } else {
        message.success(zh ? '已同步最新邮件' : 'Synced latest mail');
      }
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  };

  const multipleAccounts = accountList.length > 1;
  // 除了已加载的分页，还要结合文件夹未读数判断：第一页都读完但后面页还有未读时，按钮也不能灰掉
  const unreadInScope =
    folderId !== null
      ? (activeFolder?.unreadCount ?? 0)
      : isAll
        ? scopeUnread()
        : activeAccount
          ? unreadOf(activeAccount)
          : totalUnread;
  const canMarkRead = unreadInScope > 0;

  const onMarkAllRead = async () => {
    if (markingRead) return;
    setMarkingRead(true);
    try {
      const res = await api<{ updated?: number }>('/api/v1/threads/mark-read', {
        method: 'POST',
        body: {
          ...(folderId !== null
            ? { folder: folderId }
            : {
                view: isAll ? allView : 'everything',
                ...(activeAccount ? { account: activeAccount.id } : {}),
                ...(isAll && hasVipAccounts ? { vip: vipMode } : {}),
              }),
          ...(trimmedQ ? { q: trimmedQ } : {}),
        },
      });
      const updated = res.updated ?? 0;
      message.success(
        updated > 0
          ? zh
            ? `已将 ${updated} 封邮件标为已读`
            : `Marked ${updated} emails as read`
          : zh
            ? '当前没有未读邮件'
            : 'No unread emails',
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['minimal-messages'] }),
        qc.invalidateQueries({ queryKey: ['accounts'] }),
        qc.invalidateQueries({ queryKey: ['folders'] }),
      ]);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setMarkingRead(false);
    }
  };

  if (accounts.isPending) {
    return (
      <Flex align="center" justify="center" style={{ padding: 64 }}>
        <Spin size="large" />
      </Flex>
    );
  }

  if (accounts.isError) {
    return <Alert type="error" showIcon title={accounts.error.message} />;
  }

  if (accountList.length === 0) {
    return (
      <div className="minimal-empty">
        <Empty description={zh ? '还没有添加邮箱账号' : 'No mail accounts yet'}>
          <Button type="primary" size="large" onClick={() => navigate('/settings/accounts?add=1')}>
            {zh ? '添加邮箱' : 'Add account'}
          </Button>
        </Empty>
      </div>
    );
  }

  const serverNow = nowMs + clockOffsetRef.current;
  const detail = parsedMessageId !== null ? detailQuery.data : undefined;

  // 顶部下拉框选项：全部邮箱 + 当前范围内的所有邮箱（含旗标、未读数、VIP 标记、备注，可输入关键词筛选）
  const selectAccounts =
    activeAccount && !scopeAccounts.some((a) => a.id === activeAccount.id)
      ? [activeAccount, ...scopeAccounts]
      : scopeAccounts;
  const mailboxOptions = [
    {
      value: 'all',
      search: `${zh ? '全部邮箱' : 'All mailboxes'} all`.toLowerCase(),
      label: (
        <span className="minimal-mailbox-option is-all">
          <InboxOutlined className="minimal-mailbox-option-icon" />
          <span className="minimal-mailbox-option-name">{zh ? '全部邮箱' : 'All mailboxes'}</span>
          <span className="minimal-mailbox-option-meta">{scopeAccounts.length}</span>
          {totalUnread > 0 && (
            <span className="minimal-mailbox-option-unread">{totalUnread > 99 ? '99+' : totalUnread}</span>
          )}
        </span>
      ),
    },
    ...selectAccounts.map((a) => {
      const manual = manualRegionOf(a);
      const proxy = proxyRegionOf(a);
      const unread = unreadOf(a);
      const note = vaultQuery.data?.accounts[String(a.id)]?.description?.trim() ?? '';
      return {
        value: String(a.id),
        search: [
          a.email,
          a.name ?? '',
          note,
          manual ?? '',
          manual ? formatRegionLabel(manual, locale) : '',
          proxy ?? '',
          proxy ? formatRegionLabel(proxy, locale) : '',
        ]
          .join(' ')
          .toLowerCase(),
        label: (
          <span className="minimal-mailbox-option">
            {(manual || proxy) && (
              <span className="minimal-mailbox-option-flags">
                <RegionFlag code={findRegionPreset(manual ?? proxy ?? '')?.code ?? null} />
              </span>
            )}
            <span className="minimal-mailbox-option-name" title={a.email}>
              {a.email}
            </span>
            {a.vip && <CrownFilled className="minimal-mailbox-option-vip" />}
            {note && <span className="minimal-mailbox-option-note">{note}</span>}
            {unread > 0 && (
              <span className="minimal-mailbox-option-unread">{unread > 99 ? '99+' : unread}</span>
            )}
          </span>
        ),
      };
    }),
  ];

  const formatQuotaReset = (w: ChatGptUsageWindow) => {
    const ms = w.resetAt ? w.resetAt * 1000 - serverNow : (w.resetAfterSeconds ?? 0) * 1000;
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec <= 0) return zh ? '即将重置' : 'Resetting soon';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return zh ? `${d} 天 ${h} 小时后重置` : `resets in ${d}d ${h}h`;
    if (h > 0) return zh ? `${h} 小时 ${m} 分后重置` : `resets in ${h}h ${m}m`;
    return zh ? `${Math.max(1, m)} 分钟后重置` : `resets in ${Math.max(1, m)}m`;
  };

  const formatGptPlan = (plan: string) => {
    const map: Record<string, string> = { plus: 'Plus', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', business: 'Business', free: 'Free', go: 'Go', edu: 'Edu' };
    return map[plan.toLowerCase()] ?? plan;
  };

  const renderQuotaWindow = (label: string, w: ChatGptUsageWindow | null) => {
    if (!w) return null;
    const used = Math.round(w.usedPercent);
    const remaining = Math.max(0, 100 - used);
    const tone = remaining <= 10 ? 'is-danger' : remaining <= 35 ? 'is-warn' : 'is-ok';
    return (
      <div className="minimal-gpt-window">
        <div className="minimal-gpt-window-top">
          <span className="minimal-gpt-window-label">{label}</span>
          <span className={`minimal-gpt-window-pct ${tone}`}>{zh ? `剩余 ${remaining}%` : `${remaining}% left`}</span>
        </div>
        <div
          className="minimal-gpt-bar"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={remaining}
        >
          <span className={`minimal-gpt-bar-fill ${tone}`} style={{ width: `${remaining}%` }} />
        </div>
        <div className="minimal-gpt-window-sub">
          {zh ? `已用 ${used}%` : `${used}% used`} · {formatQuotaReset(w)}
        </div>
      </div>
    );
  };

  const renderGptQuota = (a: AccountSummary) => {
    if (!a.gptSubscription || a.id !== activeGptId) return null;
    const usage = gptUsageQuery.data;
    return (
      <div className="minimal-gpt-usage" onClick={(e) => e.stopPropagation()}>
        <div className="minimal-gpt-head">
          <span className="minimal-gpt-title">
            <RobotOutlined aria-hidden="true" />
            <span>{zh ? 'GPT 额度' : 'GPT usage'}</span>
            {usage?.ok && usage.planType && <span className="minimal-gpt-plan">{formatGptPlan(usage.planType)}</span>}
          </span>
          <span className="minimal-gpt-actions">
            {usage?.bound && (
              <Button
                type="text"
                size="small"
                className="minimal-gpt-refresh"
                icon={<ReloadOutlined spin={gptRefreshing || gptUsageQuery.isFetching} />}
                loading={false}
                aria-label={zh ? '刷新 GPT 额度' : 'Refresh GPT usage'}
                title={zh ? '刷新 GPT 额度' : 'Refresh GPT usage'}
                onClick={() => void refreshGptUsage()}
              />
            )}
            <Button type="text" size="small" className="minimal-gpt-bind" onClick={openGptAuthModal}>
              {usage?.bound ? (zh ? '更新凭证' : 'Update credential') : zh ? '绑定凭证' : 'Bind credential'}
            </Button>
          </span>
        </div>
        {gptUsageQuery.isPending ? (
          <div className="minimal-gpt-hint">
            <Spin size="small" /> <span>{zh ? '正在查询真实额度…' : 'Fetching real usage…'}</span>
          </div>
        ) : gptUsageQuery.isError ? (
          <div className="minimal-gpt-error">
            {gptUsageQuery.error instanceof Error ? gptUsageQuery.error.message : String(gptUsageQuery.error)}
          </div>
        ) : !usage || !usage.bound ? (
          <div className="minimal-gpt-hint">
            {zh ? '未绑定 ChatGPT 凭证' : 'No ChatGPT credential bound'}
          </div>
        ) : usage.error ? (
          <div className="minimal-gpt-error">
            <span>{usage.error}</span>
            {usage.authError && (
              <Button type="link" size="small" onClick={openGptAuthModal}>
                {zh ? '重新绑定' : 'Re-bind'}
              </Button>
            )}
          </div>
        ) : usage.ok ? (
          <>
            <div className="minimal-gpt-windows">
              {renderQuotaWindow(zh ? '5 小时额度' : '5-hour limit', usage.primary)}
              {renderQuotaWindow(zh ? '每周额度' : 'Weekly limit', usage.secondary)}
            </div>
            <div className="minimal-gpt-foot">
              {usage.hasRefreshToken !== undefined
                ? `${zh ? '凭证' : 'credential'} ${usage.hasRefreshToken ? 'AT + RT' : zh ? '仅 AT' : 'AT only'}`
                : ''}
              {usage.fetchedAt ? ` · ${zh ? '更新于' : 'updated'} ${new Date(usage.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
            </div>
          </>
        ) : null}
      </div>
    );
  };

  const openMuseAuthModal = () => {
    setMuseAuthText('');
    setMuseAuthOpen(true);
  };
  const refreshMuseUsage = async () => {
    if (!activeMuseId) return;
    setMuseRefreshing(true);
    try {
      const usage = await getMuseUsage(activeMuseId, true);
      qc.setQueryData(['muse-usage', activeMuseId], usage);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMuseRefreshing(false);
    }
  };
  const submitMuseAuth = async () => {
    if (!activeMuseId) return;
    const content = museAuthText.trim();
    if (!content) {
      message.warning(zh ? '请先粘贴 abraToken 或本机凭据快照' : 'Paste the abraToken or local credential snapshot first');
      return;
    }
    setMuseAuthSaving(true);
    try {
      const usage = await saveMuseAuth(activeMuseId, content);
      qc.setQueryData(['muse-usage', activeMuseId], usage);
      if (usage.ok) {
        message.success(zh ? '已同步，正在显示真实 Muse 额度' : 'Synced; showing real Muse usage');
        setMuseAuthOpen(false);
        setMuseAuthText('');
      } else {
        message.error(usage.error || (zh ? 'Muse 额度校验失败' : 'Muse quota check failed'));
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMuseAuthSaving(false);
    }
  };
  const clearMuseToken = async () => {
    if (!activeMuseId) return;
    setMuseAuthClearing(true);
    try {
      await clearMuseAuth(activeMuseId);
      qc.setQueryData<MuseUsage>(['muse-usage', activeMuseId], {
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
        topupLabel: null,
        fetchedAt: null,
        error: null,
        authError: false,
      });
      message.success(zh ? '已清除 Muse 令牌' : 'Muse token cleared');
      setMuseAuthOpen(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMuseAuthClearing(false);
    }
  };

  const renderMuseQuota = (a: AccountSummary) => {
    if (!a.museSubscription || a.id !== activeMuseId) return null;
    const usage = museUsageQuery.data;
    const pct = usage?.ok && usage.percentUsed !== null ? usage.percentUsed : null;
    const barColor = pct !== null && pct >= 90 ? '#dc2626' : pct !== null && pct >= 70 ? '#d97706' : '#2563eb';
    return (
      <div className="minimal-gpt-usage" onClick={(e) => e.stopPropagation()}>
        <div className="minimal-gpt-head">
          <span className="minimal-gpt-title">
            <RobotOutlined aria-hidden="true" />
            <span>{zh ? 'Muse 额度' : 'Muse quota'}</span>
            {usage?.ok && usage.tierName && <span className="minimal-gpt-plan">{usage.tierName}</span>}
          </span>
          <span className="minimal-gpt-actions">
            {usage?.bound && (
              <Button
                type="text"
                size="small"
                className="minimal-gpt-refresh"
                icon={<ReloadOutlined spin={museRefreshing || museUsageQuery.isFetching} />}
                aria-label={zh ? '刷新 Muse 额度' : 'Refresh Muse quota'}
                title={zh ? '刷新 Muse 额度' : 'Refresh Muse quota'}
                onClick={() => void refreshMuseUsage()}
              />
            )}
            <Button type="text" size="small" className="minimal-gpt-bind" onClick={openMuseAuthModal}>
              {usage?.bound ? (zh ? '更新令牌' : 'Update token') : zh ? '同步本机令牌' : 'Sync local token'}
            </Button>
          </span>
        </div>
        {museUsageQuery.isPending ? (
          <div className="minimal-gpt-hint">
            <Spin size="small" /> <span>{zh ? '正在查询真实额度…' : 'Fetching real usage…'}</span>
          </div>
        ) : usage?.ok ? (
          <>
            <div className="minimal-gpt-windows">
              <div className="minimal-gpt-window">
                <div className="minimal-gpt-window-top">
                  <span className="minimal-gpt-window-label">{usage.usageLabel || (zh ? '周限额' : 'Weekly limit')}</span>
                  <span
                    className={`minimal-gpt-window-pct${pct !== null && pct >= 90 ? ' is-danger' : pct !== null && pct >= 70 ? ' is-warn' : ' is-ok'}`}
                  >
                    {pct !== null ? `${pct}%` : ''}
                  </span>
                </div>
                {pct !== null && (
                  <div className="minimal-gpt-bar">
                    <div className="minimal-gpt-bar-fill" style={{ width: `${pct}%`, background: barColor }} />
                  </div>
                )}
                {usage.statusSubtitle && <div className="minimal-gpt-hint">{usage.statusSubtitle}</div>}
              </div>
              {usage.topupLabel && (
                <div className="minimal-gpt-window">
                  <div className="minimal-gpt-window-top">
                    <span className="minimal-gpt-window-label">{usage.topupLabel}</span>
                  </div>
                </div>
              )}
            </div>
            <div className="minimal-gpt-foot">
              {usage.fetchedAt ? `${zh ? '更新于' : 'updated'} ${new Date(usage.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
            </div>
          </>
        ) : (
          <>
            <div className="minimal-gpt-hint">{usage?.error || (zh ? '未同步 Muse 本机令牌' : 'No Muse local token synced')}</div>
            {a.museQuotaTokens ? (
              <div className="minimal-gpt-foot">
                {zh ? '手动记录额度' : 'Manual quota'}: {(a.museQuotaTokens / 100_000_000).toFixed(2)} {zh ? '亿 token' : 'B tokens'}
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  };

  const renderAccountCard = (a: AccountSummary) => {
            const active = activeAccount?.id === a.id;
            const copied = copiedKey === `email:${a.email}`;
            const localPart = a.email.split('@')[0]?.toLowerCase() ?? '';
            const showName = Boolean(
              a.name && a.name.toLowerCase() !== a.email.toLowerCase() && a.name.toLowerCase() !== localPart,
            );
            const vaultEntry = vaultQuery.data?.accounts[String(a.id)];
            const totp = vaultEntry?.totp ?? null;
            const remainingSec = totp ? Math.max(0, Math.ceil((totp.expiresAt - serverNow) / 1000)) : 0;
            const totpPercent = totp ? Math.min(100, Math.max(0, (remainingSec / totp.period) * 100)) : 0;
            const totpExpiring = totp !== null && remainingSec <= 5;
            const totpCopied = copiedKey === `totp:${a.id}`;
            const pwdVisible = a.id in revealedPasswords;
            const pwdCopied = copiedKey === `pwd:${a.id}`;
            // VIP 账号密码不在平台上展示，只通过专属浏览器扩展自动填入谷歌登录页
            const showPwd = Boolean(vaultEntry?.hasPassword) && !a.vip;
            const syncError = a.enabled && a.status === 'error';
            const accountUnread = unreadOf(a);
            const hasManualRegion = Boolean(manualRegionOf(a));
            const hasMeta = Boolean(
              hasManualRegion || hasProxyOf(a) || showName || accountUnread > 0 || syncError || active,
            );

            return (
              <div
                key={a.id}
                className={`minimal-account-card${active ? ' is-active' : ''}${syncError ? ' is-error' : ''}${a.vip ? ' is-vip' : ''}`}
              >
                <div className="minimal-account-card-top">
                  <button
                    type="button"
                    className="minimal-account-select"
                    aria-pressed={active}
                    onClick={() => setAccount(a.id)}
                  >
                    <div className="minimal-account-email-row">
                      <div className="minimal-account-email" title={a.email}>
                        {a.email}
                      </div>
                      {a.vip && (
                        <span className="minimal-account-vip-tag">
                          <CrownFilled /> VIP
                        </span>
                      )}
                    </div>
                    {hasMeta && (
                      <div className="minimal-account-meta">
                        {renderAccountRegions(a)}
                        {showName && <span className="minimal-account-name">{a.name}</span>}
                        {accountUnread > 0 && (
                          <span className="minimal-account-unread has-unread">
                            <span className="minimal-unread-dot" aria-hidden="true" />
                            {zh ? `${accountUnread > 99 ? '99+' : accountUnread} 未读` : `${accountUnread > 99 ? '99+' : accountUnread} unread`}
                          </span>
                        )}
                        {syncError && (
                          <Popover
                            trigger="click"
                            placement="bottomLeft"
                            title={zh ? '同步异常' : 'Sync error'}
                            content={
                              <div style={{ maxWidth: 320 }}>
                                <div style={{ fontSize: 12, color: '#b91c1c', wordBreak: 'break-word', maxHeight: 120, overflow: 'auto' }}>
                                  {a.lastError ||
                                    (zh
                                      ? '无法连接邮箱服务器，请检查授权码或网络'
                                      : 'Cannot connect to mail server; check credentials or network')}
                                </div>
                                <Flex gap={8} justify="flex-end" style={{ marginTop: 8 }}>
                                  <Button
                                    type="link"
                                    size="small"
                                    loading={retryingAccountId === a.id}
                                    onClick={() => void onRetryAccountSync(a.id)}
                                  >
                                    {zh ? '重试' : 'Retry'}
                                  </Button>
                                  <Button
                                    type="link"
                                    size="small"
                                    icon={<SettingOutlined />}
                                    onClick={() => navigate('/settings/accounts')}
                                  >
                                    {zh ? '去设置' : 'Settings'}
                                  </Button>
                                </Flex>
                              </div>
                            }
                          >
                            <span className="minimal-account-error-tag" onClick={(e) => e.stopPropagation()}>
                              <ExclamationCircleOutlined />
                              {zh ? '同步异常' : 'Sync error'}
                            </span>
                          </Popover>
                        )}
                        {active && (
                          <span className="minimal-account-active-tag">{zh ? '当前查看' : 'Selected'}</span>
                        )}
                        {!vaultEntry?.description && !totp && !showPwd && (
                          <Popover
                            open={descEditId === a.id}
                            onOpenChange={(open) => {
                              if (open) openDescEditor(a.id, null);
                              else if (descEditId === a.id) setDescEditId(null);
                            }}
                            trigger="click"
                            placement="bottomLeft"
                            content={renderDescEditor(a, null)}
                          >
                            <button
                              type="button"
                              className="minimal-account-add-desc"
                              onClick={(e) => e.stopPropagation()}
                            >
                              + {zh ? '说明' : 'Note'}
                            </button>
                          </Popover>
                        )}
                      </div>
                    )}
                  </button>
                  <Button
                    size="small"
                    type={active ? 'primary' : 'default'}
                    className="minimal-account-copy"
                    icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                    aria-label={zh ? `复制 ${a.email}` : `Copy ${a.email}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onCopyEmail(a.email);
                    }}
                  >
                    {copied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
                  </Button>
                </div>

                {vaultEntry?.description && (
                  <Popover
                    open={descEditId === a.id}
                    onOpenChange={(open) => {
                      if (open) openDescEditor(a.id, vaultEntry.description);
                      else if (descEditId === a.id) setDescEditId(null);
                    }}
                    trigger="click"
                    placement="bottomLeft"
                    content={renderDescEditor(a, vaultEntry.description)}
                  >
                    <div
                      className="minimal-account-desc"
                      title={zh ? `${vaultEntry.description}\n（点击修改说明）` : `${vaultEntry.description} (click to edit)`}
                    >
                      <TagOutlined className="minimal-account-desc-icon" aria-hidden="true" />
                      <span className="minimal-account-desc-text">{vaultEntry.description}</span>
                      <EditOutlined className="minimal-account-desc-edit" aria-hidden="true" />
                    </div>
                  </Popover>
                )}

                {(totp || showPwd) && (
                  <div className="minimal-account-extras" onClick={(e) => e.stopPropagation()}>
                    {totp && (
                      <button
                        type="button"
                        className={`minimal-totp-btn${totpExpiring ? ' is-expiring' : ''}`}
                        aria-label={zh ? `复制 ${a.email} 的验证器验证码` : `Copy authenticator code for ${a.email}`}
                        title={zh ? '点击复制验证码' : 'Click to copy code'}
                        onClick={() => void onCopyTotp(a.id, totp.code)}
                      >
                        <SafetyCertificateOutlined className="minimal-totp-icon" />
                        <span className="minimal-totp-code">{formatTotpDisplay(totp.code)}</span>
                        <span className="minimal-totp-timer">{remainingSec}s</span>
                        <span className="minimal-totp-copy-icon">
                          {totpCopied ? <CheckOutlined /> : <CopyOutlined />}
                        </span>
                        <span className="minimal-totp-bar" style={{ width: `${totpPercent}%` }} aria-hidden="true" />
                      </button>
                    )}

                    {showPwd && (
                      <div className="minimal-pwd-box">
                        <span className="minimal-pwd-label">{zh ? '密码' : 'Pwd'}</span>
                        <span className={`minimal-pwd-value${pwdVisible ? ' is-revealed' : ''}`}>
                          {pwdVisible ? revealedPasswords[a.id] : '••••••'}
                        </span>
                        <Button
                          type="text"
                          size="small"
                          className="minimal-pwd-action"
                          loading={loadingPasswordId === a.id}
                          icon={pwdVisible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                          aria-label={
                            pwdVisible
                              ? zh
                                ? `隐藏 ${a.email} 的密码`
                                : `Hide password for ${a.email}`
                              : zh
                                ? `显示 ${a.email} 的密码`
                                : `Show password for ${a.email}`
                          }
                          onClick={() => void togglePassword(a.id)}
                        >
                          {pwdVisible ? (zh ? '隐藏' : 'Hide') : zh ? '显示' : 'Show'}
                        </Button>
                        <Button
                          type="text"
                          size="small"
                          className="minimal-pwd-action"
                          loading={copyingPasswordId === a.id}
                          icon={pwdCopied ? <CheckOutlined /> : <CopyOutlined />}
                          aria-label={zh ? `复制 ${a.email} 的密码` : `Copy password for ${a.email}`}
                          onClick={() => void copyAccountPassword(a)}
                        >
                          {pwdCopied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
                        </Button>
                      </div>
                    )}

                    {!vaultEntry?.description && (
                      <Popover
                        open={descEditId === a.id}
                        onOpenChange={(open) => {
                          if (open) openDescEditor(a.id, null);
                          else if (descEditId === a.id) setDescEditId(null);
                        }}
                        trigger="click"
                        placement="bottomLeft"
                        content={renderDescEditor(a, null)}
                      >
                        <button
                          type="button"
                          className="minimal-account-add-desc"
                          onClick={(e) => e.stopPropagation()}
                        >
                          + {zh ? '说明' : 'Note'}
                        </button>
                      </Popover>
                    )}
                  </div>
                )}

                {renderGptQuota(a)}
                {renderMuseQuota(a)}
              </div>
            );
  };

  const renderMessageResults = (query: MessageListQuery, showBadge: boolean) => {
    const rows = query.data?.pages.flatMap((pg) => pg.items) ?? [];
    if (query.isPending) {
      return (
        <div className="minimal-empty">
          <Spin />
        </div>
      );
    }
    if (query.isError) {
      return <Alert type="error" showIcon title={query.error?.message} />;
    }
    if (rows.length === 0) {
      return (
        <div className="minimal-empty">
          <Empty
            description={
              trimmedQ
                ? zh
                  ? '没有找到匹配的邮件'
                  : 'No matching emails'
                : zh
                  ? '暂无邮件，新邮件会自动显示'
                  : 'No emails yet. New mail appears automatically.'
            }
          />
        </div>
      );
    }
    return (
      <div className="minimal-mail-list">
        {rows.map((item) => {
                  const sender = item.fromName || item.fromAddress || (zh ? '(未知发件人)' : '(Unknown sender)');
                  const subject = item.subject || (zh ? '(无主题)' : '(No subject)');
                  const snippet = item.snippet?.trim();
                  const code = item.verificationCode?.trim() || null;
                  const codeCopied = code ? copiedKey === `mailcode:${item.id}` : false;
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      className={`minimal-mail-row${!item.seen ? ' is-unread' : ''}`}
                      onClick={() => openMessage(item.id)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          openMessage(item.id);
                        }
                      }}
                    >
                      <div className="minimal-mail-avatar">
                        <SenderAvatar address={item.fromAddress} name={sender} size={38} />
                      </div>
                      <div className="minimal-mail-content">
                        <div className="minimal-mail-row-top">
                          <div className="minimal-mail-sender-group">
                            {!item.seen && <span className="minimal-unread-dot" aria-hidden="true" />}
                            <span className="minimal-mail-sender">{sender}</span>
                            {!item.seen && <span className="minimal-unread-tag">{zh ? '未读' : 'Unread'}</span>}
                            {showBadge && (
                              <span
                                className="minimal-mail-account-badge"
                                title={
                                  accountRegionById.get(item.accountId)
                                    ? `${item.accountEmail} · ${formatRegionLabel(accountRegionById.get(item.accountId)!, locale)}`
                                    : item.accountEmail
                                }
                              >
                                {accountRegionById.get(item.accountId) && (
                                  <RegionFlag code={findRegionPreset(accountRegionById.get(item.accountId)!)?.code ?? null} />
                                )}
                                <span className="minimal-mail-account-badge-text">{item.accountEmail}</span>
                              </span>
                            )}
                          </div>
                          <span className="minimal-mail-time">{shortDate(item.date)}</span>
                        </div>
                        <div className="minimal-mail-subject-row">
                          <div className="minimal-mail-subject" title={subject}>
                            {subject}
                          </div>
                          {code && (
                            <button
                              type="button"
                              className={`minimal-mail-code-btn${codeCopied ? ' is-copied' : ''}`}
                              aria-label={zh ? `复制验证码 ${code}` : `Copy verification code ${code}`}
                              title={zh ? '点击一键复制验证码' : 'Click to copy verification code'}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onCopyMailCode(item, code);
                              }}
                            >
                              <span className="minimal-mail-code-label">{zh ? '验证码' : 'Code'}</span>
                              <span className="minimal-mail-code-val">{code}</span>
                              <span className="minimal-mail-code-icon">{codeCopied ? <CheckOutlined /> : <CopyOutlined />}</span>
                            </button>
                          )}
                        </div>
                        {snippet && <div className="minimal-mail-snippet-line">{snippet}</div>}
                      </div>
                    </div>
                  );
        })}
      </div>
    );
  };

  return (
    <div className={`minimal-workspace${parsedMessageId !== null ? ' is-detail-open' : ''}`}>
      {parsedMessageId === null && !extPromoDismissed && (
        <section className="minimal-ext-promo" aria-label={zh ? '浏览器自动登录扩展推荐' : 'Browser auto-login extension'}>
          <div className="minimal-ext-promo-icon" aria-hidden="true">
            <ChromeOutlined />
          </div>
          <div className="minimal-ext-promo-body">
            <div className="minimal-ext-promo-title">
              {zh ? '装个浏览器扩展，登录谷歌不用手输密码' : 'One-click Google login browser extension'}
            </div>
            <div className="minimal-ext-promo-desc">
              {zh
                ? '谷歌登录页右下角一键全自动登录（邮箱+密码+身份验证码）；扩展弹窗内可直接看邮件和提取的验证码并复制，不用打开网页。'
                : 'Click "开始登录" in the bottom-right widget on any Google sign-in page to auto-fill email, password and TOTP. Live TOTP codes for all accounts.'}
            </div>
          </div>
          <div className="minimal-ext-promo-actions">
            <a
              className="minimal-ext-promo-btn"
              href="/downloads/damail-vip-login-extension.zip"
              download="星云邮箱助手.zip"
            >
              <DownloadOutlined aria-hidden="true" />
              <span>{zh ? '下载自动登录扩展' : 'Download extension'}</span>
            </a>
            <Button size="middle" onClick={() => setDownloadOpen(true)}>
              {zh ? '安装说明' : 'Setup guide'}
            </Button>
            <Button
              type="text"
              size="small"
              className="minimal-ext-promo-close"
              icon={<CloseOutlined />}
              aria-label={zh ? '关闭扩展推荐' : 'Dismiss'}
              title={zh ? '不再显示此推荐（可随时点工具栏「自动登录扩展」下载）' : 'Hide this banner'}
              onClick={dismissExtPromo}
            />
          </div>
        </section>
      )}
      {/* 单邮箱视图：顶部下拉选择框切换邮箱（含全部邮箱），默认随机选中一个邮箱；下方展示当前邮箱信息与邮件 */}
      <section className="minimal-mailbox-switcher" aria-label={zh ? '切换邮箱' : 'Switch mailbox'}>
        <div className="minimal-switcher-row">
          <span className="minimal-switcher-label">{zh ? '当前邮箱' : 'Mailbox'}</span>
          <Select
            className="minimal-mailbox-select"
            size="large"
            showSearch
            value={!accountParam ? undefined : isAll ? 'all' : activeAccount ? String(activeAccount.id) : 'all'}
            placeholder={zh ? '正在随机选择邮箱…' : 'Picking a mailbox…'}
            filterOption={(input, option) =>
              String((option as { search?: string } | undefined)?.search ?? '')
                .toLowerCase()
                .includes(input.trim().toLowerCase())
            }
            options={mailboxOptions}
            onChange={(v) => {
              if (v === 'all') setAccount('all');
              else setAccount(Number(v));
            }}
            popupMatchSelectWidth={false}
          />
          {activeAccount && !isAll && (
            <span className="minimal-switcher-hint">
              {zh ? '下方显示该邮箱的邮件，点开即可查看正文' : 'Messages of this mailbox are shown below'}
            </span>
          )}
        </div>
        {!isAll && activeAccount && (
          <div className="minimal-current-account">{renderAccountCard(activeAccount)}</div>
        )}
      </section>

      {/* 右侧收件箱列表或邮件详情 */}
      <section
        className="minimal-inbox-section"
        aria-label={parsedMessageId !== null ? (zh ? '邮件详情' : 'Message detail') : zh ? '邮件列表' : 'Messages'}
      >
        {parsedMessageId !== null ? (
          <div>
            <div className="minimal-detail-bar">
              <Button size="middle" icon={<ArrowLeftOutlined />} onClick={backToList}>
                {zh ? '返回列表' : 'Back to list'}
              </Button>
              <Button size="middle" loading={refreshing} icon={<ReloadOutlined />} onClick={() => void onRefresh()}>
                {refreshing ? (zh ? '刷新中…' : 'Refreshing…') : zh ? '刷新' : 'Refresh'}
              </Button>
            </div>

            {detailQuery.isPending ? (
              <div className="minimal-empty">
                <Spin />
              </div>
            ) : detailQuery.isError ? (
              <Alert type="error" showIcon title={detailQuery.error.message} />
            ) : detail ? (
              <MinimalDetailCard
                detail={detail}
                copiedKey={copiedKey}
                onCopyEmail={onCopyEmail}
                onCopyMailCode={onCopyMailCode}
              />
            ) : null}
          </div>
        ) : (
          <>
            <div ref={inboxStickyBarRef} className="minimal-inbox-sticky-bar">
            <div className="minimal-inbox-head">
              {hasVipAccounts ? (
                <div className="minimal-vip-tabs" role="tablist" aria-label={zh ? '切换邮箱视图' : 'Switch mailbox view'}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!vipMode}
                    title={zh ? '切换到普通邮箱视图' : 'Switch to regular mailboxes'}
                    className={`minimal-vip-tab${!vipMode ? ' is-active' : ''}`}
                    onClick={() => setScopeMode(false)}
                  >
                    <InboxOutlined className="minimal-vip-tab-icon" />
                    <span>{zh ? '普通邮箱' : 'Regular'}</span>
                    <span className="minimal-vip-tab-count">{regularAccounts.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={vipMode}
                    title={zh ? '切换到 VIP 专属邮箱视图' : 'Switch to VIP mailboxes'}
                    className={`minimal-vip-tab is-vip${vipMode ? ' is-active' : ''}`}
                    onClick={() => setScopeMode(true)}
                  >
                    <CrownFilled className="minimal-vip-tab-icon" />
                    <span>{zh ? 'VIP 专属' : 'VIP Only'}</span>
                    <span className="minimal-vip-tab-count">{vipAccounts.length}</span>
                  </button>
                </div>
              ) : (
                <div className="minimal-inbox-title-wrap">
                  <h2 className="minimal-inbox-title">
                    {activeFolder
                      ? `${activeAccount?.email ?? ''} · ${folderLabel(activeFolder)}`
                      : isAll || !activeAccount
                        ? zh
                          ? allView === 'everything'
                            ? '全部邮件'
                            : allView === 'inbox'
                              ? '全部收件箱'
                              : allView === 'junk'
                                ? '全部垃圾邮件'
                                : '全部已删除'
                          : allView === 'everything'
                            ? 'All mail'
                            : allView === 'inbox'
                              ? 'All inboxes'
                              : allView === 'junk'
                                ? 'All junk'
                                : 'All deleted'
                        : zh
                          ? `${activeAccount.email} 的所有邮件`
                          : `${activeAccount.email} · All mail`}
                  </h2>
                </div>
              )}
              <div className="minimal-toolbar-right">
                <Button
                  size="middle"
                  loading={refreshing}
                  icon={<ReloadOutlined spin={!refreshing && messagesFetching} />}
                  title={zh ? `每 ${formatIntervalLabel(refreshSec, 'zh-CN')}自动刷新，点击立即刷新` : `Auto-refreshes every ${formatIntervalLabel(refreshSec, 'en')}; click to refresh now`}
                  onClick={() => void onRefresh()}
                >
                  {refreshing ? (zh ? '刷新中…' : 'Refreshing…') : zh ? '刷新' : 'Refresh'}
                </Button>
                <Button
                  size="middle"
                  icon={<CheckOutlined />}
                  loading={markingRead}
                  disabled={!canMarkRead}
                  onClick={() => void onMarkAllRead()}
                >
                  {zh ? '一键已读' : 'Mark read'}
                </Button>
                <Button size="middle" icon={<DownloadOutlined />} onClick={() => setDownloadOpen(true)}>
                  {zh ? '自动登录扩展' : 'Auto-login ext'}
                </Button>
                <Button
                  size="middle"
                  className="minimal-ai-help-btn"
                  icon={<RobotOutlined />}
                  title={zh ? '不会用，发给AI教你用（点击复制提示词）' : 'Copy AI help prompt to clipboard'}
                  onClick={() => void onCopyAiHelp()}
                >
                  {zh ? 'AI 教我用' : 'Ask AI'}
                </Button>
              </div>
            </div>

            {!isAll && activeAccount && (
              <div className="minimal-current-context">
                <span className="minimal-current-context-email" title={activeAccount.email}>
                  {activeAccount.email}
                  {activeFolder ? ` · ${folderLabel(activeFolder)}` : ''}
                </span>
                {(manualRegionOf(activeAccount) || hasProxyOf(activeAccount)) && renderAccountRegions(activeAccount)}
                {multipleAccounts && (
                  <Button type="link" size="small" style={{ paddingInline: 4 }} onClick={() => setAccount('all')}>
                    {zh ? '查看全部' : 'Show all'}
                  </Button>
                )}
              </div>
            )}

            <div className="minimal-filter-bar">
              {isAll && (
                <div className="minimal-folder-tabs" role="tablist" aria-label={zh ? '切换分类' : 'Categories'}>
                  {(
                    [
                      ['everything', zh ? '全部' : 'All', allCounts.everything],
                      ['inbox', zh ? '收件箱' : 'Inbox', allCounts.inbox],
                      ['junk', zh ? '垃圾邮件' : 'Junk', allCounts.junk],
                      ['trash', zh ? '已删除' : 'Deleted', allCounts.trash],
                    ] as Array<[AllView, string, number]>
                  ).map(([key, label, n]) => {
                    const active = allView === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`minimal-folder-tab${active ? ' is-active' : ''}`}
                        onClick={() => setAllView(key)}
                      >
                        <span>{label}</span>
                        {n > 0 && <span className="minimal-folder-tab-count">{n > 99 ? '99+' : n}</span>}
                      </button>
                    );
                  })}
                </div>
              )}

              {activeAccount && accountFolders.length > 1 && (
                <div className="minimal-folder-tabs" role="tablist" aria-label={zh ? '切换文件夹' : 'Folders'}>
                  {(() => {
                    const total = accountFolders.reduce((n, f) => n + f.localCount, 0);
                    const active = folderId === null || !activeFolder;
                    return (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`minimal-folder-tab${active ? ' is-active' : ''}`}
                        onClick={() => setAccount(activeAccount.id)}
                      >
                        <span>{zh ? '全部' : 'All'}</span>
                        {total > 0 && <span className="minimal-folder-tab-count">{total > 99 ? '99+' : total}</span>}
                      </button>
                    );
                  })()}
                  {accountFolders.map((f) => {
                    const active = folderId !== null && activeFolder?.id === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`minimal-folder-tab${active ? ' is-active' : ''}`}
                        onClick={() => setFolder(f)}
                      >
                        <span>{folderLabel(f)}</span>
                        {f.localCount > 0 && <span className="minimal-folder-tab-count">{f.localCount > 99 ? '99+' : f.localCount}</span>}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="minimal-toolbar minimal-toolbar-inline">
                <Input
                  allowClear
                  className="minimal-search"
                  size="middle"
                  prefix={<SearchOutlined style={{ color: '#9ca3af' }} />}
                  placeholder={zh ? '搜索发件人、主题或内容…' : 'Search sender, subject, or content...'}
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    if (e.target.value === '' && trimmedQ) submitSearch('');
                  }}
                  onPressEnter={(e) => submitSearch((e.target as HTMLInputElement).value)}
                />
              </div>
            </div>
            </div>

            {renderMessageResults(messagesQuery, isAll && multipleAccounts)}
            <MessageLoadMoreFooter query={messagesQuery} zh={zh} />
          </>
        )}
      </section>

      <Modal
        open={downloadOpen}
        onCancel={() => setDownloadOpen(false)}
        footer={null}
        title={zh ? '客户端与浏览器扩展' : 'Apps & browser extension'}
        width={460}
      >
        <p className="minimal-download-tip">
          {zh
            ? '装到桌面或手机后不用每次记内网地址：首次打开填一次服务器地址即可永久记住；没连内网或服务器未启动时会有友好提示，不会直接报错。'
            : 'Open without typing the LAN address each time: enter your server URL once and it is remembered. Offline shows a friendly hint instead of a browser error.'}
        </p>
        <div className="minimal-download-list">
          <a
            className="minimal-download-item"
            href="/downloads/damail-windows-setup.exe"
            download="星云邮箱平台-Windows.exe"
          >
            <DesktopOutlined className="minimal-download-icon" aria-hidden="true" />
            <span className="minimal-download-meta">
              <strong>{zh ? 'Windows 客户端' : 'Windows app'}</strong>
              <span>{zh ? '安装版 .exe · 约 1.9 MB' : 'Installer .exe · ~1.9 MB'}</span>
            </span>
            <span className="minimal-download-cta">
              <DownloadOutlined aria-hidden="true" />
              {zh ? '下载' : 'Download'}
            </span>
          </a>
          <a className="minimal-download-item" href="/downloads/damail-android.apk" download="星云邮箱平台-Android.apk">
            <MobileOutlined className="minimal-download-icon" aria-hidden="true" />
            <span className="minimal-download-meta">
              <strong>{zh ? '安卓客户端' : 'Android app'}</strong>
              <span>{zh ? '安装包 .apk · 约 640 KB' : 'Package .apk · ~640 KB'}</span>
            </span>
            <span className="minimal-download-cta">
              <DownloadOutlined aria-hidden="true" />
              {zh ? '下载' : 'Download'}
            </span>
          </a>
          <a
            className="minimal-download-item"
            href="/downloads/damail-vip-login-extension.zip"
            download="星云邮箱助手.zip"
          >
            <ChromeOutlined className="minimal-download-icon" aria-hidden="true" />
            <span className="minimal-download-meta">
              <strong>{zh ? '谷歌邮箱助手浏览器扩展' : 'Gmail helper browser extension'}</strong>
              <span>{zh ? 'Chrome / Edge · 全部账号一键自动登录（邮箱+密码+验证码全自动）' : 'Chrome / Edge · full automatic login (email, password & TOTP) for all accounts'}</span>
            </span>
            <span className="minimal-download-cta">
              <DownloadOutlined aria-hidden="true" />
              {zh ? '下载' : 'Download'}
            </span>
          </a>
        </div>
        <p className="minimal-download-tip">
          {zh
            ? '扩展安装/更新：下载后解压覆盖旧文件夹 → 打开 chrome://extensions 开启「开发者模式」→ 第一次安装点「加载已解压的扩展程序」选中文件夹；已装过的点该扩展卡片上的刷新按钮即可。弹窗每次打开随机聚焦一个普通账号（不默认 VIP），上方固定密码/身份验证码，点「邮件」直接在扩展里看邮件和提取的验证码、一键复制，不用打开网页。打开谷歌登录界面后，也可点页面右下角的「自动登录」悬浮卡片上的「开始登录」选账号全自动登录；遇到非身份验证器验证会自动试其它方式，遇到人机验证会停下并在页面顶部提示手动通过后继续。'
            : 'Extension setup/update: unzip over the old folder, open chrome://extensions, enable Developer mode, then Load unpacked (first time) or click Reload on the extension card. Click "自动登录" on any account to run email, password and authenticator-code steps automatically until signed in; you can also click codes or emails to copy them. VIP passwords stay hidden on the web.'}
        </p>
        <p className="minimal-download-tip">
          {zh ? '安卓安装时若提示「未知来源应用」，允许一次即可；客户端内容仍从服务器实时加载，服务器升级无需重装。' : 'On Android, allow unknown sources once when prompted. Apps load from your server, so server updates need no reinstall.'}
        </p>
      </Modal>

      <Modal
        open={gptAuthOpen}
        onCancel={() => setGptAuthOpen(false)}
        footer={null}
        title={zh ? '绑定 ChatGPT 凭证' : 'Bind ChatGPT credential'}
        width={560}
      >
        <p className="minimal-gpt-modal-tip">
          {zh ? '粘贴 auth.json 全文，或 accessToken' : 'Paste auth.json contents or accessToken'}
        </p>
        <Input.TextArea
          value={gptAuthText}
          onChange={(e) => setGptAuthText(e.target.value)}
          rows={8}
          spellCheck={false}
          className="minimal-gpt-auth-input"
          placeholder='{"auth_mode":"chatgpt","tokens":{"access_token":"eyJ...","refresh_token":"rt...","account_id":"..."}}'
        />
        <div className="minimal-gpt-modal-actions">
          {gptUsageQuery.data?.bound && (
            <Button danger loading={gptAuthClearing} onClick={() => void clearGptAuth()}>
              {zh ? '清除凭证' : 'Clear credential'}
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button onClick={() => setGptAuthOpen(false)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button type="primary" loading={gptAuthSaving} onClick={() => void submitGptAuth()}>
            {zh ? '保存并查询' : 'Save & check'}
          </Button>
        </div>
      </Modal>

      <Modal
        open={museAuthOpen}
        onCancel={() => setMuseAuthOpen(false)}
        footer={null}
        title={zh ? '同步 Muse 本机令牌' : 'Sync Muse local token'}
        width={560}
      >
        <p className="minimal-gpt-modal-tip">
          {zh
            ? '粘贴本机 Muse 客户端解出的 abraToken，或 native_credentials_v1 凭据快照 JSON。令牌会加密保存在服务端账号保险库，仅用于查询真实额度。'
            : 'Paste the abraToken decrypted from the local Muse client, or the native_credentials_v1 snapshot JSON. The token is encrypted in the server vault and only used to query real usage.'}
        </p>
        <Input.TextArea
          value={museAuthText}
          onChange={(e) => setMuseAuthText(e.target.value)}
          rows={8}
          spellCheck={false}
          className="minimal-gpt-auth-input"
          placeholder={zh ? '粘贴 abraToken 或本机凭据快照 JSON…' : 'Paste abraToken or local credential snapshot JSON…'}
        />
        <div className="minimal-gpt-modal-actions">
          {museUsageQuery.data?.bound && (
            <Button danger loading={museAuthClearing} onClick={() => void clearMuseToken()}>
              {zh ? '清除令牌' : 'Clear token'}
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button onClick={() => setMuseAuthOpen(false)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button type="primary" loading={museAuthSaving} onClick={() => void submitMuseAuth()}>
            {zh ? '保存并查询' : 'Save & check'}
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function MinimalDetailCard({
  detail,
  copiedKey,
  onCopyEmail,
  onCopyMailCode,
}: {
  detail: MessageDetail;
  copiedKey: string | null;
  onCopyEmail: (email: string) => Promise<void> | void;
  onCopyMailCode: (item: Pick<MessageDetail, 'id' | 'accountId' | 'folder' | 'seen'>, code: string) => Promise<void> | void;
}) {
  const { message: toast } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === "zh-CN";
  const [override, setOverride] = useState<Translation | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setOverride(null);
    setShowOriginal(false);
  }, [detail.id]);

  const translation = override ?? detail.translation ?? null;
  const showingTranslation = Boolean(translation && !showOriginal);
  const detailCopied = copiedKey === `email:${detail.accountEmail}`;

  const translate = async (force = false) => {
    if (loading) return;
    setLoading(true);
    try {
      const result = await api<Translation>(`/api/v1/messages/${detail.id}/translate`, {
        method: "POST",
        body: { force },
      });
      setOverride(result);
      setShowOriginal(false);
      cacheTranslation(qc, detail, result);
      qc.setQueryData<MessageDetail>(["minimal-message", detail.id], (old) =>
        old ? { ...old, translation: result } : old,
      );
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <article className="minimal-detail-card">
      <div className="minimal-detail-head">
        <div className="minimal-detail-title-row">
          <h1 className="minimal-detail-subject">
            {showingTranslation && translation?.subject
              ? translation.subject
              : detail.subject || (zh ? "(无主题)" : "(No subject)")}
          </h1>
          <Button
            size="small"
            icon={<TranslationOutlined />}
            loading={loading && !translation}
            onClick={() => (translation ? setShowOriginal((v) => !v) : void translate())}
          >
            {loading && !translation
              ? zh ? "翻译中…" : "Translating…"
              : !translation
                ? zh ? "翻译" : "Translate"
                : showOriginal
                  ? zh ? "看译文" : "Show translation"
                  : zh ? "看原文" : "Show original"}
          </Button>
        </div>
        <div className="minimal-detail-meta">
          <span className="minimal-detail-meta-label">{zh ? "发件人" : "From"}</span>
          <span className="minimal-detail-meta-val">
            {formatAddress({ name: detail.from.name ?? undefined, address: detail.from.address ?? undefined }) ||
              (zh ? "(未知发件人)" : "(Unknown)")}
          </span>
          <span className="minimal-detail-meta-label">{zh ? "收件邮箱" : "Mailbox"}</span>
          <span className="minimal-detail-meta-val minimal-detail-mailbox">
            <span>{detail.accountEmail}</span>
            <Button
              type="text"
              size="small"
              icon={detailCopied ? <CheckOutlined /> : <CopyOutlined />}
              aria-label={zh ? `复制 ${detail.accountEmail}` : `Copy ${detail.accountEmail}`}
              onClick={() => void onCopyEmail(detail.accountEmail)}
            >
              {detailCopied ? (zh ? "已复制" : "Copied") : zh ? "复制" : "Copy"}
            </Button>
          </span>
          <span className="minimal-detail-meta-label">{zh ? "时间" : "Date"}</span>
          <span className="minimal-detail-meta-val">{fullDate(detail.date)}</span>
        </div>
        {detail.verificationCode && (
          <div className="minimal-detail-code-bar">
            <span className="minimal-detail-code-label">{zh ? "验证码" : "Code"}</span>
            <span className="minimal-detail-code-val">{detail.verificationCode}</span>
            <Button
              size="small"
              type={copiedKey === `mailcode:${detail.id}` ? "primary" : "default"}
              icon={copiedKey === `mailcode:${detail.id}` ? <CheckOutlined /> : <CopyOutlined />}
              onClick={() => void onCopyMailCode(detail, detail.verificationCode!)}
            >
              {copiedKey === `mailcode:${detail.id}` ? (zh ? "已复制" : "Copied") : zh ? "一键复制" : "Copy code"}
            </Button>
          </div>
        )}
      </div>
      {detail.attachments.filter((a) => !a.inline).length > 0 && (
        <div className="minimal-detail-attachments">
          <PaperClipOutlined style={{ color: "#6b7280" }} />
          {detail.attachments
            .filter((a) => !a.inline)
            .map((att) => (
              <a
                key={att.index}
                href={attachmentUrl(detail.id, att.index, false)}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: "none" }}
              >
                <Tag icon={<DownloadOutlined />} style={{ cursor: "pointer", marginInlineEnd: 0 }}>
                  {att.filename || `attachment-${att.index + 1}`} ({formatSize(att.size)})
                </Tag>
              </a>
            ))}
        </div>
      )}
      <div className="minimal-detail-body">
        {showingTranslation &&
          translation &&
          (detail.html?.match(/<img\b/gi)?.length ?? 0) >= 2 &&
          translation.body.replace(/\s+/g, '').length < 80 && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 10 }}
              message={zh ? '这封邮件的正文主要是图片' : 'This email is mostly images'}
              description={
                zh
                  ? '模型只能翻译邮件里的文字，图片海报上的文字不会被翻译，所以正文看起来还是原图。'
                  : 'Only text nodes are translated; text inside embedded images stays in the original language.'
              }
            />
          )}
        {showingTranslation && translation ? (
          <TranslationView
            message={detail}
            translation={translation}
            loading={loading}
            onOriginal={() => setShowOriginal(true)}
            onRetranslate={() => void translate(true)}
            defaultAllowRemote
            hideOriginalLink
          />
        ) : (
          <EmailBody key={detail.id} message={detail} defaultAllowRemote />
        )}
      </div>
    </article>
  );
}
