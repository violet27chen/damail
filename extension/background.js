'use strict';

const KEY = 'vipAutoLogin';
const GOOGLE_LOGIN_ORIGIN = 'https://accounts.google.com';

// 一旦标签页离开谷歌登录域（登录完成或跳到其它应用），立刻把会话存储里残留的密码字段抹掉
async function scrubPassword() {
  const data = await chrome.storage.session.get(KEY);
  const entry = data[KEY];
  if (!entry || !('password' in entry) || !entry.password) return;
  const { password: _pw, ...rest } = entry;
  await chrome.storage.session.set({ [KEY]: { ...rest, passwordSubmitted: true, leftPasswordStep: true } });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  if (!changeInfo.url.startsWith(`${GOOGLE_LOGIN_ORIGIN}/`)) {
    void scrubPassword();
  }
});
