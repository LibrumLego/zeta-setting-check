import {bindingKey, collectSelection, draftPrefix, FRAME_PAGES, legacyDraftKey, MENU_ID, noticeKey, pendingKey} from './capture.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({id: MENU_ID, title: '설정과 대조', contexts: ['selection'],
    documentUrlPatterns: FRAME_PAGES});
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const selection = await collectSelection(info, tab, chrome);
  if (!selection) return;
  if (selection.notice) {
    await chrome.storage.session.set({[noticeKey(tab.id)]: selection});
  } else {
    await chrome.storage.session.set({[pendingKey(tab.id)]: {...selection, id: crypto.randomUUID()}});
    await chrome.storage.session.remove(noticeKey(tab.id));
  }
  await chrome.action.setBadgeText({tabId: tab.id, text: selection.notice ? '!' : '1'});
  await chrome.action.setTitle({tabId: tab.id, title: selection.notice || '설정 반영 점검기'});
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const keys = Object.keys(await chrome.storage.session.get(null));
  const drafts = keys.filter(key => key.startsWith(draftPrefix(tabId)));
  await chrome.storage.session.remove([pendingKey(tabId), bindingKey(tabId), legacyDraftKey(tabId), noticeKey(tabId), ...drafts]);
});
