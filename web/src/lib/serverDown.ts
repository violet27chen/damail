/**
 * 后端不可达（重新部署、容器重启中、网关 502/503/504 等）时，通知界面显示「正在更新系统中」，
 * 而不是让用户看到登录页或「连不上服务器」的报错。
 */
let down = false;
const listeners = new Set<() => void>();

export function notifyServerDown(): void {
  if (down) return;
  down = true;
  for (const listener of listeners) listener();
}

export function subscribeServerDown(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isServerDown(): boolean {
  return down;
}
