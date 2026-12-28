/**
 * 站内 AI 助手的预设问题：欢迎页卡片、输入框自动补全、快捷预设按钮共用这一份。
 * keywords 用来匹配用户输入的关键词（中英文都行），prompt 是实际发给助手的问题。
 */

export type PresetIconKey = 'bills' | 'reply' | 'digest' | 'draft' | 'stats' | 'unread' | 'code' | 'ship' | 'important' | 'weekly' | 'invoice' | 'clean';

export type AgentPreset = {
  key: string;
  icon: PresetIconKey;
  title: string;
  desc: string;
  prompt: string;
  keywords: string[];
};

export function agentPresets(zh: boolean): AgentPreset[] {
  if (!zh) {
    return [
      {
        key: 'bills',
        icon: 'bills',
        title: 'Bills to pay',
        desc: 'Amounts and due dates',
        prompt: 'Which bills do I need to pay soon? List the amounts and due dates',
        keywords: ['bill', 'bills', 'pay', 'payment', 'invoice', 'due', '账单', '付款', '缴费'],
      },
      {
        key: 'reply',
        icon: 'reply',
        title: 'Needs reply',
        desc: 'Mail waiting for your reply',
        prompt: 'Which emails are waiting for my reply? Sort them by importance',
        keywords: ['reply', 'needs reply', 'waiting', '回复', '待回复', '回信'],
      },
      {
        key: 'digest',
        icon: 'digest',
        title: "Today's summary",
        desc: "Today's important mail",
        prompt: 'Summarize the important emails I got today',
        keywords: ['digest', 'summary', 'today', '摘要', '今日', '总结', '汇总'],
      },
      {
        key: 'draft',
        icon: 'draft',
        title: 'Draft a reply',
        desc: 'Goes to approval first, never sent directly',
        prompt: 'Pick the email that most needs my reply and draft a response',
        keywords: ['draft', 'write', 'compose', '起草', '写一封', '回复邮件'],
      },
      {
        key: 'stats',
        icon: 'stats',
        title: 'Who writes most',
        desc: 'Top senders this week',
        prompt: 'Who sent me the most email this week?',
        keywords: ['stats', 'statistics', 'who', 'sender', '统计', '谁发', '发件最多'],
      },
      {
        key: 'unread',
        icon: 'unread',
        title: 'Unread mail',
        desc: 'What is still unread',
        prompt: 'List my unread emails, newest first, and tell me which ones matter',
        keywords: ['unread', '未读', '没读'],
      },
      {
        key: 'code',
        icon: 'code',
        title: 'Verification codes',
        desc: 'Recent codes and expiry',
        prompt: 'Find recent verification codes and tell me the code, sender and time for each',
        keywords: ['code', 'otp', 'verification', '验证码', '校验码', '动态码'],
      },
      {
        key: 'ship',
        icon: 'ship',
        title: 'Packages',
        desc: 'Shipping and delivery updates',
        prompt: 'Any shipping or delivery updates? Summarize tracking numbers and status',
        keywords: ['shipping', 'package', 'delivery', 'tracking', '快递', '包裹', '物流', '签收'],
      },
      {
        key: 'important',
        icon: 'important',
        title: 'Important mail',
        desc: 'High priority messages',
        prompt: 'Show my most important emails from the last 7 days and explain why each matters',
        keywords: ['important', 'priority', '重要', '优先'],
      },
      {
        key: 'weekly',
        icon: 'weekly',
        title: 'Weekly recap',
        desc: 'What happened this week',
        prompt: 'Give me a recap of this week: key emails, decisions and anything I should follow up on',
        keywords: ['weekly', 'week', 'recap', '本周', '一周', '周报'],
      },
      {
        key: 'invoice',
        icon: 'invoice',
        title: 'Receipts & invoices',
        desc: 'Spending and receipts',
        prompt: 'List receipts and invoices from this month with amounts and merchants',
        keywords: ['receipt', 'invoice', 'spending', '发票', '收据', '消费'],
      },
      {
        key: 'clean',
        icon: 'clean',
        title: 'Clean up junk',
        desc: 'Newsletters and noise',
        prompt: 'Which senders send me the most newsletters or junk? Suggest what I can clean up',
        keywords: ['clean', 'junk', 'spam', 'newsletter', '清理', '垃圾邮件', '退订'],
      },
    ];
  }
  return [
    {
      key: 'bills',
      icon: 'bills',
      title: '待付账单',
      desc: '金额和截止日期',
      prompt: '最近有哪些账单要付？列出金额和截止日期',
      keywords: ['账单', '付款', '缴费', 'bill', 'bills', 'pay', 'payment', 'due'],
    },
    {
      key: 'reply',
      icon: 'reply',
      title: '需要回复',
      desc: '在等你回复的邮件',
      prompt: '有哪些邮件在等我回复？按重要程度排一下',
      keywords: ['回复', '待回复', '回信', 'reply', 'waiting', 'needs reply'],
    },
    {
      key: 'digest',
      icon: 'digest',
      title: '今日摘要',
      desc: '今天的重要来信',
      prompt: '总结一下今天收到的重要邮件',
      keywords: ['摘要', '今日', '今天', '总结', '汇总', 'digest', 'summary', 'today'],
    },
    {
      key: 'draft',
      icon: 'draft',
      title: '起草回复',
      desc: '先进待审批，不会直接发出',
      prompt: '挑一封最需要我回复的邮件，帮我起草回复',
      keywords: ['起草', '写一封', '回复邮件', 'draft', 'compose', 'write'],
    },
    {
      key: 'stats',
      icon: 'stats',
      title: '来信统计',
      desc: '这周谁发得最多',
      prompt: '这周谁给我发邮件最多？',
      keywords: ['统计', '谁发', '发件最多', 'stats', 'statistics', 'sender'],
    },
    {
      key: 'unread',
      icon: 'unread',
      title: '未读邮件',
      desc: '还没读的邮件有哪些',
      prompt: '列出我的未读邮件，最新的在前，并告诉我哪些比较重要',
      keywords: ['未读', '没读', 'unread'],
    },
    {
      key: 'code',
      icon: 'code',
      title: '验证码',
      desc: '最近的验证码和有效期',
      prompt: '找出最近的验证码邮件，告诉我验证码、发件人和时间',
      keywords: ['验证码', '校验码', '动态码', 'code', 'otp', 'verification'],
    },
    {
      key: 'ship',
      icon: 'ship',
      title: '快递物流',
      desc: '快递和配送更新',
      prompt: '有没有快递或配送的更新？汇总一下单号和状态',
      keywords: ['快递', '包裹', '物流', '签收', 'shipping', 'package', 'delivery', 'tracking'],
    },
    {
      key: 'important',
      icon: 'important',
      title: '重要邮件',
      desc: '高优先级来信',
      prompt: '列出最近 7 天最重要的邮件，并说明为什么重要',
      keywords: ['重要', '优先', 'important', 'priority'],
    },
    {
      key: 'weekly',
      icon: 'weekly',
      title: '本周回顾',
      desc: '这周发生了什么',
      prompt: '帮我回顾一下本周：重要邮件、关键决定和需要我跟进的事',
      keywords: ['本周', '一周', '周报', '回顾', 'weekly', 'week', 'recap'],
    },
    {
      key: 'invoice',
      icon: 'invoice',
      title: '发票收据',
      desc: '本月消费和收据',
      prompt: '列出这个月的发票和收据，附上金额和商户',
      keywords: ['发票', '收据', '消费', 'receipt', 'invoice', 'spending'],
    },
    {
      key: 'clean',
      icon: 'clean',
      title: '清理邮件',
      desc: '退订和垃圾邮件建议',
      prompt: '哪些发件人给我发的推广或垃圾邮件最多？建议我可以清理哪些',
      keywords: ['清理', '垃圾邮件', '退订', '广告', 'clean', 'junk', 'spam', 'newsletter'],
    },
  ];
}

/** 根据输入内容匹配预设（自动补全用）：返回按相关度排序的候选 */
export function matchPresets(presets: AgentPreset[], input: string): AgentPreset[] {
  const raw = input.trim();
  if (!raw) return [];
  const slash = raw.startsWith('/');
  const q = (slash ? raw.slice(1) : raw).trim().toLowerCase();
  if (slash && !q) return presets.slice(0, 8);
  if (!q) return [];
  // 正常写长问题时不再弹补全，免得挡住输入
  if (!slash && q.length > 24) return [];
  const scored = presets
    .map((p) => {
      const title = p.title.toLowerCase();
      const hay = [title, p.desc, p.prompt, ...p.keywords].join(' ').toLowerCase();
      let score = 0;
      if (title.startsWith(q)) score += 5;
      else if (title.includes(q)) score += 4;
      if (p.keywords.some((k) => k.toLowerCase() === q)) score += 5;
      else if (p.keywords.some((k) => k.toLowerCase().includes(q))) score += 3;
      if (p.prompt.toLowerCase().includes(q)) score += 2;
      else if (hay.includes(q)) score += 1;
      // 用户已经输入了完整的关键词（如「帮我看看未读」）时也能匹配
      if (!slash && q.length <= 10 && p.keywords.some((k) => q.includes(k.toLowerCase()))) score += 2;
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((x) => x.p);
}
