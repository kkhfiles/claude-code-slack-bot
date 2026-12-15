/**
 * 세나 교훈 층 둘째 조각 — 서랍과 슬랙 DM 차례 말 끝에 활성 교훈 몇 줄을 싣는다(work-assistant TSK-141.38,
 * 시안 `P:/d/sena-week-20261214/u7-lessons-draft.md` 4-4, 미리보기 `lessons-live-preview.md`).
 *
 * **글은 파이썬이 정한다**(`bin/sena_lessons.py render --surface chat`) — 고르는 법, 줄과 글자 상한, 번호를 빼는 것, 「참고만」 머리가
 * 거기 한 곳에 있다. 봇은 나르기만 한다. 계약: 표준 출력에 붙일 글 그대로, 없으면 빈 출력, rc 0.
 *
 * **스위치** `~/.claude/state/stanley/sena-switches.json` 의 `"lessons_live": true` 일 때만(파이썬 `sena_results.switch` 와 같은 규칙).
 * 꺼져 있으면 파이썬을 띄우지도 않고 빈 글 — 차례 말이 지금과 글자 하나 다르지 않다. 차례마다 새로 읽어 재시작 없이 켜고 끈다.
 *
 * **차례 말 끝(turnNote)에 싣고 시스템 프롬프트에는 안 싣는다** — 시스템 프롬프트(`appendSystemPrompt`)는 미리 띄운 세션의 옵션
 * 지문에 들어가 한 글자만 달라도 미리 띄운 세션을 못 쓰고, 이어 가는 세션은 첫 차례 것을 고정한다(`identity-note.ts`). 기억 카드와
 * 같은 자리다. 미리 꺼내 붙이기와 나란히 돌고 늦거나(`LESSONS_MS`) 실패하면 빈 글 — 차례는 넘어지지 않는다.
 */
import fs from 'node:fs';
import { switchesFile } from './defer-catch';
import { runTasks } from './work-assistant';

export const LESSONS_SWITCH = 'lessons_live';
export const LESSONS_MS = 2500;

/** 스위치가 켜졌나 — 파일이 없거나 못 읽거나 값이 `true` 가 아니면 꺼짐. */
export function lessonsLiveOn(file = switchesFile()): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return !!v && typeof v === 'object' && v[LESSONS_SWITCH] === true;
  } catch {
    return false;
  }
}

/** 차례 말 끝에 붙일 교훈 칸 — 꺼졌거나 늦거나 실패하면 빈 글. */
export async function lessonsNote(run = runTasks, on: () => boolean = lessonsLiveOn, ms = LESSONS_MS): Promise<string> {
  if (!on()) return '';
  return Promise.race([
    // Windows 파이썬은 줄 끝을 \r\n 으로 낸다 — 차례 말의 다른 줄과 같게 \n 으로
    run(['render', '--surface', 'chat'], ms, 'bin/sena_lessons.py')
      .then((r) => (r.code === 0 ? r.stdout.replace(/\r\n?/g, '\n').trim() : ''), () => ''),
    new Promise<string>((res) => { setTimeout(() => res(''), ms).unref?.(); }),
  ]);
}
