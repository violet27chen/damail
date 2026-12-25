import { ArrowLeftOutlined, CheckOutlined, CopyOutlined, DownloadOutlined, PaperClipOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Empty, Flex, Input, Spin, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, attachmentUrl, batchAction, type MessageDetail, type MinimalMessageItem } from '../api';
import { EmailBody } from '../components/EmailBody';
import { useAccounts } from '../hooks/data';
import { useLocale } from '../i18n';
import { copyText } from '../lib/clipboard';
import { formatAddress, formatSize, fullDate, shortDate } from '../lib/format';
import { formatIntervalLabel, resolveRefreshIntervalMs } from '../lib/minimalRefresh';
import { useSyncDefaults } from './settings/AccountForm';

type MessagePage = { items: MinimalMessageItem[]; nextCursor: string | null };

export function MinimalInboxPage() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const locale = useLocale();
  const zh = locale === 'zh-CN';
  const [params, setParams] = useSearchParams();

  const accounts = useAccounts();
  const syncDefaults = useSyncDefaults();
  const accountList = accounts.data ?? [];

  const accountParam = params.get('account');
  const messageParam = params.get('message');
  const qParam = params.get('q') ?? '';
  const trimmedQ = qParam.trim();
  const parsedMessageId = messageParam && /^\d+$/.test(messageParam) ? Number(messageParam) : null;

  const isAll = accountParam === 'all';
  const activeAccount = isAll
    ? null
    : accountList.find((a) => String(a.id) === accountParam) ?? accountList[0] ?? null;

  const [searchInput, setSearchInput] = useState(qParam);
  useEffect(() => {
    setSearchInput(qParam);
  }, [qParam]);

  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const [refreshing, setRefreshing] = useState(false);
  const markedReadRef = useRef(new Set<number>());

  const defaultPollSec = syncDefaults.data?.pollIntervalSec ?? 300;
  const refreshMs = resolveRefreshIntervalMs(accountList, isAll ? null : activeAccount?.id ?? null, defaultPollSec);
  const refreshSec = Math.round(refreshMs / 1000);

  const listEnabled = accounts.isSuccess && (isAll ? accountList.length > 0 : activeAccount !== null);

  const messagesQuery = useInfiniteQuery({
    queryKey: ['minimal-messages', { account: isAll ? 'all' : activeAccount?.id ?? null, q: trimmedQ }],
    enabled: listEnabled && parsedMessageId === null,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams();
      sp.set('limit', '30');
      if (!isAll && activeAccount) sp.set('account', String(activeAccount.id));
      if (trimmedQ) sp.set('q', trimmedQ);
      else sp.set('view', 'inbox');
      if (pageParam) sp.set('cursor', pageParam);
      return api<MessagePage>(`/api/v1/messages?${sp.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: refreshMs,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 2000,
  });

  const detailQuery = useQuery({
    queryKey: ['minimal-message', parsedMessageId],
    enabled: parsedMessageId !== null,
    queryFn: () => api<MessageDetail>(`/api/v1/messages/${parsedMessageId}`),
    staleTime: 30_000,
  });

  // 打开未读邮件后静默标为已读
  useEffect(() => {
    const detail = detailQuery.data;
    if (!detail || detail.seen || markedReadRef.current.has(detail.id)) return;
    markedReadRef.current.add(detail.id);
    void batchAction([detail.id], 'read')
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['minimal-messages'] });
        void qc.invalidateQueries({ queryKey: ['accounts'] });
      })
      .catch(() => {
        markedReadRef.current.delete(detail.id);
      });
  }, [detailQuery.data, qc]);

  const setAccount = (next: 'all' | number) => {
    const sp = new URLSearchParams();
    sp.set('account', next === 'all' ? 'all' : String(next));
    if (trimmedQ) sp.set('q', trimmedQ);
    setParams(sp);
  };

  const openMessage = (id: number) => {
    const sp = new URLSearchParams(params);
    if (!sp.get('account')) sp.set('account', isAll ? 'all' : String(activeAccount?.id ?? ''));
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

  const onCopy = async (email: string) => {
    const ok = await copyText(email);
    if (ok) {
      message.success(zh ? `已复制 ${email}` : `Copied ${email}`);
      setCopiedEmail(email);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedEmail(null), 1500);
    } else {
      message.error(zh ? '复制失败，请手动选中地址复制' : 'Copy failed; please copy the address manually');
    }
  };

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const syncPath = !isAll && activeAccount ? `/api/admin/accounts/${activeAccount.id}/sync` : '/api/admin/accounts/sync';
      try {
        await api(syncPath, { method: 'POST' });
      } catch (err) {
        // SYNC_ENABLED=false 返回 409 时不阻断列表刷新
        if (!(err instanceof ApiError && err.status === 409)) throw err;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['accounts'] }),
        parsedMessageId !== null ? detailQuery.refetch() : messagesQuery.refetch(),
      ]);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setRefreshing(false);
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

  const items = messagesQuery.data?.pages.flatMap((p) => p.items) ?? [];
  const heroCopied = activeAccount ? copiedEmail === activeAccount.email : false;

  return (
    <div>
      {/* 顶部大字邮箱地址 + 醒目复制按钮 */}
      <section className="minimal-hero">
        {isAll ? (
          <div className="minimal-hero-info">
            <div className="minimal-hero-label">{zh ? '当前视图' : 'Current view'}</div>
            <div className="minimal-hero-title">{zh ? '全部邮箱' : 'All accounts'}</div>
            <div className="minimal-hero-sub">
              {zh
                ? `共 ${accountList.length} 个邮箱，点击下方标签可切换或复制完整地址`
                : `${accountList.length} accounts combined. Select a tab below to switch or copy.`}
            </div>
          </div>
        ) : activeAccount ? (
          <>
            <div className="minimal-hero-info">
              <div className="minimal-hero-label">{zh ? '当前邮箱地址' : 'Current email address'}</div>
              <div className="minimal-hero-email" title={activeAccount.email}>
                {activeAccount.email}
              </div>
            </div>
            <Button
              type="primary"
              size="large"
              className="minimal-copy-btn"
              icon={heroCopied ? <CheckOutlined /> : <CopyOutlined />}
              onClick={() => void onCopy(activeAccount.email)}
            >
              {heroCopied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
            </Button>
          </>
        ) : null}
      </section>

      {/* 账号切换标签排（完整邮箱地址 + 快捷复制图标 + 全部） */}
      <nav className="minimal-tabs" aria-label={zh ? '邮箱账号切换' : 'Switch mail account'}>
        {accountList.map((a) => {
          const active = !isAll && activeAccount?.id === a.id;
          return (
            <div key={a.id} className={`minimal-pill${active ? ' is-active' : ''}`}>
              <button type="button" className="minimal-pill-select" aria-pressed={active} onClick={() => setAccount(a.id)}>
                <span className="minimal-pill-email">{a.email}</span>
                {a.inboxUnread > 0 && <span className="minimal-pill-badge">{a.inboxUnread > 99 ? '99+' : a.inboxUnread}</span>}
              </button>
              <button
                type="button"
                className="minimal-pill-copy"
                aria-label={zh ? `复制 ${a.email}` : `Copy ${a.email}`}
                title={zh ? `复制 ${a.email}` : `Copy ${a.email}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void onCopy(a.email);
                }}
              >
                {copiedEmail === a.email ? <CheckOutlined /> : <CopyOutlined />}
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className={`minimal-pill is-plain${isAll ? ' is-active' : ''}`}
          aria-pressed={isAll}
          onClick={() => setAccount('all')}
        >
          <span>{zh ? '全部' : 'All'}</span>
        </button>
      </nav>

      {/* 详情页 vs 列表页 */}
      {parsedMessageId !== null ? (
        <div>
          <div className="minimal-detail-bar">
            <Button size="large" icon={<ArrowLeftOutlined />} onClick={backToList}>
              {zh ? '返回列表' : 'Back to list'}
            </Button>
            <Button icon={<ReloadOutlined spin={refreshing} />} onClick={() => void onRefresh()}>
              {zh ? '刷新' : 'Refresh'}
            </Button>
          </div>

          {detailQuery.isPending ? (
            <div className="minimal-empty">
              <Spin />
            </div>
          ) : detailQuery.isError ? (
            <Alert type="error" showIcon title={detailQuery.error.message} />
          ) : detailQuery.data ? (
            <article className="minimal-detail-card">
              <div className="minimal-detail-head">
                <h1 className="minimal-detail-subject">{detailQuery.data.subject || (zh ? '(无主题)' : '(No subject)')}</h1>
                <div className="minimal-detail-meta">
                  <span className="minimal-detail-meta-label">{zh ? '发件人' : 'From'}</span>
                  <span className="minimal-detail-meta-val">
                    {formatAddress({ name: detailQuery.data.from.name ?? undefined, address: detailQuery.data.from.address ?? undefined }) ||
                      (zh ? '(未知发件人)' : '(Unknown)')}
                  </span>
                  <span className="minimal-detail-meta-label">{zh ? '收件邮箱' : 'Mailbox'}</span>
                  <span className="minimal-detail-meta-val">{detailQuery.data.accountEmail}</span>
                  <span className="minimal-detail-meta-label">{zh ? '时间' : 'Date'}</span>
                  <span className="minimal-detail-meta-val">{fullDate(detailQuery.data.date)}</span>
                </div>
              </div>
              {detailQuery.data.attachments.filter((a) => !a.inline).length > 0 && (
                <div className="minimal-detail-attachments">
                  <PaperClipOutlined style={{ color: '#6b7280' }} />
                  {detailQuery.data.attachments
                    .filter((a) => !a.inline)
                    .map((att) => (
                      <a
                        key={att.index}
                        href={attachmentUrl(detailQuery.data.id, att.index, false)}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ textDecoration: 'none' }}
                      >
                        <Tag icon={<DownloadOutlined />} style={{ cursor: 'pointer', marginInlineEnd: 0 }}>
                          {att.filename || `attachment-${att.index + 1}`} ({formatSize(att.size)})
                        </Tag>
                      </a>
                    ))}
                </div>
              )}
              <div className="minimal-detail-body">
                <EmailBody message={detailQuery.data} />
              </div>
            </article>
          ) : null}
        </div>
      ) : (
        <div>
          <div className="minimal-toolbar">
            <Input
              allowClear
              className="minimal-search"
              size="large"
              prefix={<SearchOutlined style={{ color: '#9ca3af' }} />}
              placeholder={zh ? '搜索发件人、主题或内容…' : 'Search sender, subject, or content...'}
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (e.target.value === '' && trimmedQ) submitSearch('');
              }}
              onPressEnter={(e) => submitSearch((e.target as HTMLInputElement).value)}
            />
            <div className="minimal-toolbar-right">
              <span className="minimal-refresh-hint">
                {zh ? `每 ${formatIntervalLabel(refreshSec, 'zh-CN')}自动刷新` : `Auto-refresh every ${formatIntervalLabel(refreshSec, 'en')}`}
              </span>
              <Button size="large" icon={<ReloadOutlined spin={refreshing || messagesQuery.isFetching} />} onClick={() => void onRefresh()}>
                {zh ? '刷新' : 'Refresh'}
              </Button>
            </div>
          </div>

          {messagesQuery.isPending ? (
            <div className="minimal-empty">
              <Spin />
            </div>
          ) : messagesQuery.isError ? (
            <Alert type="error" showIcon title={messagesQuery.error.message} />
          ) : items.length === 0 ? (
            <div className="minimal-empty">
              <Empty description={trimmedQ ? (zh ? '没有找到匹配的邮件' : 'No matching emails') : zh ? '暂无邮件，新邮件会自动显示' : 'No emails yet. New mail appears automatically.'} />
            </div>
          ) : (
            <div className="minimal-list-card">
              {items.map((item) => {
                const sender = item.fromName || item.fromAddress || (zh ? '(未知发件人)' : '(Unknown sender)');
                const subject = item.subject || (zh ? '(无主题)' : '(No subject)');
                const snippet = item.snippet?.trim();
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`minimal-mail-row${!item.seen ? ' is-unread' : ''}`}
                    onClick={() => openMessage(item.id)}
                  >
                    <div className="minimal-mail-row-top">
                      <div className="minimal-mail-sender-group">
                        {!item.seen && <span className="minimal-unread-dot" aria-hidden="true" />}
                        <span className="minimal-mail-sender">{sender}</span>
                        {isAll && (
                          <span className="minimal-mail-account-badge" title={item.accountEmail}>
                            {item.accountEmail}
                          </span>
                        )}
                      </div>
                      <span className="minimal-mail-time">{shortDate(item.date)}</span>
                    </div>
                    <div className="minimal-mail-line">
                      <span className="minimal-mail-subject">{subject}</span>
                      {snippet && <span className="minimal-mail-snippet"> — {snippet}</span>}
                    </div>
                  </button>
                );
              })}
              {messagesQuery.hasNextPage && (
                <div className="minimal-list-footer">
                  <Button loading={messagesQuery.isFetchingNextPage} onClick={() => void messagesQuery.fetchNextPage()}>
                    {zh ? '加载更多' : 'Load more'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
