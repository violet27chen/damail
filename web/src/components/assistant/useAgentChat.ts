import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fetchWithBudget } from '../../api';
import { getLocale, t } from '../../i18n';
import type { ChatInput, ConversationDetail, ConversationSummary, Msg, ServerEvent } from './types';

const ACTIVE_KEY = 'damail.assistant.active';
const CACHE_PREFIX = 'damail.assistant.cache.v2.';
const DRAFT_PREFIX = 'damail.assistant.draft.v1.';
const FOLLOWUP_PREFIX = 'damail.assistant.followup.v1.';
const MAX_CACHED = 80;

function readFollowUps(id: number | string): string[] {
  try {
    const raw = localStorage.getItem(FOLLOWUP_PREFIX + String(id));
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 3) : [];
  } catch {
    return [];
  }
}

export function readLocal(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 只用来记界面状态，存不下不影响使用
  }
}

/** 会话消息的本地输出缓存：刷新页面 / 重新进入会话先秒开上次的内容，再后台拉最新 */
function readCache(id: number): Msg[] | null {
  const raw = readLocal(CACHE_PREFIX + id);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { messages?: Msg[] };
    return Array.isArray(parsed.messages) && parsed.messages.length ? parsed.messages : null;
  } catch {
    return null;
  }
}

function writeCache(id: number, messages: Msg[]) {
  const trimmed = messages.slice(-MAX_CACHED);
  const payload = JSON.stringify({ at: Date.now(), messages: trimmed });
  try {
    localStorage.setItem(CACHE_PREFIX + id, payload);
  } catch {
    // 容量不够时清掉其它会话的缓存再试一次
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(CACHE_PREFIX) && k !== CACHE_PREFIX + id) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(CACHE_PREFIX + id, payload);
    } catch {
      // 存不下就算了，不影响聊天
    }
  }
}

export function removeCache(id: number) {
  writeLocal(CACHE_PREFIX + id, null);
}

/** 输入框草稿：按会话分别保存，切会话 / 刷新不丢 */
export const readDraft = (key: string) => readLocal(DRAFT_PREFIX + key) ?? '';
export const writeDraft = (key: string, value: string) => writeLocal(DRAFT_PREFIX + key, value || null);

export type SendOptions = Pick<ChatInput, 'channelId' | 'model' | 'effort' | 'context' | 'nocache'> & {
  /** 编辑用户消息后重发：从这条用户消息开始替换 */
  replaceFrom?: number;
  /** 重新生成最后一条回答 */
  regenerate?: boolean;
};

export function useAgentChat() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(() => Number(readLocal(ACTIVE_KEY)) || null);
  const [messages, setMessages] = useState<Msg[]>(() => {
    const id = Number(readLocal(ACTIVE_KEY)) || null;
    return id ? (readCache(id) ?? []) : [];
  });
  const [loading, setLoading] = useState(() => {
    const id = Number(readLocal(ACTIVE_KEY)) || null;
    return !!id && !readCache(id);
  });
  const [busy, setBusy] = useState(false);
  const [streamingIndex, setStreamingIndex] = useState<number | null>(null);
  const [followUps, setFollowUps] = useState<string[]>(() => {
    const id = Number(readLocal(ACTIVE_KEY)) || null;
    return id ? readFollowUps(id) : [];
  });
  const followupSeq = useRef(0);
  const [ghostReady, setGhostReady] = useState(true);

  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const cacheTimers = useRef(new Map<number, number>());

  const refreshList = useCallback(async () => {
    try {
      const res = await api<{ items: ConversationSummary[] }>('/api/admin/assistant/conversations');
      setConversations(res.items);
    } catch {
      // 列表刷新失败不打断当前对话
    } finally {
      setListLoading(false);
    }
  }, []);
  const refreshRef = useRef(refreshList);
  refreshRef.current = refreshList;

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  // 切换会话：先显示本地缓存，再后台拉服务端最新内容
  useEffect(() => {
    if (activeId === null) {
      messagesRef.current = [];
      setMessages([]);
      setLoading(false);
      return;
    }
    if (busyRef.current) return;
    let cancelled = false;
    const cached = readCache(activeId);
    if (cached) {
      messagesRef.current = cached;
      setMessages(cached);
      setLoading(false);
    } else {
      messagesRef.current = [];
      setMessages([]);
      setLoading(true);
    }
    api<ConversationDetail>(`/api/admin/assistant/conversations/${activeId}`)
      .then((c) => {
        if (cancelled || activeRef.current !== activeId || busyRef.current) return;
        messagesRef.current = c.messages;
        setMessages(c.messages);
        writeCache(activeId, c.messages);
        setLoading(false);
        setConversations((prev) => prev.map((x) => (x.id === activeId ? { ...x, title: c.title } : x)));
      })
      .catch(() => {
        if (cancelled || activeRef.current !== activeId) return;
        setLoading(false);
        if (!cached) {
          // 会话可能已经在别处删除了，回到新对话
          activeRef.current = null;
          setActiveId(null);
          writeLocal(ACTIVE_KEY, null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  const scheduleCache = useCallback((id: number, msgs: Msg[], delay: number) => {
    const prev = cacheTimers.current.get(id);
    if (prev) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      cacheTimers.current.delete(id);
      writeCache(id, msgs);
    }, delay);
    cacheTimers.current.set(id, timer);
  }, []);

  const switchTo = useCallback((id: number | null) => {
    followupSeq.current += 1;
    setFollowUps(id !== null ? readFollowUps(id) : []);
    setGhostReady(true);
    if (id !== null && id === activeRef.current) return;
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = null;
    busyRef.current = false;
    setBusy(false);
    setStreamingIndex(null);
    activeRef.current = id;
    setActiveId(id);
    writeLocal(ACTIVE_KEY, id ? String(id) : null);
  }, []);

  const newChat = useCallback(() => {
    switchTo(null);
  }, [switchTo]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (text: string, opts: SendOptions = {}): Promise<boolean> => {
      if (busyRef.current) return false;
      const content = text.trim();
      if (!opts.regenerate && !content) return false;
      const cur = messagesRef.current;
      const convAtStart = activeRef.current;

      let base: Msg[];
      let payload: ChatInput;
      if (opts.regenerate) {
        if (convAtStart === null) return false;
        let idx = -1;
        for (let i = cur.length - 1; i >= 0; i--) {
          if (cur[i]!.role === 'user') {
            idx = i;
            break;
          }
        }
        if (idx < 0) return false;
        base = cur.slice(0, idx + 1);
        payload = { conversationId: convAtStart, regenerate: true, ...opts };
      } else if (opts.replaceFrom !== undefined) {
        if (convAtStart === null) return false;
        const old = cur[opts.replaceFrom];
        base = [
          ...cur.slice(0, opts.replaceFrom),
          { role: 'user', content, ...(old?.context ? { context: old.context } : {}) },
        ];
        payload = {
          conversationId: convAtStart,
          content,
          replaceFrom: opts.replaceFrom,
          ...(old?.context ? { context: old.context } : {}),
          ...opts,
        };
      } else {
        base = [...cur, { role: 'user', content }];
        payload = { conversationId: convAtStart ?? undefined, content, ...opts };
      }

      const optimistic: Msg = { role: 'assistant', content: '', steps: [] };
      let acc: Msg = optimistic;
      let convId: number | null = convAtStart;
      let thinkStart: number | null = null;
      let failure: string | null = null;
      const questionText = opts.regenerate
        ? (cur.filter((m) => m.role === 'user').slice(-1)[0]?.content ?? '')
        : content;
      const seq = ++followupSeq.current;
      setGhostReady(false);

      const initial = [...base, optimistic];
      messagesRef.current = initial;
      setMessages(initial);
      busyRef.current = true;
      setBusy(true);
      setStreamingIndex(initial.length - 1);
      if (convAtStart !== null) scheduleCache(convAtStart, initial, 0);

      const ac = new AbortController();
      abortRef.current = ac;

      const push = () => {
        if (convId === null || activeRef.current === convId) {
          const next = [...base, acc];
          messagesRef.current = next;
          setMessages(next);
        }
        if (convId !== null) scheduleCache(convId, [...base, acc], 250);
      };

      const apply = (e: ServerEvent) => {
        const now = Date.now();
        if (e.type === 'thinking') {
          acc = { ...acc, thinking: (acc.thinking ?? '') + e.delta };
          thinkStart ??= now;
          return;
        }
        if (thinkStart !== null) {
          acc = { ...acc, thinkingMs: (acc.thinkingMs ?? 0) + (now - thinkStart) };
          thinkStart = null;
        }
        switch (e.type) {
          case 'conversation':
            if (convId === null) {
              convId = e.id;
              activeRef.current = e.id;
              setActiveId(e.id);
              writeLocal(ACTIVE_KEY, String(e.id));
              void refreshRef.current();
            }
            break;
          case 'title':
            setConversations((prev) => prev.map((c) => (c.id === e.id ? { ...c, title: e.title } : c)));
            break;
          case 'model':
            acc = { ...acc, model: e.model, channelName: e.channelName };
            break;
          case 'text':
            acc = { ...acc, content: acc.content + e.delta };
            break;
          case 'tool':
            acc = { ...acc, steps: [...(acc.steps ?? []), { id: e.id, label: e.label, status: 'running' }] };
            break;
          case 'tool_done':
            acc = {
              ...acc,
              steps: (acc.steps ?? []).map((s) =>
                s.id === e.id ? { ...s, status: e.ok ? 'ok' : 'error', summary: e.summary, draftId: e.draftId } : s,
              ),
            };
            break;
          case 'usage': {
            const { type: _type, ...usage } = e;
            acc = { ...acc, usage };
            break;
          }
          case 'cache':
            if (e.hit) acc = { ...acc, cached: true };
            break;
          case 'error':
            acc = { ...acc, error: e.message };
            break;
          default:
            break;
        }
      };

      try {
        const res = await fetchWithBudget('/api/admin/assistant/chat', {
          method: 'POST',
          headers: { 'x-damail': '1', 'x-damail-locale': getLocale(), 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          credentials: 'same-origin',
          signal: ac.signal,
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? t.common.requestFailed(res.status));
        }
        if (!res.body) throw new Error(t.common.requestFailed(res.status));
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let sep = buf.indexOf('\n\n');
          while (sep >= 0) {
            const chunk = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            for (const line of chunk.split('\n')) {
              const trimmed = line.trimEnd();
              if (!trimmed.startsWith('data:')) continue;
              const raw = trimmed.slice(5).trim();
              if (!raw) continue;
              try {
                apply(JSON.parse(raw) as ServerEvent);
              } catch {
                // 忽略格式不对的块
              }
            }
            push();
            sep = buf.indexOf('\n\n');
          }
        }
      } catch (err) {
        const aborted = ac.signal.aborted || (err as { name?: string } | null)?.name === 'AbortError';
        if (!aborted) failure = err instanceof Error ? err.message : String(err);
      }

      if (thinkStart !== null) {
        acc = { ...acc, thinkingMs: (acc.thinkingMs ?? 0) + (Date.now() - thinkStart) };
        thinkStart = null;
      }
      acc = {
        ...acc,
        content: acc.content.trim(),
        thinking: acc.thinking?.trim() || undefined,
        steps: acc.steps?.map((s) => (s.status === 'running' ? { ...s, status: 'error' as const, summary: '已停止' } : s)),
      };
      const aborted = ac.signal.aborted;
      if (failure) acc = { ...acc, error: failure };
      else if (aborted && !acc.content && !acc.steps?.length) acc = { ...acc, error: '已停止' };

      const finalMsgs = [...base, acc];
      if (convId !== null) {
        writeCache(convId, finalMsgs);
        if (activeRef.current === convId) {
          messagesRef.current = finalMsgs;
          setMessages(finalMsgs);
        }
      }
      if (abortRef.current === ac) {
        abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
        setStreamingIndex(null);
      }
      if (convId !== null) void refreshRef.current();
      // 后台生成与本次问答相关的追问补全；回来后自动替换输入框里的灰色建议
      if (!failure && !aborted && acc.content.trim()) {
        const answer = acc.content.trim();
        const modelBody = {
          ...(opts.channelId ? { channelId: opts.channelId } : {}),
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
        };
        void fetch('/api/admin/assistant/followups', {
          method: 'POST',
          headers: { 'x-damail': '1', 'x-damail-locale': getLocale(), 'content-type': 'application/json' },
          body: JSON.stringify({ question: questionText.slice(0, 1200), answer: answer.slice(0, 6000), ...modelBody }),
          credentials: 'same-origin',
        })
          .then(async (res) => {
            if (!res.ok) return { items: [] as string[] };
            return (await res.json()) as { items: string[] };
          })
          .then((res) => {
            if (followupSeq.current !== seq) return;
            setGhostReady(true);
            const items = Array.isArray(res.items) ? res.items.filter((s) => typeof s === 'string' && s.trim()).slice(0, 3) : [];
            if (!items.length) return;
            setFollowUps(items);
            writeLocal(FOLLOWUP_PREFIX + String(convId ?? activeRef.current ?? 'new'), JSON.stringify(items));
          })
          .catch(() => {
            if (followupSeq.current === seq) setGhostReady(true);
          });
      } else {
        setGhostReady(true);
      }
      return true;
    },
    [scheduleCache],
  );

  /** 重新生成最后一条回答（沿用当时的模型、思考强度和邮件上下文） */
  const regenerate = useCallback(
    (opts: SendOptions = {}) => {
      const cur = messagesRef.current;
      let prevUser: Msg | undefined;
      for (let i = cur.length - 1; i >= 0; i--) {
        if (cur[i]!.role === 'user') {
          prevUser = cur[i];
          break;
        }
      }
      const context = opts.context ?? prevUser?.context;
      return send('', { ...opts, ...(context ? { context } : {}), regenerate: true });
    },
    [send],
  );

  /** 编辑一条助手回复并保存 */
  const editReply = useCallback(async (index: number, content: string): Promise<boolean> => {
    const id = activeRef.current;
    const text = content.trim();
    if (id === null || !text) return false;
    const res = await api<{ message: Msg; messages: Msg[] }>(`/api/admin/assistant/conversations/${id}/messages/${index}`, {
      method: 'PATCH',
      body: { content: text },
    });
    if (activeRef.current !== id) return true;
    const next = messagesRef.current.map((m, i) => (i === index ? res.message : m));
    messagesRef.current = next;
    setMessages(next);
    writeCache(id, next);
    return true;
  }, []);

  const renameConversation = useCallback(async (id: number, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    await api(`/api/admin/assistant/conversations/${id}`, { method: 'PATCH', body: { title: trimmed } });
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title: trimmed } : c)));
  }, []);

  const deleteConversation = useCallback(
    async (id: number) => {
      await api(`/api/admin/assistant/conversations/${id}`, { method: 'DELETE' });
      removeCache(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeRef.current === id) switchTo(null);
    },
    [switchTo],
  );

  const deleteConversations = useCallback(
    async (ids: number[]) => {
      if (!ids.length) return;
      await api('/api/admin/assistant/conversations/batch-delete', { method: 'POST', body: { ids } });
      ids.forEach((id) => removeCache(id));
      setConversations((prev) => prev.filter((c) => !ids.includes(c.id)));
      if (activeRef.current !== null && ids.includes(activeRef.current)) switchTo(null);
    },
    [switchTo],
  );

  return {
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
    refreshList,
  };
}
