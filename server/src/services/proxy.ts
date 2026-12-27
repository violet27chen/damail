import net from 'node:net';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { asc, eq, or, sql } from 'drizzle-orm';
import { SocksClient } from 'socks';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { db } from '../db/index.js';
import { accounts, proxies, type Proxy } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { L } from '../i18n/index.js';
import { nodeTunnel, nodeTunnelLastError, stopNodeTunnel } from './node-tunnel.js';
import { accountProxyId } from './proxy-groups.js';

export const PROXY_PROTOCOLS = ['http', 'https', 'socks5', 'socks4'] as const;
export const isNode = (p: Pick<Proxy, 'protocol'>) => !PROXY_PROTOCOLS.some((s) => s === p.protocol);

export const proxyInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => L('请填写名称', 'Enter a name') })
    .max(100),
  protocol: z.enum(PROXY_PROTOCOLS),
  host: z
    .string()
    .trim()
    .min(1, { error: () => L('请填写代理地址', 'Enter the proxy host') })
    .max(255)
    .regex(/^[\w.:-]+$/, { error: () => L('代理地址格式不对', 'Invalid proxy host') }),
  port: z.coerce.number().int().min(1).max(65535),
  username: z.string().trim().max(255).nullish(),
  // 编辑时不填表示保留原来的密码
  password: z.string().max(500).optional(),
});

export type ProxyInput = z.infer<typeof proxyInput>;

export function publicProxy(p: Proxy) {
  const { passwordEnc, ...rest } = p;
  return { ...rest, hasPassword: Boolean(passwordEnc), isNode: isNode(p) };
}

export async function listProxies() {
  const rows = await db
    .select({ proxy: proxies, accountCount: sql<number>`(SELECT count(*) FROM accounts a WHERE a.proxy_id = "proxies"."id")::int` })
    .from(proxies)
    .orderBy(asc(proxies.id));
  return rows.map((r) => ({ ...publicProxy(r.proxy), accountCount: r.accountCount }));
}

export function proxyValues(data: ProxyInput, prev?: Proxy) {
  const username = data.username || null;
  return {
    name: data.name,
    protocol: data.protocol,
    host: data.host,
    port: data.port,
    username,
    // 去掉用户名就一并清掉密码
    passwordEnc: !username ? null : data.password ? encryptSecret(data.password) : (prev?.passwordEnc ?? null),
  };
}

/** 生成 imapflow / nodemailer 都认的代理地址，用户名密码放在 userinfo 里 */
export function proxyUrl(p: Pick<Proxy, 'protocol' | 'host' | 'port' | 'username' | 'passwordEnc'>) {
  const host = net.isIPv6(p.host) ? `[${p.host}]` : p.host;
  const auth = p.username ? `${encodeURIComponent(p.username)}:${p.passwordEnc ? encodeURIComponent(decryptSecret(p.passwordEnc)) : ''}@` : '';
  return `${p.protocol}://${auth}${host}:${p.port}`;
}

/** 账户或 OAuth 应用选的代理；没选或代理已被删除时返回 undefined，表示直连 */
export async function proxyUrlById(id: number | null | undefined) {
  if (!id) return undefined;
  const row = await db.query.proxies.findFirst({ where: eq(proxies.id, id) });
  return row ? resolveProxy(row) : undefined;
}

export async function resolveProxy(row: Pick<Proxy, 'protocol' | 'host' | 'port' | 'username' | 'passwordEnc'>) {
  return isNode(row) ? nodeTunnel(row) : proxyUrl(row);
}

/** 账号绑定的代理或代理组对应的连接地址 */
export async function accountProxyUrl(account: { proxyId: number | null; proxyGroupId?: number | null }) {
  return proxyUrlById(await accountProxyId(account));
}

export function releaseProxy(row: Proxy) {
  const url = isNode(row) ? stopNodeTunnel(row.passwordEnc) : proxyUrl(row);
  if (!url) return;
  void agents.get(url)?.destroy();
  agents.delete(url);
}

export async function accountsUsingProxy(id: number) {
  const row = await db.query.proxies.findFirst({ where: eq(proxies.id, id), columns: { groupId: true } });
  const where = row?.groupId
    ? or(eq(accounts.proxyId, id), eq(accounts.proxyGroupId, row.groupId))
    : eq(accounts.proxyId, id);
  return db.select({ id: accounts.id, enabled: accounts.enabled }).from(accounts).where(where);
}

/** 通过代理建立到 host:port 的 TCP 隧道 */
export async function openTunnel(url: string, host: string, port: number, timeoutMs = 20_000): Promise<net.Socket> {
  const u = new URL(url);
  const protocol = u.protocol.replace(/:$/, '');
  const proxyHost = u.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = Number(u.port) || (protocol === 'https' ? 443 : 80);
  const username = decodeURIComponent(u.username);
  const password = decodeURIComponent(u.password);

  if (protocol === 'socks5' || protocol === 'socks4') {
    const { socket } = await SocksClient.createConnection({
      proxy: { host: proxyHost, port: proxyPort, type: protocol === 'socks4' ? 4 : 5, ...(username ? { userId: username, password } : {}) },
      command: 'connect',
      destination: { host, port },
      timeout: timeoutMs,
    });
    return socket;
  }

  return new Promise<net.Socket>((resolve, reject) => {
    const authority = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
    const socket =
      protocol === 'https'
        ? tls.connect({ host: proxyHost, port: proxyPort, ...(net.isIP(proxyHost) ? {} : { servername: proxyHost }) })
        : net.connect({ host: proxyHost, port: proxyPort });
    const timer = setTimeout(() => fail(new Error(L('连接代理超时', 'Proxy connection timed out'))), timeoutMs);
    let buf = Buffer.alloc(0);
    const fail = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buf.length > 16 * 1024) fail(new Error(L('代理返回的响应头过长', 'Proxy response headers are too long')));
        return;
      }
      socket.off('data', onData);
      clearTimeout(timer);
      const status = buf.subarray(0, buf.indexOf('\r\n')).toString('latin1');
      const code = Number(status.split(' ')[1]);
      if (code !== 200) {
        socket.destroy();
        return reject(
          new Error(
            code === 407
              ? L('代理认证失败（407），请检查用户名和密码', 'Proxy authentication failed (407); check the username and password')
              : L(`代理拒绝连接：${status}`, `Proxy refused the connection: ${status}`),
          ),
        );
      }
      const rest = buf.subarray(end + 4);
      if (rest.length) socket.unshift(rest);
      resolve(socket);
    };
    socket.once(protocol === 'https' ? 'secureConnect' : 'connect', () => {
      const headers = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
      if (username) headers.push(`Proxy-Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', onData);
    socket.once('error', fail);
  });
}

// 同一个代理复用一个连接池；改了代理地址或密码会生成新的 key
const agents = new Map<string, Agent>();

export function proxyAgent(url: string) {
  let agent = agents.get(url);
  if (!agent) {
    agent = new Agent({
      connect: (opts, callback) => {
        const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80);
        openTunnel(url, opts.hostname, port).then(
          (socket) => {
            if (opts.protocol !== 'https:') return callback(null, socket);
            const secure = tls.connect({ socket, servername: opts.servername || opts.hostname, ALPNProtocols: ['http/1.1'] });
            secure.once('secureConnect', () => callback(null, secure));
            secure.once('error', (err) => callback(err, null));
          },
          (err: Error) => callback(err, null),
        );
      },
    });
    agents.set(url, agent);
  }
  return agent;
}

/** 有代理时经代理请求，否则直接用全局 fetch */
export async function fetchVia(
  proxy: string | undefined,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: URLSearchParams | string; signal?: AbortSignal },
) {
  if (!proxy) return fetch(url, init);
  return undiciFetch(url, { ...init, dispatcher: proxyAgent(proxy) });
}

/** 测试代理：经代理连到目标地址，返回用时 */
export async function testProxy(proxy: Pick<Proxy, 'protocol' | 'host' | 'port' | 'username' | 'passwordEnc'>, target: string) {
  const m = /^([\w.-]+):(\d{1,5})$/.exec(target.trim());
  if (!m) return { ok: false as const, error: L('目标地址格式应为 主机:端口，例如 imap.gmail.com:993', 'Target must be host:port, e.g. imap.gmail.com:993') };
  const started = Date.now();
  const host = m[1]!;
  const port = Number(m[2]);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const socket = await openTunnel(await resolveProxy(proxy), host, port);
      // SOCKS 入口可能在上游握手之前就确认成功。对隐式 TLS 端口验证到目标服务器的握手。
      if (isNode(proxy) && [443, 465, 993, 995].includes(port)) {
        const secure = tls.connect({ socket, ...(net.isIP(host) ? {} : { servername: host }) });
        try {
          await new Promise<void>((resolve, reject) => {
            secure.setTimeout(15_000, () => reject(new Error('Proxy connection timed out')));
            secure.once('secureConnect', resolve);
            secure.once('error', reject);
            secure.once('close', () => reject(new Error('Proxy connection closed')));
          });
        } finally {
          secure.destroy();
        }
      }
      socket.destroy();
      return { ok: true as const, ms: Date.now() - started };
    } catch (err) {
      lastErr = err;
      const text = String((err as Error)?.message ?? err);
      // 节点上游偶发断连时自动重试一次，避免把不稳定的节点误报成 SSL 错误
      if (attempt === 0 && /disconnected before secure TLS|ECONNRESET|EPROTO|socket hang up|Proxy connection closed/i.test(text)) {
        await delay(300);
        continue;
      }
      break;
    }
  }
  return { ok: false as const, error: describeProxyError(lastErr, isNode(proxy) ? nodeTunnelLastError(proxy.passwordEnc) : null) };
}

export function describeProxyError(err: unknown, upstreamHint?: string | null) {
  const base = describeProxyErrorBase(err);
  return upstreamHint ? `${base}（${upstreamHint}）` : base;
}

function describeProxyErrorBase(err: unknown) {
  const e = err as Error & { code?: string };
  // socks 库的错误没有 code，只能看信息
  const text = `${e?.code ?? ''} ${e?.message ?? ''}`;
  if (/upstream connect failed/i.test(text))
    return L('节点上游拒绝连接，节点可能已失效或拥堵，请换一个节点或稍后重试', 'The node upstream refused the connection; the node may be down or congested. Try another node or retry later');
  if (/disconnected before secure TLS|certificate|CERT_|EPROTO|SSL|TLS/i.test(text))
    return L(
      '节点 TLS/SSL 握手失败，多半是节点本身不稳定或证书/SNI 配置有误，请换一个节点或稍后重试',
      'Node TLS/SSL handshake failed; the node is likely unstable or has a bad certificate/SNI. Try another node or retry later',
    );
  if (/ECONNREFUSED/.test(text)) return L('代理拒绝连接，请检查代理地址和端口', 'The proxy refused the connection; check the proxy host and port');
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return L('无法解析代理地址', 'Could not resolve the proxy host');
  if (e?.code === 'ETIMEDOUT' || /timed? ?out|超时/i.test(e?.message ?? ''))
    return L('连接超时：代理或目标地址无法访问', 'Connection timed out: the proxy or target is unreachable');
  if (/authentication|auth/i.test(e?.message ?? ''))
    return L('代理认证失败，请检查用户名和密码', 'Proxy authentication failed; check the username and password');
  return e?.message || String(err);
}
