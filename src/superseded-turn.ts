/**
 * 새 DM 이 끊은 차례의 결과를 오류로 셀지 정한다 (2026-12-14 · 사고 ic-20261214-1).
 *
 * 같은 대화에 새 DM 이 오면 봇이 앞 차례를 끊는다(`interrupt`). 앞 차례가 답을 막 끝낸 순간이면 `success`
 * 결과가 먼저 오고, 그 뒤 SDK 래퍼가 중단 예외를 `error_timeout` 결과로 하나 더 만든다(`sdk-handler.ts`).
 * `is_error` 만 보고 세면 답은 나갔는데 상태 줄이 「❌ 오류 발생」으로 끝난다(12/11 08:40 실측).
 *
 * **성공 뒤에 온, 새 DM 이 끊어서 생긴 중단 결과 하나만** 오류에서 뺀다. 답 전에 끊긴 차례, 새 DM 없이 온 중단,
 * 실제 실행 오류는 그대로 오류다.
 */
export interface ResultLike {
  subtype?: string;
  is_error?: boolean;
}

/** `ok` 성공 · `error` 오류로 셈 · `abort-after-success` 성공 뒤 새 DM 중단이라 안 셈 */
export type ResultVerdict = 'ok' | 'error' | 'abort-after-success';

export class TurnErrorTally {
  private succeeded = false;
  /** 오류로 센 결과가 하나라도 있었나 */
  error = false;

  /** 결과 하나를 본다. `superseded` — 새 DM 이 이 차례를 끊었나(결과를 받는 그때 기준) */
  see(r: ResultLike, superseded: boolean): ResultVerdict {
    if (!r.is_error) {
      if (r.subtype === 'success') this.succeeded = true;
      return 'ok';
    }
    if (superseded && this.succeeded && r.subtype === 'error_timeout') return 'abort-after-success';
    this.error = true;
    return 'error';
  }
}
