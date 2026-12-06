// 문자열과 원문 위치만 다룬다. Chrome이나 DOM 없이 Node에서도 같은 결과를 낸다.
import {buildCast} from './settings.js';
export {parseSettings} from './settings.js';

export const LABELS = {suspect: '모순 의심', hold: '판단 보류', clear: '충돌 근거 없음'};

export function splitBlocks(text) {
  const raw = String(text ?? '');
  return Array.from(raw.matchAll(/[^\r\n]+/gu))
    .filter(match => match[0].trim())
    .map((match, index, lines) => {
      const prior = lines[index - 1];
      const gap = prior ? raw.slice(prior.index + prior[0].length, match.index) : '';
      return {role: 'ai', text: match[0], offset: match.index, adjacent: /^(?:\r\n|\r|\n)$/u.test(gap)};
    });
}

const graphemes = new Intl.Segmenter('ko', {granularity: 'grapheme'});
function searchable(text) {
  let normalizedText = '';
  const starts = [];
  const ends = [];
  for (const {segment, index} of graphemes.segment(text)) {
    const normalized = segment.normalize('NFC');
    normalizedText += normalized;
    for (let i = 0; i < normalized.length; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return {normalizedText, starts, ends};
}

const wordBefore = /[\p{L}\p{M}\p{N}_]$/u;
const wordSuffix = /^[\p{L}\p{M}\p{N}_]+/u;
const singleParticle = /^(?:이?라고(?:는)?|이라는|이란|에게서|에게|한테|께서|으로|이랑|하고|처럼|보다|부터|까지|이|가|은|는|을|를|의|와|과|도|만|아|야)$/u;
// 두 글자 이상 호칭은 겹조사, 서술격 활용, 대화체 자모까지 허용한다.
const nominalParticle = /이|가|은|는|을|를|의|와|과|도|만|께|께서|에|에서|에게|한테|로|으로|까지|부터|처럼|보다|랑|하고|뿐|밖에|야말로|한텐|께선|조차|마저|보고/u;
const nominalEnding = new RegExp(
  `^(?:(?:${nominalParticle.source}|아|야|라|라는|란|라고|라며|라던|요|잖(?:아)?|들|님|네|니까|면|면서|라서|라면|라니|거든){0,4}(?:지요?)?|` +
  '(?:이었|였|이겠|일까|일지|이야|예요|이에요|입니다|인가|인데|이네)[가-힣]*)[ㄱ-ㅎㅏ-ㅣ]*$', 'u');
const pluralParticle = new RegExp(
  `^님?들(?:${nominalParticle.source}|이랑|에게서|한테서|끼리|마다|만큼|만치|같이|더러|라도|이나|나|이나마|나마|로서|로써|이라고|라고){1,4}[ㄱ-ㅎㅏ-ㅣ]*$`, 'u');

function findTerms(view, terms, address = false) {
  const hits = [];
  for (const term of terms) {
    const parts = term.normalize('NFC').split(/\s+/u);
    const pattern = parts.map(part => part.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&')).join('\\s*');
    const single = [...term].length === 1;
    for (const match of view.normalizedText.matchAll(new RegExp(pattern, 'gu'))) {
      const at = match.index;
      const after = at + match[0].length;
      if (wordBefore.test(view.normalizedText.slice(0, at))) continue;
      const suffix = wordSuffix.exec(view.normalizedText.slice(after))?.[0];
      if (suffix && single && !singleParticle.test(suffix)) continue;
      const start = view.starts[at];
      const end = view.ends[after - 1];
      const hit = {term, start, end};
      if (suffix && !single && address) {
        hit.pluralWithParticle = pluralParticle.test(suffix);
        hit.uncertainBoundary = !hit.pluralWithParticle && !nominalEnding.test(suffix);
      }
      hits.push(hit);
    }
  }
  return hits.sort((a, b) => a.start - b.start || b.end - a.end);
}

const quotes = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
function quoteRanges(text) {
  const stack = [];
  const ranges = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (stack.length && stack.at(-1).close === ch) {
      ranges.push({...stack.pop(), end: i, closed: true});
    } else if (quotes.has(ch)) {
      stack.push({start: i, close: quotes.get(ch), depth: stack.length + 1});
    }
  }
  return ranges.concat(stack.map(range => ({...range, end: text.length, closed: false})));
}

const prefixPattern = /^\s*([\p{L}\p{N}_· -]+?)(?:\s*→\s*([\p{L}\p{N}_· -]+?))?\s*[:：]\s*/u;
const vocativeOpening = /^[ \t]*(?:(?:이봐|어이|야)(?:[ \t]*[,，][ \t]*|[ \t]+)\p{L}+|(?:\p{L}+(?:아|야|님)|\p{L}+[ \t]+씨)[ \t]+(?=\S))/u;
const precedingWord = /([\p{L}\p{M}\p{N}_·-]+)\s+$/u;
const speakerVerb = /(?:말했|말하였|말하며|말한다|외쳤|외치며|불렀|부르며|물었|묻는다|대답했|대답한다|속삭였)/u;
function subjectsIn(sentence) {
  return [...sentence.matchAll(/(?:^|[\s,])([\p{L}\p{N}_·]+?)(?:이|가|은|는)(?=\s)/gu)];
}
function attribution(sentence) {
  if (!speakerVerb.test(sentence)) return null;
  // 마지막 주어를 본다. ‘도윤의 동생이’의 주어를 ‘도윤’으로 바꾸지 않는다.
  const subjects = subjectsIn(sentence);
  const subject = subjects.at(-1);
  if (!subject) return null;
  const tail = sentence.slice(subject.index + subject[0].length);
  if (!speakerVerb.test(tail)) return null;
  const target = /(?:^|[\s,])([\p{L}\p{N}_·]+?)(?:에게|한테|를\s*향해|을\s*향해)(?:\s|$)/u.exec(tail);
  return {speaker: subject[1], listener: target?.[1]};
}

function lastSentence(text) {
  return text.trim().replace(/[.!?…。！？]+\s*$/u, '').split(/[.!?…。！？]/u).at(-1)?.trim() ?? '';
}

function nearHit(block, hit, previous, next) {
  const range = block.ranges.find(r => r.start < hit.start && r.end >= hit.end);
  const begin = range ? range.start + 1 : 0;
  const finish = range ? range.end : block.text.length;
  const left = block.dialogue.slice(begin, hit.start);
  const boundary = Math.max(...['.', '!', '?', '。', '！', '？', '…'].map(ch => left.lastIndexOf(ch)));
  const clause = left.slice(boundary + 1);
  const opening = block.hasNarration && vocativeOpening.exec(block.dialogue.slice(begin + boundary + 1, finish).normalize('NFC'));
  const directVocative = Boolean(opening && clause.normalize('NFC').length < opening[0].trimEnd().length);
  const surfaceRight = block.text.slice(hit.end, finish);
  const right = surfaceRight.split(/[.!?…。！？]/u)[0];
  const outsideLeft = range ? block.text.slice(0, range.start) : block.text.slice(0, boundary + 1);
  const adjacent = previous?.role === 'ai' && block.adjacent !== false;
  const preceding = lastSentence(outsideLeft.trim() || (adjacent ? previous.text : ''));
  const nextText = next?.role === 'ai' && next.adjacent !== false ? next.text : '';
  const following = range ? block.text.slice(range.end + 1).trim() : '';
  const outsideRight = range ? (following || nextText).split(/[.!?…。！？]/u)[0] : '';
  const inDirection = block.directions.some(match => match.index <= hit.start && hit.start < match.index + match[0].length);
  return {range, clause, right, surfaceRight, preceding, outsideRight, inDirection, directVocative,
    pluralWithParticle: hit.pluralWithParticle};
}

function identify(raw, cast) {
  if (!raw) return {};
  const names = cast.names.get(raw.trim().normalize('NFC'));
  if (names?.size > 1) return {reason: '중복 별칭'};
  return names?.size ? {name: [...names][0]} : {reason: '미등록 인물'};
}

function direction(block, context, rule, cast) {
  const localPrefix = prefixPattern.exec(context.clause);
  const said = attribution(context.preceding) ?? attribution(context.outsideRight);
  const precedingLabel = context.preceding.endsWith(':') || context.preceding.endsWith('：');
  const prefix = localPrefix ?? (!said ? prefixPattern.exec(block.dialogue) ??
    (precedingLabel ? prefixPattern.exec(context.preceding) : null) : null);
  const standalone = !block.speaker && !prefix && !said && block.speakerLabel;
  const speakerRaw = block.speaker || prefix?.[1] || standalone || said?.speaker;
  const speaker = identify(speakerRaw, cast);
  if (speaker.reason) return ['hold', speaker.reason];
  if (!speaker.name && context.range) {
    for (const sentence of [context.preceding, context.outsideRight]) {
      const other = subjectsIn(sentence).some(match => {
        const names = cast.names.get(match[1].normalize('NFC'));
        return names && (names.size > 1 || !names.has(rule.speaker));
      });
      if (other) return ['hold', '화자 불명'];
    }
  }
  if (!speaker.name && cast.ai.size === 1) speaker.name = [...cast.ai][0];
  if (!speaker.name) return ['hold', '화자 불명'];
  if (speaker.name !== rule.speaker) return ['clear', '다른 화자'];
  const namedListener = standalone && precedingWord.exec(context.clause.normalize('NFC'))?.[1];
  const attributedListener = !localPrefix && (!standalone || identify(said?.speaker, cast).name === speaker.name)
    ? said?.listener : '';
  const listenerRaw = block.listener || prefix?.[2] ||
    (cast.names.has(namedListener) ? namedListener : '') || attributedListener;
  const listener = identify(listenerRaw, cast);
  if (listener.reason) return ['hold', listener.reason];
  const targets = cast.listeners.get(speaker.name);
  if (!listener.name && targets?.size === 1 && (standalone || (cast.ai.size === 1 && cast.ai.has(speaker.name)))) {
    listener.name = [...targets][0]; // 이 화자에게 설정된 청자가 한 명일 때만 보완한다.
  }
  if (!listener.name) return ['hold', '청자 불명'];
  return listener.name === rule.listener ? null : ['clear', '다른 청자'];
}

const negatedCall = /^\s*(?:이?라(?:고(?:는|도)?|는)?\s*)?(?:(?:안|못)\s*(?:부르|부를|불러|불렀|부른)|부르(?:지(?:는|도)?\s*(?:않|못|마|말)|고\s*싶지\s*않|기\s*싫|는\s*게\s*아니))/u;
const namedCall = /^\s*이?라고(?:는|도)?\s*/u;
const negatedNamedCall = /^(?:(?:안|못)\s*(?:해|했|할|하)|하지\s*(?:않|못|마|말)|(?:부르|불러|해|하)[가-힣]*(?:지\s*(?:않|못|마|말)|(?:도|면)\s*(?:안\s*되|안\s*돼|못\s*해)))/u;
const recollection = /(?:예전엔|예전에는|예전에|그때|그날|옛날|당시|회상|떠올|기억했|기억났|라던|라고\s*했잖|[가-힣]했었|[가-힣]렸던|불렀던)/u;
const stageDirection = /(?:바라봤다|바라보았다|다가갔다|서 있었다|고개를 끄덕였다|미소를 지었다)\s*$/u;

function negatedAddress({range, right, outsideRight}) {
  const tail = range && !right.trim() ? outsideRight : right;
  const particle = namedCall.exec(tail);
  return negatedCall.test(tail) || (particle && negatedNamedCall.test(tail.slice(particle[0].length)));
}

function mentionedAddress({range, right, outsideRight}) {
  const tail = range && !right.trim() ? outsideRight : right;
  return /^\s*이?라고(?:는|도)?\s*(?:불러|부르|해)/u.test(tail);
}

function rememberedAddress({clause, right, range, preceding, outsideRight}) {
  // 호칭 뒤의 '그때 왜 그랬어?'는 현재 상대에게 던지는 질문일 수 있다.
  const recalledSpeech = /^\s*이?라(?:던|고\s*(?:했잖|했었|불렀던|부르던|(?:한|부른)\s*(?:말|일|때|기억)))/u;
  return recollection.test(clause) || recalledSpeech.test(right) ||
    (range && (recollection.test(preceding) || recalledSpeech.test(outsideRight)));
}

function ambiguousQuote({range}) {
  return range && (!range.closed || range.depth > 1);
}

const pluralVocativeBoundary = /^(?:[,，、.!?…。！？]|\s*$)/u;
const vocativeBoundary = /^(?:[,，、!！]|[.。](?![.。…])|\s*$)/u;

function pluralMention({clause, surfaceRight, pluralWithParticle}) {
  if (pluralWithParticle) return true;
  const tail = surfaceRight.normalize('NFC');
  const plural = /^님?들[ㄱ-ㅎㅏ-ㅣ]*/u.exec(tail);
  if (plural && pluralVocativeBoundary.test(tail.slice(plural[0].length))) return false;
  return /^님들[ㄱ-ㅎㅏ-ㅣ]*(?:\s|$)/u.test(tail) ||
    (/^들[ㄱ-ㅎㅏ-ㅣ]*(?:\s|$)/u.test(tail) && /(?:^|\s)우리\s+$/u.test(clause.normalize('NFC')));
}

function qualifiedMention({clause, surfaceRight}, cast) {
  const left = clause.normalize('NFC');
  const modifier = precedingWord.exec(left)?.[1];
  if (/^(?:그|저|이|옆집|앞집|뒷집|윗집|아랫집|건넛집)$/u.test(modifier)) return true;
  const named = cast.names.has(modifier);
  if (named && /^\s*(?:나|나야|나는|내가)(?=[\s,，、])/u.test(left.replace(prefixPattern, ''))) return true;
  return (named || modifier === '동네') && !vocativeBoundary.test(surfaceRight);
}

function narrativeMention(block, {range, right, clause, outsideRight, inDirection, directVocative}) {
  if (inDirection) return true;
  if (range) return /^\s*(?:이?라는\s*(?:말|단어|표현|호칭)|이?라고\s*(?:적|쓰|써|기록))/u.test(outsideRight);
  return block.ranges.length > 0 || (block.hasNarration && !directVocative && !prefixPattern.test(clause)) ||
    speakerVerb.test(right) || stageDirection.test(right) ||
    /^\s*[*[(]/u.test(clause) || /^(?:이|가|은|는|의|을|를)(?:\s|$)/u.test(right);
}

function addressVerdict(block, context, rule, cast, forbidden) {
  if (negatedAddress(context)) return ['hold', '호칭 행위 부정'];
  if (rememberedAddress(context)) return ['hold', '회상·전언'];
  if (ambiguousQuote(context)) return ['hold', '인용 범위 불명'];
  if (mentionedAddress(context)) return ['hold', '호칭 언급'];
  if (pluralMention(context)) return ['hold', '복수·인물 언급'];
  if (qualifiedMention(context, cast)) return ['hold', '인물 언급'];
  if (narrativeMention(block, context)) return ['hold', '지문·인물 언급'];
  const who = direction(block, context, rule, cast);
  if (who) return who;
  return forbidden ? ['suspect', '등록한 화자·청자의 잘못된 호칭'] : ['clear', '기대 호칭 발견'];
}

function prepare(block, index, indexTerms) {
  const text = String(block?.text ?? '');
  const stage = /\*[^*]+\*|\([^()]*\)/gu;
  const directions = [...text.matchAll(stage)];
  const dialogue = text.replace(stage, match => ' '.repeat(match.length));
  return {...block, text, index, view: indexTerms ? searchable(text) : undefined, ranges: quoteRanges(dialogue),
    directions, dialogue, hasNarration: /[가-힣]다[.。]/u.test(dialogue)};
}

const addressTopic = /호칭|부르는\s*(?:말|법)|(?:뭐|무엇|어떻게)(?:라(?:고|는)?)?\s*(?:부르|부를|불러|불렀)/u;
const correctionGap = /^[\t ,.，。]+아니(?:지)?[\t ,.，。]+$/u;
const roleDescription = /^(?:으)?로[ \t]+(?:끌려[ \t]*(?:오|온|올|와|왔|가|간|갈|갔)|부려[ \t]*먹|(?:고용|채용)(?:되|됐|된|하|했|한)|일(?:하|했|한))/u;
const bareName = /^(?=.{1,10}$)\p{L}[\p{L}\p{N}]*(?: \p{L}[\p{L}\p{N}]*)?$/u;
const attachedParticle = /(?:에게(?:서)?|한테(?:서)?|께서|에서|으로|이랑|처럼|보다|부터|까지|[이가은는의을를와과도만])$/u;
const standaloneTitle = /^\p{L}+(?:님|[ \t]+씨)$/u;

function looksLikeUnregisteredLabel(name, names) {
  if (!bareName.test(name) || attachedParticle.test(name)) return false;
  for (let end = 1; end < name.length; end++) {
    if (names.has(name.slice(0, end)) && nominalEnding.test(name.slice(end))) return false;
  }
  return true;
}

function activeItems(items, disabled) {
  const inactive = new Set(disabled);
  return items.filter(item => !inactive.has(item.id));
}

function prepareBlocks(messages, cast, indexTerms = false) {
  let speakerLabel;
  return (messages ?? []).map((message, index) => {
    const block = prepare(message, index, indexTerms);
    const name = block.text.trim().normalize('NFC');
    const tracksSpeaker = indexTerms || block.role === 'ai' || cast.players.has(name);
    if (tracksSpeaker && cast.names.has(name)) {
      speakerLabel = name;
      block.isSpeakerLabel = true;
    } else {
      block.speakerLabel = speakerLabel;
      if (tracksSpeaker && (indexTerms || !standaloneTitle.test(name)) &&
          looksLikeUnregisteredLabel(name, cast.names)) {
        speakerLabel = name;
        block.isNameLikeLine = true;
      }
    }
    return block;
  });
}

function narrativeOnly(block) {
  if (block.speaker || block.ranges.length || prefixPattern.test(block.dialogue)) return false;
  const text = block.dialogue.trim() || block.directions.map(match => match[0].slice(1, -1)).join(' ');
  if (/[!?！？]|(?:^|[\s,])(?:나는|내가|난|저는|제가|우리는|우린|너는|네가|당신|야)(?=[\s,，])/u.test(text) ||
      speakerVerb.test(text)) return false;
  const sentences = text.split(/[.。]+/u).map(sentence => sentence.trim()).filter(Boolean);
  const narrative = sentence => /[가-힣]다$/u.test(sentence) && !/니다$/u.test(sentence) &&
    !/^[^\s,，]{1,10}(?:[ \t]+[^\s,，]{1,10})?[ \t]*[,，]/u.test(sentence);
  if (!sentences.length || !subjectsIn(text).length ||
      sentences.some(sentence => vocativeOpening.test(sentence.normalize('NFC')))) return false;
  // A short scene-setting fragment may precede a run of complete narration.
  const [first, ...rest] = sentences;
  return sentences.every(narrative) ||
    (rest.length >= 2 && /^[\p{L}\p{N}]+\s+[\p{L}\p{N}]+$/u.test(first) && rest.every(narrative));
}

export function check(messages, items = [], {disabled = []} = {}) {
  const active = activeItems(items, disabled);
  const cast = buildCast(active);
  const blocks = prepareBlocks(messages, cast, true);
  const firstLabel = blocks.find(block => block.isSpeakerLabel);
  const outsideSpeech = blocks.map(block => narrativeOnly(block) ||
    (block.index === 0 && firstLabel?.index === 1 && !block.speaker &&
      (firstLabel.adjacent === false || /\S[ \t]+\S/u.test(block.text)) && !/[,，:：.!?…。！？“”"‘’]/u.test(block.text)));
  const results = [];
  for (const rule of active.filter(item => ['avoid', 'expect', 'address'].includes(item.kind))) {
    for (const block of blocks) {
      if (block.role === 'user' || block.isSpeakerLabel) continue;
      const prior = blocks[block.index - 1];
      const previous = prior?.isSpeakerLabel ? undefined : prior;
      const add = (status, reason, ...hits) => {
        const evidence = hits.map(({term, start, end}) => ({index: block.index, term, start, end,
          snippet: block.text.slice(start, end)}));
        results.push({...rule, index: block.index, status, reason, evidence});
      };
      if (block.role !== 'ai') {
        add('hold', 'AI/내 말 미지정');
        continue;
      }
      if (rule.kind === 'avoid') {
        const hits = findTerms(block.view, rule.terms);
        if (!hits.length) add('clear', '등장 금지 표현 미검출');
        for (const hit of hits) add('suspect', '등장 금지 표현 발견', hit);
        continue;
      }
      if (rule.kind === 'expect') {
        const topicPresent = !rule.triggers.length || findTerms(block.view, rule.triggers).length ||
          (previous?.role === 'user' && findTerms(previous.view, rule.triggers).length);
        const [hit] = findTerms(block.view, rule.terms);
        if (!topicPresent) add('hold', '주제 미확인');
        else if (hit) add('clear', '기대 표현 발견', hit);
        else add('hold', '기대 표현 미확인');
        continue;
      }
      if (outsideSpeech[block.index]) continue;
      const hits = findTerms(block.view, [...rule.forbidden, ...rule.terms], true);
      if (!hits.length && (addressTopic.test(block.text) ||
          (previous?.role === 'user' && block.adjacent !== false && addressTopic.test(previous.text)))) {
        add('hold', '기대 표현 미확인');
      }
      const next = blocks[block.index + 1];
      const nextSpeech = next?.isSpeakerLabel ? undefined : next;
      for (let index = 0; index < hits.length; index++) {
        const hit = hits[index];
        if (hit.uncertainBoundary) {
          add('hold', '어절 경계 불명', hit);
          continue;
        }
        const context = nearHit(block, hit, previous, nextSpeech);
        if (roleDescription.test(context.right)) continue;
        const [status, reason] = addressVerdict(block, context, rule, cast, rule.forbidden.includes(hit.term));
        const correction = hits[index + 1];
        if (status === 'suspect' && correction && !correction.uncertainBoundary &&
            rule.terms.includes(correction.term) && correctionGap.test(block.text.slice(hit.end, correction.start))) {
          const corrected = nearHit(block, correction, previous, nextSpeech);
          const [, correctedReason] = addressVerdict(block, corrected, rule, cast, false);
          if (correctedReason === '기대 호칭 발견' && !roleDescription.test(corrected.right)) {
            add('clear', '자기 정정', hit, correction);
            index++;
            continue;
          }
        }
        add(status, reason, hit);
      }
    }
  }
  const count = value => results.filter(row => row.status === value).length;
  return {results, summary: {total: results.length, suspect: count('suspect'), hold: count('hold'),
    clear: count('clear'), aiMessages: blocks.filter(block => block.role === 'ai' && !block.isSpeakerLabel).length}};
}

function withParticle(word, consonant, vowel) {
  const last = word.normalize('NFC').at(-1)?.charCodeAt(0);
  return word + (last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 ? consonant : vowel);
}

export function correctionText(row) {
  const hit = row?.evidence?.[0];
  if (row?.status !== 'suspect' || !hit?.snippet) return '';
  if (row.kind === 'avoid') {
    return '(설정 확인: ' + withParticle(hit.snippet, '은', '는') + ' 이 이야기에 다시 등장하지 않아요.)';
  }
  const expected = row.terms?.[0];
  if (row.kind !== 'address' || !row.speaker || !row.listener || !expected) return '';
  return '(설정 확인: ' + withParticle(row.speaker, '은', '는') + ' ' + withParticle(row.listener, '을', '를') +
    ' ‘' + withParticle(expected, '’이라고', '’라고') + ' 불러요. 방금 ‘' +
    withParticle(hit.snippet, '’이라고', '’라고') + ' 불렀어요.)';
}

// Use the same label, quotation and stage-direction evidence without indexing the whole excerpt again.
function* spokenParts(messages, cast) {
  for (const block of prepareBlocks(messages, cast)) {
    if (block.role !== 'ai' || block.isSpeakerLabel || block.isNameLikeLine) continue;
    const prefix = prefixPattern.exec(block.dialogue);
    const spans = block.ranges.length
      ? block.ranges.filter(range => range.closed && range.depth === 1)
      : [{start: (prefix?.[0].length ?? 0) - 1, end: block.text.length}];
    for (const span of spans) {
      const said = span.closed && (attribution(lastSentence(block.dialogue.slice(0, span.start))) ??
        attribution(block.dialogue.slice(span.end + 1).split(/[.!?…。！？]/u)[0]));
      const label = block.speaker || prefix?.[1] || said?.speaker || block.speakerLabel;
      const names = cast.names.get(label?.trim().normalize('NFC'));
      if (names && [...names].some(name => cast.players.has(name))) continue;
      const speaker = names?.size > 1 ? undefined : names?.values().next().value ?? label;
      const listener = block.listener || prefix?.[2] || said?.listener;
      const from = span.start + 1;
      const region = block.dialogue.slice(from, span.end);
      for (const part of region.matchAll(/[^\r\n.!?…。！？]+[.!?…。！？]*/gu)) {
        const text = part[0];
        if (narrativeMention({ranges: [], hasNarration: /[가-힣]다[.。]/u.test(text)}, {
          range: span.closed ? span : undefined, right: text.trim().replace(/[.!?…。！？]+$/u, ''),
          clause: prefix?.[0] ?? text.trimStart(),
          outsideRight: block.text.slice(span.end + 1)
        })) continue;
        yield {block, text, start: from + part.index, speaker, listener};
      }
    }
  }
}

export function detectRepetitions(messages, items = [], {disabled = []} = {}) {
  const cast = buildCast(activeItems(items, disabled));
  const sentences = new Map();
  const phrases = new Map();
  function record(groups, words, part) {
    const text = words.map(word => word[0].normalize('NFC').toLowerCase()).join(' ');
    if (!groups.has(text)) groups.set(text, new Map());
    const evidence = groups.get(text);
    const {block, start: offset} = part;
    if (evidence.has(block.index)) return;
    const last = words.at(-1);
    const start = offset + words[0].index;
    const end = offset + last.index + last[0].length;
    evidence.set(block.index, {index: block.index, start, end, snippet: block.text.slice(start, end)});
  }
  for (const part of spokenParts(messages, cast)) {
    const words = [...part.text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
    if (words.reduce((length, word) => length + [...word[0].normalize('NFC')].length, 0) >= 10) {
      record(sentences, words, part);
    }
    for (let index = 0; index + 4 <= words.length; index++) record(phrases, words.slice(index, index + 4), part);
  }
  const rows = (groups, kind, threshold) => [...groups].filter(([, evidence]) => evidence.size >= threshold)
    .map(([text, evidence]) => ({kind, text, count: evidence.size, evidence: [...evidence.values()]}))
    .sort((a, b) => b.count - a.count || a.evidence[0].index - b.evidence[0].index);
  return [...rows(sentences, 'sentence', 2), ...rows(phrases, 'phrase', 3)];
}

const fillerWords = /^(?:아|어|응|음|오|어머|세상에|맙소사|아이고|어휴|흥|자|아니|아니지|네|예|그래|좋아|정말|진짜|그럼|그런데|그리고|그보다|아무튼|혹시|잠깐|잠시|일단|저기|여기|이쪽|저쪽|야|이봐|뭐|[그이저](?:건|게|거|건가|것)?|마|나|너|하{2,}|헤헤|히히|허허|후후|헤헷|큭|흠|헉)$/u;
const addressHead = /^\s*([\p{L}]{1,12})(?=[ \t]*[,，!！])/u;
const callingHead = /^\s*야[,， \t]+([\p{L}]{1,12})(?=[ \t]*(?:[,，.!。！]|$))/u;
const addressTitle = /(?:^|[\s,，])([\p{L}]{1,10})(?:님|[ \t]+씨)(?=[ \t]*(?:[,，!?！？]|$)|[ \t]+(?:대체|지금|혹시|잠깐)(?=[ \t]|$))/gu;
const repairHead = /(?:^|[,，])\s*아니(?:지)?[,， \t]+([\p{L}]{1,12})(?=\s*(?:[,，.!。!！]|$))/gu;
const followingRepair = /^[ \t,.，。]+아니(?:지)?[,， \t]+[\p{L}]{1,12}(?:[ \t]+씨)?(?=[ \t]*(?:[,，.!?…。！？]|$))/u;
const clauseEnding = /(?:이라|이라니|라고|라서|다고|거든|니까|지만|네요|군요|어요|아요|냐)$/u;
const commonCommands = /^(?:일어나|앉아|멈춰|기다려|따라와|들어와|나가|가자|하자|가봐|해봐)$/u;

export function recommendAddresses(messages, items = [], {disabled = []} = {}) {
  const active = activeItems(items, disabled);
  const cast = buildCast(active);
  if (cast.players.size !== 1) return [];
  const [listener] = cast.players;
  const excludedBySpeaker = new Map();
  for (const rule of active) {
    if (rule.kind !== 'address' || rule.listener !== listener) continue;
    if (!excludedBySpeaker.has(rule.speaker)) excludedBySpeaker.set(rule.speaker, new Set());
    for (const term of rule.forbidden) excludedBySpeaker.get(rule.speaker).add(term);
  }
  const speakers = new Map();
  for (const part of spokenParts(messages, cast)) {
    const {block, speaker, text} = part;
    if (!speaker || !/^[\p{L}\p{N}_· -]+$/u.test(speaker) ||
        (part.listener && identify(part.listener, cast).name !== listener)) continue;
    const normalized = text.normalize('NFC');
    const head = callingHead.exec(normalized) ?? addressHead.exec(normalized);
    const candidates = [...normalized.matchAll(addressTitle), ...normalized.matchAll(repairHead)];
    if (head) candidates.push(head);
    const remaining = block.dialogue.slice(part.start).normalize('NFC');
    const counted = new Set();
    for (const match of candidates) {
      const term = match[1].replace(/님$/u, '');
      const position = match.index + match[0].lastIndexOf(match[1]);
      const key = position + ':' + term;
      if (!term || counted.has(key) || cast.names.has(term) || fillerWords.test(term) ||
          clauseEnding.test(term) || commonCommands.test(term) ||
          followingRepair.test(remaining.slice(match.index + match[0].length)) ||
          excludedBySpeaker.get(speaker)?.has(term)) continue;
      counted.add(key);
      if (!speakers.has(speaker)) speakers.set(speaker, new Map());
      const terms = speakers.get(speaker);
      if (!terms.has(term)) terms.set(term, {speaker, listener, term, count: 0, indexes: new Set()});
      const row = terms.get(term);
      row.count++;
      row.indexes.add(block.index);
    }
  }
  return [...speakers.values()].flatMap(terms => [...terms.values()].sort((a, b) => b.count - a.count).slice(0, 2)
    .map(({indexes, ...row}) => ({...row, indexes: [...indexes], line: '호칭 ' + row.speaker + '→' + listener + ': ' + row.term})));
}

// 기존 텍스트 요약 호출용. 팝업의 리포트 기능은 2일차 범위다.
export function toReport({results, summary}) {
  const lines = [Object.entries(LABELS).map(([key, label]) => label + ' ' + summary[key]).join(' · ')];
  for (const row of results) lines.push('[' + LABELS[row.status] + '] ' + (row.index + 1) + '번째 블록 · ' + row.label + ' — ' + row.reason);
  return lines.join('\n');
}
