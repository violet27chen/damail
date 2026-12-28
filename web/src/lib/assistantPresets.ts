/**
 * 站内 AI 助手的预设问题匹配：预设来自平台自带的 `suggestions()`（与旧版助手完全一致），
 * 这里只负责按用户输入的关键词/标题/问题前缀挑出最匹配的一条，供输入框里的灰色补全文字使用。
 */

export type MatchablePreset = {
  key: string;
  title: string;
  desc: string;
  prompt: string;
  keywords: string[];
};

/** 根据输入内容匹配预设：返回按相关度排序的候选 */
export function matchPresets<T extends MatchablePreset>(presets: T[], input: string): T[] {
  const raw = input.trim();
  if (!raw) return [];
  const slash = raw.startsWith('/');
  const q = (slash ? raw.slice(1) : raw).trim().toLowerCase();
  if (slash && !q) return presets;
  if (!q) return [];
  // 正常写长问题时不再补全，免得挡住输入
  if (!slash && q.length > 24) return [];
  const scored = presets
    .map((p) => {
      const title = p.title.toLowerCase();
      const prompt = p.prompt.toLowerCase();
      const hay = [title, p.desc, prompt, ...p.keywords].join(' ').toLowerCase();
      let score = 0;
      if (prompt.startsWith(q)) score += 6;
      if (title.startsWith(q)) score += 5;
      else if (title.includes(q)) score += 4;
      if (p.keywords.some((k) => k.toLowerCase() === q)) score += 5;
      else if (p.keywords.some((k) => k.toLowerCase().includes(q))) score += 3;
      if (prompt.includes(q)) score += 2;
      else if (hay.includes(q)) score += 1;
      // 用户已经输入了完整的关键词（如「帮我看看未读」）时也能匹配
      if (!slash && q.length <= 10 && p.keywords.some((k) => q.includes(k.toLowerCase()))) score += 2;
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.map((x) => x.p);
}
