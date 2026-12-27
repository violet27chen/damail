import { eq } from 'drizzle-orm';
import type { ImapFlow } from 'imapflow';
import { db } from '../db/index.js';
import { accounts } from '../db/schema.js';
import { accountCredentials } from '../services/oauth.js';
import { accountProxyId, recordProxyHealth } from '../services/proxy-groups.js';
import { proxyUrlById } from '../services/proxy.js';
import { runWithRetry } from '../lib/retry.js';
import { createImapClient, describeImapError } from './imap.js';
import { L } from '../i18n/index.js';

const IDLE_CLOSE_MS = 60_000;
/** 单个候选节点的 IMAP 连接超时：坏节点快速放弃换下一个，不拖到默认 30 秒 */
const ATTEMPT_CONNECT_TIMEOUT_MS = 10_000;

async function connectWithTimeout(client: ImapFlow): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client.connect(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('IMAP connect timed out')), ATTEMPT_CONNECT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 写操作（标记、移动、APPEND）走独立的 IMAP 连接，不打断同步连接上的 IDLE 和增量同步。
 * 每个账户一条，按顺序执行，空闲 60 秒后断开。
 * 绑定代理组时：连接失败自动把坏节点记入冷却并换组内下一个候选节点重试（此前只试 1 个节点，
 * 一旦抽到不通的节点，标记已读就会直接报错失败、本地也不生效）。
 */
class AccountWriter {
  private client: ImapFlow | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly accountId: number) {}

  run<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      if (this.timer) clearTimeout(this.timer);
      try {
        return await fn(await this.connect());
      } catch (err) {
        // 连接状态未知时直接丢弃，下次重新连接
        this.client?.close();
        this.client = null;
        throw err;
      } finally {
        this.timer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
      }
    });
    this.queue = task.catch(() => {});
    return task;
  }

  private async connect(): Promise<ImapFlow> {
    if (this.client?.usable) return this.client;
    const account = await db.query.accounts.findFirst({ where: eq(accounts.id, this.accountId) });
    if (!account) throw new Error(L('账户不存在', 'Account not found'));
    const credentials = await accountCredentials(account);
    const groupBound = Boolean(account.proxyGroupId);

    return runWithRetry({
      maxAttempts: groupBound ? 8 : 2,
      budgetMs: 25_000,
      delayMs: 200,
      run: async () => {
        const proxyId = groupBound ? await accountProxyId(account) : (account.proxyId ?? null);
        const proxy = await proxyUrlById(proxyId);
        const client = createImapClient({
          host: account.imapHost,
          port: account.imapPort,
          secure: account.imapSecure,
          username: account.username,
          ...credentials,
          proxy,
        });
        client.on('error', () => {});
        try {
          await connectWithTimeout(client);
        } catch (err) {
          client.close();
          if (groupBound && proxyId) {
            recordProxyHealth(proxyId, false, undefined, describeImapError(err).slice(0, 200));
          }
          throw err;
        }
        this.client = client;
        if (groupBound && proxyId) recordProxyHealth(proxyId, true);
        return client;
      },
    });
  }

  async close() {
    if (this.timer) clearTimeout(this.timer);
    const client = this.client;
    this.client = null;
    if (client) await client.logout().catch(() => client.close());
  }
}

const writers = new Map<number, AccountWriter>();

export function withImapWriter<T>(accountId: number, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  let w = writers.get(accountId);
  if (!w) writers.set(accountId, (w = new AccountWriter(accountId)));
  return w.run(fn);
}

export async function closeImapWriters() {
  await Promise.all([...writers.values()].map((w) => w.close()));
  writers.clear();
}

export async function closeImapWriter(accountId: number) {
  const writer = writers.get(accountId);
  writers.delete(accountId);
  await writer?.close();
}
