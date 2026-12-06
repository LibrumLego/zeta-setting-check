// 줄의 내용과 동일 줄의 등장 순번을 키로 써서 앞에 주석을 추가해도 토글을 유지한다.
const list = value => [...new Set(value.split(/[,，、]/u).map(word => word.trim().normalize('NFC')))];
const namePattern = /^[\p{L}\p{N}_· -]+$/u;
const isName = name => namePattern.test(name) && name.length > 0;

function values(value, names = false) {
  const words = list(value);
  if (words.some(word => !word || /[:：/→]/u.test(word))) throw new Error('빈 항목이나 구분 기호를 확인하세요.');
  if (names && !words.every(isName)) throw new Error('인물 이름을 확인하세요.');
  return words;
}

function parseLine(line) {
  const head = /^([^:：]+)[:：](.*)$/u.exec(line);
  if (!head) throw new Error('설정 종류 뒤에 콜론을 넣으세요.');
  const key = head[1].trim();
  const parts = head[2].split('/').map(part => part.trim());
  const [main, option] = parts;
  if (parts.length > 2) throw new Error('한 줄에는 옵션 하나만 쓸 수 있어요.');
  const words = values(main, key.startsWith('별칭 ') || key === 'AI인물' || key === '플레이어');
  const address = /^호칭\s+(.+?)\s*→\s*(.+)$/u.exec(key);
  if (address) {
    const speaker = address[1].trim();
    const listener = address[2].trim();
    if (![speaker, listener].every(isName)) throw new Error('화자와 청자 이름을 화살표로 연결하세요.');
    const wrong = /^잘못\s*[:：]\s*(.*)$/u.exec(option ?? '');
    if (option !== undefined && !wrong) throw new Error('호칭 줄의 옵션은 / 잘못: 표현입니다.');
    const forbidden = wrong ? values(wrong[1]) : [];
    if (forbidden.some(term => words.includes(term))) throw new Error('기대 호칭과 잘못된 호칭이 겹칩니다.');
    return {kind: 'address', speaker, listener, terms: words, forbidden};
  }
  const relation = /^관계\s+(.+?)\s*→\s*(.+)$/u.exec(key);
  if (relation) {
    const speaker = relation[1].trim();
    const listener = relation[2].trim();
    if (![speaker, listener].every(isName)) throw new Error('화자와 대상 이름을 화살표로 연결하세요.');
    const wrong = /^잘못\s*[:：]\s*(.*)$/u.exec(option ?? '');
    if (option !== undefined && !wrong) throw new Error('관계 줄의 옵션은 / 잘못: 표현입니다.');
    const forbidden = wrong ? values(wrong[1]) : [];
    if (forbidden.some(term => words.includes(term))) throw new Error('관계와 잘못된 표현이 겹칩니다.');
    return {kind: 'relation', speaker, listener, terms: words, forbidden};
  }
  if (key === '반영') {
    const topic = /^주제\s*[:：]\s*(.*)$/u.exec(option ?? '');
    if (option !== undefined && !topic) throw new Error('반영 줄의 옵션은 / 주제: 표현입니다.');
    return {kind: 'expect', terms: words, triggers: topic ? values(topic[1]) : []};
  }
  if (option !== undefined) throw new Error('이 종류는 / 옵션을 쓰지 않아요.');
  if (key === '등장금지' || key === '금지') return {kind: 'avoid', terms: words};
  if (key === 'AI인물') return {kind: 'cast', names: words};
  if (key === '플레이어') {
    if (words.length !== 1) throw new Error('플레이어 이름은 한 명만 적으세요.');
    return {kind: 'player', name: words[0]};
  }
  const alias = /^별칭\s+(.+)$/u.exec(key);
  if (alias && isName(alias[1])) return {kind: 'alias', name: alias[1], names: words};
  throw new Error('지원하지 않는 설정 종류예요. 줄 틀을 확인하세요.');
}

export function parseSettings(text) {
  const items = [];
  const errors = [];
  const counts = new Map();
  let source = '';
  for (const [index, raw] of String(text ?? '').split(/\r?\n/u).entries()) {
    const label = raw.trim();
    if (!label) continue;
    const comment = /^#\s*원문\s*[:：]\s*(.*)$/u.exec(label);
    if (comment) {
      source = comment[1].trim();
      if (!source) errors.push({line: index + 1, text: label, reason: '원문을 적으세요.'});
      continue;
    }
    if (label.startsWith('#')) continue;
    try {
      const rule = parseLine(label.normalize('NFC'));
      const count = (counts.get(label) ?? 0) + 1;
      counts.set(label, count);
      const directive = ['cast', 'alias', 'player'].includes(rule.kind);
      items.push({...rule, label, line: index + 1, id: JSON.stringify([label, count]), source: directive ? '' : source});
      if (!directive) source = '';
    } catch (error) {
      errors.push({line: index + 1, text: label, reason: error.message});
    }
  }
  return {items, errors};
}

export function buildCast(items) {
  const names = new Map();
  const ai = new Set();
  const players = new Set();
  const listeners = new Map();
  function register(surface, name) {
    if (!names.has(surface)) names.set(surface, new Set());
    names.get(surface).add(name);
  }
  for (const rule of items) {
    if (rule.kind === 'cast') {
      for (const name of rule.names) {
        ai.add(name);
        register(name, name);
      }
    } else if (rule.kind === 'player') {
      players.add(rule.name);
      register(rule.name, rule.name);
    } else if (rule.kind === 'alias') {
      register(rule.name, rule.name);
      for (const alias of rule.names) register(alias, rule.name);
    } else if (rule.kind === 'address') {
      register(rule.speaker, rule.speaker);
      register(rule.listener, rule.listener);
      if (!listeners.has(rule.speaker)) listeners.set(rule.speaker, new Set());
      listeners.get(rule.speaker).add(rule.listener);
    } else if (rule.kind === 'relation') {
      register(rule.speaker, rule.speaker);
      register(rule.listener, rule.listener);
    }
  }
  return {names, ai, listeners, players};
}
