/**
 * 세나 관제판 — 슬랙과 서랍, 메일 차례가 다른 세나가 하는 일과 최근 판단을 알고 시작하게(2026-12-16, work-assistant `bin/sena_control.py`).
 *
 * 슬랙 댓글마다 세션이 따로라 같은 때 도는 세나끼리 서로를 몰랐다. 12/16 아침 한 세션이 일정 조회 오류를 「일로 올리지 않음」으로 닫았는데
 * 17분 뒤 다른 댓글의 세나가 같은 오류를 고치는 세션을 열었다.
 *
 * **글은 파이썬이 정한다**(`sena_control.py note`) — 어느 장부를 읽고 무엇을 몇 줄 실을지는 거기 한 곳. 봇은 나르기만 하고, 슬랙에서 읽어 붙이는
 * 글(`dm-context.ts`)과 같은 개인 글 문을 줄마다 한 번 더 거친다.
 *
 * **차례의 시작과 끝은 새로 안 적는다** — 세나 일지(`episodes.ts`)가 이미 두 줄을 남긴다. 같은 사실을 두 장부에 적으면 어긋난다. 관제판은 그 줄을
 * 읽고, 봇은 시작 줄에 제 프로세스 번호만 더한다(`control_write` — 다시 떠서 끝을 못 적은 차례를 관제판이 걷게).
 *
 * **답을 늦추지 않는다** — 다른 준비(미리 꺼내기, 교훈)와 나란히 돌고 `CONTROL_MS` 안에 안 오면 안 붙인다. 총괄의 재기(`overseer_log`)는 차례를 띄운
 * 뒤에 따로 돌고 결과를 기다리지 않는다.
 *
 * 스위치는 `sena-switches.json` 의 control_note, control_write, overseer_log — 값이 `true` 일 때만. 꺼지면 파이썬도 안 띄우고 차례 말과 일지가
 * 지금과 글자 하나 다르지 않다.
 */
import { CONTROL_NOTE, OVERSEER_LOG, controlOn } from './control-switch';
import { Logger } from './logger';
import { runTasks } from './work-assistant';

const logger = new Logger('ControlNote');

/** 붙일 글을 기다리는 상한 — 12/16 이 PC 에서 파이썬을 띄워 글이 나오기까지 0.2초 안팎 */
export const CONTROL_MS = 1000;
const OVERSEER_MS = 20_000;

const args = (ep: string, session?: string) => [...(ep ? ['--ep', ep] : []), ...(session ? ['--session', session] : [])];

export interface ControlNoteOpts {
  /** 이 차례의 일지 번호 — 제 차례를 빼고, 받은 말에 걸리는 판단을 먼저 고르게 */
  ep: string;
  /** 이어 가는 세션 번호 — 제 세션이 한 일과 말을 뺀다 */
  session?: string;
  /** 개인 글 조각이 들었나(`privacy-guard.ts` `containsPrivate`) — 든 줄은 뺀다 */
  isPrivate: (text: string) => boolean;
}

/** 차례 앞에 붙일 관제판 글 — 꺼졌거나, 늦거나, 실패하면 빈 글. */
export async function controlNote(
  o: ControlNoteOpts, run = runTasks, on: () => boolean = () => controlOn(CONTROL_NOTE), ms = CONTROL_MS,
): Promise<string> {
  if (!on()) return '';
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((res) => {
    timer = setTimeout(() => { logger.warn('관제판 글을 제때 못 받아 안 붙입니다', { ms }); res(''); }, ms);
  });
  try {
    // 프로세스 끊기(`taskkill`)는 봇을 잠깐 멈추므로 기다림 상한보다 넉넉히 — 늦은 글은 버릴 뿐이다
    const text = await Promise.race([
      run(['note', ...args(o.ep, o.session)], ms * 10, 'bin/sena_control.py')
        .then((r) => (r.code === 0 ? r.stdout.replace(/\r\n?/g, '\n').trim() : ''), () => ''),
      late,
    ]);
    const lines = text.split('\n').filter((line) => !o.isPrivate(line));
    return lines.some((line) => line.startsWith('- ')) ? lines.join('\n') : '';      // 항목이 다 빠졌으면 머리와 안내만 싣지 않는다
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 총괄의 「정할 것만 적기」 — 이 말씀이 도는 일이나 최근 판단과 겹치는지 재어 장부에 한 줄. 기다리지 않고 실패도 조용히. */
export function observeTurn(
  ep: string, session: string | undefined, run = runTasks, on: () => boolean = () => controlOn(OVERSEER_LOG),
): void {
  if (!ep || !on()) return;
  try {
    void Promise.resolve(run(['turn', ...args(ep, session)], OVERSEER_MS, 'bin/sena_overseer.py')).catch(() => { /* 적기가 빠질 뿐 */ });
  } catch { /* 적기가 빠질 뿐 */ }
}
