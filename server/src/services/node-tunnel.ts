import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from '../config.js';
import { L } from '../i18n/index.js';
import { decryptSecret } from '../lib/crypto.js';
import type { Proxy } from '../db/schema.js';

// 一个正在使用的节点对应一个仅监听本机的 SOCKS5 入口。相同节点的邮箱共用入口，
// 让 IMAP、SMTP、Graph 和 OAuth 都能沿用原来的代理连接逻辑。
type Tunnel = { child?: ChildProcess; ready: Promise<string>; url?: string; errors: string[] };
const tunnels = new Map<string, Tunnel>();

async function freePort() {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = (listener.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return port;
}

/** 等待 SOCKS5 认证入口就绪，避免仅凭端口开放误用其他程序。 */
async function ready(port: number, password: string) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => socket.write(Buffer.from([5, 1, 2])));
    let auth = false;
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      const data = Buffer.concat([pending, chunk]);
      if (data.length < 2) {
        pending = data;
        return;
      }
      if (auth) return finish(data[0] === 1 && data[1] === 0);
      if (data[0] !== 5 || data[1] !== 2) return finish(false);
      auth = true;
      pending = Buffer.alloc(0);
      socket.write(Buffer.from([1, 6, ...Buffer.from('damail'), password.length, ...Buffer.from(password)]));
    });
  });
}

async function start(key: string, tunnel: Tunnel) {
  const port = await freePort();
  const password = randomBytes(24).toString('hex');
  const node = JSON.parse(decryptSecret(key));
  const settings = {
    'socks-port': port,
    'allow-lan': false,
    'bind-address': '127.0.0.1',
    authentication: [`damail:${password}`],
    'log-level': 'warning',
    mode: 'rule',
    proxies: [{ ...node, name: 'mail' }],
    rules: ['MATCH,mail'],
  };
  if (tunnels.get(key) !== tunnel) throw new Error(L('代理已变更', 'Proxy changed'));
  // 配置只走标准输入，不写临时文件、命令行或日志。不给子进程传递数据库和主密钥环境变量。
  // Mihomo 会独占工作目录中的 cache.db。每个内核单独使用一个临时目录，退出后清理。
  const directory = mkdtempSync(join(tmpdir(), 'damail-node-'));
  const child = spawn(config.mihomoPath, ['-f', '-', '-d', directory], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  tunnel.child = child;
  // mihomo 的运行日志默认写到 stdout，stderr 只有致命错误，两个流都要抓
  const capture = (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      const s = line.trim();
      if (!s) continue;
      const safe = s
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
        .slice(0, 300);
      if (/\[(WARN|ERROR)\]|upstream|TLS|handshake|certificate|connect|dial|failed|refused|timeout|error/i.test(safe)) {
        console.warn(`[node-tunnel] ${safe}`);
      }
      tunnel.errors.push(safe);
      if (tunnel.errors.length > 12) tunnel.errors.shift();
    }
  };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  const remove = () => {
    if (tunnels.get(key) === tunnel) tunnels.delete(key);
  };
  child.once('exit', remove);
  child.once('error', remove);
  child.once('close', () => {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      console.warn('[proxy] 无法清理节点临时目录');
    }
  });
  child.stdin.on('error', remove);
  child.stdin.end(JSON.stringify(settings));
  for (let i = 0; i < 100 && tunnels.get(key) === tunnel; i++) {
    if (await ready(port, password)) {
      if (tunnels.get(key) !== tunnel) break;
      tunnel.url = `socks5://damail:${password}@127.0.0.1:${port}`;
      return tunnel.url;
    }
    await delay(50);
  }
  child.kill();
  throw new Error(L('节点启动失败，请检查 Mihomo 和节点参数', 'Could not start the node. Check Mihomo and the node settings'));
}

export function nodeTunnel(proxy: Pick<Proxy, 'passwordEnc'>) {
  const key = proxy.passwordEnc;
  if (!key) throw new Error(L('节点配置缺失', 'Missing node configuration'));
  const running = tunnels.get(key);
  if (running) return running.ready;
  const tunnel: Tunnel = {
    errors: [],
    ready: Promise.resolve().then(() => start(key, tunnel)).catch((err) => {
      if (tunnels.get(key) === tunnel) tunnels.delete(key);
      throw err;
    }),
  };
  tunnels.set(key, tunnel);
  return tunnel.ready;
}

/** 读取节点内核最近一条上游报错（仅内存，不含凭证） */
export function nodeTunnelLastError(key: string | null | undefined) {
  return key ? (tunnels.get(key)?.errors.at(-1) ?? null) : null;
}

/** 读取节点内核最近多条上游报错，供测速接口直接展示诊断详情 */
export function nodeTunnelErrors(key: string | null | undefined) {
  return key ? [...(tunnels.get(key)?.errors ?? [])] : [];
}

export function stopNodeTunnel(key: string | null) {
  if (!key) return;
  const tunnel = tunnels.get(key);
  tunnels.delete(key);
  tunnel?.child?.kill();
  return tunnel?.url;
}

export function stopNodeTunnels() {
  for (const key of tunnels.keys()) stopNodeTunnel(key);
}

process.once('exit', stopNodeTunnels);
