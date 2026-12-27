/** 扩展协议订阅解析单元测试（纯函数，不依赖数据库）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNodeInput, parseSubscription } from '../src/services/proxy-subscription.js';
import { describeProxyError } from '../src/services/proxy.js';
import { selectGroupCandidate } from '../src/services/proxy-groups.js';

const uuid = '01234567-89ab-cdef-0123-456789abcdef';
const encode = (value: string) => Buffer.from(value).toString('base64url');

test('parses AnyTLS, HY2, Vless Reality, SSR and other share links', () => {
  const lines = [
    'anytls://secret-pwd@any.example.com:443?sni=any.example.com&alpn=h2%2Chttp%2F1.1#AnyTLS%20node',
    'hy2://hy-pass@hy.example.com:443?obfs=salamander&obfs-password=obfspass#HY2%20node',
    `vless://${uuid}@vless.example.com:443?security=reality&pbk=pubkey&sid=shortid&flow=xtls-rprx-vision&type=tcp#Reality%20node`,
    'trojan://trojan-pass@tr.example.com:443?sni=tr.example.com#Trojan',
    `tuic://${uuid}:tuic-pass@tuic.example.com:443?congestion_control=bbr#TUIC`,
    `vmess://${encode(JSON.stringify({ ps: 'VMess', add: 'vm.example.com', port: '443', id: uuid, net: 'ws', tls: 'tls', path: '/ws', host: 'vm.example.com' }))}`,
    `ss://${encode('2022-blake3-aes-128-gcm:pass@ss.example.com:8388')}#SS`,
    `ssr://${encode('ssr.example.com:8388:origin:aes-256-cfb:plain:' + encode('pwd'))}?remarks=${encode('SSR-node')}`,
  ];
  const { nodes, skipped } = parseSubscription(lines.join('\n'));
  assert.equal(skipped, 0);
  assert.deepEqual(
    nodes.map((n) => n.protocol),
    ['anytls', 'hysteria2', 'vless', 'trojan', 'tuic', 'vmess', 'ss', 'ssr'],
  );
  assert.equal(nodes[0]!.name, 'AnyTLS node');
  assert.equal(nodes[0]!.host, 'any.example.com');
  assert.equal(nodes[7]!.name, 'SSR-node');
});

test('parses Clash YAML with extended protocols and skips unsafe entries', () => {
  const yaml = `
port: 7890
external-controller: 127.0.0.1:9090
proxies:
  - name: SSR-TEST
    type: ssr
    server: ssr.example.com
    port: 8388
    cipher: aes-256-cfb
    password: pwd
    obfs: plain
    protocol: origin
  - name: WG-TEST
    type: wireguard
    server: wg.example.com
    port: '51820'
    private-key: privkey
    public-key: pubkey
    ip: 10.0.0.2/32
  - name: SNELL-TEST
    type: snell
    server: snell.example.com
    port: 443
    psk: snell-psk
    version: 3
  - name: SHADOWTLS-TEST
    type: shadowtls
    server: st.example.com
    port: 443
    password: st-pass
    version: 2
  - name: MIERU-TEST
    type: mieru
    server: mieru.example.com
    port: 443
    auth: mieru-pass
  - name: HY1-TEST
    type: hysteria
    server: hy1.example.com
    port: 443
    auth: hy1-pass
    up: 100 Mbps
    down: 200 Mbps
  - name: NO-SERVER
    type: anytls
    password: pwd
`;
  const { nodes, skipped } = parseSubscription(yaml);
  assert.equal(skipped, 1);
  assert.deepEqual(
    nodes.map((n) => n.protocol),
    ['ssr', 'wireguard', 'snell', 'shadowtls', 'mieru', 'hysteria'],
  );
  assert.equal(nodes[1]!.port, 51820);
  assert.ok(nodes.every((n) => !('external-controller' in n)));
});

test('parses single node JSON and keeps invalid UUID unsupported', () => {
  const json = parseNodeInput(JSON.stringify({ type: 'anytls', name: 'JSON-AnyTLS', server: 'a.example.com', port: 443, password: 'pwd' }));
  assert.equal(json.nodes.length, 1);
  assert.equal(json.nodes[0]!.protocol, 'anytls');
  assert.equal(json.nodes[0]!.name, 'JSON-AnyTLS');

  const invalid = parseSubscription(`vless://wrong@vless.example.com:443#Bad`);
  assert.equal(invalid.nodes.length, 0);
  assert.equal(invalid.skipped, 1);
});

test('explains upstream TLS failures instead of showing raw socket errors', () => {
  const tls = describeProxyError(new Error('Client network socket disconnected before secure TLS connection was established'), 'upstream connect failed: connection refused');
  assert.match(tls, /TLS\/SSL/);
  assert.match(tls, /upstream connect failed/);
  const upstream = describeProxyError(new Error('upstream connect failed: 由于目标计算机积极拒绝，无法连接。 (os error 10061)'));
  assert.match(upstream, /节点上游/);
  assert.match(describeProxyError(new Error('ECONNREFUSED')), /代理拒绝连接/);
  // 非 TLS 错误也应带上 mihomo 上游详情，便于定位 QUIC/认证/超时等真实原因
  assert.match(describeProxyError(new Error('ECONNREFUSED'), 'dial tcp: connection refused'), /dial tcp: connection refused/);
});

test('group auto-select prefers tested healthy nodes and skips cooling failures', () => {
  const now = 1_000_000;
  const nodes = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const table = new Map<number, { ok: boolean; at: number }>([
    [1, { ok: true, at: now - 1000 }],
    [2, { ok: false, at: now - 1000 }],
  ]);
  const h = (id: number) => table.get(id);
  const a = selectGroupCandidate(nodes, h, now, 0);
  const b = selectGroupCandidate(nodes, h, now, a.nextCursor);
  const c = selectGroupCandidate(nodes, h, now, b.nextCursor);
  // 只有 1 号测通，2 号冷却、3 号未测时优先测通，连续两次都应选 1 号
  assert.equal(a.chosen?.id, 1);
  assert.equal(b.chosen?.id, 1);
  // 3 号也未测无健康记录：healthy 只有 1 号时仍然选 1 号；把 1 号移除后会在未测节点间轮询
  const rest = selectGroupCandidate(nodes.filter((n) => n.id !== 1), h, now, 0);
  assert.equal(rest.chosen?.id, 3);
  // 失败后 11 分钟冷却解除，可重新参与选择
  const later = selectGroupCandidate([{ id: 2 }], (id) => ({ ok: false, at: now - 11 * 60_000 }), now, 0);
  assert.equal(later.chosen?.id, 2);
  assert.ok(c.chosen?.id === 1);
});
