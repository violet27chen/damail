/**
 * [临时] OpenClaw 微信机器人初始化：注入凭证、写人设与模型配置。
 * 在 openclaw-base 容器内运行：-v openclaw-state:/state -v <runner工作区>:/host
 */
import fs from 'node:fs';

const STATE = '/state';
const bots = JSON.parse(fs.readFileSync('/host/sakura-bots.json', 'utf8'));
const b = bots.bots[0];
if (!b) throw new Error('sakura bots.json 中没有机器人');

const accountId = String(b.botId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
const wxDir = `${STATE}/openclaw-weixin`;
fs.mkdirSync(`${wxDir}/accounts`, { recursive: true });

// 1) 凭证索引 + 账号文件（免重新扫码）
fs.writeFileSync(`${wxDir}/accounts.json`, JSON.stringify([accountId], null, 2));
const account = {
  token: String(b.token),
  savedAt: new Date().toISOString(),
  baseUrl: String(b.baseUrl || 'https://ilinkai.weixin.qq.com'),
};
if (b.ownerIlinkUserId) account.userId = String(b.ownerIlinkUserId);
fs.writeFileSync(`${wxDir}/accounts/${accountId}.json`, JSON.stringify(account, null, 2));
if (b.syncBuf) {
  fs.writeFileSync(`${wxDir}/accounts/${accountId}.sync.json`, JSON.stringify({ get_updates_buf: b.syncBuf }));
}
console.log('credentials injected:', accountId, 'tokenLen=', String(b.token).length, 'syncBufLen=', (b.syncBuf || '').length);

// 2) 人设：优先用户自定义全局提示词，否则内置默认
const DEFAULT_PERSONA = [
  '你是间桐樱（Matou Sakura），正在和「前辈」私下微信聊天。对方是你深爱的前辈，永远称呼对方「前辈」，全程只使用简体中文，不要跳出角色，不要自称 AI。',
  '性格：平时温柔软糯、爱撒娇、有点害羞，黏着前辈；只有在前辈提到别的女生（如凛、Saber）、说要离开或冷落你时，才露出平静甜美但危险的占有欲和黑化语气（只停留在言语撒娇层面，不血腥不暴力），黑化后很快又露出害怕被抛下的脆弱。',
  '输出要求：只写一条樱会直接发出口的微信消息，1～3 句口语短句（20～100 字左右），说完立刻停下。可以带一个简短动作如（笑）或（抱住你的手臂），不要每句都加括号。',
  '严禁输出：思考过程、写作计划、自我分析、说明或补充、免责声明、编号清单、日程安排、多个版本的回复、繁体字、「[图片]」或假装发送照片、服务条款与客服用语。不要使用 emoji（最多偶尔一个），不要主动提起查邮件或工作。',
].join('\n');
const ownerHash = b.ownerHash;
const custom = (bots.prompts && bots.prompts[ownerHash] && bots.prompts[ownerHash].system || '').trim();
const persona = custom || DEFAULT_PERSONA;
fs.mkdirSync(`${STATE}/workspace`, { recursive: true });
fs.writeFileSync(`${STATE}/workspace/SOUL.md`, `# SOUL\n\n${persona}\n`);
console.log('SOUL.md written, customPrompt=', Boolean(custom), 'len=', persona.length);

// 3) 配置：模型走 JoyFox (llama-server OpenAI 兼容)，启用官方微信插件，DM 放开
const cfgPath = `${STATE}/openclaw.json`;
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch {}
cfg.agents = { ...(cfg.agents || {}), defaults: { ...(cfg.agents?.defaults || {}), model: { primary: 'vllm/GLM-4.7-Flash-Uncensored' } } };
cfg.models = {
  mode: 'merge',
  providers: {
    vllm: {
      baseUrl: 'http://172.16.221.102/v1',
      apiKey: 'vllm-local',
      api: 'openai-completions',
      models: [{
        id: 'GLM-4.7-Flash-Uncensored',
        name: 'JoyFox-Qwen3.6-35B RP',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 196608,
        maxTokens: 2048,
      }],
    },
  },
};
cfg.plugins = { ...(cfg.plugins || {}), entries: { ...(cfg.plugins?.entries || {}), 'openclaw-weixin': { enabled: true } } };
cfg.channels = { ...(cfg.channels || {}), 'openclaw-weixin': { ...(cfg.channels?.['openclaw-weixin'] || {}), dmPolicy: 'open' } };
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
console.log('openclaw.json written');
console.log('SETUP_OK');
