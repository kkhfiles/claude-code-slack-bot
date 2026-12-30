/**
 * DM 폴백 — Claude 가 막히면 같은 DM 차례를 GPT(codex)가 이어 받는다(2026-10-14 · 엔진 폴백 5단계).
 * 켜는 문은 `DM_FALLBACK=on` 하나 · 꺼져 있으면 예전 그대로(막히면 모아 두고 회복 때 다시 돌림).
 * `DM_FALLBACK_AGY=on` 이면 GPT 뒤에 agy Claude · agy Gemini 두 칸이 붙는다(6단계 · `agy-turn.ts` · `agy-actions.ts`).
 *
 * 누구에게 맡기나는 `engine-ladder.ts`(`pickEngine`), 차례를 돌리는 것은 대화 처리기(`slack-handler.ts`)
 * 이고 여기는 그 사이의 글과 기록이다 — 표시 줄 · 넘겨줄 메모 · 기록 장부 · `-engines` 표.
 *
 * **장부(`.fallback-ledger.jsonl` · Git 추적 제외)에는 말을 안 적는다** — 언제 · 어느 방 · 어느 엔진 ·
 * 모델 · 캡처 id · 결과만. Claude 가 돌아온 첫 차례가 「막힌 동안 다른 엔진이 몇 건 처리했나」를
 * 여기서 센다(내용은 세션 앞에 붙는 「못 본 대화방 글」이 이미 싣는다).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ENGINES, engineState, takeLock, LOCK_WAIT_MS, type Block, type Engine, type EngineState, type EngineStateData } from './engine-state';
import { isAgyRung } from './engine-ladder';
import { WHO, blockPhrase, formatKst } from './engine-notice';
import { agyRungsOn } from './agy-turn';
import { serviceLadder } from './model-ladder';
import { drillBlockUntil, readDrill, type Drill } from './engine-drill';
import { stepState, type StepState, type TurnStep } from './turn-outcome';
import type { CodexStep } from './work-assistant';
import { isLoginExpiredText } from './rate-limit-utils';

/** 켜는 문 — 부를 때마다 읽는다(검사가 환경 변수를 바꿔 끼운다). */
export function dmFallbackOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DM_FALLBACK === 'on';
}

/** 세나가 기록한 구독 정지. 공유 엔진 상태를 바꾸지 않고 이 차례의 경로만 정한다. */
export function claudeSubscriptionStop(now = Date.now() / 1000, dir = process.env.WORK_ASSISTANT_STATE
  || path.join(os.homedir(), '.claude', 'state')): Block | null {
  try {
    const stop = JSON.parse(fs.readFileSync(path.join(dir, 'stanley', 'sub-stops.json'), 'utf8')).claude;
    if (!Number.isFinite(stop?.until) || stop.until <= now) return null;
    // 자동 멈춤은 다시 적을 때마다 `at` 이 바뀌므로 막힘 구간의 시작(`since`)을 먼저 — 표시 줄이 한 구간에 한 번만 붙게
    const since = Number.isFinite(stop.since) ? stop.since : Number.isFinite(stop.at) ? stop.at : now;
    return { kind: 'auth', until: stop.until, since, untilKnown: false };
  } catch {
    return null;
  }
}

/** 자동 구독 멈춤의 길이 — 풀린 뒤 오는 다음 일이 Claude 를 다시 띄워 보고, 또 막히면 그 차례가 다시 적는다(2026-12-04). */
export const AUTO_SUB_STOP_SEC = 60 * 60;
/** 앞선 자동 멈춤이 풀린 지 이만큼 안(경계 포함)에 또 막히면 같은 막힘으로 보고 알림을 다시 안 보낸다. */
export const AUTO_SUB_STOP_SAME_SEC = 6 * 60 * 60;

/**
 * 자동 멈춤의 알림 — 같은 막힘에서 아직 알림이 안 나갔으면 부른다. 봇은 실장 DM 을 보내고 **보낸 뒤에**
 * `markAutoSubscriptionNotified` 를 부른다(못 보냈으면 다음 감지 때 다시 · 2026-12-04 독립 검토).
 */
let autoSubStopListener: ((block: Block) => void) | null = null;
export function onAutoSubscriptionStop(fn: ((block: Block) => void) | null): void { autoSubStopListener = fn; }

function subStopsFile(dir: string): string { return path.join(dir, 'stanley', 'sub-stops.json'); }
function stateDir(): string { return process.env.WORK_ASSISTANT_STATE || path.join(os.homedir(), '.claude', 'state'); }

/** 구독 멈춤 파일을 잠그고(파이썬 `stanley_send.py` 의 `Lock` 과 같은 `<파일>.lock`) 고친다 — 못 잠그면 `null`. */
function withSubStops<T>(dir: string, edit: (all: Record<string, any>) => { write: boolean; out: T }): T | null {
  const file = subStopsFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  if (!takeLock(lock, LOCK_WAIT_MS)) return null;
  try {
    let all: Record<string, any> = {};
    if (fs.existsSync(file)) {
      // **깨진 파일은 안 덮는다** — 사람이 적은 다른 도구의 멈춤이 들어 있을 수 있다(엔진 상태 파일과 같은 규칙)
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
      all = d;
    }
    const r = edit(all);
    if (r.write) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
      fs.renameSync(tmp, file);
    }
    return r.out;
  } finally {
    try { fs.rmSync(lock, { force: true }); } catch { /* 묵은 잠금은 다음 쓰는 쪽이 치움 */ }
  }
}

/** 멈춤 파일을 못 적었을 때 이 차례만 쓰는 막힘 — **공유 엔진 상태에는 안 적는다**(`currentClaudeBlock` 으로 안 감). */
export function localSubscriptionBlock(now = Date.now() / 1000): Block {
  return { kind: 'auth', until: now + AUTO_SUB_STOP_SEC, since: now, untilKnown: false };
}

/**
 * Claude 가 「구독 접근 막힘」 글을 냈을 때 **구독 멈춤 파일에 스스로 적는다**(2026-12-04 실장님 「재검토 한번 하고 고치자」).
 * 12/01 결제 실패 때 이 글을 보통 오류로 봐서 메일 후보 DM 다섯 통이 오류 글을 그대로 냈다 — 실장님이 「구독 끊겼어」라고
 * 하셔야(`stanley_send.py --sub-stop`) 넘어갔다. 그 멈춤과 같은 파일 · 같은 모양이라 봇의 DM 사다리와 예약 일, 회의 알림,
 * 파이썬 공통 입구(`engine_state.sub_stopped`), 세션 지시 보류가 모두 같이 본다.
 * - **공통 엔진 상태의 `claude` 칸에는 안 적는다** — 크레딧으로 된 차례가 「됐다」로 지우고, 크레딧 길까지 멈춘다(11/30 · `stanley_send.py`)
 * - **한 시간만** — 구독이 돌아오면 한 시간 뒤 다음 일에서 Claude 로 돌아온다. 여전히 막혔으면 그 차례가 넘기면서 다시 적는다
 * - **사람이 적은 멈춤은 안 건드린다** — 그 멈춤이 살아 있으면 그것을 돌려준다(`auto` 표시 없음). 쓰기는 잠금 안에서
 * - **알림은 막힘 하나에 한 번** — 앞 자동 멈춤이 풀린 지 6시간 안이고 그 막힘의 알림이 이미 나갔으면 안 부른다
 * - **엔진 연습(`subscription`)이 낸 글이면** 연습이 끝나는 시각까지만, 알림 없이(`drillBlockUntil`)
 * - **로그인 기한이 끝난 글이면**(2026-12-25) `login` 표시를 달고 알림은 안 부른다 — 로그인 안내는 한 시간 점검(`checkTokenHealth`)과
 *   세나 점검(`sena_login.py`)의 몫이다. 다시 로그인하시면 `clearLoginStop` 이 바로 걷는다
 * - **끝난 때(`ended_at`)는 이어 둔다** — 사람이 적은 멈춤의 기한이 지난 뒤 또 거절된 것이고 끝난 뒤로 Claude 가 된 적이 없을 때만.
 *   그사이 됐으면 새 구독이라 앞의 끝난 때는 이번 까닭이 아니다. 로그인 기한이 끝난 글은 그 말이 따로 있어 안 이어 둔다
 * - **절대 안 던진다** — 못 적으면 null(부르는 쪽은 `localSubscriptionBlock` 으로 이 차례만 넘김)
 */
export function recordAutoSubscriptionStop(text: string, now = Date.now() / 1000, dir = stateDir()): Block | null {
  try {
    const drill = readDrill(Math.floor(now))?.claude === 'subscription';
    const login = isLoginExpiredText(String(text));
    const r = withSubStops(dir, (all) => {
      const prev = all.claude;
      const prevUntil = Number.isFinite(prev?.until) ? prev.until : 0;
      if (prev && !prev.auto && prevUntil > now) {
        const since = Number.isFinite(prev.since) ? prev.since : Number.isFinite(prev.at) ? prev.at : now;
        return { write: false, out: { block: { kind: 'auth', until: prevUntil, since, untilKnown: false } as Block, notify: false } };
      }
      const sameStreak = !!prev?.auto && prevUntil >= now - AUTO_SUB_STOP_SAME_SEC && (prev.login === true) === login;
      const since = sameStreak && Number.isFinite(prev.since) ? prev.since : now;
      let until = Math.max(now + AUTO_SUB_STOP_SEC, sameStreak ? prevUntil : 0);
      if (drill) until = Math.min(until, drillBlockUntil(Math.floor(now)));
      const notified = sameStreak && prev.notified === true;
      const endedAt = !login && Number.isFinite(prev?.ended_at) && prev.ended_at <= now
        && (engineState.load().engines.claude.lastOkAt ?? 0) <= prev.ended_at ? prev.ended_at : null;
      all.claude = { until, why: `자동 — Claude ${login ? '로그인 끝남' : '구독 접근 막힘'} 글(${String(text).trim().slice(0, 120)})`, at: now, since, auto: true,
        ...(login ? { login: true } : {}), ...(endedAt !== null ? { ended_at: endedAt } : {}),
        ...(notified || drill ? { notified: true } : {}) };
      return { write: true, out: { block: { kind: 'auth', until, since, untilKnown: false } as Block, notify: !notified && !drill && !login } };
    });
    if (!r) return null;
    if (r.notify && autoSubStopListener) {
      try { autoSubStopListener(r.block); } catch { /* 알림 실패가 차례를 막지 않음 */ }
    }
    return r.block;
  } catch {
    return null;
  }
}

/** 지금 로그인이 끝나 멈췄나 — 안내 글이 한도가 아니라 여실 명령을 말하게. 못 읽으면 거짓. */
export function claudeLoginStopped(now = Date.now() / 1000, dir = stateDir()): boolean {
  try {
    const c = JSON.parse(fs.readFileSync(subStopsFile(dir), 'utf8')).claude;
    return c?.auto === true && c.login === true && Number.isFinite(c.until) && c.until > now;
  } catch {
    return false;
  }
}

/**
 * 지금 멈춤이 **구독이 끝난 것**이라고 확실히 적혀 있나 — `stanley_send.py --sub-stop claude --ended <끝난 때>` 가 적은 `ended_at` 이
 * 지났을 때만. Claude 가 내는 거절 글은 「plan has ended or a payment is past due」라 종료와 결제 밀림을 못 가르므로 봇이 스스로
 * 적은 멈춤은 사람이 적어 둔 끝난 때를 이어받은 것만 참이다. 못 읽어도 거짓(까닭을 모르는 쪽 말을 쓴다).
 */
export function claudeSubscriptionEnded(now = Date.now() / 1000, dir = stateDir()): boolean {
  try {
    const c = JSON.parse(fs.readFileSync(subStopsFile(dir), 'utf8')).claude;
    return Number.isFinite(c?.until) && c.until > now && Number.isFinite(c.ended_at) && c.ended_at <= now;
  } catch {
    return false;
  }
}

/** 다시 로그인하셨을 때 로그인 멈춤을 걷는다 — 걷었으면 참. 사람이 적은 멈춤과 구독 접근 막힘은 그대로 둔다. */
export function clearLoginStop(dir = stateDir()): boolean {
  try {
    if (!fs.existsSync(subStopsFile(dir))) return false;
    return withSubStops(dir, (all) => {
      if (!(all.claude?.auto === true && all.claude.login === true)) return { write: false, out: false };
      delete all.claude;
      return { write: true, out: true };
    }) === true;
  } catch {
    return false;
  }
}

/** 자동 멈춤 알림을 보냈다고 적는다 — 그 막힘(`since`)이 그대로일 때만. 못 적으면 다음 감지 때 한 번 더 보낼 수 있다. */
export function markAutoSubscriptionNotified(since: number, dir = stateDir()): boolean {
  try {
    return withSubStops(dir, (all) => {
      const c = all.claude;
      if (!c?.auto || c.since !== since) return { write: false, out: false };
      c.notified = true;
      return { write: true, out: true };
    }) === true;
  } catch {
    return false;
  }
}

/**
 * 지금 DM 을 맡는 칸 — 폴백이 꺼져 있으면 Claude 하나(막히면 곧 모아 둠) · `DM_FALLBACK_AGY=on` 이면
 * GPT 뒤에 agy 두 칸(6단계). 엔진 안내 · `-engines` · 드레인이 다 이것을 본다.
 * **칸 차례는 `models.json` 의 `ladders.dm`** 이 정한다(`model-ladder.ts` `serviceLadder` · 못 읽으면 기본 차례).
 * 켜는 문은 그대로다 — `DM_FALLBACK_AGY` 가 꺼져 있으면 표에 agy 칸이 있어도 뺀다.
 */
export function dmLadder(env: NodeJS.ProcessEnv = process.env, file?: string): readonly Engine[] {
  if (!dmFallbackOn(env)) return ['claude'];
  const all = serviceLadder('dm', file);
  return agyRungsOn(env) ? all : all.filter((e) => !isAgyRung(e));
}

/**
 * 엔진별 「지금 못 맡나」 — 엔진 상태의 막힘(진짜 · 연습)뿐. codex 는 부르는 쪽이 한도 조회를 먼저 옮겨 둔다.
 */
export function ladderBlockedMap(store: EngineState = engineState): Partial<Record<Engine, boolean>> {
  return Object.fromEntries(ENGINES.map((e) => [e, store.isBlocked(e)])) as Record<Engine, boolean>;
}

/** 대체 차례 하나의 상한 — 실측 16초 안팎(2026-10-14) · 넘으면 트리째 죽이고 모아 둔다. */
export const FALLBACK_TIMEOUT_MS = 180_000;
export const FALLBACK_EFFORT = 'low';

/**
 * 대체 차례에 얹는 환경 변수 — 캡처 id 는 **값으로**(방마다 하나인 가리킴 파일은 다음 차례가 갈아 끼운다) ·
 * 봇이 띄운 세션이라는 표시(codex 시작 훅이 투영 동기화를 건너뛴다). Claude 세션에는 값을 안 박는다 —
 * 미리 띄운 세션의 지문이 차례마다 달라진다(`check:prewarm`).
 * `mail` — 메일 후보 차례라는 표시(`capture-pointer.ts` 의 같은 이름).
 */
export function fallbackEnv(captureId: string, mail = false): Record<string, string> {
  return { WORK_ASSISTANT_CAPTURE: captureId, CLAUDE_BOT_SESSION: '1', ...(mail ? { WORK_ASSISTANT_MAIL_TURN: '1' } : {}) };
}

// ---------------------------------------------------------------- 표시 줄

const SHORT: Record<Engine, string> = {
  claude: 'Claude', 'claude-api': 'Claude API', codex: 'GPT', 'agy-claude': 'agy Claude', 'agy-gemini': 'Gemini',
};

/**
 * 「Claude 한도, 10/14(화) 16:10에 풀림」 — 왜 Claude 가 아닌가. 모델 번호와 「사용량 소진」 같은 운영 말은 안 쓴다
 * (2026-11-30 실장 결정 「문구반영 — 전부」 · 엔진 안내와 같은 구 `blockPhrase`).
 */
export function claudeWhy(b: Block | null): string {
  if (!b) return 'Claude 가 막힘';
  return blockPhrase('Claude', b);
}

/**
 * 「↪ … 가 답함」 줄을 슬랙의 이번 답에 붙일까 — **엔진이 바뀐 첫 답에만**(2026-11-09 실장 결정 V3). 같은 막힘
 * 구간(`block.since`)에 같은 엔진이 답하는 동안은 다시 안 붙인다 — 11/09 아침 GPT 가 답할 때마다 같은 줄이 붙었다.
 * 돌아온 것은 엔진 안내(`engine-notice.ts` 「✅ Claude 회복」)가 한 번 말한다.
 * - 넘겨받은 차례(`handover`)는 늘 붙인다 — 「이미 한 것」을 알리는 줄이라 되풀이가 아니다
 * - 서랍 차례는 부르는 쪽이 이것을 안 묻는다 — 서랍 답은 따로 남는 글이라 차례마다 엔진을 적는다
 * - 기억은 메모리에만 — 봇을 다시 띄우면 첫 답에 한 번 더 붙는다(덜 비싼 쪽)
 */
let lastMarked = '';
export function shouldMark(engine: string, block: Block | null, handover?: number): boolean {
  if (handover !== undefined) return true;
  const key = `${engine}|${block?.since ?? '-'}`;
  if (key === lastMarked) return false;
  lastMarked = key;
  return true;
}
/** 시험용 — 기억을 비운다. */
export function resetMarked(): void { lastMarked = ''; }

/**
 * 대체 엔진이 답했다는 작은 줄(슬랙 context 블록) — 넘겨받았으면 그 줄이 먼저.
 * `handover` 는 Claude 가 이미 한 쓰기 건수(넘겨받지 않았으면 생략).
 */
export function markerLines(o: { model: string; block: Block | null; handover?: number }): string[] {
  const lines: string[] = [];
  void o.model;   // 모델 번호는 표시 줄에 안 쓴다(배관 정보) — 장부에는 그대로 남는다
  if (o.handover !== undefined) {
    lines.push(`↪ Claude 가 하다 멈춰서 GPT 가 이어서 마무리했어요(이미 한 것 ${o.handover}건)`);
  }
  lines.push(`↪ GPT 가 대신 답했어요 — ${claudeWhy(o.block)}`);
  return lines;
}

/** 월 API 크레딧 칸(`claude-api`)이 답했다는 작은 줄 — 「↪ Claude API(Sonnet) 가 답함 · <왜 Claude 가 아닌가>」. */
export function claudeApiMarkerLines(o: { block: Block | null; handover?: number }): string[] {
  const lines: string[] = [];
  if (o.handover !== undefined) {
    lines.push(`↪ Claude 가 하다 멈춰서 Claude API 가 이어서 마무리했어요(이미 한 것 ${o.handover}건)`);
  }
  lines.push(`↪ Claude API 가 대신 답했어요 — ${claudeWhy(o.block)}`);
  return lines;
}

/** GPT 는 막힘이 아니라 실패로 끝났을 수 있다 — 그때는 「응답 실패」. */
function engineWhy(e: Engine, b: Block | null, nowSec: number): string {
  return blockPhrase(WHO[e], b, nowSec);
}

/**
 * agy 칸이 답했다는 작은 줄(6단계) — 「↪ agy 의 <표시 이름> 가 답함 · <무엇이 막혔나>」. 표시 이름은
 * `models.json` 에서(`agyDisplay`). 앞 엔진이 쓰기를 하다 끊겼으면 그 줄이 먼저.
 * `above` 는 이 칸 앞의 엔진들(Claude 는 이 차례의 막힘 `claudeBlock` 으로 말한다).
 */
export function agyMarkerLines(o: {
  display: string; claudeBlock: Block | null; above: readonly Engine[]; st: EngineStateData; nowSec: number;
  handover?: number;
}): string[] {
  const lines: string[] = [];
  // 표시 이름(`o.display`)은 모델 번호와 깊이가 든 이름이라 안 쓴다 — 집안 이름만(`displayFamily`)
  const who = displayFamily(o.display);
  if (o.handover !== undefined) {
    lines.push(`↪ 앞 엔진이 하다 멈춰서 ${who} 가 이어서 마무리했어요(이미 한 것 ${o.handover}건)`);
  }
  const why = o.above.map((e) => (e === 'claude' ? claudeWhy(o.claudeBlock) : engineWhy(e, o.st.engines[e].blocked, o.nowSec)));
  lines.push(`↪ ${who} 가 대신 답했어요 — ${why.join(', ')}`);
  return lines;
}

/** agy 표시 이름(집안 이름 + 판 번호 + 깊이)에서 집안 이름만 — 「Gemini」, 「Claude Sonnet」. 번호와 깊이를 뗀다. */
export function displayFamily(display: string): string {
  const s = display.replace(/^agy 의\s*/, '').replace(/\s*\([^)]*\)\s*$/, '');
  const words = s.split(/\s+/).filter((w) => w && !/\d/.test(w) && !/^T\d*$/.test(w));
  if (/claude/i.test(s)) return /sonnet/i.test(s) ? 'Claude Sonnet' : 'Claude';
  if (/gemini/i.test(s)) return 'Gemini';
  return words[0] || '다른 엔진';
}

/** Claude·GPT 가 돌아오면 이어서 처리할 몫이 남았다는 줄(`needs_full`). */
export const NEEDS_FULL_LINE = '⏸ 이 부분은 Claude 나 GPT 가 돌아오면 이어서 할게요';
/** agy 칸의 명령이 일부 안 됐다는 줄 — 실패 · 허용 목록 밖 · 앞이 실패해 안 돈 것이 있을 때(2026-10-15 검토). */
export const INCOMPLETE_LINE = '⏸ 못 한 일은 Claude 나 GPT 가 돌아오면 이어서 할게요';

/** agy 칸이 안 돌린 명령을 보류 칸의 「안 함」 줄로 — 쓰기가 아니다(`write: false`). */
export function notRunSteps(rung: string, summaries: readonly string[]): TurnStep[] {
  return summaries.map((s, i) => ({
    id: `${rung}-notrun-${i}`, name: `${rung} 명령`, input: s.slice(0, 120), done: false, write: false, notRun: true,
  }));
}

/** 판에서 온 차례가 「조용히」로 답했나 — 그러면 표시 줄도 안 올린다(답이 안 보이는데 줄만 뜬다). */
export function isQuietReply(text: string): boolean {
  return /^\s*\[조용히\]\s*$/.test((text.split('\n')[0] ?? ''));
}

// ---------------------------------------------------------------- 넘겨줄 메모

/** 넘겨줄 메모의 줄 머리 — 세 갈래(2026-10-15 검토 · 오류로 돌아온 것을 「완료」로 넘기면 필요한 일을 건너뛴다). */
const HANDOVER_HEAD: Record<StepState, string> = {
  done: '완료',
  failed: '실패(다시 해도 됨 — 결과를 확인)',
  unknown: '결과 모름 — 먼저 확인',
  notRun: '안 함 — 앞 엔진이 못 돌린 것(필요하면 한다)',
};

/**
 * 쓰기 도구가 돈 뒤 끊긴 차례를 넘길 때 앞에 붙이는 메모 — 이미 한 것(다시 하지 말 것) · 오류로 끝난 것(결과를
 * 확인하고 다시 해도 됨) · 결과를 못 받은 것(먼저 확인). 쓰기가 없으면 빈 글자.
 */
export function handoverNote(steps: readonly TurnStep[], from = 'Claude'): string {
  const writes = steps.filter((s) => s.write || s.notRun);
  if (!writes.some((s) => s.write)) return '';
  return [
    `[앞 엔진(${from})이 이 요청을 처리하다 한도 · 과부하로 끊겼다 — 이어서 마무리한다]`,
    '이미 한 것 — 다시 하지 말 것 · 결과를 못 받은 것은 확인부터 · 실패한 것은 결과를 확인하고 다시 해도 됨:',
    ...writes.map((s) => `- ${HANDOVER_HEAD[stepState(s)]} · ${[s.name, s.input].filter(Boolean).join(' · ')}`),
    '',
  ].join('\n');
}

/** 첨부의 로컬 경로 — 대체 엔진은 파일을 직접 읽는다. */
export function filesNote(files: ReadonlyArray<{ name: string; path: string }>): string {
  if (!files.length) return '';
  return ['', '[첨부 — 이 PC 의 파일 경로(필요하면 읽는다)]', ...files.map((f) => `- ${f.name}: ${f.path}`)].join('\n');
}

/** codex 가 돌린 명령을 보류 칸의 도구 줄로 — 명령은 다 쓰기로 본다(`codexTurn` 과 같은 규칙). */
export function codexSteps(steps: readonly CodexStep[]): TurnStep[] {
  return steps.map((s, i) => ({ id: `codex-${i}`, name: 'GPT 명령', input: s.cmd, done: s.done, write: true,
    ...(s.failed ? { failed: true } : {}) }));
}

/** 재시작으로 끊길 때를 위한 자리표 — GPT 차례는 도는 동안 무엇을 했는지 안 보이므로 「했을 수 있음」으로 둔다. */
export const CODEX_INFLIGHT_STEP: TurnStep = {
  id: 'codex-inflight', name: 'GPT 명령', input: '(GPT 가 이어 받던 차례 — 무엇을 했는지 모름)', done: false, write: true,
};

/**
 * agy 칸이 명령을 실행하는 동안의 자리표 — agy 를 부르는 동안은 아무것도 안 쓰므로 안 붙이고, 명령을
 * 띄우기 직전에만 붙인다(재시작에 끊기면 그 명령은 「결과 모름」).
 */
export function agyRunningStep(rung: string, summary: string): TurnStep {
  return { id: `${rung}-running`, name: `${rung} 명령`, input: `(실행 중 — 결과 모름) ${summary}`.slice(0, 120), done: false, write: true };
}

// ---------------------------------------------------------------- 장부

export interface LedgerEntry {
  /** epoch 초(밀리초까지 소수로) — 세션의 마지막 차례 시각과 견준다. */
  at: number;
  channel: string;
  /** 맡은 엔진 — 다 막혀 모아 두었으면 `none`. */
  engine: Engine | 'none';
  model: string;
  captureId: string;
  /** `ok` · `usage` · `fail` · `hold` · `stopped` */
  outcome: string;
}

/** 장부 자리 — 검사는 `FALLBACK_LEDGER_FILE` 로 옮긴다. */
export function ledgerFile(): string {
  return process.env.FALLBACK_LEDGER_FILE || path.join(__dirname, '..', '.fallback-ledger.jsonl');
}

/** 한 줄 덧붙인다 — **말은 안 싣는다**(칸을 골라 적는다). 실패해도 차례를 막지 않는다. */
export function appendLedger(e: Omit<LedgerEntry, 'at'> & { at?: number }, file: string = ledgerFile()): void {
  const row: LedgerEntry = {
    at: e.at ?? Date.now() / 1000, channel: e.channel, engine: e.engine,
    model: e.model, captureId: e.captureId, outcome: e.outcome,
  };
  try {
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf-8');
  } catch {
    /* 기록이 빠질 뿐 — 차례는 간다 */
  }
}

/** 장부 꼬리만 읽는다 — 쌓여도 차례마다 통째로 안 읽게. */
const LEDGER_TAIL_BYTES = 64 * 1024;

/** 이 방에서 `sinceSec` 뒤에 다른 엔진이 끝까지 처리한 건수. */
export function ledgerServedSince(channel: string, sinceSec: number, file: string = ledgerFile()): number {
  return ledgerTail(file).filter((r) => r?.channel === channel && r.outcome === 'ok' && r.engine !== 'claude'
    && Number(r.at) > sinceSec).length;
}

/**
 * 이 방에서 `sinceSec` 뒤에 장부에 적힌 차례가 있나 — 결과를 안 가린다(답함 · 모아 둠 · 끊김).
 * Claude 를 안 거친 차례는 세션 시각을 안 밀므로, 세션 정리가 이것을 「쓰는 중」으로 센다.
 */
export function ledgerActiveSince(channel: string, sinceSec: number, file: string = ledgerFile()): boolean {
  return ledgerTail(file).some((r) => r?.channel === channel && Number(r.at) > sinceSec);
}

/** 장부 꼬리의 줄들 — 못 읽으면 빈 목록. */
function ledgerTail(file: string): any[] {
  let text = '';
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.min(size, LEDGER_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf-8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const rows: any[] = [];
  for (const l of text.split('\n')) {
    try { rows.push(JSON.parse(l)); } catch { /* 잘린 첫 줄 · 빈 줄 */ }
  }
  return rows;
}

/** Claude 가 돌아온 첫 차례 앞에 붙이는 한 줄. */
export function ledgerNote(n: number): string {
  return n > 0 ? `[Claude 가 막힌 동안 다른 엔진이 처리한 것 — ${n}건 · 자세한 내용은 위 대화방 글]` : '';
}

// ---------------------------------------------------------------- `-engines`

const KIND: Record<string, string> = { usage: '사용량 소진', overload: '과부하', auth: '인증 오류', unknown: '응답 오류' };

function drillLabel(d: Drill): string {
  const parts = [d.claude ? `Claude ${d.claude}` : '', d.codex ? `GPT ${d.codex}` : '',
    d.agyClaude ? `agy Claude ${d.agyClaude}` : '', d.agyGemini ? `Gemini ${d.agyGemini}` : ''].filter(Boolean);
  return `연습 중(${parts.join(' · ')}${d.scope === 'all' ? ' · 예약 일 포함' : ''} · ${formatKst(d.expiresAt)}까지)`;
}

/** 사용률이 15분보다 오래 전에 읽은 값이면 언제 값인지 붙인다 — 파이썬 입구가 믿는 기한(`UTIL_STALE_S`)과 같다. */
export const UTIL_FRESH_SEC = 15 * 60;
export function utilText(label: string, v: number | undefined, at: number | undefined, nowSec: number): string {
  if (typeof v !== 'number') return '';
  const base = `${label} ${Math.round(v * 100)}%`;
  if (typeof at !== 'number' || nowSec - at <= UTIL_FRESH_SEC) return base;
  const min = Math.round((nowSec - at) / 60);
  return `${base}(${min < 120 ? `${min}분` : `${Math.round(min / 60)}시간`} 전 값)`;
}

/** `-engines` 의 답 — 머리 한 줄 + 엔진 넷(막힘 · 풀리는 시각 · 마지막 성공 · 사용률). */
export function engineStatusText(st: EngineStateData, nowSec: number, o: {
  fallback: boolean; notice: boolean; drill: Drill | null; ladder: readonly Engine[]; agy?: boolean;
}): string {
  const head = `🔧 엔진 상태 — DM 폴백 ${o.fallback ? '켜짐' : '꺼짐'} · agy 칸 ${o.agy ? '켜짐' : '꺼짐'}`
    + ` · 엔진 안내 ${o.notice ? '켜짐' : '꺼짐'} · ${o.drill ? drillLabel(o.drill) : '연습 없음'}`;
  const lines = ENGINES.map((e) => {
    const r = st.engines[e];
    const b = r.blocked;
    const live = b && b.until !== null && b.until > nowSec;
    const state = live
      ? `막힘(${KIND[b!.kind] ?? b!.kind} · ${b!.untilKnown ? '풀림' : '다시 확인'} ${formatKst(b!.until!)})`
      : '막힘 없음';
    const ok = r.lastOkAt ? `마지막 성공 ${formatKst(r.lastOkAt)}` : '마지막 성공 없음';
    const util = [
      utilText('5시간', r.util?.five_hour, r.util?.five_hour_at ?? r.util?.at, nowSec),
      utilText('7일', r.util?.seven_day, r.util?.seven_day_at ?? r.util?.at, nowSec),
    ].filter(Boolean);
    const off = o.ladder.includes(e) ? [] : ['DM 사다리 밖'];
    return `• ${SHORT[e]} — ${[state, ok, ...util, ...off].join(' · ')}`;
  });
  return [head, ...lines].join('\n');
}
