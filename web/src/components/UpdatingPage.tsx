import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect } from 'react';
import { t } from '../i18n';

/**
 * 后端正在重启 / 重新部署时显示，替代登录页和「连不上服务器」报错。
 * 每隔几秒探测一次 /api/auth/status，恢复后自动刷新页面拿到新版本。
 */
export function UpdatingPage() {
  useEffect(() => {
    let stopped = false;
    let reloaded = false;
    const probe = async () => {
      if (stopped || reloaded) return;
      try {
        const res = await fetch('/api/auth/status', { headers: { 'x-damail': '1' }, credentials: 'same-origin' });
        if (res.ok && !stopped && !reloaded) {
          reloaded = true;
          location.reload();
        }
      } catch {
        // 还没恢复，下一轮继续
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
