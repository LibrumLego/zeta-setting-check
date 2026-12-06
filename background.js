import {bindingKey, collectSelection, collectTabSelection, COMMAND_ID, draftPrefix, FRAME_PAGES, legacyDraftKey, MENU_ID, noticeKey, pendingKey, readRoomHeader, roomKey, zetaRoomId, zetaRoomTitle} from './capture.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({id: MENU_ID, title: '설정과 대조', contexts: ['selection'],
    documentUrlPatterns: FRAME_PAGES});
  return chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true});
});

function openAndCapture(tab, info) {
  if (!Number.isInteger(tab?.id) || (tab.url && !roomKey(tab.url)) || (info && !roomKey(tab.url))) return;
  // The call itself must happen during the user gesture, before any await.
  const opening = chrome.sidePanel.open({tabId: tab.id}).catch(console.warn);
  return Promise.all([opening, captureSelection(info, tab)]);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  return openAndCapture(tab, info);
});

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== COMMAND_ID) return;
  return openAndCapture(tab);
});

export async function captureSelection(info, tab) {
  const [selection, title] = await Promise.all([
    info ? collectSelection(info, tab, chrome) : collectTabSelection(tab, chrome),
    captureRoomTitle(tab, info ?? {})
  ]);
  if (!selection) return;
  const resolvedTitle = title || selection.title ||
    (selection.frameId > 0 ? await captureRoomTitle(tab, {frameId: selection.frameId}) : '');
  const record = resolvedTitle ? {...selection, title: resolvedTitle} : selection;
  if (selection.denied) {
    await chrome.storage.session.set({[noticeKey(tab.id)]: {room: selection.room, notice: 'Alt+Shift+Z를 눌러 주세요.'}});
  } else if (selection.notice) {
    await chrome.storage.session.set({[noticeKey(tab.id)]: record});
  } else {
    await chrome.storage.session.set({[pendingKey(tab.id)]: {...record, id: crypto.randomUUID()}});
    await chrome.storage.session.remove(noticeKey(tab.id));
  }
}

async function captureRoomTitle(tab, info) {
  if (!Number.isInteger(tab?.id) || !zetaRoomId(tab.url)) return '';
  const frames = [{id: 0, args: [new URL(tab.url).pathname]}];
  if (Number.isInteger(info.frameId) && info.frameId > 0) {
    frames.push({id: info.frameId, args: ['', info.frameUrl ?? '']});
  }
  for (const {id, args} of frames) {
    try {
      const [frame] = await chrome.scripting.executeScript({
        target: {tabId: tab.id, frameIds: [id]}, func: readRoomHeader, args
      });
      const title = zetaRoomTitle(frame?.result);
      if (title) return title;
    } catch {
      // The other frame can still be readable when Chrome denies this injection.
    }
  }
  return zetaRoomTitle(tab.title);
}

chrome.tabs.onRemoved.addListener(async tabId => {
  const keys = Object.keys(await chrome.storage.session.get(null));
  const drafts = keys.filter(key => key.startsWith(draftPrefix(tabId)));
  await chrome.storage.session.remove([pendingKey(tabId), bindingKey(tabId), legacyDraftKey(tabId), noticeKey(tabId), ...drafts]);
});
