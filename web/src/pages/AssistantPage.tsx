import {
  BulbOutlined,
  CheckSquareOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  MailOutlined,
  MenuOutlined,
  MoreOutlined,
  PlusOutlined,
  RedoOutlined,
  SendOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import XMarkdown from '@ant-design/x-markdown';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Button, Checkbox, Dropdown, Input, Select, Spin, Tooltip } from 'antd';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, type AiEffort, type AiProvider } from '../api';
import { AnswerError, MessageSources, STOPPED, ThinkingBlock, ToolChain, UsageMeta, citedIds, fetchMessage, messageQueryKey, suggestions } from '../components/AssistantParts';
import { ChoiceModal } from '../components/assistant/ChoiceModal';
import { MARKDOWN_COMPONENTS, withCitations } from '../components/assistant/markdown';
import type { Msg } from '../components/assistant/types';
import { readDraft, readLocal, useAgentChat, writeDraft, writeLocal, type SendOptions } from '../components/assistant/useAgentChat';
import { useSlashCommands } from '../components/assistant/useSlashCommands';
import { useSmoothText } from '../components/assistant/useSmoothText';
import { t, useLocale } from '../i18n';
import { parseSlashCommand } from '../lib/assistantCommands';
import { matchPresets, type MatchablePreset } from '../lib/assistantPresets';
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
  anthropic: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['off', 'low', 'medium', 'high'],
  'openai-responses': ['off', 'low', 'medium', 'high'],
};

type Preset = MatchablePreset & { icon: ReactNode };

function formatConvTime(iso: string, zh: boolean) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: '2-digit', day: '2-digit' });
}

/** 回答正文：按帧平滑打字，结束前带打字光标，Markdown 随内容逐段解析 */
function AgentMarkdown({ content, active }: { content: string; active: boolean }) {
  const shown = useSmoothText(content, active);
  const live = active || shown < content.length;
  const streaming = useMemo(
    () => (live ? { hasNextChunk: true, incompleteMarkdown: 'complete' as const, tail: true, incremental: true } : false),
    [live],
  );
  return (
    <XMarkdown
      className="md assistant-md agent-md"
      content={withCitations(content.slice(0, shown), live)}
      streaming={streaming}
      components={MARKDOWN_COMPONENTS}
      escapeRawHtml
    />
  );
}

/** 站内 AI 助手：完整的网页 Agent 聊天页（流式输出、工具调用、输出缓存、编辑重发/编辑回复、输入框灰色预设补全） */
export function AssistantPage() {
  const { message, modal } = App.useApp();
  const locale = useLocale();
  const zh = locale === 'zh-CN';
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
    followUps,
    ghostReady,
    send,
    stop,
    regenerate,
    editReply,
    switchTo,
    newChat,
    renameConversation,
    deleteConversation,
    deleteConversations,
  } = useAgentChat();

  const me = qc.getQueryData<{ user?: { username?: string } | null }>(['auth'])?.user;
  const username = me?.username ?? '';

  const [input, setInput] = useState('');
  const [sideOpen, setSideOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<{ index: number; text: string } | null>(null);
  const [editingReply, setEditingReply] = useState<{ index: number; text: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [cycle, setCycle] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allSelected = conversations.length > 0 && selected.length >= conversations.length;
  const toggleSelect = (id: number) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleSelectAll = () => {
    setSelected(allSelected ? [] : conversations.map((c) => c.id));
  };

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
  const notify = (kind: 'success' | 'error', text: string) => {
    if (kind === 'error') message.error(text);
    else message.success(text);
  };
  const slash = useSlashCommands({
    opts,
    modelValue,
    effortValue,
    provider,
    setPick: (v) => choose(MODEL_KEY, v, setPick),
    setEffort: (v) => choose(EFFORT_KEY, v, setEffort),
    notify,
  });
  const modelOpts = (): SendOptions => ({
    ...(picked ? { channelId: picked.id, model: pickModel } : {}),
    ...(effortValue ? { effort: effortValue as AiEffort } : {}),
  });

  // 默认模型像是翻译模型时提醒去设置里换一个支持工具调用的聊天模型
  const defaultModel = opts?.default.model ?? '';
  const needBetterModel = !!opts && !picked && /hunyuan-mt|translate/i.test(defaultModel);

  // 预设就是平台自带的快捷问题（与旧版助手一致）
  const presets: Preset[] = useMemo(
    () =>
      suggestions().map((s) => ({
        key: s.key,
        icon: s.icon,
        title: s.title,
        desc: s.desc,
        prompt: s.prompt,
        keywords: [s.title, s.desc, ...s.prompt.split(/[，,。？?！!、：:\s]+/).filter(Boolean)],
      })),
    [locale],
  );

  // /model、/think 指令也参与灰色补全：输入 / 时直接提示
  const commandPresets: Preset[] = useMemo(
    () => [
      {
        key: 'cmd-model',
        icon: <ThunderboltOutlined />,
        title: t.assistant.commands.cmdModel,
        desc: t.assistant.commands.cmdModelHint,
        prompt: '/model ',
        keywords: ['/model', 'model', '模型', '切换模型'],
      },
      {
        key: 'cmd-think',
        icon: <BulbOutlined />,
        title: t.assistant.commands.cmdThink,
        desc: t.assistant.commands.cmdThinkHint,
        prompt: '/think ',
        keywords: ['/think', 'think', 'effort', '思考', '思考强度'],
      },
    ],
    [locale],
  );

  // 输入框灰色补全：优先用每次回答后根据回复内容生成的追问建议，平台预设作为补充和兜底
  const ghostPool = useMemo<Preset[]>(() => {
    const dynamic: Preset[] = followUps.map((q, i) => ({
      key: `followup-${i}`,
      icon: null,
      title: q,
      desc: '',
      prompt: q,
      keywords: [q, ...q.split(/[，,。？?！!、：:\s]+/).filter(Boolean)],
    }));
    return [...dynamic, ...commandPresets, ...presets];
  }, [followUps, commandPresets, presets]);
  const trimmedInput = input.trim();
  const matches = useMemo(() => {
    if (!trimmedInput || trimmedInput === '/') return ghostPool;
    if (trimmedInput.startsWith('/')) return matchPresets(ghostPool, trimmedInput.slice(1));
    return matchPresets(ghostPool, trimmedInput);
  }, [ghostPool, trimmedInput]);
  const ghostPreset = matches.length ? matches[cycle % matches.length] : undefined;
  // 输出过程中不显示灰色补全；等本轮回答输出结束且新的追问建议准备好后再显示
  const canGhost = !busy && !loading && ghostReady;
  const ghost = useMemo(() => {
    if (!canGhost || !ghostPreset) return '';
    if (!trimmedInput) return ghostPreset.prompt;
    // 指令（/model、/think）：直接补全指令名本身
    if (ghostPreset.prompt.startsWith('/')) {
      return ghostPreset.prompt.toLowerCase().startsWith(trimmedInput.toLowerCase())
        ? ghostPreset.prompt.slice(trimmedInput.length)
        : ` · ${ghostPreset.prompt.trim()}`;
    }
    const q = trimmedInput.startsWith('/') ? trimmedInput.slice(1).trim() : trimmedInput;
    if (!q) return ghostPreset.prompt;
    if (ghostPreset.prompt.toLowerCase().startsWith(q.toLowerCase())) return ghostPreset.prompt.slice(q.length);
    return ` · ${ghostPreset.prompt}`;
  }, [canGhost, ghostPreset, trimmedInput]);
  useEffect(() => {
    setCycle(0);
  }, [input]);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const acceptGhost = (prompt: string) => {
    setInput(prompt);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(prompt.length, prompt.length);
    });
  };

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
    // /model、/think 是本地指令，不发给模型
    const command = parseSlashCommand(text);
    if (command) {
      slash.runCommand(command);
      return;
    }
    void send(text, modelOpts());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (ghost && matches.length > 1 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setCycle((c) => (e.key === 'ArrowDown' ? (c + 1) % matches.length : (c + matches.length - 1) % matches.length));
      return;
    }
    if (e.key === 'Tab' && ghostPreset && ghost) {
      e.preventDefault();
      acceptGhost(ghostPreset.prompt);
      return;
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

  const confirmBatchDelete = () => {
    if (!selected.length) return;
    const ids = [...selected];
    modal.confirm({
      title: zh ? `删除这 ${ids.length} 个对话？` : `Delete ${ids.length} conversations?`,
      content: zh ? '删除后无法恢复' : 'This cannot be undone',
      okText: zh ? '删除' : 'Delete',
      okButtonProps: { danger: true },
      cancelText: zh ? '取消' : 'Cancel',
      onOk: async () => {
        try {
          await deleteConversations(ids);
          setSelected([]);
          setSelecting(false);
        } catch (err) {
          message.error(err instanceof Error ? err.message : String(err));
          throw err;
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
        <div className="agent-ai-main">
          {m.thinking && <ThinkingBlock text={m.thinking} ms={m.thinkingMs} active={thinkingActive} />}
          {steps.length > 0 && <ToolChain steps={steps} active={streaming} autoExpand onOpenDrafts={() => navigate('/')} />}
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
            <AgentMarkdown content={m.content} active={streaming} />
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
                  <span className="agent-badge is-cache" title={zh ? '输出缓存' : 'Output cache'}>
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
        <MailOutlined />
      </div>
      <h1 className="agent-welcome-title">{username ? `${greeting()}，${username}` : greeting()}</h1>
      {needBetterModel && (
        <div className="agent-model-warn">
          <BulbOutlined />
          <span>{zh ? '当前默认模型不支持工具调用' : 'The default model does not support tool calls'}</span>
          <Link to="/settings/ai">{zh ? '去设置' : 'Settings'}</Link>
        </div>
      )}
      <div className="agent-cards">
        {presets.map((p) => (
          <button key={p.key} type="button" className="agent-card" title={p.prompt} onClick={() => void send(p.prompt, modelOpts())}>
            <span className="agent-card-icon">{p.icon}</span>
            <span className="agent-card-text">
              <b>{p.title}</b>
              <em>{p.desc}</em>
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="agent-page">
      <aside className={`agent-side${sideOpen ? ' is-open' : ''}`} aria-label={zh ? '会话列表' : 'Conversations'}>
        <div className="agent-side-head">
          <span className="agent-side-title">
            <span className="agent-brand-logo" aria-hidden="true">
              <MailOutlined />
            </span>
            {t.assistant.title}
          </span>
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => { newChat(); setSideOpen(false); }}>
            {t.assistant.newChat}
          </Button>
        </div>
        <div className={`agent-side-tools${selecting ? ' is-selecting' : ''}`}>
          {selecting ? (
            <>
              <Checkbox
                checked={allSelected}
                indeterminate={selected.length > 0 && !allSelected}
                onChange={toggleSelectAll}
              >
                {zh ? '全选' : 'Select all'}
              </Checkbox>
              <Button type="text" size="small" onClick={() => { setSelecting(false); setSelected([]); }}>
                {zh ? '取消' : 'Cancel'}
              </Button>
            </>
          ) : conversations.length > 0 ? (
            <Button type="text" size="small" icon={<CheckSquareOutlined />} onClick={() => setSelecting(true)}>
              {zh ? '多选' : 'Select'}
            </Button>
          ) : null}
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
              <div
                key={c.id}
                data-conv-id={c.id}
                className={`agent-conv${c.id === activeId ? ' is-active' : ''}${selecting ? ' is-selecting' : ''}${selectedSet.has(c.id) ? ' is-checked' : ''}`}
                onClick={selecting ? () => toggleSelect(c.id) : undefined}
              >
                {selecting && (
                  <Checkbox
                    className="agent-conv-check"
                    checked={selectedSet.has(c.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleSelect(c.id)}
                    aria-label={c.title}
                  />
                )}
                <button
                  type="button"
                  className="agent-conv-main"
                  onClick={() => {
                    if (selecting) return;
                    switchTo(c.id);
                    setSideOpen(false);
                  }}
                  title={c.title}
                >
                  <span className="agent-conv-title">{c.title}</span>
                  <span className="agent-conv-time">{formatConvTime(c.updatedAt, zh)}</span>
                </button>
                {!selecting && (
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
                )}
              </div>
            ))
          )}
        </div>
        {selecting && (
          <div className="agent-side-foot">
            <Button
              type="primary"
              danger
              size="small"
              block
              icon={<DeleteOutlined />}
              disabled={selected.length === 0}
              onClick={confirmBatchDelete}
            >
              {selected.length ? (zh ? `删除 ${selected.length} 项` : `Delete ${selected.length}`) : zh ? '删除' : 'Delete'}
            </Button>
          </div>
        )}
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
              style={{ width: 'auto', minWidth: 0 }}
              aria-label={t.assistant.model}
              options={[
                { value: '', label: t.assistant.defaultModelPlain },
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
                { value: '', label: t.assistant.effortDefault(null) },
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
          <div className="agent-input-box">
            <div className="agent-input-wrap">
              {ghost && (
                <div className="agent-input-ghost" aria-hidden="true">
                  <span className="agent-ghost-typed">{input}</span>
                  <span className="agent-ghost-text">{ghost}</span>
                </div>
              )}
              <textarea
                ref={taRef}
                className="agent-input"
                value={input}
                rows={1}
                placeholder={ghost ? '' : zh ? '问点什么…' : 'Ask anything…'}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                aria-label={zh ? '输入消息' : 'Message'}
              />
            </div>
            <div className="agent-input-foot">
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

      <ChoiceModal
        open={!!slash.picker}
        title={slash.picker?.kind === 'model' ? t.assistant.commands.modelTitle : t.assistant.commands.thinkTitle}
        placeholder={slash.picker?.kind === 'model' ? t.assistant.commands.modelPlaceholder : ''}
        emptyText={t.assistant.commands.empty}
        initialQuery={slash.picker?.query ?? ''}
        items={slash.picker?.kind === 'model' ? slash.modelItems : slash.effortItems}
        onPick={(key) => {
          if (slash.picker?.kind === 'model') slash.applyModel(key);
          else slash.applyEffort(key);
        }}
        onClose={() => slash.setPicker(null)}
      />
    </div>
  );
}
