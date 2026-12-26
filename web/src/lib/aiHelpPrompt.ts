/**
 * 点击「不会用，发给AI教你用」时复制到剪贴板的提示词。
 * 面向可直接发 HTTP 请求的 agent：只覆盖账号信息查询与收件轮询，不涉及任何设置/修改接口；
 * 只在剪贴板里出现，不展示在网页上，不包含真实账号密码或授权码。
 */
export const AI_HELP_PROMPT = `你是可以直接发 HTTP 请求的 agent。请通过 DaMail 的 HTTP 接口帮我完成收件等待，不要操控网页，也不要调用任何设置或修改类接口。

服务地址：http://172.18.27.24:8787
所有请求都带请求头 x-damail: 1（本部署为免登录模式；如返回 401，先调 GET /api/auth/status 确认状态再处理）。

执行步骤：
1. 获取全部账号信息：调用 GET /api/v1/accounts 拿到所有账号（邮箱、地区、代理出口地区、说明、未读数、同步状态等）；如需 TOTP 或密码，再调用 GET /api/admin/accounts/vault。这些信息只用于掌握账号情况，不要在回复里明文输出密码、授权码或 TOTP。
2. 记录当前收件基线：调用 GET /api/v1/messages?view=everything&include=code&limit=50，记下最新邮件的 id 与时间；include=code 会直接返回每封邮件的 verificationCode 字段。
3. 轮询收件：每轮先调用 POST /api/admin/accounts/sync?wait=1&scope=inbox&waitMs=10000（带 x-damail: 1，会等待并同步收件箱），再调用 GET /api/v1/messages?view=everything&include=code&limit=50 检查是否出现比基线更新的邮件；未出现就继续下一轮，直到收到新邮件才结束。
4. 收到新邮件后，用简洁中文汇报：哪个邮箱账号收到、发件人、主题、时间、正文要点；如果它的 verificationCode 不为空，直接把验证码原样告诉我，不要只说「有验证码」。

只调用上述查询和同步接口，不改动账号资料、备注、代理、AI 配置、公共说明或邮件状态。现在开始执行，收到邮件并汇报后结束。`;
