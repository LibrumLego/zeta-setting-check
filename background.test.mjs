import assert from 'node:assert/strict';
import test from 'node:test';
import {COMMAND_ID, MENU_ID, pendingKey, readRoomHeader} from './capture.js';

test('설치 시 아이콘을 패널에 연결하고 우클릭 동작이 끝나기 전에 대상 탭의 패널을 연다', async () => {
  let install, click, command, openedByAction, finishCapture;
  const events = [];
  const entries = {};
  const tab = {id: 7, url: 'https://zeta-ai.io/ko/rooms/panel-test', title: '패널 시연 - zeta'};
  globalThis.chrome = {
    runtime: {onInstalled: {addListener: listener => { install = listener; }}},
    contextMenus: {
      create() {},
      onClicked: {addListener: listener => { click = listener; }}
    },
    commands: {onCommand: {addListener: listener => { command = listener; }}},
    sidePanel: {
      async setPanelBehavior({openPanelOnActionClick}) { openedByAction = openPanelOnActionClick; },
      async open({tabId}) { events.push(['open', tabId]); }
    },
    tabs: {onRemoved: {addListener() {}}},
    scripting: {executeScript: ({target, func, args}) => {
      if (func === readRoomHeader) {
        events.push(['title', target.frameIds, args]);
        return Promise.resolve([{result: '선배 모임'}]);
      }
      events.push(['capture', target.allFrames ? 'all' : target.frameIds]);
      return new Promise(resolve => { finishCapture = resolve; });
    }},
    storage: {session: {async set(values) { Object.assign(entries, values); }, async remove() {}}}
  };
  try {
    await import('./background.js');
    await install();
    assert.equal(openedByAction, true);
    assert.equal(click({menuItemId: 'other'}, tab), undefined);
    assert.equal(click({menuItemId: MENU_ID}, {...tab, url: 'https://example.com'}), undefined);
    assert.equal(command('other-command', tab), undefined);
    assert.deepEqual(events, []);
    const saved = click({menuItemId: MENU_ID, frameId: 4, selectionText: '이브 안녕.'}, tab);
    assert.deepEqual(events, [['open', tab.id], ['capture', [4]], ['title', [0], ['/ko/rooms/panel-test']]]);
    assert.deepEqual(entries, {});
    finishCapture([{result: {text: '이브\n안녕.'}}]);
    await saved;
    assert.equal(entries[pendingKey(tab.id)].text, '이브\n안녕.');
    assert.equal(entries[pendingKey(tab.id)].title, '선배 모임');
    assert.ok(entries[pendingKey(tab.id)].id);

    events.length = 0;
    const byShortcut = command(COMMAND_ID, {id: tab.id});
    assert.deepEqual(events, [['open', tab.id], ['capture', 'all']]);
    finishCapture([
      {frameId: 0, result: {href: tab.url, title: '선배 모임', text: ''}},
      {frameId: 5, result: {href: 'https://frame.pingpong.ai/v1/index.html', title: '', text: '도하나\n단축키 선택'}}
    ]);
    await byShortcut;
    assert.equal(entries[pendingKey(tab.id)].room, 'zeta-ai.io/ko/rooms/panel-test');
    assert.equal(entries[pendingKey(tab.id)].text, '도하나\n단축키 선택');
    assert.equal(entries[pendingKey(tab.id)].title, '선배 모임');
  } finally {
    delete globalThis.chrome;
  }
});

test('방 헤더를 읽지 못하면 일반 제목만 사용하고 서비스명은 생략한다', async () => {
  const entries = {};
  const frames = [];
  globalThis.chrome = {
    scripting: {async executeScript({target, func}) {
      if (func === readRoomHeader) {
        frames.push(target.frameIds[0]);
        throw new Error('activeTab unavailable');
      }
      return [{result: {text: '이브 안녕.'}}];
    }},
    storage: {session: {async set(values) { Object.assign(entries, values); }, async remove() {}}}
  };
  try {
    const {captureSelection} = await import('./background.js');
    const info = {menuItemId: MENU_ID, frameId: 4, selectionText: '이브 안녕.'};
    const tab = {id: 7, url: 'https://zeta-ai.io/ko/rooms/panel-test'};
    await captureSelection(info, {...tab, title: '다른 방 - zeta'});
    assert.equal(entries[pendingKey(tab.id)].title, '다른 방');
    await captureSelection(info, {...tab, title: '제타'});
    assert.equal(entries[pendingKey(tab.id)].title, undefined);
    await captureSelection({...info, frameId: 0}, {...tab, title: '제타'});
    assert.deepEqual(frames, [0, 4, 0, 4, 0]);
  } finally {
    delete globalThis.chrome;
  }
});

test('최상위 헤더를 읽지 못하면 탭 제목보다 선택한 iframe의 방 헤더를 우선한다', async () => {
  const entries = {};
  const frames = [];
  const frameUrl = 'https://frame.pingpong.ai/v1/index.html#run=room';
  let denyTop = false;
  globalThis.chrome = {
    scripting: {async executeScript({target, func, args}) {
      if (func !== readRoomHeader) return [{result: {text: '이브 안녕.'}}];
      const [frame] = target.frameIds;
      frames.push(frame);
      if (frame === 0) {
        if (denyTop) throw new Error('No top-frame access');
        return [{result: ''}];
      }
      assert.deepEqual(args, ['', frameUrl]);
      return [{result: 'iframe 방 이름'}];
    }},
    storage: {session: {async set(values) { Object.assign(entries, values); }, async remove() {}}}
  };
  try {
    const {captureSelection} = await import('./background.js');
    const info = {menuItemId: MENU_ID, frameId: 6, frameUrl, selectionText: '이브 안녕.'};
    const tab = {id: 7, url: 'https://zeta-ai.io/ko/rooms/panel-test', title: '대체 탭 제목'};
    for (const denied of [false, true]) {
      denyTop = denied;
      await captureSelection(info, tab);
      assert.equal(entries[pendingKey(tab.id)].title, 'iframe 방 이름');
    }
    assert.deepEqual(frames, [0, 6, 0, 6]);
  } finally {
    delete globalThis.chrome;
  }
});
