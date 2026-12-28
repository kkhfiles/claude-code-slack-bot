/**
 * 세나 DM 답에 섞인 내부 번호(물음, 사고, 판단, 예약, 지시와 커밋 번호)를 슬랙에 올리기 전에 붙잡고, 같은 차례 안에서
 * 세나가 풀어서 다시 쓰게 한다(2026-11-23 · 사고 ic-20261123-4).
 *
 * **왜** — 17:09 답 「답 대기에 `q-1123-mistake-rule`로 걸어 뒀어요」를 실장님이 못 알아들으셔서 되물으셨다. 정체성의
 * 「알아듣게 전한다」(11/11)가 이미 막던 일이라 글로는 안 지켜진다 — 기계로 옮긴다.
 *
 * **어떻게 — 둘이 짝이다**
 *   - 봇(`slack-handler.ts`)은 사람이 친 DM 차례에서 번호가 든 글을 올리지 않고 `noteText` 로 여기 맡긴다
 *   - 세나 세션이 멈추려 할 때 `labelStopHook`(SDK Stop 훅)이 맡긴 글을 보고 `decision: 'block'` 으로 돌려보낸다 —
 *     세나는 **같은 차례 안에서** 다시 쓰고, 그 글이 평소처럼 올라간다. 새 차례도, 새 캡처도, 따로 부르는 모델도 없다
 *   - 다시 쓴 글에도 번호가 남았거나 훅이 못 돌았으면 차례 끝 `finishTurn` 이 맡긴 글을 돌려줘 그대로 올린다 —
 *     **답을 잃는 것보다 번호가 나가는 것이 낫다**(지금까지와 같은 모양)
 *
 * **겨루기(race)** — 훅은 SDK 가 따로 부르므로 봇이 마지막 글을 아직 안 읽었을 수 있다. 훅은 `last_assistant_message` 를
 * 봇이 읽을 때까지 잠깐(`SEEN_WAIT_MS`) 기다린 뒤 판정한다. 그래도 못 읽었으면 그 글만 보고 판정한다.
 *
 * **모양의 정본은 업무 비서 레포 `bin/sena_labels.json`** — 서랍 답(`sena_drawer.py reply`)도 같은 파일로 거른다. 못 읽으면
 * 아무것도 안 붙잡는다(대화는 그대로 돈다).
 *
 * **안 붙잡는 차례** — 실장님 말에 「번호」, 「근거」, 「id」가 있거나(정체성 「근거를 물으시면 그때 번호를 댄다」) 그 번호를
 * 직접 쓰셨을 때, 봇이 넘긴 차례(판, 메일), 서랍 차례, 채널. 장부 낱말(답 대기, 장부)은 보통 말과 겹쳐 안 센다 — 돌려보내는
 * 안내와 정체성이 맡는다. 끄는 문은 `.env` 의 `LABEL_GUARD=off`.
 *
 * **대체 엔진(Claude API 크레딧, GPT, agy)의 답**은 다시 쓰게 할 길이 없어 번호를 보통 말로 바꿔 넣는다(`scrubFallbackReply`,
 * 켜는 문 `LABEL_GUARD_FALLBACK=on`).
 *
 * **안쪽 말 일곱**(실행기, 장부, 번호표, 관문, 작업 트리, 병합, 스위치)도 같은 길로 다시 쓰게 한다(2026-12-26, TSK-141.161 — 사고
 * ic-20261123-4, ic-20261216-5, ic-20261217-8). `sena-switches.json` 의 `"inner_words": true` 일 때만. 번호와 달리 보통 말이기도 해서
 * 인용과 코드 안, 실장님이 이번 말씀에 쓰신 낱말은 지나간다. 번호 정본(`sena_labels.json`)에 안 넣은 까닭 — 서랍은 다시 쓰게 할
 * 길이 없어 「…」로 바꿔 넣는데, 낱말이 그렇게 빠지면 문장이 깨진다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { controlOn } from './control-switch';
import { Logger } from './logger';
import { KEEP, looksLikeDraft } from './reply-tone';
import { workAssistantRoot } from './work-assistant';

const logger = new Logger('InternalLabels');

interface Rules {
  patterns: Array<{ name: string; re: RegExp }>;
  strip: RegExp[];
  ask: RegExp;
}

let rulesOverride: string | null = null;
let cache: { file: string; stamp: number; rules: Rules } | null = null;
let warned = false;

/** 시험 전용 — 정본 파일 위치를 바꿔 끼운다(null 이면 업무 비서 레포). */
export function setRulesFileForTest(file: string | null): void {
  rulesOverride = file;
  cache = null;
}

function rulesFile(): string | null {
  if (rulesOverride) return rulesOverride;
  const root = workAssistantRoot();
  return root ? path.join(root, 'bin', 'sena_labels.json') : null;
}

function loadRules(): Rules | null {
  const file = rulesFile();
  if (!file) return null;
  try {
    const stamp = fs.statSync(file).mtimeMs;
    if (cache && cache.file === file && cache.stamp === stamp) return cache.rules;
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const rules: Rules = {
      patterns: raw.patterns.map((p: any) => ({ name: String(p.name), re: new RegExp(p.re, 'g') })),
      strip: raw.strip.map((s: string) => new RegExp(s, 'g')),
      ask: new RegExp(raw.ask),
    };
    cache = { file, stamp, rules };
    return rules;
  } catch (error) {
    if (!warned) { warned = true; logger.warn('내부 번호 정본을 못 읽어 답을 거르지 않습니다', { file, error: String(error) }); }
    return null;
  }
}

/** 글에 든 내부 번호와 그 모양 이름 — 나온 순서, 같은 번호는 한 번. 실장님 말(`question`)이 번호를 묻거나 그 번호를 쓰셨으면 뺀다. */
function findHits(text: string, question = ''): Array<{ name: string; label: string }> {
  const r = loadRules();
  if (!r || !text) return [];
  if (question && r.ask.test(question)) return [];
  let body = text;
  for (const s of r.strip) body = body.replace(s, ' ');
  const hits: Array<[number, string, string]> = [];
  const seen = new Set<string>();
  for (const p of r.patterns) {
    p.re.lastIndex = 0;
    for (const m of body.matchAll(p.re)) {
      const label = m[0].replace(/^`|`$/g, '');
      if (seen.has(label) || (question && question.includes(label))) continue;
      if ([...seen].some((s) => s.includes(label))) continue;
      seen.add(label);
      hits.push([m.index ?? 0, p.name, label]);
    }
  }
  return hits.sort((a, b) => a[0] - b[0]).map(([, name, label]) => ({ name, label }));
}

/** 글에 든 내부 번호 — 나온 순서, 같은 번호는 한 번. 실장님 말(`question`)이 번호를 묻거나 그 번호를 쓰셨으면 뺀다. */
export function findLabels(text: string, question = ''): string[] {
  return findHits(text, question).map((h) => h.label);
}

export const INNER_WORDS = 'inner_words';

/**
 * 안쪽 말과 풀어 쓸 말 — 「현관문」, 「공장부터」, 「실행기록」 같은 다른 낱말의 조각은 안 센다.
 * 풀어 쓸 말은 다시 쓰라는 안내에만 실린다. 코드가 그대로 갈아 끼우면 문장이 어색해진다.
 * **제품이나 사무 낱말은 뺀다**(12/28 RV1 9번) — 「테스트 실행기」, 「셀 병합」, 「네트워크 스위치」는 실장님이 아시는 말이고, 풀어 쓰게 하면
 * 뜻이 바뀐다. 앞뒤 낱말로만 가른다.
 */
const INNER: Array<{ word: string; re: RegExp; plain: string }> = [
  { word: '실행기', re: /(?<!(?:테스트|시험|빌드|스크립트|러너|명령) ?)실행기(?![록간능준한])/, plain: '제가 맡긴 일을 창 없이 돌리는 프로그램. 보통은 빼도 돼요(맡겼는지, 기다리는지, 도는지는 원래 문장 그대로)' },
  { word: '장부', re: /(?<![가-힣])(?<!(?:회계|정산|매출|매입|거래|현금) ?)장부(?!터|[ \t]?(?:마감|가격|가액))/, plain: '기록' },
  { word: '번호표', re: /(?<!(?:은행|병원|대기) ?|에서 )번호표(?![를]? ?뽑)/, plain: '빼고 일의 이름으로' },
  { word: '관문', re: /(?<![가-힣])(?<!(?:첫|첫째|마지막|최종|심사) ?)관문/, plain: '확인 절차' },
  { word: '작업 트리', re: /작업 ?트리/, plain: '따로 떼어 둔 작업 폴더' },
  { word: '병합', re: /(?<!(?:셀|표|행|열|칸|PDF|문서|파일|PR|MR|브랜치)[^.,\n]{0,6})병합/, plain: '합치기' },
  { word: '스위치', re: /(?<!(?:네트워크|전원|조명|회의실|사무실|허브|벽|딥|L\d|백본) ?)스위치(?![ \t]?(?:허브|교체|장비|포트))/, plain: '켜고 끄는 설정' },
];
/** 써 달라고 하신 말 — 맺음 꼴로만 본다. 「메일 온 거 정리해 줘」, 「그 세션 뭐라고 했어」는 아니다 */
const WRITE_FOR_ME = /뭐라고? ?(?:하지|할까|답하지|답할까|쓰지|쓸까|보내지|보낼까)|(?:초안|문구|답장|회신|메일|메시지|댓글|공지|글)[^\n]{0,8}(?:써|다듬어|작성해|고쳐) ?(?:줘|주세요|줄래|봐)/;
/**
 * 글에 든 안쪽 말 — 코드, 인용, 주소, 파일 이름 안과 실장님이 이번 말씀에 쓰신 낱말은 뺀다. 남에게 보내실 글이 든 답도 통째로 뺀다 —
 * 초안을 다시 쓰게 하면 제품 이름과 용어가 바뀐다.
 */
export function findInner(text: string, question = ''): string[] {
  if (looksLikeDraft(text || '') || WRITE_FOR_ME.test(question)) return [];
  const body = (text || '').replace(KEEP, ' ');
  return INNER.filter((w) => w.re.test(body) && !w.re.test(question)).map((w) => w.word);
}

/** 다시 쓰게 할 것 — 내부 번호, 스위치가 켜졌으면 안쪽 말까지. */
function findBlocked(text: string, question: string): string[] {
  return [...findLabels(text, question), ...(controlOn(INNER_WORDS) ? findInner(text, question) : [])];
}

/** 번호를 바꿔 넣을 보통 말 — 업무 비서 `bin/sena_labels.py` 의 `PLAIN` 과 같다(16진, 결과, 세션, 커밋 번호는 「…」). */
const PLAIN: Record<string, string> = {
  '물음 번호': '그 물음', '사고 번호': '그 사고 기록', '판단 번호': '판단 메모', '말씀 번호': '말씀 기록',
  '일지 번호': '일지', '예약 번호': '그 예약',
};

/**
 * 글의 내부 번호를 보통 말로 바꾼다 — 업무 비서 `sena_labels.scrub` 을 옮긴 것(글자까지 같게). 다시 쓰게 할 길이 없는 곳에서 쓴다.
 * 주소(`<https://…|…>`, `file:///…`) 안은 안 바꾼다(링크가 깨짐). 실장님이 번호를 물으신 말이면 그대로.
 */
export function scrubLabels(text: string, question = ''): string {
  const r = loadRules();
  const hits = findHits(text, question).sort((a, b) => b.label.length - a.label.length);
  if (!r || !hits.length) return text;
  const spans = r.strip
    .flatMap((s) => [...text.matchAll(s)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as [number, number]))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const pieces: string[] = [];
  let pos = 0;
  for (const [a, b] of [...spans, [text.length, text.length] as [number, number]]) {
    if (a < pos) {                       // 앞 구간과 겹친 주소 — 겹치지 않은 꼬리만 그대로 붙임
      if (b > pos) { pieces.push(text.slice(pos, b)); pos = b; }
      continue;
    }
    let gap = text.slice(pos, a);
    for (const h of hits) {
      const word = PLAIN[h.name] ?? '…';
      gap = gap.split('`' + h.label + '`').join(word).split(h.label).join(word);
    }
    pieces.push(gap, text.slice(a, b));
    pos = b;
  }
  return pieces.join('');
}

/**
 * 대체 엔진(Claude API 크레딧, GPT, agy)의 DM 답 — 한 번 부르고 끝나 Stop 훅으로 다시 쓰게 할 수 없으므로 번호를 보통 말로 바꿔
 * 넣는다(work-assistant TSK-141.20, 사고 ic-20261123-4 의 다음 개발 거리). 거르는 차례는 `wantGuard` 와 같다.
 * 켜는 문은 `.env` 의 `LABEL_GUARD_FALLBACK=on`(기본 꺼짐 — 실장님 화면 글이 바뀌므로 시안 확인 뒤 켠다).
 */
export function scrubFallbackReply(o: { isDM: boolean; pushed: boolean; drawer: boolean; userText: string }, reply: string): string {
  if (process.env.LABEL_GUARD_FALLBACK !== 'on' || !wantGuard(o)) return reply;
  const out = scrubLabels(reply, o.userText);
  if (out !== reply) logger.info('대체 엔진 답의 내부 번호를 보통 말로 바꿈', { labels: findLabels(reply, o.userText) });
  return out;
}

/** 이 차례에 거를까 — 사람이 친 DM 이고 번호를 묻는 말이 아닐 때. */
export function wantGuard(o: { isDM: boolean; pushed: boolean; drawer: boolean; userText: string }): boolean {
  if (process.env.LABEL_GUARD === 'off') return false;
  if (!o.isDM || o.pushed || o.drawer) return false;
  const r = loadRules();
  return !!r && !r.ask.test(o.userText || '');
}

interface Guard {
  sessionId: string;
  question: string;
  held: string[];
  seen: Set<string>;
  /** 훅이 돌려보낸 글 — 차례 끝에 이것은 안 올린다 */
  covered: Set<string> | null;
  /** 돌려보낸 뒤 다시 쓴 글이 왔나 — 안 왔으면(한도, 오류) 붙잡은 글을 차례 끝에 그대로 올린다. 답을 잃지 않게 */
  rewrote: boolean;
  /** 다시 쓴 답이 실제로 슬랙에 올라갔나 — 그 뒤 버려진 중간 글이 원래 답까지 올리게 하지 않는다 */
  posted?: boolean;
}

/**
 * **기록은 차례마다 따로**(work-assistant ic-20261123-4 재검토, 11/30) — 예전에는 SDK 세션 번호 하나가 열쇠라, 사람이 새 DM 을
 * 보내 앞 차례를 끊으면(`interrupt()` 만 하고 안 기다림) 두 차례가 한 기록을 나눠 썼다. 먼저 끝난 앞 차례의 `finishTurn` 이
 * 새 차례가 붙잡은 글을 「못 풀고 그대로」 올렸다(11/27 08:00 봇 오류 로그 — 끊고 6초 뒤 붙잡고 1초 뒤 그대로 올림).
 * 지금은 차례 표(`newTurn`)가 열쇠이고, 세션마다 「지금 차례」를 따로 든다. 훅은 지금 차례의 기록만 보고, 뒤 차례에 자리를
 * 내준 차례는 끝날 때 붙잡은 글을 올리지 않는다 — 실장님이 이미 다음 말을 보냈고 그 답은 새 차례가 낸다.
 */
const guards = new Map<string, Guard>();
const current = new Map<string, string>();
/**
 * 차례마다 봇이 읽은 글 — 거르지 않는 차례도 적는다. Stop 훅이 「이 훅이 어느 차례의 것인가」를 마지막 글로 가른다(아래 `labelStopHook`).
 * 훅 객체는 미리 띄우기 지문 때문에 늘 같아서 차례를 모르고, 같은 세션을 이어 쓰는 두 차례는 세션 번호도 같다.
 */
const spoken = new Map<string, { sessionId: string; texts: Set<string> }>();

/** 이 세션에서 `turn` 이 아닌 다른 차례가 읽은 글이면 그 차례 표. */
function spokenElsewhere(sessionId: string, text: string, turn: string | undefined): string | undefined {
  for (const [t, s] of spoken) if (t !== turn && s.sessionId === sessionId && s.texts.has(text)) return t;
  return undefined;
}
let turnSeq = 0;
const norm = (t: string) => (t || '').trim();

/** 차례 하나의 표 — `handleMessage` 가 차례마다 하나 받는다. */
export function newTurn(): string {
  turnSeq += 1;
  return `turn-${Date.now()}-${turnSeq}`;
}

/** 이어 쓰는 세션이면 차례가 시작할 때 「지금 차례」를 이 차례로 — 앞 차례가 아직 돌아도 훅과 차례 끝은 이 차례 것을 본다. */
export function claimTurn(sessionId: string, turn: string): void {
  if (sessionId && turn) current.set(sessionId, turn);
}

/** 훅이 봇이 마지막 글을 읽기를 기다리는 시간 */
export const SEEN_WAIT_MS = 1500;

/**
 * 봇이 읽은 세나 글 하나 — `'post'` 면 평소대로 올리고 `'hold'` 면 올리지 않는다.
 * `want` 가 거짓이면 늘 `'post'`(거르지 않는 차례).
 */
export function noteText(sessionId: string, text: string, want: boolean, question = '', turn = sessionId): 'post' | 'hold' {
  if (sessionId && turn) {
    let s = spoken.get(turn);
    if (!s) { s = { sessionId, texts: new Set() }; spoken.set(turn, s); }
    s.texts.add(norm(text));
  }
  if (!want || !sessionId) return 'post';
  if (!current.has(sessionId)) current.set(sessionId, turn);
  let g = guards.get(turn);
  if (!g) { g = { sessionId, question, held: [], seen: new Set(), covered: null, rewrote: false }; guards.set(turn, g); }
  const t = norm(text);
  g.seen.add(t);
  // 훅이 봇보다 먼저 읽고 돌려보낸 글이 뒤늦게 오면 올리지 않는다(머리말 「겨루기」)
  if (g.covered?.has(t)) return 'hold';
  // 돌려보낸 뒤의 글(다시 쓴 답)은 그대로 올린다 — 또 붙잡으면 다시 돌려보낼 길이 없어 답을 잃는다
  if (g.covered) { g.rewrote = true; return 'post'; }
  const labels = findBlocked(t, g.question);
  if (!labels.length) return 'post';
  g.held.push(t);
  logger.info('세나 답에 내부 번호 — 올리지 않고 다시 쓰게 함', { labels });
  return 'hold';
}

/** 다시 쓴 글인 줄 알았던 것이 중간 글이라 버려졌다(뒤에 도구 호출이 옴) — 그 뒤 끊기면 붙잡은 답을 올리게 되돌린다(12/29 RV2). */
export function forgetRewrite(turn: string): void {
  const g = guards.get(turn);
  if (g?.covered && !g.posted) g.rewrote = false;
}

/** 이 차례의 답이 슬랙에 올라갔다 — 돌려보낸 뒤였으면 다시 쓴 답이 나간 것이다. */
export function markPosted(turn: string): void {
  const g = guards.get(turn);
  if (g?.covered) g.posted = true;
}

/** 붙잡은 글이 중간 글이었다(뒤에 도구 호출이 옴, `interim-text.ts`) — 다시 쓰게 하지도, 차례 끝에 올리지도 않는다. */
export function forgetHeld(turn: string, text: string): void {
  const g = guards.get(turn);
  if (!g) return;
  const t = norm(text);
  g.held = g.held.filter((h) => h !== t);
}

/**
 * 차례 끝 — 훅이 돌려보내지 못한 붙잡은 글(그대로 올릴 것)을 돌려주고 이 차례의 기록을 지운다.
 * 뒤 차례가 이미 「지금 차례」면 빈 목록 — 끊긴 차례의 붙잡은 글은 올리지 않는다(머리말).
 */
export function finishTurn(turn: string): string[] {
  const g = guards.get(turn);
  guards.delete(turn);
  spoken.delete(turn);
  for (const [sid, t] of current) if (t === turn) current.delete(sid);
  if (!g) return [];
  const left = g.covered && !g.rewrote ? [...g.covered] : g.held.filter((t) => !g.covered?.has(t));
  const now = current.get(g.sessionId);
  if (now && now !== turn) {
    if (left.length) logger.info('끊긴 차례의 붙잡은 답은 올리지 않습니다 — 뒤 차례가 답함', { n: left.length });
    return [];
  }
  return left;
}

function rewriteReason(held: string[], labels: string[]): string {
  const inner = INNER.filter((w) => labels.includes(w.word));
  const numbers = labels.filter((l) => !inner.some((w) => w.word === l));
  const what = [
    numbers.length ? `내부 번호(${numbers.join(', ')})` : '', inner.length ? `안쪽 말(${inner.map((w) => w.word).join(', ')})` : '',
  ].filter(Boolean).join('와 ');
  return [
    `[봇 점검] 방금 실장님께 쓴 답이 슬랙에 아직 안 나갔어요 — ${what}이 그대로 들어 있어서 봇이 붙잡았어요.`,
    ...(numbers.length ? [
      '실장님은 이것을 모르세요(정체성 「알아듣게 전한다」, 사고 ic-20261123-4). 같은 답을 번호와 장부 말(답 대기, 장부, 갈래 같은 것) 없이',
      '「무엇이 어떻게 됐고 실장님 쪽에서 무엇이 달라지나」로 풀어 처음부터 다시 써 주세요. 다시 쓴 답만 나갑니다.',
    ] : [
      '실장님은 이 말을 모르세요(정체성 「알아듣게 전한다」, 사고 ic-20261123-4). 그 말만 뜻이 같은 쉬운 말로 풀고,',
      '나머지는 글자 그대로 두어 답 전체를 다시 내 주세요. 답에 없던 사실이나 설명은 더하지 않아요. 다시 쓴 답만 나갑니다.',
    ]),
    ...(inner.length ? [
      `풀어 쓸 말 — ${inner.map((w) => `${w.word}: ${w.plain}`).join(', ')}. 낱말만 갈아 끼우면 어색하니 문장에 맞게 풀고, 없어도 뜻이 통하면 빼요. `
      + '업무 이름이나 남의 말을 옮긴 것이면 「」로 묶어 그대로 둬요.',
    ] : []),
    '이미 한 일(명령, 기록)은 다시 하지 않아요. 이 점검 얘기는 답에 쓰지 않아요.',
    '',
    '붙잡은 답:',
    ...held.map((t) => `---\n${t}`),
    '---',
  ].join('\n');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** SDK Stop 훅 — 붙잡은 글이 있으면 한 번 돌려보낸다. 거르지 않는 세션이거나 이미 돌려보냈으면 그냥 멈추게 둔다. */
export async function labelStopHook(input: any): Promise<Record<string, unknown>> {
  try {
    if (input?.hook_event_name !== 'Stop' || input?.stop_hook_active) return {};
    const turn = current.get(input.session_id);
    const g = turn ? guards.get(turn) : undefined;
    if (!g || g.covered) return {};
    const last = norm(input.last_assistant_message ?? '');
    // 봇이 마지막 글을 아직 안 읽었으면 잠깐 기다린다(머리말 「겨루기」)
    const elsewhere = () => spokenElsewhere(input.session_id, last, turn);
    for (let waited = 0; last && !g.seen.has(last) && !elsewhere() && waited < SEEN_WAIT_MS; waited += 50) await sleep(50);
    // 그 글을 다른 차례가 읽었다 — 끊긴 앞 차례가 뒤늦게 멈추는 훅이다(TSK-141.20). 지금 차례의 기록으로 돌려보내면 지금 차례의
    // 붙잡은 답이 끊긴 쪽으로 가고 「돌려보냄」 표시만 남아, 지금 차례의 훅도 차례 끝도 그 답을 안 올린다(답을 잃음)
    if (last && !g.seen.has(last) && elsewhere()) {
      logger.info('끊긴 앞 차례의 Stop 훅 — 지금 차례의 기록은 건드리지 않습니다');
      return {};
    }
    const held = [...g.held];
    if (last && !g.seen.has(last) && findBlocked(last, g.question).length) held.push(last);
    if (!held.length) return {};
    g.covered = new Set(held);
    const labels = [...new Set(held.flatMap((t) => findBlocked(t, g.question)))];
    return { decision: 'block', reason: rewriteReason(held, labels) };
  } catch (error) {
    logger.warn('내부 번호 훅 실패 — 그냥 멈추게 둡니다', { error: String(error) });
    return {};
  }
}

/** 대화 세션 옵션에 얹을 훅 — 늘 같은 객체라 미리 띄우기 지문이 안 흔들린다. */
export const LABEL_HOOKS = { Stop: [{ hooks: [labelStopHook] }] };
