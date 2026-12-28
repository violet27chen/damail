import {
  CheckCircleFilled,
  CheckOutlined,
  EditOutlined,
  QqOutlined,
  ReloadOutlined,
  SyncOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Button, Empty, Input, Modal, Spin, Switch, Tag } from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useLocale } from '../i18n';
import '../styles/qqbot.css';

type GatewayState = 'idle' | 'connecting' | 'resuming' | 'connected' | 'disconnected';

type QqContainer = {
  id: number;
  userId: number;
  ownerUsername: string | null;
  appId: string;
  qqOpenid: string | null;
  name: string;
  enabled: boolean;
  running: boolean;
  gatewayState: GatewayState;
  botUsername: string | null;
  botAvatar: string | null;
  startupMs: number | null;
  readyMs: number | null;
  pingMs: number;
  messagesHandled: number;
  activeReplies: number;
  lastMessageAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

type QqListResponse = {
  userCount: number;
  connectionCount: number;
  runningCount: number;
  connectedCount: number;
  avgStartupMs: number | null;
  minStartupMs: number | null;
  maxStartupMs: number | null;
  containers: QqContainer[];
};

type QrStatus = 'waiting' | 'binding' | 'success' | 'failed' | 'cancelled';

type QrSession = {
  sessionId: string;
  status: QrStatus;
  qrUrl: string;
  qrSvg: string;
  qrVersion: number;
  error: string | null;
  bound: Array<{ id: number; appId: string; startupMs: number }>;
};

const shortId = (v: string | null | undefined) => {
  if (!v) return '';
  return v.length > 16 ? `${v.slice(0, 8)}…${v.slice(-4)}` : v;
};

function GatewayTag({ running, state, zh }: { running: boolean; state: GatewayState; zh: boolean }) {
  if (!running) return <Tag>{zh ? '已停止' : 'Stopped'}</Tag>;
  if (state === 'connected') return <Tag color="success">{zh ? '在线运行' : 'Online'}</Tag>;
  if (state === 'connecting' || state === 'resuming' || state === 'idle') return <Tag color="processing">{zh ? '连接中' : 'Connecting'}</Tag>;
  return <Tag color="warning">{zh ? '连接断开' : 'Disconnected'}</Tag>;
}

export function QqBotPage() {
  const { message, modal } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';

  const listQuery = useQuery({
    queryKey: ['qqbot-connections'],
    queryFn: () => api<QqListResponse>('/api/admin/qqbot/connections'),
    refetchInterval: 3000,
  });
  const data = listQuery.data;

  const [qrOpen, setQrOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qr, setQr] = useState<QrSession | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrRef = useRef<QrSession | null>(null);
  qrRef.current = qr;

  const [renameTarget, setRenameTarget] = useState<QqContainer | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [busyIds, setBusyIds] = useState<Record<number, boolean>>({});

  const setRowBusy = (id: number, busy: boolean) => setBusyIds((prev) => ({ ...prev, [id]: busy }));

  const refreshLists = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['qqbot-connections'] });
    void qc.invalidateQueries({ queryKey: ['qqbot-summary'] });
  }, [qc]);

  // 轮询扫码会话状态；二维码过期刷新时 qrVersion 会变化，直接渲染新二维码
  useEffect(() => {
    if (!qrOpen || !qr || (qr.status !== 'waiting' && qr.status !== 'binding')) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const next = await api<QrSession>(`/api/admin/qqbot/qr/${encodeURIComponent(qr.sessionId)}`);
        if (stopped) return;
        setQr(next);
        if (next.status === 'success') {
          refreshLists();
          const firstMs = next.bound[0]?.startupMs;
          message.success(
            zh
              ? `QQ 机器人接入成功${firstMs != null ? `，容器启动 ${firstMs} ms` : ''}`
              : 'QQ bot connected',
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
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [qrOpen, qr?.sessionId, qr?.status, zh, message, refreshLists]); // eslint-disable-line react-hooks/exhaustive-deps

  const openQrModal = async () => {
    const current = qrRef.current;
    if (current && (current.status === 'waiting' || current.status === 'binding')) {
      void api(`/api/admin/qqbot/qr/${encodeURIComponent(current.sessionId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
    setQrOpen(true);
    setQr(null);
    setQrError(null);
    setQrLoading(true);
    try {
      const session = await api<QrSession>('/api/admin/qqbot/qr', { method: 'POST' });
      setQr(session);
    } catch (err) {
      setQrError((err as Error).message);
    } finally {
      setQrLoading(false);
    }
  };

  const closeQrModal = () => {
    const current = qrRef.current;
    if (current && (current.status === 'waiting' || current.status === 'binding')) {
      void api(`/api/admin/qqbot/qr/${encodeURIComponent(current.sessionId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
    setQrOpen(false);
    setQr(null);
  };

  const doAction = async (c: QqContainer, action: 'start' | 'stop' | 'reconnect') => {
    setRowBusy(c.id, true);
    try {
      const res = await api<{ startupMs?: number }>(`/api/admin/qqbot/connections/${c.id}/${action}`, { method: 'POST' });
      if (action === 'stop') message.success(zh ? '容器已停止' : 'Container stopped');
      else message.success(zh ? `容器已启动，耗时 ${res.startupMs ?? '-'} ms` : `Container started in ${res.startupMs ?? '-'} ms`);
      refreshLists();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setRowBusy(c.id, false);
    }
  };

  const confirmDelete = (c: QqContainer) => {
    modal.confirm({
      title: zh ? '解绑这个 QQ 机器人？' : 'Unbind this QQ bot?',
      content: zh ? `AppID ${c.appId} 的容器会被停止，凭据将被删除，删除后无法恢复。` : `Container ${c.appId} will stop and its credentials removed.`,
      okText: zh ? '删除' : 'Delete',
      cancelText: zh ? '取消' : 'Cancel',
      okButtonProps: { danger: true },
      onOk: async () => {
        await api(`/api/admin/qqbot/connections/${c.id}`, { method: 'DELETE' });
        refreshLists();
        message.success(zh ? '已解绑' : 'Removed');
      },
    });
  };

  const saveRename = async () => {
    if (!renameTarget) return;
    try {
      await api(`/api/admin/qqbot/connections/${renameTarget.id}`, { method: 'PATCH', body: { name: renameValue } });
      setRenameTarget(null);
      refreshLists();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const userCount = data?.userCount ?? 0;

  return (
    <div className="qqbot-page">
      <section className="qqbot-hero">
        <div className="qqbot-hero-main">
          <div className="qqbot-hero-icon" aria-hidden="true">
            <QqOutlined />
          </div>
          <div>
            <div className="qqbot-hero-count" data-testid="qqbot-user-count">
              {zh ? '已有 ' : 'Connected QQ users: '}
              <span className="qqbot-hero-num">{userCount}</span>
              {zh ? ' 个用户接入 QQ' : ''}
            </div>
            <div className="qqbot-hero-sub">
              {zh ? '多用户扫码绑定各自的 QQ 机器人，每个容器独立运行互不干扰' : 'Each bot runs in its own isolated in-memory container'}
            </div>
          </div>
        </div>
        <div className="qqbot-hero-actions">
          <Button type="primary" size="large" icon={<QqOutlined />} onClick={() => void openQrModal()}>
            {zh ? '扫码接入 QQ' : 'Scan QR to connect QQ'}
          </Button>
        </div>
      </section>

      <div className="qqbot-stats">
        <div className="qqbot-stat">
          <div className="qqbot-stat-label">{zh ? '运行中容器' : 'Running containers'}</div>
          <div className="qqbot-stat-value">
            {data?.runningCount ?? 0}
            <span className="qqbot-stat-total"> / {data?.connectionCount ?? 0}</span>
          </div>
        </div>
        <div className="qqbot-stat">
          <div className="qqbot-stat-label">{zh ? 'QQ 网关在线' : 'Gateway online'}</div>
          <div className="qqbot-stat-value">{data?.connectedCount ?? 0}</div>
        </div>
        <div className="qqbot-stat">
          <div className="qqbot-stat-label">{zh ? '平均容器启动耗时' : 'Avg container startup'}</div>
          <div className="qqbot-stat-value">
            {data?.avgStartupMs != null ? `${data.avgStartupMs}` : '-'}
            <span className="qqbot-stat-unit">ms</span>
            {data?.avgStartupMs != null && (
              <span className="qqbot-ms-pill">
                <ThunderboltOutlined /> {zh ? '毫秒级' : 'ms-level'}
              </span>
            )}
          </div>
        </div>
        <div className="qqbot-stat">
          <div className="qqbot-stat-label">{zh ? '最快启动' : 'Fastest startup'}</div>
          <div className="qqbot-stat-value">
            {data?.minStartupMs != null ? `${data.minStartupMs}` : '-'}
            <span className="qqbot-stat-unit">ms</span>
          </div>
        </div>
      </div>

      <div className="qqbot-list-head">
        <h2 className="qqbot-list-title">{zh ? '已接入的机器人容器' : 'Connected bot containers'}</h2>
        <Button size="small" icon={<ReloadOutlined />} loading={listQuery.isFetching && !listQuery.isPending} onClick={() => void listQuery.refetch()}>
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </div>

      {listQuery.isPending ? (
        <div className="qqbot-loading">
          <Spin />
        </div>
      ) : !data?.containers.length ? (
        <div className="qqbot-empty">
          <Empty description={zh ? '还没有用户接入 QQ' : 'No QQ users connected yet'} />
        </div>
      ) : (
        <div className="qqbot-grid">
          {data.containers.map((c) => {
            const title = c.name || c.botUsername || `${zh ? 'QQ 机器人' : 'QQ Bot'} ${c.appId}`;
            return (
              <div key={c.id} className="qqbot-card" data-conn-id={c.id}>
                <div className="qqbot-card-head">
                  <div className="qqbot-card-id">
                    {c.botAvatar ? (
                      <img className="qqbot-card-avatar" src={c.botAvatar} alt="" />
                    ) : (
                      <span className="qqbot-card-avatar is-fallback" aria-hidden="true">
                        <QqOutlined />
                      </span>
                    )}
                    <div className="qqbot-card-title-wrap">
                      <div className="qqbot-card-title">{title}</div>
                      <div className="qqbot-card-sub">
                        AppID <span className="qqbot-mono">{c.appId}</span>
                      </div>
                    </div>
                  </div>
                  <GatewayTag running={c.running} state={c.gatewayState} zh={zh} />
                </div>

                <div className="qqbot-card-meta">
                  <div className="qqbot-meta-row">
                    <span className="qqbot-meta-label">{zh ? '接入 QQ 用户' : 'QQ user'}</span>
                    <span className="qqbot-mono" title={c.qqOpenid ?? undefined}>
                      {c.qqOpenid ? shortId(c.qqOpenid) : '-'}
                    </span>
                  </div>
                  <div className="qqbot-meta-row">
                    <span className="qqbot-meta-label">{zh ? '绑定平台账号' : 'Bound account'}</span>
                    <span>{c.ownerUsername || `#${c.userId}`}</span>
                  </div>
                  <div className="qqbot-meta-row">
                    <span className="qqbot-meta-label">{zh ? '容器启动耗时' : 'Startup time'}</span>
                    <span>
                      {c.startupMs != null ? (
                        <Tag color="blue" className="qqbot-startup-tag">
                          {c.startupMs} ms
                        </Tag>
                      ) : (
                        '-'
                      )}
                      {c.readyMs != null && c.running && (
                        <span className="qqbot-ready-hint">{zh ? `网关就绪 ${c.readyMs} ms` : `Gateway ready ${c.readyMs} ms`}</span>
                      )}
                    </span>
                  </div>
                  <div className="qqbot-meta-row">
                    <span className="qqbot-meta-label">{zh ? '消息处理' : 'Messages'}</span>
                    <span>
                      {c.messagesHandled} {zh ? '条' : ''}
                      {c.activeReplies > 0 && <span className="qqbot-active-hint"> · {c.activeReplies} {zh ? '处理中' : 'running'}</span>}
                      {c.pingMs >= 0 && c.gatewayState === 'connected' && <span className="qqbot-ready-hint"> · ping {c.pingMs}ms</span>}
                    </span>
                  </div>
                </div>

                {c.lastError && <div className="qqbot-error-line" title={c.lastError}>{c.lastError}</div>}

                <div className="qqbot-card-foot">
                  <Switch
                    size="small"
                    checked={c.running}
                    loading={Boolean(busyIds[c.id])}
                    checkedChildren={zh ? '运行' : 'On'}
                    unCheckedChildren={zh ? '停止' : 'Off'}
                    onChange={(checked) => void doAction(c, checked ? 'start' : 'stop')}
                  />
                  <div className="qqbot-card-btns">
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

      <Modal
        open={qrOpen}
        onCancel={closeQrModal}
        footer={null}
        width={400}
        destroyOnHidden
        title={
          <span>
            <QqOutlined style={{ marginRight: 6, color: '#0ea5e9' }} />
            {zh ? '扫码接入 QQ 机器人' : 'Scan to connect QQ Bot'}
          </span>
        }
      >
        <div className="qqbot-qr-box">
          {qrLoading ? (
            <div className="qqbot-qr-loading">
              <Spin />
              <div>{zh ? '正在生成二维码…' : 'Generating QR code…'}</div>
            </div>
          ) : qrError ? (
            <div className="qqbot-qr-loading">
              <div className="qqbot-qr-error">{qrError}</div>
              <Button type="primary" icon={<ReloadOutlined />} onClick={() => void openQrModal()}>
                {zh ? '重新获取' : 'Retry'}
              </Button>
            </div>
          ) : qr && (qr.status === 'failed' || qr.status === 'cancelled') ? (
            <div className="qqbot-qr-loading">
              <div className="qqbot-qr-error">{qr.error || (zh ? '扫码失败或已取消' : 'Scan failed or cancelled')}</div>
              <Button type="primary" icon={<ReloadOutlined />} onClick={() => void openQrModal()}>
                {zh ? '重新生成二维码' : 'New QR code'}
              </Button>
            </div>
          ) : qr ? (
            <>
              <div className="qqbot-qr-frame" data-qr-version={qr.qrVersion}>
                <div className="qqbot-qr-svg" dangerouslySetInnerHTML={{ __html: qr.qrSvg }} />
                {qr.status === 'binding' && (
                  <div className="qqbot-qr-overlay">
                    <Spin />
                    <div>{zh ? '扫码成功，正在启动容器…' : 'Starting container…'}</div>
                  </div>
                )}
                {qr.status === 'success' && (
                  <div className="qqbot-qr-overlay is-success">
                    <CheckCircleFilled style={{ fontSize: 40, color: '#16a34a' }} />
                    <div>{zh ? '接入成功' : 'Connected'}</div>
                    {qr.bound[0] && <div className="qqbot-qr-ms">{zh ? `容器启动 ${qr.bound[0].startupMs} ms` : `${qr.bound[0].startupMs} ms`}</div>}
                  </div>
                )}
              </div>
              <div className="qqbot-qr-tip">
                {qr.status === 'binding'
                  ? zh
                    ? '正在为该用户创建独立运行容器'
                    : 'Creating isolated container'
                  : qr.status === 'success'
                    ? <span><CheckOutlined /> {zh ? '凭据已加密保存' : 'Saved'}</span>
                    : zh
                      ? '使用手机 QQ 扫码并确认授权'
                      : 'Scan with mobile QQ and confirm'}
              </div>
              {qr.status === 'waiting' && (
                <div className="qqbot-qr-subtip">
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
          <div className="qqbot-ready-hint" style={{ marginTop: 8 }}>
            {zh ? '最近活跃：' : 'Last active: '}
            {dayjs(renameTarget.lastMessageAt).format('YYYY-MM-DD HH:mm')}
          </div>
        )}
      </Modal>
    </div>
  );
}
