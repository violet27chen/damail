import { ApiOutlined, CheckCircleOutlined, CloseCircleOutlined, DeleteOutlined, DownloadOutlined, EditOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Checkbox, Empty, Flex, Form, Input, InputNumber, Modal, Pagination, Popconfirm, Progress, Segmented, Select, Spin, Table, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';
import { api, type ProxyBatchTestResult, type ProxyGroup, type ProxyHealth, type ProxyItem, type ProxyProtocol, type ProxySubscriptionItem, type ProxySubscriptionSyncResult, type ProxyTestResult } from '../../api';
import { useProxies, useProxyGroups, useProxySubscriptions } from '../../hooks/data';
import { useIsMobile } from '../../hooks/viewport';
import { horizontalForm, tip } from '../../lib/form';
import { t, useLocale } from '../../i18n';
import { Tooltip } from '../../components/Tooltip';

const PROTOCOLS: { value: ProxyProtocol; label: string; port: number }[] = [
  { value: 'socks5', label: 'SOCKS5', port: 1080 },
  { value: 'http', label: 'HTTP', port: 8080 },
  { value: 'https', label: 'HTTPS', port: 443 },
  { value: 'socks4', label: 'SOCKS4', port: 1080 },
];

const DEFAULT_TARGET = 'imap.gmail.com:993';

const AUTO_REFRESH_OPTIONS = [
  { value: 30, labelZh: '每 30 分钟', labelEn: 'Every 30m' },
  { value: 60, labelZh: '每小时', labelEn: 'Hourly' },
  { value: 180, labelZh: '每 3 小时', labelEn: 'Every 3h' },
  { value: 360, labelZh: '每 6 小时', labelEn: 'Every 6h' },
  { value: 720, labelZh: '每 12 小时', labelEn: 'Every 12h' },
  { value: 1440, labelZh: '每天一次', labelEn: 'Daily' },
];

type FormValues = { name: string; protocol: ProxyItem['protocol']; host: string; port: number; username?: string; password?: string; target: string };

const address = (p: Pick<ProxyItem, 'protocol' | 'host' | 'port'>) => `${p.protocol}://${p.host.includes(':') ? `[${p.host}]` : p.host}:${p.port}`;

function summarizeSync(r: ProxySubscriptionSyncResult, zh: boolean) {
  const base = zh
    ? `刷新完成：新增 ${r.added}、更新 ${r.updated}、清理过期 ${r.removed}、未变 ${r.unchanged}`
    : `Refreshed: +${r.added} added, ${r.updated} updated, ${r.removed} removed, ${r.unchanged} unchanged`;
  const extra = [
    r.movedOut ? (zh ? `移出组内旧节点 ${r.movedOut}` : `${r.movedOut} moved out of group`) : '',
    r.filtered ? (zh ? `过滤提示假节点 ${r.filtered}` : `${r.filtered} info nodes filtered`) : '',
  ].filter(Boolean);
  return extra.length ? `${base}（${extra.join('，')}）` : base;
}

function ImportSubscription({ onClose, defaultGroupId }: { onClose: () => void; defaultGroupId?: number | null }) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';
  const groups = useProxyGroups();
  const [loading, setLoading] = useState(false);
  const [subscription, setSubscription] = useState('');
  const [groupId, setGroupId] = useState<number | null>(defaultGroupId ?? null);
  const [saveSub, setSaveSub] = useState(true);
  const [pruneGroup, setPruneGroup] = useState(false);
  const [autoRefreshMin, setAutoRefreshMin] = useState<number>(360);
  const [error, setError] = useState('');
  const isUrl = /^https?:\/\/\S+$/i.test(subscription.trim());

  const submit = async () => {
    setLoading(true);
    setError('');
    try {
      if (isUrl && saveSub) {
        const res = await api<{ result: ProxySubscriptionSyncResult }>('/api/admin/proxy-subscriptions', {
          method: 'POST',
          body: { url: subscription.trim(), groupId, pruneGroup, autoRefreshMin },
        });
        message.success(summarizeSync(res.result, zh));
      } else {
        const result = await api<{ added: number; duplicates: number; skipped: number; filtered?: number }>('/api/admin/proxies/import', {
          method: 'POST', body: { subscription, groupId },
        });
        message.success(
          t.proxies.imported(result.added, result.duplicates, result.skipped) +
            (result.filtered ? (zh ? `（另过滤 ${result.filtered} 个流量/到期提示节点）` : ` (${result.filtered} info nodes filtered)`) : ''),
        );
      }
      await Promise.all(['proxies', 'proxy-groups', 'proxy-subscriptions'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <Modal open title={t.proxies.import} onCancel={onClose} onOk={submit} okText={isUrl && saveSub && groupId ? (zh ? '保存并刷新到分组' : 'Save & refresh') : t.proxies.import}
      confirmLoading={loading} okButtonProps={{ disabled: !subscription.trim() }} width={560}>
      <Flex vertical gap={12}>
        <Typography.Text type="secondary">{t.proxies.importHint}</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {zh
            ? '支持订阅链接、Clash YAML、多行分享链接或单个节点 JSON；协议覆盖 AnyTLS、HY2、Vless/Reality、VMess、Trojan、SS/SSR、TUIC、WireGuard、Snell、ShadowTLS、Mieru、HTTP/SOCKS 等。自动过滤「剩余流量/套餐到期」提示假节点。'
            : 'Supports subscription URLs, Clash YAML, share links, or a single node JSON. Airport info pseudo-nodes (traffic/expiry notices) are filtered out automatically.'}
        </Typography.Text>
        <Input.TextArea
          autoFocus rows={6} autoComplete="off" spellCheck={false} maxLength={1024 * 1024}
          placeholder={t.proxies.importPlaceholder} value={subscription} disabled={loading}
          onChange={(e) => setSubscription(e.target.value)}
        />
        <Flex align="center" gap={10} wrap>
          <Typography.Text>{zh ? '目标分组：' : 'Target group:'}</Typography.Text>
          <Select
            style={{ minWidth: 200 }}
            allowClear
            placeholder={zh ? '未分组' : 'Ungrouped'}
            value={groupId}
            options={(groups.data?.groups ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.nodeCount})` }))}
            onChange={(v) => setGroupId(v ?? null)}
          />
        </Flex>
        {isUrl && (
          <Flex vertical gap={6}>
            <Checkbox checked={saveSub} onChange={(e) => setSaveSub(e.target.checked)}>
              {zh ? '保存为订阅（支持一键刷新与定时自动刷新）' : 'Save as subscription (manual & scheduled refresh)'}
            </Checkbox>
            {saveSub && (
              <Flex align="center" gap={8} style={{ paddingLeft: 24 }} wrap>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>{zh ? '自动刷新：' : 'Auto refresh:'}</Typography.Text>
                <Select
                  size="small"
                  style={{ minWidth: 130 }}
                  value={autoRefreshMin}
                  options={AUTO_REFRESH_OPTIONS.map((o) => ({ value: o.value, label: zh ? o.labelZh : o.labelEn }))}
                  onChange={setAutoRefreshMin}
                />
              </Flex>
            )}
            {saveSub && groupId && (
              <Checkbox checked={pruneGroup} onChange={(e) => setPruneGroup(e.target.checked)}>
                {zh ? '同时把该组内不属于本订阅的旧节点移出该组（不删除节点记录）' : 'Also move non-subscription nodes out of this group (keep records)'}
              </Checkbox>
            )}
          </Flex>
        )}
        {error && <Alert type="error" title={error} showIcon />}
      </Flex>
    </Modal>
  );
}

export function ProxiesPage() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';
  const isMobile = useIsMobile();
  const list = useProxies();
  const groups = useProxyGroups();
  const subscriptions = useProxySubscriptions();
  const subList = subscriptions.data ?? [];
  const [subBusy, setSubBusy] = useState<number | null>(null);
  const [groupFilter, setGroupFilter] = useState<number | 'all' | 'ungrouped'>('all');
  const [groupModal, setGroupModal] = useState<'new' | number | null>(null);
  const [groupDraft, setGroupDraft] = useState('');
  const [groupBusy, setGroupBusy] = useState(false);
  const [batch, setBatch] = useState<ProxyBatchTestResult | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchOnlyFailed, setBatchOnlyFailed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<ProxyItem | 'new' | null>(null);
  const [mode, setMode] = useState<'basic' | 'node'>('basic');
  const [nodeText, setNodeText] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<number | 'form' | null>(null);
  const [result, setResult] = useState<ProxyTestResult | null>(null);
  const [search, setSearch] = useState('');
  const [protoFilter, setProtoFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedRowKeys, setSelectedRowKeys] = useState<number[]>([]);
  const [batchActionBusy, setBatchActionBusy] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const current = editing && editing !== 'new' ? editing : null;

  const all = list.data ?? [];
  const protoOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of all) counts.set(p.protocol, (counts.get(p.protocol) ?? 0) + 1);
    return [
      { value: 'all', label: zh ? `全部协议 (${all.length})` : `All protocols (${all.length})` },
      ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, label: `${value.toUpperCase()} (${n})` })),
    ];
  }, [all, zh]);

  const groupList = groups.data?.groups ?? [];
  const healthMap = groups.data?.health ?? {};

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((p) => {
      if (protoFilter !== 'all' && p.protocol !== protoFilter) return false;
      if (groupFilter === 'ungrouped' && p.groupId) return false;
      if (typeof groupFilter === 'number' && p.groupId !== groupFilter) return false;
      if (!q) return true;
      return `${p.name} ${p.protocol} ${p.host}:${p.port}`.toLowerCase().includes(q);
    });
  }, [all, protoFilter, groupFilter, search]);

  const pageItems = useMemo(() => filtered.slice((page - 1) * pageSize, page * pageSize), [filtered, page, pageSize]);

  const invalidateProxyData = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['proxies'] }),
      qc.invalidateQueries({ queryKey: ['proxy-groups'] }),
    ]);

  const invalidateSubscriptions = () =>
    Promise.all([invalidateProxyData(), qc.invalidateQueries({ queryKey: ['proxy-subscriptions'] })]);

  const refreshSubscription = async (sub: ProxySubscriptionItem, pruneGroup = false) => {
    setSubBusy(sub.id);
    try {
      const res = await api<{ result: ProxySubscriptionSyncResult }>(`/api/admin/proxy-subscriptions/${sub.id}/refresh`, {
        method: 'POST',
        body: { pruneGroup },
      });
      message.success(`${summarizeSync(res.result, zh)}${res.result.total && sub.groupId ? (zh ? '，后台已开始测速本组节点' : '; group speed test started in background') : ''}`);
      await invalidateSubscriptions();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubBusy(null);
    }
  };

  const changeSubscriptionGroup = async (sub: ProxySubscriptionItem, groupId: number | null) => {
    try {
      await api(`/api/admin/proxy-subscriptions/${sub.id}`, { method: 'PATCH', body: { groupId } });
      message.success(t.common.saved);
      await invalidateSubscriptions();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const changeSubscriptionAutoRefresh = async (sub: ProxySubscriptionItem, autoRefreshMin: number | null) => {
    try {
      await api(`/api/admin/proxy-subscriptions/${sub.id}`, { method: 'PATCH', body: { autoRefreshMin } });
      message.success(autoRefreshMin ? (zh ? `已开启定时刷新（间隔 ${autoRefreshMin} 分钟）` : 'Auto refresh enabled') : (zh ? '已关闭定时自动刷新' : 'Auto refresh disabled'));
      await qc.invalidateQueries({ queryKey: ['proxy-subscriptions'] });
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const deleteSubscription = async (sub: ProxySubscriptionItem, deleteNodes: boolean) => {
    try {
      await api(`/api/admin/proxy-subscriptions/${sub.id}?deleteNodes=${deleteNodes ? 1 : 0}`, { method: 'DELETE' });
      message.success(t.common.deleted);
      await invalidateSubscriptions();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const assignGroup = async (p: ProxyItem, groupId: number | null) => {
    try {
      await api(`/api/admin/proxies/${p.id}`, { method: 'PATCH', body: { groupId } });
      await invalidateProxyData();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const openGroupModal = (target: 'new' | number) => {
    setGroupModal(target);
    setGroupDraft(target === 'new' ? '' : (groupList.find((g) => g.id === target)?.name ?? ''));
  };

  const saveGroup = async () => {
    const name = groupDraft.trim();
    if (!name) {
      message.error(zh ? '请填写分组名称' : 'Enter a group name');
      return;
    }
    setGroupBusy(true);
    try {
      if (groupModal === 'new') {
        const created = await api<{ id: number }>('/api/admin/proxy-groups', { method: 'POST', body: { name } });
        if (filtered.length) {
          await api(`/api/admin/proxy-groups/${created.id}/members`, {
            method: 'POST',
            body: { proxyIds: filtered.map((p) => p.id), mode: 'add' },
          });
        }
        setGroupFilter(created.id);
        message.success(zh ? `已创建分组（已把当前筛选的 ${filtered.length} 个节点加入）` : 'Group created');
      } else if (typeof groupModal === 'number') {
        await api(`/api/admin/proxy-groups/${groupModal}`, { method: 'PATCH', body: { name } });
        message.success(t.common.saved);
      }
      await invalidateProxyData();
      setGroupModal(null);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  const deleteGroup = async (id: number) => {
    try {
      await api(`/api/admin/proxy-groups/${id}`, { method: 'DELETE' });
      if (groupFilter === id) setGroupFilter('all');
      await invalidateProxyData();
      message.success(t.common.deleted);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const addFilteredToGroup = async (id: number) => {
    if (!filtered.length) return;
    setGroupBusy(true);
    try {
      await api(`/api/admin/proxy-groups/${id}/members`, {
        method: 'POST',
        body: { proxyIds: filtered.map((p) => p.id), mode: 'add' },
      });
      await invalidateProxyData();
      message.success(zh ? `已把 ${filtered.length} 个节点加入分组` : 'Added filtered nodes to group');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  const runBatchTest = async (opts: { groupId?: number; ids?: number[] }) => {
    setBatchRunning(true);
    setBatch(null);
    setBatchOnlyFailed(false);
    try {
      const res = await api<ProxyBatchTestResult>('/api/admin/proxies/test-batch', {
        method: 'POST',
        body: { ...opts, target: DEFAULT_TARGET },
      });
      setBatch(res);
      await qc.invalidateQueries({ queryKey: ['proxy-groups'] });
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBatchRunning(false);
    }
  };

  const open = (p: ProxyItem | 'new') => {
    setEditing(p);
    setResult(null);
    setNodeText('');
    setMode(p !== 'new' && p.isNode ? 'node' : 'basic');
    form.resetFields();
    if (p === 'new') form.setFieldsValue({ protocol: 'socks5', port: 1080, target: DEFAULT_TARGET });
    else if (p.isNode) form.setFieldsValue({ name: p.name, target: DEFAULT_TARGET });
    else form.setFieldsValue({ ...p, username: p.username ?? undefined, password: '', target: DEFAULT_TARGET });
  };

  const body = (v: FormValues) => ({ ...v, username: v.username || null, password: v.password || undefined });

  const save = async () => {
    if (mode === 'node') {
      const trimmed = nodeText.trim();
      if (!trimmed && !current) {
        message.error(zh ? '请粘贴节点配置或分享链接' : 'Paste a node config or share link');
        return;
      }
      setSaving(true);
      try {
        if (current) {
          await api(`/api/admin/proxies/${current.id}`, {
            method: 'PATCH',
            body: { name: form.getFieldValue('name') || undefined, ...(trimmed ? { node: trimmed } : {}) },
          });
        } else {
          const res = await api<{ added: number; duplicates: number; skipped: number }>('/api/admin/proxies/import', {
            method: 'POST', body: { subscription: trimmed },
          });
          if (!res.added && res.duplicates) {
            message.warning(zh ? '该节点已存在' : 'This node already exists');
          } else if (!res.added) {
            throw new Error(zh ? '没有找到支持的节点' : 'No supported nodes found');
          }
        }
        message.success(current?.accountCount ? t.proxies.savedReconnecting : t.common.saved);
        await qc.invalidateQueries({ queryKey: ['proxies'] });
        setEditing(null);
      } catch (e) {
        message.error((e as Error).message);
      } finally {
        setSaving(false);
      }
      return;
    }
    const v = await form.validateFields();
    setSaving(true);
    try {
      if (current) await api(`/api/admin/proxies/${current.id}`, { method: 'PATCH', body: body(v) });
      else await api('/api/admin/proxies', { method: 'POST', body: body(v) });
      message.success(current?.accountCount && !current.isNode ? t.proxies.savedReconnecting : t.common.saved);
      await qc.invalidateQueries({ queryKey: ['proxies'] });
      setEditing(null);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const testForm = async () => {
    if (mode === 'node' && !current) {
      message.info(zh ? '请先保存节点再测试连接' : 'Save the node before testing');
      return;
    }
    const v = mode === 'node' ? { target: form.getFieldValue('target') || DEFAULT_TARGET } : await form.validateFields();
    setTesting('form');
    setResult(null);
    try {
      const data = mode === 'node' || current?.isNode ? { id: current!.id, target: v.target } : { ...body(v as FormValues), id: current?.id };
      setResult(await api<ProxyTestResult>('/api/admin/proxies/test', { method: 'POST', body: data }));
    } catch (e) {
      setResult({ ok: false, error: (e as Error).message });
    } finally {
      setTesting(null);
    }
  };

  const testRow = async (p: ProxyItem) => {
    setTesting(p.id);
    try {
      const r = await api<ProxyTestResult>('/api/admin/proxies/test', { method: 'POST', body: { id: p.id, target: DEFAULT_TARGET } });
      // 立即把单测结果写进健康缓存并触发列表刷新，「测试结果」列马上更新而不是一直停在「未测」
      qc.setQueryData<{ groups: ProxyGroup[]; health: Record<string, ProxyHealth> } | undefined>(['proxy-groups'], (old) =>
        old
          ? {
              ...old,
              health: {
                ...old.health,
                [String(p.id)]: { ok: r.ok, at: Date.now(), ms: r.ok ? r.ms : undefined, error: r.ok ? undefined : r.error },
              },
            }
          : old,
      );
      void qc.invalidateQueries({ queryKey: ['proxy-groups'] });
      if (r.ok) message.success(t.proxies.rowTestOk(p.name, DEFAULT_TARGET, r.ms));
      else message.error(t.proxies.rowTestFailed(p.name, r.error));
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setTesting(null);
    }
  };

  const remove = async (p: ProxyItem) => {
    try {
      await api(`/api/admin/proxies/${p.id}`, { method: 'DELETE' });
      setSelectedRowKeys((prev) => prev.filter((id) => id !== p.id));
      message.success(t.common.deleted);
      await Promise.all(['proxies', 'admin-accounts', 'oauth'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const batchDelete = async () => {
    if (!selectedRowKeys.length) return;
    setBatchActionBusy(true);
    try {
      const res = await api<{ deleted: number }>('/api/admin/proxies/batch-delete', {
        method: 'POST',
        body: { ids: selectedRowKeys },
      });
      message.success(zh ? `已删除 ${res.deleted} 个节点` : `Deleted ${res.deleted} nodes`);
      setSelectedRowKeys([]);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['proxies'] }),
        qc.invalidateQueries({ queryKey: ['proxy-groups'] }),
        qc.invalidateQueries({ queryKey: ['proxy-subscriptions'] }),
        qc.invalidateQueries({ queryKey: ['admin-accounts'] }),
      ]);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBatchActionBusy(false);
    }
  };

  const batchSetGroup = async (groupId: number | null) => {
    if (!selectedRowKeys.length) return;
    setBatchActionBusy(true);
    try {
      await api('/api/admin/proxies/batch-group', {
        method: 'POST',
        body: { ids: selectedRowKeys, groupId },
      });
      message.success(groupId ? (zh ? `已把所选节点移入分组` : 'Moved selected nodes to group') : (zh ? '已把所选节点移出分组' : 'Removed selected nodes from group'));
      setSelectedRowKeys([]);
      await invalidateProxyData();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBatchActionBusy(false);
    }
  };

  const toggleSelectRow = (id: number, checked: boolean) => {
    setSelectedRowKeys((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  };

  const renderGroupSelect = (p: ProxyItem) => (
    <Select
      size="small"
      allowClear
      placeholder={zh ? '未分组' : 'No group'}
      style={{ width: '100%', minWidth: 120 }}
      value={p.groupId ?? null}
      options={groupList.map((g) => ({ value: g.id, label: g.name }))}
      onChange={(v) => void assignGroup(p, v ?? null)}
    />
  );

  const renderHealthTag = (p: ProxyItem) => {
    const h = healthMap[String(p.id)];
    if (!h) return <Typography.Text type="secondary" style={{ fontSize: 12 }}>{zh ? '未测' : 'Untested'}</Typography.Text>;
    return h.ok ? (
      <Tag color="success" style={{ marginInlineEnd: 0 }}>{zh ? `测通 ${h.ms}ms` : `OK ${h.ms}ms`}</Tag>
    ) : (
      <Tooltip title={h.error}>
        <Tag color="error" style={{ marginInlineEnd: 0 }}>{zh ? '连不上' : 'Failed'}</Tag>
      </Tooltip>
    );
  };

  return (
    <div className="page-pad settings-flex-page">
      <Flex align="center" justify="space-between" style={{ marginBottom: 16 }} gap={16} wrap>
        <div style={{ minWidth: 0, flex: '1 1 200px' }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t.proxies.title}
          </Typography.Title>
          <Typography.Text type="secondary">{t.proxies.desc}</Typography.Text>
        </div>
        <Flex gap={8} wrap>
          <Button icon={<ThunderboltOutlined />} loading={batchRunning} onClick={() => runBatchTest({ ids: filtered.slice(0, 60).map((p) => p.id) })}>
            {zh ? `测试当前筛选 (${Math.min(filtered.length, 60)})` : `Test filtered (${Math.min(filtered.length, 60)})`}
          </Button>
          <Button icon={<PlusOutlined />} onClick={() => open('new')}>{t.proxies.add}</Button>
          <Button type="primary" icon={<DownloadOutlined />} onClick={() => setImporting(true)}>{t.proxies.import}</Button>
        </Flex>
      </Flex>
      {importing && <ImportSubscription onClose={() => setImporting(false)} defaultGroupId={typeof groupFilter === 'number' ? groupFilter : null} />}

      {/* 代理分组栏：账号选代理组后，连接时自动在组内挑可用节点 */}
      <div className="proxy-group-bar" style={{ padding: '10px 12px', marginBottom: 12, border: '1px solid #e5e7eb', borderRadius: 10, background: '#fafbfc' }}>
        <Flex align="center" gap={8} wrap>
          <Typography.Text strong>{zh ? '代理分组' : 'Proxy groups'}</Typography.Text>
          <Select
            style={{ minWidth: 160 }}
            size="small"
            value={groupFilter}
            options={[
              { value: 'all', label: zh ? `全部分组/未分组 (${all.length})` : `All (${all.length})` },
              { value: 'ungrouped', label: zh ? '未分组' : 'Ungrouped' },
              ...groupList.map((g) => ({ value: g.id, label: `${g.name} (${g.nodeCount})` })),
            ]}
            onChange={(v) => { setGroupFilter(v); setPage(1); setSelectedRowKeys([]); }}
          />
          <Button size="small" icon={<PlusOutlined />} onClick={() => openGroupModal('new')}>
            {zh ? '新建分组（带当前筛选）' : 'New group (with filtered)'}
          </Button>
          {typeof groupFilter === 'number' && (
            <>
              <Button size="small" icon={<ThunderboltOutlined />} loading={batchRunning} onClick={() => runBatchTest({ groupId: groupFilter })}>
                {zh ? '测试本组' : 'Test group'}
              </Button>
              <Button size="small" onClick={() => openGroupModal(groupFilter)}>{zh ? '重命名' : 'Rename'}</Button>
              <Button size="small" loading={groupBusy} onClick={() => void addFilteredToGroup(groupFilter)}>
                {zh ? `把当前筛选(${filtered.length})加入本组` : `Add filtered (${filtered.length})`}
              </Button>
              <Popconfirm
                title={zh ? '删除这个分组？节点保留为未分组' : 'Delete this group? Nodes stay ungrouped'}
                okButtonProps={{ danger: true }}
                onConfirm={() => void deleteGroup(groupFilter)}
              >
                <Button size="small" danger icon={<DeleteOutlined />}>{zh ? '删除组' : 'Delete'}</Button>
              </Popconfirm>
            </>
          )}
        </Flex>
        <div style={{ marginTop: 6, fontSize: 12, color: '#64748b' }}>
          {zh
            ? '账号选代理时可绑定某个代理组：自动在组内挑选测通的节点并轮询，连不上自动换下一个。点「测试本组」可先筛出可用节点。'
            : 'Accounts bound to a group automatically pick tested-OK nodes in round-robin and fail over on errors.'}
        </div>
      </div>

      {subList.length > 0 && (
        <div style={{ padding: '10px 12px', marginBottom: 12, border: '1px solid #e5e7eb', borderRadius: 10, background: '#fff' }}>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Typography.Text strong>{zh ? `订阅刷新（${subList.length}）` : `Subscriptions (${subList.length})`}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {zh
                ? '支持定时自动刷新。手动或定时刷新都会更新已有节点、补入新节点、清理本订阅下线的旧节点，不误删手动节点；刷新后自动后台测速绑定分组。'
                : 'Refresh updates existing, adds new and removes stale nodes from this subscription. Manually added nodes are never deleted.'}
            </Typography.Text>
          </Flex>
          <Flex vertical gap={8}>
            {subList.map((sub) => (
              <Flex key={sub.id} align="center" justify="space-between" wrap gap={8} style={{ paddingTop: 6, borderTop: '1px solid #f3f4f6' }}>
                <Flex vertical style={{ minWidth: 0, flex: '1 1 260px' }} gap={2}>
                  <Flex align="center" gap={6} wrap>
                    <Typography.Text strong ellipsis style={{ maxWidth: 220 }}>{sub.name}</Typography.Text>
                    <Tag style={{ marginInlineEnd: 0 }}>{zh ? `${sub.nodeCount} 节点` : `${sub.nodeCount} nodes`}</Tag>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {sub.lastSyncAt ? (zh ? `上次刷新 ${new Date(sub.lastSyncAt).toLocaleString()}` : `Last sync ${new Date(sub.lastSyncAt).toLocaleString()}`) : (zh ? '从未刷新' : 'Never synced')}
                    </Typography.Text>
                  </Flex>
                  <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }} title={sub.url}>{sub.url}</Typography.Text>
                </Flex>
                <Flex align="center" gap={6} wrap>
                  <Select
                    size="small"
                    style={{ minWidth: 130 }}
                    allowClear
                    placeholder={zh ? '未绑定分组' : 'No group'}
                    value={sub.groupId}
                    options={groupList.map((g) => ({ value: g.id, label: g.name }))}
                    onChange={(v) => void changeSubscriptionGroup(sub, v ?? null)}
                  />
                  <Select
                    size="small"
                    style={{ minWidth: 118 }}
                    value={sub.autoRefreshMin ?? 0}
                    options={[
                      { value: 0, label: zh ? '自动：关闭' : 'Auto: off' },
                      ...AUTO_REFRESH_OPTIONS.map((o) => ({ value: o.value, label: zh ? `自动：${o.labelZh}` : `Auto: ${o.labelEn}` })),
                    ]}
                    onChange={(v) => void changeSubscriptionAutoRefresh(sub, v === 0 ? null : v)}
                  />
                  <Button size="small" type="primary" icon={<ReloadOutlined />} loading={subBusy === sub.id} onClick={() => void refreshSubscription(sub)}>
                    {zh ? '刷新订阅' : 'Refresh'}
                  </Button>
                  {sub.groupId && (
                    <Popconfirm
                      title={zh ? '刷新并移出组内旧节点？' : 'Refresh and clean group?'}
                      description={zh ? '会把该组内不属于本订阅结果的旧节点移出该组（变为未分组，不删除节点记录）。' : 'Moves non-subscription nodes out of this group without deleting them.'}
                      onConfirm={() => void refreshSubscription(sub, true)}
                    >
                      <Button size="small" disabled={subBusy === sub.id}>{zh ? '刷新并清组' : 'Refresh & clean'}</Button>
                    </Popconfirm>
                  )}
                  <Popconfirm
                    title={zh ? '移除这条订阅记录？' : 'Remove this subscription?'}
                    description={zh ? '默认保留已导入的节点（转为手动节点）。如需一并清理，请点右侧「连节点删」。' : 'Nodes are kept by default. Use the adjacent danger action to also delete its nodes.'}
                    onConfirm={() => void deleteSubscription(sub, false)}
                  >
                    <Button size="small">{zh ? '移除订阅' : 'Remove'}</Button>
                  </Popconfirm>
                  <Popconfirm
                    title={zh ? '删除订阅并删除它的所有节点？' : 'Delete subscription and all its nodes?'}
                    description={zh ? '该订阅名下的节点会被直接删除（直连这些节点的邮箱将改为直连）。' : 'Nodes owned by this subscription will be deleted.'}
                    okButtonProps={{ danger: true }}
                    onConfirm={() => void deleteSubscription(sub, true)}
                  >
                    <Button size="small" danger type="text">{zh ? '连节点删' : 'Delete nodes'}</Button>
                  </Popconfirm>
                </Flex>
              </Flex>
            ))}
          </Flex>
        </div>
      )}

      <Flex align="center" gap={8} wrap style={{ marginBottom: 12 }}>
        <Input
          allowClear
          style={{ width: isMobile ? '100%' : 280 }}
          prefix={<SearchOutlined style={{ color: '#9ca3af' }} />}
          placeholder={zh ? '搜索节点名称、协议或地址…' : 'Search name, protocol, or host...'}
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
        <Select
          style={{ width: isMobile ? '100%' : 180 }}
          value={protoFilter}
          options={protoOptions}
          onChange={(v) => { setProtoFilter(v); setPage(1); }}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {zh ? `共 ${filtered.length} 个节点` : `${filtered.length} nodes`}
        </Typography.Text>
      </Flex>

      {selectedRowKeys.length > 0 && (
        <Flex align="center" gap={8} wrap style={{ padding: '8px 12px', marginBottom: 12, borderRadius: 8, background: '#eff6ff', border: '1px solid #bfdbfe' }}>
          <Typography.Text strong>{zh ? `已选 ${selectedRowKeys.length} 个节点` : `${selectedRowKeys.length} selected`}</Typography.Text>
          {filtered.length > selectedRowKeys.length && (
            <Button size="small" type="link" onClick={() => setSelectedRowKeys(filtered.map((p) => p.id))}>
              {zh ? `全选当前筛选 (${filtered.length})` : `Select all filtered (${filtered.length})`}
            </Button>
          )}
          <Button size="small" type="link" onClick={() => setSelectedRowKeys([])}>{zh ? '取消选择' : 'Clear'}</Button>
          <Popconfirm
            title={zh ? `删除这 ${selectedRowKeys.length} 个节点？` : `Delete ${selectedRowKeys.length} nodes?`}
            description={zh ? '节点记录会被删除并立即停用对应隧道；直连绑定它们的邮箱将改为直连。若是订阅节点，下次刷新订阅可能重新加回。' : 'Nodes and their tunnels are removed. Direct-bound accounts fall back to direct.'}
            okText={t.common.delete}
            okButtonProps={{ danger: true }}
            onConfirm={() => void batchDelete()}
          >
            <Button size="small" danger icon={<DeleteOutlined />} loading={batchActionBusy}>{zh ? '批量删除' : 'Delete selected'}</Button>
          </Popconfirm>
          <Select
            size="small"
            placeholder={zh ? '加入分组…' : 'Move to group…'}
            style={{ minWidth: 130 }}
            options={groupList.filter((g) => g.id !== (typeof groupFilter === 'number' ? groupFilter : undefined)).map((g) => ({ value: g.id, label: g.name }))}
            onChange={(v) => void batchSetGroup(v)}
            disabled={batchActionBusy}
          />
          <Button size="small" loading={batchActionBusy} onClick={() => void batchSetGroup(null)}>
            {zh ? '移出分组' : 'Remove from group'}
          </Button>
        </Flex>
      )}

      {isMobile ? (
        list.isPending ? (
          <Flex justify="center" style={{ padding: 32 }}>
            <Spin />
          </Flex>
        ) : !list.data?.length ? (
          <Empty description={t.proxies.empty} style={{ marginBlock: 32 }} />
        ) : (
          <div className="mobile-card-list">
            {pageItems.map((p) => (
              <div key={p.id} className="mobile-entity-card">
                <div className="mobile-entity-head">
                  <Checkbox
                    checked={selectedRowKeys.includes(p.id)}
                    onChange={(e) => toggleSelectRow(p.id, e.target.checked)}
                    style={{ alignSelf: 'flex-start', marginTop: 2 }}
                  />
                  <div className="mobile-entity-identity">
                    <div className="mobile-entity-title">{p.name}</div>
                    <div className="mobile-entity-sub">
                      <Typography.Text code style={{ wordBreak: 'break-all' }}>
                        {address(p)}
                      </Typography.Text>
                    </div>
                  </div>
                  <Tag color={p.accountCount ? 'blue' : undefined} style={{ marginInlineEnd: 0, flex: 'none' }}>
                    {p.accountCount ? t.proxies.accountCount(p.accountCount) : t.proxies.unused}
                  </Tag>
                </div>
                <div className="mobile-entity-meta">
                  <div className="mobile-entity-meta-item is-full">
                    <span className="mobile-entity-meta-label">{zh ? '分组' : 'Group'}</span>
                    <div className="mobile-entity-meta-value" style={{ flex: 1 }}>
                      {renderGroupSelect(p)}
                    </div>
                  </div>
                  <div className="mobile-entity-meta-item is-full">
                    <span className="mobile-entity-meta-label">{zh ? '测试结果' : 'Health'}</span>
                    <span className="mobile-entity-meta-value">{renderHealthTag(p)}</span>
                  </div>
                </div>
                <div className="mobile-entity-actions">
                  <Button icon={<ApiOutlined />} loading={testing === p.id} onClick={() => testRow(p)}>
                    {t.accountForm.testConnection}
                  </Button>
                  <Button icon={<EditOutlined />} onClick={() => open(p)}>
                    {t.common.edit}
                  </Button>
                  <Popconfirm
                    title={t.proxies.deleteTitle}
                    description={p.accountCount ? t.proxies.deleteDesc(p.accountCount) : undefined}
                    okText={t.common.delete}
                    okButtonProps={{ danger: true }}
                    onConfirm={() => remove(p)}
                  >
                    <Button danger icon={<DeleteOutlined />}>
                      {t.common.delete}
                    </Button>
                  </Popconfirm>
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}
      {isMobile && filtered.length > pageSize && (
        <Pagination
          style={{ marginTop: 16, textAlign: 'center' }}
          current={page}
          pageSize={pageSize}
          total={filtered.length}
          showSizeChanger
          pageSizeOptions={['50', '100', '200']}
          onChange={(p, s) => { setPage(p); setPageSize(s); }}
        />
      )}
      {!isMobile && (
        <Table<ProxyItem>
          rowKey="id"
          rowSelection={{
            selectedRowKeys,
            onChange: (keys) => setSelectedRowKeys(keys.map(Number)),
          }}
          bordered
          loading={list.isPending}
          dataSource={pageItems}
          pagination={{
            current: page,
            pageSize,
            total: filtered.length,
            showSizeChanger: true,
            pageSizeOptions: ['50', '100', '200'],
            showTotal: (n) => (zh ? `共 ${n} 个节点` : `${n} nodes`),
            onChange: (p, s) => { setPage(p); setPageSize(s); },
          }}
          scroll={{ x: 720 }}
          locale={{ emptyText: t.proxies.empty }}
              columns={[
                {
                  title: t.proxies.name,
                  dataIndex: 'name',
                  width: 220,
                  ellipsis: true,
                  render: (name: string, p) => (
                    <Flex align="center" gap={4}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
                      {p.subscriptionId ? <Tag color="blue" style={{ marginInlineEnd: 0, flex: 'none' }}>{zh ? '订阅' : 'Sub'}</Tag> : null}
                    </Flex>
                  ),
                },
                {
                  title: t.proxies.address,
                  width: 280,
                  render: (_, p) => (
                    <Typography.Text code style={{ whiteSpace: 'nowrap' }}>
                      {address(p)}
                    </Typography.Text>
                  ),
                },
                {
                  title: zh ? '分组（自动选节点）' : 'Group',
                  width: 180,
                  render: (_, p) => renderGroupSelect(p),
                },
                {
                  title: zh ? '测试结果' : 'Health',
                  width: 120,
                  render: (_, p) => renderHealthTag(p),
                },
                {
                  title: t.proxies.inUse,
                  dataIndex: 'accountCount',
                  width: 120,
                  align: 'right',
                  render: (n: number) => (n ? t.proxies.accountCount(n) : <Typography.Text type="secondary">{t.proxies.unused}</Typography.Text>),
                },
                {
                  title: '',
                  width: 130,
                  render: (_, p) => (
                    <Flex gap={4}>
                      <Tooltip title={t.proxies.testTarget(DEFAULT_TARGET)}>
                        <Button type="text" icon={<ApiOutlined />} loading={testing === p.id} onClick={() => testRow(p)} />
                      </Tooltip>
                      <Button type="text" icon={<EditOutlined />} onClick={() => open(p)} />
                      <Popconfirm
                        title={t.proxies.deleteTitle}
                        description={p.accountCount ? t.proxies.deleteDesc(p.accountCount) : undefined}
                        okText={t.common.delete}
                        okButtonProps={{ danger: true }}
                        onConfirm={() => remove(p)}
                      >
                        <Button type="text" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </Flex>
                  ),
                },
              ]}
        />
      )}

      <Modal
        open={!!editing}
        title={current ? t.proxies.edit : t.proxies.add}
        onCancel={() => setEditing(null)}
        destroyOnHidden
        styles={{ body: { maxHeight: isMobile ? 'calc(100dvh - 228px - var(--sat) - var(--sab))' : 'calc(100dvh - 200px)', overflowY: 'auto' } }}
        footer={
          <Flex justify="space-between" gap={8} wrap>
            <Button icon={<ApiOutlined />} loading={testing === 'form'} onClick={testForm}>
              {t.accountForm.testConnection}
            </Button>
            <Flex gap={8} wrap>
              <Button onClick={() => setEditing(null)}>{t.common.cancel}</Button>
              <Button type="primary" loading={saving} onClick={save}>
                {t.common.save}
              </Button>
            </Flex>
          </Flex>
        }
      >
        {!current && (
          <Segmented
            block
            style={{ marginTop: 8, marginBottom: 8 }}
            value={mode}
            onChange={(v) => setMode(v as 'basic' | 'node')}
            options={[
              { value: 'basic', label: zh ? '基础代理' : 'Basic proxy' },
              { value: 'node', label: zh ? '节点配置（全协议）' : 'Node config (all protocols)' },
            ]}
          />
        )}
        <Form form={form} {...horizontalForm(undefined, { marginTop: 16 })} className="form-compact" requiredMark={false}>
          <Form.Item name="name" label={t.proxies.name} rules={mode === 'basic' ? [{ required: true, message: t.proxies.nameRequired }] : []}>
            <Input placeholder={mode === 'node' ? (zh ? '留空则使用节点自带名称' : 'Leave blank to use the node name') : t.proxies.namePlaceholder} />
          </Form.Item>
          {mode === 'node' ? (
            <>
              {current && <Form.Item label={t.proxies.address}><Typography.Text code>{address(current)}</Typography.Text></Form.Item>}
              <Form.Item
                label={zh ? '节点配置' : 'Node config'}
                tooltip={zh ? '支持 vless://、anytls://、hysteria2://、ss://、vmess:// 等分享链接，或 Clash 节点 JSON' : 'Supports vless://, anytls://, hysteria2://, ss://, vmess:// share links or Clash node JSON'}
              >
                <Input.TextArea
                  rows={5}
                  autoComplete="off"
                  spellCheck={false}
                  value={nodeText}
                  disabled={saving}
                  placeholder={zh ? '粘贴节点 JSON 或分享链接（编辑时留空表示只改名称）' : 'Paste node JSON or a share link (leave blank when editing to keep the current config)'}
                  onChange={(e) => setNodeText(e.target.value)}
                />
              </Form.Item>
            </>
          ) : current?.isNode ? (
            <Form.Item label={t.proxies.address}><Typography.Text code>{address(current)}</Typography.Text></Form.Item>
          ) : (
            <>
              <Form.Item name="protocol" label={t.proxies.type}>
                <Select
                  options={PROTOCOLS}
                  onChange={(v: ProxyProtocol) => {
                    // 端口还是上一个类型的默认值时跟着换
                    const prev = PROTOCOLS.find((p) => p.port === form.getFieldValue('port'));
                    if (prev) form.setFieldValue('port', PROTOCOLS.find((p) => p.value === v)!.port);
                  }}
                />
              </Form.Item>
              <Form.Item name="host" label={t.proxies.host} rules={[{ required: true, message: t.proxies.hostRequired }]}>
                <Input placeholder={t.proxies.hostPlaceholder} autoComplete="off" />
              </Form.Item>
              <Form.Item name="port" label={t.proxies.port} rules={[{ required: true, message: t.proxies.portRequired }]}>
                <InputNumber min={1} max={65535} style={{ width: isMobile ? '100%' : 160 }} />
              </Form.Item>
              <Form.Item name="username" label={t.proxies.username}>
                <Input placeholder={t.proxies.noAuth} autoComplete="off" />
              </Form.Item>
              <Form.Item name="password" label={t.proxies.password} tooltip={tip(t.accountForm.secretTip)}>
                <Input.Password placeholder={current?.hasPassword ? t.proxies.passwordSaved : t.proxies.noAuth} autoComplete="new-password" />
              </Form.Item>
            </>
          )}
          <Form.Item name="target" label={t.proxies.target} tooltip={tip(t.proxies.targetTip)} style={{ marginBottom: result ? 16 : 0 }}>
            <Input placeholder={DEFAULT_TARGET} />
          </Form.Item>
        </Form>
        {result &&
          (result.ok ? (
            <Alert type="success" showIcon title={t.proxies.testOk(result.ms)} />
          ) : (
            <Alert type="error" showIcon title={t.accountForm.connectFailed} description={result.error} />
          ))}
      </Modal>

      <Modal
        open={groupModal !== null}
        title={groupModal === 'new' ? (zh ? '新建代理分组' : 'New proxy group') : (zh ? '重命名分组' : 'Rename group')}
        onCancel={() => setGroupModal(null)}
        onOk={() => void saveGroup()}
        confirmLoading={groupBusy}
        okText={t.common.save}
      >
        <Flex vertical gap={10} style={{ marginTop: 8 }}>
          <Input
            autoFocus
            maxLength={100}
            value={groupDraft}
            onChange={(e) => setGroupDraft(e.target.value)}
            placeholder={zh ? '例如：美国节点、日本原生、台湾家宽…' : 'Group name…'}
            onPressEnter={() => void saveGroup()}
          />
          {groupModal === 'new' && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {zh
                ? `创建后自动把当前筛选出的 ${filtered.length} 个节点加入分组（可搜索关键词或选协议筛选后建组）。`
                : `The ${filtered.length} currently filtered nodes will be added to this group.`}
            </Typography.Text>
          )}
        </Flex>
      </Modal>

      <Modal
        open={batchRunning || batch !== null}
        title={zh ? '节点批量测试' : 'Batch node test'}
        onCancel={() => { if (!batchRunning) setBatch(null); }}
        footer={
          <Flex justify="space-between" wrap gap={8}>
            <Segmented
              size="small"
              value={batchOnlyFailed ? 'failed' : 'all'}
              onChange={(v) => setBatchOnlyFailed(v === 'failed')}
              options={[
                { value: 'all', label: zh ? '全部' : 'All' },
                { value: 'failed', label: zh ? '仅看失败' : 'Failed only' },
              ]}
              disabled={!batch?.failed}
            />
            <Button type="primary" disabled={batchRunning} onClick={() => setBatch(null)}>
              {t.common.close}
            </Button>
          </Flex>
        }
      >
        {batchRunning ? (
          <Flex vertical align="center" gap={12} style={{ padding: '24px 0' }}>
            <Spin />
            <Typography.Text>{zh ? '正在测试节点（并发 8，失败自动重试一次），请稍候…' : 'Testing nodes, please wait…'}</Typography.Text>
          </Flex>
        ) : batch ? (
          <Flex vertical gap={12}>
            <Progress
              percent={100}
              success={{ percent: (batch.ok / Math.max(1, batch.total)) * 100 }}
              showInfo={false}
              strokeColor="#22c55e"
            />
            <Alert
              type={batch.failed ? 'warning' : 'success'}
              showIcon
              title={zh ? `测通 ${batch.ok} 个，失败 ${batch.failed} 个（共 ${batch.total} 个）；测通的节点已优先供代理组选用` : `${batch.ok} passed, ${batch.failed} failed`}
            />
            <div style={{ maxHeight: 360, overflowY: 'auto' }}>
              {(batchOnlyFailed ? batch.results.filter((r) => !r.ok) : batch.results).map((r) => (
                <Flex key={r.id} justify="space-between" align="center" gap={12} style={{ padding: '6px 0', borderBottom: '1px solid #f3f4f6' }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.name}>
                    {r.ok ? <CheckCircleOutlined style={{ color: '#16a34a', marginRight: 6 }} /> : <CloseCircleOutlined style={{ color: '#dc2626', marginRight: 6 }} />}
                    {r.name}
                  </span>
                  <span style={{ flex: 'none', fontSize: 12, color: r.ok ? '#16a34a' : '#dc2626' }}>
                    {r.ok ? `${r.ms} ms` : (r.error || '').slice(0, 60)}
                  </span>
                </Flex>
              ))}
            </div>
          </Flex>
        ) : null}
      </Modal>
    </div>
  );
}
