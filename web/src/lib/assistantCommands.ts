import type { AiEffort, AiProvider } from '../api';

/** 模型下拉值里渠道和模型之间的分隔符，和 AssistantPage / AssistantPanel 保持一致 */
export const MODEL_SEP = '\u0000';

export type ModelOption = { channelId: string; channelName: string; provider: AiProvider; model: string };

export type ModelOptionsData = {
  channels: Array<{ id: string; name: string; provider: AiProvider; models: string[] }>;
  default: { channelId: string | null; model: string; provider: AiProvider; effort: AiEffort | null };
};

// OpenAI 兼容 / Responses 接口的推理强度一般只认 low / medium / high
export const EFFORTS_BY_PROVIDER: Record<AiProvider, AiEffort[]> = {
  anthropic: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['off', 'low', 'medium', 'high'],
  'openai-responses': ['off', 'low', 'medium', 'high'],
};

export type SlashCommand = { name: 'model' | 'think'; arg: string };

const MODEL_WORDS = ['model', 'models', '模型'];
const THINK_WORDS = ['think', 'effort', '思考'];

/** 解析 / 指令：/model（切换模型）、/think（思考强度）；不是已知指令返回 null */
export function parseSlashCommand(text: string): SlashCommand | null {
  const m = text.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const arg = (m[2] ?? '').trim();
  if (MODEL_WORDS.includes(word)) return { name: 'model', arg };
  if (THINK_WORDS.includes(word)) return { name: 'think', arg };
  return null;
}

/** /model default、/think 默认 之类的写法：恢复默认 */
export const isDefaultArg = (arg: string) => ['default', 'reset', '默认'].includes(arg.trim().toLowerCase());

export function allModels(opts?: ModelOptionsData | null): ModelOption[] {
  if (!opts) return [];
  return opts.channels.flatMap((c) => c.models.map((model) => ({ channelId: c.id, channelName: c.name, provider: c.provider, model })));
}

/** 按空格分词，每个词都要能在「渠道名 模型名」里找到（不区分大小写）；空查询返回全部 */
export function matchModels(query: string, models: ModelOption[]): ModelOption[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return models;
  return models.filter((m) => {
    const hay = `${m.channelName} ${m.model}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

const EFFORT_WORDS: Record<string, AiEffort> = {
  off: 'off',
  none: 'off',
  关闭: 'off',
  关: 'off',
  low: 'low',
  低: 'low',
  medium: 'medium',
  mid: 'medium',
  中: 'medium',
  high: 'high',
  高: 'high',
  xhigh: 'xhigh',
  很高: 'xhigh',
  max: 'max',
  最高: 'max',
};

export function parseEffortArg(arg: string): AiEffort | null {
  return EFFORT_WORDS[arg.trim().toLowerCase()] ?? null;
}
