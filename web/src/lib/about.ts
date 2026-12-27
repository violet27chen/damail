/** 「关于」页用到的项目信息（内网私有部署：不展示上游开源仓库与作者外链） */

/** 对外隐藏上游开源仓库：留空时不显示 GitHub、Star 和反馈按钮 */
export const REPO_URL: string = '';

export const SITE_URL = '';
export const docsUrl = (path: string, locale: string) => `${SITE_URL}/${locale === 'zh-CN' ? 'zh/' : ''}docs/${path}`;

export const APP_VERSION = __APP_RELEASE__.version;
