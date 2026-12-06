import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {pendingKey, readPageSelection, roomKey} from '../capture.js';
import {splitBlocks} from '../checker.js';

const demoDir = dirname(fileURLToPath(import.meta.url));
const extension = dirname(demoDir);
const screenshots = join(demoDir, 'screenshots');
const demoUrl = pathToFileURL(join(demoDir, 'demo.html')).href;
const settings = (await readFile(join(demoDir, 'sample-settings.txt'), 'utf8')).trimEnd();
const browserOptions = process.env.CHROME_PATH
  ? {executablePath: process.env.CHROME_PATH}
  : {channel: 'chromium'};

// Capture only the relevant part of the real popup, without modifying its result cards.
async function popupScreenshot(page, filename, start, end) {
  await page.bringToFront();
  const top = await start.evaluate(node => Math.floor(node.getBoundingClientRect().top + window.scrollY));
  const bottom = await end.evaluate(node => Math.ceil(node.getBoundingClientRect().bottom + window.scrollY));
  await page.screenshot({path: join(screenshots, filename), fullPage: true,
    clip: {x: 0, y: top, width: 410, height: bottom - top}});
}

const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, 'setting-check-demo-'));
let browser;
try {
  await mkdir(screenshots, {recursive: true});
  browser = await chromium.launchPersistentContext(profile, {
    ...browserOptions, headless: true, offline: true, colorScheme: 'light',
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

  // The headless runner opens the real popup as an extension tab.
  await popup.bringToFront();
  await popup.goto(popupUrl);
  await popup.locator('#plot-form').waitFor();
  const tabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  await popup.evaluate(async ({key, record}) => {
    await chrome.storage.session.set({[key]: {...record, id: crypto.randomUUID()}});
  }, {key: pendingKey(tabId), record: {room: roomKey(demoUrl), text: captured.text}});
  await popup.reload();
  const excerpt = captured.text.replace(/\r\n?/gu, '\n');
  await popup.waitForFunction(text => document.querySelector('#excerpt').value === text, excerpt);

  await popup.locator('#name').fill('등대의 마지막 교대');
  await popup.locator('#plot-form button').click();
  await popup.locator('#settings').fill(settings);
  await popup.locator('#save').click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 5);
  assert.equal(await popup.locator('#errors').textContent(), '');
  assert.equal(await popup.locator('#settings').inputValue(), settings);
  assert.equal(await popup.locator('#excerpt').inputValue(), excerpt);
  await popup.locator('.plot summary').click();
  await popup.locator('#settings').evaluate(textarea => { textarea.rows = textarea.value.split('\n').length; });
  await popupScreenshot(popup, '01.png', popup.locator('header'), popup.locator('section').nth(1));

  for (const [index, turn] of turns.entries()) {
    if (turn.role === 'user') await popup.locator('#blocks .item').nth(index).getByRole('button', {name: '내 말'}).click();
  }
  await popup.locator('#inspect').click();
  const summary = popup.locator('#summary');
  assert.match(await summary.textContent(), /AI 블록 7개 · 모순 의심 2 · 판단 보류 2 · 충돌 근거 없음 8/u);
  const cards = popup.locator('#results article');
  const address = cards.filter({hasText: '등록한 화자·청자의 잘못된 호칭'});
  const forbidden = cards.filter({hasText: '등장 금지 표현 발견'});
  const negation = cards.filter({hasText: '호칭 행위 부정'});
  const mention = cards.filter({hasText: '인물 언급'});
  for (const [card, verdict, evidence] of [[address, '모순 의심', '오빠'], [forbidden, '모순 의심', '라온'],
    [negation, '판단 보류', '오빠'], [mention, '판단 보류', '오빠'],
    [cards.filter({hasText: '기대 호칭 발견'}).first(), '충돌 근거 없음', '누나']]) {
    assert.equal(await card.locator('strong').textContent(), verdict);
    assert.equal(await card.locator('mark').textContent(), evidence);
  }
  const copy = address.getByRole('button', {name: '바로잡기 문구 복사'});
  assert.equal(await cards.getByRole('button', {name: '바로잡기 문구 복사'}).count(), 2);
  const normal = cards.filter({hasText: '기대 호칭 발견'}).first();
  await popupScreenshot(popup, '03.png', popup.locator('section[aria-labelledby="result-title"]'), normal);
  await address.screenshot({path: join(screenshots, '04.png')});
  await copy.click();
  await address.getByText('바로잡기 문구를 복사했어요.').waitFor();

  const repeats = popup.locator('#repeat-section');
  assert.equal(await repeats.locator('mark').textContent(), '불빛이 두 번 깜빡이면 잠깐 멈춰');
  assert.match(await repeats.textContent(), /2회.*블록 8번, 12번/su);
  const recommendation = popup.locator('#recommend-section article').filter({hasText: '호칭 서진→해원: 누나'});
  await popupScreenshot(popup, '05.png', repeats, popup.locator('#recommend-section'));
  await recommendation.getByRole('button', {name: /설정 입력란에 추가/u}).click();
  assert.equal(await popup.locator('#settings').inputValue(), settings + '\n호칭 서진→해원: 누나');
  const savedText = () => popup.evaluate(async () => {
    const key = 'plot:name:등대의 마지막 교대';
    return (await chrome.storage.local.get(key))[key].text;
  });
  assert.equal(await savedText(), settings);
  await popup.locator('#save').click();
  await popup.waitForFunction(() => document.querySelector('#rules').children.length === 6);
  assert.equal(await savedText(), settings + '\n호칭 서진→해원: 누나');
  assert.deepEqual(errors, []);
  console.log('demo/screenshots/01~05.png 저장 · 모순 의심 2 · 판단 보류 2 · 충돌 근거 없음 8 · 반복 문장 1 · 호칭 추천 확인');
} finally {
  await browser?.close();
  const resolvedProfile = await realpath(profile);
  if (dirname(resolvedProfile) === temp) await rm(resolvedProfile, {recursive: true, force: true});
}
