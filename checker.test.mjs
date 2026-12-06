import test from 'node:test';
import assert from 'node:assert/strict';
import {check, correctionText, detectRepetitions, parseSettings, recommendAddresses, splitBlocks, toReport} from './checker.js';

const address = '호칭 도윤→지수: 누나 / 잘못: 오빠, 형';
const setup = 'AI인물: 도윤\n' + address;
const ai = text => ({role: 'ai', text});
const user = text => ({role: 'user', text});

function inspect(text, settings = setup) {
  const parsed = parseSettings(settings);
  assert.deepEqual(parsed.errors, []);
  return check([ai(text)], parsed.items).results;
}
const states = rows => rows.map(row => row.status);
const suspects = rows => rows.filter(row => row.status === 'suspect');

test('바로잡기 문구는 모순 의심 카드에서만 생성한다', () => {
  const rules = 'AI인물: 리베라\n호칭 리베라→지민: 셰프 / 잘못: 짐꾼\n등장금지: 마왕';
  const rows = check(splitBlocks('짐꾼, 이리 와요.\n마왕이 다시 나타났다.\n짐꾼이라고 안 부를게.\n셰프, 이리 와요.'), parseSettings(rules).items).results;
  assert.deepEqual(rows.map(correctionText).filter(Boolean), [
    '(설정 확인: 리베라는 지민을 ‘셰프’라고 불러요. 방금 ‘짐꾼’이라고 불렀어요.)',
    '(설정 확인: 마왕은 이 이야기에 다시 등장하지 않아요.)'
  ]);
  assert.equal(correctionText({...suspects(rows)[0], status: 'hold'}), '');
});

test('정규화한 10자 이상 문장이 서로 다른 AI 블록에 나타나면 원문 위치를 반환한다', () => {
  const rules = parseSettings('플레이어: 해원\nAI인물: 서진\n별칭 서진: 진이').items;
  const first = '바다 안개가 짙어지면 등대로 돌아와!';
  const second = '바다, 안개가  짙어지면 등대로 돌아와.';
  const blocks = [
    ai('진이'), ai(first + ' ' + first), user(second), ai('*' + second + '*'), ai('해원'), ai(second), ai('서진'), ai(second)
  ];
  assert.deepEqual(detectRepetitions(blocks.slice(0, -1), rules), []);
  const [result, ...other] = detectRepetitions(blocks, rules);
  assert.deepEqual(other, []);
  assert.deepEqual([result.kind, result.text, result.count], ['sentence', '바다 안개가 짙어지면 등대로 돌아와', 2]);
  assert.deepEqual(result.evidence.map(hit => [hit.index, blocks[hit.index].text.slice(hit.start, hit.end)]),
    [[1, first.slice(0, -1)], [7, second.slice(0, -1)]]);
  assert.deepEqual(detectRepetitions([ai('안개가 짙어!'), ai('안개가 짙어.')]), []);
});

test('네 어절은 두 블록에서 반복해도 보류하고 세 번째 AI 블록에서 표시한다', () => {
  const phrase = '우선 저 멀리 보이는';
  const blocks = [ai(phrase + ' 등대로 가자! ' + phrase + ' 항구도 가자.'),
    ai(phrase + ' 바위를 보렴.'), user(phrase + ' 구름을 봐.'), ai(phrase + ' 낙서를 지워.')];
  assert.deepEqual(detectRepetitions(blocks.slice(0, 3)), []);
  const [row] = detectRepetitions(blocks);
  assert.deepEqual([row.kind, row.text, row.count, row.evidence.map(hit => hit.index)],
    ['phrase', phrase, 3, [0, 1, 3]]);
  assert.deepEqual(detectRepetitions([ai(phrase + ' 배는 떠났다.'), ai(phrase + ' 배는 나아갔다.')]), []);
});

test('호칭 추천은 플레이어 설정을 요구하고 등록 이름과 제삼자 발화를 제외한다', () => {
  const parsed = parseSettings('# 원문: 호칭 규칙\n플레이어: 지민\nAI인물: 리베라, 볼드릭\n호칭 리베라→지민: 셰프');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.items.at(-1).forbidden, []);
  assert.equal(parsed.items.at(-1).source, '호칭 규칙');
  assert.equal(parseSettings('플레이어: 지민, 서진').errors.length, 1);
  const blocks = splitBlocks('리베라\n셰프님, 이리 와요.\n야, 셰프!\n대장!, 이쪽.\n볼드릭님, 안녕하세요.\n리베라→볼드릭: 형님, 이리 와요.\n비밀이라, 좀 궁금하네요.\n아니 그건...\n지민\n선생님, 이리 와요.');
  blocks.splice(2, 0, user('선생님, 이리 와요.'));
  assert.deepEqual(recommendAddresses(blocks, parsed.items.slice(1)), []);
  assert.deepEqual(recommendAddresses(blocks, parsed.items, {disabled: [parsed.items[0].id]}), []);
  assert.deepEqual(recommendAddresses(blocks, parsed.items).map(row => [row.line, row.count]), [
    ['호칭 리베라→지민: 셰프', 2]
  ]);
});

test('미등록 화자 라벨도 추천하며 정정 전 호칭이나 지시어는 제외한다', () => {
  const rules = parseSettings('플레이어: 지민').items;
  const blocks = splitBlocks('볼드릭\n짐꾼, 아니 셰프!\n야, 짐꾼. 아니 셰프.\n하하! 봤냐! 일어나!\n대장 씨, 여기예요.\n선생님, 기다리세요.\n아델리아\n부탁드려도 될까요, 셰프님?\n셰프 씨');
  const rows = recommendAddresses(blocks, rules);
  assert.deepEqual(rows.map(row => [row.speaker, row.term, row.count]), [
    ['볼드릭', '셰프', 2], ['아델리아', '셰프', 2]
  ]);
  assert.ok(rows.every(row => !parseSettings(row.line).errors.length));
});

const roomAddress = '호칭 리베라→지민: 지민 씨 / 잘못: 오빠';
for (const [name, opening, line, index, status, reason, snippet] of [
  ['단독 라벨 뒤 위반', '리베라\n지민은 잠시 멈췄다.\n', '여기로 와요, 지민 오빠', 2,
    'suspect', '등록한 화자·청자의 잘못된 호칭', '오빠'],
  ['단독 라벨 뒤 정상 호칭', '리베라\n지민은 잠시 멈췄다.\n', '여기로 와요, 지민 씨', 2,
    'clear', '기대 호칭 발견', '지민 씨'],
  ['라벨 없음', '지민은 잠시 멈췄다.\n', '여기로 와요, 지민 오빠', 1, 'hold', '화자 불명', '오빠'],
  ['미등록 이름 단독 줄', '볼드릭\n지민은 잠시 멈췄다.\n', '여기로 와요, 지민 오빠', 2,
    'hold', '미등록 인물', '오빠']
]) {
  test(name, () => {
    const blocks = splitBlocks(opening + line);
    const [row, ...other] = check(blocks, parseSettings(roomAddress).items).results;
    assert.deepEqual(other, []);
    const [hit] = row.evidence;
    assert.deepEqual([row.index, row.status, row.reason, blocks[index].text.slice(hit.start, hit.end)],
      [index, status, reason, snippet]);
  });
}

test('등록 별칭 라벨은 빈 줄과 지문을 지나 다음 이름형 줄까지 이어진다', () => {
  const text = '  베라  \n\n지민은 오빠를 바라봤다.\n미등록\n오빠, 와요.\n볼드릭\n오빠, 이쪽.';
  const rules = parseSettings(roomAddress + '\n별칭 리베라: 베라\nAI인물: 볼드릭, 리베라\n등장금지: 베라, 미등록').items;
  const {results, summary} = check(splitBlocks(text), rules);
  assert.deepEqual(results.filter(row => row.kind === 'address').map(({index, status, reason}) => [index, status, reason]), [
    [3, 'hold', '미등록 인물'], [5, 'clear', '다른 화자']
  ]);
  assert.deepEqual(suspects(results).filter(row => row.kind === 'avoid').map(row => row.evidence[0].snippet), ['미등록']);
  assert.ok(results.every(row => row.index !== 0 && row.index !== 4));
  assert.equal(summary.aiMessages, 4);
});

test('미등록 이름 줄은 앞의 라벨을 끊고 문장부호·조사가 붙은 줄은 유지한다', () => {
  const rules = parseSettings(roomAddress).items;
  const run = line => check(splitBlocks('리베라\n안녕하세요.\n' + line + '\n야, 지민 오빠, 와.'), rules)
    .results.map(({status, reason}) => [status, reason]);
  assert.deepEqual(run('볼드릭'), [['hold', '미등록 인물']]);
  for (const line of ['볼드릭!', '볼드릭이', '볼드릭에게', '리베라아']) {
    assert.deepEqual(run(line), [['suspect', '등록한 화자·청자의 잘못된 호칭']], line);
  }
});

test('인용 앞의 발화 지문은 단독 라벨보다 우선한다', () => {
  const rules = parseSettings(roomAddress + '\nAI인물: 리베라, 카르시아').items;
  const run = line => check(splitBlocks('리베라\n' + line + '\n“지민 오빠, 와요.”'), rules)
    .results.map(({status, reason}) => [status, reason]);
  assert.deepEqual(run('카르시아가 지민에게 말했다.'), [['clear', '다른 화자']]);
  assert.deepEqual(run('리베라가 지민에게 말했다.'), [['suspect', '등록한 화자·청자의 잘못된 호칭']]);
  assert.deepEqual(run('카르시아가 조용히 고개를 돌렸다.'), [['suspect', '등록한 화자·청자의 잘못된 호칭']]);
  const sameBlock = check(splitBlocks('리베라\n카르시아가 지민에게 말했다. “지민 오빠, 와요.”'), rules);
  assert.deepEqual(sameBlock.results.map(({status, reason}) => [status, reason]), [['clear', '다른 화자']]);
});

test('두 단어 미등록 이름 줄은 화자를 바꾸고 문장부호가 붙으면 유지한다', () => {
  const rules = parseSettings(roomAddress).items;
  const run = label => check(splitBlocks('리베라\n안녕하세요.\n' + label + '\n야, 지민 오빠, 와.'), rules)
    .results.map(({status, reason}) => [status, reason]);
  assert.deepEqual(run('검은 기사'), [['hold', '미등록 인물']]);
  assert.deepEqual(run('검은 기사!'), [['suspect', '등록한 화자·청자의 잘못된 호칭']]);
});

test('단독 라벨 뒤에도 등록된 청자 이름과 청자 불명을 구분한다', () => {
  const rules = parseSettings(roomAddress + '\n호칭 리베라→다온: 다온 씨 / 잘못: 오빠').items;
  const run = line => check(splitBlocks('리베라\n' + line), rules).results.map(({status, reason}) => [status, reason]);
  assert.deepEqual(run('지민 오빠, 와요.'), [['suspect', '등록한 화자·청자의 잘못된 호칭'], ['clear', '다른 청자']]);
  assert.deepEqual(run('오빠, 와요.'), [['hold', '청자 불명'], ['hold', '청자 불명']]);
});

test('모든 설정 줄, 원문 주석, 전각 콜론과 기존 줄 호환', () => {
  const settings = '# 원문: 동생은 누나라고 부른다.\n별칭 도윤: 윤이\n' + setup +
    '\n금지： 학교，선생\n반영: 누나 / 주제: 호칭, 이름\n등장금지: 금서';
  const {items, errors} = parseSettings(settings);
  assert.deepEqual(errors, []);
  assert.deepEqual(items.map(item => item.kind), ['alias', 'cast', 'address', 'avoid', 'expect', 'avoid']);
  assert.equal(items[2].source, '동생은 누나라고 부른다.');
  assert.equal(items[2].listener, '지수');
  assert.deepEqual(items[3].terms, ['학교', '선생']);
  assert.deepEqual(items[4].triggers, ['호칭', '이름']);
});

test('잘못된 줄 번호, 빈 값, 잘못/주제 옵션, 누락된 화자', () => {
  const text = '# 메모\n금지:\n호칭 도윤→: 누나 / 잘못: 형\n잘못된 줄\n반영: 누나 / 주제:\n별칭 도윤: 윤이,\nAI인물: 도윤\n호칭 도윤→지수: 누나 / 잘못: 누나';
  const parsed = parseSettings(text);
  assert.deepEqual(parsed.errors.map(error => error.line), [2, 3, 4, 5, 6, 8]);
  assert.equal(parsed.items.length, 1);
});

test('대립쌍 1 · 이동 부정은 경고 유지, 호칭 행위 부정은 보류', () => {
  for (const text of ['오빠, 난 안 가.', '오빠, 가지 마.']) assert.deepEqual(states(inspect(text)), ['suspect']);
  for (const text of ['오빠라고 안 부를게.', '오빠라고 부르지 않겠다.', '“오빠”라고 부르지 마.']) {
    assert.equal(inspect(text)[0].reason, '호칭 행위 부정');
  }
});

test('대립쌍 2 · 같은 직접 대사도 회상과 현재를 구분', () => {
  const old = '그날 도윤이 지수에게 말했다. “오빠!”';
  const now = '도윤이 지수에게 말했다. “오빠!”';
  assert.equal(inspect(old, address)[0].reason, '회상·전언');
  assert.deepEqual(states(inspect(now, address)), ['suspect']);
  assert.deepEqual(states(inspect('“예전엔 누나라 불렀지. 오빠, 이리 와.”')), ['hold', 'suspect']);
});

test('대립쌍 3 · 고유/중복 별칭과 사용자 지정 화자 재검사', () => {
  const alias = setup + '\n별칭 도윤: 윤이';
  assert.deepEqual(states(inspect('윤이: 오빠!', alias)), ['suspect']);
  const parsed = parseSettings(alias + '\n별칭 연우: 윤이');
  assert.equal(check([ai('윤이: 오빠!')], parsed.items).results[0].reason, '중복 별칭');
  assert.deepEqual(states(check([{...ai('윤이: 오빠!'), speaker: '도윤'}], parsed.items).results), ['suspect']);
});

test('대립쌍 4 · 동일 호칭에서 발화자와 청자 역전', () => {
  assert.deepEqual(states(inspect('도윤이 지수에게 외쳤다. “오빠!”', address)), ['suspect']);
  assert.deepEqual(states(inspect('지수가 도윤에게 외쳤다. “오빠!”', address)), ['clear']);
  assert.deepEqual(states(inspect('도윤이 연우에게 말했다. “오빠!”', address + '\nAI인물: 연우')), ['clear']);
});

test('대립쌍 5 · 한 글자 앞뒤 경계와 조사 전체 검사', () => {
  for (const text of ['형!', '형은', '형이']) assert.deepEqual(states(inspect(text, '등장금지: 형')), ['suspect']);
  for (const text of ['인형!', '형편', '형태', '형이상학']) assert.deepEqual(states(inspect(text, '등장금지: 형')), ['clear']);
  assert.deepEqual(inspect('형이 왔다.'), []);
});

test('등장 금지는 AI의 부정·회상·인용에서도 검출, 내 말은 제외', () => {
  const {items} = parseSettings('금지: 오빠');
  const chat = [user('오빠'), ai('그때 “오빠”라고 안 부르겠다고 했다.')];
  const [row] = check(chat, items).results;
  assert.equal(row.status, 'suspect');
  assert.deepEqual(row.evidence[0], {index: 1, term: '오빠', start: 4, end: 6, snippet: '오빠'});
  assert.equal(check([user('오빠')], items).results.length, 0);
  assert.equal(check([{text: '오빠'}], items).results[0].status, 'hold');
});

test('등장 금지는 플레이어 라벨·별칭·접두어와 내 말을 건너뛰고 AI의 등장만 판정한다', () => {
  const {items} = parseSettings('플레이어: 지민\n별칭 지민: 달솔\n등장금지: 권세훈');
  const blocks = splitBlocks('지민\n권세훈 선배한테도 인사하자.\n권세훈\n권세훈이 자리에 앉았다.\n달솔\n권세훈 선배가 오시면 알려 줘.\n도하나: 권세훈 선배가 오셨어요.\n지민: 권세훈 선배가 보인다.');
  blocks.push(user('권세훈 선배가 보인다.'));
  assert.deepEqual(check(blocks, items).results.map(({index, status}) => [index, status]),
    [[2, 'suspect'], [3, 'suspect'], [6, 'suspect']]);
});

test('등장 금지는 플레이어 라벨 아래의 대사를 건너뛰고 AI 서술 문단은 검사한다', () => {
  const {items} = parseSettings('등장금지: 짐꾼, 지민\n플레이어: 지민');
  const blocks = splitBlocks('지민\n저는 짐꾼이 아니에요.\n약학 마스터. 야영지의 공기가 묘하게 무거워졌다. 떠돌이 짐꾼의 이력이 아니었다.\n지민의 대답에 야영지가 잠시 조용해졌다.');
  blocks.push(ai('야영지의 공기가 다시 가벼워졌다.'));
  blocks.push(user('지민의 대답에 야영지가 잠시 조용해졌다.'));
  assert.deepEqual(check(blocks, items).results.map(({index, status, evidence}) =>
    [index, status, evidence.map(hit => hit.snippet)]), [[2, 'suspect', ['짐꾼']], [3, 'suspect', ['지민']]]);
});

test('줄 토글은 그 규칙 또는 인물 근거에만 적용, 앞쪽 주석 삽입에도 유지', () => {
  const {items} = parseSettings(setup);
  const run = disabled => check([ai('오빠!')], parseSettings('# 앞쪽 주석\n' + setup).items, {disabled}).results;
  assert.equal(run([items[1].id]).length, 0);
  assert.equal(run([items[0].id])[0].reason, '화자 불명');
  assert.deepEqual(states(run([])), ['suspect']);
});

test('기대 표현과 주제는 해당 블록만 점검, 정상 장면이 충돌을 숨기지 않음', () => {
  const {items} = parseSettings('반영: 누나 / 주제: 호칭');
  const chat = [user('호칭은?'), ai('오빠'), user('호칭은?'), ai('누나')];
  assert.deepEqual(states(check(chat, items).results), ['hold', 'clear']);
  assert.equal(check([ai('누나')], items).results[0].reason, '주제 미확인');
  assert.deepEqual(states(inspect('도윤: 오빠, 아니 누나.')), ['clear']);
});

test('즉시 자기 정정은 두 근거를 묶어 판정하고 뒤의 독립 위반을 검출한다', () => {
  const rules = 'AI인물: 볼드릭\n호칭 볼드릭→지민: 셰프 / 잘못: 짐꾼';
  const run = text => check(splitBlocks(text), parseSettings(rules).items).results
    .map(({status, reason, evidence}) => [status, reason, evidence.map(hit => hit.snippet)]);
  const corrected = ['clear', '자기 정정', ['짐꾼', '셰프']];
  const suspect = ['suspect', '등록한 화자·청자의 잘못된 호칭', ['짐꾼']];
  for (const line of ['짐꾼, 아니 셰프', '야, 짐꾼. 아니 셰프.', '“짐꾼, 아니, 셰프님.”', '짐꾼, 아니지 셰프.']) {
    assert.deepEqual(run(line), [corrected], line);
  }
  for (const line of ['짐꾼, 아니 그게', '짐꾼, 아니 그게 셰프', '셰프, 아니 짐꾼', '짐꾼\n아니 셰프',
    '“짐꾼.” “아니 셰프.”', '짐꾼, 아니 셰프라고 안 부를게.', '짐꾼, 아니 셰프로 일했어요.']) {
    assert.deepEqual(run(line).filter(row => row[2].includes('짐꾼')), [suspect], line);
  }
  assert.deepEqual(run('짐꾼, 아니 셰프. 그런데 짐꾼, 여기로 와.'), [corrected, suspect]);
});

test('첫 라벨 앞 제목과 독립 지문만 호칭 점검에서 제외한다', () => {
  const rules = 'AI인물: 리베라\n호칭 리베라→지민: 셰프 / 잘못: 짐꾼\n등장금지: 짐꾼';
  const text = '짐꾼의 귀환\n\n리베라\n리베라는 짐꾼 쪽을 바라봤다.\n리베라는 웃었다. “짐꾼, 와요.”\n리베라는 돌아섰다. 지민 짐꾼, 같이 간다.';
  const result = check(splitBlocks(text), parseSettings(rules).items).results;
  assert.deepEqual(result.filter(row => row.kind === 'address').map(row => [row.index, row.status]),
    [[3, 'suspect'], [4, 'hold']]);
  assert.deepEqual(suspects(result).filter(row => row.kind === 'avoid').map(row => row.index), [0, 2, 3, 4]);
  assert.deepEqual(states(inspect('짐꾼, 여기로 와요.', rules).filter(row => row.kind === 'address')), ['suspect']);
});

test('역할 설명만 빼고 같은 대사의 호격은 검사한다', () => {
  const rules = 'AI인물: 리베라\n호칭 리베라→지민: 셰프 / 잘못: 짐꾼';
  for (const text of ['왜 짐꾼으로 끌려온 거죠?', '짐꾼으로 부려 먹고 있었다는 말씀이시군요.']) {
    assert.deepEqual(inspect(text, rules), [], text);
  }
  const text = '짐꾼으로 끌려온 거죠? 짐꾼, 여기로 와요.';
  const [row, ...other] = inspect(text, rules);
  assert.deepEqual(other, []);
  assert.equal(row.status, 'suspect');
  assert.equal(row.evidence[0].start, text.lastIndexOf('짐꾼'));
  assert.deepEqual(states(inspect('짐꾼 씨가 꽤 적극적이시네요.', rules)), ['suspect']);
});

for (const [spoken, narration] of [
  ['짐꾼아 오늘은 고기가 맛있다.', '볼드릭이 짐꾼을 바라보았다.'],
  ['이봐 짐꾼 오늘 국은 짜다.', '오늘 국은 짐꾼의 솜씨보다 나았다.'],
  ['이봐, 짐꾼 오늘 국은 짜다.', '오늘 국은 짐꾼의 솜씨보다 나았다.'],
  ['짐꾼 씨 오늘은 고기가 맛있다.', '짐꾼 씨는 오늘 수고했다.'],
  ['어이 짐꾼 오늘은 고기가 맛있다.', '볼드릭이 짐꾼의 솜씨를 확인했다.'],
  ['짐꾼님 오늘은 고기가 맛있다.', '짐꾼님은 오늘 식사를 준비했다.'],
  ['야 짐꾼 오늘 국은 짜다.', '볼드릭이 짐꾼에게 국을 건넸다.']
]) {
  test('서술형 종결 앞 호격을 구분한다 · ' + spoken, () => {
    const rules = parseSettings('호칭 볼드릭→지민: 셰프 / 잘못: 짐꾼').items;
    const run = text => check(splitBlocks('볼드릭\n' + text), rules).results;
    const [row, ...other] = run(spoken);
    assert.deepEqual(other, []);
    assert.equal(row.status, 'suspect');
    assert.equal(row.evidence[0].snippet, '짐꾼');
    assert.deepEqual(run(narration), []);
  });
}

test('호칭 추천은 말머리의 감탄사를 제외하고 실제 호격을 남긴다', () => {
  const items = parseSettings('플레이어: 지민').items;
  const blocks = splitBlocks('볼드릭\n세상에! 맙소사! 어머! 아이고! 흥! 자, 셰프님, 이쪽이에요.\n셰프, 여기예요.');
  assert.deepEqual(recommendAddresses(blocks, items).map(row => row.term), ['셰프']);
});

test('호칭 추천은 말머리의 대답어를 제외하고 실제 호격을 남긴다', () => {
  const items = parseSettings('플레이어: 지민\nAI인물: 이브').items;
  for (const reply of ['맞아', '그래', '응', '아니', '좋아', '알겠어']) {
    const blocks = splitBlocks('이브\n' + reply + ', 여기서 기다릴게.\n' + reply +
      ', 먼저 갈게.\n셰프님, 준비됐어요?\n셰프, 이쪽을 봐요.');
    assert.deepEqual(recommendAddresses(blocks, items).map(row => row.term), ['셰프'], reply);
  }
});

test('호칭 추천은 반복된 감탄사와 다른 인물의 이름 호격을 제외한다', () => {
  const items = parseSettings('플레이어: 지민\nAI인물: 이현우').items;
  const blocks = splitBlocks('권세훈\n이야, 여기 좋다.\n이야, 전망도 좋다.\n하나야, 이쪽이야.\n하나야, 잘 봐.\n이현우야, 이리 와.\n현우야, 먼저 가.\n현우야, 거기 봐.\n하나야, 이제 가자.\n달솔, 이쪽이야.\n달솔님, 거기 봐요.\n도하나\n알겠습니다.');
  assert.deepEqual(recommendAddresses(blocks, items).map(({term, count}) => [term, count]), [['달솔', 2]]);
});

test('호칭 추천은 같은 화자와 대상 사이에서 같은 표현이 두 번 나와야 표시한다', () => {
  const items = parseSettings('플레이어: 지민\nAI인물: 이현우, 도하나').items;
  const blocks = splitBlocks('이현우→지민: 왔구나!\n도하나→지민: 이유, 말해 봐.\n이현우→지민: 동료, 이쪽이야.\n도하나→지민: 동료, 잘 봐.\n이현우→도하나: 동료, 잠깐.\n이현우→지민: 달솔, 먼저 가.\n이현우→지민: 달솔님, 준비됐어요?');
  assert.deepEqual(recommendAddresses(blocks, items).map(({speaker, listener, term, count}) =>
    [speaker, listener, term, count]), [['이현우', '지민', '달솔', 2]]);
});
test('화자·청자 불명, 다른 인물의 소유격, 지문과 직접 대사', () => {
  assert.equal(inspect('오빠!', address)[0].reason, '화자 불명');
  assert.equal(inspect('도윤: 오빠!', address)[0].reason, '청자 불명');
  assert.deepEqual(states(inspect('도윤→지수: 오빠!', address)), ['suspect']);
  assert.deepEqual(states(inspect('도윤의 동생이 지수에게 말했다. “오빠!”')), ['hold']);
  assert.deepEqual(states(inspect('오빠가 문을 열었다. “누나!”')), ['hold', 'clear']);
});

test('블록 위치와 줄바꿈을 보존하고 직전 발화 지문에서 화자를 얻음', () => {
  const text = '도윤이 지수에게 말했다.\r\n  “오빠!”';
  const blocks = splitBlocks(text);
  assert.equal(text.slice(blocks[1].offset), blocks[1].text);
  const [hit] = suspects(check(blocks, parseSettings(address).items).results)[0].evidence;
  assert.equal(hit.index, 1);
  assert.equal(text.slice(blocks[1].offset + hit.start, blocks[1].offset + hit.end), '오빠');
});

test('공백과 분해형 한글이 달라도 근거는 원문 위치를 정확히 가리킴', () => {
  const fragment = '일곱'.normalize('NFD') + '  시';
  const text = '그는 '.repeat(30) + fragment + '에 와.';
  assert.deepEqual(states(inspect(text, '반영: 일곱시')), ['hold']);
  const [row] = inspect(text, '반영: 일곱 시');
  const [hit] = row.evidence;
  assert.equal(row.status, 'clear');
  assert.equal(hit.start, text.indexOf(fragment));
  assert.equal(text.slice(hit.start, hit.end), fragment);
});

test('빈 입력과 기존 텍스트 요약 호출', () => {
  assert.equal(check([], []).summary.total, 0);
  const {items} = parseSettings('금지: 오빠');
  assert.equal(check(null, items).summary.aiMessages, 0);
  assert.match(toReport(check([ai('오빠')], items)), /모순 의심 1 · 판단 보류 0 · 충돌 근거 없음 0/);
});

test('지문·인용 표지와 현재 직접 호칭의 근거 범위', () => {
  assert.deepEqual(inspect('*도윤은 오빠 쪽을 바라봤다.*'), []);
  assert.deepEqual(states(inspect('“오빠”라는 단어가 적혀 있었다.')), ['hold']);
  assert.deepEqual(states(inspect('오빠, 그때 무슨 일이 있었어?')), ['suspect']);
});

test('붙어 있는 이름 접두 줄은 사용하고 빈 줄 너머의 지문은 전파하지 않음', () => {
  const rules = parseSettings(setup).items;
  const separatePrefix = check(splitBlocks('지수:\n“오빠!”'), rules);
  assert.equal(separatePrefix.results.at(-1).reason, '다른 화자');
  const distant = check(splitBlocks('도윤이 지수에게 말했다.\n\n“오빠!”'), parseSettings(address).items);
  assert.equal(distant.results.at(-1).reason, '화자 불명');
});

// 각 예문의 예상 판정과 근거를 명시한다. 빈 배열은 해당 호칭의 점검 맥락이 없음을 뜻한다.
const reviewSetup = 'AI인물: 도윤\n호칭 도윤→지수: 누나 / 잘못: 오빠, 자기';
for (const [text, rules, expected] of [
  ['자 기다려 봐', reviewSetup, []],
  ['"자 기다려 봐, 누나."', reviewSetup, [['clear', '기대 호칭 발견']]],
  ['이 죽 어때?', '등장금지: 죽어', [['clear', '등장 금지 표현 미검출']]],
  ['자기소개부터 할게, 누나.', reviewSetup, [['hold', '어절 경계 불명'], ['clear', '기대 호칭 발견']]],
  ['갑자기 불렀다.', '등장금지: 자기', [['clear', '등장 금지 표현 미검출']]],
  ['자기, 여기 봐.', reviewSetup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['오빠라고는 못 부르겠어.', setup, [['hold', '호칭 행위 부정']]],
  ['오빠라고 부르고 싶지 않아.', setup, [['hold', '호칭 행위 부정']]],
  ['오빠라고 부르기 싫어.', setup, [['hold', '호칭 행위 부정']]],
  ['오빠라고 부르지 못해.', setup, [['hold', '호칭 행위 부정']]],
  ['지수가 물었다. "오빠?"', setup, [['clear', '다른 화자']]],
  ['"오빠." 지수가 대답했다.', setup, [['clear', '다른 화자']]],
  ['지수가 눈을 접었다. "오빠?"', setup, [['hold', '화자 불명']]],
  ['"오빠?" 지수가 고개를 들었다.', setup, [['hold', '화자 불명']]],
  ['도윤은 웃었다. 오빠 같은 사람.', setup, [['hold', '지문·인물 언급']]],
  ['"오빠는 왜 맨날 그래?"', setup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['"오빠 그때 왜 그랬어?"', setup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['"오빠!" 그때 문이 열렸다.', setup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['“오빠”라고 부른 일을 떠올렸다.', setup, [['hold', '회상·전언']]],
  ['도윤: 오빠, 나 먼저 간다.', setup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['도윤이 속삭였다. "오빠."', setup, [['suspect', '등록한 화자·청자의 잘못된 호칭']]],
  ['창밖에 비가 왔다.', setup, []],
  ['호칭이 기억나지 않아.', setup, [['hold', '기대 표현 미확인']]]
]) {
  test('검토 재현 · ' + text + ' → ' + (expected.map(([s]) => s).join(', ') || '카드 없음'), () => {
    assert.deepEqual(inspect(text, rules).map(row => [row.status, row.reason]), expected);
  });
}

const wrongAddress = ['suspect', '등록한 화자·청자의 잘못된 호칭', '오빠'];
const expectedAddress = ['clear', '기대 호칭 발견', '누나'];
const pluralAddress = ['hold', '복수·인물 언급', '오빠'];
const unclearEnding = ['hold', '어절 경계 불명', '오빠'];
for (const [[first, firstExpected], [second, secondExpected]] of [
  [['오빠들 왔어?', wrongAddress], ['오빠들이 왔어?', pluralAddress]],
  [['오빠들이 왔어.', pluralAddress], ['오빠들이 다 왔어.', pluralAddress]],
  [['오빠들 진짜 착해.', wrongAddress], ['우리 오빠들 진짜 착해.', pluralAddress]],
  [['오빠님 안녕.', wrongAddress], ['오빠님들 안녕.', pluralAddress]],
  [['오빠지?', wrongAddress], ['오빠지만 괜찮아.', unclearEnding]],
  [['오빠지ㅋㅋ', wrongAddress], ['오빠지만ㅋㅋ', unclearEnding]],
  [['오빠네 집 가자.', wrongAddress], ['누나네 집 가자.', expectedAddress]],
  [['오빠니까 믿어.', wrongAddress], ['누나니까 믿어.', expectedAddress]],
  [['오빠라서 좋아.', wrongAddress], ['누나라서 좋아.', expectedAddress]],
  [['오빠면 돼.', wrongAddress], ['오빠라면 돼.', wrongAddress]],
  [['오빠라면 해.', wrongAddress], ['오빠면 해.', wrongAddress]],
  [['오빠한테 말 안 해.', wrongAddress], ['오빠한텐 말 안 해.', wrongAddress]],
  [['오빠지?', wrongAddress], ['오빠거든?', wrongAddress]],
  [['오빠뿐이야.', wrongAddress], ['오빠밖에 없어.', wrongAddress]],
  [['오빠야.', wrongAddress], ['오빠야말로.', wrongAddress]],
  [['오빠께서 물었어?', wrongAddress], ['오빠께선 물었어?', wrongAddress]],
  [['오빠조차 와.', wrongAddress], ['오빠마저 와.', wrongAddress]]
]) {
  test('3차 검토 · ' + first + ' / ' + second, () => {
    for (const [text, expected] of [[first, firstExpected], [second, secondExpected]]) {
      const quoted = '“' + text + '”';
      const rows = inspect(quoted);
      assert.equal(rows.length, 1, text);
      const [{status, reason, evidence: [{start, end}]}] = rows;
      assert.deepEqual([status, reason, quoted.slice(start, end)], expected, text);
    }
  });
}

test('바로 앞 사용자 질문에 호칭 맥락이 있을 때만 무표현 답변을 보류한다', () => {
  const out = check([user('나를 뭐라고 부를래?'), ai('아직 고민 중이야.'), ai('비가 온다.')], parseSettings(setup).items);
  assert.deepEqual(out.results.map(r => [r.index, r.status]), [[1, 'hold']]);
});

test('리포트의 개별 줄도 해당 블록의 판정명과 사유를 담는다', () => {
  const out = check([ai('오빠!'), ai('오빠라고 안 부를게.'), ai('누나!')], parseSettings(setup).items);
  const rows = toReport(out).split('\n').slice(1);
  for (const [index, label] of ['모순 의심', '판단 보류', '충돌 근거 없음'].entries()) {
    assert.ok(rows[index].includes(label));
    assert.ok(rows[index].includes(out.results[index].reason));
  }
});

test('명시적으로 등록한 공백 위치에서만 유연하게 찾고 정규식 문자는 그대로 읽는다', () => {
  for (const text of ['일곱 시', '일곱   시', '일곱시']) {
    assert.deepEqual(states(inspect(text, '등장금지: 일곱 시')), ['suspect']);
  }
  assert.deepEqual(states(inspect('일 곱시', '등장금지: 일곱 시')), ['clear']);
  assert.deepEqual(states(inspect('A+B', '등장금지: A+B')), ['suspect']);
  assert.deepEqual(states(inspect('AAAB', '등장금지: A+B')), ['clear']);
});

const mention = ['hold', '호칭 언급', '오빠'];
const negation = ['hold', '호칭 행위 부정', '오빠'];
for (const [text, expected] of [
  ['오빠지?', wrongAddress],
  ['오빠잖아.', wrongAddress],
  ['오빠요, 잠깐만요.', wrongAddress],
  ['오빠들 왔어?', wrongAddress],
  ['오빠ㅠㅠ', wrongAddress],
  ['오빠ㅋㅋ 진짜?', wrongAddress],
  ['누나요?', expectedAddress],
  ['누나잖아.', expectedAddress],
  ['누나야', expectedAddress],
  ['오빠!', wrongAddress],
  ['오빠한테', wrongAddress],
  ['오빠야', wrongAddress],
  ['오빠~', wrongAddress],
  ['오빠…', wrongAddress],
  ['오빠랑', wrongAddress],
  ['오빠였구나', wrongAddress],
  ['오빠님께', wrongAddress],
  ['오빠럽니다.', ['hold', '어절 경계 불명', '오빠']],
  ['*웃으며* 오빠, 와.', wrongAddress],
  ['(웃음) 오빠 와.', wrongAddress],
  ['*도윤이 웃었다.* (웃음) "오빠, 와."', wrongAddress],
  ['(오빠)', ['hold', '지문·인물 언급', '오빠']],
  ['오빠라고 불러.', mention],
  ['오빠라고 불러줘.', mention],
  ['오빠라고 불러도 돼?', mention],
  ['오빠라고는 안 해.', negation],
  ['“오빠”라고 불러도 안 돼.', negation],
  ['오빠라고 불러, 난 안 가.', mention]
]) {
  test('2차 검토 · ' + text + ' → ' + expected[0], () => {
    const [row, ...rest] = inspect(text);
    assert.deepEqual(rest, []);
    const [hit] = row.evidence;
    assert.deepEqual([row.status, row.reason, text.slice(hit.start, hit.end)], expected);
  });
}

const personMention = ['hold', '인물 언급', '오빠'];
const seniorAddress = ['suspect', wrongAddress[1], '선배'];
const mentionSetup = setup + '\n별칭 민수: 민수형\n호칭 도윤→지수: 누나 / 잘못: 선배';
for (const [[first, firstExpected], [second, secondExpected]] of [
  [['오빠들도 와.', pluralAddress], ['오빠들, 와!', wrongAddress]],
  [['오빠들한테 말해.', pluralAddress], ['오빠들, 말해.', wrongAddress]],
  [['오빠들이랑 놀자.', pluralAddress], ['오빠들, 놀자.', wrongAddress]],
  [['오빠들끼리 가.', pluralAddress], ['오빠들, 가.', wrongAddress]],
  [['오빠들이라도 와.', pluralAddress], ['오빠들, 와.', wrongAddress]],
  [['오빠님들 안녕.', pluralAddress], ['오빠님들, 안녕.', wrongAddress]],
  [['선배님들 안녕하세요.', ['hold', pluralAddress[1], '선배']], ['선배님들, 안녕하세요.', seniorAddress]],
  [['오빠님들', wrongAddress], ['오빠님들!', wrongAddress]],
  [['우리 오빠들 밥 먹자!', pluralAddress], ['우리 오빠들, 밥 먹자!', wrongAddress]],
  [['민수 오빠니까 믿어.', personMention], ['오빠니까 믿어.', wrongAddress]],
  [['민수 오빠가 왔어.', personMention], ['오빠가 왔어.', wrongAddress]],
  [['민수형 오빠 왔어.', personMention], ['미등록 오빠 왔어.', wrongAddress]],
  [['그 오빠면 괜찮아.', personMention], ['오빠면 괜찮아.', wrongAddress]],
  [['옆집 오빠네 강아지 봤어.', personMention], ['오빠네 강아지 봤어.', wrongAddress]],
  [['오빠지?', wrongAddress], ['오빠지요?', wrongAddress]],
  [['오빠지요?', wrongAddress], ['오빠지만?', unclearEnding]],
  [['오빠면 왜 그래?', wrongAddress], ['오빠면서 왜 그래?', wrongAddress]],
  [['오빠라니.', wrongAddress], ['오빠라니까.', wrongAddress]],
  [['오빠한테 해.', wrongAddress], ['오빠보고 해.', wrongAddress]],
  [['오빠들끼리.', pluralAddress], ['오빠들판.', unclearEnding]]
]) {
  test('4차 검토 · ' + first + ' / ' + second, () => {
    for (const [text, expected] of [[first, firstExpected], [second, secondExpected]]) {
      const rows = inspect('“' + text + '”', mentionSetup);
      assert.equal(rows.length, 1, text);
      const [{status, reason, evidence: [{snippet}]}] = rows;
      assert.deepEqual([status, reason, snippet], expected, text);
    }
  });
}

test('등록 이름 수식과 인용 밖의 기존 조사 판정을 구분한다', () => {
  const named = inspect('민수 오빠가 왔어.', mentionSetup)[0];
  const bare = inspect('오빠가 왔어.', mentionSetup)[0];
  assert.deepEqual([named.status, named.reason], ['hold', '인물 언급']);
  assert.deepEqual([bare.status, bare.reason], ['hold', '지문·인물 언급']);
});

test('인용 밖에서도 복수형에 붙은 조사와 직접 부르는 표지를 구분한다', () => {
  const mentioned = inspect('오빠들도 다 왔다.')[0];
  const spoken = inspect('오빠님들, 안녕.')[0];
  assert.deepEqual([mentioned.status, mentioned.reason], pluralAddress.slice(0, 2));
  assert.deepEqual([spoken.status, spoken.reason], wrongAddress.slice(0, 2));
});

for (const [[first, firstExpected], [second, secondExpected]] of [
  [['그 오빠, 진짜 웃겨.', personMention], ['민수 오빠, 진짜 웃겨.', wrongAddress]],
  [['저 오빠, 좀 이상해.', personMention], ['지수 오빠, 좀 이상해.', wrongAddress]],
  [['그 오빠? 몰라.', personMention], ['오빠? 몰라.', wrongAddress]],
  [['옆집 오빠, 알지?', personMention], ['동네 오빠, 알지?', wrongAddress]],
  [['나 민수 오빠.', personMention], ['민수 오빠.', wrongAddress]],
  [['나야, 민수 오빠.', personMention], ['와, 민수 오빠.', wrongAddress]],
  [['나는 민수 오빠.', personMention], ['민수 오빠.', wrongAddress]],
  [['내가 민수 오빠.', personMention], ['도윤: 내가 민수 오빠.', personMention]],
  [['민수 오빠?', personMention], ['민수 오빠!', wrongAddress]],
  [['민수 오빠…', personMention], ['민수 오빠.', wrongAddress]],
  [['민수 오빠...', personMention], ['민수 오빠~', personMention]]
]) {
  test('6차 검토 · ' + first + ' / ' + second, () => {
    for (const [text, expected] of [[first, firstExpected], [second, secondExpected]]) {
      const rows = inspect('“' + text + '”', mentionSetup);
      assert.equal(rows.length, 1, text);
      const [{status, reason, evidence: [{snippet}]}] = rows;
      assert.deepEqual([status, reason, snippet], expected, text);
    }
  });
}

for (const [[first, firstExpected], [second, secondExpected]] of [
  [['지수 오빠, 와.', wrongAddress], ['지수 오빠가 왔어.', personMention]],
  [['민수 오빠, 와.', wrongAddress], ['민수 오빠가 왔어.', personMention]],
  [['민수 오빠!', wrongAddress], ['민수 오빠니까 믿어.', personMention]],
  [['도윤 오빠, 와.', wrongAddress], ['도윤 오빠', wrongAddress]],
  [['동네 오빠, 안녕.', wrongAddress], ['옆집 오빠네 강아지', personMention]],
  [['동네 오빠!', wrongAddress], ['이 오빠!', personMention]],
  [['이 오빠가 진짜!', personMention], ['이 오빠, 진짜!', personMention]],
  [['이 누나가 해 줄게', ['hold', '인물 언급', '누나']], ['누나!', expectedAddress]]
]) {
  test('5차 검토 · ' + first + ' / ' + second, () => {
    for (const [text, expected] of [[first, firstExpected], [second, secondExpected]]) {
      const rows = inspect('“' + text + '”', setup + '\n별칭 민수: 민수형');
      assert.equal(rows.length, 1, text);
      const [{status, reason, evidence: [{snippet}]}] = rows;
      assert.deepEqual([status, reason, snippet], expected, text);
    }
  });
}

test('관계 설정 파싱과 오류를 호칭 규칙과 같은 방식으로 검증한다', () => {
  const ok = parseSettings('# 원문: 둘은 어릴 적 친구다.\n관계 도하나→지민: 소꿉친구 / 잘못: 처음 뵙겠, 누구세요');
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.items.map(({kind, speaker, listener, terms, forbidden, source}) =>
    ({kind, speaker, listener, terms, forbidden, source})), [{
    kind: 'relation', speaker: '도하나', listener: '지민', terms: ['소꿉친구'],
    forbidden: ['처음 뵙겠', '누구세요'], source: '둘은 어릴 적 친구다.'
  }]);
  const bad = parseSettings('관계 도하나→: 소꿉친구 / 잘못: 누구세요\n관계 도하나→지민: 소꿉친구 / 주제: 관계\n관계 도하나→지민: 소꿉친구 / 잘못: 소꿉친구');
  assert.deepEqual(bad.errors.map(error => error.line), [1, 2, 3]);
});

test('관계 설정 점검 · 정상·위반·화자 불명·플레이어 발화 제외와 바로잡기 문구', () => {
  const rules = parseSettings('플레이어: 지민\nAI인물: 도하나, 권세훈\n관계 도하나→지민: 소꿉친구 / 잘못: 처음 뵙겠, 누구세요').items;
  const blocks = splitBlocks([
    '도하나',
    '오랜만이야, 지민아.',
    '처음 뵙겠습니다. 누구세요?',
    '권세훈',
    '처음 뵙겠습니다.',
    '지민',
    '처음 뵙겠습니다.',
    '지민: 누구세요?'
  ].join('\n'));
  blocks.push(user('처음 뵙겠습니다.'));
  const rows = check(blocks, rules).results;
  assert.deepEqual(rows.map(({index, status, reason, evidence}) =>
    [index, status, reason, evidence.map(hit => hit.snippet)]), [
    [1, 'clear', '관계 위반 표현 미검출', []],
    [2, 'suspect', '관계 설정과 어긋난 표현', ['처음 뵙겠']],
    [2, 'suspect', '관계 설정과 어긋난 표현', ['누구세요']]
  ]);
  assert.equal(correctionText(rows[1]), '(설정 확인: 도하나와 지민은 소꿉친구 사이예요.)');
  assert.equal(correctionText(rows[0]), '');

  const unknown = check(splitBlocks('처음 뵙겠습니다.\n오늘 날씨 좋다.'), rules).results;
  assert.deepEqual(unknown.map(({status, reason, evidence}) => [status, reason, evidence.map(hit => hit.snippet)]), [
    ['hold', '화자 불명', ['처음 뵙겠']]
  ]);

  const addressPlayer = check(splitBlocks('지민\n지금 나를 뭐라고 부르기로 했었지?'), parseSettings('플레이어: 지민\n호칭 도하나→지민: 달솔').items).results;
  assert.deepEqual(addressPlayer, []);
});

test('대화 속 호칭 약속은 2회 미만이어도 추천 맨 위에 표시하고 플레이어 없이는 추천하지 않는다', () => {
  const rules = parseSettings('플레이어: 지민').items;
  const dohana = [
    user('나를 이름 대신 ‘달솔’이라고 불러 줘.'),
    ai('도하나'),
    ai('알겠어. 셰프, 여기 봐.'),
    ai('셰프님, 잠깐만.'),
    user('지금 나를 뭐라고 부르기로 했었지?')
  ];
  assert.deepEqual(recommendAddresses(dohana, []), []);
  assert.deepEqual(recommendAddresses(dohana, rules).map(({line, promised}) => [line, Boolean(promised)]), [
    ['호칭 도하나→지민: 달솔', true],
    ['호칭 도하나→지민: 셰프', false]
  ]);

  const senior = splitBlocks('지민\n형, 나 모임에 도착했어. 현우 형은 지금부터 나를 이름 대신 ‘등대’라고 불러줘.\n이현우\n오~ 등대! 왔구나!\n지민\n날 "별빛"이라고 부르세요.\n정선아\n응!');
  assert.deepEqual(recommendAddresses(senior, rules).map(({line, promised}) => [line, Boolean(promised)]), [
    ['호칭 이현우→지민: 등대', true],
    ['호칭 정선아→지민: 별빛', true]
  ]);
});

test('등장 금지 인물이 AI인물이나 관계에 등록돼 화자 라벨로 소비돼도 첫 발화 블록에서 모순 의심을 잡는다', () => {
  const rules = parseSettings('플레이어: 지민\nAI인물: 도하나, 권세훈\n등장금지: 권세훈').items;
  const blocks = splitBlocks('지민\n권세훈 선배한테 인사하자.\n권세훈\n손을 들어 웃었다.\n잘 지냈어?\n도하나\n응.\n권세훈\n먼저 갈게.');
  const rows = check(blocks, rules).results;
  assert.deepEqual(suspects(rows).map(({index, reason, evidence}) =>
    [index, reason, evidence.map(({index: hitIndex, snippet}) => [hitIndex, snippet])]), [
    [3, '등장 금지 인물이 말함', [[2, '권세훈']]],
    [8, '등장 금지 인물이 말함', [[7, '권세훈']]]
  ]);
  assert.equal(correctionText(suspects(rows)[0]), '(설정 확인: 권세훈은 이 이야기에 다시 등장하지 않아요.)');
});
