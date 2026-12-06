export const MENU_ID = 'zeta-check-selection';
export const COMMAND_ID = 'check-selection';
export const ZETA_PAGES = ['https://zeta-ai.io/*', 'https://*.zeta-ai.io/*'];
export const FRAME_PAGES = [...ZETA_PAGES, 'https://frame.pingpong.ai/*'];

export function roomKey(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !/(^|\.)zeta-ai\.io$/u.test(url.hostname)) return '';
    // 쿼리나 해시에 방을 구분하는 값이 들어갈 수 있다. 추적 매개변수만 버린다.
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/iu.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.hostname + url.pathname.replace(/\/+$/u, '') + url.search + url.hash;
  } catch {
    return '';
  }
}

export function zetaRoomId(raw) {
  if (!roomKey(raw)) return '';
  return /^(?:\/[^/]+)?\/rooms\/([\w-]+)\/?$/u.exec(new URL(raw).pathname)?.[1] ?? '';
}

export function zetaRoomTitle(title) {
  const cleaned = (title ?? '').trim().replace(/\s+[-–—|·]\s*(?:zeta|제타)\s*$/iu, '').trim();
  return /^(?:zeta|제타)$/iu.test(cleaned) ? '' : cleaned.slice(0, 80);
}

export const roomPlotKey = id => 'room-plot:' + id;
export const pendingKey = tabId => 'pending:' + tabId;
export const bindingKey = tabId => 'binding:' + tabId;
export const legacyDraftKey = tabId => 'draft:' + tabId;
export const draftPrefix = tabId => legacyDraftKey(tabId) + ':';
export const draftKey = (tabId, room) => draftPrefix(tabId) + room;
export const noticeKey = tabId => 'notice:' + tabId;
export const EDITABLE_NOTICE = '선택에 입력칸이 포함되어 점검을 건너뛰었어요. 일반 말풍선 본문을 선택하세요.';

// Chrome injects this function into one frame, without extension bindings.
export function readRoomHeader(pathname, frameUrl = '') {
  if (pathname) {
    if (location.pathname !== pathname) return '';
  } else if (location.protocol !== 'https:' ||
      !/^(?:frame\.pingpong\.ai|(?:[^.]+\.)*zeta-ai\.io)$/iu.test(location.hostname) ||
      (frameUrl && location.href !== new URL(frameUrl).href)) {
    return '';
  }
  const back = /^[<‹〈«←]+\s*/u;
  const selectors = [
    '[data-testid="room-title"], [data-testid="chat-room-title"]',
    'button[aria-label="Open plot profile"], button[aria-label="플롯 프로필 열기"]',
    'header h1, header h2, [role="banner"] [role="heading"]',
    'header, [role="banner"]'
  ];
  for (const selector of selectors) {
    for (const header of document.querySelectorAll(selector)) {
      const text = (header.innerText ?? '').trim();
      if (selector === selectors.at(-1) && !back.test(text)) continue;
      const title = text.replace(back, '').split(/\r?\n/u).find(line => line.trim())?.trim();
      if (title && !/^(?:제타|zeta)$/iu.test(title)) return title;
    }
  }
  return '';
}

// Chrome이 이 함수만 선택한 프레임에 주입한다. 외부 바인딩이나 입력칸 값에 접근하지 않는다.
export function readPageSelection() {
  const readTitle = () => {
    const back = /^[<‹〈«←]+\s*/u;
    const selectors = [
      '[data-testid="room-title"], [data-testid="chat-room-title"]',
      'button[aria-label="Open plot profile"], button[aria-label="플롯 프로필 열기"]',
      'header h1, header h2, [role="banner"] [role="heading"]',
      'header, [role="banner"]'
    ];
    for (const selector of selectors) {
      for (const header of document.querySelectorAll(selector)) {
        const text = (header.innerText ?? '').trim();
        if (selector === selectors.at(-1) && !back.test(text)) continue;
        const title = text.replace(back, '').split(/\r?\n/u).find(line => line.trim())?.trim();
        if (title && !/^(?:제타|zeta)$/iu.test(title)) return title;
      }
    }
    return '';
  };
  const meta = {href: location.href, title: readTitle() || document.title || ''};
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return {...meta, text: ''};
  const editable = 'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const element = node => node?.nodeType === 1 ? node : node?.parentElement;
  const range = selection.getRangeAt(0);
  const ancestor = element(range.commonAncestorContainer);
  if (document.designMode === 'on' || ancestor?.closest(editable) ||
      Array.from(ancestor?.querySelectorAll(editable) ?? []).some(node => range.intersectsNode(node))) {
    return {...meta, editable: true};
  }
  return {...meta, text: selection.toString()};
}

export async function collectSelection(info, tab, api) {
  const room = roomKey(tab?.url);
  if (!room || !Number.isInteger(tab?.id) || info.menuItemId !== MENU_ID) return null;
  if (info.editable) return {room, notice: EDITABLE_NOTICE};
  let refreshed;
  try {
    const [response] = await api.scripting.executeScript({
      target: {tabId: tab.id, frameIds: [info.frameId ?? 0]}, func: readPageSelection
    });
    if (response?.result?.editable) return {room, notice: EDITABLE_NOTICE};
    refreshed = response?.result?.text;
  } catch {
    // 다른 출처 프레임은 activeTab만으로 주입할 수 없다. 클릭 순간의 선택문을 보존한다.
  }
  const fallback = info.selectionText ?? '';
  if (!fallback.trim()) return null;
  const compact = value => value.replace(/\s+/gu, '');
  return {room, text: refreshed && compact(refreshed) === compact(fallback) ? refreshed : fallback};
}

export async function collectTabSelection(tab, api) {
  if (!Number.isInteger(tab?.id) || (tab.url && !roomKey(tab.url))) return null;
  let frames;
  try {
    frames = await api.scripting.executeScript({
      target: {tabId: tab.id, allFrames: true}, func: readPageSelection
    });
  } catch {
    return {room: roomKey(tab.url), denied: true};
  }
  const list = frames ?? [];
  const top = list.find(frame => frame?.frameId === 0) ?? list[0];
  const zetaFrame = list.find(frame => roomKey(frame?.result?.href));
  const pingpongFrame = list.find(frame => /^https:\/\/frame\.pingpong\.ai\//iu.test(frame?.result?.href ?? ''));
  const url = tab.url || zetaFrame?.result?.href || top?.result?.href || '';
  const room = roomKey(url);
  if (!room && !pingpongFrame) return null;
  const title = zetaRoomTitle(top?.result?.title) ||
    zetaRoomTitle(list.find(frame => zetaRoomTitle(frame?.result?.title))?.result?.title) ||
    zetaRoomTitle(tab.title);
  const base = title ? {room, url, title} : {room, url};
  const editable = list.find(frame => frame?.result?.editable);
  if (editable) return {...base, notice: EDITABLE_NOTICE, frameId: editable.frameId};
  const picked = list.find(frame => frame?.result?.text?.trim());
  if (picked) return {...base, text: picked.result.text, frameId: picked.frameId};
  return {...base, notice: '선택한 대화가 없어요. 대화를 드래그한 뒤 Alt+Shift+Z 또는 패널의 가져오기 버튼(말풍선 밖 우클릭도 가능)을 사용하세요.'};
}
