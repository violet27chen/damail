#!/usr/bin/env node
/**
 * 在 NAS 自托管 runner 上直连模型服务，打印微信角色扮演请求的原始输出与模板渲染结果，用于排查偏离/截断。
 * 用法：node scripts/diagnose-roleplay.mjs "测试消息"
 */
import fs from 'node:fs';

const BASE = process.env.ROLEPLAY_MODEL_URL || 'http://172.16.221.102/v1';
const MODEL = process.env.ROLEPLAY_MODEL || 'GLM-4.7-Flash-Uncensored';
const userMessage = process.argv[2] || '前辈，今天过得怎么样呀？';

// 从 TS 源码提取 ROLEPLAY_SYSTEM_PROMPT，保证与实际运行代码完全一致（提示词内不含 ASCII 单引号）
const src = fs.readFileSync('server/src/services/wechatbot.ts', 'utf8');
const start = src.indexOf('const ROLEPLAY_SYSTEM_PROMPT = [');
const end = src.indexOf('].join', start);
if (start < 0 || end < 0) throw new Error('未找到 ROLEPLAY_SYSTEM_PROMPT');
const system = [...src.slice(start, end).matchAll(/'([^']*)'/g)].map((m) => m[1]).join('\n');
console.log('=== SYSTEM PROMPT ===\n' + system + '\n');

const messages = [
  { role: 'system', content: system },
  { role: 'user', content: userMessage },
];

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

// 1. 看服务端模板是否真的注入了间桐樱人格
let tpl = '';
try {
  const applied = await post('/apply-template', { messages, add_generation_prompt: true });
  tpl = typeof applied === 'string' ? applied : (applied.prompt ?? JSON.stringify(applied));
  console.log('=== RENDERED TEMPLATE (first 1800 chars) ===\n' + tpl.slice(0, 1800));
  console.log('=== PERSONA MARKERS ===', {
    sakura: tpl.includes('间桐樱') || tpl.includes('櫻') || tpl.includes('前辈'),
    worm: tpl.includes('刻印虫') || tpl.includes('虫仓'),
    hasOurSystem: tpl.includes('只使用简体中文') || tpl.includes('微信'),
  });
} catch (e) {
  console.warn('模板检查失败:', e.message);
}

// 2. 用与微信机器人完全一致的参数调用聊天接口
const thinking = process.env.THINKING === 'true';
console.log('=== ENABLE THINKING ===', thinking);
const result = await post('/chat/completions', {
  model: MODEL,
  messages,
  max_tokens: 1000,
  temperature: 0.7,
  top_p: 0.9,
  repeat_penalty: 1.05,
  stop: ['\nUser:', '\n用户:', '\n用户：', '<|user|>', '<|system|>', '[End]'],
  reasoning_format: 'deepseek',
  chat_template_kwargs: { enable_thinking: thinking },
});
const choice = result.choices?.[0] ?? {};
console.log('=== RAW CONTENT ===\n' + (choice.message?.content ?? '') + '\n');
console.log('=== REASONING CONTENT ===\n' + (choice.message?.reasoning_content ?? '') + '\n');
console.log('=== META ===', { finish_reason: choice.finish_reason, usage: result.usage, model: result.model });
