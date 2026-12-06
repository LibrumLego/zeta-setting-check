import {check, correctionText, detectRepetitions, LABELS, parseSettings, recommendAddresses} from './checker.js';
import {bindingKey, draftKey, legacyDraftKey, noticeKey, pendingKey, roomKey} from './capture.js';
import {restoreWorkspace, reviseBlocks, snapshot} from './draft.js';

const $ = id => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  Object.assign(element, props);
  element.append(...children);
  return element;
}
const say = message => { $('status').textContent = message; };
const profileKey = key => 'plot:' + key;
const emptyProfile = () => ({text: '', disabled: []});
const templates = {
  '호칭': '호칭 도윤→지수: 누나 / 잘못: 오빠',
  '등장 금지': '등장금지: 비속어',
  '별칭': '별칭 도윤: 윤이',
  'AI 인물': 'AI인물: 도윤',
  '플레이어': '플레이어: 지수',
  '원문': '# 원문: 도윤은 지수를 누나라고 부른다.',
  '반영': '반영: 누나 / 주제: 호칭'
};

let tabId;
let room = '';
let key = '';
let profile = emptyProfile();
let settingsBase = '';
let overwriteText = null;
let items = [];
let blocks = [];
let inspected = false;
let saving = false;
let captureId = null;
const dirty = () => $('settings').value !== profile.text;

function remember() {
  if (!Number.isInteger(tabId)) return;
  const draft = snapshot({room, plot: key, settingsDraft: dirty() ? $('settings').value : null,
    settingsBase, excerpt: $('excerpt').value, blocks, inspected, captureId});
  return chrome.storage.session.set({[draftKey(tabId, room)]: draft}).catch(() =>
    say('임시 저장에 실패했어요. 팝업을 닫기 전에 편집 내용을 확인하세요.'));
}

function validation() {
  $('settings').disabled = !key || saving;
  for (const button of $('templates').children) button.disabled = !key || saving;
  const {errors} = parseSettings($('settings').value);
  $('errors').textContent = errors.map(error => error.line + '줄 · ' + error.reason).join('\n');
  $('save').disabled = saving || !key || !!errors.length || !dirty();
  $('save').textContent = overwriteText === null ? '설정 저장' : '저장본 덮어쓰기';
  $('inspect').disabled = dirty() || !$('excerpt').value.trim();
}

function renderRules() {
  const nodes = items.map(rule => {
    const checkbox = el('input', {type: 'checkbox', checked: !profile.disabled.includes(rule.id)});
    checkbox.addEventListener('change', async () => {
      if (dirty() || saving) {
        checkbox.checked = !profile.disabled.includes(rule.id);
        say('편집한 설정을 먼저 저장하세요.');
        return;
      }
      const checked = checkbox.checked;
      await saveProfile(current => {
        const disabled = new Set(current.disabled);
        if (checked) disabled.delete(rule.id);
        else disabled.add(rule.id);
        return {...current, disabled: [...disabled]};
      });
    });
    return el('div', {className: 'item'}, el('label', {}, checkbox, ' ' + rule.line + '줄 · ' + rule.label));
  });
  $('rules').replaceChildren(...nodes);
}

async function saveProfile(update, editing = false) {
  if (saving || !key) return;
  saving = true;
  validation();
  try {
    const storageKey = profileKey(key);
    // 같은 플롯의 팝업끼리 저장본 조회와 쓰기를 한 번에 한 곳에서 실행한다.
    await navigator.locks.request(storageKey, async () => {
      const stored = await chrome.storage.local.get(storageKey);
      const current = stored[storageKey] ?? emptyProfile();
      const base = editing ? settingsBase : profile.text;
      if (current.text !== base && (!editing || current.text !== overwriteText)) {
        if (editing) overwriteText = current.text;
        say(editing
          ? '초안의 출발 저장본을 확인할 수 없거나 다른 탭에서 설정이 바뀌었어요. 초안으로 바꾸려면 ‘저장본 덮어쓰기’를 누르세요.'
          : '다른 탭에서 설정을 바꿨어요. 팝업을 다시 열어 최신 설정을 확인하세요.');
        return;
      }
      const next = update(current);
      await chrome.storage.local.set({[storageKey]: next});
      profile = next;
      settingsBase = next.text;
      overwriteText = null;
      items = parseSettings(profile.text).items;
      remember();
      say('이 플롯의 설정을 저장했어요.');
      if (inspected) renderResults();
    });
  } catch {
    say('저장하지 못했어요. 현재 설정을 확인하고 다시 저장하세요.');
  } finally {
    saving = false;
    renderRules();
    validation();
  }
}

async function loadProfile(next) {
  const stored = await chrome.storage.local.get(profileKey(next));
  key = next;
  profile = stored[profileKey(next)] ?? emptyProfile();
  settingsBase = profile.text;
  overwriteText = null;
  $('settings').value = profile.text;
  items = parseSettings(profile.text).items;
  $('plots').value = next;
  renderRules();
  validation();
  inspected = false;
  resetResults();
}

async function switchProfile(next) {
  if (saving || dirty()) {
    $('plots').value = key;
    say('플롯을 바꾸기 전에 현재 편집을 저장하세요.');
    return;
  }
  await loadProfile(next);
  for (const block of blocks) {
    delete block.speaker;
    delete block.listener;
  }
  if (Number.isInteger(tabId)) await chrome.storage.session.set({[bindingKey(tabId)]: {room, key: next}});
  await remember();
  say('선택한 플롯을 열었어요.');
}

function resetResults(keepRecommendations = false) {
  $('results').replaceChildren();
  $('summary').textContent = '';
  $('repetitions').replaceChildren();
  $('repeat-section').hidden = true;
  if (!keepRecommendations) {
    $('recommendations').replaceChildren();
    $('recommend-section').hidden = true;
  }
}

function renderBlocks() {
  $('blocks').replaceChildren(...blocks.map((block, i) => {
    const group = el('div', {className: 'row'}, el('strong', {textContent: (i + 1) + '번 블록'}));
    for (const [role, label] of [['ai', 'AI'], ['user', '내 말']]) {
      const button = el('button', {type: 'button', textContent: label});
      button.setAttribute('aria-pressed', String(block.role === role));
      button.addEventListener('click', () => {
        block.role = role;
        remember();
        renderBlocks();
        if (inspected) renderResults();
      });
      group.append(button);
    }
    return el('div', {className: 'item'}, group, el('p', {textContent: block.text}));
  }));
}

function prepareBlocks() {
  blocks = reviseBlocks($('excerpt').value, blocks);
  inspected = false;
  remember();
  resetResults();
  renderBlocks();
  validation();
}

function showExcerpt(text) {
  $('excerpt').value = text;
  prepareBlocks();
}

function paragraph(text) {
  return el('p', {textContent: text});
}

function evidence(block, ...hits) {
  if (!hits.length) return paragraph(block.text);
  const from = Math.max(0, hits[0].start - 30);
  const to = Math.min(block.text.length, hits.at(-1).end + 30);
  const snippet = el('p', {}, from ? '…' : '');
  let cursor = from;
  for (const {start, end} of hits) {
    snippet.append(block.text.slice(cursor, start), el('mark', {textContent: block.text.slice(start, end)}));
    cursor = end;
  }
  snippet.append(block.text.slice(cursor, to) + (to < block.text.length ? '…' : ''));
  return snippet;
}

function assignPeople(card, block) {
  const box = el('div', {className: 'row'});
  const speaker = el('input', {placeholder: '화자', value: block.speaker ?? ''});
  const listener = el('input', {placeholder: '청자', value: block.listener ?? ''});
  speaker.setAttribute('aria-label', '이 블록의 실제 화자');
  listener.setAttribute('aria-label', '이 블록의 실제 청자');
  const button = el('button', {textContent: '이 블록 재검사'});
  button.addEventListener('click', () => {
    block.speaker = speaker.value.trim();
    block.listener = listener.value.trim();
    remember();
    renderResults();
  });
  box.append(speaker, listener, button);
  card.append(box);
}

function editSettings(keepRecommendations = false) {
  overwriteText = null;
  if (!dirty()) settingsBase = profile.text;
  inspected = false;
  remember();
  resetResults(keepRecommendations);
  validation();
}

function appendSetting(line, recommendation = false) {
  const field = $('settings');
  if (recommendation && field.value.split(/\r?\n/u).some(value => value.trim() === line)) {
    say('같은 호칭 줄이 설정에 있어요.');
    return;
  }
  field.value += (field.value && !field.value.endsWith('\n') ? '\n' : '') + line;
  editSettings(recommendation);
  field.focus();
  if (recommendation) say('추천을 입력란에 추가했어요. 설정 저장을 눌러 반영하세요.');
}

function copyCorrection(card, text) {
  const button = el('button', {type: 'button', textContent: '바로잡기 문구 복사'});
  const feedback = el('small', {role: 'status'});
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      feedback.textContent = '바로잡기 문구를 복사했어요.';
    } catch {
      feedback.textContent = '클립보드에 복사하지 못했어요.';
    }
  });
  card.append(button, feedback);
}

const blockNumbers = indexes => indexes.map(index => (index + 1) + '번').join(', ');

function renderDialogueNotes(options) {
  const repeats = detectRepetitions(blocks, items, options);
  $('repeat-section').hidden = false;
  $('repetitions').replaceChildren(...(repeats.length ? repeats.map(row => {
    const [first] = row.evidence;
    return el('article', {}, el('strong', {textContent: (row.kind === 'sentence' ? '문장' : '네 어절') + ' · ' + row.count + '회'}),
      el('small', {textContent: '블록 ' + blockNumbers(row.evidence.map(hit => hit.index))}), evidence(blocks[first.index], first));
  }) : [paragraph('기준을 충족한 반복 표현이 없어요.')]));

  const recommended = recommendAddresses(blocks, items, options);
  $('recommend-section').hidden = !recommended.length;
  $('recommendations').replaceChildren(...recommended.map(row => {
    const button = el('button', {type: 'button', textContent: '설정 입력란에 추가'});
    button.setAttribute('aria-label', row.line + ' 설정 입력란에 추가');
    button.addEventListener('click', () => {
      if (!saving) appendSetting(row.line, true);
    });
    return el('article', {}, el('strong', {textContent: row.line}),
      el('small', {textContent: row.count + '회 · 블록 ' + blockNumbers(row.indexes)}), button);
  }));
}

function renderResults() {
  if (dirty()) return;
  const options = {disabled: profile.disabled};
  const {results, summary} = check(blocks, items, options);
  $('summary').textContent = 'AI 블록 ' + summary.aiMessages + '개 · ' +
    Object.entries(LABELS).map(([value, label]) => label + ' ' + summary[value]).join(' · ');
  const order = {suspect: 0, hold: 1, clear: 2};
  const nodes = results.sort((a, b) => order[a.status] - order[b.status]).map(row => {
    const block = blocks[row.index];
    const card = el('article', {}, el('strong', {textContent: LABELS[row.status]}),
      paragraph(row.reason), el('small', {textContent: '설정 ' + row.line + '줄 · ' + row.label}));
    if (row.source) card.append(paragraph('원문 · ' + row.source));
    const locations = row.evidence.map(hit => (hit.start + 1) + '–' + hit.end);
    const location = locations.length ? ' · 문자 위치 ' + locations.join(', ') : '';
    card.append(el('small', {textContent: '선택 구간 ' + (row.index + 1) + '번 블록' + location}), evidence(block, ...row.evidence));
    card.dataset.verdict = row.status;
    const correction = correctionText(row);
    if (correction) copyCorrection(card, correction);
    if (row.status === 'hold' && /화자|청자|별칭|인물 불명|미등록 인물/u.test(row.reason)) assignPeople(card, block);
    return card;
  });
  $('results').replaceChildren(...nodes);
  renderDialogueNotes(options);
}

async function init() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  tabId = tab?.id;
  room = roomKey(tab?.url);
  const session = Number.isInteger(tabId) ? await chrome.storage.session.get([
    pendingKey(tabId), bindingKey(tabId), draftKey(tabId, room), legacyDraftKey(tabId), noticeKey(tabId)
  ]) : {};
  const roomDraft = session[draftKey(tabId, room)];
  const legacyDraft = session[legacyDraftKey(tabId)];
  const saved = roomDraft ?? (legacyDraft?.room === room ? legacyDraft : null);
  const pending = session[pendingKey(tabId)];
  const binding = session[bindingKey(tabId)];
  const stored = await chrome.storage.local.get(null);
  const names = Object.keys(stored).filter(k => k.startsWith('plot:name:')).map(k => k.slice(5));
  const choices = room ? ['room:' + room, ...names] : names;
  if (binding?.room === room && binding.key.startsWith('name:') && !choices.includes(binding.key)) choices.push(binding.key);
  for (const option of choices) {
    $('plots').add(new Option(option.startsWith('room:') ? '현재 방 · ' + room : option.slice(5), option));
  }
  if (choices.length) await loadProfile(binding?.room === room && choices.includes(binding.key) ? binding.key : choices[0]);
  else {
    $('plots').add(new Option('플롯 이름을 입력하세요', ''));
    document.querySelector('.plot details').open = true;
  }
  for (const [label, line] of Object.entries(templates)) {
    const button = el('button', {type: 'button', textContent: label});
    button.addEventListener('click', () => appendSetting(line));
    $('templates').append(button);
  }
  $('plots').addEventListener('change', () => switchProfile($('plots').value));
  $('plot-form').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('name').value.trim();
    if (!name || saving || (key && dirty())) {
      say('플롯 이름과 저장 상태를 확인하세요.');
      return;
    }
    const next = 'name:' + name;
    if (![...$('plots').options].some(option => option.value === next)) $('plots').add(new Option(name, next));
    await switchProfile(next);
    $('name').value = '';
  });
  $('settings').addEventListener('input', () => editSettings());
  $('save').addEventListener('click', () => {
    const parsed = parseSettings($('settings').value);
    if (parsed.errors.length) return;
    const ids = new Set(parsed.items.map(item => item.id));
    const text = $('settings').value;
    return saveProfile(current => ({text, disabled: current.disabled.filter(id => ids.has(id))}), true);
  });
  $('excerpt').addEventListener('input', prepareBlocks);
  $('clear').addEventListener('click', async () => {
    showExcerpt('');
    if (Number.isInteger(tabId)) await chrome.storage.session.remove(pendingKey(tabId));
  });
  $('inspect').addEventListener('click', () => { inspected = true; remember(); renderResults(); });
  const restored = restoreWorkspace(room, key, saved, pending);
  captureId = restored.captureId;
  if (restored.settingsDraft !== null) $('settings').value = restored.settingsDraft;
  if (dirty()) settingsBase = restored.settingsBase;
  $('excerpt').value = restored.excerpt;
  blocks = restored.blocks;
  inspected = restored.inspected && !dirty();
  renderBlocks();
  if (inspected) renderResults();
  validation();
  if ((!roomDraft && saved) || (pending?.room === room && captureId !== saved?.captureId)) await remember();
  if (Number.isInteger(tabId)) {
    const notice = session[noticeKey(tabId)];
    if (notice?.room === room) {
      $('selection-notice').textContent = notice.notice;
      $('selection-notice').hidden = false;
      await chrome.storage.session.remove(noticeKey(tabId));
    }
    await chrome.action.setBadgeText({tabId, text: ''});
    await chrome.action.setTitle({tabId, title: '설정 반영 점검기'});
  }
}

init().catch(() => say('팝업을 준비하지 못했어요. 확장을 다시 열어 주세요.'));
