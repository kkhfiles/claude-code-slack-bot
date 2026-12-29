/**
 * 개인 글 문이 답을 막은 차례가 회복 뒤 다시 돌리는 대상에 안 남나(work-assistant TSK-141.161 · RV2 「안 고친 것」 넷째 줄).
 *
 *   npm run check:guardhold     (먼저 `npm run build`)
 *
 * 왜 재나 — 개인 글 문(`privacy-guard.ts`)이 답을 막으면 슬랙 호출이 `privacy_blocked` 로 터진다. 봇은 안내만 「올리지 않았어요」로
 * 바꾸고 그 차례를 보통 오류처럼 실패로 적어, 30분마다 다시 돌리고 같은 답이 또 막혔다.
 *
 * 보는 것 — 막힌 차례는 실패 표시를 안 남긴다. 다시 돌리던 차례가 막히면 앞서 남은 표시가 또 집히지 않게 버린다. 보통 오류로 터진
 * 차례는 예전대로 실패로 적는다. 슬랙도 모델도 안 부른다.
 */
import './lib/fresh-dist.mjs';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('guard-hold');
const { eq, ok } = T;
const SECRET = '비밀조각';
/** 개인 글 문이 막을 때 던지는 것과 같은 모양(`privacy-guard.ts` `blocked`) */
const blocked = () => Object.assign(new Error('privacy_blocked: 개인 글 조각이 든 글이라 보내지 않았습니다'),
  { code: 'slack_webapi_platform_error', data: { ok: false, error: 'privacy_blocked' } });
/** 방으로 나가는 글 — 조각이 들었으면 문이 막는다 */
const guardedSay = (posts) => async (m) => {
  const text = String(typeof m === 'string' ? m : m.text ?? '');
  if (text.includes(SECRET)) throw blocked();
  posts.push({ text });
  return { ts: `${Date.now()}.000100` };
};
const room = (over = {}) => {
  const posts = [];
  const t = T.makeHandler({ quietErrors: true, say: guardedSay(posts) });
  return { ...t, posts, ...over };
};
const ANSWER = `면담 때 하신 말씀은 「${SECRET}」이었어요.`;
const NOTICE = '개인 글이 섞여 있어 이 답은 여기 올리지 않았어요.';

try {
  // ① 처음 차례 — 답이 막힘
  {
    T.reset({ hold: true, queue: [T.answer(ANSWER)] });
    const t = room();
    const sink = await t.dm('지난 면담 내용 알려 줘', { channel: 'C_ROOM' });
    ok('막힌 답은 안 나감', !T.has(t.posts, SECRET));
    ok('안내는 나감(있던 문구)', T.has(t.posts, NOTICE));
    eq('★ 실패 표시를 안 남김 — 다시 돌리는 대상이 아님', T.bridge.failed, []);
    eq('결과는 오류(정상 끝으로 닫지 않음)', sink.outcome, 'error');
  }
  // ② 다시 돌리던 차례가 또 막힘 — 앞서 남은 표시를 버림(드레인이 또 집지 않게)
  {
    T.reset({ hold: true, queue: [T.answer(ANSWER)] });
    const t = room();
    await t.dm('지난 면담 내용 알려 줘', { channel: 'C_ROOM', pushed: true, replay: true, captureId: 'cap-old' });
    eq('★ 다시 돌리던 차례 — 실패 표시를 다시 안 남김', T.bridge.failed, []);
    eq('★ 다시 돌리던 차례 — 앞 표시를 버림', T.bridge.dropped.map((d) => d.id), ['cap-old']);
  }
  // ②-2 DM 처음 차례 — 캡처가 미처리로 남지 않게 버린다
  {
    T.reset({ hold: true, queue: [T.answer(ANSWER)] });
    const t = room();
    await t.dm('지난 면담 내용 알려 줘');
    eq('★ DM 처음 차례 — 캡처를 버림', [T.bridge.captures, T.bridge.dropped.map((d) => d.id), T.bridge.failed], [1, ['cap-1'], []]);
  }
  // ③ 대조 — 보통 오류로 터진 차례는 예전대로 실패로 적는다
  {
    T.reset({ hold: true, queue: [T.answer('보통 답이에요')] });
    const posts = [];
    let boom = true;
    const t = T.makeHandler({ quietErrors: true, say: async (m) => {
      const text = String(typeof m === 'string' ? m : m.text ?? '');
      if (boom && text.includes('보통 답')) { boom = false; throw new Error('슬랙이 넘어짐(시험)'); }
      posts.push({ text });
      return { ts: `${Date.now()}.000100` };
    } });
    await t.dm('안녕', { channel: 'C_ROOM' });
    eq('보통 오류는 실패로 적음(대조)', T.bridge.failed.map((f) => f.why), ['error']);
    ok('보통 오류 — 개인 글 안내가 아님', !posts.some((p) => p.text === NOTICE));
  }
  // ④ 대조 — 안 막힌 답은 그대로
  {
    T.reset({ hold: true, queue: [T.answer('보통 답이에요')] });
    const t = room();
    const sink = await t.dm('안녕', { channel: 'C_ROOM' });
    eq('안 막힌 답(대조)', [T.has(t.posts, '보통 답이에요'), sink.outcome, T.bridge.failed], [true, 'ok', []]);
  }
} catch (e) {
  T.fails.push(`검사가 터짐 — ${e?.stack ?? e}`);
}
T.finish('통과 — 개인 글 문이 막은 답 (실패 표시를 안 남김 · 다시 돌리던 차례는 앞 표시를 버림 · 보통 오류는 예전대로)');
