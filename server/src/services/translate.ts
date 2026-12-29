import { and, desc, eq, gte, inArray, isNull, not, sql } from 'drizzle-orm';
import { isTag, isText, type AnyNode, type Text } from 'domhandler';
import { convert as htmlToText } from 'html-to-text';
import { parseDocument } from 'htmlparser2';
import { z } from 'zod';
import { db } from '../db/index.js';
import { folders, jobs, messages, messageTranslations, type Message, type MessageTranslation } from '../db/schema.js';
import { L } from '../i18n/index.js';
import { prompt } from './catalog.js';
import { AiBudgetExceeded, checkAiBudget } from './ai-budget.js';
import { ActionError } from './actions.js';
import { generateJson, getAiSettings, getTranslateAiConfig, isOllamaChannel } from './ai.js';
import { isIgnoredSql } from './contacts.js';
import { enqueue, registerJob } from './jobs.js';
import { inScope, type Scope } from './mail.js';
import { errorMessage } from '../lib/db-errors.js';

type TranslateConfig = Awaited<ReturnType<typeof getTranslateAiConfig>>;

// 纯文本邮件太长时只翻前面一段，避免输出被截断
const MAX_TEXT_CHARS = 12_000;
// HTML 邮件按文字片段分批翻译：控制每批字数和条数，避免小模型面对上百项漏返回 id；超总量的片段保留原文
const BATCH_CHARS = 2_000;
const BATCH_ITEMS = 40;
const RETRY_BATCH_ITEMS = 20;
const MAX_HTML_CHARS = 40_000;
const CONCURRENCY = 4;

// 系统提示词在 prompts 表（translate.text / translate.segment），按当前语言取

const textSchema = z.object({ subject: z.string(), body: z.string() });
// id 允许模型误输出为数字时自动转成字符串，避免整批 schema 校验失败
const segmentSchema = z.object({ items: z.array(z.object({ id: z.coerce.string(), text: z.string() })) });

export type TranslationBrief = Pick<MessageTranslation, 'language' | 'subject' | 'body' | 'html' | 'model' | 'createdAt'>;

const brief = (t: MessageTranslation): TranslationBrief => ({
  language: t.language,
  subject: t.subject,
  body: t.body,
  html: t.html,
  model: t.model,
  createdAt: t.createdAt,
});

/** 会话详情里附带当前目标语言的译文 */
export async function translationsFor(messageIds: number[]) {
  if (!messageIds.length) return new Map<number, TranslationBrief>();
  const { translateLanguage } = await getAiSettings();
  const rows = await db
    .select()
    .from(messageTranslations)
    .where(and(inArray(messageTranslations.messageId, messageIds), eq(messageTranslations.language, translateLanguage)));
  return new Map(rows.map((r) => [r.messageId, brief(r)]));
}

async function run<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (err) {
    throw new ActionError(L(`翻译失败：${errorMessage(err)}`, `Translation failed: ${errorMessage(err)}`));
  }
}

/** 纯文本邮件：整段翻译，要求逐行对应 */
async function translateText(cfg: TranslateConfig, subject: string, text: string) {
  const body = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n…（正文过长，后续内容未翻译）` : text;
  const user = [`目标语言：${cfg.language}`, '', '<subject>', subject, '</subject>', '', '<email_body>', body, '</email_body>'].join('\n');
  const out = await run(() =>
    generateJson(prompt('translate.text'), user, textSchema, {
      purpose: 'translate',
      shape: '{"subject": "译文主题", "body": "译文正文"}',
      maxTokens: 16_000,
      effort: 'low',
      config: cfg,
    }),
  );
  return { subject: out.subject.trim(), body: out.body.trim(), html: null };
}

// 这些标签里的文字不显示或不该翻译
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript', 'code']);
const CJK = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;
const ONLY_LINK = /^(https?:\/\/\S+|[\w.+-]+@[\w-]+(\.[\w-]+)+)$/i;

function collectText(nodes: AnyNode[], out: Text[]) {
  for (const n of nodes) {
    if (isText(n)) {
      const t = n.data.trim();
      if (t && /\p{L}/u.test(t) && !ONLY_LINK.test(t)) out.push(n);
    } else if (isTag(n) && !SKIP_TAGS.has(n.name.toLowerCase())) collectText(n.children, out);
  }
}

/** 把片段按字数和条数分批；超过总上限的片段不翻译 */
function batches(items: Array<{ id: string; text: string }>, maxItems = BATCH_ITEMS, maxChars = BATCH_CHARS) {
  const result: Array<typeof items> = [];
  let cur: typeof items = [];
  let size = 0;
  let total = 0;
  for (const it of items) {
    total += it.text.length;
    if (total > MAX_HTML_CHARS) break;
    if (cur.length && (size + it.text.length > maxChars || cur.length >= maxItems)) {
      result.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(it);
    size += it.text.length;
  }
  if (cur.length) result.push(cur);
  return result;
}

async function translateSegmentGroup(cfg: TranslateConfig, group: Array<{ id: string; text: string }>) {
  const out = await run(() =>
    generateJson(prompt('translate.segment'), `目标语言：${cfg.language}\n\n${JSON.stringify(group)}`, segmentSchema, {
      purpose: 'translate',
      shape: '{"items": [{"id": "片段 id", "text": "译文"}]}',
      maxTokens: 16_000,
      effort: 'low',
      config: cfg,
    }),
  );
  const validIds = new Set(group.map((it) => it.id));
  const map = new Map<string, string>();
  for (const it of out.items) {
    // 只采纳本批请求里的 id，忽略模型自行编造或合并后改写的 id
    if (validIds.has(it.id) && it.text.trim()) map.set(it.id, it.text);
  }
  return map;
}

function escapeHtmlText(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
}

/** HTML 邮件：在原字符串上原位替换文字节点内容，不重排/重序列化 HTML，标签、样式、布局属性完全保持原样 */
async function translateHtml(cfg: TranslateConfig, subject: string, html: string) {
  const doc = parseDocument(html, { withStartIndices: true, withEndIndices: true });
  const nodes: Text[] = [];
  collectText(doc.children, nodes);

  // 本地 Ollama 一个模型同时只处理一个请求：并发发多批只会排队占住模型，拖慢用户正在等的助手和翻译
  const batchConcurrency = isOllamaChannel(cfg) ? 1 : CONCURRENCY;

  // 相同的文字只翻一次；主题作为第 0 项放在第一批里一起翻
  const unique = [...new Set(nodes.map((n) => n.data.trim()))];
  const idOf = new Map(unique.map((text, i) => [text, String(i + 1)]));
  const items = [{ id: '0', text: subject }, ...unique.map((text) => ({ id: idOf.get(text)!, text }))].filter((it) => it.text.trim());
  const groups = batches(items);
  const translated = new Map<string, string>();
  for (let i = 0; i < groups.length; i += batchConcurrency) {
    await Promise.all(
      groups.slice(i, i + batchConcurrency).map(async (group) => {
        const part = await translateSegmentGroup(cfg, group);
        for (const [id, text] of part) translated.set(id, text);
      }),
    );
  }

  // 小模型长列表容易漏返回部分 id（导致只翻到标题、正文留原文）：对漏项拆成小批补翻最多两轮
  for (let round = 0; round < 2; round++) {
    const missing = items.filter((it) => !translated.get(it.id)?.trim());
    if (!missing.length) break;
    const retryGroups = batches(missing, RETRY_BATCH_ITEMS, BATCH_CHARS);
    for (let i = 0; i < retryGroups.length; i += batchConcurrency) {
      await Promise.all(
        retryGroups.slice(i, i + batchConcurrency).map(async (group) => {
          const part = await translateSegmentGroup(cfg, group);
          for (const [id, text] of part) translated.set(id, text);
        }),
      );
    }
  }

  const replacements: Array<{ start: number; end: number; html: string }> = [];
  for (const n of nodes) {
    const src = n.data.trim();
    const t = translated.get(idOf.get(src)!);
    if (!t) continue;
    // 保留原来首尾的空白，避免和相邻的链接、加粗粘在一起；译文边上是中日韩文字时不需要空格
    const [, lead, , trail] = n.data.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    const text = t.trim();
    const val = `${CJK.test(text[0] ?? '') ? '' : lead}${text}${CJK.test(text.at(-1) ?? '') ? '' : trail}`;
    if (typeof n.startIndex !== 'number' || typeof n.endIndex !== 'number' || n.startIndex < 0 || n.endIndex < n.startIndex) continue;
    replacements.push({ start: n.startIndex, end: n.endIndex + 1, html: escapeHtmlText(val) });
  }
  // 从后往前替换，前面的下标不受影响
  replacements.sort((a, b) => b.start - a.start);
  let out = html;
  for (const r of replacements) out = out.slice(0, r.start) + r.html + out.slice(r.end);
  return {
    subject: (translated.get('0') ?? subject).trim(),
    body: htmlToText(out, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }] }),
    html: out,
  };
}

// 同一封邮件同一目标语言同时只跑一次翻译：后台预缓存和用户打开邮件可能同时触发
const inflight = new Map<string, Promise<TranslationBrief | null>>();

async function runTranslation(m: Message, cfg: TranslateConfig, opts: { budgetConfirmed?: boolean }) {
  if (!cfg.enabled) throw new ActionError(L('AI 未启用，请先在「智能 › 模型配置」里启用', 'AI is not enabled. Turn it on under AI › Models'), 400);
  if (!cfg.apiKey) throw new ActionError(L('翻译用的渠道还没有 API Key', 'The translation channel has no API key'), 400);

  await checkAiBudget(opts.budgetConfirmed);
  const res = m.htmlBody ? await translateHtml(cfg, m.subject, m.htmlBody) : await translateText(cfg, m.subject, (m.textBody ?? '').trim());
  const row = { messageId: m.id, language: cfg.language, ...res, model: cfg.model, createdAt: new Date() };
  await db
    .insert(messageTranslations)
    .values(row)
    .onConflictDoUpdate({ target: [messageTranslations.messageId, messageTranslations.language], set: row });
  return brief(row);
}

/** 翻译一封邮件并保存；已经翻译过的直接返回，force 时重新翻译 */
export async function translateMessage(scope: Scope, messageId: number, opts: { force?: boolean; budgetConfirmed?: boolean } = {}) {
  const m = await db.query.messages.findFirst({ where: eq(messages.id, messageId) });
  if (!m || !inScope(scope, m.accountId)) return null;
  const cfg = await getTranslateAiConfig();
  if (opts.force) return runTranslation(m, cfg, opts);

  const saved = await db.query.messageTranslations.findFirst({
    where: and(eq(messageTranslations.messageId, m.id), eq(messageTranslations.language, cfg.language)),
  });
  if (saved) return brief(saved);

  const key = `${m.id}:${cfg.language}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = runTranslation(m, cfg, opts).finally(() => {
    if (inflight.get(key) === task) inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

// 预缓存翻译：新邮件入站和定时扫描把译文提前生成好，打开邮件直接命中缓存，不用等模型
// 本地模型一次只能跑一个请求，预缓存必须限流，否则会把队列塞满、拖慢助手的实时对话
const ALL: Scope = { accountIds: null };
const TRANSLATE_JOB = 'translate_message';
// 只预先翻译收件箱里最近这些天的邮件；更早的打开时仍会按需翻译
const PRECACHE_DAYS = 3;
const PRECACHE_BATCH = 2;
// 队列里最多同时排这么多封预翻译任务，避免一次堆积太多
const PRECACHE_MAX_ACTIVE = 2;
const PRECACHE_INTERVAL_MS = 2 * 60_000;
const IN_INBOX = sql`(${folders.specialUse} = '\\Inbox' OR upper(${folders.path}) = 'INBOX')`;
const hasActiveTranslateJob = sql`EXISTS (SELECT 1 FROM jobs WHERE jobs.type = ${TRANSLATE_JOB} AND jobs.status IN ('queued', 'running') AND (jobs.payload->>'messageId')::bigint = ${messages.id})`;

/** 翻译未启用或渠道没有 Key 时不排队，免得队列里堆无用任务 */
async function translationReady() {
  const cfg = await getTranslateAiConfig();
  return cfg.enabled && cfg.apiKey ? cfg : null;
}

/** 新邮件处理完后调用：近期收件箱邮件提前翻译，已有译文或已在排队时跳过 */
export async function queuePreTranslate(messageId: number) {
  const cfg = await translationReady();
  if (!cfg) return false;
  const saved = await db.query.messageTranslations.findFirst({
    columns: { messageId: true },
    where: and(eq(messageTranslations.messageId, messageId), eq(messageTranslations.language, cfg.language)),
  });
  if (saved) return false;
  const active = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, TRANSLATE_JOB),
        inArray(jobs.status, ['queued', 'running']),
        sql`(${jobs.payload}->>'messageId')::bigint = ${messageId}`,
      ),
    )
    .limit(1);
  if (active.length) return false;
  await enqueue(TRANSLATE_JOB, { messageId });
  return true;
}

/** 扫描收件箱里近期还没译文的邮件，补排队预翻译；每次只排一小批，由定时器反复执行 */
export async function backfillTranslations(limit = PRECACHE_BATCH) {
  const cfg = await translationReady();
  if (!cfg) return { queued: 0 };
  const [active] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(and(eq(jobs.type, TRANSLATE_JOB), inArray(jobs.status, ['queued', 'running'])));
  const room = PRECACHE_MAX_ACTIVE - (active?.n ?? 0);
  if (room <= 0) return { queued: 0 };
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(folders, eq(folders.id, messages.folderId))
    .leftJoin(messageTranslations, and(eq(messageTranslations.messageId, messages.id), eq(messageTranslations.language, cfg.language)))
    .where(
      and(
        isNull(messageTranslations.messageId),
        IN_INBOX,
        gte(messages.date, new Date(Date.now() - PRECACHE_DAYS * 86400_000)),
        sql`(coalesce(${messages.htmlBody}, '') <> '' OR coalesce(${messages.textBody}, '') <> '')`,
        not(isIgnoredSql(sql`${messages.fromAddress}`)),
        sql`NOT (${hasActiveTranslateJob})`,
      ),
    )
    .orderBy(desc(messages.date))
    .limit(Math.min(limit, room, 100));
  // 稍微延后一点执行，让新邮件的分析任务先跑
  for (const r of rows) await enqueue(TRANSLATE_JOB, { messageId: r.id }, 3000);
  return { queued: rows.length };
}

/** 启动时清掉上次遗留的预翻译积压任务（旧版本可能一次排了几十封），重新按新限流节奏扫描 */
export async function resetTranslateBacklog() {
  await db.delete(jobs).where(and(eq(jobs.type, TRANSLATE_JOB), eq(jobs.status, 'queued')));
}

let precacheTimer: NodeJS.Timeout | null = null;
let precacheFirst: NodeJS.Timeout | null = null;

export function startTranslatePrecache() {
  const scan = () =>
    void backfillTranslations()
      .then((r) => r.queued && console.log(`[translate] 预缓存排队 ${r.queued} 封邮件`))
      .catch((err) => console.warn('[translate] 预缓存扫描失败', errorMessage(err)));
  precacheFirst = setTimeout(scan, 15_000);
  precacheFirst.unref?.();
  precacheTimer = setInterval(scan, PRECACHE_INTERVAL_MS);
  precacheTimer.unref?.();
}

export function stopTranslatePrecache() {
  if (precacheFirst) clearTimeout(precacheFirst);
  if (precacheTimer) clearInterval(precacheTimer);
  precacheFirst = null;
  precacheTimer = null;
}

// 预翻译任务串行执行：同一时刻只让一封邮件占用本地模型，给实时对话和打开邮件留出响应
let translateJobChain: Promise<unknown> = Promise.resolve();

function runPreTranslateJob(payload: Record<string, unknown>) {
  const task = translateJobChain.then(() => preTranslateOne(payload));
  translateJobChain = task.catch(() => {});
  return task;
}

async function preTranslateOne(payload: Record<string, unknown>) {
  const messageId = Number(payload.messageId);
  if (!Number.isFinite(messageId)) return { skipped: 'bad messageId' };
  const cfg = await translationReady();
  if (!cfg) return { skipped: '翻译未启用' };
  try {
    const res = await translateMessage(ALL, messageId, { budgetConfirmed: payload.budgetConfirmed === true });
    return res ? { translated: true, language: res.language, model: res.model } : { skipped: '邮件已不存在' };
  } catch (err) {
    if (err instanceof AiBudgetExceeded) return { skipped: 'budget_paused' };
    console.warn(`[translate] 预缓存邮件 ${messageId} 失败：${errorMessage(err)}`);
    return { error: errorMessage(err) };
  }
}

registerJob(TRANSLATE_JOB, runPreTranslateJob, 2);
