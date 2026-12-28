import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { requireSession, type AppEnv } from '../auth/index.js';
import type { AssistantConversation, AssistantMessage, AssistantStep } from '../db/schema.js';
import { L } from '../i18n/index.js';
import { EFFORTS, getAiSettings, getAssistantAiConfig } from '../services/ai.js';
import { checkAiBudget } from '../services/ai-budget.js';
import { runAssistant, type AssistantEvent } from '../services/assistant.js';
import { assistantCacheKey, getCachedReply, setCachedReply } from '../services/assistant-cache.js';
import { generateFollowUps } from '../services/assistant-followup.js';
import { getThreadSubject } from '../services/mail.js';
import { errorMessage } from '../lib/db-errors.js';
import {
  createConversation,
  deleteConversation,
  deleteConversations,
  generateTitle,
  getConversation,
  listConversations,
  renameConversation,
  saveMessages,
} from '../services/assistant-history.js';

const chatInput = z
  .object({
    conversationId: z.number().int().positive().optional(),
    content: z.string().trim().max(20_000).optional(),
    // 对话框里临时选的模型和思考强度，不传用模型配置里的设置
    channelId: z.string().max(64).optional(),
    model: z.string().trim().max(200).optional(),
    effort: z.enum(EFFORTS).optional(),
    // 用户正在看的邮件会话，模型需要时用 get_thread 读取
    context: z.object({ threadId: z.string().min(1).max(1000) }).optional(),
    // 跳过输出缓存，强制重新调用模型（重新生成 / 编辑重发时总是跳过）
    nocache: z.boolean().optional(),
    // 编辑用户消息后重发：从这条用户消息开始替换，后面的消息全部丢弃
    replaceFrom: z.number().int().min(0).optional(),
    // 重新生成最后一条回答：不重复追加用户消息
    regenerate: z.boolean().optional(),
  })
  .refine((v) => v.regenerate || Boolean(v.content?.trim()), {
    error: () => L('消息不能为空', 'Message cannot be empty'),
  });

// 主题来自邮件，是不可信内容：去掉换行和方括号，免得伪造出提示的结构
const clean = (v: string) => v.replace(/[\r\n[\]「」]+/g, ' ').slice(0, 200);

/** 发给模型的用户消息：附带的当前邮件写在问题前面 */
const withContext = (m: AssistantMessage) =>
  m.role === 'user' && m.context
    ? `[用户提问时正在看这封邮件：主题「${clean(m.context.subject)}」，threadId=${clean(m.context.threadId)}。问题里的「这封邮件」指它，需要内容时用 get_thread 读取]\n\n${m.content}`
    : m.content;

const idParam = (v: string) => z.coerce.number().int().positive().parse(v);

type StreamEvent = AssistantEvent | { type: 'conversation'; id: number; title: string } | { type: 'title'; id: number; title: string };

/** 站内 AI 助手，只对网页登录会话开放；以 SSE 推送文字增量和工具调用进度，对话存进数据库 */
export const assistantRoutes = new Hono<AppEnv>()
  .use(requireSession())
  .get('/assistant/models', async (c) => {
    // 对话框里的模型下拉：各渠道的模型，以及模型配置里助手默认用的模型
    const s = await getAiSettings();
    const { channelId, model, provider, effort } = await getAssistantAiConfig();
    return c.json({
      channels: s.channels.map(({ id, name, provider, models }) => ({ id, name, provider, models })),
      default: { channelId, model, provider, effort },
    });
  })
  .get('/assistant/conversations', async (c) => c.json({ items: await listConversations(c.var.auth.userId) }))
  .get('/assistant/conversations/:id', async (c) => {
    const row = await getConversation(c.var.auth.userId, idParam(c.req.param('id')));
    return c.json({ id: row.id, title: row.title, messages: row.messages, updatedAt: row.updatedAt });
  })
  .patch('/assistant/conversations/:id', async (c) => {
    const { title } = z
      .object({
        title: z
          .string()
          .trim()
          .min(1, { error: () => L('标题不能为空', 'Title cannot be empty') })
          .max(60),
      })
      .parse(await c.req.json());
    return c.json(await renameConversation(c.var.auth.userId, idParam(c.req.param('id')), title));
  })
  .delete('/assistant/conversations/:id', async (c) => {
    await deleteConversation(c.var.auth.userId, idParam(c.req.param('id')));
    return c.json({ ok: true });
  })
  .post('/assistant/conversations/batch-delete', async (c) => {
    const { ids } = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(200) }).parse(await c.req.json());
    const deleted = await deleteConversations(c.var.auth.userId, ids);
    return c.json({ ok: true, deleted });
  })
  // 编辑一条助手回复（只改内容，标成已编辑）
  .patch('/assistant/conversations/:id/messages/:index', async (c) => {
    const userId = c.var.auth.userId;
    const id = idParam(c.req.param('id'));
    const index = z.coerce.number().int().min(0).parse(c.req.param('index'));
    const { content } = z
      .object({
        content: z
          .string()
          .trim()
          .min(1, { error: () => L('内容不能为空', 'Content cannot be empty') })
          .max(20_000),
      })
      .parse(await c.req.json());
    const conv = await getConversation(userId, id);
    if (index >= conv.messages.length) return c.json({ error: L('消息不存在', 'Message not found') }, 404);
    if (conv.messages[index]!.role !== 'assistant') {
      return c.json({ error: L('只能编辑助手回复', 'Only assistant replies can be edited') }, 400);
    }
    const messages = conv.messages.map((m, i) => (i === index ? { ...m, content, edited: true } : m));
    await saveMessages(userId, id, messages);
    return c.json({ message: messages[index], messages });
  })
  // 回答结束后生成与内容相关的追问，用于输入框灰色补全；失败返回空数组由前端回退预设
  .post('/assistant/followups', async (c) => {
    const body = z
      .object({
        question: z.string().max(4000),
        answer: z.string().trim().min(1).max(20_000),
        channelId: z.string().max(64).optional(),
        model: z.string().trim().max(200).optional(),
        effort: z.enum(EFFORTS).optional(),
      })
      .parse(await c.req.json());
    const result = await generateFollowUps(
      {
        ...(body.channelId ? { channelId: body.channelId } : {}),
        ...(body.model ? { model: body.model } : {}),
        ...(body.effort ? { effort: body.effort } : {}),
      },
      body.question,
      body.answer,
    );
    return c.json(result);
  })
  .post('/assistant/chat', async (c) => {
    const input = chatInput.parse(await c.req.json());
    const { conversationId, channelId, model, effort, context, nocache, replaceFrom, regenerate } = input;
    const userId = c.var.auth.userId;
    const auth = c.var.auth;
    // 在创建会话、保存提问、生成标题和开启 SSE 之前拦截，确认重发不会产生重复消息。
    await checkAiBudget(c.req.header('X-DaMail-AI-Budget') === 'confirm');
    const isNew = !conversationId;

    let conv: AssistantConversation;
    let base: AssistantMessage[];
    let userMessage: AssistantMessage;
    if (regenerate) {
      if (!conversationId) return c.json({ error: L('没有可重新生成的回答', 'Nothing to regenerate') }, 400);
      conv = await getConversation(userId, conversationId);
      let idx = -1;
      for (let i = conv.messages.length - 1; i >= 0; i--) {
        if (conv.messages[i]!.role === 'user') {
          idx = i;
          break;
        }
      }
      if (idx < 0) return c.json({ error: L('没有可重新生成的回答', 'Nothing to regenerate') }, 400);
      const prev = conv.messages[idx]!;
      base = conv.messages.slice(0, idx);
      userMessage = { role: 'user', content: prev.content, ...(prev.context ? { context: prev.context } : {}) };
    } else {
      const text = (input.content ?? '').trim();
      if (!text) return c.json({ error: L('消息不能为空', 'Message cannot be empty') }, 400);
      // 只接受当前登录用户能看到的会话，主题以数据库为准
      const subject = context ? await getThreadSubject(auth.scope, context.threadId) : null;
      const attached = context && subject ? { threadId: context.threadId, subject } : undefined;
      userMessage = { role: 'user', content: text, ...(attached ? { context: attached } : {}) };
      if (conversationId) {
        conv = await getConversation(userId, conversationId);
        if (replaceFrom !== undefined) {
          if (replaceFrom > conv.messages.length) {
            return c.json({ error: L('要编辑的消息不存在', 'Message to edit was not found') }, 400);
          }
          const target = conv.messages[replaceFrom];
          if (target && target.role !== 'user') {
            return c.json({ error: L('只能编辑自己发送的消息', 'Only your own messages can be edited') }, 400);
          }
          base = conv.messages.slice(0, replaceFrom);
        } else {
          base = conv.messages;
        }
      } else {
        conv = await createConversation(userId, text);
        base = [];
      }
    }

    // 用户的问题先存下来，回答中途断开也不丢
    const messages: AssistantMessage[] = [...base, userMessage];
    await saveMessages(userId, conv.id, messages);
    const history = messages.filter((m) => m.content.trim() && !m.error).map((m) => ({ role: m.role, content: withContext(m) }));
    // 编辑 / 重新生成总是重新调用模型；普通提问允许命中输出缓存
    const forceNoCache = nocache === true || regenerate === true || replaceFrom !== undefined;

    let cacheKey: string | null = null;
    try {
      const cfg = await getAssistantAiConfig({ channelId, model, effort });
      cacheKey = assistantCacheKey({ userId, target: `${cfg.channelId}:${cfg.model}:${cfg.effort ?? ''}`, turns: history });
    } catch {
      // 模型配置有问题时交给 runAssistant 报错，这里只是不缓存
    }

    // 反向代理（nginx）默认会缓冲响应，小分块会攒到结束才发给浏览器；显式关闭缓冲才有真流式
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const ac = new AbortController();
      stream.onAbort(() => ac.abort());
      const write = (e: StreamEvent) => {
        if (!ac.signal.aborted) void stream.writeSSE({ data: JSON.stringify(e) });
      };
      write({ type: 'conversation', id: conv.id, title: conv.title });

      // 新会话边回答边起标题，失败就保留第一句话做标题
      const titling = isNew
        ? generateTitle(userMessage.content, {
            ...(channelId ? { channelId } : {}),
            ...(model ? { model } : {}),
          })
            .then(async (title) => {
              if (!title) return;
              await renameConversation(userId, conv.id, title);
              write({ type: 'title', id: conv.id, title });
            })
            .catch((err) => console.warn('[assistant] 生成标题失败', errorMessage(err)))
        : Promise.resolve();

      // 命中输出缓存：按块回放上次的回答，界面和真实流式一致
      const hit = cacheKey && !forceNoCache ? getCachedReply(cacheKey) : null;
      if (hit) {
        const reply: AssistantMessage = {
          role: 'assistant',
          content: hit.content,
          ...(hit.thinking ? { thinking: hit.thinking } : {}),
          ...(hit.thinkingMs !== undefined ? { thinkingMs: hit.thinkingMs } : {}),
          ...(hit.model ? { model: hit.model } : {}),
          ...(hit.channelName !== undefined ? { channelName: hit.channelName } : {}),
          ...(hit.steps?.length ? { steps: hit.steps } : {}),
          ...(hit.usage ? { usage: hit.usage } : {}),
          cached: true,
        };
        if (hit.model) write({ type: 'model', model: hit.model, channelName: hit.channelName ?? null });
        if (hit.thinking) write({ type: 'thinking', delta: hit.thinking });
        for (const step of hit.steps ?? []) {
          write({ type: 'tool', id: step.id, name: step.id, label: step.label });
          write({
            type: 'tool_done',
            id: step.id,
            ok: step.status === 'ok',
            summary: step.summary ?? '',
            ...(step.draftId ? { draftId: step.draftId } : {}),
          });
        }
        const text = hit.content;
        for (let i = 0; i < text.length; i += 48) {
          if (ac.signal.aborted) break;
          write({ type: 'text', delta: text.slice(i, i + 48) });
          await stream.sleep(6);
        }
        if (hit.usage) write({ type: 'usage', ...hit.usage });
        write({ type: 'cache', hit: true, savedAt: hit.cachedAt });
        await saveMessages(userId, conv.id, [...messages, reply]);
        await titling;
        write({ type: 'done' });
        return;
      }

      // 服务端自己拼出完整回答，结束时存库
      const reply: AssistantMessage = { role: 'assistant', content: '' };
      const steps: Array<Omit<AssistantStep, 'status'> & { status: AssistantStep['status'] | 'running' }> = [];
      let thinkStart: number | null = null;
      const emit = (e: AssistantEvent) => {
        // 思考用时：连续的思考增量算一段，下一个非思考事件到来时结束
        const now = Date.now();
        if (e.type === 'thinking') {
          reply.thinking = (reply.thinking ?? '') + e.delta;
          thinkStart ??= now;
        } else if (thinkStart !== null) {
          reply.thinkingMs = (reply.thinkingMs ?? 0) + (now - thinkStart);
          thinkStart = null;
        }
        if (e.type === 'model') Object.assign(reply, { model: e.model, channelName: e.channelName });
        else if (e.type === 'usage') {
          const { type: _t, ...usage } = e;
          reply.usage = usage;
        } else if (e.type === 'text') reply.content += e.delta;
        else if (e.type === 'tool') steps.push({ id: e.id, label: e.label, status: 'running' });
        else if (e.type === 'tool_done') {
          const s = steps.find((x) => x.id === e.id);
          if (s) Object.assign(s, { status: e.ok ? 'ok' : 'error', summary: e.summary, draftId: e.draftId });
        }
        write(e);
      };

      try {
        await runAssistant(auth, history, emit, ac.signal, { channelId, model, effort }, { conversationId: conv.id });
      } catch (err) {
        if (!ac.signal.aborted) {
          reply.error = errorMessage(err);
          write({ type: 'error', message: reply.error });
        }
      }
      if (ac.signal.aborted && !reply.content.trim() && !steps.length) reply.error = '已停止';
      if (thinkStart !== null) reply.thinkingMs = (reply.thinkingMs ?? 0) + (Date.now() - thinkStart);
      reply.thinking = reply.thinking?.trim() || undefined;
      reply.content = reply.content.trim();
      if (steps.length) reply.steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'error', summary: '已停止' } : (s as AssistantStep)));
      // 成功的完整回答写进输出缓存，下次同样的问题直接回放
      if (cacheKey && !reply.error && reply.content) {
        setCachedReply(cacheKey, {
          content: reply.content,
          thinking: reply.thinking,
          thinkingMs: reply.thinkingMs,
          model: reply.model,
          channelName: reply.channelName,
          steps: reply.steps,
          usage: reply.usage,
        });
      }
      if (!reply.error && reply.content) write({ type: 'cache', hit: false });
      await saveMessages(userId, conv.id, [...messages, reply]);
      await titling;
      write({ type: 'done' });
    });
  });
