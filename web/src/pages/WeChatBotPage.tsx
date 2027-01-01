import {
  CheckCircleFilled,
  CheckOutlined,
  EditOutlined,
  ReloadOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  WechatOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Button, Empty, Input, Modal, Spin, Switch, Tag } from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import { useLocale } from '../i18n';
import '../styles/wechatbot.css';

type QrStatus = 'waiting' | 'scaned' | 'need_verifycode' | 'binding' | 'success' | 'failed' | 'cancelled';

type WxContainer = {
  id: number;
  botId: string;
  ownerIlinkUserId: string | null;
  name: string;
  enabled: boolean;
  running: boolean;
  online: boolean;
  startupMs: number | null;
  readyMs: number | null;
  messagesHandled: number;
  activeReplies: number;
  lastMessageAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

type WxListResponse = {
  botCount: number;
  runningCount: number;
  onlineCount: number;
  avgStartupMs: number | null;
  minStartupMs: number | null;
  maxStartupMs: number | null;
  containers: WxContainer[];
};

type QrSession = {
  sessionId: string;
  status: QrStatus;
  qrUrl: string;
  qrSvg: string;
  qrVersion: number;
  error: string | null;
  verifyError: string | null;
  needVerifyCode: boolean;
  bound: Array<{ id: number; botId: string; startupMs: number }>;
  ownerKey?: string;
};

const OWNER_KEY = 'damail_wechatbot_owner';

/** 免用户系统：浏览器本地生成一段随机接入密钥，用来认领自己扫码接入的容器 */
function getOwnerKey(): string {
  let key = localStorage.getItem(OWNER_KEY);
  if (!key || key.length < 16) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(OWNER_KEY, key);
  }
  return key;
}

function wxapi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  return api<T>(path, { ...init, headers: { 'x-wechatbot-owner': getOwnerKey() } });
}

const shortId = (v: string | null | undefined) => {
  if (!v) return '';
  return v.length > 18 ? `${v.slice(0, 10)}…${v.slice(-4)}` : v;
};

function StatusTag({ running, online, error, zh }: { running: boolean; online: boolean; error: string | null; zh: boolean }) {
  if (!running) return <Tag>{zh ? '已停止' : 'Stopped'}</Tag>;
  if (online) return <Tag color="success">{zh ? '在线运行' : 'Online'}</Tag>;
  if (error) return <Tag color="error">{zh ? '异常' : 'Error'}</Tag>;
  return <Tag color="processing">{zh ? '连接中' : 'Connecting'}</Tag>;
}

export function WeChatBotPage() {
  const { message, modal } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';

  const listQuery = useQuery({
    queryKey: ['wechatbot-connections'],
    queryFn: () => wxapi<WxListResponse>('/api/wechatbot/connections'),
    refetchInterval: 3000,
  });
  const data = listQuery.data;

  const [qrOpen, setQrOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qr, setQr] = useState<QrSession | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrRef = useRef<QrSession | null>(null);
  qrRef.current = qr;

  const [verifyCode, setVerifyCode] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<WxContainer | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [busyIds, setBusyIds] = useState<Record<number, boolean>>({});

  const setRowBusy = (id: number, busy: boolean) => setBusyIds((prev) => ({ ...prev, [id]: busy }));

  const refreshLists = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['wechatbot-connections'] });
  }, [qc]);

  // 轮询扫码会话状态；二维码过期刷新时 qrVersion 会变化，直接渲染新二维码
  useEffect(() => {
    if (!qrOpen || !qr || (qr.status !== 'waiting' && qr.status !== 'scaned' && qr.status !== 'need_verifycode' && qr.status !== 'binding')) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const next = await wxapi<QrSession>(`/api/wechatbot/qr/${encodeURIComponent(qr.sessionId)}`);
        if (stopped) return;
        setQr(next);
        if (next.status === 'need_verifycode') {
          setVerifyCode('');
        }
        if (next.status === 'success') {
          refreshLists();
          const firstMs = next.bound[0]?.startupMs;
          message.success(
            zh ? `微信机器人接入成功${firstMs != null ? `，容器启动 ${firstMs} ms` : ''}` : 'WeChat bot connected',
          );
          setTimeout(() => {
            setQrOpen(false);
            setQr(null);
          }, 1300);
        } else if (next.status === 'failed') {
          refreshLists();
        }
      } catch (err) {
        if (!stopped) setQrError((err as Error).message);
      }
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [qrOpen, qr?.sessionId, qr?.status, zh, message, refreshLists]); // eslint-disable-line react-hooks/exhaustive-deps

  const openQrModal = async () => {
    const current = qrRef.current;
    if (current && (current.status === 'waiting' || current.status === 'scaned' || current.status === 'need_verifycode' || current.status === 'binding')) {
      void wxapi(`/api/wechatbot/qr/${encodeURIComponent(current.sessionId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
    setQrOpen(true);
    setQr(null);
    setQrError(null);
    setVerifyCode('');
    setQrLoading(true);
    try {
      const session = await wxapi<QrSession>('/api/wechatbot/qr', { method: 'POST' });
      if (session.ownerKey) localStorage.setItem(OWNER_KEY, session.ownerKey);
      setQr(session);
    } catch (err) {
      setQrError((err as Error).message);
    } finally {
      setQrLoading(false);
    }
  };

  const closeQrModal = () => {
    const current = qrRef.current;
    if (current && (current.status === 'waiting' || current.status === 'scaned' || current.status === 'need_verifycode' || current.status === 'binding')) {
      void wxapi(`/api/wechatbot/qr/${encodeURIComponent(current.sessionId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
    setQrOpen(false);
    setQr(null);
  };

  const submitVerifyCode = async () => {
    const current = qrRef.current;
    if (!current || !verifyCode.trim()) return;
    setVerifyBusy(true);
    try {
      const next = await wxapi<QrSession>(`/api/wechatbot/qr/${encodeURIComponent(current.sessionId)}/verify`, {
        method: 'POST',
        body: { code: verifyCode.trim() },
      });
      setQr(next);
      setVerifyCode('');
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setVerifyBusy(false);
    }
  };

  const doAction = async (c: WxContainer, action: 'start' | 'stop' | 'reconnect') => {
    setRowBusy(c.id, true);
    try {
      const res = await wxapi<{ startupMs?: number }>(`/api/wechatbot/connections/${c.id}/${action}`, { method: 'POST' });
      if (action === 'stop') message.success(zh ? '容器已停止' : 'Container stopped');
      else message.success(zh ? `容器已启动，耗时 ${res.startupMs ?? '-'} ms` : `Container started in ${res.startupMs ?? '-'} ms`);
      refreshLists();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setRowBusy(c.id, false);
    }
  };

  const confirmDelete = (c: WxContainer) => {
    modal.confirm({
      title: zh ? '解绑这个微信机器人？' : 'Unbind this WeChat bot?',
      content: zh ? `机器人 ${shortId(c.botId)} 的容器会被停止，凭据将被删除，删除后无法恢复。` : `Container ${shortId(c.botId)} will stop and its credentials removed.`,
      okText: zh ? '删除' : 'Delete',
      cancelText: zh ? '取消' : 'Cancel',
      okButtonProps: { danger: true },
      onOk: async () => {
        await wxapi(`/api/wechatbot/connections/${c.id}`, { method: 'DELETE' });
        refreshLists();
        message.success(zh ? '已解绑' : 'Removed');
      },
    });
  };

  const saveRename = async () => {
    if (!renameTarget) return;
    try {
      await wxapi(`/api/wechatbot/connections/${renameTarget.id}`, { method: 'PATCH', body: { name: renameValue } });
      setRenameTarget(null);
      refreshLists();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const botCount = data?.botCount ?? 0;

  return (
    <div className="wxbot-public">
      <header className="wxbot-topbar">
        <Link to="/" className="wxbot-brand">
          <span className="wxbot-brand-icon" aria-hidden="true">
            <WechatOutlined />
          </span>
          <span>星云邮箱平台</span>
        </Link>
        <span className="wxbot-topbar-sub">{zh ? '微信机器人 · 官方 ClawBot 插件扫码接入' : 'WeChat Bot · Official ClawBot plugin'}</span>
      </header>
      <div className="wxbot-page">
        <section className="wxbot-hero">
          <div className="wxbot-hero-main">
            <div className="wxbot-hero-icon" aria-hidden="true">
              <WechatOutlined />
            </div>
            <div>
              <div className="wxbot-hero-count" data-testid="wechatbot-user-count">
                {zh ? '已接入 ' : 'Connected WeChat bots: '}
                <span className="wxbot-hero-num">{botCount}</span>
                {zh ? ' 个微信机器人' : ''}
              </div>
              <div className="wxbot-hero-sub">
                {zh
                  ? '一个微信机器人一个独立容器；纯间桐樱角色扮演聊天（无工具纯对话）。发「清空上下文」可重置对话'
                  : 'One isolated container per bot. Pure Sakura roleplay chat (no tools). Send 清空上下文 to reset'}
              </div>
            </div>
          </div>
          <div className="wxbot-hero-actions">
            <Button type="primary" size="large" icon={<WechatOutlined />} onClick={() => void openQrModal()}>
              {zh ? '扫码接入微信' : 'Scan QR to connect WeChat'}
            </Button>
          </div>
        </section>

        <div className="wxbot-stats">
          <div className="wxbot-stat">
            <div className="wxbot-stat-label">{zh ? '运行中容器' : 'Running containers'}</div>
            <div className="wxbot-stat-value">
              {data?.runningCount ?? 0}
              <span className="wxbot-stat-total"> / {data?.botCount ?? 0}</span>
            </div>
          </div>
          <div className="wxbot-stat">
            <div className="wxbot-stat-label">{zh ? '微信长轮询在线' : 'Polling online'}</div>
            <div className="wxbot-stat-value">{data?.onlineCount ?? 0}</div>
          </div>
          <div className="wxbot-stat">
            <div className="wxbot-stat-label">{zh ? '平均容器启动耗时' : 'Avg container startup'}</div>
            <div className="wxbot-stat-value">
              {data?.avgStartupMs != null ? `${data.avgStartupMs}` : '-'}
              <span className="wxbot-stat-unit">ms</span>
              {data?.avgStartupMs != null && (
                <span className="wxbot-ms-pill">
                  <ThunderboltOutlined /> {zh ? '毫秒级' : 'ms-level'}
                </span>
              )}
            </div>
          </div>
          <div className="wxbot-stat">
            <div className="wxbot-stat-label">{zh ? '最快启动' : 'Fastest startup'}</div>
            <div className="wxbot-stat-value">
              {data?.minStartupMs != null ? `${data.minStartupMs}` : '-'}
              <span className="wxbot-stat-unit">ms</span>
            </div>
          </div>
        </div>

        <div className="wxbot-list-head">
          <h2 className="wxbot-list-title">{zh ? '已接入的机器人容器' : 'Connected bot containers'}</h2>
          <Button size="small" icon={<ReloadOutlined />} loading={listQuery.isFetching && !listQuery.isPending} onClick={() => void listQuery.refetch()}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
        </div>

        {listQuery.isPending ? (
          <div className="wxbot-loading">
            <Spin />
          </div>
        ) : !data?.containers.length ? (
          <div className="wxbot-empty">
            <Empty description={zh ? '还没有接入微信机器人，点击右上角扫码即可' : 'No WeChat bot connected yet. Scan QR to start'} />
          </div>
        ) : (
          <div className="wxbot-grid">
            {data.containers.map((c) => {
              const title = c.name || `${zh ? '微信机器人' : 'WeChat Bot'} ${shortId(c.botId)}`;
              return (
                <div key={c.id} className="wxbot-card" data-conn-id={c.id}>
                  <div className="wxbot-card-head">
                    <div className="wxbot-card-id">
                      <span className="wxbot-card-avatar is-fallback" aria-hidden="true">
                        <WechatOutlined />
                      </span>
                      <div className="wxbot-card-title-wrap">
                        <div className="wxbot-card-title">{title}</div>
                        <div className="wxbot-card-sub">
                          Bot ID <span className="wxbot-mono">{shortId(c.botId)}</span>
                        </div>
                      </div>
                    </div>
                    <StatusTag running={c.running} online={c.online} error={c.lastError} zh={zh} />
                  </div>

                  <div className="wxbot-card-meta">
                    <div className="wxbot-meta-row">
                      <span className="wxbot-meta-label">{zh ? '接入微信用户' : 'WeChat user'}</span>
                      <span className="wxbot-mono" title={c.ownerIlinkUserId ?? undefined}>
                        {c.ownerIlinkUserId ? shortId(c.ownerIlinkUserId) : '-'}
                      </span>
                    </div>
                    <div className="wxbot-meta-row">
                      <span className="wxbot-meta-label">{zh ? '容器启动耗时' : 'Startup time'}</span>
                      <span>
                        {c.startupMs != null ? (
                          <Tag color="green" className="wxbot-startup-tag">
                            {c.startupMs} ms
                          </Tag>
                        ) : (
                          '-'
                        )}
                        {c.readyMs != null && c.running && (
                          <span className="wxbot-ready-hint">{zh ? `长轮询就绪 ${c.readyMs} ms` : `Polling ready ${c.readyMs} ms`}</span>
                        )}
                      </span>
                    </div>
                    <div className="wxbot-meta-row">
                      <span className="wxbot-meta-label">{zh ? '消息处理' : 'Messages'}</span>
                      <span>
                        {c.messagesHandled} {zh ? '条' : ''}
                        {c.activeReplies > 0 && <span className="wxbot-active-hint"> · {c.activeReplies} {zh ? '处理中' : 'running'}</span>}
                      </span>
                    </div>
                  </div>

                  {c.lastError && (
                    <div className="wxbot-error-line" title={c.lastError}>
                      {c.lastError}
                    </div>
                  )}

                  <div className="wxbot-card-foot">
                    <Switch
                      size="small"
                      checked={c.running}
                      loading={Boolean(busyIds[c.id])}
                      checkedChildren={zh ? '运行' : 'On'}
                      unCheckedChildren={zh ? '停止' : 'Off'}
                      onChange={(checked) => void doAction(c, checked ? 'start' : 'stop')}
                    />
                    <div className="wxbot-card-btns">
                      <Button size="small" type="text" icon={<SyncOutlined />} onClick={() => void doAction(c, 'reconnect')}>
                        {zh ? '重连' : 'Reconnect'}
                      </Button>
                      <Button
                        size="small"
                        type="text"
                        icon={<EditOutlined />}
                        aria-label="备注"
                        onClick={() => {
                          setRenameTarget(c);
                          setRenameValue(c.name || '');
                        }}
                      />
                      <Button size="small" type="text" danger onClick={() => confirmDelete(c)}>
                        {zh ? '解绑' : 'Unbind'}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={qrOpen}
        onCancel={closeQrModal}
        footer={null}
        width={400}
        destroyOnHidden
        title={
          <span>
            <WechatOutlined style={{ marginRight: 6, color: '#07c160' }} />
            {zh ? '扫码接入微信机器人' : 'Scan to connect WeChat Bot'}
          </span>
        }
      >
        <div className="wxbot-qr-box">
          {qrLoading ? (
            <div className="wxbot-qr-loading">
              <Spin />
              <div>{zh ? '正在生成二维码…' : 'Generating QR code…'}</div>
            </div>
          ) : qrError ? (
            <div className="wxbot-qr-loading">
              <div className="wxbot-qr-error">{qrError}</div>
              <Button type="primary" icon={<ReloadOutlined />} onClick={() => void openQrModal()}>
                {zh ? '重新获取' : 'Retry'}
              </Button>
            </div>
          ) : qr && (qr.status === 'failed' || qr.status === 'cancelled') ? (
            <div className="wxbot-qr-loading">
              <div className="wxbot-qr-error">{qr.error || (zh ? '扫码失败或已取消' : 'Scan failed or cancelled')}</div>
              <Button type="primary" icon={<ReloadOutlined />} onClick={() => void openQrModal()}>
                {zh ? '重新生成二维码' : 'New QR code'}
              </Button>
            </div>
          ) : qr && qr.status === 'need_verifycode' ? (
            <div className="wxbot-verify">
              <div className="wxbot-verify-title">{zh ? '请输入手机微信上显示的数字配对码' : 'Enter the pairing code shown in WeChat'}</div>
              <Input
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 12))}
                placeholder={zh ? '数字配对码' : 'Numeric code'}
                size="large"
                style={{ maxWidth: 220, textAlign: 'center', letterSpacing: 4 }}
                onPressEnter={() => void submitVerifyCode()}
                autoFocus
              />
              {qr.verifyError && <div className="wxbot-verify-error">{qr.verifyError}</div>}
              <Button type="primary" loading={verifyBusy} disabled={!verifyCode.trim()} onClick={() => void submitVerifyCode()}>
                {zh ? '确认' : 'Confirm'}
              </Button>
              <div className="wxbot-verify-tip">
                {zh ? '打开手机微信查看连接页面上的数字，填入后继续。' : 'Check the number in WeChat and enter it here.'}
              </div>
            </div>
          ) : qr ? (
            <>
              <div className="wxbot-qr-frame" data-qr-version={qr.qrVersion}>
                <div className="wxbot-qr-svg" dangerouslySetInnerHTML={{ __html: qr.qrSvg }} />
                {qr.status === 'binding' && (
                  <div className="wxbot-qr-overlay">
                    <Spin />
                    <div>{zh ? '扫码成功，正在启动容器…' : 'Starting container…'}</div>
                  </div>
                )}
                {qr.status === 'scaned' && (
                  <div className="wxbot-qr-overlay is-scaned">
                    <CheckOutlined style={{ fontSize: 28 }} />
                    <div>{zh ? '已扫码，请在手机微信上确认连接' : 'Scanned — confirm in WeChat'}</div>
                  </div>
                )}
                {qr.status === 'success' && (
                  <div className="wxbot-qr-overlay is-success">
                    <CheckCircleFilled style={{ fontSize: 40, color: '#16a34a' }} />
                    <div>{zh ? '接入成功' : 'Connected'}</div>
                    {qr.bound[0] && <div className="wxbot-qr-ms">{zh ? `容器启动 ${qr.bound[0].startupMs} ms` : `${qr.bound[0].startupMs} ms`}</div>}
                  </div>
                )}
              </div>
              <div className="wxbot-qr-tip">
                {qr.status === 'binding'
                  ? zh
                    ? '正在为这个微信机器人创建独立运行容器'
                    : 'Creating isolated container'
                  : qr.status === 'success'
                    ? <span><CheckOutlined /> {zh ? '凭据已加密保存' : 'Saved'}</span>
                    : qr.status === 'scaned'
                      ? zh
                        ? '请在手机微信上点击确认连接'
                        : 'Confirm the connection on your phone'
                      : zh
                        ? '打开手机微信「扫一扫」，按提示连接机器人'
                        : 'Scan with WeChat and follow the prompt'}
              </div>
              {qr.status === 'waiting' && (
                <div className="wxbot-qr-subtip">
                  {qr.qrVersion > 1
                    ? zh
                      ? `二维码过期已自动刷新（第 ${qr.qrVersion} 次）`
                      : `Refreshed automatically (${qr.qrVersion})`
                    : zh
                      ? '二维码过期后会自动刷新，也可手动刷新'
                      : 'Expired QR codes refresh automatically'}
                  <Button size="small" type="link" icon={<ReloadOutlined />} onClick={() => void openQrModal()}>
                    {zh ? '刷新' : 'Refresh'}
                  </Button>
                </div>
              )}
            </>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(renameTarget)}
        title={zh ? '修改备注' : 'Rename'}
        okText={zh ? '保存' : 'Save'}
        cancelText={zh ? '取消' : 'Cancel'}
        onOk={() => void saveRename()}
        onCancel={() => setRenameTarget(null)}
        width={360}
      >
        <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} maxLength={60} placeholder={zh ? '例如：工作号机器人' : 'Remark'} onPressEnter={() => void saveRename()} />
        {renameTarget?.lastMessageAt && (
          <div className="wxbot-ready-hint" style={{ marginTop: 8 }}>
            {zh ? '最近活跃：' : 'Last active: '}
            {dayjs(renameTarget.lastMessageAt).format('YYYY-MM-DD HH:mm')}
          </div>
        )}
      </Modal>
    </div>
  );
}
