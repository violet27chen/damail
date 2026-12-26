import { and, eq, inArray } from 'drizzle-orm';
import { isTag, isText, type AnyNode, type Text } from 'domhandler';
import { convert as htmlToText } from 'html-to-text';
import { parseDocument } from 'htmlparser2';
import { z } from 'zod';
import { db } from '../db/index.js';
import { messages, messageTranslations, type MessageTranslation } from '../db/schema.js';
import { L } from '../i18n/index.js';
import { prompt } from './catalog.js';
import { checkAiBudget } from './ai-budget.js';
import { ActionError } from './actions.js';
import { generateJson, getAiSettings, getTranslateAiConfig } from './ai.js';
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

  // 相同的文字只翻一次；主题作为第 0 项放在第一批里一起翻
  const unique = [...new Set(nodes.map((n) => n.data.trim()))];
  const idOf = new Map(unique.map((text, i) => [text, String(i + 1)]));
  const items = [{ id: '0', text: subject }, ...unique.map((text) => ({ id: idOf.get(text)!, text }))].filter((it) => it.text.trim());
  const groups = batches(items);
  const translated = new Map<string, string>();
  for (let i = 0; i < groups.length; i += CONCURRENCY) {
    await Promise.all(
      groups.slice(i, i + CONCURRENCY).map(async (group) => {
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
    for (let i = 0; i < retryGroups.length; i += CONCURRENCY) {
      await Promise.all(
        retryGroups.slice(i, i + CONCURRENCY).map(async (group) => {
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

/** 翻译一封邮件并保存；已经翻译过的直接返回，force 时重新翻译 */
export async function translateMessage(scope: Scope, messageId: number, opts: { force?: boolean; budgetConfirmed?: boolean } = {}) {
  const m = await db.query.messages.findFirst({ where: eq(messages.id, messageId) });
  if (!m || !inScope(scope, m.accountId)) return null;
  const cfg = await getTranslateAiConfig();
  if (!opts.force) {
    const saved = await db.query.messageTranslations.findFirst({
      where: and(eq(messageTranslations.messageId, m.id), eq(messageTranslations.language, cfg.language)),
    });
    if (saved) return brief(saved);
  }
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
