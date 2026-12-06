import test from 'node:test';
import assert from 'node:assert/strict';
import {splitBlocks} from './checker.js';
import {restoreWorkspace, reviseBlocks, snapshot} from './draft.js';

const room = 'zeta-ai.io/rooms/alpha';
const plot = 'name:테스트';
function edited() {
  const excerpt = '내가 쓴 질문\n오빠!';
  const blocks = splitBlocks(excerpt);
  blocks[0].role = 'user';
  Object.assign(blocks[1], {speaker: '도윤', listener: '지수'});
  return snapshot({room, plot, excerpt, blocks, settingsDraft: '# 쓰는 중', settingsBase: '# 출발 저장본',
    inspected: true, captureId: 'old'});
}

test('같은 탭·방에서 임시 설정, 붙여넣은 원문, 내 말과 재지정 인물을 복원', () => {
  const saved = edited();
  const recovered = restoreWorkspace(room, plot, saved, {room, id: 'old', text: '처음 우클릭'});
  assert.equal(recovered.settingsDraft, saved.settingsDraft);
  assert.equal(recovered.settingsBase, '# 출발 저장본');
  assert.equal(recovered.excerpt, saved.excerpt);
  assert.equal(recovered.blocks[0].role, 'user');
  assert.equal(recovered.blocks[1].speaker, '도윤');
  assert.equal(recovered.blocks[1].listener, '지수');
  assert.equal(recovered.inspected, true);
});

test('같은 문장을 다시 우클릭해도 새 선택이면 기본 역할로 열고 설정 초안은 보존', () => {
  const saved = edited();
  const recovered = restoreWorkspace(room, plot, saved, {room, id: 'new', text: saved.excerpt});
  assert.equal(recovered.blocks[0].role, 'ai');
  assert.equal(recovered.blocks[1].speaker, undefined);
  assert.equal(recovered.settingsDraft, saved.settingsDraft);
  assert.equal(recovered.inspected, false);
});

test('다른 방의 초안과 선택문은 격리하고, 같은 방의 다른 플롯에 인물 재지정을 넘기지 않는다', () => {
  const saved = edited();
  const other = restoreWorkspace('다른 방', plot, saved, {room, id: 'new', text: saved.excerpt});
  assert.equal(other.excerpt, '');
  assert.equal(other.settingsDraft, null);
  assert.equal(other.settingsBase, null);
  const changed = restoreWorkspace(room, 'name:다른 플롯', saved, null);
  assert.equal(changed.settingsDraft, null);
  assert.equal(changed.settingsBase, null);
  assert.equal(changed.blocks[1].speaker, undefined);
});

test('선택 지우기와 빈 문자열로 편집한 설정 초안은 다시 열어도 빈 값 유지', () => {
  const saved = {...edited(), settingsDraft: '', excerpt: '', assignments: [], inspected: false};
  const recovered = restoreWorkspace(room, plot, saved, null);
  assert.equal(recovered.settingsDraft, '');
  assert.equal(recovered.excerpt, '');
  assert.deepEqual(recovered.blocks, []);
});

test('앞 줄 삽입 후에도 기존 역할과 인물 지정을 유지하고 위치를 다시 계산한다', () => {
  const saved = edited();
  const before = restoreWorkspace(room, plot, saved, null).blocks;
  const excerpt = '새 줄\n' + saved.excerpt;
  const [first, question, answer] = reviseBlocks(excerpt, before);
  assert.equal(first.role, 'ai');
  assert.equal(question.role, 'user');
  assert.deepEqual([answer.speaker, answer.listener], ['도윤', '지수']);
  assert.equal(excerpt.slice(answer.offset), '오빠!');
});
