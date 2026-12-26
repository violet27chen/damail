import { parse } from 'yaml';
import { z } from 'zod';
import { L } from '../i18n/index.js';
import { encryptSecret } from '../lib/crypto.js';
import { safeRequest } from '../lib/safe-fetch.js';
import { proxyInput, proxyValues } from './proxy.js';

const MAX_BYTES = 1024 * 1024;
const MAX_NODES = 500;
const secret = z.string().min(1).max(1024);
const text = z.string().max(1024).optional();
const bool = z.boolean().optional();
const uuid = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);

// 只解析节点本身。订阅中的路由、外部资源、脚本、文件路径和控制端口都不能进入内核配置。
const common = z.object({
  name: z.string().trim().min(1).max(100),
  server: proxyInput.shape.host,
  port: proxyInput.shape.port,
  tls: bool,
  sni: text,
  servername: text,
  'skip-cert-verify': bool,
  'client-fingerprint': text,
  alpn: z.array(z.string().max(32)).max(8).optional(),
  network: z.enum(['tcp', 'ws', 'grpc', 'http', 'h2']).optional(),
  'ws-opts': z.object({
    path: text,
    headers: z.object({ Host: text }).optional(),
    'max-early-data': z.number().int().nonnegative().optional(),
    'early-data-header-name': text,
  }).optional(),
  'grpc-opts': z.object({ 'grpc-service-name': text }).optional(),
  'http-opts': z.object({ method: text, path: z.array(z.string().max(1024)).max(8).optional(), headers: z.object({ Host: z.array(z.string()).max(8) }).optional() }).optional(),
  'h2-opts': z.object({ host: z.array(z.string()).max(8).optional(), path: text }).optional(),
  'reality-opts': z.object({ 'public-key': secret, 'short-id': text }).optional(),
});

const node = z.discriminatedUnion('type', [
  common.extend({
    type: z.literal('ss'), cipher: secret, password: secret,
    plugin: z.enum(['obfs', 'v2ray-plugin']).optional(),
    'plugin-opts': z.object({ mode: text, host: text, path: text, tls: bool, mux: bool, 'skip-cert-verify': bool }).optional(),
  }),
  common.extend({ type: z.literal('vmess'), uuid, alterId: z.coerce.number().int().min(0).max(65535).default(0), cipher: secret.default('auto') }),
  common.extend({ type: z.literal('vless'), uuid, flow: text, encryption: text }),
  common.extend({ type: z.literal('trojan'), password: secret }),
  common.extend({ type: z.literal('hysteria2'), password: secret, obfs: text, 'obfs-password': text }),
  common.extend({ type: z.literal('tuic'), uuid, password: secret, 'congestion-controller': text, 'disable-sni': bool }),
]);

const decode = (s: string) => Buffer.from(s, 'base64url').toString('utf8');

function parseVmess(link: string) {
  const v = JSON.parse(decode(link.slice(8)));
  const network = v.net || 'tcp';
  return {
    type: 'vmess', name: v.ps || v.add, server: v.add, port: v.port, uuid: v.id,
    alterId: v.aid || 0, cipher: v.scy || 'auto', network, tls: v.tls === 'tls',
    servername: v.sni || v.host || undefined, 'client-fingerprint': v.fp,
    'ws-opts': network === 'ws' ? { path: v.path, headers: { Host: v.host } } : undefined,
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

function parseLink(link: string) {
  if (link.startsWith('vmess://')) return parseVmess(link);
  if (link.startsWith('ss://')) return parseShadowsocks(link);
  const url = new URL(link);
  const type = url.protocol === 'hy2:' ? 'hysteria2' : url.protocol.slice(0, -1);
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
  const shared = {
    ...base, sni, 'skip-cert-verify': ['1', 'true'].includes(get('allowInsecure') || get('insecure') || ''),
    alpn: get('alpn')?.split(','), 'client-fingerprint': get('fp'),
  };
  if (type === 'hysteria2') return { ...shared, password: username, obfs: get('obfs'), 'obfs-password': get('obfs-password') };
  if (type === 'tuic') return { ...shared, uuid: username, password, 'congestion-controller': get('congestion_control') };
  if (security && !['tls', 'reality', 'none'].includes(security)) return null;
  return {
    ...shared, network,
    ...(type === 'vless' ? { uuid: username, flow: get('flow'), encryption: get('encryption'), servername: sni, tls: security === 'tls' || security === 'reality' } : { password: username }),
    'reality-opts': security === 'reality' ? { 'public-key': get('pbk'), 'short-id': get('sid') } : undefined,
    'ws-opts': network === 'ws' ? { path: get('path'), headers: { Host: get('host') } } : undefined,
    'grpc-opts': network === 'grpc' ? { 'grpc-service-name': get('serviceName') } : undefined,
    'h2-opts': network === 'h2' ? { path: get('path'), host: get('host')?.split(',') } : undefined,
  };
}

function parseEntry(entry: unknown) {
  const raw = typeof entry === 'string' ? parseLink(entry) : entry;
  if (!raw || typeof raw !== 'object') return;
  const input = raw as Record<string, unknown>;
  const direct = proxyInput.safeParse({ ...input, host: input.server, protocol: input.type === 'http' && input.tls ? 'https' : input.type });
  if (direct.success) return proxyValues(direct.data);
  const parsed = node.safeParse(input);
  if (!parsed.success) return;
  const { name, ...settings } = parsed.data;
  return { name, protocol: settings.type, host: settings.server, port: settings.port, username: null, passwordEnc: encryptSecret(JSON.stringify(settings)) };
}

export function parseSubscription(source: string) {
  let body = source.trim();
  if (/^[\w+\/\s=-]+$/.test(body)) body = decode(body).trim();
  const entries: unknown[] = /(?:^|\n)\s*proxies\s*:/.test(body)
    ? parse(body, { maxAliasCount: 0, logLevel: 'silent' })?.proxies
    : body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (!Array.isArray(entries) || entries.length > MAX_NODES) throw new Error('invalid subscription');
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
