import test from 'node:test';
import assert from 'node:assert/strict';
import {collectSelection, collectTabSelection, draftKey, draftPrefix, EDITABLE_NOTICE, MENU_ID, roomKey, zetaRoomId, zetaRoomTitle} from './capture.js';

const tab = {id: 8, url: 'https://zeta-ai.io/ko/rooms/47'};

test('제타 방 ID는 언어 경로·쿼리·해시와 무관하고 제목의 서비스 접미사만 정리한다', () => {
  assert.equal(zetaRoomId(tab.url + '?utm_source=x#goog_rewarded'), '47');
  assert.equal(zetaRoomId('https://zeta-ai.io/en/rooms/47/'), '47');
  assert.equal(zetaRoomId('https://notzeta-ai.io/ko/rooms/47'), '');
  assert.equal(zetaRoomId('https://zeta-ai.io/ko/rooms/47/settings'), '');
  assert.equal(zetaRoomTitle('  Escape from Seoul - zeta  '), 'Escape from Seoul');
  assert.equal(zetaRoomTitle('제타'), '');
  assert.equal(zetaRoomTitle('등대 - 마지막 교대'), '등대 - 마지막 교대');
});
const info = {menuItemId: MENU_ID, frameId: 3, editable: false, selectionText: '첫째 둘째'};
const api = executeScript => ({scripting: {executeScript}});

test('실제 클릭 프레임만 지정하고 같은 선택문의 줄바꿈을 복원', async () => {
  const found = await collectSelection(info, tab, api(async ({target, func}) => {
    assert.deepEqual(target, {tabId: 8, frameIds: [3]});
    assert.equal(typeof func, 'function');
    return [{result: {text: '첫째\n둘째'}}];
  }));
  assert.deepEqual(found, {room: 'zeta-ai.io/ko/rooms/47', text: '첫째\n둘째'});
});

test('주입 거부, 응답 없음, 선택 변경이면 원래 선택문 사용', async () => {
  for (const run of [async () => {throw new Error('프레임 접근 거부');}, async () => [],
    async () => [{result: {text: '나중 선택'}}]]) {
    const found = await collectSelection(info, tab, api(run));
    assert.equal(found.text, info.selectionText);
  }
});

test('편집 영역은 원문 없이 안내, 비제타 페이지·다른 메뉴는 주입 전에 제외', async () => {
  const never = api(() => assert.fail('주입하면 안 됨'));
  const notice = {room: roomKey(tab.url), notice: EDITABLE_NOTICE};
  const editable = {...info, editable: true, get selectionText() {assert.fail('입력칸 선택문을 읽으면 안 됨');}};
  assert.deepEqual(await collectSelection(editable, tab, never), notice);
  assert.equal(await collectSelection(info, {...tab, url: 'https://else.invalid'}, never), null);
  assert.equal(await collectSelection({...info, menuItemId: 'other'}, tab, never), null);
  assert.deepEqual(await collectSelection(info, tab, api(async () => [{result: {editable: true}}])), notice);
});

test('방 키는 주소별 분리, 이름이 비슷한 타 도메인과 추적 쿼리 처리', () => {
  assert.equal(roomKey(tab.url + '/?utm_source=x'), roomKey(tab.url));
  assert.notEqual(roomKey(tab.url + '?room=1'), roomKey(tab.url + '?room=2'));
  assert.notEqual(roomKey(tab.url + '#room1'), roomKey(tab.url + '#room2'));
  for (const url of ['https://notzeta-ai.io/room', 'about:blank', '']) assert.equal(roomKey(url), '');
});

test('탭 안에서 방별 초안을 분리하고 탭 접두어로만 묶는다', () => {
  const room = roomKey(tab.url);
  assert.equal(draftKey(8, room), 'draft:8:' + room);
  assert.notEqual(draftKey(8, room), draftKey(8, ''));
  assert.ok(draftKey(8, '다른 방').startsWith(draftPrefix(8)));
  assert.ok(!draftKey(81, room).startsWith(draftPrefix(8)));
});

test('allFrames 선택 수집은 비어 있지 않은 프레임 선택을 반환하고 권한 거부·입력칸·빈 선택을 구분한다', async () => {
  let targetUsed;
  const api = results => ({scripting: {async executeScript({target}) {
    targetUsed = target;
    if (results instanceof Error) throw results;
    return results;
  }}});
  const picked = await collectTabSelection(tab, api([
    {frameId: 0, result: {text: '   '}},
    {frameId: 5, result: {text: '도하나\n안녕.'}}
  ]));
  assert.deepEqual(targetUsed, {tabId: tab.id, allFrames: true});
  assert.deepEqual(picked, {room: roomKey(tab.url), url: tab.url, text: '도하나\n안녕.', frameId: 5});

  const noUrlTab = {id: 8};
  const fromHref = await collectTabSelection(noUrlTab, api([
    {frameId: 0, result: {href: 'https://zeta-ai.io/ko/rooms/47', title: '도하나 방 - zeta', text: ''}},
    {frameId: 5, result: {href: 'https://frame.pingpong.ai/v1/index.html', title: '', text: '도하나\n처음 뵙겠습니다.'}}
  ]));
  assert.deepEqual(fromHref, {
    room: 'zeta-ai.io/ko/rooms/47', url: 'https://zeta-ai.io/ko/rooms/47',
    title: '도하나 방', text: '도하나\n처음 뵙겠습니다.', frameId: 5
  });

  const iframeOnly = await collectTabSelection(noUrlTab, api([
    {frameId: 5, result: {href: 'https://frame.pingpong.ai/v1/index.html', title: '도하나 방', text: '도하나\n안녕.'}}
  ]));
  assert.deepEqual(iframeOnly, {
    room: '', url: 'https://frame.pingpong.ai/v1/index.html',
    title: '도하나 방', text: '도하나\n안녕.', frameId: 5
  });

  const nonZeta = await collectTabSelection(noUrlTab, api([
    {frameId: 0, result: {href: 'https://example.com', title: '예시', text: '선택'}}
  ]));
  assert.equal(nonZeta, null);

  const editable = await collectTabSelection(tab, api([{frameId: 0, result: {editable: true}}]));
  assert.equal(editable.notice, EDITABLE_NOTICE);

  const empty = await collectTabSelection(tab, api([{frameId: 0, result: {text: ''}}]));
  assert.match(empty.notice, /Alt\+Shift\+Z/);

  const denied = await collectTabSelection(tab, api(new Error('Cannot access contents of url')));
  assert.deepEqual(denied, {room: roomKey(tab.url), denied: true});

  assert.equal(await collectTabSelection({...tab, url: 'https://example.com'}, api([])), null);
});
