(function () {
  var ONLINE = __ONLINE__;
  var SETUP_URL = __SETUP_URL__;
  var ID = 'damail-offline-overlay';
  var existing = document.getElementById(ID);
  if (ONLINE) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;
  if (!document.body) return;

  var box = document.createElement('div');
  box.id = ID;
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#f0f4fa;display:flex;align-items:center;justify-content:center;padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#1f2937;';
  box.innerHTML = '<div style="width:100%;max-width:420px;padding:32px 28px;background:#fff;border:1px solid #dbe3ef;border-radius:16px;box-shadow:0 12px 32px rgba(22,119,255,.08);text-align:center;">'
    + '<div style="width:64px;height:64px;margin:0 auto 18px;border-radius:18px;background:#fffbeb;border:1px solid #fde68a;display:flex;align-items:center;justify-content:center;font-size:30px;">&#9888;</div>'
    + '<div style="margin:0 0 10px;font-size:19px;font-weight:600;">暂时连不上服务器</div>'
    + '<div style="margin:0;font-size:13.5px;line-height:1.7;color:#6b7280;">请确认电脑已连接 706 内网（Wi-Fi 或有线），706工坊谷歌邮箱平台 服务正在运行；刚更新部署时请稍等几秒再重试，也可以修改服务器地址。</div>'
    + '<div style="margin-top:24px;display:flex;gap:10px;">'
    + '<button data-damail-retry type="button" style="flex:1;height:42px;border:0;border-radius:9px;background:#1677ff;color:#fff;font-size:14px;font-weight:600;cursor:pointer;">重试连接</button>'
    + '<button data-damail-change type="button" style="flex:1;height:42px;border:1px solid #dbe3ef;border-radius:9px;background:#fff;color:#1f2937;font-size:14px;font-weight:600;cursor:pointer;">修改地址</button>'
    + '</div>'
    + '</div>';
  document.body.appendChild(box);

  box.querySelector('[data-damail-retry]').addEventListener('click', function () {
    window.location.reload();
  });
  box.querySelector('[data-damail-change]').addEventListener('click', function () {
    if (window.__TAURI__ && window.__TAURI__.core) {
      window.__TAURI__.core.invoke('clear_server_url').then(function () {
        window.location.replace(SETUP_URL);
      }).catch(function () {
        window.location.replace(SETUP_URL);
      });
    } else {
      window.location.replace(SETUP_URL);
    }
  });
})();
