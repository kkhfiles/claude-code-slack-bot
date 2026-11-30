/**
 * 새 스레드 첫 차례에 붙이는 명령 안내 줄(「`-stop` 중단 · `-reset` 새 세션 …」)을 낼지.
 *
 * **DM 에는 안 낸다** (2026-11-30 실장 결정) — 세나 DM 은 비서와 주고받는 대화창이라 개발 도구 안내가 어울리지 않는다.
 * 명령 자체(`-stop` 등)는 그대로 동작한다. 채널에서는 그대로 낸다 — 여럿이 보는 방에서 처음 쓰는 사람에게 쓸모가 있다.
 * 봇이 스스로 넘긴 차례(메일 · 판 · 드레인)와 서랍 차례에도 안 낸다 — 사람이 말을 건 것이 아니다(2026-11-09 실장 결정 V2).
 */
export function wantThreadHint(o: { isDM: boolean; isNewSession: boolean; drawer: boolean; pushed: boolean; shown: boolean }): boolean {
  return o.isNewSession && !o.isDM && !o.drawer && !o.pushed && !o.shown;
}
