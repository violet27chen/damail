/** 纯函数式重试：限定次数与时间预算内执行异步任务，全部失败时抛出最后一次错误。 */
export async function runWithRetry<T>(opts: {
  maxAttempts: number;
  budgetMs: number;
  delayMs?: number;
  run: (attempt: number) => Promise<T>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? Date.now;
  const started = now();
  const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts));
  let lastErr: unknown = new Error('retry failed');
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1 && now() - started >= opts.budgetMs) break;
    try {
      return await opts.run(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && now() - started < opts.budgetMs) {
        await sleep(opts.delayMs ?? 0);
      }
    }
  }
  throw lastErr;
}
