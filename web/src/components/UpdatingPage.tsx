import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect } from 'react';
import { t } from '../i18n';

/** 带超时的 fetch，老浏览器没有 AbortSignal.timeout 时退回普通 fetch */
function fetchWithTimeout(url: string, timeoutMs: number) {
  const init: RequestInit = { headers: { 'x-damail': '1' }, credentials: 'same-origin' };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  return fetch(url, init);
}

/**
 * 后端正在重启 / 重新部署时显示，替代登录页和「连不上服务器」报错。
 * 每隔几秒探测一次 /api/auth/status，恢复后自动刷新页面拿到新版本。
 */
export function UpdatingPage() {
  useEffect(() => {
    let stopped = false;
    let reloaded = false;
    let probing = false;
    const probe = async () => {
      if (stopped || reloaded || probing) return;
      probing = true;
      try {
        const res = await fetchWithTimeout('/api/auth/status', 5000);
        // 反代配置错误时 /api 可能回退到 index.html（200 但是 HTML）；必须确认是真后端的 JSON，避免刷新死循环
        const contentType = res.headers.get('content-type') ?? '';
        if (!res.ok || !contentType.includes('application/json')) return;
        const data = (await res.json().catch(() => null)) as { needsSetup?: unknown } | null;
        if (data && typeof data.needsSetup === 'boolean' && !stopped && !reloaded) {
          reloaded = true;
          location.reload();
        }
      } catch {
        // 还没恢复，下一轮继续
      } finally {
        probing = false;
      }
    };
    const timer = window.setInterval(() => void probe(), 2500);
    void probe();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  const text = t.common.updating;
  return (
    <div className="minimal-updating" role="status" aria-live="polite">
      <div className="minimal-updating-card">
        <div className="minimal-updating-icon" aria-hidden="true">
          <SyncOutlined spin />
        </div>
        <h1 className="minimal-updating-title">{text.title}</h1>
        <p className="minimal-updating-desc">{text.desc}</p>
        <Button type="primary" size="large" icon={<ReloadOutlined />} onClick={() => location.reload()}>
          {text.refresh}
        </Button>
      </div>
    </div>
  );
}
