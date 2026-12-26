import { parse } from 'yaml';
import { z } from 'zod';
import { L } from '../i18n/index.js';
import { encryptSecret } from '../lib/crypto.js';
import { safeRequest } from '../lib/safe-fetch.js';
import { proxyInput, proxyValues } from './proxy.js';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_NODES = 3000;
const secret = z.string().min(1).max(1024);
const text = z.string().max(1024).optional();
const looseText = z.coerce.string().max(1024).optional();
const bool = z.boolean().optional();
const portField = z.coerce.number().int().min(1).max(65535);
const nameField = z.string().trim().min(1).max(100).optional();
const serverField = z.string().trim().min(1).max(255);
const uuid = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);

// 只解析节点本身。订阅中的路由、外部资源、脚本、文件路径和控制端口都不能进入内核配置。
const common = z.object({
  name: nameField,
  server: serverField,
  port: portField,
  tls: bool,
  sni: text,
  servername: text,
  'skip-cert-verify': bool,
  'client-fingerprint': text,
  alpn: z.array(z.string().max(64)).max(16).optional(),
  network: z.enum(['tcp', 'ws', 'grpc', 'http', 'h2', 'quic', 'kcp']).optional(),
  udp: bool,
  tfo: bool,
  mptcp: bool,
  'ip-version': z.enum(['dual', 'ipv4', 'ipv6', 'ipv4-only', 'ipv6-only']).optional(),
  'interface-name': text,
  'routing-mark': z.coerce.number().int().optional(),
  'ws-opts': z.object({
    path: text,
    headers: z.object({ Host: text }).optional(),
    'max-early-data': z.coerce.number().int().nonnegative().optional(),
    'early-data-header-name': text,
  }).optional(),
  'grpc-opts': z.object({ 'grpc-service-name': text }).optional(),
  'http-opts': z.object({
    method: text,
    path: z.array(z.string().max(1024)).max(8).optional(),
    headers: z.object({ Host: z.array(z.string()).max(8) }).optional(),
  }).optional(),
  'h2-opts': z.object({ host: z.array(z.string()).max(8).optional(), path: text }).optional(),
  'reality-opts': z.object({ 'public-key': secret, 'short-id': text }).optional(),
  'tls-opts': z.object({ certificate: text, 'private-key': text, 'skip-cert-verify': bool }).optional(),
});

/** 节点协议白名单：与 mihomo 内核支持的能力对齐 */
export const node = z.discriminatedUnion('type', [
  common.extend({
    type: z.literal('ss'), cipher: secret, password: secret,
    plugin: z.enum(['obfs', 'v2ray-plugin', 'shadow-tls', 'restls']).optional(),
    'plugin-opts': z.object({
      mode: text, host: text, path: text, tls: bool, mux: bool, 'skip-cert-verify': bool,
      version: text, password: text, listen: text, 'fingerprint': text,
    }).optional(),
  }),
  common.extend({
    type: z.literal('ssr'), cipher: secret, password: secret,
    obfs: secret, protocol: secret,
    'obfs-param': text, 'protocol-param': text,
  }),
  common.extend({ type: z.literal('vmess'), uuid, alterId: z.coerce.number().int().min(0).max(65535).default(0), cipher: secret.default('auto') }),
  common.extend({ type: z.literal('vless'), uuid, flow: text, encryption: text }),
  common.extend({ type: z.literal('trojan'), password: secret, 'flow': text }),
  common.extend({ type: z.literal('hysteria2'), password: secret, obfs: text, 'obfs-password': text, up: looseText, down: looseText, 'up-speed': z.coerce.number().optional(), 'down-speed': z.coerce.number().optional() }),
  common.extend({ type: z.literal('hysteria'), auth: secret, obfs: text, up: looseText, down: looseText, protocol: text, 'recv-window-conn': z.coerce.number().optional(), 'recv-window': z.coerce.number().optional() }),
  common.extend({ type: z.literal('tuic'), uuid, password: secret, 'congestion-controller': text, 'disable-sni': bool, 'udp-relay-mode': text }),
  common.extend({
    type: z.literal('wireguard'), 'private-key': secret, 'public-key': secret,
    'preshared-key': text, 'allowed-ips': z.array(z.string().max(64)).max(16).optional(),
    mtu: z.coerce.number().int().min(576).max(65535).optional(),
    ip: text, ipv6: text, dns: z.array(z.string().max(128)).max(16).optional(),
    reserved: z.array(z.coerce.number().int().min(0).max(255)).max(16).optional(),
  }),
  common.extend({ type: z.literal('snell'), psk: secret, version: looseText, obfs: text, 'obfs-host': text }),
  common.extend({ type: z.literal('anytls'), password: secret, 'idle-session-check-interval': z.coerce.number().optional() }),
  common.extend({ type: z.literal('shadowtls'), password: secret, version: looseText, tls: bool }),
  common.extend({ type: z.literal('mieru'), auth: text, encryption: text, mtu: z.coerce.number().int().optional(), 'udp': bool }),
]);

export type NodeConfig = z.infer<typeof node>;

const decode = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function cleanName(name: string | undefined, server: string): string {
  const trimmed = (name ?? '').trim();
  return trimmed ? trimmed.slice(0, 100) : server;
}

function parseVmess(link: string) {
  const v = JSON.parse(decode(link.slice(8)));
  const network = v.net || 'tcp';
  const servername = v.sni || v.host || undefined;
  return {
    type: 'vmess', name: v.ps || v.add, server: v.add, port: v.port, uuid: v.id,
    alterId: v.aid || 0, cipher: v.scy || 'auto', network, tls: v.tls === 'tls',
    servername, 'client-fingerprint': v.fp, 'skip-cert-verify': v.allowInsecure === true,
    'ws-opts': network === 'ws' ? { path: v.path, headers: v.host ? { Host: v.host } : undefined } : undefined,
    'grpc-opts': network === 'grpc' ? { 'grpc-service-name': v.path } : undefined,
    'h2-opts': network === 'h2' ? { path: v.path, host: v.host?.split(',') } : undefined,
  };
}

function parseShadowsocks(link: string) {
  // SIP002 只编码用户信息，旧格式把整个 method:password@host:port 编码。
  const [body, fragment] = link.slice(5).split('#');
  const address = body.includes('@') ? body : decode(body);
  const split = address.lastIndexOf('@');
  const auth = decodeURIComponent(address.slice(0, split));
  const credentials = auth.includes(':') ? auth : decode(auth);
  const colon = credentials.indexOf(':');
  const url = new URL('ss://' + address.slice(split + 1));
  const plugin = url.searchParams.get('plugin')?.split(';');
  const opts = new URLSearchParams(plugin?.slice(1).join('&'));
  return {
    type: 'ss', name: decodeURIComponent(fragment || url.hostname), server: url.hostname.replace(/^\[|\]$/g, ''), port: url.port,
    cipher: credentials.slice(0, colon), password: credentials.slice(colon + 1),
    plugin: plugin?.[0] === 'simple-obfs' ? 'obfs' : plugin?.[0],
    'plugin-opts': plugin ? {
      mode: opts.get('obfs') || opts.get('mode') || undefined, host: opts.get('obfs-host') || opts.get('host') || undefined,
      path: opts.get('path') || undefined, tls: opts.has('tls'),
    } : undefined,
  };
}

function parseSsr(link: string) {
  const rest = link.slice(6);
  const slashQuery = rest.indexOf('/?');
  const split = slashQuery >= 0 ? slashQuery : rest.indexOf('?');
  const body = (split >= 0 ? rest.slice(0, split) : rest).split('#')[0]!;
  const query = split >= 0 ? rest.slice(split + (slashQuery >= 0 ? 2 : 1)).split('#')[0] ?? '' : '';
  const raw = decode(body).split(':');
  const q = new URLSearchParams(query);
  const fragment = link.includes('#') ? link.slice(link.lastIndexOf('#') + 1) : '';
  return {
    type: 'ssr', name: decode(fragment) || decode(q.get('remarks') ?? '') || raw[0], server: raw[0], port: raw[1],
    protocol: raw[2], cipher: raw[3], obfs: raw[4],
    password: decode(raw[5] ?? ''),
    'obfs-param': decode(q.get('obfsparam') ?? ''),
    'protocol-param': decode(q.get('protoparam') ?? ''),
  };
}

function parseLink(link: string) {
  if (link.startsWith('vmess://')) return parseVmess(link);
  if (link.startsWith('ss://')) return parseShadowsocks(link);
  if (link.startsWith('ssr://')) return parseSsr(link);
  const url = new URL(link);
  const rawType = url.protocol === 'hy2:' ? 'hysteria2' : url.protocol === 'hy:' ? 'hysteria' : url.protocol === 'wg:' ? 'wireguard' : url.protocol.slice(0, -1);
  const type = rawType.toLowerCase();
  const q = url.searchParams;
  const get = (key: string) => q.get(key) || undefined;
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const base = { type, name: decodeURIComponent(url.hash.slice(1)) || server, server, port: url.port || (type === 'https' ? 443 : type === 'http' ? 80 : undefined) };
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (['http', 'https', 'socks4', 'socks5'].includes(type)) return { ...base, username, password };
  const security = get('security');
  const network = get('type') || 'tcp';
  const sni = get('sni') || get('peer');
  const insecure = ['1', 'true'].includes(get('allowInsecure') || get('insecure') || '');
  const shared = { ...base, sni, 'skip-cert-verify': insecure, alpn: get('alpn')?.split(','), 'client-fingerprint': get('fp') };
  if (type === 'hysteria2') return { ...shared, password: username, obfs: get('obfs'), 'obfs-password': get('obfs-password') };
  if (type === 'hysteria') return { ...shared, auth: username || password, obfs: get('obfs'), up: get('up'), down: get('down'), protocol: get('protocol') };
  if (type === 'tuic') return { ...shared, uuid: username, password, 'congestion-controller': get('congestion_control'), 'disable-sni': insecure };
  if (type === 'wireguard') return {
    ...shared, 'private-key': username, 'public-key': get('publickey') || get('public-key'),
    'preshared-key': get('presharedkey') || get('preshared-key'),
    ip: get('address')?.split(',')[0], mtu: get('mtu'),
    reserved: get('reserved')?.split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x >= 0 && x <= 255),
  };
  if (type === 'snell') return { ...shared, psk: username, version: get('version'), obfs: get('obfs'), 'obfs-host': get('obfs-host') || get('host') };
  if (type === 'anytls') return { ...shared, password: username };
  if (type === 'shadowtls') return { ...shared, password: username, version: get('version'), tls: true };
  if (type === 'mieru') return { ...shared, auth: username || get('auth'), encryption: get('encryption'), mtu: get('mtu') };
  if (security && !['tls', 'reality', 'none'].includes(security)) return null;
  return {
    ...shared, network,
    ...(type === 'vless' ? { uuid: username, flow: get('flow'), encryption: get('encryption'), servername: sni, tls: security === 'tls' || security === 'reality' } : { password: username }),
    'reality-opts': security === 'reality' && get('pbk') ? { 'public-key': get('pbk')!, 'short-id': get('sid') } : undefined,
    'ws-opts': network === 'ws' ? { path: get('path'), headers: get('host') ? { Host: get('host')! } : undefined } : undefined,
    'grpc-opts': network === 'grpc' ? { 'grpc-service-name': get('serviceName') } : undefined,
    'h2-opts': network === 'h2' ? { path: get('path'), host: get('host')?.split(',') } : undefined,
  };
}

export function parseEntry(entry: unknown) {
  const raw = typeof entry === 'string' ? parseLink(entry.trim()) : entry;
  if (!raw || typeof raw !== 'object') return;
  const input = raw as Record<string, unknown>;
  const type = typeof input.type === 'string' ? input.type.toLowerCase() : '';
  const server = (input.server ?? input.host) as string | undefined;
  const port = input.port;
  const direct = proxyInput.safeParse({ ...input, host: server, protocol: type === 'http' && input.tls ? 'https' : type });
  if (direct.success) return proxyValues(direct.data);
  const parsed = node.safeParse(input);
  if (!parsed.success) return;
  const settings = parsed.data;
  const { name, ...rest } = settings;
  return {
    name: cleanName(name, settings.server),
    protocol: settings.type,
    host: settings.server,
    port: settings.port,
    username: null,
    passwordEnc: encryptSecret(JSON.stringify(rest)),
  };
}

/** 解析订阅内容（订阅 URL / base64 文本 / 多行链接 / Clash YAML） */
export function parseSubscription(source: string) {
  let body = source.trim();
  if (/^[\w+\/\s=-]+$/.test(body)) body = decode(body).trim();
  const entries: unknown[] = /(?:^|\n)\s*proxies\s*:/.test(body)
    ? parse(body, { maxAliasCount: 0, logLevel: 'silent' })?.proxies
    : body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (!Array.isArray(entries)) throw new Error('invalid subscription');
  const capped = entries.length > MAX_NODES ? entries.slice(0, MAX_NODES) : entries;
  const nodes = capped.flatMap((entry) => {
    try {
      const parsed = parseEntry(entry);
      return parsed ? [parsed] : [];
    } catch {
      return [];
    }
  });
  return { nodes, skipped: entries.length - nodes.length };
}

/** 解析手动粘贴的节点配置（JSON 对象 / JSON 数组 / 分享链接 / Clash YAML） */
export function parseNodeInput(source: string) {
  const body = source.trim();
  let entries: unknown[] = [];
  if (body.startsWith('{')) {
    entries = [JSON.parse(body)];
  } else if (body.startsWith('[')) {
    const arr = JSON.parse(body);
    if (!Array.isArray(arr)) throw new Error('invalid node');
    entries = arr;
  } else {
    return parseSubscription(body);
  }
  if (entries.length > MAX_NODES) throw new Error('too many nodes');
  const nodes = entries.flatMap((entry) => {
    try {
      const parsed = parseEntry(entry);
      return parsed ? [parsed] : [];
    } catch {
      return [];
    }
  });
  return { nodes, skipped: entries.length - nodes.length };
}

export async function readSubscription(source: string) {
  if (!/^https?:\/\/[^\s]+$/i.test(source)) return source;
  const response = await safeRequest({ url: source, httpsOnly: true, maxBytes: MAX_BYTES + 1, headers: { 'user-agent': 'Clash.Meta' } });
  if (response.status !== 200 || Buffer.byteLength(response.text) > MAX_BYTES) throw new Error(L('订阅下载失败', 'Could not download subscription'));
  return response.text;
}
