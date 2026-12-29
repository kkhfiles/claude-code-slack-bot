/**
 * 소식이 끊긴 Claude 흐름을 끊는다 — 대화 차례가 끝나지 않고 매달리던 것(work-assistant TSK-141.161 · L1 「응답 없음」).
 *
 * **왜** — Claude 가 아무 소식 없이 멈추면 `for await` 가 끝없이 기다렸다. DM 은 답이 없고, 서랍은 판 단추까지 서고, 메일 점검이 멈췄다.
 *
 * **무엇을 재나 — 모델을 기다리는 구간의 침묵만.**
 *   - 시작 뒤 첫 소식 전, 도구 결과가 다 돌아온 뒤 → 모델을 기다리는 구간. 이 구간에서 `ms` 동안 진전이 없으면 끊는다
 *   - 도구가 도는 동안(맨 위 `tool_use` 뒤 그 `tool_result` 전 — 하위 에이전트도 도구 하나다) → 조용한 것이 정상이라 안 잰다
 *   - 결과 뒤 → 답이 나간 차례다. 뒤에 돌려 둔 하위 에이전트를 기다리는 침묵이라 안 잰다. 다시 소식이 오면 그때부터 잰다
 *
 * **진전이 아닌 것** — 연결 실패 때 SDK 가 되풀이해 내는 재시도 알림(`system`/`api_retry`)과 그 밖의 시스템 알림(훅, 상태).
 * 시스템 알림 가운데 시작(`init`)과 압축 경계(`compact_boundary`), 압축 시작(`status`)만 진전으로 센다.
 *
 * **값 — 5분.** 운영 관찰 기록 `turn_timing`(2026-11-03~12-29, 정상으로 끝난 차례 1,052개)의 모델 기다림 6,030구간에서 가장 긴 것이
 * 202초, 다음이 107초, 99%가 15.8초다. 300초를 넘긴 구간은 없다. 그 기록은 메시지 사이를 재고 이 시계는 조각 글(`stream_event`)도
 * 진전으로 세므로 실제 여유는 더 크다. 바꾸는 문은 `.env` 의 `TURN_STALL_MS`(밀리초, `0` 이면 끔).
 *
 * **끊어도 흐름이 안 닫힐 수 있다** — 그래서 끊으라고 알린 뒤 흐름이 닫히기를 기다리지 않고 바로 끝낸다(이벤트 기다림 자체를 경주시킴).
 * 타이머는 이벤트마다 지운다.
 */

export const STALL_DEFAULT_MS = 5 * 60 * 1000;

/** 모델을 기다리다 끊는 시간(밀리초) — `TURN_STALL_MS=0` 이면 끔. */
export function stallMs(): number {
  const raw = process.env.TURN_STALL_MS;
  if (raw === undefined || raw.trim() === '') return STALL_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : STALL_DEFAULT_MS;
}

export type StallPhase = 'model' | 'tool' | 'idle';

/** 이벤트를 보고 지금이 어느 구간인지와 그 이벤트가 진전인지 가른다. */
export class StallGate {
  private open = new Set<string>();
  private answered = false;

  get phase(): StallPhase {
    return this.open.size ? 'tool' : this.answered ? 'idle' : 'model';
  }

  /** 이벤트 하나 — 진전이면 참. */
  see(ev: any): boolean {
    const type = ev?.type;
    if (type === 'system') {
      return ev.subtype === 'init' || ev.subtype === 'compact_boundary' || ev.subtype === 'status';
    }
    if (type === 'result') {
      this.answered = true;
      this.open.clear();
      return true;
    }
    // 한도 알림(`rate_limit_event`)은 진전이 아니다 — 재시도마다 올 수 있고, 정상이면 곧바로 조각 글이 뒤따른다
    if (type !== 'assistant' && type !== 'user' && type !== 'stream_event') return false;
    // 하위 에이전트 안쪽의 메시지는 구간을 안 바꾼다 — 답한 뒤에 오는 것(뒤에 돌린 에이전트)이 시계를 다시 켜면 답이 두 번 나간다
    if (ev.parent_tool_use_id) return true;
    this.answered = false;
    const parts: any[] = Array.isArray(ev?.message?.content) ? ev.message.content : [];
    if (type === 'assistant') {
      for (const p of parts) if (p?.type === 'tool_use' && p.id) this.open.add(p.id);
    } else if (type === 'user') {
      for (const p of parts) if (p?.type === 'tool_result') this.open.delete(p.tool_use_id);
    }
    return true;
  }
}

export interface StallInfo { silentMs: number; phase: StallPhase }

/**
 * 흐름을 그대로 내보내다가, 모델을 기다리는 구간에서 `ms` 동안 진전이 없으면 `onStall` 을 부르고 끝낸다.
 * `onStall` 이 흐름을 끊는다(`interrupt()`). 끊긴 흐름이 닫히기를 기다리지 않는다.
 */
export async function* watchStall<T>(
  src: AsyncIterable<T>, ms: number, onStall: (info: StallInfo) => void, now: () => number = Date.now,
): AsyncGenerator<T, void, undefined> {
  if (!(ms > 0)) { yield* src; return; }
  const it = src[Symbol.asyncIterator]();
  const gate = new StallGate();
  let waitFrom = now();
  let finished = false;
  try {
    for (;;) {
      const next = it.next();
      let r: IteratorResult<T>;
      if (gate.phase === 'model') {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<'stall'>((resolve) => {
          timer = setTimeout(() => resolve('stall'), Math.max(0, waitFrom + ms - now()));
        });
        let won: IteratorResult<T> | 'stall';
        try { won = await Promise.race([next, timeout]); } finally { clearTimeout(timer); }
        if (won === 'stall') {
          next.catch(() => { /* 끊긴 흐름이 나중에 던지는 것 */ });
          onStall({ silentMs: now() - waitFrom, phase: gate.phase });
          return;
        }
        r = won;
      } else {
        r = await next;
      }
      if (r.done) { finished = true; return; }
      const progress = gate.see(r.value);
      yield r.value;
      // 받는 쪽이 이 이벤트를 처리한 시간은 침묵에 안 넣는다
      if (progress) waitFrom = now();
    }
  } finally {
    // 다 못 읽고 나가면 흐름을 닫으라고만 알린다 — 닫히기를 기다리면 안 닫히는 흐름에 다시 매달린다
    if (!finished) void Promise.resolve().then(() => it.return?.()).catch(() => { /* 이미 닫힘 */ });
  }
}
