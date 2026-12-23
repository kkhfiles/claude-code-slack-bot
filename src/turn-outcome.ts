/**
 * 차례 하나가 **어떻게 끝났나 · 무엇을 돌렸나** (2026-10-14 · 보류 v2).
 *
 * 밀린 것을 다시 돌리는 드레인이 두 가지를 몰랐다.
 *   - **끝이 어땠나** — 대화 처리기(`handleMessage`)가 결과를 안에서 삼켜, 다시 돌린 것이 또 한도에
 *     막혀도 드레인은 다음 것을 집었다(건마다 시도 횟수만 탔다)
 *   - **무엇을 이미 했나** — 쓰기 도구가 돈 뒤 한도에 끊긴 차례를 처음부터 다시 돌리면 같은 쓰기가
 *     두 번 들어간다(업무 둘 · 진행 로그 둘)
 *
 * 그래서 차례가 도는 동안 도구 호출을 한 줄씩 적고(`StepLog`), 끝에서 결과를 부른 쪽에 돌려준다.
 * **판정은 이벤트만 본다** — 모델이 쓴 글은 안 읽는다(한도를 이야기한 글이 한도로 둔갑한다).
 */
import type { Block } from './engine-state';

/** `cut` — 새 말씀이 답 전에 끊음. 오류는 아니지만 **끝난 것도 아니다**(2026-12-23) — `ok` 로 적어 캡처가 「정상 끝」으로 닫혔다. */
export type TurnResult = 'ok' | 'limited' | 'overload' | 'error' | 'cut';

export interface TurnStep {
  /** `tool_use` 의 id — 결과(`tool_result`)와 짝을 맞춘다. */
  id: string;
  name: string;
  /** 무엇에 썼나 한 줄(≤ `STEP_INPUT_MAX`) — 파일 내용은 안 싣는다. */
  input: string;
  /** 결과가 성공으로 돌아왔나. 안 돌아온 것은 「했는지 모름」이다. */
  done: boolean;
  /**
   * 결과가 **오류로** 돌아왔나(Claude `tool_result.is_error` · codex 종료 코드 · 상태) — 「완료」로 넘기면
   * 다음 엔진이 필요한 일을 건너뛴다(2026-10-15 검토). 없으면(옛 기록) 거짓으로 본다.
   */
  failed?: boolean;
  /**
   * 안 돌린 것 — agy 칸이 낸 명령 중 허용 목록 밖이거나 앞이 실패해 멈춘 것(2026-10-15 검토). 쓰기가 아니므로
   * `write` 는 거짓이고, 보류 칸에는 「안 함」으로 실린다(다음 엔진이 남은 몫을 안다).
   */
  notRun?: boolean;
  /** 쓰기를 할 수 있는 도구인가(`isWriteTool`). */
  write: boolean;
}

export interface TurnOutcome {
  outcome: TurnResult;
  /** 답을 낸 엔진 — Claude 가 막혀 DM 폴백이 받았으면 `codex`(5단계) · agy 칸이면 `agy-claude` · `agy-gemini`(6단계). */
  engine: 'claude' | 'claude-api' | 'codex' | 'agy-claude' | 'agy-gemini';
  steps: TurnStep[];
  /** 쓰기를 할 수 있는 도구가 하나라도 **시작했나** — 결과가 안 왔어도 셈(했을 수 있다). */
  writeRan: boolean;
  sessionId?: string;
  captureId?: string;
}

/**
 * 읽기만 하는 도구 — 이 밖은 전부 쓰기로 본다(`Bash` · `Edit` · `Write` · `Task` · `Skill` ·
 * `mcp__*` · 모르는 이름). **모르면 쓰기 쪽이다** — 쓰기를 읽기로 잘못 보면 두 번 쓰고,
 * 읽기를 쓰기로 잘못 보면 이어 가기가 한 번 더 확인할 뿐이다.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TodoRead', 'NotebookRead',
]);

export function isWriteTool(name: string): boolean {
  return !READ_ONLY_TOOLS.has(name);
}

export const STEP_INPUT_MAX = 120;
/** 한 차례에 적는 도구 수 상한 — 폭주한 차례가 기록을 끝없이 늘리지 않게. */
export const STEP_MAX = 60;

/** 내용을 싣는 칸 — 한 줄 요약에 넣지 않는다(파일 본문 · 바꿀 글 · 프롬프트). */
const BODY_KEYS = new Set(['content', 'text', 'body', 'new_string', 'old_string', 'edits', 'prompt',
  'new_source', 'markdown', 'data']);

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** 도구 입력을 한 줄로 — 무엇에 썼는지만. */
export function summarizeInput(name: string, input: any): string {
  if (!input || typeof input !== 'object') return '';
  const pick = (k: string) => (typeof input[k] === 'string' ? input[k] : '');
  let s = '';
  switch (name) {
    case 'Bash': s = pick('command'); break;
    case 'Edit': case 'MultiEdit': case 'Write': case 'Read': s = pick('file_path'); break;
    case 'NotebookEdit': case 'NotebookRead': s = pick('notebook_path'); break;
    case 'Grep': case 'Glob': s = pick('pattern'); break;
    case 'Task': case 'Agent': s = pick('description'); break;
    case 'Skill': s = [pick('skill'), pick('args')].filter(Boolean).join(' '); break;
    case 'WebFetch': s = pick('url'); break;
    case 'WebSearch': s = pick('query'); break;
    default: {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(input)) {
        if (BODY_KEYS.has(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          parts.push(`${k}=${clip(String(v), 40)}`);
        }
      }
      s = parts.join(' ');
    }
  }
  return clip(s, STEP_INPUT_MAX);
}

/**
 * 차례가 도는 동안 도구 호출을 적는다. 이벤트를 하나씩 넘긴다(`see`).
 *
 * - `assistant` 의 `tool_use` — 새 도구(같은 id 는 한 번만)
 * - `user` 의 `tool_result` — 그 도구가 끝남
 */
export class StepLog {
  readonly steps: TurnStep[] = [];
  private byId = new Map<string, TurnStep>();

  /** 이벤트 하나를 본다. **새 도구가 시작했으면 `true`** — 부르는 쪽이 기록을 고쳐 쓰는 신호다. */
  see(ev: any): boolean {
    let started = false;
    try {
      const parts = ev?.message?.content;
      if (!Array.isArray(parts)) return false;
      if (ev.type === 'assistant') {
        for (const p of parts) {
          if (p?.type !== 'tool_use' || typeof p.id !== 'string' || this.byId.has(p.id)) continue;
          if (this.steps.length >= STEP_MAX) continue;
          const name = String(p.name ?? '');
          const step: TurnStep = {
            id: p.id, name, input: summarizeInput(name, p.input), done: false, write: isWriteTool(name),
          };
          this.steps.push(step);
          this.byId.set(p.id, step);
          started = true;
        }
      } else if (ev.type === 'user') {
        for (const p of parts) {
          if (p?.type !== 'tool_result') continue;
          const step = this.byId.get(String(p.tool_use_id ?? ''));
          if (!step) continue;
          // 오류로 돌아온 것은 「완료」가 아니다 — 다음 엔진이 결과를 확인하고 다시 할 수 있게 갈라 둔다.
          if (p.is_error === true) step.failed = true;
          else step.done = true;
        }
      }
    } catch {
      /* 기록은 차례의 일부가 아니다 — 터져도 차례는 간다 */
    }
    return started;
  }

  get writeRan(): boolean {
    return this.steps.some((s) => s.write);
  }
}

/** 도구 하나의 끝 — 완료 · 실패(오류로 돌아옴) · 결과 모름(안 돌아옴) · 안 함(안 돌림). */
export type StepState = 'done' | 'failed' | 'unknown' | 'notRun';

export function stepState(s: Pick<TurnStep, 'done' | 'failed' | 'notRun'>): StepState {
  return s.notRun ? 'notRun' : s.failed ? 'failed' : s.done ? 'done' : 'unknown';
}

/** 보류 칸에 적는 머리 — 「완료」 · 「실패」 · 「결과 모름」 · 「안 함」(옛 기록의 두 낱말은 그대로 읽힌다). */
const STEP_HEAD: Record<StepState, string> = { done: '완료', failed: '실패', unknown: '결과 모름', notRun: '안 함' };

/** 쓰기 도구 한 줄 — 「완료 · Bash · …」 · 「실패 · Bash · …」 · 「결과 모름 · Bash · …」 · 「안 함 · …」. */
export function stepLine(s: TurnStep): string {
  return [STEP_HEAD[stepState(s)], s.name, s.input].filter(Boolean).join(' · ');
}

/** 이어 갈 때 넘길 「이미 한 것」 — 쓰기 도구와 안 돌린 것(읽기는 다시 해도 된다). */
export function doneStepLines(steps: readonly TurnStep[]): string[] {
  return steps.filter((s) => s.write || s.notRun).map(stepLine);
}

/** 막힘(있으면)과 오류 여부로 결과를 정한다 — 과부하는 한도와 따로 센다. */
export function outcomeFrom(block: Block | null, error: boolean): TurnResult {
  if (block) return block.kind === 'overload' ? 'overload' : 'limited';
  return error ? 'error' : 'ok';
}

/** 다시 막혔나 — 드레인이 멈추는 조건. */
export function isHeldOutcome(o: { outcome?: TurnResult } | undefined | void): boolean {
  return !!o && (o.outcome === 'limited' || o.outcome === 'overload');
}

/**
 * 메일 후보 차례가 막혀 아무것도 못 하고 끝났나 — 폴러는 표시를 안 옮기고 풀린 뒤 같은 메일을 다시 읽는다(`runMailPoll`).
 * 그래서 머리 줄도 안 올린다(`askFromBoard`) — 12/21 08:06~09:35 에 모든 엔진이 막힌 동안 답 없는 「📬 새 메일 — …」 한 줄이
 * 10분마다 열 번 나갔다(work-assistant TSK-141.161). 두 곳이 같은 자로 재야 한쪽만 하고 사라지는 메일이 안 생긴다.
 */
export function mailReadsAgain(out: TurnOutcome): boolean {
  return isHeldOutcome(out) && !out.writeRan && out.engine === 'claude';
}

/**
 * DM 차례가 끝난 뒤 봇이 그 차례의 캡처를 닫는가(2026-12-03 실장님 결정 「캡처줄 — 둘다」 중 봇 몫).
 *
 * 캡처는 `tasks.py` 쓰기나 `inbox resolve` 가 있어야 닫히는데, 세션 지시나 말씀 장부, 답 장부만 쓴 차례는
 * 그 둘을 안 불러 캡처 큐에 열린 채 남았다(12/03 조사 — 열린 56건 중 48건이 정상으로 끝난 차례). 서랍 차례는
 * 봇이 끝에 닫는다(`closeDrawerCapture`, 11/04) — DM 차례도 같은 길로 닫는다(`closeDmCapture`, `--if-open`).
 *
 * 닫는 것은 **정상으로 끝난 DM 차례**뿐이다(대체 엔진이 답한 것 포함 — 결과가 `ok` 면 됨). 아래는 닫지 않는다.
 * - 오류, 한도 막힘, 과부하, 모아 둔 요청(보류) — 결과가 `ok` 가 아니다. 다시 돌릴 것이 사라지면 안 된다
 * - 사람이 끊은 차례(`-stop`) — 끝까지 안 갔다
 * - 새 말씀에 끊긴 차례(`cut`) — 이어받은 차례가 답하면 그 차례가 닫는다(`settleCut`)
 * - 실패 표시를 남긴 차례 — 드레인이 그 표시로 다시 돌린다
 * - 서랍 차례 — 서랍 쪽이 제 사유로 닫는다(`askFromDrawer` 의 `closeDrawerCapture`)
 * - 메일 후보 차례 — 판정이 다 쌓이면 파이썬이 닫는다(`mail.py close_capture_if_done`). 물음이 남은 캡처는
 *   일부러 열어 둔다
 * - DM 이 아닌 방 — 이번 결정의 범위 밖이다
 * - 실장님 손을 기다리며 멈춘 차례(도구 허락 버튼, 계획 모드 실행 버튼) — 결과는 ok 지만 일은 안 끝났고, 허락 뒤 재개는
 *   새 차례라 원래 캡처를 다시 잇지 않는다(12/03 독립 검토)
 */
export function closesTurnCapture(t: {
  captureId: string; isDM: boolean; drawer?: boolean; mail?: boolean;
  outcome: TurnResult; stopped: boolean; failMarked: boolean; awaitingUser?: boolean;
}): boolean {
  return !!t.captureId && t.isDM && !t.drawer && !t.mail
    && t.outcome === 'ok' && !t.stopped && !t.failMarked && !t.awaitingUser;
}
