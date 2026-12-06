import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {noticeKey, pendingKey, readPageSelection, readRoomHeader, roomKey, roomPlotKey} from '../capture.js';
import {splitBlocks} from '../checker.js';

const demoDir = dirname(fileURLToPath(import.meta.url));
const extension = dirname(demoDir);
const screenshots = join(demoDir, 'screenshots');
const demoUrl = pathToFileURL(join(demoDir, 'demo.html')).href;
const settings = (await readFile(join(demoDir, 'sample-settings.txt'), 'utf8')).trimEnd();
const panelWidth = 380;
const luminance = color => color.match(/[\da-f]{2}/giu)
  .map(channel => parseInt(channel, 16) / 255)
  .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  .reduce((value, channel, index) => value + channel * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (first, second) => {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
};
const browserOptions = process.env.CHROME_PATH
  ? {executablePath: process.env.CHROME_PATH}
  : {channel: 'chromium'};

// Capture only the relevant part of the panel, without modifying its result cards.
async function popupScreenshot(page, filename, start, end) {
  await page.bringToFront();
  const top = await start.evaluate(node => Math.floor(node.getBoundingClientRect().top + window.scrollY));
  const bottom = await end.evaluate(node => Math.ceil(node.getBoundingClientRect().bottom + window.scrollY));
  await page.screenshot({path: join(screenshots, filename), fullPage: true,
    clip: {x: 0, y: top, width: panelWidth, height: bottom - top}});
}

async function checkPanelWidth(page, width) {
  await page.setViewportSize({width, height: 930});
  const controls = await page.evaluate(() => ({
    pageFits: document.documentElement.scrollWidth <= innerWidth,
    body: parseFloat(getComputedStyle(document.body).fontSize),
    step: parseFloat(getComputedStyle(document.querySelector('.steps button')).fontSize),
    cramped: [...document.querySelectorAll('button, input:not([type="checkbox"]), textarea')]
      .filter(node => node.getClientRects().length && (node.offsetHeight < 40 ||
        (node.matches('button') && node.scrollWidth > node.clientWidth + 1)))
      .map(node => node.id || node.textContent)
  }));
  assert.deepEqual(controls, {pageFits: true, body: 15, step: 13, cramped: []}, width + 'px');
}

const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, 'setting-check-demo-'));
let browser;
try {
  await mkdir(screenshots, {recursive: true});
  browser = await chromium.launchPersistentContext(profile, {
    ...browserOptions, headless: true, offline: true, colorScheme: 'dark',
    viewport: {width: 900, height: 930},
    args: ['--headless=new', '--disable-background-networking', '--disable-extensions-except=' + extension,
      '--load-extension=' + extension]
  });
  browser.setDefaultTimeout(10000);
  const worker = browser.serviceWorkers().find(sw => sw.url().endsWith('/background.js')) ??
    await browser.waitForEvent('serviceworker', {predicate: sw => sw.url().endsWith('/background.js'), timeout: 15000});
  const popupUrl = new URL('/popup.html', worker.url()).href;
  const popup = await browser.newPage();
  const demo = await browser.newPage();
  const errors = [];
  for (const page of [popup, demo]) {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
  }
  await demo.goto(demoUrl);
  // Headless cannot click the native context menu. Run the real capture function in the selected document.
  await demo.bringToFront();
  await demo.locator('#conversation').evaluate(conversation => {
    const range = document.createRange();
    range.setStartBefore(conversation.firstElementChild);
    range.setEndAfter(conversation.lastElementChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const captured = await demo.evaluate(readPageSelection);
  const turns = await demo.locator('.turn').evaluateAll(nodes =>
    nodes.map(node => ({role: node.dataset.role, text: node.textContent.trim()})));
  assert.equal(turns.length, 14);
  assert.deepEqual(splitBlocks(captured.text).map(block => block.text.trim()), turns.map(turn => turn.text));
  const demoHeight = await demo.locator('main').evaluate(main => Math.ceil(main.getBoundingClientRect().height));
  await demo.screenshot({path: join(screenshots, '02.png'), fullPage: true,
    clip: {x: 0, y: 0, width: 900, height: demoHeight}});

  // The headless runner opens the panel document as an extension tab.
  await popup.bringToFront();
  await popup.setViewportSize({width: panelWidth, height: 930});
  await popup.goto(popupUrl);
  await popup.locator('#plot-form').waitFor();
  assert.equal(await popup.locator('#plot-form input').count(), 1);
  assert.equal(await popup.locator('#guide button').count(), 0);
  await popup.locator('#name').fill('등대의 마지막 교대');
  await popup.locator('#name').press('Tab');
  await popup.waitForFunction(() => document.activeElement.id === 'player-name');
  assert.equal(await popup.locator('#guide').isHidden(), true);
  await popup.locator('#player-name').fill('해원');
  await popup.locator('#player-name').press('Enter');
  const savedText = () => popup.evaluate(async () => {
    const key = 'plot:name:등대의 마지막 교대';
    return (await chrome.storage.local.get(key))[key]?.text;
  });
  await popup.waitForFunction(async () => (await chrome.storage.local.get('plot:name:등대의 마지막 교대'))['plot:name:등대의 마지막 교대']?.text === '플레이어: 해원');
  await popup.locator('[data-step="2"][aria-current="step"]').waitFor();
  await popup.locator('summary', {hasText: '호칭 추가'}).click();
  await popup.locator('#address-speaker').fill('서진');
  assert.equal(await popup.locator('#address-listener').inputValue(), '해원');
  await popup.locator('#address-expected').fill('누나');
  await popup.locator('#address-forbidden').fill('오빠');
  await popup.getByRole('button', {name: '호칭 저장'}).click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 2);
  await popup.locator('summary', {hasText: '등장 금지 인물 추가'}).click();
  await popup.locator('#avoid-form').getByText('퇴장한 뒤의 대화만 선택해 점검하세요').waitFor();
  await popup.locator('#avoid-name').fill('라온');
  await popup.getByRole('button', {name: '등장 금지 저장'}).click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 3);
  await popup.getByRole('button', {name: '등장 금지 라온 삭제'}).click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 2);
  assert.equal(await savedText(), '플레이어: 해원\n호칭 서진→해원: 누나 / 잘못: 오빠');
  await popup.locator('#settings-editor > summary').click();
  await popup.locator('#settings').fill(settings.replace('플레이어: 해원', '플레이어: 아라'));
  assert.equal(await popup.locator('#player-name').inputValue(), '아라');
  assert.match(await popup.locator('#setting-chips').textContent(), /플레이어 아라/u);
  await popup.locator('#settings').fill(settings);
  await popup.locator('#save').click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 5);
  assert.equal(await popup.locator('#errors').textContent(), '');
  assert.equal(await savedText(), settings);
  await popup.locator('#settings-editor > summary').click();
  await popup.locator('#name').focus();
  await popup.keyboard.press('Tab');
  assert.equal(await popup.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid');
  await popup.locator('#address-editor > summary').click();
  await popup.locator('#address-editor > summary').blur();
  await popupScreenshot(popup, '01.png', popup.locator('header'), popup.locator('#setup'));
  await popup.locator('#address-editor > summary').click();

  const tabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  await popup.evaluate(async ({key, record}) => {
    await chrome.storage.session.set({[key]: {...record, id: crypto.randomUUID()}});
  }, {key: pendingKey(tabId), record: {room: roomKey(demoUrl), text: captured.text}});
  const excerpt = captured.text.replace(/\r\n?/gu, '\n');
  // An already open panel must receive the new selection without a reload.
  await popup.waitForFunction(text => document.querySelector('#excerpt').value === text, excerpt);

  assert.equal(await popup.locator('[aria-current="step"]').getAttribute('data-step'), '3');
  for (const width of [320, 360, 400, 420]) await checkPanelWidth(popup, width);
  await popup.setViewportSize({width: panelWidth, height: 930});
  assert.equal(await popup.locator('#errors').textContent(), '');
  assert.equal(await popup.locator('#settings').inputValue(), settings);
  assert.equal(await popup.locator('#excerpt').inputValue(), excerpt);

  await popup.locator('#block-editor > summary').click();
  for (const [index, turn] of turns.entries()) {
    if (turn.role === 'user') await popup.locator('#blocks .item').nth(index).getByRole('button', {name: '내 말'}).click();
  }
  await popup.locator('#inspect').click();
  for (const width of [360, 400, 420]) await checkPanelWidth(popup, width);
  await popup.setViewportSize({width: panelWidth, height: 930});
  const summary = popup.locator('#summary');
  assert.deepEqual(await summary.locator('strong').allTextContents(), ['2', '2', '8']);
  assert.equal(await summary.locator('.ai-count').textContent(), 'AI 블록 7개');
  const cards = popup.locator('#results article');
  const palette = await popup.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const color = name => css.getPropertyValue(name).trim();
    return [
      [color('--ink'), color('--bg')], [color('--muted'), color('--card')],
      [color('--accent'), color('--card')], ['#ffffff', color('--action')],
      ['#ffffff', color('--action-hover')],
      ...[...document.querySelectorAll('.verdict-count')].map(node => {
        const style = getComputedStyle(node);
        return [style.getPropertyValue('--verdict').trim(), style.getPropertyValue('--tint').trim()];
      }),
    ];
  });
  for (const [foreground, background] of palette) {
    assert.ok(contrast(foreground, background) >= 4.5, foreground + ' on ' + background);
  }
  const address = cards.filter({hasText: '등록한 화자·청자의 잘못된 호칭'});
  const forbidden = cards.filter({hasText: '등장 금지 표현 발견'});
  await forbidden.getByText('퇴장한 뒤의 대화만 선택해 점검하세요').waitFor();
  const negation = cards.filter({hasText: '호칭 행위 부정'});
  const mention = cards.filter({hasText: '인물 언급'});
  for (const [card, verdict, evidence] of [[address, '모순 의심', '오빠'], [forbidden, '모순 의심', '라온'],
    [negation, '판단 보류', '오빠'], [mention, '판단 보류', '오빠'],
    [cards.filter({hasText: '기대 호칭 발견'}).first(), '충돌 근거 없음', '누나']]) {
    assert.equal(await card.locator('strong').textContent(), verdict);
    assert.equal(await card.locator('mark').textContent(), evidence);
  }
  const copy = address.getByRole('button', {name: '바로잡기 문구 복사'});
  assert.equal(await address.locator('details').getAttribute('open'), null);
  assert.equal(await cards.getByRole('button', {name: '바로잡기 문구 복사'}).count(), 2);
  const normal = cards.filter({hasText: '기대 호칭 발견'}).first();
  await popupScreenshot(popup, '03.png', popup.locator('section[aria-labelledby="result-title"]'), normal);
  await address.screenshot({path: join(screenshots, '04.png')});
  await copy.click();
  await address.getByText('바로잡기 문구를 복사했어요.').waitFor();

  const repeats = popup.locator('#repeat-section');
  assert.equal(await repeats.locator('mark').textContent(), '불빛이 두 번 깜빡이면 잠깐 멈춰');
  assert.match(await repeats.textContent(), /2회.*블록 8번, 12번/su);
  const recommendation = popup.locator('#recommend-section article').filter({hasText: '‘누나’'});
  assert.equal(await recommendation.getByRole('button', {name: /이미 등록됨/u}).isDisabled(), true);
  assert.equal(await savedText(), settings);
  await popupScreenshot(popup, '05.png', popup.locator('#recommend-section'), repeats);

  // An unresolved retry stays on its button, then moves focus to its card when resolved.
  await popup.locator('#excerpt').fill('볼드릭\n오빠!');
  await popup.locator('#inspect').click();
  const retry = popup.getByRole('button', {name: '이 블록 재검사'});
  await retry.press('Enter');
  assert.equal(await retry.evaluate(node => node === document.activeElement), true);
  await popup.getByRole('textbox', {name: '이 블록의 실제 화자'}).fill('서진');
  await popup.getByRole('textbox', {name: '이 블록의 실제 청자'}).fill('해원');
  await retry.press('Enter');
  assert.equal(await popup.locator('#results article[data-verdict="suspect"]').evaluate(node => node === document.activeElement), true);
  await popup.locator('#settings-editor > summary').click();
  const castRule = popup.locator('#rules').getByRole('checkbox', {name: /AI인물: 서진/u});
  await castRule.press('Space');
  await popup.locator('li').filter({hasText: 'AI 인물 서진'}).getByText('꺼짐').waitFor();
  assert.equal(await castRule.evaluate(node => node === document.activeElement), true);
  await castRule.press('Space');
  await popup.locator('li').filter({hasText: 'AI 인물 서진'}).getByText('꺼짐').waitFor({state: 'hidden'});

  // A live notice is displayed once and removed from session storage before reopening.
  const savedNoticeKey = noticeKey(tabId);
  await popup.evaluate(key => chrome.storage.session.set({[key]: {room: '', notice: '입력칸이 포함된 선택입니다.'}}), savedNoticeKey);
  await popup.getByText('입력칸이 포함된 선택입니다.').waitFor();
  assert.equal(await popup.evaluate(async key => key in await chrome.storage.session.get(key), savedNoticeKey), false);
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector('#name').value === '등대의 마지막 교대');
  assert.equal(await popup.locator('#selection-notice').isHidden(), true);

  // A candidate can still be added when the saved rule has a different speaker.
  if ((await popup.locator('#settings-editor').getAttribute('open')) === null) {
    await popup.locator('#settings-editor > summary').click();
  }
  const withDifferentSpeaker = settings.replace('호칭 서진→해원:', '호칭 다른 인물→해원:');
  await popup.locator('#settings').fill(withDifferentSpeaker);
  await popup.locator('#save').click();
  await popup.locator('#excerpt').fill(excerpt);
  if ((await popup.locator('#block-editor').getAttribute('open')) === null) {
    await popup.locator('#block-editor > summary').click();
  }
  for (const [index, turn] of turns.entries()) {
    if (turn.role === 'user') await popup.locator('#blocks .item').nth(index).getByRole('button', {name: '내 말'}).click();
  }
  await popup.locator('#inspect').click();
  await recommendation.getByRole('button', {name: /호칭 서진→해원: 누나 설정에 추가/u}).click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 6);
  assert.equal(await savedText(), withDifferentSpeaker + '\n호칭 서진→해원: 누나');

  // Simulate the metadata Chrome exposes for a Zeta tab without loading the real site.
  let zetaTab = {id: tabId, url: 'https://zeta-ai.io/ko/rooms/demo-title#first', title: '등대 방 - zeta'};
  await popup.exposeFunction('testActiveRoom', () => zetaTab);
  await popup.addInitScript(() => { chrome.tabs.query = () => window.testActiveRoom().then(tab => [tab]); });
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector('#name').value === '등대 방' &&
    document.activeElement.id === 'player-name');
  zetaTab = {...zetaTab, url: 'https://zeta-ai.io/en/rooms/demo-title#second', title: '새 페이지 제목 | zeta'};
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector('#name').value === '등대 방');
  zetaTab = {...zetaTab, url: 'https://zeta-ai.io/ko/rooms/demo-context', title: '제타'};
  await popup.reload();
  await popup.locator('#guide').waitFor();
  await popup.evaluate(({key, room}) => chrome.storage.session.set({
    [key]: {room, title: '우클릭 방', text: '진이: 누나!', id: crypto.randomUUID()}
  }), {key: pendingKey(tabId), room: roomKey(zetaTab.url)});
  await popup.waitForFunction(() => document.querySelector('#name').value === '우클릭 방' &&
    document.activeElement.id === 'player-name');
  assert.equal(await popup.locator('#excerpt').inputValue(), '진이: 누나!');
  await popup.locator('#name').fill('등대의 마지막 교대');
  await popup.locator('#name').dispatchEvent('change');
  await popup.waitForFunction(async key => (await chrome.storage.local.get(key))[key]?.key === 'name:등대의 마지막 교대',
    roomPlotKey('demo-context'));
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector('#name').value === '등대의 마지막 교대' &&
    document.activeElement.id === 'player-name');
  await popup.locator('#name').fill('Enter로 여는 플롯');
  await popup.locator('#name').press('Enter');
  await popup.waitForFunction(() => document.querySelector('#name').value === 'Enter로 여는 플롯' &&
    document.activeElement.id === 'player-name');

  const fixture = await browser.newPage();
  const path = '/ko/rooms/demo-top-header';
  const fixtureUrl = 'https://zeta-ai.io' + path;
  const fixtureFrame = 'https://frame.pingpong.ai/v1/index.html';
  await fixture.route(fixtureFrame, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<header><button aria-label="Open plot profile">iframe 방 이름</button></header>'
  }));
  await fixture.route(fixtureUrl, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<title>제타</title><header><button aria-label="Open plot profile">&lt; 선배 모임</button></header>' +
      '<iframe src="' + fixtureFrame + '#run=room"></iframe>'
  }));
  await fixture.goto(fixtureUrl);
  assert.equal(await fixture.evaluate(readRoomHeader, path), '선배 모임');
  await fixture.locator('header').evaluate(node => { node.innerHTML = '<h1>제타</h1>'; });
  assert.equal(await fixture.evaluate(readRoomHeader, path), '');
  const selectedFrame = fixture.frames().find(frame => frame.url() === fixtureFrame + '#run=room');
  assert.ok(selectedFrame);
  assert.equal(await selectedFrame.evaluate(readRoomHeader, ''), 'iframe 방 이름');
  assert.deepEqual(errors, []);
  console.log('demo/screenshots/01~05.png 저장 · 모순 의심 2 · 판단 보류 2 · 충돌 근거 없음 8 · 반복 문장 1 · 호칭 추천 확인');
} finally {
  await browser?.close();
  const resolvedProfile = await realpath(profile);
  if (dirname(resolvedProfile) === temp) await rm(resolvedProfile, {recursive: true, force: true});
}
