export const MENU_ID = 'zeta-check-selection';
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

export const pendingKey = tabId => 'pending:' + tabId;
export const bindingKey = tabId => 'binding:' + tabId;
export const legacyDraftKey = tabId => 'draft:' + tabId;
export const draftPrefix = tabId => legacyDraftKey(tabId) + ':';
export const draftKey = (tabId, room) => draftPrefix(tabId) + room;
export const noticeKey = tabId => 'notice:' + tabId;
export const EDITABLE_NOTICE = '선택에 입력칸이 포함되어 점검을 건너뛰었어요. 일반 말풍선 본문을 선택하세요.';

// Chrome이 이 함수만 선택한 프레임에 주입한다. 외부 바인딩이나 입력칸 값에 접근하지 않는다.
export function readPageSelection() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return {text: ''};
  const editable = 'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const element = node => node?.nodeType === 1 ? node : node?.parentElement;
  const range = selection.getRangeAt(0);
  const ancestor = element(range.commonAncestorContainer);
  if (document.designMode === 'on' || ancestor?.closest(editable) ||
      Array.from(ancestor?.querySelectorAll(editable) ?? []).some(node => range.intersectsNode(node))) {
    return {editable: true};
  }
  return {text: selection.toString()};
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
