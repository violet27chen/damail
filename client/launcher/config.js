// 构建时由 GitHub Actions 注入默认服务器地址（仓库变量 DAMAIL_CLIENT_URL 或手动触发输入）。
// 留空时客户端首次启动会显示地址输入框，填写一次后永久记住。
window.__DAMAIL_CLIENT_CONFIG__ = {
  defaultServerUrl: '',
  appName: '706工坊谷歌邮箱平台',
};
