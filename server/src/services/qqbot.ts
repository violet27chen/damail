import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { QQBot, type ConnectionState, type QQBotInboundMessage } from '@tencent-connect/qqbot-nodejs';
import { startQrConnect } from '@tencent-connect/qqbot-connector';
import { desc, eq } from 'drizzle-orm';
import { renderSVG } from 'uqr';
import { db } from '../db/index.js';
import { qqbotConnections, type QqbotConnection } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { errorMessage } from '../lib/db-errors.js';
import { withCaller } from '../lib/caller.js';
import type { AuthContext } from '../auth/index.js';
import { adoptUserLocale, L } from '../i18n/index.js';
import { runAssistant, type AssistantEvent, type ChatTurn } from './assistant.js';

/**
 * QQ 机器人扫码接入与多容器运行时。
 *
 * 设计要点：
 * 1. 每个绑定的 AppID 对应一个独立的内存「容器」（ContainerRuntime），拥有自己的 QQBot 实例、
 *    Token 缓存、WebSocket 网关连接、会话历史与按会话串行队列，互不共享可变状态。
 * 2. 容器启动在进程内完成：不拉起子进程或 Docker 容器、不做运行时 npm 安装，tokenPrefetch 用 async、
 *    bot.start() 后台连接网关，因此启动耗时为毫秒级（通常 < 2ms）。
 * 3. 主服务启动时不阻塞 HTTP 监听：QQ 容器在监听完成后异步恢复。
 * 4. AppSecret 只加密落库，永不通过 API 返回。
 */

const MAX_TURNS = 20;
const MAX_SESSIONS_PER_CONTAINER = 100;
const REPLY_TIMEOUT_MS = 120_000;
const QR_SESSION_TTL_MS = 10 * 60_000;

type SessionState = {
  history: ChatTurn[];
  queue: Promise<void>;
};

type ContainerRuntime = {
  id: number;
  userId: number;
  appId: string;
  bot: QQBot;
  startedAt: number;
  startupMs: number;
  connectedAt: number | null;
  botUsername: string | null;
  botAvatar: string | null;
  lastError: string | null;
  messagesHandled: number;
  activeReplies: number;
  lastMessageAt: number | null;
  sessions: Map<string, SessionState>;
  inflight: Set<AbortController>;
  stopped: boolean;
};

const containers = new Map<number, ContainerRuntime>();

export type QqbotContainerInfo = {
  id: number;
  userId: number;
  ownerUsername: string | null;
  appId: string;
  qqOpenid: string | null;
  name: string;
  enabled: boolean;
  running: boolean;
  gatewayState: ConnectionState;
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

export type QqbotListResult = {
  /** 已接入的去重 QQ 用户数（无 openid 的历史记录按绑定数计） */
  userCount: number;
  connectionCount: number;
  runningCount: number;
  connectedCount: number;
  avgStartupMs: number | null;
  minStartupMs: number | null;
  maxStartupMs: number | null;
  containers: QqbotContainerInfo[];
};

export function countQqbotUsers(rows: Array<{ id: number; qqOpenid: string | null }>): number {
  const openids = new Set<string>();
  let anonymous = 0;
  for (const r of rows) {
    if (r.qqOpenid) openids.add(r.qqOpenid);
    else anonymous++;
  }
  return openids.size + anonymous;
}

function toIso(d: Date | string | null | undefined): string {
  if (!d) return '';
  return d instanceof Date ? d.toISOString() : String(d);
}

function containerToInfo(row: QqbotConnection, ownerUsername: string | null): QqbotContainerInfo {
  const rt = containers.get(row.id);
  const running = Boolean(rt && !rt.stopped);
  const gatewayState: ConnectionState = rt ? rt.bot.connectionState : 'idle';
  const readyMs = rt?.connectedAt != null ? Math.max(0, rt.connectedAt - rt.startedAt) : null;
  return {
    id: row.id,
    userId: row.userId,
    ownerUsername,
    appId: row.appId,
    qqOpenid: row.qqOpenid,
    name: row.name,
    enabled: row.enabled,
    running,
    gatewayState,
    botUsername: rt?.botUsername ?? null,
    botAvatar: rt?.botAvatar ?? null,
    startupMs: rt ? rt.startupMs : row.lastStartupMs ?? null,
    readyMs,
    pingMs: rt ? rt.bot.ping : -1,
    messagesHandled: rt?.messagesHandled ?? 0,
    activeReplies: rt?.activeReplies ?? 0,
    lastMessageAt: rt?.lastMessageAt ? new Date(rt.lastMessageAt).toISOString() : null,
    lastError: rt?.lastError ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function listQqbotContainers(): Promise<QqbotListResult> {
  const rows = await db.select().from(qqbotConnections).orderBy(desc(qqbotConnections.createdAt));
  const userRows = await db.query.users.findMany({ columns: { id: true, username: true } });
  const userNames = new Map(userRows.map((u) => [u.id, u.username]));
  const list = rows.map((r) => containerToInfo(r, userNames.get(r.userId) ?? null));
  const startupValues = list.map((c) => c.startupMs).filter((v): v is number => v != null);
  const avgStartupMs = startupValues.length
    ? Number((startupValues.reduce((s, v) => s + v, 0) / startupValues.length).toFixed(2))
    : null;
  return {
    userCount: countQqbotUsers(rows),
    connectionCount: rows.length,
    runningCount: list.filter((c) => c.running).length,
    connectedCount: list.filter((c) => c.gatewayState === 'connected').length,
    avgStartupMs,
    minStartupMs: startupValues.length ? Math.min(...startupValues) : null,
    maxStartupMs: startupValues.length ? Math.max(...startupValues) : null,
    containers: list,
  };
}

export async function getQqbotSummary() {
  const rows = await db.select({ id: qqbotConnections.id, qqOpenid: qqbotConnections.qqOpenid }).from(qqbotConnections);
  let runningCount = 0;
  let connectedCount = 0;
  for (const rt of containers.values()) {
    if (rt.stopped) continue;
    runningCount++;
    if (rt.bot.connectionState === 'connected') connectedCount++;
  }
  return {
    userCount: countQqbotUsers(rows),
    connectionCount: rows.length,
    runningCount,
    connectedCount,
  };
}

// ============ 会话与消息处理（每个容器、每个会话完全隔离） ============

function sessionKeyOf(msg: QQBotInboundMessage): string {
  const author = msg.author?.id || msg.senderId || 'unknown';
  if (msg.kind === 'c2c' || msg.kind === 'dm' || msg.replyTarget.scope === 'c2c') return `c2c:${author}`;
  return `group:${msg.groupOpenid || msg.replyTarget.targetId || 'unknown'}:${author}`;
}

function cleanText(raw: string, kind: QQBotInboundMessage['kind']): string {
  let s = raw || '';
  if (kind === 'group' || kind === 'guild') s = s.replace(/<@!?[^>\s]+>/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** 纯文本分段：QQ 文本消息有长度上限，按段落/换行切分，避免单条超长或刷屏 */
export function splitQqText(text: string, maxLen = 1800): string[] {
  const normalized = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1（$2）')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  let rest = normalized;
  while (rest.length > maxLen && chunks.length < 3) {
    let cut = rest.lastIndexOf('\n\n', maxLen);
    if (cut < maxLen * 0.5) cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest.length > maxLen ? `${rest.slice(0, maxLen - 1)}…` : rest);
  return chunks.filter(Boolean).slice(0, 4);
}

/** QQ 原生 Markdown 官方支持：标题(#/##)、粗体/斜体/删除线、链接、公网图片、列表、引用、分割线 */
function encodeMdUrl(url: string): string {
  try {
    return encodeURI(url).replace(/\(/g, '%28').replace(/\)/g, '%29');
  } catch {
    return url;
  }
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes('-')) return false;
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(t);
}

function splitTableRow(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|\s*$/, '');
  return t
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '、').trim());
}

function stripInlineMd(s: string): string {
  return s.replace(/\*\*/g, '').replace(/^\s+|\s+$/g, '');
}

function convertTableBlock(lines: string[], start: number): { out: string[]; next: number } {
  const headers = splitTableRow(lines[start]!);
  const rows: string[][] = [];
  let i = start + 2; // 跳过表头与分隔行
  while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
    rows.push(splitTableRow(lines[i]!));
    i++;
  }
  const out: string[] = [''];
  for (const row of rows) {
    const cells = headers.map((_, idx) => row[idx] ?? '');
    const first = stripInlineMd(cells[0] || '—');
    const rest = headers
      .slice(1)
      .map((h, idx) => {
        const label = stripInlineMd(h);
        const val = cells[idx + 1] ?? '';
        return label ? `${label}：${val}` : val;
      })
      .filter(Boolean);
    out.push(`- **${first}**${rest.length ? ` ｜ ${rest.join(' ｜ ')}` : ''}`);
  }
  out.push('');
  return { out, next: i };
}

function convertInlineQq(line: string): string {
  let s = line;
  // 图片：QQ 只接受公网可访问 URL（相对地址/base64 会拉取失败），非 http(s) 图片退化为描述文字
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, alt: string, url: string) => {
    if (/^https?:\/\//i.test(url)) return `![${alt}](${encodeMdUrl(url)})`;
    return alt ? `（${alt}）` : '';
  });
  // 链接保留原生 [文字](url)（QQ Markdown 支持可点击链接）
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, text: string, url: string) => {
    if (/^https?:\/\//i.test(url)) return `[${text}](${encodeMdUrl(url)})`;
    return text;
  });
  // 行内代码反引号在 QQ 中不渲染，去掉反引号保留文字
  s = s.replace(/`([^`\n]+)`/g, '$1');
  // QQ 的 __text__ 是下划线语法而非粗体，统一粗体为 **
  s = s.replace(/__([^_\n]+)__/g, '**$1**');
  // 去掉裸 HTML 标签（保留 QQ 的 <url> 自动链接、<@openid> 提及与 <qqbot-...> 指令标签）
  s = s.replace(/<(?!https?:\/\/|@|qqbot-)([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?\/?>([\s\S]*?)?<\/\1>/g, '$3');
  s = s.replace(/<(?!https?:\/\/|@|qqbot-)\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^>]*)?\/?>/g, '');
  // 去掉独立的 LaTeX $$ 定界符（QQ 不渲染 LaTeX，保留正文符号）
  s = s.replace(/^\s*\$\$\s*|\s*\$\$\s*$/g, '');
  return s;
}

/**
 * 把模型输出的标准 Markdown 适配成 QQ 原生 Markdown（msg_type=2）能稳定渲染的语法：
 * - 三级及以下标题转粗体（QQ 仅保证 # / ## 标题样式）
 * - * / + 列表统一为 -，任务列表转 ☑/☐
 * - --- 分割线转 ***（避免与列表混淆）
 * - 代码块去反引号围栏、改用引用块（>）包裹，避免 ``` 原样露出
 * - GFM 表格转「加粗首列 ｜ 表头：值」列表项（QQ 不支持表格）
 */
export function toQqMarkdown(markdown: string): string {
  const text = String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceBuf: string[] = [];

  const flushFence = () => {
    while (fenceBuf.length && !fenceBuf[0]!.trim()) fenceBuf.shift();
    while (fenceBuf.length && !fenceBuf[fenceBuf.length - 1]!.trim()) fenceBuf.pop();
    if (fenceBuf.length) {
      const nonEmpty = fenceBuf.filter((l) => l.trim());
      const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^\s*/)?.[0].length ?? 0));
      if (out.length && out[out.length - 1] !== '') out.push('');
      for (const raw of fenceBuf) {
        const line = raw.slice(minIndent).trimEnd();
        out.push(line ? `> ${line}` : '>');
      }
      out.push('');
    }
    fenceBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line) || /^\s*~~~/.test(line)) {
      if (!inFence) {
        inFence = true;
        fenceBuf = [];
      } else {
        flushFence();
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      fenceBuf.push(line);
      continue;
    }

    // 表格（含 GFM 分隔行才识别为表格）
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      const t = convertTableBlock(lines, i);
      out.push(...t.out);
      i = t.next - 1;
      continue;
    }

    // 水平分割线优先于列表转换
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push('***');
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/);
    if (heading) {
      const level = heading[1]!.length;
      const title = stripInlineMd(convertInlineQq(heading[2]!));
      if (level <= 2) {
        if (out.length && out[out.length - 1] !== '' && !out[out.length - 1]!.startsWith('#')) out.push('');
        out.push(`${level === 1 ? '#' : '##'} ${title}`);
      } else {
        out.push(`**${title.replace(/\*\*/g, '')}**`);
      }
      continue;
    }

    let converted = convertInlineQq(line);
    // 任务列表与无序列表符号统一
    converted = converted.replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_m, sp: string, mark: string) =>
      `${sp}- ${mark.toLowerCase() === 'x' ? '☑' : '☐'} `,
    );
    converted = converted.replace(/^(\s*)[*+]\s+/, '$1- ');
    out.push(converted.trimEnd());
  }
  if (inFence) flushFence();

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按 UTF-8 字节预算把 Markdown 切块（优先按空行段落、其次按行，绝不切出半个表情代理对） */
function sliceUtf8ByBytes(text: string, maxBytes: number): string[] {
  const res: string[] = [];
  let cur = '';
  let curBytes = 0;
  for (const ch of text) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (curBytes + b > maxBytes && cur) {
      res.push(cur);
      cur = '';
      curBytes = 0;
    }
    cur += ch;
    curBytes += b;
  }
  if (cur) res.push(cur);
  return res;
}

export function splitQqMarkdown(text: string, maxBytes = 3400, maxParts = 4): string[] {
  const normalized = toQqMarkdown(text);
  if (!normalized) return [];
  const blocks = normalized.split('\n\n');
  const parts: string[] = [];
  let cur = '';

  const pushCur = () => {
    if (!cur.trim()) return;
    const pieces = sliceUtf8ByBytes(cur.trim(), maxBytes);
    parts.push(...pieces);
    cur = '';
  };

  for (const block of blocks) {
    if (!cur) {
      cur = block;
      continue;
    }
    const merged = `${cur}\n\n${block}`;
    if (Buffer.byteLength(merged, 'utf8') <= maxBytes) {
      cur = merged;
    } else {
      pushCur();
      cur = block;
    }
  }
  pushCur();

  if (parts.length <= maxParts) return parts.filter(Boolean);
  const kept = parts.slice(0, maxParts - 1);
  const tail = parts.slice(maxParts - 1).join('\n\n');
  const last = sliceUtf8ByBytes(tail, maxBytes - 4)[0] ?? '';
  kept.push(`${last}…`);
  return kept;
}

/** 降级为纯文本：去掉所有 Markdown 标记符号，确保即便在纯文本里也不会露出 ** 或 # */
export function markdownToPlainText(markdown: string): string {
  return toQqMarkdown(markdown)
    .replace(/^#{1,2}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '$1（$2）')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1（$2）')
    .replace(/\*\*/g, '')
    .replace(/~~/g, '')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function replyText(rt: ContainerRuntime, msg: QQBotInboundMessage, text: string) {
  // 单聊先显示「正在输入…」，弱感知网络等待；失败不影响主流程
  if (msg.replyTarget.scope === 'c2c') {
    rt.bot.sendTyping(msg.replyTarget, 60).catch(() => {});
  }
  const chunks = splitQqMarkdown(text);
  for (const chunk of chunks) {
    if (rt.stopped) return;
    try {
      // QQ 单聊/群聊已全量开放自定义 Markdown（msg_type=2，markdown.content），无需模板
      await rt.bot.sendMarkdown(msg.replyTarget, chunk);
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      console.warn(
        `[qqbot] 容器 #${rt.id} Markdown 发送失败${code !== undefined ? ` (${String(code)})` : ''}，自动降级纯文本：${errorMessage(err).slice(0, 160)}`,
      );
      for (const pc of splitQqText(markdownToPlainText(chunk))) {
        if (rt.stopped) return;
        await rt.bot.sendText(msg.replyTarget, pc);
      }
    }
  }
}

async function runAssistantTurn(rt: ContainerRuntime, session: SessionState, promptText: string): Promise<string | null> {
  const ac = new AbortController();
  rt.inflight.add(ac);
  rt.activeReplies++;
  const timer = setTimeout(() => ac.abort(), REPLY_TIMEOUT_MS);
  timer.unref?.();
  let answer = '';
  let failure: string | null = null;
  try {
    const auth: AuthContext = {
      kind: 'session',
      userId: rt.userId,
      scopes: ['read', 'organize', 'draft', 'send', 'automation', 'admin'],
      scope: { accountIds: null },
      actor: `qqbot:${rt.id}`,
    };
    let streamError: string | null = null;
    const emit = (e: AssistantEvent) => {
      if (e.type === 'text') answer += e.delta;
      else if (e.type === 'error') streamError = e.message;
    };
    try {
      await withCaller({ key: `user:${rt.userId}`, external: false }, async () => {
        await adoptUserLocale(rt.userId);
        await runAssistant(auth, [...session.history, { role: 'user', content: promptText }], emit, ac.signal, undefined, {});
      });
    } catch (err) {
      failure = errorMessage(err);
    }
    if (!failure) failure = streamError;
    answer = answer.trim();
    if (!answer && failure) answer = L(`抱歉，这次处理没有成功：${failure}`, `Sorry, this request failed: ${failure}`);
    if (!answer) {
      if (ac.signal.aborted) return null;
      answer = L('抱歉，模型这次没有返回文字内容，请换个说法再试试。', 'The model returned no text. Please try rephrasing.');
    }

    // 维持 user/assistant 成对写入，避免要求交替角色的模型报错
    session.history.push({ role: 'user', content: promptText }, { role: 'assistant', content: answer });
    if (session.history.length > MAX_TURNS * 2) session.history.splice(0, session.history.length - MAX_TURNS * 2);
    rt.messagesHandled++;
  } finally {
    clearTimeout(timer);
    rt.inflight.delete(ac);
    rt.activeReplies--;
  }
  return answer;
}

function handleInboundMessage(rt: ContainerRuntime, msg: QQBotInboundMessage) {
  if (rt.stopped) return;
  if (msg.author?.isBot || msg.senderIsBot) return;
  const text = cleanText(msg.content || '', msg.kind);
  if (!text) return;

  const key = sessionKeyOf(msg);
  let session = rt.sessions.get(key);
  if (!session) {
    // 超出容量时淘汰最久未使用的会话，防止长期运行内存膨胀
    if (rt.sessions.size >= MAX_SESSIONS_PER_CONTAINER) {
      const oldest = rt.sessions.keys().next().value;
      if (oldest !== undefined) rt.sessions.delete(oldest);
    }
    session = { history: [], queue: Promise.resolve() };
    rt.sessions.set(key, session);
  }
  const current = session;

  // 同一聊天会话串行处理，不同会话/不同容器并发互不阻塞
  const run = current.queue
    .catch(() => {})
    .then(async () => {
      if (rt.stopped) return;
      rt.lastMessageAt = Date.now();
      try {
        if (text === '/clear' || text === '清空上下文' || text === '重置对话') {
          current.history = [];
          await replyText(rt, msg, L('已清空当前对话上下文，重新开始吧。', 'Conversation context cleared.'));
          return;
        }
        if (text === '/status' || text === '/状态') {
          const state = rt.bot.connectionState;
          await replyText(
            rt,
            msg,
            L(
              `容器 #${rt.id} 运行中：启动耗时 ${rt.startupMs} ms，网关状态 ${state}，心跳 ${rt.bot.ping} ms，已处理 ${rt.messagesHandled} 条消息。`,
              `Container #${rt.id}: startup ${rt.startupMs} ms, gateway ${state}, ping ${rt.bot.ping} ms, ${rt.messagesHandled} messages handled.`,
            ),
          );
          return;
        }
        const answer = await runAssistantTurn(rt, current, text);
        if (!rt.stopped && answer) await replyText(rt, msg, answer);
      } catch (err) {
        rt.lastError = errorMessage(err);
        console.warn(`[qqbot] 容器 #${rt.id} 回复失败: ${rt.lastError}`);
      }
    });
  current.queue = run;
  rt.sessions.delete(key);
  rt.sessions.set(key, current); // 移到 Map 末尾保持 LRU 顺序
}

// ============ 容器生命周期（毫秒级启动 / 停止 / 重连） ============

function stopRuntime(id: number) {
  const rt = containers.get(id);
  if (!rt) return;
  rt.stopped = true;
  for (const ac of rt.inflight) ac.abort();
  rt.inflight.clear();
  try {
    rt.bot.stop();
  } catch {
    // 忽略重复停止异常
  }
  containers.delete(id);
}

/** 同步在内存中构建并拉起容器，返回毫秒级启动耗时；网关鉴权与 WebSocket 握手在后台异步进行 */
async function launchRuntime(row: QqbotConnection): Promise<number> {
  stopRuntime(row.id);
  await adoptUserLocale(row.userId).catch(() => {});
  const appSecret = decryptSecret(row.appSecretEnc);
  const t0 = performance.now();
  const bot = new QQBot({
    appId: row.appId,
    appSecret,
    accountId: `damail-qqbot-${row.id}`,
    tokenPrefetch: 'async',
    logger: {
      info: () => {},
      debug: () => {},
      warn: () => {},
      error: (msg) => console.warn(`[qqbot#${row.id}]`, String(msg).slice(0, 200)),
    },
  });
  const rt: ContainerRuntime = {
    id: row.id,
    userId: row.userId,
    appId: row.appId,
    bot,
    startedAt: Date.now(),
    startupMs: 0,
    connectedAt: null,
    botUsername: null,
    botAvatar: null,
    lastError: null,
    messagesHandled: 0,
    activeReplies: 0,
    lastMessageAt: null,
    sessions: new Map(),
    inflight: new Set(),
    stopped: false,
  };
  bot.on('ready', (data) => {
    rt.connectedAt = Date.now();
    rt.lastError = null;
    const user = (data as { user?: { username?: string; avatar?: string } } | null)?.user;
    if (user?.username) rt.botUsername = user.username;
    if (user?.avatar) rt.botAvatar = user.avatar;
  });
  bot.on('resumed', () => {
    rt.connectedAt ??= Date.now();
  });
  bot.on('connection', (state: ConnectionState) => {
    if (state === 'connected') {
      rt.connectedAt ??= Date.now();
      rt.lastError = null;
    }
  });
  bot.on('error', (err) => {
    rt.lastError = String(err?.message ?? err).slice(0, 300);
  });
  bot.on('message', (_ctx, msg) => {
    handleInboundMessage(rt, msg);
  });
  containers.set(row.id, rt);

  // tokenPrefetch=async：start() 立即返回控制权，不在启动路径上等待网络握手
  void bot
    .start()
    .then(() => {
      if (!rt.stopped && bot.connectionState !== 'idle') rt.lastError ??= null;
    })
    .catch((err) => {
      rt.lastError = String(err?.message ?? err).slice(0, 300);
      console.warn(`[qqbot] 容器 #${row.id} 网关连接退出: ${rt.lastError}`);
    });

  rt.startupMs = Number((performance.now() - t0).toFixed(2));
  return rt.startupMs;
}

export async function startQqbotContainer(id: number) {
  const row = await db.query.qqbotConnections.findFirst({ where: eq(qqbotConnections.id, id) });
  if (!row) throw new Error(L('QQ 机器人接入记录不存在', 'QQ bot connection not found'));
  if (!row.enabled) await db.update(qqbotConnections).set({ enabled: true, updatedAt: new Date() }).where(eq(qqbotConnections.id, id));
  const startupMs = await launchRuntime(row);
  void db
    .update(qqbotConnections)
    .set({ lastStartupMs: startupMs })
    .where(eq(qqbotConnections.id, id))
    .catch(() => {});
  return { id, startupMs, running: true };
}

export async function stopQqbotContainer(id: number) {
  stopRuntime(id);
  await db.update(qqbotConnections).set({ enabled: false, updatedAt: new Date() }).where(eq(qqbotConnections.id, id));
  return { id, running: false };
}

export async function reconnectQqbotContainer(id: number) {
  return startQqbotContainer(id);
}

export async function renameQqbotConnection(id: number, name: string) {
  const clean = name.trim().slice(0, 60);
  await db.update(qqbotConnections).set({ name: clean, updatedAt: new Date() }).where(eq(qqbotConnections.id, id));
  return { ok: true, name: clean };
}

export async function deleteQqbotConnection(id: number) {
  stopRuntime(id);
  await db.delete(qqbotConnections).where(eq(qqbotConnections.id, id));
  return { ok: true };
}

/** 服务启动后异步恢复已启用的容器，绝不阻塞主服务启动 */
export async function restoreQqbotContainers() {
  const rows = await db.select().from(qqbotConnections).where(eq(qqbotConnections.enabled, true));
  const timings: number[] = [];
  for (const row of rows) {
    try {
      const ms = await launchRuntime(row);
      timings.push(ms);
    } catch (err) {
      console.warn(`[qqbot] 恢复容器 #${row.id} 失败:`, errorMessage(err));
    }
  }
  if (timings.length) {
    console.log(`[qqbot] 已恢复 ${timings.length} 个容器（平均启动 ${(timings.reduce((a, b) => a + b, 0) / timings.length).toFixed(2)} ms）`);
  }
}

export function stopAllQqbots() {
  for (const id of [...containers.keys()]) stopRuntime(id);
  for (const s of qrSessions.values()) {
    try {
      s.stop();
      s.ac.abort();
    } catch {
      // ignore
    }
  }
  qrSessions.clear();
}

// ============ 扫码接入会话管理 ============

export type QrSessionStatus = 'waiting' | 'binding' | 'success' | 'failed' | 'cancelled';

type QrSession = {
  id: string;
  userId: number;
  status: QrSessionStatus;
  qrUrl: string;
  qrSvg: string;
  qrVersion: number;
  cancelledByUser: boolean;
  error: string | null;
  bound: Array<{ id: number; appId: string; startupMs: number }>;
  createdAt: number;
  finishedAt: number | null;
  stop: () => void;
  ac: AbortController;
  ready: Promise<void>;
  resolveReady: () => void;
};

const qrSessions = new Map<string, QrSession>();

function makeQrSvg(url: string) {
  return renderSVG(url, { pixelSize: 6, whiteColor: '#ffffff', blackColor: '#111827' });
}

function toPublicQr(s: QrSession) {
  return {
    sessionId: s.id,
    status: s.status,
    qrUrl: s.qrUrl,
    qrSvg: s.qrSvg,
    qrVersion: s.qrVersion,
    error: s.error,
    bound: s.bound,
  };
}

function cleanupQrSessions() {
  const now = Date.now();
  for (const [id, s] of qrSessions) {
    const stale = now - s.createdAt > QR_SESSION_TTL_MS;
    const doneLongAgo = s.finishedAt != null && now - s.finishedAt > 5 * 60_000;
    if (stale || doneLongAgo) {
      try {
        s.stop();
        s.ac.abort();
      } catch {
        // ignore
      }
      qrSessions.delete(id);
    }
  }
}

export async function createQrSession(userId: number) {
  cleanupQrSessions();
  const id = randomUUID();
  const ac = new AbortController();
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => {
    resolveReady = r;
  });
  const session: QrSession = {
    id,
    userId,
    status: 'waiting',
    qrUrl: '',
    qrSvg: '',
    qrVersion: 0,
    cancelledByUser: false,
    error: null,
    bound: [],
    createdAt: Date.now(),
    finishedAt: null,
    stop: () => {},
    ac,
    ready,
    resolveReady,
  };
  qrSessions.set(id, session);

  session.stop = startQrConnect(
    {
      onQrDisplayed(url) {
        session.qrUrl = url;
        session.qrSvg = makeQrSvg(url);
        session.qrVersion += 1;
        session.resolveReady();
      },
      onQrExpired() {
        // SDK 会自动重新创建绑定任务并再次回调 onQrDisplayed
      },
      onSuccess(credentials) {
        void (async () => {
          try {
            session.status = 'binding';
            for (const cred of credentials ?? []) {
              if (!cred?.appId || !cred?.appSecret) continue;
              const existing = await db.query.qqbotConnections.findFirst({ where: eq(qqbotConnections.appId, cred.appId) });
              const qqOpenid = cred.userOpenid || existing?.qqOpenid || null;
              const secretEnc = encryptSecret(cred.appSecret);
              let saved: QqbotConnection;
              if (existing) {
                const [updated] = await db
                  .update(qqbotConnections)
                  .set({ appSecretEnc: secretEnc, qqOpenid, enabled: true, updatedAt: new Date() })
                  .where(eq(qqbotConnections.id, existing.id))
                  .returning();
                saved = updated!;
              } else {
                const [inserted] = await db
                  .insert(qqbotConnections)
                  .values({ userId, appId: cred.appId, appSecretEnc: secretEnc, qqOpenid, enabled: true })
                  .returning();
                saved = inserted!;
              }
              const startupMs = await launchRuntime(saved);
              void db.update(qqbotConnections).set({ lastStartupMs: startupMs }).where(eq(qqbotConnections.id, saved.id)).catch(() => {});
              session.bound.push({ id: saved.id, appId: saved.appId, startupMs });
            }
            session.status = session.bound.length ? 'success' : 'failed';
            if (!session.bound.length) session.error = L('扫码未返回有效的机器人凭据', 'No valid bot credentials returned');
          } catch (err) {
            session.status = 'failed';
            session.error = errorMessage(err);
          } finally {
            session.finishedAt = Date.now();
          }
        })();
      },
      onFailure(err) {
        const msg = err instanceof Error ? err.message : String(err);
        session.status = session.cancelledByUser || ac.signal.aborted || msg === '已取消' ? 'cancelled' : 'failed';
        session.error = session.status === 'cancelled' ? null : msg;
        session.finishedAt = Date.now();
        session.resolveReady();
      },
    },
    { displayQrCodeToConsole: false, source: 'damail', signal: ac.signal },
  );

  // 等待首张二维码就绪（最多 15 秒），让前端弹窗一打开就有二维码
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(L('获取 QQ 二维码超时，请稍后重试', 'Timed out requesting QQ QR code'))), 15_000);
    timer.unref?.();
  });
  try {
    await Promise.race([session.ready, timeout]);
  } catch (err) {
    cancelQrSession(id);
    qrSessions.delete(id);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!session.qrUrl && session.status !== 'success') {
    const msg = session.error || L('获取 QQ 二维码失败', 'Failed to create QQ QR code');
    qrSessions.delete(id);
    throw new Error(msg);
  }
  return toPublicQr(session);
}

export function getQrSession(sessionId: string) {
  cleanupQrSessions();
  const s = qrSessions.get(sessionId);
  return s ? toPublicQr(s) : null;
}

export function cancelQrSession(sessionId: string) {
  const s = qrSessions.get(sessionId);
  if (!s) return { ok: true };
  s.cancelledByUser = true;
  s.stop();
  s.ac.abort();
  if (s.status === 'waiting' || s.status === 'binding') {
    s.status = 'cancelled';
    s.finishedAt = Date.now();
  }
  s.resolveReady();
  return { ok: true };
}
