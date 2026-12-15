/**
 * 새 DM 이 끊은 차례의 결과를 오류로 셀지 정하고, 끊긴 차례를 다음 차례에 넘긴다 (2026-12-14 · 사고 ic-20261214-1,
 * 2026-12-15 답 전 끊김).
 *
 * 같은 대화에 새 DM 이 오면 봇이 앞 차례를 끊는다(`interrupt`). 그러면 SDK 래퍼가 중단 예외를 `error_timeout`
 * 결과로 하나 만든다(`sdk-handler.ts`). `is_error` 만 보고 세면 상태 줄이 「❌ 오류 발생」으로 끝난다.
 * - 12/11 08:40 — 앞 차례가 답을 막 끝낸 뒤라 답과 「❌ 오류 발생」이 같이 나감
 * - 12/15 13:15 — 앞 차례가 업무 등록과 일정 조사를 하다 끊겨 답 없이 「❌ 오류 발생」만 남음. 앞 말씀
 *   (「업무로 등록해둘 것」)은 등록까지 됐는데 실장님은 실패로 읽음
 *
 * **새 DM 이 끊어서 생긴 중단 결과는 오류가 아니다** — 성공 뒤든 답 전이든. 답 전에 끊긴 차례는 다음 차례가
 * 이어 받는다(`supersededNote`). 새 DM 없이 온 중단과 실제 실행 오류는 그대로 오류다.
 */
import { doneStepLines, type TurnStep } from './turn-outcome';

export interface ResultLike {
  subtype?: string;
  is_error?: boolean;
}

/**
 * `ok` 성공 · `error` 오류로 셈 · `abort-after-success` 성공 뒤 새 DM 중단이라 안 셈 ·
 * `superseded` 답 전에 새 DM 이 끊음 — 오류로 안 세고 다음 차례가 이어 받음
 */
export type ResultVerdict = 'ok' | 'error' | 'abort-after-success' | 'superseded';

export class TurnErrorTally {
  /** 성공 결과를 받았나 — 끊는 쪽이 이어 받을지 정할 때도 본다 */
  succeeded = false;
  /** 오류로 센 결과가 하나라도 있었나 */
  error = false;

  /** 결과 하나를 본다. `superseded` — 새 DM 이 이 차례를 끊었나(결과를 받는 그때 기준) */
  see(r: ResultLike, superseded: boolean): ResultVerdict {
    if (!r.is_error) {
      if (r.subtype === 'success') this.succeeded = true;
      return 'ok';
    }
    if (superseded && r.subtype === 'error_timeout') return this.succeeded ? 'abort-after-success' : 'superseded';
    this.error = true;
    return 'error';
  }
}

/** 끊긴 앞 차례 — 사람이 친 말과 돈 도구 */
export interface CutTurn {
  text: string;
  steps: readonly TurnStep[];
}

/** 앞 말씀을 프롬프트에 옮길 때의 상한 — 긴 붙여넣기가 새 말씀을 덮지 않게 */
const CUT_TEXT_MAX = 600;

/**
 * 답 전에 끊긴 앞 차례를 새 차례 앞에 붙이는 메모. 끊긴 차례는 끝까지 안 가서 세션의 이어 갈 지점이 안 옮겨졌다 —
 * 새 차례는 앞 말씀을 모른다. 앞 말씀과 이미 돈 쓰기를 주고, 새 말씀이 앞 말씀을 바꾸거나 거두지 않았으면
 * 남은 것을 마저 하고 두 말씀에 함께 답하게 한다.
 */
export function supersededNote(cut: CutTurn): string {
  const text = cut.text.trim();
  if (!text) return '';
  const said = text.length > CUT_TEXT_MAX ? `${text.slice(0, CUT_TEXT_MAX)}…` : text;
  const done = doneStepLines(cut.steps);
  return [
    '[앞 말씀이 이 말씀으로 중간에 끊겼다 — 답이 안 나갔다]',
    `앞 말씀: 「${said}」`,
    ...(done.length
      ? ['앞 차례가 이미 한 쓰기 — 다시 하지 말 것 · 결과 모름은 확인부터:', ...done.map((l) => `- ${l}`)]
      : ['앞 차례가 한 쓰기 — 없음']),
    '이 말씀이 앞 말씀을 바꾸거나 거두지 않았으면 앞 말씀의 남은 것을 마저 하고, 답에서 앞 말씀을 어디까지 했는지 한 줄로 함께 알린다.',
    '',
  ].join('\n');
}
