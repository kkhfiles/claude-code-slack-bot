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
 * - **띄우기 전에 답을 기다린다**(2026-12-17, 상한 `WAIT_MS`) — 전에는 들고 있는 답을 주고 뒤에서 다시 물었다. 묻는 때가 세션을 띄우는
 *   순간뿐이라 혼자 뜨는 예약은 늘 「처음이라 거짓」을 받았다. 12/16 19:30:00 카드 요약이 Claude 로 떴고 「쉼」 판정은 19:30:04 에
 *   나왔다(켠 뒤 실제로 쉰 것 0건, work-assistant TSK-141.72). 60초 안의 답은 다시 묻지 않고 그대로 쓴다
 * - **못 물으면 거짓** — 상한을 넘김, 명령 실패, 시간 초과, 모양이 틀린 답. 예약 일은 멎지 않고 Claude 로 간다
 * - **DM 차례는 안 본다** — 실장님이 직접 보낸 말이라 답의 질을 바꾸는 선택이 남아 있다(결정 대기)
 */
import { Logger } from './logger';
import { runTasks } from './work-assistant';

const logger = new Logger('BusyHold');

export const REFRESH_MS = 60_000;
export const ASK_TIMEOUT_MS = 20_000;
/** 세션을 띄우기 전에 답을 기다리는 상한 — 운영에서 답까지 3.5초와 3.8초 걸렸다(12/16 19:30, 22:00). */
export const WAIT_MS = 10_000;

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

/** 지금 예약 세션의 Claude 1차를 쉬나 — 60초 안의 답이 없으면 물어서 기다린다. `waitMs` 를 넘기면 거짓(던지지 않음). */
export async function busyHold(waitMs = WAIT_MS): Promise<boolean> {
  if (process.env.BUSY_HOLD !== 'on') return false;
  if (have && Date.now() - have.at <= REFRESH_MS) return have.hold;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), waitMs); });
  const got = await Promise.race([refresh(), late]);
  clearTimeout(timer);
  if (got === 'late') {
    logger.warn(`판정이 ${waitMs}ms 안에 안 옴 — 예약 세션을 그대로 띄움`);
    return false;
  }
  return have?.hold ?? false;
}

/** 시험용 — 뒤에서 묻는 중이면 끝을 기다린다. */
export function settle(): Promise<void> { return asking ?? Promise.resolve(); }

/** 시험용 — 들고 있는 답을 버린다(`at` 을 주면 그 시각에 물은 답으로 둔다). */
export function resetBusyHold(hold?: boolean, at = Date.now()): void { have = hold === undefined ? null : { hold, at }; }
