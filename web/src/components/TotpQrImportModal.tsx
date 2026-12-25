import { CheckOutlined, ClearOutlined, ExclamationCircleOutlined, QrcodeOutlined, UploadOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Empty, Flex, Input, Modal, Select, Space, Spin, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { api, type Account } from '../api';
import { useIsMobile } from '../hooks/viewport';
import { t } from '../i18n';
import { decodeQrFromImage } from '../lib/qrDecode';
import { computePreviewTotp, parseQrTotpUri, suggestAccountBindings, type ParsedQrAccount } from '../lib/totpMigration';

function formatCode(code: string) {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function TotpQrImportModal({ open, accounts, onClose }: { open: boolean; accounts: Account[]; onClose: () => void }) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [entries, setEntries] = useState<ParsedQrAccount[]>([]);
  const [bindings, setBindings] = useState<Record<string, number>>({});
  const [batchInfo, setBatchInfo] = useState<{ seenIndices: number[]; batchSize: number } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) {
      setEntries([]);
      setBindings({});
      setBatchInfo(null);
      setScanning(false);
      setSaving(false);
      setDragOver(false);
      setError(null);
      setShowPaste(false);
      setPasteText('');
    }
  }, [open]);

  useEffect(() => {
    if (!open || entries.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, entries.length]);

  const applyParsedText = useCallback(
    (rawText: string) => {
      const parsed = parseQrTotpUri(rawText);
      setEntries((prev) => {
        const seenKeys = new Set(prev.map((e) => e.key));
        const added = parsed.accounts.filter((a) => !seenKeys.has(a.key));
        const merged = added.length ? [...prev, ...added] : prev;
        if (added.length) {
          setBindings((prevBindings) => suggestAccountBindings(added, accounts, prevBindings));
        }
        return merged;
      });
      if (parsed.batchSize > 1) {
        setBatchInfo((prev) => {
          const indices = new Set(prev && prev.batchSize === parsed.batchSize ? prev.seenIndices : []);
          indices.add(parsed.batchIndex + 1);
          return { seenIndices: [...indices].sort((a, b) => a - b), batchSize: parsed.batchSize };
        });
      }
      setNowMs(Date.now());
    },
    [accounts],
  );

  const handleFiles = useCallback(
    async (files: File[] | FileList | null | undefined) => {
      const list = files ? Array.from(files).filter((f) => f.type.startsWith('image/') || f.size > 0) : [];
      if (!list.length) return;
      setScanning(true);
      setError(null);
      const errors: string[] = [];
      let parsedAny = false;
      try {
        for (const file of list) {
          try {
            const text = await decodeQrFromImage(file);
            applyParsedText(text);
            parsedAny = true;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const reason = msg === 'QR_NOT_FOUND' ? t.accounts.qrImport.qrNotFound : t.accounts.qrImport.qrInvalid(msg);
            errors.push(list.length > 1 ? `${file.name}: ${reason}` : reason);
          }
        }
        if (errors.length && !parsedAny) setError(errors.join('；'));
        else if (errors.length) message.warning(errors.join('；'));
      } finally {
        setScanning(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [applyParsedText, message],
  );

  // 打开弹窗时支持直接 Ctrl+V / Cmd+V 粘贴截图
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const images: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) images.push(f);
        }
      }
      if (images.length) {
        e.preventDefault();
        void handleFiles(images);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, handleFiles]);

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    void handleFiles(e.target.files);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    void handleFiles(e.dataTransfer.files);
  };

  const onParsePasteText = () => {
    setError(null);
    try {
      applyParsedText(pasteText);
      setPasteText('');
    } catch (err) {
      setError(t.accounts.qrImport.qrInvalid(err instanceof Error ? err.message : String(err)));
    }
  };

  const clearAll = () => {
    setEntries([]);
    setBindings({});
    setBatchInfo(null);
    setError(null);
  };

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const selectedCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const accId of Object.values(bindings)) {
      counts.set(accId, (counts.get(accId) ?? 0) + 1);
    }
    return counts;
  }, [bindings]);

  const hasDuplicates = useMemo(() => [...selectedCounts.values()].some((c) => c > 1), [selectedCounts]);

  const selectedPairs = useMemo(() => {
    const entryMap = new Map(entries.map((e) => [e.key, e]));
    return Object.entries(bindings)
      .map(([entryKey, accountId]) => ({ entry: entryMap.get(entryKey), accountId }))
      .filter((item): item is { entry: ParsedQrAccount; accountId: number } => Boolean(item.entry?.otpauthUri && accountById.has(item.accountId)));
  }, [bindings, entries, accountById]);

  const selectOptions = useMemo(
    () =>
      accounts.map((a) => {
        const showName = Boolean(a.name && a.name.toLowerCase() !== a.email.toLowerCase());
        return {
          value: a.id,
          label: `${a.email}${showName ? ` (${a.name})` : ''}`,
          email: a.email,
          name: a.name,
          showName,
          hasTotp: Boolean(a.hasTotp),
        };
      }),
    [accounts],
  );

  const confirmBind = async () => {
    if (!selectedPairs.length || hasDuplicates || saving) return;
    setSaving(true);
    setError(null);
    let okCount = 0;
    const failedKeys = new Set<string>();
    const failedMsgs: string[] = [];

    for (const { entry, accountId } of selectedPairs) {
      try {
        await api(`/api/admin/accounts/${accountId}`, {
          method: 'PATCH',
          body: { totpSecret: entry.otpauthUri },
        });
        okCount++;
      } catch (err) {
        failedKeys.add(entry.key);
        failedMsgs.push(err instanceof Error ? err.message : String(err));
      }
    }

    await Promise.all([
      qc.invalidateQueries({ queryKey: ['accounts'] }),
      qc.invalidateQueries({ queryKey: ['admin-accounts'] }),
      qc.invalidateQueries({ queryKey: ['account-vault'] }),
    ]);

    setSaving(false);
    if (failedKeys.size === 0) {
      message.success(t.accounts.qrImport.boundSuccess(okCount));
      onClose();
      return;
    }

    // 仅保留失败项的选中状态，方便用户直接重试
    setBindings((prev) => {
      const next: Record<string, number> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (failedKeys.has(k)) next[k] = v;
      }
      return next;
    });
    const summary = t.accounts.qrImport.boundPartial(okCount, failedKeys.size);
    setError(failedMsgs.length ? `${summary}（${failedMsgs[0]}）` : summary);
    message.warning(summary);
  };

  return (
    <Modal
      open={open}
      title={
        <Space size={8}>
          <QrcodeOutlined />
          <span>{t.accounts.qrImport.title}</span>
        </Space>
      }
      onCancel={onClose}
      width={760}
      destroyOnHidden
      styles={{
        body: {
          maxHeight: isMobile ? 'calc(100dvh - 210px - var(--sat) - var(--sab))' : 'calc(100dvh - 220px)',
          overflowY: 'auto',
        },
      }}
      footer={
        <Flex justify="space-between" align="center" gap={8} wrap>
          <div>
            {entries.length > 0 && (
              <Button icon={<ClearOutlined />} onClick={clearAll} disabled={saving}>
                {t.accounts.qrImport.clearList}
              </Button>
            )}
          </div>
          <Space wrap>
            <Button onClick={onClose} disabled={saving}>
              {t.common.cancel}
            </Button>
            <Button
              type="primary"
              icon={<CheckOutlined />}
              loading={saving}
              disabled={selectedPairs.length === 0 || hasDuplicates || scanning}
              onClick={() => void confirmBind()}
            >
              {t.accounts.qrImport.bindConfirm(selectedPairs.length)}
            </Button>
          </Space>
        </Flex>
      }
    >
      <Alert type="info" showIcon title={t.accounts.qrImport.privacyNotice} style={{ marginBottom: 14 }} />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        style={{
          border: `1.5px dashed ${dragOver ? '#1677ff' : '#d1d5db'}`,
          borderRadius: 12,
          padding: isMobile ? '16px 12px' : '20px 16px',
          background: dragOver ? '#eff6ff' : '#fafafa',
          textAlign: 'center',
          marginBottom: 12,
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={onFileChange}
        />
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          <Button type="primary" size="large" icon={<UploadOutlined />} loading={scanning} onClick={() => fileInputRef.current?.click()}>
            {t.accounts.qrImport.uploadBtn}
          </Button>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t.accounts.qrImport.dropHint}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t.accounts.qrImport.multiHint}
          </Typography.Text>
        </Space>
      </div>

      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: showPaste ? 8 : 12 }}>
        <Button type="link" size="small" style={{ paddingInline: 0 }} onClick={() => setShowPaste((v) => !v)}>
          {showPaste ? t.accounts.qrImport.pasteHide : t.accounts.qrImport.pasteToggle}
        </Button>
        {entries.length > 0 && (
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t.accounts.qrImport.decodedCount(entries.length)}
          </Typography.Text>
        )}
      </Flex>

      {showPaste && (
        <Flex gap={8} style={{ marginBottom: 12 }} vertical={isMobile}>
          <Input.TextArea
            rows={2}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={t.accounts.qrImport.pastePlaceholder}
            autoComplete="off"
          />
          <Button onClick={onParsePasteText} disabled={!pasteText.trim()}>
            {t.accounts.qrImport.parseUri}
          </Button>
        </Flex>
      )}

      {batchInfo && batchInfo.batchSize > 1 && (
        <Alert
          type="warning"
          showIcon
          title={t.accounts.qrImport.batchInfo(batchInfo.seenIndices.join(', '), batchInfo.batchSize)}
          style={{ marginBottom: 12 }}
        />
      )}

      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} closable onClose={() => setError(null)} />}

      {scanning && entries.length === 0 ? (
        <Flex justify="center" style={{ padding: 28 }}>
          <Spin />
        </Flex>
      ) : entries.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.accounts.qrImport.emptyHint} style={{ marginBlock: 20 }} />
      ) : (
        <Flex vertical gap={10}>
          {entries.map((entry) => {
            const unsupported = Boolean(entry.unsupportedReason || !entry.otpauthUri);
            const preview = !unsupported
              ? computePreviewTotp({ secret: entry.secret, digits: entry.digits, period: entry.period, algorithm: entry.algorithm }, nowMs)
              : null;
            const selectedAccountId = bindings[entry.key];
            const selectedAccount = selectedAccountId ? accountById.get(selectedAccountId) : undefined;
            const isDup = selectedAccountId ? (selectedCounts.get(selectedAccountId) ?? 0) > 1 : false;

            return (
              <div
                key={entry.key}
                style={{
                  border: `1px solid ${isDup ? '#ff4d4f' : '#e5e7eb'}`,
                  borderRadius: 10,
                  padding: '12px 14px',
                  background: unsupported ? '#f9fafb' : '#ffffff',
                  display: 'flex',
                  flexDirection: isMobile ? 'column' : 'row',
                  alignItems: isMobile ? 'stretch' : 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Flex align="center" gap={6} wrap>
                    {entry.issuer && (
                      <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                        {entry.issuer}
                      </Tag>
                    )}
                    <Typography.Text strong style={{ wordBreak: 'break-all' }}>
                      {entry.displayName || entry.name}
                    </Typography.Text>
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{t.accounts.qrImport.digitsLabel(entry.digits)}</Tag>
                    {entry.algorithm !== 'SHA1' && (
                      <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{entry.algorithm}</Tag>
                    )}
                  </Flex>

                  <Flex align="center" gap={8} wrap style={{ marginTop: 6 }}>
                    {unsupported ? (
                      <Tag color="error" style={{ marginInlineEnd: 0 }}>
                        {entry.unsupportedReason}
                      </Tag>
                    ) : preview ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: preview.remainingSec <= 5 ? '#fffbeb' : '#f0f7ff',
                          border: `1px solid ${preview.remainingSec <= 5 ? '#fcd34d' : '#dbeafe'}`,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                          fontSize: 14,
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums',
                          color: '#111827',
                        }}
                      >
                        <span>{formatCode(preview.code)}</span>
                        <span style={{ fontSize: 12, fontWeight: 600, color: preview.remainingSec <= 5 ? '#d97706' : '#2563eb' }}>
                          {preview.remainingSec}s
                        </span>
                      </span>
                    ) : (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {t.accounts.qrImport.sha512Note}
                      </Typography.Text>
                    )}
                  </Flex>
                </div>

                <div style={{ flex: 'none', width: isMobile ? '100%' : 268 }}>
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    disabled={unsupported}
                    placeholder={t.accounts.qrImport.bindPlaceholder}
                    status={isDup ? 'error' : undefined}
                    value={selectedAccountId}
                    style={{ width: '100%' }}
                    options={selectOptions}
                    optionRender={(opt) => (
                      <Flex align="center" justify="space-between" gap={8}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{opt.data.label}</span>
                        {opt.data.hasTotp && (
                          <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11, flex: 'none' }}>
                            2FA
                          </Tag>
                        )}
                      </Flex>
                    )}
                    onChange={(val) => {
                      setBindings((prev) => {
                        const next = { ...prev };
                        if (val === undefined || val === null) delete next[entry.key];
                        else next[entry.key] = val;
                        return next;
                      });
                    }}
                  />
                  {isDup && (
                    <Typography.Text type="danger" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
                      {t.accounts.qrImport.duplicateError}
                    </Typography.Text>
                  )}
                  {!isDup && selectedAccount?.hasTotp && (
                    <Typography.Text type="warning" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
                      <ExclamationCircleOutlined style={{ marginInlineEnd: 4 }} />
                      {t.accounts.qrImport.overwriteWarning}
                    </Typography.Text>
                  )}
                </div>
              </div>
            );
          })}
        </Flex>
      )}
    </Modal>
  );
}
