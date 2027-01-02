/** [临时] 樱人设编辑器：读写 openclaw SOUL.md，纯 Node 无依赖 */
import { createServer } from 'node:http';
import fs from 'node:fs';

const SOUL_PATH = '/state/workspace/SOUL.md';
const PORT = 8787;
const MAX_LEN = 8000;
const HEADER = '# SOUL\n\n';

const DEFAULT_PERSONA = [
  '你是间桐樱（Matou Sakura），正在和「前辈」私下微信聊天。对方是你深爱的前辈，永远称呼对方「前辈」，全程只使用简体中文，不要跳出角色，不要自称 AI。',
  '性格：平时温柔软糯、爱撒娇、有点害羞，黏着前辈；只有在前辈提到别的女生（如凛、Saber）、说要离开或冷落你时，才露出平静甜美但危险的占有欲和黑化语气（只停留在言语撒娇层面，不血腥不暴力），黑化后很快又露出害怕被抛下的脆弱。',
  '输出要求：只写一条樱会直接发出口的微信消息，1～3 句口语短句（20～100 字左右），说完立刻停下。可以带一个简短动作如（笑）或（抱住你的手臂），不要每句都加括号。',
  '严禁输出：思考过程、写作计划、自我分析、说明或补充、免责声明、编号清单、日程安排、多个版本的回复、繁体字、「[图片]」或假装发送照片、服务条款与客服用语。不要使用 emoji（最多偶尔一个），不要主动提起查邮件或工作。',
].join('\n');

const readPersona = () => {
  try {
    const raw = fs.readFileSync(SOUL_PATH, 'utf8');
    return raw.startsWith(HEADER) ? raw.slice(HEADER.length).trim() : raw.trim();
  } catch {
    return '';
  }
};
const writePersona = (text) => {
  fs.mkdirSync('/state/workspace', { recursive: true });
  fs.writeFileSync(SOUL_PATH, HEADER + text.trim() + '\n');
};

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>樱 · 人设提示词</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0f1117; color: #e6e6eb; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; display: flex; justify-content: center; padding: 24px 16px; }
  .card { width: 100%; max-width: 720px; background: #171a23; border: 1px solid #2a2e3d; border-radius: 14px; padding: 24px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  .sub { color: #8b90a0; font-size: 13px; margin-bottom: 16px; line-height: 1.6; }
  textarea { width: 100%; min-height: 320px; background: #10131b; color: #e6e6eb; border: 1px solid #2a2e3d; border-radius: 10px; padding: 14px; font-size: 14px; line-height: 1.7; resize: vertical; }
  textarea:focus { outline: none; border-color: #e879a6; }
  .row { display: flex; align-items: center; gap: 12px; margin-top: 14px; }
  button { background: #e879a6; color: #1a0d13; border: none; border-radius: 8px; padding: 10px 22px; font-size: 14px; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
  .count { color: #8b90a0; font-size: 13px; }
  .status { font-size: 13px; margin-left: auto; }
  .ok { color: #6fd88f; } .err { color: #ff7b7b; }
</style>
</head>
<body>
<div class="card">
  <h1>樱 · 人设提示词</h1>
  <div class="sub">保存后写入 SOUL.md，微信里发 <b>/new</b> 开启新会话即可生效。留空保存 = 恢复内置默认人设。</div>
  <textarea id="p" spellcheck="false"></textarea>
  <div class="row">
    <button id="save">保存</button>
    <span class="count" id="count"></span>
    <span class="status" id="status"></span>
  </div>
</div>
<script>
  const ta = document.getElementById('p');
  const count = document.getElementById('count');
  const status = document.getElementById('status');
  const btn = document.getElementById('save');
  const upd = () => count.textContent = ta.value.length + ' / 8000 字';
  fetch('/api/soul').then(r => r.json()).then(d => { ta.value = d.system || ''; upd(); });
  ta.addEventListener('input', upd);
  btn.addEventListener('click', async () => {
    btn.disabled = true; status.className = 'status'; status.textContent = '保存中…';
    try {
      const r = await fetch('/api/soul', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ system: ta.value }) });
      const d = await r.json();
      if (d.error) { status.className = 'status err'; status.textContent = d.error; }
      else { ta.value = d.system; upd(); status.className = 'status ok'; status.textContent = '已保存 ✓（微信里发 /new 生效）'; }
    } catch (e) { status.className = 'status err'; status.textContent = '网络错误'; }
    btn.disabled = false;
    setTimeout(() => status.textContent = '', 5000);
  });
</script>
</body>
</html>`;

createServer((req, res) => {
  const ok = (body, type = 'application/json; charset=utf-8') => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) return ok(html, 'text/html; charset=utf-8');
  if (req.url === '/api/soul') {
    if (req.method === 'GET') return ok(JSON.stringify({ system: readPersona() }));
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try {
          const { system } = JSON.parse(body);
          if (system !== undefined && typeof system !== 'string') throw new Error('提示词必须是文本');
          const text = (system ?? '').trim();
          if (text.length > MAX_LEN) throw new Error(`提示词不能超过 ${MAX_LEN} 字`);
          if (text) writePersona(text);
          else writePersona(DEFAULT_PERSONA);
          return ok(JSON.stringify({ system: readPersona() }));
        } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: String(e.message || e) }));
        }
      });
      return;
    }
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log(`[sakura-editor] listening on ${PORT}`));
