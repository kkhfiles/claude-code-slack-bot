/**
 * 실장님 작업 중이면 예약 세션의 Claude 1차를 안 띄운다 — 판정은 work-assistant `bin/sena_busy.py --hold` 한 곳(2026-12-10 실장님
 * 「내가 작업하는 중일 때 … 세나 작업의 크기를 가늠해서 크레딧으로 돌리든 코덱스로 돌리든」, work-assistant TSK-141.10).
 *
 * 12/08 밤(98%)과 12/10 15시대(96%)에 세나 일과 실장님 창이 같은 Claude 5시간 한도를 나눠 쓰다 함께 멈췄다. 봇 예약은 그때까지
 * 사용률 문턱이 없어 100%까지 돌았다. hold 는 파이썬 판단(`sena_busy.judge` — 터미널 간격, 달력 회의, 5시간 사용률과 초기화를 함께
 * 보고 예약 일은 작은 일로 봄, 스위치 busy_route, 오늘 예산 안 Claude 크레딧 키가 있으면 안 함)이 「Claude 밖으로」일 때만 참이고,
 * 참이면 `spawnOrFallback` 이 Claude 막힘과 같은 자리에서 다음 엔진으로 넘긴다. 판단을 여기서 다시 짜지 않는다(크레딧 물길
 * `credit-route.ts` 와 같은 원칙).
 *
 * - **켜는 문 `BUSY_HOLD=on`**(기본 꺼짐) — 켜도 파이썬 스위치가 꺼져 있으면 hold 는 늘 거짓
 * - **기다리지 않는다** — 들고 있는 답을 주고 60초가 지났으면 뒤에서 다시 묻는다. 처음과 3분 넘은 답은 거짓(지금대로)
 * - **못 물으면 거짓** — 명령 실패, 시간 초과, 모양이 틀린 답
 * - **DM 차례는 안 본다** — 실장님이 직접 보낸 말이라 답의 질을 바꾸는 선택이 남아 있다(결정 대기)
 */
import { Logger } from './logger';
import { runTasks } from './work-assistant';

const logger = new Logger('BusyHold');

export const REFRESH_MS = 60_000;
export const STALE_MS = 3 * REFRESH_MS;
export const ASK_TIMEOUT_MS = 20_000;

/** 파이썬 판정을 부르는 손잡이 — **시험이 바꿔 끼운다**. 표준 출력 글(실패면 `null`). */
export const runner = {
  ask(): Promise<string | null> {
    return runTasks(['--hold'], ASK_TIMEOUT_MS, 'bin/sena_busy.py')
      .then((r) => (r.code === 0 ? r.stdout : null), () => null);
  },
};

/** `--hold` 의 마지막 줄을 읽는다 — `{"hold": true}` 일 때만 참. */
export function parseHold(out: string | null): boolean {
  if (!out) return false;
  const line = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
  try { return JSON.parse(line)?.hold === true; } catch { return false; }
}

let have: { hold: boolean; at: number } | null = null;
let asking: Promise<void> | null = null;

function refresh(): Promise<void> {
  if (asking) return asking;
  asking = runner.ask().then((out) => {
    const hold = parseHold(out);
    if (hold !== (have?.hold ?? false)) logger.info(hold ? '실장님 작업 중 — 예약 세션의 Claude 1차를 쉼' : '예약 세션의 Claude 1차를 다시 띄움');
    have = { hold, at: Date.now() };
  }, () => { have = { hold: false, at: Date.now() }; }).finally(() => { asking = null; });
  return asking;
}

/** 지금 예약 세션의 Claude 1차를 쉬나. */
export function busyHold(): boolean {
  if (process.env.BUSY_HOLD !== 'on') return false;
  if (!have || Date.now() - have.at > REFRESH_MS) void refresh();
  return !!have && have.hold && Date.now() - have.at <= STALE_MS;
}

/** 시험용 — 뒤에서 묻는 중이면 끝을 기다린다. */
export function settle(): Promise<void> { return asking ?? Promise.resolve(); }

/** 시험용 — 들고 있는 답을 버린다(`at` 을 주면 그 시각에 물은 답으로 둔다). */
export function resetBusyHold(hold?: boolean, at = Date.now()): void { have = hold === undefined ? null : { hold, at }; }
