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

/** 끊긴 앞 말씀 하나 — 사람이 친 말, 그 차례가 돌린 도구, 그 말의 캡처 */
export interface CutTurn {
  text: string;
  steps: readonly TurnStep[];
  captureId: string;
}

/** 앞 말씀을 프롬프트에 옮길 때의 상한 — 긴 붙여넣기가 새 말씀을 덮지 않게. 슬랙에 손으로 친 말은 이 안에 든다 */
const CUT_TEXT_MAX = 4000;

/** 서랍 차례 번호 — 끊긴 그 서랍 차례는 이미 끝나 거기에 답을 쓸 수 없으므로 떼고 넘긴다 */
const DRAWER_TAG = /^\[서랍 차례 [0-9a-f]{32}\]\s*/;
export function withoutDrawerTag(text: string): string {
  return text.replace(DRAWER_TAG, '');
}

/**
 * 답 전에 끊긴 앞 말씀들을 새 차례 앞에 붙이는 메모. 끊긴 차례는 끝까지 안 가서 세션의 이어 갈 지점이 안 옮겨졌다 —
 * 새 차례는 앞 말씀을 모른다. 앞 말씀마다 원문과 이미 돈 쓰기를 주고, 새 말씀이 앞 말씀을 바꾸거나 거두지 않았으면
 * 남은 것을 마저 하고 함께 답하게 한다.
 *
 * **목록으로 받는다**(2026-12-23 · 사고 ic-20261223-4) — 이어받은 차례도 답 전에 또 끊기면 바로 앞 말씀 하나만 넘어가
 * 그 앞의 물음이 사라졌다. 답했는지는 말씀마다 붙이는 표시로 봇이 본다(`CutAnswers`).
 */
export function supersededNote(cuts: readonly CutTurn[]): string {
  if (!cuts.length) return '';
  const items = cuts.flatMap((cut, i) => {
    const text = withoutDrawerTag(cut.text.trim());
    const said = text.length > CUT_TEXT_MAX ? `${text.slice(0, CUT_TEXT_MAX)}…` : text;
    const done = doneStepLines(cut.steps);
    return [
      `앞 말씀 ${i + 1}: 「${said}」`,
      ...(done.length
        ? ['그 차례가 이미 한 쓰기 — 다시 하지 말 것 · 결과 모름은 확인부터:', ...done.map((l) => `- ${l}`)]
        : ['그 차례가 한 쓰기 — 없음']),
    ];
  });
  return [
    `[앞 말씀 ${cuts.length}개가 이 말씀으로 중간에 끊겼다 — 답이 안 나갔다]`,
    ...items,
    '이 말씀이 앞 말씀을 바꾸거나 거두지 않았으면 앞 말씀마다 남은 것을 마저 하고, 답에서 앞 말씀마다 어디까지 했는지 한 줄로 함께 알린다.',
    '마지막 답의 맨 끝에 앞 말씀마다 표시를 한 줄씩 붙인다 — 답에서 알렸으면 [앞 말씀 1 답함], 이 말씀이 거두었으면 [앞 말씀 1 거둠].'
      + ' 봇이 읽고 떼어 내므로 실장님께는 안 보인다. 표시가 없는 말씀은 답이 안 나간 것으로 보고 봇이 그 말씀만 다시 돌린다.',
    '',
  ].join('\n');
}

/**
 * 이어받은 차례의 답에서 앞 말씀마다의 표시(`supersededNote` 끝 줄)를 읽고 떼어 낸다.
 *
 * 차례가 성공으로 끝났다는 것은 그 앞 말씀에 답했다는 뜻이 아니다 — 말씀마다 표시가 있어야 그 캡처를 닫는다.
 */
export class CutAnswers {
  /** 답했거나 거둔 앞 말씀의 번호(1부터) */
  readonly seen = new Set<number>();

  /** 글에서 표시를 읽고 뗀 글 */
  strip(text: string): string {
    if (!text.includes('[앞 말씀')) return text;
    return text.replace(/[ \t]*\[앞 말씀\s*(\d+)\s*(?:답함|거둠)\][ \t]*\n?/g, (_m, n) => {
      this.seen.add(Number(n));
      return '';
    }).trimEnd();
  }

  /** 답을 올리는 함수를 감싼다 — 표시만 든 글은 안 올린다 */
  guard(say: (msg: any) => Promise<{ ts?: string }>): (msg: any) => Promise<{ ts?: string }> {
    return async (msg: any) => {
      const text = typeof msg === 'string' ? msg : msg?.text;
      if (typeof text !== 'string') return say(msg);
      const bare = this.strip(text);
      if (bare === text) return say(msg);
      if (!bare) return {};
      return say(typeof msg === 'string' ? bare : { ...msg, text: bare });
    };
  }
}
