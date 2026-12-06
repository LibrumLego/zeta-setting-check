import {check, correctionText, detectRepetitions, LABELS, parseSettings, recommendAddresses} from './checker.js';
import {bindingKey, collectTabSelection, draftKey, legacyDraftKey, noticeKey, pendingKey, roomKey, roomPlotKey, zetaRoomId, zetaRoomTitle} from './capture.js';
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
  '관계': '관계 도하나→지민: 소꿉친구 / 잘못: 처음 뵙겠, 누구세요',
  '등장 금지': '등장금지: 비속어',
  '별칭': '별칭 도윤: 윤이',
  'AI 인물': 'AI인물: 도윤',
  '플레이어': '플레이어: 지수',
  '원문': '# 원문: 도윤은 지수를 누나라고 부른다.',
  '반영': '반영: 누나 / 주제: 호칭'
};
const readableReasons = {
  '등록한 화자·청자의 잘못된 호칭': '설정과 다른 호칭을 사용했어요.',
  '관계 설정과 어긋난 표현': '설정한 관계와 어긋나는 표현이 나왔어요.',
  '등장 금지 표현 발견': '등장 금지로 등록한 표현이 나왔어요.',
  '등장 금지 인물이 말함': '등장 금지로 등록한 인물이 직접 말했어요.',
  '호칭 행위 부정': '이 호칭을 쓰지 않겠다고 말했어요.',
  '인물 언급': '인물을 언급했고 직접 부르는 말인지 판단하기 어려워요.',
  '기대 호칭 발견': '설정에 맞는 호칭을 사용했어요.'
};

let tabId;
let room = '';
let key = '';
let plotName = '';
let loaded = false;
const plots = new Map();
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
    say('임시 저장에 실패했어요. 패널을 닫기 전에 편집 내용을 확인하세요.'));
}

function validation() {
  $('settings').disabled = !key || saving;
  $('form-settings').disabled = !key;
  for (const button of $('templates').children) button.disabled = !key || saving;
  const {errors} = parseSettings($('settings').value);
  $('errors').textContent = errors.map(error => error.line + '줄 · ' + error.reason).join('\n');
  $('save').disabled = saving || !key || !!errors.length || !dirty();
  $('save').textContent = overwriteText === null ? '설정 저장' : '저장본 덮어쓰기';
  $('inspect').disabled = dirty() || !$('excerpt').value.trim();
  $('draft-badge').hidden = !dirty();
  updateProgress();
}

function updateProgress() {
  const selected = !!$('excerpt').value.trim();
  const stage = dirty() || !items.length ? 1 : !selected ? 2 : 3;
  const complete = inspected && !dirty();
  const labels = ['호칭이나 등장 금지 설정을 등록해 주세요.', '대화를 드래그한 뒤 Alt+Shift+Z 또는 패널의 가져오기 버튼(말풍선 밖 우클릭도 가능)을 사용하세요.',
    '선택한 대화를 점검할 수 있어요.'];
  $('panel-status').textContent = complete ? '점검을 마쳤어요. 판정과 근거를 확인하세요.'
    : dirty() ? '저장할 설정 변경이 있어요.' : !key ? '플롯을 확인해 주세요.' : labels[stage - 1];
  $('guide').hidden = !!key;
  for (const step of document.querySelectorAll('[data-step]')) {
    if (Number(step.dataset.step) === (complete ? 3 : stage)) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  }
}

function editTarget(node) {
  node.scrollIntoView({block: 'start'});
  node.focus({preventScroll: true});
}

function openSettings() {
  if (!key) {
    editTarget($('name'));
  } else if (dirty()) {
    $('settings-editor').open = true;
    editTarget($('settings'));
  } else {
    editTarget($('player-name'));
  }
}

function chipLabel(rule) {
  switch (rule.kind) {
    case 'address':
      return ['호칭', rule.speaker + ' → ' + rule.listener + ' · ' + rule.terms.join(', ') +
        (rule.forbidden.length ? ' / 금지 ' + rule.forbidden.join(', ') : '')];
    case 'relation':
      return ['관계', rule.speaker + ' → ' + rule.listener + ' · ' + rule.terms.join(', ') +
        (rule.forbidden.length ? ' / 금지 ' + rule.forbidden.join(', ') : '')];
    case 'avoid': return ['등장 금지', rule.terms.join(', ')];
    case 'player': return ['플레이어', rule.name];
    case 'cast': return ['AI 인물', rule.names.join(', ')];
    case 'alias': return ['별칭', rule.name + ' · ' + rule.names.join(', ')];
    default: return ['반영', rule.terms.join(', ')];
  }
}

function syncSettings() {
  const draft = parseSettings($('settings').value).items;
  const players = draft.filter(rule => rule.kind === 'player');
  const player = players.length === 1 ? players[0].name : '';
  $('player-name').value = player;
  if (!$('address-editor').open) $('address-listener').value = player;
  if (!$('relation-editor').open) $('relation-listener').value = player;
  $('setting-chips').replaceChildren(...draft.map((rule, index) => {
    const [kind, value] = chipLabel(rule);
    const label = el('span', {}, el('span', {className: 'kind', textContent: kind}), ' ' + value,
      el('span', {className: 'disabled-note', textContent: ' · 꺼짐', hidden: true}));
    const remove = el('button', {type: 'button', textContent: '×'});
    remove.setAttribute('aria-label', kind + ' ' + value + ' 삭제');
    remove.addEventListener('click', () => {
      if (saving) return;
      const removed = new Set([rule.line - 1]);
      const text = $('settings').value.split(/\r?\n/u);
      if (rule.source) {
        for (let line = rule.line - 2; line >= 0; line--) {
          if (!/^\s*#\s*원문\s*[:：]/u.test(text[line])) continue;
          removed.add(line);
          break;
        }
      }
      const kept = draft.filter(item => item !== rule);
      commitSettings(text.filter((_, line) => !removed.has(line)).join('\n'), kept);
      const buttons = $('setting-chips').querySelectorAll('button');
      (buttons[Math.min(index, buttons.length - 1)] ?? $('player-name')).focus();
    });
    const chip = el('li', {}, label, remove);
    chip.dataset.ruleId = rule.id;
    return chip;
  }));
  showDisabledChips();
}

function showDisabledChips() {
  for (const chip of $('setting-chips').children) {
    chip.querySelector('.disabled-note').hidden = !profile.disabled.includes(chip.dataset.ruleId);
  }
}

function renderRules() {
  const list = $('rules');
  const focusedRule = list.contains(document.activeElement) && document.activeElement.dataset.ruleId;
  let nextFocus;
  const nodes = items.map(rule => {
    const checkbox = el('input', {type: 'checkbox', checked: !profile.disabled.includes(rule.id)});
    checkbox.dataset.ruleId = rule.id;
    if (rule.id === focusedRule) nextFocus = checkbox;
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
  list.replaceChildren(...nodes);
  nextFocus?.focus({preventScroll: true});
}

async function saveProfile(update, editing = false) {
  if (saving || !key) return;
  saving = true;
  validation();
  const savedKey = key;
  const savedTab = tabId;
  const savedRoom = room;
  const isCurrent = () => key === savedKey && tabId === savedTab && room === savedRoom;
  try {
    const storageKey = profileKey(savedKey);
    // 같은 플롯의 저장본 조회와 쓰기를 여러 패널에서 동시에 실행하지 않는다.
    await navigator.locks.request(storageKey, async () => {
      const stored = await chrome.storage.local.get(storageKey);
      if (!isCurrent()) return;
      const current = stored[storageKey] ?? emptyProfile();
      const base = editing ? settingsBase : profile.text;
      if (current.text !== base && (!editing || current.text !== overwriteText)) {
        if (editing) {
          overwriteText = current.text;
          $('settings-editor').open = true;
          resetResults();
        }
        say(editing
          ? '초안의 출발 저장본을 확인할 수 없거나 다른 탭에서 설정이 바뀌었어요. 초안으로 바꾸려면 ‘저장본 덮어쓰기’를 누르세요.'
          : '다른 탭에서 설정을 바꿨어요. 패널을 다시 열어 최신 설정을 확인하세요.');
        return;
      }
      const next = update(current);
      await chrome.storage.local.set({[storageKey]: next});
      if (!isCurrent()) return;
      profile = next;
      settingsBase = next.text;
      overwriteText = null;
      items = parseSettings(profile.text).items;
      showDisabledChips();
      remember();
      say('이 플롯의 설정을 저장했어요.');
      if (inspected) renderResults();
    });
  } catch {
    if (dirty()) $('settings-editor').open = true;
    say('저장하지 못했어요. 현재 설정을 확인하고 다시 저장하세요.');
  } finally {
    saving = false;
    renderRules();
    validation();
  }
}

function listPlots() {
  $('plot-names').replaceChildren(...[...plots.keys()].map(name => new Option(name)));
}

async function loadProfile(next, name) {
  const stored = await chrome.storage.local.get(profileKey(next));
  key = next;
  plotName = name;
  profile = stored[profileKey(next)] ?? emptyProfile();
  settingsBase = profile.text;
  overwriteText = null;
  $('settings').value = profile.text;
  items = parseSettings(profile.text).items;
  $('name').value = name;
  plots.set(name, next);
  listPlots();
  syncSettings();
  renderRules();
  inspected = false;
  resetResults();
  validation();
}

async function switchProfile(name) {
  const next = plots.get(name) ?? 'name:' + name;
  if (next === key) {
    $('name').value = plotName;
    $('player-name').focus();
    return;
  }
  if (saving || dirty()) {
    $('name').value = plotName;
    say('플롯을 바꾸기 전에 현재 편집을 저장하세요.');
    return;
  }
  await loadProfile(next, name);
  for (const block of blocks) {
    delete block.speaker;
    delete block.listener;
  }
  if (Number.isInteger(tabId)) await chrome.storage.session.set({[bindingKey(tabId)]: {room, key: next}});
  const id = zetaRoomId('https://' + room);
  if (id) await chrome.storage.local.set({[roomPlotKey(id)]: {key: next, name}});
  await remember();
  say('선택한 플롯을 열었어요.');
  $('player-name').focus();
}

function resetResults() {
  $('results').replaceChildren();
  $('summary').replaceChildren();
  $('result-section').hidden = true;
  $('repetitions').replaceChildren();
  $('repeat-section').hidden = true;
  $('recommendations').replaceChildren();
  $('recommend-section').hidden = true;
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
  if (!hits.length) return el('p', {className: 'evidence', textContent: block.text});
  const from = Math.max(0, hits[0].start - 30);
  const to = Math.min(block.text.length, hits.at(-1).end + 30);
  const snippet = el('p', {className: 'evidence'}, from ? '…' : '');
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
  button.dataset.recheck = '';
  button.addEventListener('click', () => {
    const restoreFocus = document.activeElement === button;
    block.speaker = speaker.value.trim();
    block.listener = listener.value.trim();
    remember();
    renderResults();
    if (restoreFocus) {
      const replacement = [...$('results').children].find(node => node.dataset.resultKey === card.dataset.resultKey);
      (replacement?.querySelector('[data-recheck]') ?? replacement ?? $('result-title')).focus({preventScroll: true});
    }
  });
  box.append(speaker, listener, button);
  card.append(box);
}

function editSettings() {
  overwriteText = null;
  if (!dirty()) settingsBase = profile.text;
  inspected = false;
  remember();
  syncSettings();
  resetResults();
  validation();
}

function saveSettings(text = $('settings').value, previous = null) {
  const {items: parsed, errors} = parseSettings(text);
  if (errors.length) return;
  const ids = new Set(parsed.map(item => item.id));
  const moved = previous && new Map(previous.map((item, i) => [item.id, parsed[i]?.id]));
  return saveProfile(current => ({
    text,
    disabled: current.disabled.map(id => moved ? moved.get(id) : id).filter(id => ids.has(id))
  }), true);
}

function commitSettings(text, previous = null) {
  if (saving || !key) return;
  const pendingEdit = dirty();
  const field = $('settings');
  if (text === field.value) return;
  field.value = text;
  syncSettings();
  if (pendingEdit || parseSettings(text).errors.length) {
    editSettings();
    $('settings-editor').open = true;
    say('텍스트 편집에서 변경 사항을 확인하고 저장하세요.');
    return;
  }
  remember();
  return saveSettings(text, previous);
}

function addLine(line, kind) {
  const {items: parsed, errors} = parseSettings(line);
  if (errors.length || parsed.length !== 1 || parsed[0].kind !== kind) {
    $('form-error').textContent = errors[0]?.reason ?? '입력한 내용을 확인하세요.';
    return false;
  }
  const text = $('settings').value;
  const {items: existing} = parseSettings(text);
  if (existing.some(item => item.label.normalize('NFC') === parsed[0].label.normalize('NFC'))) {
    $('form-error').textContent = '같은 설정이 이미 있어요.';
    return false;
  }
  const lines = text ? text.split('\n') : [];
  const source = lines.findLastIndex(value => /^\s*#\s*원문\s*[:：]/u.test(value));
  const bound = existing.some(item => item.line > source + 1 && Boolean(item.source));
  // Do not attach an unfinished source note from the text editor to a new form entry.
  if (source >= 0 && !bound) lines.splice(source, 0, line);
  else if (lines.at(-1) === '') lines.splice(-1, 0, line);
  else lines.push(line);
  commitSettings(lines.join('\n'));
  return true;
}

function copyCorrection(card, text) {
  const button = el('button', {type: 'button', className: 'primary copy-button', textContent: '바로잡기 문구 복사'});
  const feedback = el('small', {});
  feedback.setAttribute('role', 'status');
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

function technical(...details) {
  return el('details', {className: 'technical'}, el('summary', {textContent: '세부 정보'}),
    ...details.map(paragraph));
}

function hasRecommendedAddress({speaker, listener, term}) {
  return items.some(item => item.kind === 'address' && item.speaker === speaker &&
    item.listener === listener && item.terms.includes(term));
}

function renderDialogueNotes(options) {
  const repeats = detectRepetitions(blocks, items, options);
  $('repeat-section').hidden = false;
  $('repetitions').replaceChildren(...(repeats.length ? repeats.map(row => {
    const [first] = row.evidence;
    return el('article', {}, el('strong', {textContent: (row.kind === 'sentence' ? '문장' : '네 어절') + ' · ' + row.count + '회'}),
      evidence(blocks[first.index], first), technical('블록 ' + blockNumbers(row.evidence.map(hit => hit.index))));
  }) : [paragraph('기준을 충족한 반복 표현이 없어요.')]));

  const recommended = recommendAddresses(blocks, items, options);
  $('recommend-section').hidden = !recommended.length;
  $('recommendations').replaceChildren(...recommended.map(row => {
    const added = hasRecommendedAddress(row);
    const label = added ? '이미 등록됨' : '설정에 추가';
    const button = el('button', {type: 'button', disabled: added, textContent: label});
    button.setAttribute('aria-label', row.line + ' ' + label);
    button.addEventListener('click', () => {
      if (!saving && !hasRecommendedAddress(row) && addLine(row.line, 'address')) $('recommend-title').focus({preventScroll: true});
    });
    const title = row.promised ? '‘' + row.term + '’' : '‘' + row.term + '’ · ' + row.count + '회';
    const heading = row.promised
      ? el('div', {className: 'recommend-head'}, el('strong', {textContent: title}),
        el('span', {className: 'promise-badge', textContent: '대화 속 약속'}))
      : el('strong', {textContent: title});
    return el('article', {className: 'recommend-card'}, heading,
      el('small', {textContent: row.speaker + ' → ' + row.listener}),
      button, technical('블록 ' + blockNumbers(row.indexes)));
  }));
}

function renderResults() {
  if (dirty()) return;
  const options = {disabled: profile.disabled};
  const {results, summary} = check(blocks, items, options);
  $('result-section').hidden = false;
  $('result-empty').hidden = !!results.length;
  const counts = Object.entries(LABELS).map(([value, label]) => {
    const count = el('div', {className: 'verdict-count'}, value === 'clear' ? '충돌 없음' : label,
      el('strong', {textContent: summary[value]}));
    count.dataset.verdict = value;
    return count;
  });
  $('summary').replaceChildren(el('small', {className: 'ai-count', textContent: 'AI 블록 ' + summary.aiMessages + '개'}), ...counts);
  const order = {suspect: 0, hold: 1, clear: 2};
  const makeCard = row => {
    const block = blocks[row.index];
    const evidenceBlock = blocks[row.evidence[0]?.index ?? row.index] ?? block;
    const card = el('article', {tabIndex: -1}, el('strong', {className: 'verdict-tag', textContent: LABELS[row.status]}),
      paragraph(readableReasons[row.reason] ?? row.reason), evidence(evidenceBlock, ...row.evidence));
    card.dataset.resultKey = JSON.stringify([row.id, row.index, row.evidence[0]?.start]);
    if (row.source) card.append(el('small', {textContent: '설정 원문 · ' + row.source}));
    if (row.kind === 'avoid') card.append(el('small', {textContent: '퇴장한 뒤의 대화만 선택해 점검하세요'}));
    const locations = row.evidence.map(hit => (hit.start + 1) + '–' + hit.end);
    const location = locations.length ? ' · 문자 위치 ' + locations.join(', ') : '';
    card.dataset.verdict = row.status;
    const correction = correctionText(row);
    if (correction) copyCorrection(card, correction);
    if (row.status === 'hold' && /화자|청자|별칭|인물 불명|미등록 인물/u.test(row.reason)) assignPeople(card, block);
    card.append(technical(row.reason, '설정 ' + row.line + '줄 · ' + row.label,
      '선택 구간 ' + (row.index + 1) + '번 블록' + location));
    return card;
  };
  const sorted = results.sort((a, b) => order[a.status] - order[b.status]);
  const primary = sorted.filter(row => row.status !== 'clear').map(makeCard);
  const clears = sorted.filter(row => row.status === 'clear').map(makeCard);
  if (clears.length) {
    primary.push(el('details', {className: 'clear-group'},
      el('summary', {textContent: '충돌 없음 ' + clears.length + '개 보기'}), ...clears));
  }
  $('results').replaceChildren(...primary);
  renderDialogueNotes(options);
  updateProgress();
}

function roomPlot(id, title, stored, binding, saved) {
  const remembered = id && stored[roomPlotKey(id)];
  if (remembered?.key && remembered?.name) return remembered;
  const bound = binding?.room === room && binding.key;
  if (bound && bound.startsWith('name:')) return {key: bound, name: bound.slice(5)};
  if (!id) return null;

  const old = 'room:' + room;
  const legacy = stored[profileKey(old)] || saved?.plot === old ? old
    : Object.keys(stored)
      .find(entry => entry.startsWith('plot:room:') && zetaRoomId('https://' + entry.slice(10)) === id)?.slice(5);
  if (!title && !legacy) return null;
  const nextKey = legacy ?? 'room-id:' + id;
  const base = title || '방 ' + id.slice(0, 8);
  let name = base;
  for (let number = 2; plots.has(name) && plots.get(name) !== nextKey; number++) {
    const suffix = ' (' + number + ')';
    name = base.slice(0, 80 - suffix.length) + suffix;
  }
  return {key: nextKey, name};
}

async function loadActiveTab(captured) {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  const nextRoom = roomKey(tab?.url);
  const id = zetaRoomId(tab?.url);
  const title = captured?.room === nextRoom ? captured.title : '';
  const tabTitle = zetaRoomTitle(tab?.title);
  if (loaded && tab?.id === tabId && nextRoom === room && (key || !id || (!title && !tabTitle))) return false;
  loaded = true;
  tabId = tab?.id;
  room = nextRoom;
  key = '';
  plotName = '';
  profile = emptyProfile();
  settingsBase = '';
  overwriteText = null;
  items = [];
  blocks = [];
  inspected = false;
  captureId = null;
  $('name').value = '';
  $('settings').value = '';
  $('excerpt').value = '';
  $('settings-editor').open = false;
  $('address-editor').open = false;
  $('relation-editor').open = false;
  $('avoid-editor').open = false;
  $('address-form').reset();
  $('relation-form').reset();
  $('avoid-form').reset();
  $('form-error').textContent = '';
  $('block-editor').open = false;
  $('selection-notice').hidden = true;
  say('');
  resetResults();
  const session = Number.isInteger(tabId) ? await chrome.storage.session.get([
    pendingKey(tabId), bindingKey(tabId), draftKey(tabId, room), legacyDraftKey(tabId), noticeKey(tabId)
  ]) : {};
  const roomDraft = session[draftKey(tabId, room)];
  const legacyDraft = session[legacyDraftKey(tabId)];
  const saved = roomDraft ?? (legacyDraft?.room === room ? legacyDraft : null);
  const pending = session[pendingKey(tabId)];
  const binding = session[bindingKey(tabId)];
  const stored = await chrome.storage.local.get(null);
  plots.clear();
  for (const [storageKey, value] of Object.entries(stored)) {
    if (storageKey.startsWith('plot:name:')) plots.set(storageKey.slice(10), storageKey.slice(5));
    if (storageKey.startsWith('room-plot:') && value?.name && value?.key) plots.set(value.name, value.key);
  }
  const captureTitle = [pending, session[noticeKey(tabId)]].find(record => record?.room === room && record.title)?.title;
  const plot = roomPlot(id, title || captureTitle || tabTitle, stored, binding, saved);
  if (plot) {
    if (id && !stored[roomPlotKey(id)]) await chrome.storage.local.set({[roomPlotKey(id)]: plot});
    await loadProfile(plot.key, plot.name);
  } else {
    listPlots();
  }
  const restored = restoreWorkspace(room, key, saved, pending);
  captureId = restored.captureId;
  if (restored.settingsDraft !== null) $('settings').value = restored.settingsDraft;
  if (dirty()) {
    settingsBase = restored.settingsBase;
    $('settings-editor').open = true;
  }
  $('excerpt').value = restored.excerpt;
  blocks = restored.blocks;
  inspected = restored.inspected && !dirty();
  syncSettings();
  renderRules();
  renderBlocks();
  if (inspected) renderResults();
  validation();
  const fresh = pending?.room === room && captureId !== saved?.captureId;
  if ((!roomDraft && saved) || fresh) await remember();
  await consumeNotice();
  if (plot) $('player-name').focus();
  else if (fresh) $('excerpt-title').scrollIntoView({block: 'nearest'});
  return true;
}

async function consumeNotice() {
  if (!Number.isInteger(tabId)) return;
  const key = noticeKey(tabId);
  const notice = (await chrome.storage.session.get(key))[key];
  if (notice?.room !== room) return;
  await chrome.storage.session.remove(key);
  $('selection-notice').textContent = notice.notice;
  $('selection-notice').hidden = false;
  $('selection-notice').scrollIntoView({block: 'nearest'});
}

let updates = Promise.resolve();
function enqueue(task) {
  updates = updates.then(task).catch(() => say('패널을 갱신하지 못했어요. 확장을 다시 열어 주세요.'));
}

function init() {
  for (const [label, line] of Object.entries(templates)) {
    const button = el('button', {type: 'button', textContent: label});
    button.addEventListener('click', () => {
      const field = $('settings');
      field.value += (field.value && !field.value.endsWith('\n') ? '\n' : '') + line;
      editSettings();
      field.focus();
    });
    $('templates').append(button);
  }
  for (const step of document.querySelectorAll('[data-step]')) {
    step.addEventListener('click', () => {
      if (step.dataset.step === '1') openSettings();
      else if (step.dataset.step === '2') editTarget($('excerpt'));
      else editTarget(inspected && !dirty() ? $('result-title') : $('excerpt'));
    });
  }
  $('help-toggle').addEventListener('click', () => {
    const open = $('help-card').hidden;
    $('help-card').hidden = !open;
    $('help-toggle').setAttribute('aria-expanded', String(open));
  });
  function onForm(id, submit) {
    $(id).addEventListener('submit', event => {
      event.preventDefault();
      if (saving || !key) return;
      $('form-error').textContent = '';
      submit(event.currentTarget);
    });
  }
  onForm('player-form', () => {
    const name = $('player-name').value.trim();
    const line = '플레이어: ' + name;
    const checked = parseSettings(line);
    if (checked.errors.length || checked.items[0]?.name !== name.normalize('NFC')) {
      $('form-error').textContent = '플레이어 이름을 한 명만 입력하세요.';
      return;
    }
    const text = $('settings').value;
    const {items: existing} = parseSettings(text);
    const players = existing.filter(rule => rule.kind === 'player');
    if (players.length === 1 && players[0].name === checked.items[0].name) return;
    const replaced = new Set(players.map(rule => rule.line - 1));
    const lines = text.split(/\r?\n/u).filter((_, index) => !replaced.has(index));
    while (lines.at(-1) === '') lines.pop();
    lines.push(line);
    commitSettings(lines.join('\n'), existing.filter(rule => rule.kind !== 'player'));
  });
  onForm('address-form', form => {
    const [speaker, listener, expected, forbidden] = ['address-speaker', 'address-listener', 'address-expected',
      'address-forbidden'].map(id => $(id).value.trim());
    const line = '호칭 ' + speaker + '→' + listener + ': ' + expected + (forbidden ? ' / 잘못: ' + forbidden : '');
    if (!addLine(line, 'address')) return;
    form.reset();
    $('address-listener').value = $('player-name').value;
    $('address-editor').open = false;
    $('address-editor').querySelector('summary').focus();
  });
  onForm('relation-form', form => {
    const [speaker, listener, relation, forbidden] = ['relation-speaker', 'relation-listener', 'relation-name',
      'relation-forbidden'].map(id => $(id).value.trim());
    const line = '관계 ' + speaker + '→' + listener + ': ' + relation + (forbidden ? ' / 잘못: ' + forbidden : '');
    if (!addLine(line, 'relation')) return;
    form.reset();
    $('relation-listener').value = $('player-name').value;
    $('relation-editor').open = false;
    $('relation-editor').querySelector('summary').focus();
  });
  onForm('avoid-form', form => {
    const name = $('avoid-name').value.trim();
    if (/[,，、]/u.test(name)) {
      $('form-error').textContent = '인물 이름을 한 번에 하나씩 입력하세요.';
      return;
    }
    if (!addLine('등장금지: ' + name, 'avoid')) return;
    form.reset();
    $('avoid-editor').open = false;
    $('avoid-editor').querySelector('summary').focus();
  });
  function openTypedPlot(event) {
    event.preventDefault();
    const name = $('name').value.trim();
    if (!name) {
      $('name').value = plotName;
      return;
    }
    enqueue(() => switchProfile(name));
  }
  $('name').addEventListener('change', openTypedPlot);
  $('plot-form').addEventListener('submit', openTypedPlot);
  $('settings').addEventListener('input', () => editSettings());
  $('save').addEventListener('click', () => saveSettings());
  $('excerpt').addEventListener('input', prepareBlocks);
  $('grab').addEventListener('click', () => enqueue(async () => {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    const result = await collectTabSelection(tab, chrome);
    if (!result) {
      $('selection-notice').textContent = '제타 대화방에서 대화를 드래그한 뒤 Alt+Shift+Z 또는 패널의 가져오기 버튼(말풍선 밖 우클릭도 가능)을 사용하세요.';
      $('selection-notice').hidden = false;
      return;
    }
    if (result.denied) {
      $('selection-notice').textContent = 'Alt+Shift+Z를 눌러 주세요.';
      $('selection-notice').hidden = false;
      return;
    }
    if (result.notice) {
      $('selection-notice').textContent = result.notice;
      $('selection-notice').hidden = false;
      return;
    }
    if (!room && result.room) room = result.room;
    if (!key && result.title) {
      const id = zetaRoomId(result.url);
      const nextKey = id ? 'room-id:' + id : 'name:' + result.title;
      if (id) await chrome.storage.local.set({[roomPlotKey(id)]: {key: nextKey, name: result.title}});
      await loadProfile(nextKey, result.title);
    }
    captureId = crypto.randomUUID();
    blocks = [];
    $('selection-notice').hidden = true;
    showExcerpt(result.text);
    $('excerpt-title').scrollIntoView({block: 'nearest'});
  }));
  $('clear').addEventListener('click', async () => {
    captureId = null;
    showExcerpt('');
    if (Number.isInteger(tabId)) await chrome.storage.session.remove(pendingKey(tabId));
  });
  $('inspect').addEventListener('click', () => {
    inspected = true;
    remember();
    renderResults();
    editTarget($('result-title'));
  });
  chrome.tabs.onActivated.addListener(() => enqueue(loadActiveTab));
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (id === tabId && tab.active && (change.url || change.title || change.status === 'complete')) enqueue(loadActiveTab);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !Object.keys(changes).some(key => /^(pending|notice):/u.test(key))) return;
    enqueue(async () => {
      const captured = changes[pendingKey(tabId)]?.newValue ?? changes[noticeKey(tabId)]?.newValue;
      if (await loadActiveTab(captured) || !Number.isInteger(tabId)) return;
      const pending = changes[pendingKey(tabId)]?.newValue;
      if (pending?.room === room && (pending.id ?? 'legacy') !== captureId) {
        captureId = pending.id ?? 'legacy';
        blocks = [];
        $('selection-notice').hidden = true;
        showExcerpt(pending.text);
        $('excerpt-title').scrollIntoView({block: 'nearest'});
      }
      if (changes[noticeKey(tabId)]?.newValue) await consumeNotice();
    });
  });
  enqueue(loadActiveTab);
}

init();
