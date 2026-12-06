import {splitBlocks} from './checker.js';

// 텍스트는 한 번만 저장하고 위치는 복원할 때 원문에서 다시 계산한다.
export function snapshot({room, plot, settingsDraft, settingsBase = null, excerpt, blocks, inspected, captureId}) {
  const assignments = blocks.map(({role, speaker = '', listener = ''}) => ({role, speaker, listener}));
  return {room, plot, settingsDraft, settingsBase, excerpt, assignments, inspected, captureId};
}

export function reviseBlocks(text, previous) {
  const byText = new Map();
  for (const block of previous) {
    if (!byText.has(block.text)) byText.set(block.text, []);
    byText.get(block.text).push(block);
  }
  const seen = new Map();
  return splitBlocks(text).map(block => {
    const occurrence = seen.get(block.text) ?? 0;
    seen.set(block.text, occurrence + 1);
    const old = byText.get(block.text)?.[occurrence];
    return old ? {...block, role: old.role, speaker: old.speaker, listener: old.listener} : block;
  });
}

export function restoreWorkspace(room, plot, saved, pending) {
  const draft = saved?.room === room ? saved : null;
  const samePlot = draft?.plot === plot;
  const selection = pending?.room === room ? pending : null;
  const captureId = selection ? selection.id ?? 'legacy' : null;
  const fresh = selection && captureId !== draft?.captureId;
  const excerpt = fresh ? selection.text : draft?.excerpt ?? '';
  const blocks = splitBlocks(excerpt);
  if (!fresh && draft) {
    blocks.forEach((block, i) => {
      const previous = draft.assignments?.[i];
      if (!previous) return;
      block.role = previous.role === 'user' ? 'user' : 'ai';
      if (samePlot) {
        block.speaker = previous.speaker;
        block.listener = previous.listener;
      }
    });
  }
  return {excerpt, blocks, captureId, settingsDraft: samePlot ? draft.settingsDraft : null,
    settingsBase: samePlot ? draft.settingsBase ?? null : null,
    inspected: Boolean(samePlot && draft.inspected && !fresh)};
}
