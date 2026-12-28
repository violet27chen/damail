import type { AssistantStep, AssistantUsage } from '../db/schema.js';

/**
 * 站内 AI 助手的输出缓存：同一用户、同样的对话历史和模型配置下，重复提问直接回放上次的完整回答，
 * 不再调用模型。只缓存成功的回答（无错误、有正文），TTL 较短，因为回答里可能引用了实时邮件数据。
 */

export type CachedReply = {
  content: string;
  thinking?: string;
  thinkingMs?: number;
  model?: string;
  channelName?: string | null;
  steps?: AssistantStep[];
  usage?: AssistantUsage;
  /** 写入缓存的时间（毫秒时间戳） */
  cachedAt: number;
};

const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 200;

const store = new Map<string, CachedReply>();

export function getCachedReply(key: string): CachedReply | null {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > TTL_MS) {
    store.delete(key);
    return null;
  }
  // 命中后挪到末尾，Map 的插入顺序就是 LRU 顺序
  store.delete(key);
  store.set(key, hit);
  return hit;
}

export function setCachedReply(key: string, reply: Omit<CachedReply, 'cachedAt'>): void {
  if (!reply.content.trim()) return;
  if (store.has(key)) store.delete(key);
  store.set(key, { ...reply, cachedAt: Date.now() });
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

export function clearAssistantCache(): void {
  store.clear();
}

export function assistantCacheKey(input: {
  userId: number;
  /** 实际解析出来的渠道 / 模型 / 思考强度 */
  target: string;
  /** 发给模型的对话历史（已附带当前邮件上下文） */
  turns: Array<{ role: string; content: string }>;
}): string {
  // 用 JSON 原文做 key 也可以，但历史可能很长，简单哈希一下省内存
  const raw = JSON.stringify([input.userId, input.target, input.turns]);
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${input.userId}:${input.turns.length}:${(hash >>> 0).toString(36)}`;
}
