/**
 * 새 말씀에 끊긴 앞 차례가 늦게 끝나도 옛 답이 새 답 뒤에 올라가지 않나(work-assistant TSK-141.161 · RV2 「안 고친 것」 둘째 줄).
 *
 *   npm run check:cutanswer     (먼저 `npm run build`)
 *
 * 왜 재나 — 새 DM 이 앞 차례를 끊으면(`interrupt()`) 앞 차례의 흐름은 조금 뒤에 닫힌다. 그때 앞 차례가 쥐고 있던 글, 내부 번호
 * 문이 붙잡은 글, 마지막 답 그물이 슬랙에 올라가 새 답과 섞였다. 앞 말씀은 다음 차례가 이어받아 답하므로 답이 둘이 된다.
 *
 * 경계 — 앞 차례가 답을 올리나
 *
 *   앞 차례의 상태                               끊은 쪽          다음 차례가 이어받나   앞 차례의 답
 *   답 전, 사람 DM 이나 서랍 말(글만)            사람 DM          받음(`passedSelf`)     안 올림
 *   답 전, 메일이나 판의 말, 첨부가 든 말        사람 DM          못 받음                올림(그 말은 봇이 다시 돌림)
 *   성공 결과를 이미 받음(답이 나감)             사람 DM          안 받음                남은 글도 올림
 *   한도로 다른 엔진에 넘기는 중                 사람 DM          안 받음                대체 엔진의 답이 나감(끊지 않고 기다림)
 *   답 전                                        봇이 넣은 차례   안 받음                올림
 *
 * 슬랙도 모델도 안 부른다.
 */
import './lib/fresh-dist.mjs';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('cut-answer');
const { ev, eq, ok, has, sleep } = T;
const Q1 = 'B2A 보고서 어디까지 했지?';
const Q2 = 'KAI 자료도 같이 봐 줘';
const NEW = '둘 다 봤어요!\n• B2A 는 검토 중\n• KAI 는 맞아요\n[앞 말씀 1 답함]';
const X = '그 물음은 답 대기에 `q-1123-mistake-rule`로 걸어 뒀어요. 옛 답이에요.';
const prompt = (n) => String(T.claudeCalls[n - 1]?.prompt ?? '');

try {
  // ① 쥔 글 — 답을 쥔 채(결과 전) 끊김. 끊긴 흐름이 닫히며 그 글을 올리던 것
  {
    T.reset({ hold: true, queue: [[ev.init, ev.text('옛 답이에요. B2A 는 아직이에요.'), { sleep: 400 }, ev.ok('옛 답이에요. B2A 는 아직이에요.')],
      [ev.init, { sleep: 200 }, ev.text(NEW), ev.ok(NEW)]] });
    const t = T.makeHandler();
    const a = t.dm(Q1); await T.running(1);
    const b = t.dm(Q2);
    await Promise.all([a, b]);
    ok('다음 차례가 앞 말씀을 이어받음', prompt(2).includes(Q1));
    ok('★ 끊긴 차례가 쥔 글을 안 올림', !has(t.posts, '옛 답이에요'));
    ok('새 답은 나감', has(t.posts, 'B2A 는 검토 중'));
    eq('앞 말씀은 다시 안 돌림', T.bridge.failed, []);
  }
  // ② 붙잡은 글 — 내부 번호 문이 붙잡은 채 끊김
  {
    T.reset({ hold: true, queue: [[ev.init, ev.text(X), { sleep: 400 }],
      [ev.init, { sleep: 200 }, ev.text(NEW), ev.ok(NEW)]] });
    const t = T.makeHandler();
    const a = t.dm(Q1); await T.running(1);
    await Promise.all([a, t.dm(Q2)]);
    ok('끊긴 차례가 붙잡은 글을 안 올림', !has(t.posts, '옛 답이에요'));
    ok('붙잡은 글 — 새 답은 나감', has(t.posts, 'B2A 는 검토 중'));
  }
  // ③ 끊어도 바로 안 닫힌 흐름 — 끊긴 뒤 성공 결과까지 와서 마지막 답 그물과 결과 길이 옛 답을 올리던 것
  {
    T.reset({ hold: true, queue: [[ev.init, { sleep: 300, force: true }, { ...ev.text('옛 답이에요. 늦게 왔어요.'), force: true },
      { ...ev.ok('옛 답이에요. 늦게 왔어요.'), force: true }],
    [ev.init, ev.text(NEW), ev.ok(NEW)]] });
    const t = T.makeHandler();
    const a = t.dm(Q1); await T.running(1);
    await Promise.all([a, t.dm(Q2)]);
    ok('★ 끊긴 뒤 늦게 온 옛 답을 안 올림', !has(t.posts, '옛 답이에요'));
    ok('늦게 닫힘 — 새 답은 나감', has(t.posts, 'B2A 는 검토 중'));
    const order = T.texts(t.posts);
    ok('새 답 뒤에 다른 답이 없음', order.findIndex((x) => x.includes('B2A 는 검토 중')) === order.length - 1);
  }
  // ④ 터진 길(`catch`) — 답을 쥔 채 끊기고, 닫히기 전에 슬랙 쪽이 터짐
  {
    T.reset({ hold: true, queue: [[ev.init, ev.text('옛 답이에요. 쥐고 있었어요.'), { sleep: 300, force: true },
      { ...ev.text('옛 답 둘째'), force: true }],
    [ev.init, { sleep: 300 }, ev.text(NEW), ev.ok(NEW)]] });
    const t = T.makeHandler({ quietErrors: true });
    const a = t.dm(Q1); await T.running(1);
    let boom = true;
    t.h.updateMessageReaction = async (_k, emoji) => { if (boom && emoji === '✍️') { boom = false; throw new Error('슬랙이 넘어짐(시험)'); } };
    await Promise.all([a, t.dm(Q2)]);
    ok('★ 터진 길 — 끊긴 차례가 쥔 글을 안 올림', !has(t.posts, '옛 답이에요'));
    ok('터진 길 — 오류 안내도 안 올림', !has(t.posts, '오류') && !has(t.posts, 'error'));
    ok('터진 길 — 새 답은 나감', has(t.posts, 'B2A 는 검토 중'));
  }
  // ⑤ 이어받지 않음 — 앞 차례가 이미 성공(답이 나감). 그 뒤 같은 흐름에서 쥔 글도 잃지 않는다(뒤에 돌린 하위 에이전트의 답)
  {
    T.reset({ hold: true, queue: [[ev.init, ev.text('첫 답이에요.'), ev.ok('첫 답이에요.'), ev.text('뒤에 온 조사 결과예요.'), { sleep: 400 }],
      [ev.init, ev.text('KAI 는 맞아요'), ev.ok('KAI 는 맞아요')]] });
    const t = T.makeHandler();
    const a = t.dm(Q1); await T.running(1);
    await Promise.all([a, t.dm(Q2)]);
    ok('이미 답한 차례는 이어받지 않음', !prompt(2).includes(Q1));
    ok('이미 나간 답은 그대로', has(t.posts, '첫 답이에요'));
    ok('★ 이어받지 않은 차례가 쥔 글은 잃지 않음', has(t.posts, '뒤에 온 조사 결과예요'));
    ok('이미 답함 — 새 답도 나감', has(t.posts, 'KAI 는 맞아요'));
  }
  // ⑥ 이어받지 않음 — 못 넘기는 차례(메일). 쥔 글을 잃지 않고, 그 말은 봇이 다시 돌린다
  {
    T.reset({ hold: true, queue: [[ev.init, ev.text('메일 후보를 정리했어요.'), { sleep: 400 }],
      [ev.init, ev.text('KAI 는 맞아요'), ev.ok('KAI 는 맞아요')]] });
    const t = T.makeHandler();
    const a = t.dm('[메일] 후보 1건', { pushed: true, mail: true }); await T.running(1);
    await Promise.all([a, t.dm(Q2)]);
    await sleep(20);
    ok('메일 말은 다음 차례에 안 섞임', !prompt(2).includes('[메일] 후보'));
    ok('★ 못 넘기는 차례가 쥔 글은 잃지 않음', has(t.posts, '메일 후보를 정리했어요'));
    eq('못 넘기는 차례는 다시 돌리게 적음', T.bridge.failed.map((f) => f.id), ['cap-1']);
  }
  // ⑦ 대조 — 끊기지 않은 보통 차례는 그대로 답한다
  {
    T.reset({ queue: [T.answer('보통 답이에요')] });
    const t = T.makeHandler();
    await t.dm(Q1);
    ok('보통 차례는 답함(대조)', has(t.posts, '보통 답이에요'));
  }
} catch (e) {
  T.fails.push(`검사가 터짐 — ${e?.stack ?? e}`);
}
await sleep(300);
T.finish('통과 — 끊긴 앞 차례의 답 (이어받은 말씀은 쥔 글, 붙잡은 글, 늦게 온 답, 터진 길 모두 안 올림 · 이미 답했거나 못 넘기는 차례는 답을 잃지 않음)');
