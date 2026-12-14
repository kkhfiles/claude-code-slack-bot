/**
 * **그 사이 장부에 들어온 것** — 이어 가는 DM 세션의 마지막 차례 뒤 답 장부와 결과 장부에 새로 들어온 줄을 사람 말 앞에 붙인다(2026-12-14).
 *
 * 세나 본 DM 세션은 자기가 물었거나 맡긴 일을 대화 기억으로 들고 있다. 답은 데스크, 터미널, 서랍, 슬랙 댓글처럼 그 세션
 * 밖에서 오고(11/30~12/14 답 380건 중 데스크 113, 터미널 189, 슬랙 52), 세션은 그것을 못 본 채 기억대로 말했다 —
 * 12/14 09:44 이미 댓글로 답하신 Max 구독 취소를 「아직 답을 기다리고 있어요」(ic-20261214-3), 11/30 대화로 답하신 것을
 * 다시 여쭘(ic-20261130-5). 기억 카드는 답 대기 건수와 앞 번호 다섯만 실어 「내가 물은 그 건」이 닫혔는지를 못 알렸다.
 *
 * 슬랙을 다시 읽지 않고 장부 파일만 읽는다. 새 세션에는 안 붙인다 — 물은 기억이 없으니 낡은 기억으로 말할 일도 없다.
 * 못 읽으면 빈 글 — 차례는 그대로 뜬다. 판정(무엇이 열렸나)은 파이썬 장부(`sena_answers.py pending`)가 정본이다.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_ANSWERS = 8;
export const MAX_RESULTS = 5;
export const TEXT_CHARS = 80;
/** 결과 장부는 7MB 를 넘어 끝만 읽는다 — 마지막 차례 뒤 줄은 늘 끝에 있다 */
export const RESULTS_TAIL_BYTES = 512 * 1024;

export interface AnswerRow { id?: string; kind?: string; choice?: string; at?: string; by?: string; where?: string }
export interface AskRow { id?: string; text?: string }
export interface ResultRow { rid?: string; at?: string | number; status?: string; text?: string; item?: string; task?: string; by?: string }

const WHERE: Record<string, string> = {
  desk: '데스크', dispatch: '데스크', terminal: '터미널', drawer: '서랍', slack: '슬랙', mail: '메일', auto: '자동',
};

export function stateDirs(): { sena: string; stanley: string } {
  const base = path.join(os.homedir(), '.claude', 'state');
  return {
    sena: process.env.SENA_STATE || path.join(base, 'sena'),
    stanley: process.env.STANLEY_STATE || path.join(base, 'stanley'),
  };
}

/** 답 장부의 시각 — 시간대 없는 ISO 는 한국 시각 */
export function answerSec(at: string | undefined): number {
  const s = String(at ?? '');
  if (!s) return NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}+09:00`) / 1000;
}

const kst = (sec: number): string => {
  const d = new Date((sec + 9 * 3600) * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

const cut = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > TEXT_CHARS ? `${t.slice(0, TEXT_CHARS)}…` : t;
};

export interface DeltaInput {
  answers: AnswerRow[];
  asks: AskRow[];
  results: ResultRow[];
  /** 세션이 마지막 차례를 끝낸 때(초) */
  sinceSec: number;
  /** 지금(초) — 이보다 뒤 줄은 안 붙인다(시험에서 고정) */
  nowSec: number;
  isPrivate: (text: string) => boolean;
  clock?: (sec: number) => string;
}

/**
 * 붙일 덩어리. 없으면 빈 글.
 *
 * - 답은 전부(어디서 왔든) — 같은 물음에 답이 여럿이면 마지막 것 하나
 * - 결과는 실장님이 맡기신 일(`by: user`)만 — 세나가 스스로 돌린 차례까지 실으면 하루 수십 줄이다
 * - 개인 글 조각이 든 줄은 빼고 뺐다는 사실만
 */
export function deltaBlock(o: DeltaInput): string {
  const clock = o.clock ?? kst;
  const inWindow = (sec: number) => Number.isFinite(sec) && sec > o.sinceSec && sec <= o.nowSec;
  const askText = new Map<string, string>();
  for (const a of o.asks) if (a.id && a.text) askText.set(a.id, a.text);
  const resultText = new Map<string, string>();
  for (const r of o.results) if (r.rid && r.text) resultText.set(r.rid, r.text);

  const lastAnswer = new Map<string, { sec: number; row: AnswerRow }>();
  for (const row of o.answers) {
    const sec = answerSec(row.at);
    if (!row.id || !inWindow(sec)) continue;
    const prev = lastAnswer.get(row.id);
    if (!prev || prev.sec <= sec) lastAnswer.set(row.id, { sec, row });
  }
  const answers = [...lastAnswer.values()].sort((a, b) => a.sec - b.sec);

  const lastResult = new Map<string, { sec: number; row: ResultRow }>();
  for (const row of o.results) {
    const sec = Number(row.at);
    if (row.by !== 'user' || !inWindow(sec)) continue;
    const key = row.item || row.rid || '';
    const prev = lastResult.get(key);
    if (!prev || prev.sec <= sec) lastResult.set(key, { sec, row });
  }
  const results = [...lastResult.values()].sort((a, b) => a.sec - b.sec);
  if (!answers.length && !results.length) return '';

  let hidden = 0;
  const lines: string[] = [];
  for (const { sec, row } of answers.slice(-MAX_ANSWERS)) {
    const id = String(row.id);
    // 세션 결정(결과 번호#n)은 그 결과의 요약으로 부른다
    // 메일 물음 제목은 파이썬 메일 모듈만 셈(`mail.capture_asks`) — 여기서 다시 세지 않고 종류만 붙인다
    const label = askText.get(id) ?? (id.includes('#') ? resultText.get(id.split('#')[0]) : undefined)
      ?? (/^a-\d{8}-\d+$/.test(id) ? `데스크 처리 제안 ${id}` : /^[0-9a-f]{8}$/.test(id) ? `메일 물음 ${id}` : id);
    const how = [row.kind, row.choice].filter(Boolean).join(' — ');
    const who = row.by === 'sena-auto' || row.by === 'sena-delegated' ? '세나가 닫음' : '실장님 답';
    const line = `- ${clock(sec)} ${who}(${WHERE[row.where ?? ''] ?? row.where ?? '?'}) 「${cut(label)}」: ${cut(how)}`;
    if (o.isPrivate(line)) { hidden += 1; continue; }
    lines.push(line);
  }
  for (const { sec, row } of results.slice(-MAX_RESULTS)) {
    const name = row.item || row.task || '';
    const line = `- ${clock(sec)} 맡기신 일 결과${name ? ` ${name}` : ''}: ${row.status ?? '?'} — ${cut(String(row.text ?? ''))}`;
    if (o.isPrivate(line)) { hidden += 1; continue; }
    lines.push(line);
  }
  const more = Math.max(0, answers.length - MAX_ANSWERS) + Math.max(0, results.length - MAX_RESULTS);
  if (!lines.length && !hidden) return '';
  return [
    '[세션이 마지막 차례 뒤 장부에 들어온 것 — 봇이 답 장부와 결과 장부에서 읽어 붙임 · 오래된 것부터]',
    ...lines,
    ...(more ? [`(그 밖에 ${more}건 — \`bin/sena_answers.py list\`, \`bin/sena_results.py list\`)`] : []),
    ...(hidden ? [`(개인 글이 든 ${hidden}건은 뺐다)`] : []),
    '이 세션이 물었거나 맡겼던 일이라도 위가 지금 상태다 — 위에서 답이 나온 물음은 다시 묻거나 「답을 기다린다」고 하지 않고, '
      + '결과가 온 일은 그 상태로 말한다. 답 대기 전체는 `bin/sena_answers.py pending` 이 정본이다.',
  ].join('\n');
}

function readJsonl<T>(file: string, tailBytes?: number): T[] {
  let text: string;
  try {
    if (tailBytes) {
      const fd = fs.openSync(file, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, size - tailBytes);
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        text = buf.toString('utf-8');
        // 잘린 첫 줄은 버린다
        if (start > 0) text = text.slice(text.indexOf('\n') + 1);
      } finally { fs.closeSync(fd); }
    } else {
      text = fs.readFileSync(file, 'utf-8');
    }
  } catch { return []; }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* 깨진 줄은 건너뜀 */ }
  }
  return out;
}

/** 장부를 읽어 덩어리를 만든다. 못 읽으면 빈 글. */
export function readLedgerDelta(sinceSec: number, isPrivate: (text: string) => boolean, nowSec = Date.now() / 1000): string {
  try {
    const { sena, stanley } = stateDirs();
    return deltaBlock({
      answers: readJsonl<AnswerRow>(path.join(sena, 'answers.jsonl')),
      asks: readJsonl<AskRow>(path.join(sena, 'asks.jsonl')),
      results: readJsonl<ResultRow>(path.join(stanley, 'results.jsonl'), RESULTS_TAIL_BYTES),
      sinceSec, nowSec, isPrivate,
    });
  } catch { return ''; }
}
