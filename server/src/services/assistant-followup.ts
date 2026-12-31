import { generateText, getAssistantAiConfig, openaiClient, openaiReasoningEffort, type AiConfig, type AssistantOverride } from './ai.js';
import { setOpenAIResponsesUsage, setOpenAIUsage, trackAi, type AiUsage } from './ai-usage.js';
import { L } from '../i18n/index.js';

const FOLLOWUP_TOOL = {
  type: 'function' as const,
  name: 'submit_followups',
  description: 'Submit 3 short follow-up question suggestions related to the latest reply.',
  parameters: {
    type: 'object',
    properties: { suggestions: { type: 'array', items: { type: 'string' }, description: '3 short follow-up questions' } },
    required: ['suggestions'],
    additionalProperties: false,
  },
  strict: false,
};

/**
 * 生成用于追问补全的原始文本（优先 JSON 数组）。
 * Codex 类中转网关（如 pirten）要求 stream=true 且带 tools 的函数调用，普通聊天请求会 400，
 * 所以 openai-responses 渠道通过提交函数工具参数的方式拿结构化追问。
 */
async function requestRaw(c: AiConfig, system: string, user: string, signal: AbortSignal): Promise<string> {
  if (c.provider === 'anthropic') {
    return generateText(system, user, { purpose: 'assistant', maxTokens: 200, config: c });
  }
  return trackAi(c, 'assistant', async (usage: AiUsage) => {
    const client = openaiClient(c, { session: 'assistant', maxRetries: 0 });
    if (c.provider === 'openai-responses') {
      const stream = await client.responses.create(
        {
          model: c.model,
          instructions: system,
          input: user,
          tools: [FOLLOWUP_TOOL],
          stream: true,
          store: false,
        },
        { signal },
      );
      let text = '';
      let args = '';
      let argsDone = '';
      for await (const ev of stream) {
        if (ev.type === 'response.output_text.delta' && ev.delta) {
          text += ev.delta;
        } else if (ev.type === 'response.function_call_arguments.delta' && ev.delta) {
          args += ev.delta;
        } else if (ev.type === 'response.function_call_arguments.done' && typeof ev.arguments === 'string') {
          argsDone = ev.arguments;
        } else if (ev.type === 'response.completed' && ev.response) {
          setOpenAIResponsesUsage(usage, ev.response.usage);
          if (!argsDone && !args && Array.isArray(ev.response.output)) {
            const fc = ev.response.output.find((item) => item.type === 'function_call');
            if (fc && fc.type === 'function_call' && typeof fc.arguments === 'string') argsDone = fc.arguments;
          }
        }
      }
      return (argsDone || args || text).trim();
    }
    const stream = await client.chat.completions.create(
      {
        model: c.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: true,
        ...openaiReasoningEffort(c),
      },
      { signal },
    );
    let text = '';
    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) text += delta;
      if (chunk.usage) setOpenAIUsage(usage, chunk.usage);
    }
    return text.trim();
  });
}

/** 从模型输出里解析出追问列表：兼容 {"suggestions":[...]}、字符串数组、JSON 代码块、逐行文本 */
function parseSuggestions(raw: string): string[] {
  let list: string[] = [];
  const stripped = raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  if (stripped.startsWith('{') || stripped.startsWith('[')) {
    try {
      const parsed = JSON.parse(stripped) as unknown;
      if (Array.isArray(parsed)) list = parsed.map((x) => String(x));
      else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const arr = Array.isArray(obj.suggestions)
          ? obj.suggestions
          : Object.values(obj).find((v) => Array.isArray(v));
        if (Array.isArray(arr)) list = arr.map((x) => String(x));
      }
    } catch {
      // 不是合法 JSON 就按行解析
    }
  }
  if (!list.length) list = stripped.split(/\r?\n/);
  const out: string[] = [];
  for (const line of list) {
    const clean = String(line)
      .replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '')
      .replace(/^["“「『]+|["”」』]+$/g, '')
      .replace(/^问题\s*\d+\s*[:：]\s*/, '')
      .trim();
    if (clean.length < 2 || clean.length > 60) continue;
    if (out.includes(clean)) continue;
    out.push(clean);
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * 根据最新一轮问答生成输入框的灰色追问补全（类似 ChatGPT 回复后的建议问题）。
 * 独立小请求，不阻塞回答流；失败或超时返回空数组，界面回退到平台预设。
 */
export async function generateFollowUps(
  override: AssistantOverride,
  question: string,
  answer: string,
): Promise<{ items: string[]; error?: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12_000);
  timer.unref?.();
  try {
    const cfg = await getAssistantAiConfig(override);
    const config: AiConfig = { ...cfg, effort: cfg.effort ?? 'medium' };
    const viaTool = config.provider === 'openai-responses';
    const system = viaTool
      ? L(
          '你是编程/办公助手里的建议生成器。请调用 submit_followups 工具，提交 3 个用户接下来最可能继续追问的简短问题。问题必须紧扣给定助手回答里的具体内容（邮件主题、账单金额、日期、统计数据、提到的事项等），口语化、具体可问，每个问题 4~22 个字，三个问题方向不重复。',
          'You generate follow-up suggestions for a work assistant. Call submit_followups with 3 short questions the user is most likely to ask next, tied to specific details in the given reply (subjects, amounts, dates, numbers, action items), 3-12 words each, distinct directions.',
        )
      : L(
          '根据用户刚才的问题和助手的回答，预测用户接下来最想继续追问的 3 个简短问题。要求：紧扣回答里的具体内容（如邮件主题、账单金额、日期、统计数据、提到的事项等），口语化、具体可问，每条 4~22 个字，三条方向不重复，只输出一个 JSON 对象，格式 {"suggestions":["问题1","问题2","问题3"]}，不要其他内容。',
          'Based on the user question and assistant reply, predict the 3 short follow-up questions the user most likely wants to ask next. Tie each to specific details in the reply, 3-12 words each, distinct directions. Output only JSON like {"suggestions":["q1","q2","q3"]}.',
        );
    const user = `${L('用户问题', 'User question')}:\n${question.slice(0, 1200)}\n\n${L('助手回答', 'Assistant reply')}:\n${answer.slice(0, 5000)}`;
    const raw = await requestRaw(config, system, user, ac.signal);
    if (!raw.trim()) return { items: [], error: 'empty response' };
    const items = parseSuggestions(raw);
    return { items, ...(items.length ? {} : { error: `unparsed: ${raw.slice(0, 150)}` }) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { items: [], error: msg };
  } finally {
    clearTimeout(timer);
  }
}
