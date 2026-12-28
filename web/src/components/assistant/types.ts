import type { AiEffort } from '../../api';

/** 工具调用步骤 */
export type Step = { id: string; label: string; status: 'running' | 'ok' | 'error'; summary?: string; draftId?: number };

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cost: number | null;
  durationMs: number;
  rounds: number;
  genMs?: number;
  ttftMs?: number;
};

/** 一条对话消息；数据库里的历史记录也是这个格式，字段只能加不能改 */
/** 提问时附带的当前邮件 */
export type MsgContext = { threadId: string; subject: string };

export type Msg = {
  role: 'user' | 'assistant';
  content: string;
  context?: MsgContext;
  steps?: Step[];
  error?: string;
  model?: string;
  channelName?: string | null;
  thinking?: string;
  thinkingMs?: number;
  usage?: Usage;
  /** 回答来自服务端输出缓存（没有重新调用模型） */
  cached?: boolean;
  /** 用户手动编辑过这条回答 */
  edited?: boolean;
};

export type ConversationSummary = { id: number; title: string; updatedAt: string };
export type ConversationDetail = ConversationSummary & { messages: Msg[] };

/** POST /api/admin/assistant/chat 的请求体 */
export type ChatInput = {
  conversationId?: number;
  /** 重新生成（regenerate）时不需要 */
  content?: string;
  channelId?: string;
  model?: string;
  effort?: AiEffort;
  // 服务端只用 threadId，主题以数据库为准；subject 用于本地先显示
  context?: MsgContext;
  /** 跳过输出缓存，强制重新调用模型 */
  nocache?: boolean;
  /** 编辑用户消息后重发：从这条用户消息开始替换，后面的消息全部丢弃 */
  replaceFrom?: number;
  /** 重新生成最后一条回答（不重复追加用户消息） */
  regenerate?: boolean;
};

/** 服务端通过 SSE 推过来的事件，每块是 `data: <json>` */
export type ServerEvent =
  | { type: 'conversation'; id: number; title: string }
  | { type: 'title'; id: number; title: string }
  | { type: 'model'; model: string; channelName: string | null }
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; label: string }
  | { type: 'tool_done'; id: string; ok: boolean; summary: string; draftId?: number }
  | ({ type: 'usage' } & Usage)
  | { type: 'cache'; hit: boolean; savedAt?: number }
  | { type: 'error'; message: string }
  | { type: 'done' };
