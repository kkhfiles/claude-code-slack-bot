/**
 * 다시 쓰는 도중 한도에 걸려도 붙잡아 둔 다 쓴 답이 나가나(work-assistant TSK-141.161 · RV2 「안 고친 것」 첫 줄).
 *
 *   npm run check:heldlimit     (먼저 `npm run build`)
 *
 * 왜 재나 — 내부 번호 문이 답을 붙잡고 Stop 훅이 다시 쓰게 하는 사이 한도에 걸리면, 봇은 붙잡은 답을 버리고(`!limitSeen`)
 * 다른 엔진이 처음부터 다시 답했다. 다 쓴 답이 있는데 실장님은 늦고 다른 답을 받으셨다.
 *
 * 보는 것 — 붙잡은 다 쓴 답이 있으면 그것을 올리고 그 차례는 답한 것으로 끝난다(다른 엔진으로 안 넘김, 실패 표시 없음,
 * 한도 안내 없음). 엔진 막힘 기록은 남는다. 붙잡은 글이 한도 글이거나 뒤에 도구 호출이 온 중간 글이면 답이 아니다.
 * 슬랙도 모델도 안 부른다(가짜 Claude, 가짜 codex).
 */
import './lib/fresh-dist.mjs';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('held-limit');
const { ev, eq, ok, has } = T;
const X = '그 물음은 답 대기에 `q-1123-mistake-rule`로 걸어 뒀어요. 내일 아침에 다시 여쭐게요.';
const Q = '어제 그 실수 규칙은 어떻게 됐어?';
const LIMIT = /hit your (?:session )?limit/;
const limitShown = (posts) => T.texts(posts).some((t) => LIMIT.test(t));
const gpt = () => T.fake.calls().length;

try {
  // ① 사고 모양 — 답을 붙잡고 다시 쓰게 한 사이 한도(거절 알림 + 한도 글 + 오류 결과). 넘길 수 있는 차례
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.text(X), { stop: X }, ...ev.limit()]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await t.dm(Q);
    ok('★ 붙잡아 둔 다 쓴 답을 올림', has(t.posts, '내일 아침에 다시 여쭐게요'));
    eq('★ 다른 엔진이 처음부터 다시 답하지 않음', gpt() - n0, 0);
    ok('한도 글은 안 올림', !limitShown(t.posts));
    eq('답한 차례로 끝남', sink.outcome, 'ok');
    eq('실패 표시 없음 — 회복 뒤 다시 안 돌림', T.bridge.failed, []);
    eq('캡처를 닫음', T.bridge.closed, ['cap-1']);
    ok('엔진 막힘 기록은 남음', T.engineState.isBlocked('claude'));
    ok('끝 표시는 오류가 아님', !t.reacts.includes('❌'));
  }
  // ② 같은 모양, 넘기지 않는 설정(폴백 꺼짐) — 예전 한도 길(⏳ 안내와 실패 표시)로 안 감
  {
    T.reset({ queue: [[ev.init, ev.text(X), { stop: X }, ...ev.limit()]] });
    const t = T.makeHandler();
    const sink = await t.dm(Q);
    ok('폴백 꺼짐 — 붙잡은 답을 올림', has(t.posts, '내일 아침에 다시 여쭐게요'));
    eq('폴백 꺼짐 — 실패 표시 없음', [T.bridge.failed, sink.outcome], [[], 'ok']);
    eq('폴백 꺼짐 — 답 말고 다른 글(한도 안내) 없음', t.posts.filter((p) => !String(p.text).includes('여쭐게요') && p.blocks).length, 0);
  }
  // ③ 거절 알림 없이 오류 결과의 글로만 한도를 안 경우 — 붙잡은 답을 올리고 다른 엔진이 또 답하던 것(답 둘)
  {
    const text = "You've hit your limit · resets 1pm (Asia/Seoul)";
    T.reset({ fallback: true, queue: [[ev.init, ev.text(X), { stop: X },
      { type: 'result', subtype: 'success', is_error: true, result: text, session_id: T.SID, total_cost_usd: 0, duration_ms: 0, permission_denials: [] }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm(Q);
    ok('결과 글로만 안 한도 — 붙잡은 답을 올림', has(t.posts, '내일 아침에 다시 여쭐게요'));
    eq('★ 결과 글로만 안 한도 — 답이 둘 나가지 않음', gpt() - n0, 0);
    ok('결과 글로만 안 한도 — 엔진 막힘은 적힘', T.engineState.isBlocked('claude'));
  }
  // ④ 붙잡은 글 뒤에 도구 호출이 이어지던 중간 글 — 답이 아니다. 다른 엔진이 받는다
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.text('`q-1123-mistake-rule` 물음부터 볼게요.'), ev.tool('t1', 'python -X utf8 bin/tasks.py find 규칙'),
      ev.res('t1'), ...ev.limit()]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm(Q);
    ok('중간 글은 답으로 안 올림', !has(t.posts, '물음부터 볼게요'));
    eq('중간 글뿐이면 다른 엔진이 받음', gpt() - n0, 1);
    ok('다른 엔진의 답이 나감', has(t.posts, 'GPT 가 처음부터 다시 쓴 답'));
  }
  // ⑤ 붙잡은 글이 한도 글 자체 — 답이 아니다
  {
    const text = "You've hit your limit · resets 1pm (Asia/Seoul) q-1123-mistake-rule";
    T.reset({ fallback: true, queue: [[ev.init, ev.text(text), { stop: text },
      { type: 'result', subtype: 'success', is_error: true, result: text, session_id: T.SID, total_cost_usd: 0, duration_ms: 0, permission_denials: [] }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm(Q);
    ok('한도 글은 붙잡혔어도 안 올림', !limitShown(t.posts));
    eq('한도 글뿐이면 다른 엔진이 받음', gpt() - n0, 1);
  }
  // ⑥ 다시 쓰던 중간 글 뒤에 도구를 돌리다 한도 — 앞서 다 쓴 답을 올린다(12/29 RV2 의 길이 한도에서도 같게)
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.text(X), { stop: X }, ev.text('다시 정리해 볼게요.'), ev.tool('t1', 'python -X utf8 bin/tasks.py find 규칙'),
      ev.res('t1'), ...ev.limit()]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm(Q);
    ok('다시 쓰다 끊김 — 앞서 다 쓴 답을 올림', has(t.posts, '내일 아침에 다시 여쭐게요'));
    eq('다시 쓰다 끊김 — 다른 엔진이 또 답하지 않음', gpt() - n0, 0);
  }
  // ⑦ 대조 — 붙잡은 것이 없는 보통 한도 차례는 예전대로 다른 엔진이 받는다
  {
    T.reset({ fallback: true, queue: [[ev.init, ...ev.limit()]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm(Q);
    eq('보통 한도 차례는 다른 엔진이 받음(대조)', gpt() - n0, 1);
  }
  // ⑧ 판정 함수 — 긴 답이 한도를 설명하는 것은 답이다
  {
    const { isLimitNotice } = T.dist('rate-limit-utils.js');
    eq('그 차례의 한도 글이 든 글', isLimitNotice("You've hit your limit · resets 1pm (Asia/Seoul) q-1123-x", "You've hit your limit · resets 1pm (Asia/Seoul)"), true);
    eq('구독 접근 막힘 글', isLimitNotice("Claude Code can't use your Claude subscription, usually because your plan has ended"), true);
    eq('그 차례의 오류 글과 같은 글', isLimitNotice('API Error: 처음 보는 글', 'API Error: 처음 보는 글'), true);
    eq('한도를 설명하는 긴 답', isLimitNotice('어제 멈춘 까닭은 rate limit 이었어요.\n• 16시 10분에 풀렸고\n• 그 뒤 다시 돌렸어요'), false);
    eq('보통 답', isLimitNotice(X), false);
  }
} catch (e) {
  T.fails.push(`검사가 터짐 — ${e?.stack ?? e}`);
}
T.finish('통과 — 다시 쓰는 도중 한도 (붙잡은 다 쓴 답을 올림 · 다른 엔진이 또 답하지 않음 · 실패 표시와 한도 안내 없음 · 엔진 막힘은 남음 · 한도 글과 중간 글은 답이 아님)');
