import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Browser, PASSWORD, setup, type Env } from './helpers.js';

let env: Env;
const uuid = '01234567-89ab-cdef-0123-456789abcdef';
const encode = (value: string) => Buffer.from(value).toString('base64url');

before(async () => {
  env = await setup({ DAMAIL_NO_AUTH: 'true' });
});
after(async () => env?.close());

test('解析订阅链接及 Base64 列表，保留传输参数，跳过无效节点', async () => {
  const { parseSubscription } = await import('../src/services/proxy-subscription.js');
  const { decryptSecret } = await import('../src/lib/crypto.js');
  const links = [
    `ss://${encode('aes-128-gcm:pass:word')}@ss.example:443#HK`,
    `ss://${encode('aes-256-gcm:old@ss.example:8443')}#Old`,
    `vmess://${encode(JSON.stringify({ add: 'vm.example', id: uuid, port: '443', net: 'ws', tls: 'tls', path: '/mail' }))}`,
    `vless://${uuid}@vl.example:443?security=reality&pbk=test&sid=abcd&fp=chrome#Tokyo`,
    'trojan://pa%40ss@tr.example:443?sni=mail.example#Sydney',
    'hy2://pw@hy.example:443?obfs=salamander&obfs-password=secret#Paris',
    `tuic://${uuid}:pw@tuic.example:443#London`,
    'socks5://alice:pw@proxy.example:1080#SOCKS',
    'vless://wrong@vl.example:443',
    'unsupported://proxy.example:443',
  ];
  const { nodes, skipped } = parseSubscription(encode(links.join('\n')));
  assert.equal(skipped, 2);
  assert.deepEqual(nodes.map((n) => n.protocol), ['ss', 'ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'socks5']);
  const settings = nodes.slice(0, 7).map((p) => JSON.parse(decryptSecret(p.passwordEnc!)));
  assert.equal(settings[0].password, 'pass:word');
  assert.equal(settings[2]['ws-opts'].path, '/mail');
  assert.equal(settings[3]['reality-opts']['short-id'], 'abcd');
  assert.equal(settings[4].password, 'pa@ss');
  assert.equal(settings[5]['obfs-password'], 'secret');
  assert.equal(decryptSecret(nodes[7]!.passwordEnc!), 'pw');
});

test('导入只读取节点，管理员授权、加密、重复导入和各邮箱独立绑定生效', async () => {
  const { decryptSecret } = await import('../src/lib/crypto.js');
  const { sanitize } = await import('../src/lib/audit.js');
  const web = new Browser(env.base);
  const send = (path: string, body: unknown, method = 'POST') => web.request(path, {
    method, headers: { 'x-damail': '1', 'content-type': 'application/json', origin: env.base }, body: JSON.stringify(body),
  });
  const subscription = `proxies:
  - {name: Tokyo, type: trojan, server: a.example, port: 443, password: local-secret, certificate: /tmp/ignored}
  - {name: Paris, type: ss, server: b.example, port: 443, cipher: aes-128-gcm, password: another-secret}
  - {name: Unsupported, type: direct, server: a.example, port: 443}
rules: [MATCH,DIRECT]`;
  const upload = () => send('/api/admin/proxies/import', { subscription });
  await web.request('/api/auth/status');
  assert.equal((await upload()).status, 403);
  assert.equal((await send('/api/auth/management', { password: PASSWORD })).status, 200);
  assert.equal((await send('/api/admin/proxies/import', { subscription: 'https://127.0.0.1/test' })).status, 400);
  assert.deepEqual(await (await upload()).json(), { added: 2, duplicates: 0, skipped: 1 });
  assert.deepEqual(await (await upload()).json(), { added: 0, duplicates: 2, skipped: 1 });
  assert.doesNotMatch(JSON.stringify(sanitize({ subscription })), /local-secret/);
  const list = await (await web.request('/api/admin/proxies')).json() as { id: number; name: string; isNode: boolean }[];
  assert.equal(list.length, 2);
  assert.ok(list.every((p) => p.isNode));
  assert.doesNotMatch(JSON.stringify(list), /local-secret|another-secret|passwordEnc/);
  const stored = await env.db.query.proxies.findFirst({ where: (p, { eq }) => eq(p.name, 'Tokyo') });
  assert.doesNotMatch(stored!.passwordEnc!, /local-secret/);
  const decoded = JSON.parse(decryptSecret(stored!.passwordEnc!));
  assert.equal(decoded.password, 'local-secret');
  assert.equal(decoded.certificate, undefined);
  const ids = [env.accounts.work.id, env.accounts.home.id];
  for (const [i, id] of ids.entries()) {
    assert.equal((await send(`/api/admin/accounts/${id}`, { proxyId: list[i]!.id }, 'PATCH')).status, 200);
  }
  const accounts = await (await web.request('/api/admin/accounts')).json() as { id: number; proxyId: number }[];
  for (const [i, id] of ids.entries()) assert.equal(accounts.find((a) => a.id === id)?.proxyId, list[i]!.id);
  assert.equal((await send(`/api/admin/proxies/${list[0]!.id}`, { name: 'New Tokyo' }, 'PATCH')).status, 200);
  assert.equal((await send(`/api/admin/proxies/${list[0]!.id}`, { name: 'New Tokyo', protocol: 'http' }, 'PATCH')).status, 400);
});
