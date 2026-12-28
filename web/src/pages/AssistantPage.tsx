import {
  BarChartOutlined,
  BulbOutlined,
  CalendarOutlined,
  CopyOutlined,
  CreditCardOutlined,
  DeleteOutlined,
  EditOutlined,
  FileTextOutlined,
  InboxOutlined,
  MailOutlined,
  MenuOutlined,
  MessageOutlined,
  MoreOutlined,
  PlusOutlined,
  ReadOutlined,
  RedoOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  StarOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import XMarkdown from '@ant-design/x-markdown';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Button, Dropdown, Input, Select, Spin, Tooltip } from 'antd';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, type AiEffort, type AiProvider } from '../api';
import { AnswerError, MessageSources, STOPPED, ThinkingBlock, ToolChain, UsageMeta, citedIds, fetchMessage, messageQueryKey } from '../components/AssistantParts';
import { MARKDOWN_COMPONENTS, withCitations } from '../components/assistant/markdown';
import type { Msg } from '../components/assistant/types';
import { readDraft, readLocal, useAgentChat, writeDraft, writeLocal, type SendOptions } from '../components/assistant/useAgentChat';
import { t, useLocale } from '../i18n';
import { agentPresets, matchPresets, type AgentPreset, type PresetIconKey } from '../lib/assistantPresets';
import { copyText } from '../lib/clipboard';
import { greeting } from '../lib/format';
import '../styles/assistant-page.css';

const MODEL_KEY = 'damail.assistant.model';
const EFFORT_KEY = 'damail.assistant.effort';
const SEP = '\u0000';

type ModelOptions = {
  channels: Array<{ id: string; name: string; provider: AiProvider; models: string[] }>;
  default: { channelId: string | null; model: string; provider: AiProvider; effort: AiEffort | null };
};

// OpenAI 兼容 / Responses 接口的推理强度一般只认 low / medium / high
const EFFORTS: Record<AiProvider, AiEffort[]> = {
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['low', 'medium', 'high'],
  'openai-responses': ['low', 'medium', 'high'],
};

const PRESET_ICONS: Record<PresetIconKey, ReactNode> = {
  bills: <CreditCardOutlined />,
  reply: <MessageOutlined />,
  digest: <ReadOutlined />,
  draft: <EditOutlined />,
  stats: <BarChartOutlined />,
  unread: <MailOutlined />,
  code: <SafetyCertificateOutlined />,
  ship: <InboxOutlined />,
  important: <StarOutlined />,
  weekly: <CalendarOutlined />,
  invoice: <FileTextOutlined />,
  clean: <DeleteOutlined />,
};

function formatConvTime(iso: string, zh: boolean) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: '2-digit', day: '2-digit' });
}

/** 站内 AI 助手：完整的网页 Agent 聊天页（流式输出、工具调用、输出缓存、编辑重发/编辑回复、预设自动补全） */
export function AssistantPage() {
  const { message, modal } = App.useApp();
  const zh = useLocale() === 'zh-CN';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    conversations,
    listLoading,
    activeId,
    messages,
    loading,
    busy,
    streamingIndex,
    send,
    stop,
    regenerate,
    editReply,
    switchTo,
    newChat,
    renameConversation,
    deleteConversation,
  } = useAgentChat();

  const me = qc.getQueryData<{ user?: { username?: string; name?: string } | null }>(['auth'])?.user;
  const username = me?.username ?? me?.name ?? '';

  const [input, setInput] = useState('');
  const [sideOpen, setSideOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<{ index: number; text: string } | null>(null);
  const [editingReply, setEditingReply] = useState<{ index: number; text: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(true);
  const [suggestIndex, setSuggestIndex] = useState(-1);
  const [copied, setCopied] = useState<string | null>(null);

  // 对话框里临时选的模型和思考强度，记在本地，下次打开沿用
  const [pick, setPick] = useState(() => readLocal(MODEL_KEY) ?? '');
  const [effort, setEffort] = useState(() => readLocal(EFFORT_KEY) ?? '');
  const modelOptions = useQuery({
    queryKey: ['assistant-models'],
    queryFn: () => api<ModelOptions>('/api/admin/assistant/models'),
    staleTime: 60_000,
  });
  const opts = modelOptions.data;
  const [pickChannel, pickModel] = pick.split(SEP);
  const picked = pick ? opts?.channels.find((c) => c.id === pickChannel && c.models.includes(pickModel ?? '')) : undefined;
  const modelValue = picked ? pick : '';
  const provider = picked?.provider ?? opts?.default.provider ?? 'anthropic';
  const effortValue = EFFORTS[provider].includes(effort as AiEffort) ? effort : '';
  const choose = (key: string, value: string, set: (v: string) => void) => {
    set(value);
    writeLocal(key, value || null);
  };
  const modelOpts = (): SendOptions => ({
    ...(picked ? { channelId: picked.id, model: pickModel } : {}),
    ...(effortValue ? { effort: effortValue as AiEffort } : {}),
  });

  // 默认模型像是翻译模型时提醒去设置里换一个支持工具调用的聊天模型
  const defaultModel = opts?.default.model ?? '';
  const defaultChannelName = opts?.channels.find((c) => c.id === opts?.default.channelId)?.name ?? '';
  const needBetterModel =
    !!opts && !picked && (/hunyuan-mt|translate/i.test(defaultModel) || /翻译|translate/i.test(defaultChannelName));

  const presets = useMemo(() => agentPresets(zh), [zh]);
  const matches = useMemo(() => matchPresets(presets, input), [presets, input]);
  const showSuggest = suggestOpen && matches.length > 0 && !busy && !editingUser;

  // 草稿：按会话分别保存；切换会话时恢复，刷新不丢
  const draftKey = activeId === null ? 'new' : String(activeId);
  const draftKeyRef = useRef(draftKey);
  useEffect(() => {
    const prev = draftKeyRef.current;
    draftKeyRef.current = draftKey;
    // 新对话刚创建（new → id）时不要把正在输入的内容清掉
    if (prev === 'new' && draftKey !== 'new') return;
    setInput(readDraft(draftKey));
    setEditingUser(null);
    setEditingReply(null);
  }, [draftKey]);
  useEffect(() => {
    const timer = window.setTimeout(() => writeDraft(draftKey, input), 200);
    return () => window.clearTimeout(timer);
  }, [draftKey, input]);

  // 自动滚到底部；用户往上翻时不打扰
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  useEffect(() => {
    stickRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeId]);
  useEffect(() => {
    if (!stickRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [input]);

  const submit = () => {
    const text = input.trim();
    if (!text || busy || loading) return;
    setInput('');
    writeDraft(draftKey, '');
    setSuggestOpen(false);
    setSuggestIndex(-1);
    void send(text, modelOpts());
  };

  const applyPreset = (p: AgentPreset) => {
    setInput(p.prompt);
    setSuggestOpen(false);
    setSuggestIndex(-1);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(p.prompt.length, p.prompt.length);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (showSuggest) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSuggestIndex((i) => (i + 1) % matches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSuggestIndex((i) => (i <= 0 ? matches.length - 1 : i - 1));
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const p = matches[suggestIndex >= 0 ? suggestIndex : 0];
        if (p) applyPreset(p);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggestOpen(false);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && suggestIndex >= 0) {
        e.preventDefault();
        const p = matches[suggestIndex];
        if (p) applyPreset(p);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const onCopy = async (text: string, key: string) => {
    const ok = await copyText(text);
    if (!ok) {
      message.error(zh ? '复制失败' : 'Copy failed');
      return;
    }
    setCopied(key);
    window.setTimeout(() => setCopied((k) => (k === key ? null : k)), 1500);
  };

  const openMessage = async (id: number) => {
    try {
      const m = await qc.fetchQuery({ queryKey: messageQueryKey(id), queryFn: () => fetchMessage(id), staleTime: Infinity });
      navigate(`/?message=${m.id}`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const saveReplyEdit = async (index: number) => {
    if (!editingReply) return;
    const text = editingReply.text.trim();
    if (!text) return;
    setSavingEdit(true);
    try {
      await editReply(index, text);
      setEditingReply(null);
      message.success(zh ? '已保存' : 'Saved');
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const startRename = (c: { id: number; title: string }) => {
    let value = c.title;
    modal.confirm({
      title: zh ? '重命名会话' : 'Rename conversation',
      icon: null,
      content: (
        <Input
          defaultValue={c.title}
          maxLength={60}
          autoFocus
          onChange={(e) => {
            value = e.target.value;
          }}
          aria-label={zh ? '会话标题' : 'Conversation title'}
        />
      ),
      okText: zh ? '保存' : 'Save',
      cancelText: zh ? '取消' : 'Cancel',
      onOk: async () => {
        const title = value.trim();
        if (!title || title === c.title) return;
        try {
          await renameConversation(c.id, title);
        } catch (err) {
          message.error(err instanceof Error ? err.message : String(err));
        }
      },
    });
  };

  const confirmDelete = (c: { id: number; title: string }) => {
    modal.confirm({
      title: zh ? '删除这个会话？' : 'Delete this conversation?',
      content: zh ? `「${c.title}」的所有消息都会删除，不能恢复。` : `All messages in "${c.title}" will be deleted. This can't be undone.`,
      okText: zh ? '删除' : 'Delete',
      okButtonProps: { danger: true },
      cancelText: zh ? '取消' : 'Cancel',
      onOk: async () => {
        try {
          await deleteConversation(c.id);
        } catch (err) {
          message.error(err instanceof Error ? err.message : String(err));
        }
      },
    });
  };

  const activeTitle = conversations.find((c) => c.id === activeId)?.title;

  const renderMessage = (m: Msg, i: number) => {
    if (m.role === 'user') {
      const editing = editingUser?.index === i;
      return (
        <div key={i} className="agent-msg is-user">
          {m.context && (
            <span className="agent-msg-context" title={m.context.subject}>
              <MailOutlined />
              <span>{m.context.subject}</span>
            </span>
          )}
          {editing ? (
            <div className="agent-user-edit">
              <textarea
                value={editingUser.text}
                onChange={(e) => setEditingUser({ index: i, text: e.target.value })}
                rows={Math.min(10, Math.max(2, editingUser.text.split('\n').length))}
                autoFocus
                aria-label={zh ? '编辑消息' : 'Edit message'}
              />
              <div className="agent-edit-actions">
                <Button size="small" onClick={() => setEditingUser(null)}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  loading={busy}
                  onClick={() => {
                    const text = editingUser.text.trim();
                    if (!text) return;
                    const target = editingUser;
                    setEditingUser(null);
                    void send(text, { ...modelOpts(), replaceFrom: target.index });
                  }}
                >
                  {zh ? '保存并重新发送' : 'Save & resend'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="agent-user-row">
              <div className="agent-bubble">{m.content}</div>
              {!busy && (
                <Tooltip title={zh ? '编辑并重新发送' : 'Edit and resend'}>
                  <button
                    type="button"
                    className="agent-msg-icon-btn agent-user-edit-btn"
                    aria-label={zh ? '编辑消息' : 'Edit message'}
                    onClick={() => setEditingUser({ index: i, text: m.content })}
                  >
                    <EditOutlined />
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>
      );
    }

    const streaming = streamingIndex === i;
    const steps = m.steps ?? [];
    const thinkingActive = streaming && !!m.thinking && !m.content && !steps.some((s) => s.status === 'running');
    const idle = streaming && !m.content && !m.thinking && !steps.length;
    const cited = !streaming && m.content ? citedIds(m.content) : [];
    const last = i === messages.length - 1;
    const editing = editingReply?.index === i;
    const key = `reply-${i}`;
    return (
      <div key={i} className="agent-msg is-ai">
        <div className="agent-ai-avatar" aria-hidden="true">
          <RobotOutlined />
        </div>
        <div className="agent-ai-main">
          {m.thinking && <ThinkingBlock text={m.thinking} ms={m.thinkingMs} active={thinkingActive} />}
          {steps.length > 0 && <ToolChain steps={steps} active={streaming} onOpenDrafts={() => navigate('/')} />}
          {idle && (
            <div className="agent-pending">
              <span className="assistant-dots">
                <i />
                <i />
                <i />
              </span>
              <span>{t.assistant.thinkingNow}</span>
            </div>
          )}
          {editing ? (
            <div className="agent-reply-edit">
              <textarea
                value={editingReply.text}
                onChange={(e) => setEditingReply({ index: i, text: e.target.value })}
                rows={Math.min(18, Math.max(6, editingReply.text.split('\n').length + 1))}
                autoFocus
                aria-label={zh ? '编辑回复' : 'Edit reply'}
              />
              <div className="agent-edit-actions">
                <Button size="small" onClick={() => setEditingReply(null)}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button size="small" type="primary" loading={savingEdit} onClick={() => void saveReplyEdit(i)}>
                  {zh ? '保存' : 'Save'}
                </Button>
              </div>
            </div>
          ) : m.content ? (
            <XMarkdown
              className="md assistant-md agent-md"
              content={withCitations(m.content, streaming)}
              streaming={streaming ? { hasNextChunk: true, incompleteMarkdown: 'complete', tail: true } : false}
              components={MARKDOWN_COMPONENTS}
              escapeRawHtml
            />
          ) : null}
          {cited.length > 0 && <MessageSources ids={cited} onOpen={(id) => void openMessage(id)} />}
          {m.error && m.error !== STOPPED && <AnswerError error={m.error} onRetry={!busy ? () => void regenerate(modelOpts()) : undefined} />}
          {m.error === STOPPED && <div className="agent-stopped">{t.assistant.stopped}</div>}
          {!streaming && (m.content || m.model || m.cached || m.edited) && (
            <div className="agent-msg-foot">
              <div className="agent-msg-actions">
                {m.content && (
                  <Tooltip title={copied === key ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}>
                    <button type="button" className="agent-msg-icon-btn" aria-label={zh ? '复制回答' : 'Copy reply'} onClick={() => void onCopy(m.content, key)}>
                      <CopyOutlined />
                    </button>
                  </Tooltip>
                )}
                {m.content && !busy && (
                  <Tooltip title={zh ? '编辑回复' : 'Edit reply'}>
                    <button
                      type="button"
                      className="agent-msg-icon-btn"
                      aria-label={zh ? '编辑回复' : 'Edit reply'}
                      onClick={() => setEditingReply({ index: i, text: m.content })}
                    >
                      <EditOutlined />
                    </button>
                  </Tooltip>
                )}
                {last && !busy && (
                  <Tooltip title={t.assistant.regenerate}>
                    <button
                      type="button"
                      className="agent-msg-icon-btn"
                      aria-label={t.assistant.regenerate}
                      onClick={() => void regenerate(modelOpts())}
                    >
                      <RedoOutlined />
                    </button>
                  </Tooltip>
                )}
                {m.cached && (
                  <span className="agent-badge is-cache" title={zh ? '相同问题命中输出缓存，没有重新调用模型' : 'Served from output cache'}>
                    <ThunderboltOutlined />
                    {zh ? '缓存命中' : 'Cached'}
                  </span>
                )}
                {m.edited && (
                  <span className="agent-badge">
                    <EditOutlined />
                    {zh ? '已编辑' : 'Edited'}
                  </span>
                )}
              </div>
              <UsageMeta model={m.model} channelName={m.channelName} usage={m.usage} />
            </div>
          )}
        </div>
      </div>
    );
  };

  const welcome = (
    <div className="agent-welcome">
      <div className="agent-welcome-icon" aria-hidden="true">
        <RobotOutlined />
      </div>
      <h1 className="agent-welcome-title">{username ? `${greeting()}，${username}` : greeting()}</h1>
      <p className="agent-welcome-desc">
        {zh ? '查邮件、做汇总、找账单，也能起草回复。支持流式输出、工具调用、编辑重发与预设自动补全。' : 'Search mail, summarize, find bills, or draft replies. Streaming, tools, editing and preset autocomplete included.'}
      </p>
      {needBetterModel && (
        <div className="agent-model-warn">
          <BulbOutlined />
          <span>
            {zh ? `当前助手默认使用「${defaultModel}」，可能不支持工具调用。` : `The default assistant model is "${defaultModel}", which may not support tool calls.`}
          </span>
          <Link to="/settings/ai">{zh ? '去设置聊天模型' : 'Choose a chat model'}</Link>
        </div>
      )}
      <div className="agent-cards">
        {presets.slice(0, 8).map((p) => (
          <button key={p.key} type="button" className="agent-card" title={p.prompt} onClick={() => void send(p.prompt, modelOpts())}>
            <span className="agent-card-icon">{PRESET_ICONS[p.icon]}</span>
            <span className="agent-card-text">
              <b>{p.title}</b>
              <em>{p.desc}</em>
            </span>
          </button>
        ))}
      </div>
      <div className="agent-feature-row">
        <span><ThunderboltOutlined />{zh ? '流式输出' : 'Streaming'}</span>
        <span><RedoOutlined />{zh ? '编辑重发 / 编辑回复' : 'Edit & resend'}</span>
        <span><CopyOutlined />{zh ? '输出缓存命中' : 'Output cache'}</span>
        <span><BulbOutlined />{zh ? '预设自动补全' : 'Preset autocomplete'}</span>
      </div>
    </div>
  );

  return (
    <div className="agent-page">
      <aside className={`agent-side${sideOpen ? ' is-open' : ''}`} aria-label={zh ? '会话列表' : 'Conversations'}>
        <div className="agent-side-head">
          <span className="agent-side-title">
            <RobotOutlined />
            {t.assistant.title}
          </span>
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => { newChat(); setSideOpen(false); }}>
            {t.assistant.newChat}
          </Button>
        </div>
        <div className="agent-side-list">
          {listLoading ? (
            <div className="agent-side-empty">
              <Spin size="small" />
            </div>
          ) : conversations.length === 0 ? (
            <div className="agent-side-empty">{t.assistant.noConversations}</div>
          ) : (
            conversations.map((c) => (
              <div key={c.id} className={`agent-conv${c.id === activeId ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="agent-conv-main"
                  onClick={() => {
                    switchTo(c.id);
                    setSideOpen(false);
                  }}
                  title={c.title}
                >
                  <span className="agent-conv-title">{c.title}</span>
                  <span className="agent-conv-time">{formatConvTime(c.updatedAt, zh)}</span>
                </button>
                <Dropdown
                  trigger={['click']}
                  menu={{
                    items: [
                      { key: 'rename', label: t.assistant.rename, icon: <EditOutlined /> },
                      { key: 'delete', label: zh ? '删除' : 'Delete', icon: <DeleteOutlined />, danger: true },
                    ],
                    onClick: ({ key }) => {
                      if (key === 'rename') startRename(c);
                      else confirmDelete(c);
                    },
                  }}
                >
                  <button type="button" className="agent-conv-more" aria-label={zh ? '会话操作' : 'Conversation actions'}>
                    <MoreOutlined />
                  </button>
                </Dropdown>
              </div>
            ))
          )}
        </div>
      </aside>
      {sideOpen && <div className="agent-side-mask" onClick={() => setSideOpen(false)} />}

      <section className="agent-main">
        <header className="agent-head">
          <button type="button" className="agent-side-toggle" aria-label={zh ? '会话列表' : 'Conversations'} onClick={() => setSideOpen((v) => !v)}>
            <MenuOutlined />
          </button>
          <div className="agent-head-title" title={activeTitle ?? t.assistant.newChat}>
            {activeTitle ?? t.assistant.newChat}
          </div>
          <div className="agent-head-actions">
            <Select
              variant="borderless"
              className={`agent-chip${modelValue ? ' is-on' : ''}`}
              prefix={<ThunderboltOutlined />}
              value={modelValue}
              onChange={(v: string) => choose(MODEL_KEY, v, setPick)}
              labelRender={({ value }) => (value ? String(value).split(SEP)[1] : opts?.default.model || t.assistant.defaultModelPlain)}
              popupMatchSelectWidth={false}
              style={{ width: 'auto', minWidth: 0, maxWidth: 220 }}
              aria-label={t.assistant.model}
              options={[
                { value: '', label: opts?.default.model ? t.assistant.defaultModel(opts.default.model) : t.assistant.defaultModelPlain },
                ...(opts?.channels
                  .filter((c) => c.models.length)
                  .map((c) => ({ label: c.name, title: c.name, options: c.models.map((m) => ({ value: `${c.id}${SEP}${m}`, label: m })) })) ?? []),
              ]}
            />
            <Select
              variant="borderless"
              className={`agent-chip${effortValue ? ' is-on' : ''}`}
              prefix={<BulbOutlined />}
              value={effortValue}
              onChange={(v: string) => choose(EFFORT_KEY, v, setEffort)}
              labelRender={({ value }) => t.assistant.effortChip(value ? t.assistant.effort[value as AiEffort] : null)}
              popupMatchSelectWidth={false}
              style={{ width: 'auto', minWidth: 0 }}
              aria-label={t.assistant.effortLabel}
              options={[
                { value: '', label: t.assistant.effortDefault(opts?.default.effort ? t.assistant.effort[opts.default.effort] : null) },
                ...EFFORTS[provider].map((v) => ({ value: v, label: t.assistant.effortValue(t.assistant.effort[v]) })),
              ]}
            />
            <Tooltip title={t.assistant.newChat}>
              <Button type="text" size="small" icon={<PlusOutlined />} aria-label={t.assistant.newChat} onClick={newChat} />
            </Tooltip>
          </div>
        </header>

        <div
          className="agent-scroll"
          ref={scrollRef}
          onScroll={() => {
            const el = scrollRef.current;
            if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
          }}
        >
          {loading ? (
            <div className="agent-loading">
              <Spin />
            </div>
          ) : messages.length === 0 ? (
            welcome
          ) : (
            <div className="agent-thread">{messages.map(renderMessage)}</div>
          )}
        </div>

        <div className="agent-composer-wrap">
          {showSuggest && (
            <div className="agent-suggest" role="listbox" aria-label={zh ? '预设自动补全' : 'Preset suggestions'}>
              <div className="agent-suggest-head">
                <span>{zh ? '预设问题' : 'Presets'}</span>
                <span>{zh ? 'Tab 补全 · ↑↓ 选择 · Esc 关闭' : 'Tab to fill · ↑↓ to pick · Esc to close'}</span>
              </div>
              {matches.map((p, idx) => (
                <button
                  key={p.key}
                  type="button"
                  role="option"
                  aria-selected={idx === suggestIndex}
                  className={`agent-suggest-item${idx === suggestIndex ? ' is-active' : ''}`}
                  onMouseEnter={() => setSuggestIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyPreset(p);
                  }}
                >
                  <span className="agent-suggest-icon">{PRESET_ICONS[p.icon]}</span>
                  <span className="agent-suggest-text">
                    <b>{p.title}</b>
                    <em>{p.desc}</em>
                  </span>
                  <span className="agent-suggest-fill">{zh ? '补全' : 'Fill'}</span>
                </button>
              ))}
            </div>
          )}
          <div className="agent-input-box">
            <textarea
              ref={taRef}
              className="agent-input"
              value={input}
              rows={1}
              placeholder={
                zh ? '问点什么… 输入关键词自动补全预设，/ 查看全部预设，Shift+Enter 换行' : 'Ask anything… type for preset suggestions, / for all presets, Shift+Enter for new line'
              }
              onChange={(e) => {
                setInput(e.target.value);
                setSuggestOpen(true);
                setSuggestIndex(-1);
              }}
              onKeyDown={onKeyDown}
              onFocus={() => setSuggestOpen(true)}
              aria-label={zh ? '输入消息' : 'Message'}
            />
            <div className="agent-input-foot">
              <div className="agent-input-chips">
                <button
                  type="button"
                  className="agent-quick-btn"
                  onClick={() => {
                    setInput('/');
                    setSuggestOpen(true);
                    setSuggestIndex(-1);
                    requestAnimationFrame(() => {
                      const el = taRef.current;
                      if (el) {
                        el.focus();
                        el.setSelectionRange(1, 1);
                      }
                    });
                  }}
                >
                  <ThunderboltOutlined />
                  {zh ? '预设' : 'Presets'}
                </button>
                <span className="agent-input-hint-inline">
                  {zh ? 'Enter 发送 · Shift+Enter 换行 · Tab 补全 · 对话与草稿自动缓存' : 'Enter to send · Shift+Enter new line · Tab to fill · chats & drafts cached'}
                </span>
              </div>
              <div className="agent-input-actions">
                {busy ? (
                  <Button danger icon={<StopOutlined />} onClick={stop}>
                    {zh ? '停止' : 'Stop'}
                  </Button>
                ) : (
                  <Button type="primary" icon={<SendOutlined />} disabled={!input.trim() || loading} onClick={submit}>
                    {zh ? '发送' : 'Send'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
