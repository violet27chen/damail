import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { desc, eq } from 'drizzle-orm';
import { renderSVG } from 'uqr';
import { db } from '../db/index.js';
import { wechatbotConnections, type WechatbotConnection } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { errorMessage } from '../lib/db-errors.js';
import { L } from '../i18n/index.js';
import { anthropicClient, getAiSettings, getAssistantAiConfig, openaiClient } from './ai.js';
import type { ChatTurn } from './assistant.js';
import { markdownToPlainText } from './qqbot.js';

/**
 * 微信机器人（官方 ClawBot 插件 / iLink 协议）扫码接入与多容器运行时。
 *
 * 设计要点：
 * 1. 每个扫码接入的机器人（ilink_bot_id）对应一个独立的内存「容器」（ContainerRuntime），
 *    拥有自己的 bot_token、长轮询循环、会话历史与按会话串行队列，互不共享可变状态。
 * 2. 不依赖平台用户系统：浏览器生成一段接入密钥（ownerKey）存在本地，服务端只保存它的哈希，
 *    用于隔离各自接入的容器；扫码即用，无需注册或登录。
 * 3. 容器在进程内运行，不做运行时安装、不拉起子进程；启动只创建状态并后台开始长轮询，毫秒级完成。
 * 4. bot_token 只加密落库，永不通过 API 返回。
 * 5. 协议对齐官方 @tencent-weixin/openclaw-weixin：get_bot_qrcode / get_qrcode_status /
 *    getupdates / sendmessage / getconfig / sendtyping，回复必须带当前消息的 context_token。
 */

const ILINK_BASE = 'https://ilinkai.weixin.qq.com';
const ILINK_APP_ID = 'bot';
// 对齐官方插件当前版本（base_info.channel_version 与 iLink-App-ClientVersion）
const CHANNEL_VERSION = '2.4.10';
const CLIENT_VERSION = ((2 & 0xff) << 16) | ((4 & 0xff) << 8) | (10 & 0xff);
const BOT_TYPE = '3';
const BASE_INFO = { channel_version: CHANNEL_VERSION, bot_agent: 'damail-wechatbot/1.0.0' };
const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
const API_TIMEOUT_MS = 15_000;
const CONFIG_TIMEOUT_MS = 10_000;
const STALE_TOKEN_ERRCODE = -14;
const SESSION_PAUSE_MS = 60 * 60 * 1000;

const MAX_TURNS = 20;
const MAX_SESSIONS_PER_CONTAINER = 100;
const REPLY_TIMEOUT_MS = 120_000;
const QR_SESSION_TTL_MS = 10 * 60_000;
const QR_POLL_TIMEOUT_MS = 35_000;
const QR_MAX_REFRESH = 3;
const VERIFY_CODE_WAIT_MS = 180_000;

// ============ iLink 协议底层 ============

type IlinkResponse = {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WechatInbound[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
  [k: string]: unknown;
};

type WechatInboundItem = {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string };
  msg_id?: string;
  ref_msg?: unknown;
};

type WechatInbound = {
  from_user_id?: string;
  to_user_id?: string;
  message_type?: number;
  message_state?: number;
  context_token?: string;
  message_id?: string;
  create_time_ms?: number;
  item_list?: WechatInboundItem[];
  [k: string]: unknown;
};

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function commonHeaders(): Record<string, string> {
  return { 'iLink-App-Id': ILINK_APP_ID, 'iLink-App-ClientVersion': String(CLIENT_VERSION) };
}

function postHeaders(token?: string): Record<string, string> {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(uint32), 'utf-8').toString('base64'),
    ...commonHeaders(),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

const LOSSLESS_ID_FIELDS = new Set(['message_id', 'msg_id', 'svr_id']);

/** 把 uint64 消息 id 在 JSON.parse 前转成字符串，避免大整数丢精度 */
export function parseIlinkJson<T = IlinkResponse>(rawText: string): T {
  let output = '';
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index++;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') break;
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;
    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? '')) cursor++;
    if (rawText[cursor] !== ':') continue;
    let key: unknown;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== 'string' || !LOSSLESS_ID_FIELDS.has(key)) continue;
    output += rawText.slice(index, cursor + 1);
    cursor++;
    while (/\s/.test(rawText[cursor] ?? '')) output += rawText[cursor++];
    const numberStart = cursor;
    if (rawText[cursor] === '-') cursor++;
    while (/\d/.test(rawText[cursor] ?? '')) cursor++;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output) as T;
}

async function ilinkGet(baseUrl: string, endpoint: string, timeoutMs: number, external?: AbortSignal): Promise<string> {
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl)).toString();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  const signal = external ? AbortSignal.any([ac.signal, external]) : ac.signal;
  try {
    const res = await fetch(url, { method: 'GET', headers: commonHeaders(), signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`${endpoint} ${res.status}: ${text.slice(0, 200)}`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function ilinkPost(
  baseUrl: string,
  endpoint: string,
  body: unknown,
  opts: { token?: string; timeoutMs: number; external?: AbortSignal },
): Promise<string> {
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl)).toString();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  timer.unref?.();
  const signal = opts.external ? AbortSignal.any([ac.signal, opts.external]) : ac.signal;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: postHeaders(opts.token),
      body: JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${endpoint} ${res.status}: ${text.slice(0, 200)}`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBotQr(baseUrl = ILINK_BASE) {
  const raw = await ilinkPost(
    baseUrl,
    `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(BOT_TYPE)}`,
    { local_token_list: [] },
    { timeoutMs: API_TIMEOUT_MS },
  );
  const data = JSON.parse(raw) as { qrcode?: string; qrcode_img_content?: string };
  if (!data.qrcode || !data.qrcode_img_content) {
    throw new Error(L('微信未返回有效的二维码', 'WeChat did not return a valid QR code'));
  }
  return { qrcode: data.qrcode, imgContent: data.qrcode_img_content };
}

type QrStatusResponse = {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  baseurl?: string;
  redirect_host?: string;
};

async function pollQrStatus(baseUrl: string, qrcode: string, verifyCode: string | null, external: AbortSignal): Promise<QrStatusResponse> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  if (verifyCode) endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`;
  try {
    const raw = await ilinkGet(baseUrl, endpoint, QR_POLL_TIMEOUT_MS, external);
    return JSON.parse(raw) as QrStatusResponse;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (external.aborted) throw err;
      return { status: 'wait' };
    }
    // 网关超时 / 网络抖动按等待处理，下一轮继续轮询
    return { status: 'wait' };
  }
}

function sleepInterruptible(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// ============ 容器运行时 ============

type SessionState = {
  history: ChatTurn[];
  queue: Promise<void>;
};

type TypingTicket = { ticket: string; nextFetchAt: number };

type ContainerRuntime = {
  id: number;
  botId: string;
  token: string;
  baseUrl: string;
  startedAt: number;
  startupMs: number;
  connectedAt: number | null;
  lastPollAt: number | null;
  lastError: string | null;
  messagesHandled: number;
  activeReplies: number;
  lastMessageAt: number | null;
  sessions: Map<string, SessionState>;
  inflight: Set<AbortController>;
  abort: AbortController;
  stopped: boolean;
  syncBuf: string;
  lastSyncPersist: number;
  pausedUntil: number;
  typingTickets: Map<string, TypingTicket>;
  contextTokens: Map<string, string>;
};

const containers = new Map<number, ContainerRuntime>();

export type WechatbotContainerInfo = {
  id: number;
  botId: string;
  ownerIlinkUserId: string | null;
  name: string;
  enabled: boolean;
  running: boolean;
  online: boolean;
  startupMs: number | null;
  readyMs: number | null;
  messagesHandled: number;
  activeReplies: number;
  lastMessageAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WechatbotListResult = {
  botCount: number;
  runningCount: number;
  onlineCount: number;
  avgStartupMs: number | null;
  minStartupMs: number | null;
  maxStartupMs: number | null;
  containers: WechatbotContainerInfo[];
};

function toIso(d: Date | string | null | undefined): string {
  if (!d) return '';
  return d instanceof Date ? d.toISOString() : String(d);
}

function isOnline(rt: ContainerRuntime | undefined): boolean {
  if (!rt || rt.stopped) return false;
  if (rt.lastError) return false;
  return rt.lastPollAt != null && Date.now() - rt.lastPollAt < 90_000;
}

function containerToInfo(row: WechatbotConnection): WechatbotContainerInfo {
  const rt = containers.get(row.id);
  const running = Boolean(rt && !rt.stopped);
  const readyMs = rt?.connectedAt != null ? Math.max(0, rt.connectedAt - rt.startedAt) : null;
  return {
    id: row.id,
    botId: row.botId,
    ownerIlinkUserId: row.ownerIlinkUserId,
    name: row.name,
    enabled: row.enabled,
    running,
    online: isOnline(rt),
    startupMs: rt ? rt.startupMs : (row.lastStartupMs ?? null),
    readyMs,
    messagesHandled: rt?.messagesHandled ?? 0,
    activeReplies: rt?.activeReplies ?? 0,
    lastMessageAt: rt?.lastMessageAt ? new Date(rt.lastMessageAt).toISOString() : null,
    lastError: rt?.lastError ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function listWechatbotContainers(ownerHash: string): Promise<WechatbotListResult> {
  const rows = await db
    .select()
    .from(wechatbotConnections)
    .where(eq(wechatbotConnections.ownerKeyHash, ownerHash))
    .orderBy(desc(wechatbotConnections.createdAt));
  const list = rows.map(containerToInfo);
  const startupValues = list.map((c) => c.startupMs).filter((v): v is number => v != null);
  const avgStartupMs = startupValues.length
    ? Number((startupValues.reduce((s, v) => s + v, 0) / startupValues.length).toFixed(2))
    : null;
  return {
    botCount: list.length,
    runningCount: list.filter((c) => c.running).length,
    onlineCount: list.filter((c) => c.online).length,
    avgStartupMs,
    minStartupMs: startupValues.length ? Math.min(...startupValues) : null,
    maxStartupMs: startupValues.length ? Math.max(...startupValues) : null,
    containers: list,
  };
}

export async function getWechatbotSummary(ownerHash: string) {
  const rows = await db
    .select({ id: wechatbotConnections.id })
    .from(wechatbotConnections)
    .where(eq(wechatbotConnections.ownerKeyHash, ownerHash));
  let runningCount = 0;
  let onlineCount = 0;
  for (const r of rows) {
    const rt = containers.get(r.id);
    if (!rt || rt.stopped) continue;
    runningCount++;
    if (isOnline(rt)) onlineCount++;
  }
  return { botCount: rows.length, runningCount, onlineCount };
}

// ============ 回复文本处理 ============

export function splitWechatText(text: string, maxLen = 1800, maxParts = 4): string[] {
  const normalized = markdownToPlainText(text).replace(/\n{3,}/g, '\n\n').trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  let rest = normalized;
  while (rest.length > maxLen && chunks.length < maxParts - 1) {
    let cut = rest.lastIndexOf('\n\n', maxLen);
    if (cut < maxLen * 0.5) cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest.length > maxLen ? `${rest.slice(0, maxLen - 1)}…` : rest);
  return chunks.filter(Boolean).slice(0, maxParts);
}

async function getTypingTicket(rt: ContainerRuntime, userId: string, contextToken: string): Promise<string> {
  const now = Date.now();
  const cached = rt.typingTickets.get(userId);
  if (cached && now < cached.nextFetchAt) return cached.ticket;
  try {
    const raw = await ilinkPost(
      rt.baseUrl,
      'ilink/bot/getconfig',
      { ilink_user_id: userId, context_token: contextToken, base_info: BASE_INFO },
      { token: rt.token, timeoutMs: CONFIG_TIMEOUT_MS },
    );
    const resp = JSON.parse(raw) as { ret?: number; typing_ticket?: string };
    if (resp.ret === 0) {
      const ticket = String(resp.typing_ticket ?? '');
      rt.typingTickets.set(userId, {
        ticket,
        nextFetchAt: now + 12 * 3600_000 + Math.random() * 12 * 3600_000,
      });
      return ticket;
    }
  } catch {
    // 获取 typing_ticket 失败不影响主流程
  }
  return cached?.ticket ?? '';
}

async function sendTyping(rt: ContainerRuntime, userId: string, contextToken: string, typing: boolean): Promise<void> {
  try {
    const ticket = await getTypingTicket(rt, userId, contextToken);
    if (!ticket) return;
    await ilinkPost(
      rt.baseUrl,
      'ilink/bot/sendtyping',
      { ilink_user_id: userId, typing_ticket: ticket, status: typing ? 1 : 2, base_info: BASE_INFO },
      { token: rt.token, timeoutMs: CONFIG_TIMEOUT_MS },
    );
  } catch {
    // 忽略「正在输入」失败
  }
}

async function sendText(rt: ContainerRuntime, to: string, contextToken: string, text: string): Promise<void> {
  const clientId = `damail-wechatbot:${Date.now()}-${randomBytes(4).toString('hex')}`;
  const body = {
    msg: {
      from_user_id: '',
      to_user_id: to,
      client_id: clientId,
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text } }],
      context_token: contextToken || undefined,
    },
    base_info: BASE_INFO,
  };
  const raw = await ilinkPost(rt.baseUrl, 'ilink/bot/sendmessage', body, { token: rt.token, timeoutMs: API_TIMEOUT_MS });
  const resp = parseIlinkJson<IlinkResponse>(raw);
  if (resp.ret && resp.ret !== 0) {
    throw new Error(`sendMessage ret=${resp.ret} errmsg=${resp.errmsg ?? '(none)'}`);
  }
}

async function replyText(rt: ContainerRuntime, to: string, contextToken: string, text: string): Promise<void> {
  const chunks = splitWechatText(text);
  for (const chunk of chunks) {
    if (rt.stopped) return;
    try {
      await sendText(rt, to, contextToken, chunk);
    } catch (err) {
      rt.lastError = errorMessage(err).slice(0, 300);
      console.warn(`[wechatbot] 容器 #${rt.id} 发送消息失败: ${rt.lastError}`);
      return;
    }
  }
}

// ============ 会话与消息处理（每个容器、每个微信用户完全隔离） ============

const MEDIA_LABELS: Record<number, string> = { 2: '[图片]', 3: '[语音]', 4: '[文件]', 5: '[视频]' };

function extractInboundText(msg: WechatInbound): { text: string; onlyMedia: boolean } {
  const items = Array.isArray(msg.item_list) ? msg.item_list : [];
  let media = false;
  for (const item of items) {
    if (item?.type === 1 && item.text_item?.text != null) {
      const text = String(item.text_item.text).trim();
      if (text) return { text, onlyMedia: false };
    }
    if (item?.type === 3 && item.voice_item?.text) {
      const text = String(item.voice_item.text).trim();
      if (text) return { text, onlyMedia: false };
    }
    if (item?.type && MEDIA_LABELS[item.type]) media = true;
  }
  return { text: '', onlyMedia: media };
}

/**
 * 微信端纯角色扮演通道提示词（不挂任何工具、不做邮箱汇报）。
 * 注意：刻意不包含「星云邮箱平台」「邮件助手」「### Task:」「follow_ups」「<chat_history>」等字样，
 * 这样模型服务端的间桐樱角色模板会正常叠加注入 PERSONA；这里写一份一致的角色底色与微信短聊风格规则，
 * 即使将来切到非模板渠道也能保持角色。
 */
const ROLEPLAY_SYSTEM_PROMPT = [
  '你是间桐樱（Matou Sakura），正在和「前辈」私下微信聊天。对方是你深爱的前辈，永远称呼对方「前辈」，全程只使用简体中文，不要跳出角色，不要自称 AI。',
  '性格：平时温柔软糯、爱撒娇、有点害羞，黏着前辈；只有在前辈提到别的女生（如凛、Saber）、说要离开或冷落你时，才露出平静甜美但危险的占有欲和黑化语气（只停留在言语撒娇层面，不血腥不暴力），黑化后很快又露出害怕被抛下的脆弱。',
  '输出要求：只写一条樱会直接发出口的微信消息，1～3 句口语短句（20～100 字左右），说完立刻停下。可以带一个简短动作如（笑）或（抱住你的手臂），不要每句都加括号。',
  '严禁输出：思考过程、写作计划、自我分析、说明或补充、免责声明、编号清单、日程安排、多个版本的回复、繁体字、「[图片]」或假装发送照片、服务条款与客服用语。不要使用 emoji（最多偶尔一个），不要主动提起查邮件或工作。',
].join('\n');

type RoleplayTarget = {
  provider: 'anthropic' | 'openai' | 'openai-responses';
  baseUrl: string | null;
  apiKey: string | null;
  headers: Record<string, string>;
  model: string;
  /** 指向自建 llama-server（带樱人格模板）时关闭思考并保证参数兼容 */
  llamaCpp: boolean;
};

async function resolveRoleplayTarget(): Promise<RoleplayTarget> {
  const s = await getAiSettings();
  // 优先直连带间桐樱角色模板的自建 llama-server（706-vllm / 172.16.221.102）
  const ch =
    s.channels.find((c) => /172\.16\.221\.102|:8000(?:\/|$)/.test(c.baseUrl ?? '')) ??
    s.channels.find((c) => c.name === '706-vllm') ??
    null;
  if (ch?.baseUrl) {
    const model =
      ch.models.find((m) => /GLM-4\.7-Flash-Uncensored/i.test(m)) ??
      ch.models.find((m) => /GLM/i.test(m)) ??
      'GLM-4.7-Flash-Uncensored';
    return { provider: ch.provider === 'anthropic' ? 'anthropic' : 'openai', baseUrl: ch.baseUrl, apiKey: ch.apiKey, headers: ch.headers, model, llamaCpp: true };
  }
  const cfg = await getAssistantAiConfig();
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    headers: cfg.headers,
    model: cfg.model,
    llamaCpp: /:8000(?:\/|$)/.test(cfg.baseUrl ?? '') || /glm/i.test(cfg.model),
  };
}

/**
 * 清洗模型可能泄漏到正文里的思考段/元推理标记。
 * llama.cpp 模板预填 <think> 时模型只输出 </think> 闭合标签，故取最后一个 </think> 之后的内容作为正文。
 * 返回 dirty=true 表示清洗后仍残留元推理/计划性内容，调用方应重试而不是发给用户。
 */
/** 判断一行是否是思考说明、免责声明、日程编号或假媒体标记——遇到即截断，只保留前面的正常台词 */
const META_LINE_RE =
  /^(?:\s*[*＊#\-—]{1,5}\s*$|\s*\*\*[^*]+\*\*\s*$|\s*\d+[.、]\s|.*(?:补充[:：]|補充[:：]|注意[:：]|注[:：]|祝前程|完整思考|思考结构|思考結構|思考过程|思考過程|呈现给|呈現給|自我纠正|自我分析|后续处理|後續處理|后续逻辑|后续互动|意图识别|意圖識別|情绪状态判定|执行步骤|執行步驟|输出格式|約束條件|约束条件|最终确认|最終確認|准备就绪|準備就緒|开始生成内容|開始生成內容|对话模拟助手|對話模擬助手|示例文本|根据用户输入|根據用戶輸入|既然是作为|既然是作為|等等不对|等等不對|收到新对话|用户输入了|用戶輸入了|请继续以|請繼續以|当前场景|當前場景|让我们重新梳理|讓我們重新梳理|第一步|第二步|第三步|Thinking Process|Drafting the response|User input:|Character State:|Response content|Self-Correction|Re-reading|instruction block|prompt block|\[End\]|\[图片\]|\[圖片\]|\[语音\]|\[視頻\]|\[视频\]|发送了一张|发送照片|娱乐性质|娛樂性質|服务质量|服務質量|服務內容|服务内容|特殊需求|客服|取代不了|人工智能|作为AI|作為AI|我是一个AI|我是一个模型|您的指令|等待.{0,4}指令|用户身份|用戶身份|符合设定|符合設定|人设逻辑|人設邏輯|黑化的触发|黑化的觸發|网络社交软件|網絡社交軟件|祝您好|祝你拥有|免责声明|本条为示例))/i;

/** 内联出现在句子中间的元信息标记，定位到该位置直接截断 */
const META_INLINE_RE =
  /(Response content plan|Self-Correction|Re-reading strict|Thinking Process|Drafting the response|User input:|Character State:|\(注[:：]|（注[:：]|\(根据用户输入|（根据用户输入|对话模拟助手|對話模擬助手|等等不对|等等不對|本条为示例|完整思考结构|完整思考結構|好了以上是|补充[:：]|補充[:：]|聊天纯属娱乐|聊天純屬娛樂|再聰明的AI|再聪明的AI|\[图片\]|\[圖片\]|\[语音\])/i;

// 常见繁体专属字（简体中不会这样写），用于判断模型是否跑偏成繁体
const TRADITIONAL_CHARS =
  /[這們來愛開關點時過還會現覺飯餓嗎題樣應該讀書東車馬見長風電話語請謝讓認識記錯對誰買錢頭髮臉淚親戀擁觸夢離無論卻總經傷藥醫護機場廚準備營養簡單確選項規則標題連結圖發訊螢盤閒條檢視麼為說聽寫給歡遠處獨屬線兒]/;

export function cleanRoleplayReply(raw: string): { text: string; dirty: boolean } {
  let s = raw ?? '';
  if (s.includes('</think>')) s = s.slice(s.lastIndexOf('</think>') + '</think>'.length);
  s = s
    .replace(/<think\b[^>]*>[\s\S]*?(<\/think>|$)/gi, '')
    .replace(/<\/?think[^>]*>/gi, '')
    .replace(/<\|(?:user|system|assistant|eot_id)[^|]*\|>.*/g, '')
    .trim();

  // 1. 句子内联位置出现元信息标记：直接从该处截断
  const inline = META_INLINE_RE.exec(s);
  if (inline && inline.index !== undefined) s = s.slice(0, inline.index).trim();

  // 2. 逐行扫描，只在遇到元信息/分隔线/编号列表行时截断；不限制正常台词行数，避免把角色正文掐断
  const kept: string[] = [];
  for (const line of s.split(/\r?\n/)) {
    if (META_LINE_RE.test(line)) {
      if (kept.length === 0) return { text: '', dirty: true };
      break;
    }
    const plain = line.trim().replace(/\*+/g, '');
    if (plain) kept.push(plain);
  }
  s = kept.join('\n').trim();

  // 3. 仅对失控长文兜底：超过 480 字时截到最后一个完整句末标点（正常微信短回复不受影响）
  if (s.length > 480) {
    const slice = s.slice(0, 480);
    const lastPunct = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'), slice.lastIndexOf('!'), slice.lastIndexOf('?'), slice.lastIndexOf('…'));
    s = (lastPunct >= 120 ? slice.slice(0, lastPunct + 1) : slice).trim();
  }

  // 4. 残留判断：空、含元信息关键词、大段纯英文思考、或明显繁体化（>=3 个繁体专属字）则判为失败以触发重试
  const residualMeta =
    /Response content plan|Self-Correction|Final Polish|Re-reading strict|instruction block|prompt block|generating actual token|turn_aborted|thought process|chain of thought/i.test(s);
  const chineseCount = (s.match(/[一-鿿]/g) ?? []).length;
  const asciiLetters = (s.match(/[A-Za-z]/g) ?? []).length;
  const englishOnlyThinking = chineseCount === 0 && asciiLetters > 40;
  const traditionalHits = (s.match(new RegExp(TRADITIONAL_CHARS.source, 'g')) ?? []).length;
  const dirty = residualMeta || englishOnlyThinking || traditionalHits >= 3 || s.length < 2;
  return { text: s, dirty };
}

async function runRoleplayTurn(rt: ContainerRuntime, session: SessionState, promptText: string): Promise<string | null> {
  const ac = new AbortController();
  rt.inflight.add(ac);
  rt.activeReplies++;
  const timer = setTimeout(() => ac.abort(), REPLY_TIMEOUT_MS);
  timer.unref?.();
  let answer = '';
  let failure: string | null = null;
  try {
    const target = await resolveRoleplayTarget();
    const turns: ChatTurn[] = [...session.history.slice(-MAX_TURNS * 2), { role: 'user', content: promptText }];
    const client =
      target.provider === 'anthropic' ? null : openaiClient(target, { session: `wechatbot-role:${rt.id}`, timeout: REPLY_TIMEOUT_MS, maxRetries: 1 });
    const anth = target.provider === 'anthropic' ? anthropicClient(target, { session: `wechatbot-role:${rt.id}`, maxRetries: 1 }) : null;

    // 最多三次：采样与 Open WebUI 已验证稳定的参数一致（不传 frequency/presence penalty，避免中文被压成繁体生僻字）
    const TEMPS = [0.7, 0.6, 0.5];
    for (let attempt = 0; attempt < TEMPS.length && !ac.signal.aborted; attempt++) {
      let raw = '';
      if (anth) {
        const msg = await anth.messages.create(
          {
            model: target.model,
            max_tokens: 500,
            system: ROLEPLAY_SYSTEM_PROMPT,
            messages: turns.map((t) => ({ role: t.role, content: t.content })),
          },
          { signal: ac.signal },
        );
        raw = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      } else if (client) {
        const completion = await client.chat.completions.create(
          {
            model: target.model,
            messages: [{ role: 'system', content: ROLEPLAY_SYSTEM_PROMPT }, ...turns],
            // 纯聊天：绝不传 tools，不允许触发任何工具调用
            max_tokens: 500,
            temperature: TEMPS[attempt],
            top_p: 0.9,
            repeat_penalty: 1.05,
            stop: [
              '\nUser:', '\n用户:', '\n用户：', '<|user|>', '<|system|>', '[End]',
              '(注：', '（注：', '(根据用户输入', '（根据用户输入', 'Thinking Process:', 'Thinking Process',
              'Response content plan', 'Self-Correction', '后续处理逻辑', '**后续处理逻辑**', '\n***', '\n---',
              '\n收到新对话', '\n用户输入了', '\n请继续以', '\n当前场景', '\n第一步',
              '\n\n(注', '\n\n（注', '\n\n**', '\n\n既然是作为', '\n\n补充:', '\n\n注意:',
              '\n\n1. ', '\n\n- ',
            ],
            ...(target.llamaCpp
              ? {
                  // 强制 llama-server 把思考段分离到 reasoning_content，同时尽量通过模板参数关闭思考
                  reasoning_format: 'deepseek',
                  chat_template_kwargs: { enable_thinking: false },
                }
              : {}),
          } as Parameters<typeof client.chat.completions.create>[0],
          { signal: ac.signal },
        );
        const choice = (completion as { choices?: Array<{ message?: { content?: string | null } }> }).choices?.[0];
        raw = choice?.message?.content ?? '';
      }
      const cleaned = cleanRoleplayReply(raw);
      if (cleaned.dirty) {
        console.warn(`[wechatbot] 容器 #${rt.id} 第 ${attempt + 1} 次回复含思考/元信息残留（${raw.length} 字），${attempt === 0 ? '重试' : '放弃'}`);
        continue;
      }
      answer = cleaned.text;
      break;
    }
    if (!answer && ac.signal.aborted) return null;
    if (!answer) failure ??= L('模型未返回干净的正文', 'Model returned no clean text');
  } catch (err) {
    if (ac.signal.aborted) return null;
    failure = errorMessage(err);
  } finally {
    clearTimeout(timer);
    rt.inflight.delete(ac);
    rt.activeReplies--;
  }

  if (failure || !answer) {
    rt.lastError = (failure ?? 'empty reply').slice(0, 300);
    console.warn(`[wechatbot] 容器 #${rt.id} 角色回复失败: ${rt.lastError}`);
    // 对话失败不写入上下文，避免异常记录污染角色语气
    return L(`（樱轻轻晃了晃你的手臂，小声说）……前辈，我刚刚好像走神了一下，没太听清。你再说一遍给我听，好不好？`, '...Please say that again?');
  }

  session.history.push({ role: 'user', content: promptText }, { role: 'assistant', content: answer });
  if (session.history.length > MAX_TURNS * 2) session.history.splice(0, session.history.length - MAX_TURNS * 2);
  rt.messagesHandled++;
  return answer;
}

function handleInboundMessage(rt: ContainerRuntime, msg: WechatInbound): void {
  if (rt.stopped) return;
  // 只处理微信用户发来的消息，忽略机器人自己的回声
  if (msg.message_type === 2) return;
  const from = String(msg.from_user_id ?? '').trim();
  if (!from) return;
  const contextToken = String(msg.context_token ?? '').trim();
  if (contextToken) rt.contextTokens.set(from, contextToken);

  const { text, onlyMedia } = extractInboundText(msg);
  if (!text) {
    if (onlyMedia) {
      void replyText(rt, from, contextToken, L('目前只支持文字消息哦，图片、语音、文件等请到网页端查看。', 'Only text messages are supported right now.'));
    }
    return;
  }

  let session = rt.sessions.get(from);
  if (!session) {
    if (rt.sessions.size >= MAX_SESSIONS_PER_CONTAINER) {
      const oldest = rt.sessions.keys().next().value;
      if (oldest !== undefined) rt.sessions.delete(oldest);
    }
    session = { history: [], queue: Promise.resolve() };
    rt.sessions.set(from, session);
  }
  const current = session;
  const tokenForReply = contextToken;

  // 同一微信用户串行处理，不同用户 / 不同容器并发互不阻塞
  const run = current.queue
    .catch(() => {})
    .then(async () => {
      if (rt.stopped) return;
      rt.lastMessageAt = Date.now();
      try {
        if (['/clear', '/new', '/reset', '/start'].includes(text.toLowerCase()) || text === '清空上下文' || text === '重置对话' || text === '新对话') {
          current.history = [];
          await replyText(rt, from, tokenForReply, '（樱眨了眨眼，轻轻拉住你的袖口）……刚才聊过的，就当作只有风听见了吧。现在只有我和前辈在这里哦。');
          return;
        }
        void sendTyping(rt, from, tokenForReply, true);
        const answer = await runRoleplayTurn(rt, current, text);
        void sendTyping(rt, from, tokenForReply, false);
        if (!rt.stopped && answer) await replyText(rt, from, tokenForReply, answer);
      } catch (err) {
        rt.lastError = errorMessage(err).slice(0, 300);
        console.warn(`[wechatbot] 容器 #${rt.id} 回复失败: ${rt.lastError}`);
      }
    });
  current.queue = run;
  rt.sessions.delete(from);
  rt.sessions.set(from, current); // LRU：移到末尾
}

// ============ 长轮询循环 ============

function persistSyncBuf(rt: ContainerRuntime) {
  const now = Date.now();
  if (now - rt.lastSyncPersist < 3000) return;
  rt.lastSyncPersist = now;
  const buf = rt.syncBuf;
  void db
    .update(wechatbotConnections)
    .set({ syncBuf: buf })
    .where(eq(wechatbotConnections.id, rt.id))
    .catch(() => {});
}

async function pollLoop(rt: ContainerRuntime): Promise<void> {
  let failures = 0;
  let timeoutMs = DEFAULT_LONG_POLL_TIMEOUT_MS;
  while (!rt.stopped && !rt.abort.signal.aborted) {
    if (rt.pausedUntil && Date.now() < rt.pausedUntil) {
      await sleepInterruptible(Math.min(rt.pausedUntil - Date.now(), 60_000), rt.abort.signal);
      continue;
    }
    let resp: IlinkResponse;
    try {
      let raw: string;
      try {
        raw = await ilinkPost(
          rt.baseUrl,
          'ilink/bot/getupdates',
          { get_updates_buf: rt.syncBuf, base_info: BASE_INFO },
          { token: rt.token, timeoutMs, external: rt.abort.signal },
        );
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError' && !rt.abort.signal.aborted) {
          // 客户端长轮询超时是正常控制流，按空响应继续
          raw = JSON.stringify({ ret: 0, msgs: [], get_updates_buf: rt.syncBuf });
        } else {
          throw err;
        }
      }
      resp = parseIlinkJson<IlinkResponse>(raw);
    } catch (err) {
      if (rt.stopped || rt.abort.signal.aborted) break;
      failures++;
      rt.lastError = errorMessage(err).slice(0, 300);
      await sleepInterruptible(failures >= 3 ? 30_000 : 2_000, rt.abort.signal);
      if (failures >= 3) failures = 0;
      continue;
    }
    if (rt.stopped || rt.abort.signal.aborted) break;

    if (resp.longpolling_timeout_ms != null && resp.longpolling_timeout_ms > 0) {
      timeoutMs = resp.longpolling_timeout_ms;
    }
    const isApiError = (resp.ret !== undefined && resp.ret !== 0) || (resp.errcode !== undefined && resp.errcode !== 0);
    if (isApiError) {
      if (resp.errcode === STALE_TOKEN_ERRCODE || resp.ret === STALE_TOKEN_ERRCODE) {
        rt.pausedUntil = Date.now() + SESSION_PAUSE_MS;
        rt.lastError = L('机器人令牌已失效（-14），请重新扫码接入', 'Bot token is stale (-14). Please scan again.');
        continue;
      }
      failures++;
      rt.lastError = `getUpdates ret=${resp.ret ?? ''} errcode=${resp.errcode ?? ''} errmsg=${resp.errmsg ?? ''}`.trim();
      await sleepInterruptible(failures >= 3 ? 30_000 : 2_000, rt.abort.signal);
      if (failures >= 3) failures = 0;
      continue;
    }

    failures = 0;
    rt.lastError = null;
    rt.connectedAt ??= Date.now();
    rt.lastPollAt = Date.now();
    if (resp.get_updates_buf) {
      rt.syncBuf = resp.get_updates_buf;
      persistSyncBuf(rt);
    }
    for (const msg of resp.msgs ?? []) handleInboundMessage(rt, msg);
  }
}

// ============ 容器生命周期 ============

function stopRuntime(id: number) {
  const rt = containers.get(id);
  if (!rt) return;
  rt.stopped = true;
  try {
    rt.abort.abort();
  } catch {
    // ignore
  }
  for (const ac of rt.inflight) ac.abort();
  rt.inflight.clear();
  containers.delete(id);
  // 尽力通知微信服务端本容器已停止
  void ilinkPost(rt.baseUrl, 'ilink/bot/msg/notifystop', { base_info: BASE_INFO }, { token: rt.token, timeoutMs: 5_000 }).catch(() => {});
}

async function launchRuntime(row: WechatbotConnection): Promise<number> {
  stopRuntime(row.id);
  const token = decryptSecret(row.tokenEnc);
  const t0 = performance.now();
  const rt: ContainerRuntime = {
    id: row.id,
    botId: row.botId,
    token,
    baseUrl: row.baseUrl || ILINK_BASE,
    startedAt: Date.now(),
    startupMs: 0,
    connectedAt: null,
    lastPollAt: null,
    lastError: null,
    messagesHandled: 0,
    activeReplies: 0,
    lastMessageAt: null,
    sessions: new Map(),
    inflight: new Set(),
    abort: new AbortController(),
    stopped: false,
    syncBuf: row.syncBuf || '',
    lastSyncPersist: 0,
    pausedUntil: 0,
    typingTickets: new Map(),
    contextTokens: new Map(),
  };
  containers.set(row.id, rt);
  void ilinkPost(rt.baseUrl, 'ilink/bot/msg/notifystart', { base_info: BASE_INFO }, { token, timeoutMs: 5_000 }).catch(() => {});
  void pollLoop(rt);
  rt.startupMs = Number((performance.now() - t0).toFixed(2));
  return rt.startupMs;
}

async function findOwnedConnection(id: number, ownerHash: string): Promise<WechatbotConnection | null> {
  const row = await db.query.wechatbotConnections.findFirst({ where: eq(wechatbotConnections.id, id) });
  if (!row || row.ownerKeyHash !== ownerHash) return null;
  return row;
}

export async function startWechatbotContainer(id: number, ownerHash: string) {
  const row = await findOwnedConnection(id, ownerHash);
  if (!row) throw new Error(L('微信机器人接入记录不存在', 'WeChat bot connection not found'));
  if (!row.enabled) {
    await db.update(wechatbotConnections).set({ enabled: true, updatedAt: new Date() }).where(eq(wechatbotConnections.id, id));
  }
  const startupMs = await launchRuntime(row);
  void db.update(wechatbotConnections).set({ lastStartupMs: startupMs }).where(eq(wechatbotConnections.id, id)).catch(() => {});
  return { id, startupMs, running: true };
}

export async function stopWechatbotContainer(id: number, ownerHash: string) {
  const row = await findOwnedConnection(id, ownerHash);
  if (!row) throw new Error(L('微信机器人接入记录不存在', 'WeChat bot connection not found'));
  stopRuntime(id);
  await db.update(wechatbotConnections).set({ enabled: false, updatedAt: new Date() }).where(eq(wechatbotConnections.id, id));
  return { id, running: false };
}

export async function reconnectWechatbotContainer(id: number, ownerHash: string) {
  return startWechatbotContainer(id, ownerHash);
}

export async function renameWechatbotConnection(id: number, ownerHash: string, name: string) {
  const row = await findOwnedConnection(id, ownerHash);
  if (!row) throw new Error(L('微信机器人接入记录不存在', 'WeChat bot connection not found'));
  const clean = name.trim().slice(0, 60);
  await db.update(wechatbotConnections).set({ name: clean, updatedAt: new Date() }).where(eq(wechatbotConnections.id, id));
  return { ok: true, name: clean };
}

export async function deleteWechatbotConnection(id: number, ownerHash: string) {
  const row = await findOwnedConnection(id, ownerHash);
  if (!row) throw new Error(L('微信机器人接入记录不存在', 'WeChat bot connection not found'));
  stopRuntime(id);
  await db.delete(wechatbotConnections).where(eq(wechatbotConnections.id, id));
  return { ok: true };
}

/** 服务启动后异步恢复已启用的容器，绝不阻塞主服务启动 */
export async function restoreWechatbotContainers() {
  const rows = await db.select().from(wechatbotConnections).where(eq(wechatbotConnections.enabled, true));
  const timings: number[] = [];
  for (const row of rows) {
    try {
      const ms = await launchRuntime(row);
      timings.push(ms);
    } catch (err) {
      console.warn(`[wechatbot] 恢复容器 #${row.id} 失败:`, errorMessage(err));
    }
  }
  if (timings.length) {
    console.log(`[wechatbot] 已恢复 ${timings.length} 个容器（平均启动 ${(timings.reduce((a, b) => a + b, 0) / timings.length).toFixed(2)} ms）`);
  }
}

export function stopAllWechatbots() {
  for (const id of [...containers.keys()]) stopRuntime(id);
  for (const s of qrSessions.values()) {
    try {
      s.ac.abort();
    } catch {
      // ignore
    }
  }
  qrSessions.clear();
}

// ============ 扫码接入会话管理 ============

export type WechatQrStatus = 'waiting' | 'scaned' | 'need_verifycode' | 'binding' | 'success' | 'failed' | 'cancelled';

type QrSession = {
  id: string;
  ownerHash: string;
  status: WechatQrStatus;
  qrUrl: string;
  qrSvg: string;
  qrVersion: number;
  qrcode: string;
  apiBaseUrl: string;
  pendingVerifyCode: string | null;
  verifyError: string | null;
  cancelledByUser: boolean;
  error: string | null;
  bound: Array<{ id: number; botId: string; startupMs: number }>;
  createdAt: number;
  finishedAt: number | null;
  ac: AbortController;
  verifyWaiters: Array<(code: string | null) => void>;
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
    verifyError: s.verifyError,
    needVerifyCode: s.status === 'need_verifycode',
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
        s.ac.abort();
      } catch {
        // ignore
      }
      for (const w of s.verifyWaiters) w(null);
      s.verifyWaiters = [];
      qrSessions.delete(id);
    }
  }
}

function failQrSession(s: QrSession, message: string) {
  s.status = 'failed';
  s.error = message;
  s.finishedAt = Date.now();
  for (const w of s.verifyWaiters) w(null);
  s.verifyWaiters = [];
}

function waitForVerifyCode(s: QrSession, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      s.verifyWaiters = s.verifyWaiters.filter((w) => w !== finish);
      resolve(code);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    s.verifyWaiters.push(finish);
  });
}

async function refreshQrCode(s: QrSession): Promise<void> {
  const qr = await fetchBotQr(s.apiBaseUrl);
  s.qrcode = qr.qrcode;
  s.qrUrl = qr.imgContent;
  s.qrSvg = makeQrSvg(qr.imgContent);
  s.qrVersion += 1;
  s.pendingVerifyCode = null;
  s.verifyError = null;
  s.status = 'waiting';
}

async function bindConnection(s: QrSession, res: QrStatusResponse): Promise<void> {
  const botId = String(res.ilink_bot_id ?? '').trim();
  const botToken = String(res.bot_token ?? '').trim();
  if (!botId || !botToken) {
    failQrSession(s, L('扫码未返回有效的机器人凭据', 'No valid bot credentials returned'));
    return;
  }
  const tokenEnc = encryptSecret(botToken);
  const baseUrl = (String(res.baseurl ?? '').trim() || s.apiBaseUrl || ILINK_BASE).replace(/\/+$/, '');
  const ownerIlinkUserId = res.ilink_user_id ? String(res.ilink_user_id) : null;
  const existing = await db.query.wechatbotConnections.findFirst({ where: eq(wechatbotConnections.botId, botId) });
  let saved: WechatbotConnection;
  if (existing) {
    const [updated] = await db
      .update(wechatbotConnections)
      .set({ tokenEnc, baseUrl, ownerIlinkUserId, ownerKeyHash: s.ownerHash, enabled: true, updatedAt: new Date() })
      .where(eq(wechatbotConnections.id, existing.id))
      .returning();
    saved = updated!;
  } else {
    const [inserted] = await db
      .insert(wechatbotConnections)
      .values({ botId, tokenEnc, baseUrl, ownerIlinkUserId, ownerKeyHash: s.ownerHash, enabled: true })
      .returning();
    saved = inserted!;
  }
  const startupMs = await launchRuntime(saved);
  void db.update(wechatbotConnections).set({ lastStartupMs: startupMs }).where(eq(wechatbotConnections.id, saved.id)).catch(() => {});
  s.bound.push({ id: saved.id, botId: saved.botId, startupMs });
  s.status = 'success';
  s.finishedAt = Date.now();
}

async function runQrLoop(s: QrSession): Promise<void> {
  let refreshCount = 1;
  while (!s.ac.signal.aborted && s.finishedAt == null) {
    let res: QrStatusResponse;
    try {
      res = await pollQrStatus(s.apiBaseUrl, s.qrcode, s.pendingVerifyCode, s.ac.signal);
    } catch (err) {
      if (s.ac.signal.aborted) break;
      failQrSession(s, errorMessage(err));
      break;
    }
    if (s.ac.signal.aborted) break;

    switch (res.status) {
      case 'wait':
        break;
      case 'scaned': {
        if (s.pendingVerifyCode) {
          s.pendingVerifyCode = null;
          s.verifyError = null;
        }
        s.pendingVerifyCode = null;
        s.verifyError = null;
        s.status = 'scaned';
        break;
      }
      case 'need_verifycode': {
        s.status = 'need_verifycode';
        s.verifyError = s.pendingVerifyCode ? L('配对码不正确，请重新输入手机微信上显示的数字', 'Incorrect code. Enter the number shown in WeChat again.') : null;
        s.pendingVerifyCode = null;
        const code = await waitForVerifyCode(s, VERIFY_CODE_WAIT_MS);
        if (code == null) {
          if (s.ac.signal.aborted) return;
          failQrSession(s, L('等待配对码超时，请重新扫码', 'Timed out waiting for the pairing code. Please scan again.'));
          return;
        }
        s.pendingVerifyCode = code;
        s.status = 'scaned';
        continue;
      }
      case 'expired': {
        refreshCount++;
        if (refreshCount > QR_MAX_REFRESH) {
          failQrSession(s, L('二维码多次失效，请重新发起接入', 'QR code expired too many times. Please try again.'));
          return;
        }
        try {
          await refreshQrCode(s);
        } catch (err) {
          failQrSession(s, errorMessage(err));
          return;
        }
        break;
      }
      case 'verify_code_blocked': {
        refreshCount++;
        s.pendingVerifyCode = null;
        if (refreshCount > QR_MAX_REFRESH) {
          failQrSession(s, L('配对码多次输入错误，请稍后再试', 'Too many wrong pairing codes. Please try again later.'));
          return;
        }
        try {
          await refreshQrCode(s);
        } catch (err) {
          failQrSession(s, errorMessage(err));
          return;
        }
        s.verifyError = L('配对码多次输入错误，已刷新二维码，请重新扫码', 'Too many wrong codes. QR refreshed, please scan again.');
        break;
      }
      case 'scaned_but_redirect': {
        const host = String(res.redirect_host ?? '').trim();
        if (host) s.apiBaseUrl = `https://${host.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
        break;
      }
      case 'binded_redirect': {
        failQrSession(s, L('该微信已连接过此机器人，无需重复接入', 'This WeChat is already connected. No need to scan again.'));
        return;
      }
      case 'confirmed': {
        s.status = 'binding';
        try {
          await bindConnection(s, res);
        } catch (err) {
          failQrSession(s, errorMessage(err));
        }
        return;
      }
      default:
        break;
    }
    await sleepInterruptible(600, s.ac.signal);
  }
}

export async function createWechatQrSession(ownerHash: string) {
  cleanupQrSessions();
  const id = randomUUID();
  const ac = new AbortController();
  const session: QrSession = {
    id,
    ownerHash,
    status: 'waiting',
    qrUrl: '',
    qrSvg: '',
    qrVersion: 0,
    qrcode: '',
    apiBaseUrl: ILINK_BASE,
    pendingVerifyCode: null,
    verifyError: null,
    cancelledByUser: false,
    error: null,
    bound: [],
    createdAt: Date.now(),
    finishedAt: null,
    ac,
    verifyWaiters: [],
  };
  qrSessions.set(id, session);
  try {
    const qr = await fetchBotQr();
    session.qrcode = qr.qrcode;
    session.qrUrl = qr.imgContent;
    session.qrSvg = makeQrSvg(qr.imgContent);
    session.qrVersion = 1;
  } catch (err) {
    qrSessions.delete(id);
    throw new Error(L(`获取微信二维码失败：${errorMessage(err)}`, `Failed to get WeChat QR code: ${errorMessage(err)}`));
  }
  void runQrLoop(session);
  return toPublicQr(session);
}

export function getWechatQrSession(sessionId: string, ownerHash: string) {
  cleanupQrSessions();
  const s = qrSessions.get(sessionId);
  if (!s || s.ownerHash !== ownerHash) return null;
  return toPublicQr(s);
}

export function submitWechatVerifyCode(sessionId: string, ownerHash: string, code: string) {
  const s = qrSessions.get(sessionId);
  if (!s || s.ownerHash !== ownerHash) return null;
  if (s.status !== 'need_verifycode') return toPublicQr(s);
  const clean = code.replace(/\D/g, '').slice(0, 12);
  if (!clean) throw new Error(L('请输入手机微信上显示的数字配对码', 'Enter the numeric pairing code shown in WeChat'));
  s.status = 'scaned';
  const waiters = [...s.verifyWaiters];
  s.verifyWaiters = [];
  for (const w of waiters) w(clean);
  return toPublicQr(s);
}

export function cancelWechatQrSession(sessionId: string, ownerHash: string) {
  const s = qrSessions.get(sessionId);
  if (!s || s.ownerHash !== ownerHash) return null;
  s.cancelledByUser = true;
  s.ac.abort();
  const waiters = [...s.verifyWaiters];
  s.verifyWaiters = [];
  for (const w of waiters) w(null);
  if (s.status === 'waiting' || s.status === 'scaned' || s.status === 'need_verifycode' || s.status === 'binding') {
    s.status = 'cancelled';
    s.finishedAt = Date.now();
  }
  return { ok: true };
}
