import { generateText, getAssistantAiConfig, type AssistantOverride } from './ai.js';
import { L } from '../i18n/index.js';

/**
 * 根据最新一轮问答生成输入框的灰色追问补全（类似 ChatGPT 回复后的建议问题）。
 * 独立小请求，不阻塞回答流；失败或超时返回空数组，界面回退到平台预设。
 */
export async function generateFollowUps(override: AssistantOverride, question: string, answer: string): Promise<string[]> {
  const timer = { id: undefined as ReturnType<typeof setTimeout> | undefined };
  try {
    const cfg = await getAssistantAiConfig(override);
    const system = L(
      '根据用户刚才的问题和助手的回答，预测用户接下来最想继续追问的 3 个简短问题。要求：紧扣回答里的具体内容（如邮件主题、账单金额、日期、统计数据、提到的事项等），口语化、具体可问，每条 4~22 个字，三条方向不重复，每行只写一个问题，不要序号、引号或解释。',
      'Based on the user question and assistant reply, predict the 3 short follow-up questions the user most likely wants to ask next. Tie each to specific details in the reply (subjects, amounts, dates, numbers, action items), 3-12 words each, distinct directions, one question per line, no numbering, quotes or explanation.',
    );
    const user = `${L('用户问题', 'User question')}:\n${question.slice(0, 1200)}\n\n${L('助手回答', 'Assistant reply')}:\n${answer.slice(0, 5000)}`;
    const timeout = new Promise<null>((resolve) => {
      timer.id = setTimeout(() => resolve(null), 8000);
      timer.id.unref?.();
    });
    const raw = await Promise.race([
      generateText(system, user, { purpose: 'assistant', maxTokens: 200, config: { ...cfg, effort: cfg.effort ?? 'medium' } }),
      timeout,
    ]);
    if (!raw) return [];
    // 兼容个别模型把结果包成 JSON 的情况
    let lines: string[] = [];
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) lines = parsed.map((x) => String(x));
        else if (parsed && typeof parsed === 'object') {
          const arr = Object.values(parsed as Record<string, unknown>).find((v) => Array.isArray(v));
          if (Array.isArray(arr)) lines = arr.map((x) => String(x));
        }
      } catch {
        // 不是合法 JSON 就按行解析
      }
    }
    if (!lines.length) lines = trimmed.split(/\r?\n/);
    const out: string[] = [];
    for (const line of lines) {
      const clean = line
        .replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '')
        .replace(/^["“「『]+|["”」』]+$/g, '')
        .replace(/^问题\s*\d+\s*[:：]\s*/, '')
        .trim();
      if (clean.length < 2 || clean.length > 60) continue;
      if (/^(追问|建议|follow[- ]?up)/i.test(clean) && clean.endsWith('：')) continue;
      if (out.includes(clean)) continue;
      out.push(clean);
      if (out.length >= 3) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    if (timer.id) clearTimeout(timer.id);
  }
}
