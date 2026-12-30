/**
 * 한도가 아닌 멈춤을 한도라 하지 않나(스위치 `sub_end_words` · work-assistant TSK-141.242). 슬랙도 모델도 안 부른다.
 *
 *   npm run check:holdwords     (먼저 `npm run build`)
 *
 * 왜 재나 — 구독 멈춤이나 로그인 거절에 GPT 까지 막히면 「지금 Claude 한도라 잠깐 멈췄어요. HH:MM(60분 뒤)에 이어서 할게요」라고 했다.
 * 한도가 아니고, 60분은 다시 써 보는 간격이지 풀리는 시각이 아니다.
 *
 * 보는 것 — 끝난 때(`ended_at`)가 적혀 있고 지났을 때만 「구독이 끝나」 · 거절 글(종료와 결제 밀림을 함께 말함), 까닭만 적힌 멈춤,
 * 아직 안 온 끝난 때, 로그인 거절은 「쓸 수 없어」 · 시각을 모르면 시각 없음 · 로그인 기한, 과부하, 시각을 아는 한도는 예전 그대로 ·
 * 방에는 예전 말 · 스위치를 끄면 모두 예전 말 · 서랍 차례도 새 말 · 미리 건 멈춤이 끝난 때를 넘기면 한 번 더 안내 ·
 * ⏸ 엔진 안내도 풀리는 시각을 모르면 「풀리는 대로」.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('hold-words');
const { ev, eq, ok } = T;
const { claudeSubscriptionEnded, recordAutoSubscriptionStop } = T.dmf;
const now = () => Math.floor(Date.now() / 1000);
const SWITCHES = path.join(path.dirname(T.subStops), 'sena-switches.json');
const turn = (on) => fs.writeFileSync(SWITCHES, JSON.stringify({ sub_end_words: on }), 'utf-8');
const stop = (o) => fs.writeFileSync(T.subStops, JSON.stringify({ claude: { until: now() + 86_400, why: '구독 멈춤', at: now() - 60, ...o } }), 'utf-8');
const errResult = (text) => ({ type: 'result', subtype: 'success', is_error: true, result: text, session_id: T.SID,
  total_cost_usd: 0, duration_ms: 0, permission_denials: [] });
const refused = (text, error) => [ev.init, ev.text(text, error ? { error } : {}), errResult(text)];

const ENDED = '⏳ Claude 구독이 끝나 멈췄어요. 새 계정으로 로그인하시면 이 말씀부터 이어서 할게요. 다시 보내실 필요 없어요.';
const UNAVAILABLE = '⏳ 지금은 Claude 를 쓸 수 없어 멈췄어요. 다시 쓸 수 있게 되면 이 말씀부터 이어서 할게요. 다시 보내실 필요 없어요.';
const OLD = /^⏳ 지금 Claude 한도라 잠깐 멈췄어요\. .*\d{1,2}:\d{2}.*\(\d+분 뒤\)에 이어서 할게요\. 다시 보내실 필요 없어요\.$/;
const SUB_OFF = "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · "
  + 'Pay or renew at https://claude.ai/settings/billing';
const LOGIN_END = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`';
const REJECTED = 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}';

/** 한 차례 돌려 나간 ⏳ 안내들 — GPT 도 한도에 막힌 때. */
async function notices({ on = true, setup, queue = [], text = '오늘 할 일 알려 줘', extra = {} } = {}) {
  T.reset({ fallback: true, codex: 'usage-stderr', queue });
  turn(on);
  setup?.();
  const t = T.makeHandler();
  await t.dm(text, extra);
  const posts = t.posts.filter((p) => String(p.text ?? '').startsWith('⏳'));
  // 화면에 보이는 것은 블록이다 — 알림 글과 같은 말인지 함께 본다
  for (const p of posts) eq('블록과 알림 글이 같은 말', p.blocks[0].text.text.replace('\n', ' '), p.text);
  return posts.map((p) => p.text);
}

try {
  // ① 끝난 때가 적힌 멈춤
  eq('★ 구독이 끝난 멈춤 — 시안 가', await notices({ setup: () => stop({ ended_at: now() - 10 }) }), [ENDED]);
  eq('★ 끝난 때가 아직 안 옴(미리 건 멈춤) — 시안 나', await notices({ setup: () => stop({ ended_at: now() + 3600 }) }), [UNAVAILABLE]);
  eq('까닭 글만 있는 멈춤 — 시안 나', await notices({ setup: () => stop({ why: '구독 결제 실패' }) }), [UNAVAILABLE]);
  eq('끝난 때가 숫자가 아님 — 시안 나', await notices({ setup: () => stop({ ended_at: '어제' }) }), [UNAVAILABLE]);
  // ② Claude 가 거절한 차례 — 종료와 결제 밀림을 못 가르는 글, 문구 없이 오류 칸만, 로그인 거절
  eq('★ 구독 거절 글 — 시안 나', await notices({ queue: [refused(SUB_OFF)] }), [UNAVAILABLE]);
  eq('오류 칸만 — 시안 나', await notices({ queue: [refused('처음 보는 글', 'oauth_org_not_allowed')] }), [UNAVAILABLE]);
  eq('로그인 거절 — 시안 나', await notices({ queue: [refused(REJECTED, 'authentication_failed')] }), [UNAVAILABLE]);
  // ③ 예전 그대로인 것
  {
    const [got] = await notices({ queue: [refused(LOGIN_END)] });
    ok(`로그인 기한 — 예전 말(명령이 듦) · ${got}`, /^⏳ Claude 로그인 기한이 지나 멈췄어요\. .*`claude auth login`.*로그인하시면 이 말씀부터/.test(got ?? ''));
  }
  {
    const [got] = await notices({ queue: [[ev.init, ...ev.limit()]] });
    ok(`시각을 아는 한도 — 예전 말 · ${got}`, OLD.test(got ?? ''));
  }
  {
    const [got] = await notices({ setup: () => T.engineState.recordBlocked('claude', { kind: 'overload' }) });
    ok(`과부하 — 예전 말 · ${got}`, /^⏳ Claude 서버가 붐벼서 잠깐 멈췄어요\. .*\(\d+분 뒤\)/.test(got ?? ''));
  }
  // ④ 한도는 맞는데 풀리는 시각을 모름 — 시각을 안 적는다
  eq('시각을 모르는 한도', await notices({ setup: () => T.engineState.recordBlocked('claude', { kind: 'usage' }) }),
    ['⏳ 지금 Claude 한도라 잠깐 멈췄어요. 다시 쓸 수 있게 되면 이 말씀부터 이어서 할게요. 다시 보내실 필요 없어요.']);
  eq('까닭을 모르는 막힘 — 시안 나', await notices({ setup: () => T.engineState.recordBlocked('claude', { kind: 'unknown' }) }), [UNAVAILABLE]);
  eq('까닭을 모르는 막힘은 끝난 때가 적혀 있어도 — 시안 나', await (async () => {
    // 멈춤이 풀린 뒤 적힌 옛 끝난 때 대신, 엔진 상태의 unknown 이 이 차례의 막힘인 경우를 손잡이에 바로 넣어 본다
    T.reset({ fallback: true });
    turn(true);
    stop({ ended_at: now() - 10 });
    const t = T.makeHandler();
    await t.h.handleRateLimitUI('D_DM', '1.1', '', { kind: 'unknown', until: now() + 3600, since: now(), untilKnown: false }, 'ko', t.say);
    return t.posts.map((p) => p.text);
  })(), [UNAVAILABLE]);
  // 미리 건 멈춤 — 끝나기 전 두 번(한 번만 안내), 끝난 뒤 두 번(새로 한 번)
  {
    T.reset({ fallback: true, codex: 'usage-stderr' });
    turn(true);
    const t = T.makeHandler();
    stop({ ended_at: now() + 3600 });
    await t.dm('하나'); await t.dm('둘');
    stop({ ended_at: now() - 10, at: JSON.parse(fs.readFileSync(T.subStops, 'utf-8')).claude.at });
    await t.dm('셋'); await t.dm('넷');
    eq('★ 끝난 때를 넘기면 그 말로 한 번 더', t.posts.map((p) => p.text).filter((x) => String(x).startsWith('⏳')), [UNAVAILABLE, ENDED]);
  }
  // 방과 비서 DM 에 번갈아 와도 안내는 한 번
  {
    T.reset({ fallback: true });
    turn(true);
    stop({ ended_at: now() - 10 });
    const t = T.makeHandler();
    const block = { kind: 'auth', until: now() + 3600, since: now(), untilKnown: false };
    for (const ch of ['D_DM', 'C_ROOM', 'D_DM', 'C_ROOM']) await t.h.handleRateLimitUI(ch, '1.1', '', block, 'ko', t.say);
    eq('방과 DM 이 번갈아도 안내 한 번', t.posts.map((p) => p.text), [ENDED]);
  }
  // ⏸ 엔진 안내 — 다 막힌 때의 시각
  {
    const { EngineNotice } = T.dist('engine-notice.js');
    const pause = async (on, claude) => {
      T.reset({ fallback: true });
      turn(on);
      T.engineState.recordBlocked('claude', claude);
      T.engineState.recordBlocked('codex', { kind: 'usage', until: now() + 9000 });
      const out = [];
      await new EngineNotice({ store: T.engineState, ladder: () => ['claude', 'codex'], enabled: () => true,
        post: async (x) => { out.push(x); }, log: { info() {}, warn(m, e) { T.fails.push(`${m} ${JSON.stringify(e)}`); } } }).check();
      return out.join('');
    };
    const guess = { kind: 'auth', retrySec: 600 };
    ok('★ ⏸ — 로그인 거절이면 시각 없이', /모아 둘게요\. 풀리는 대로 차례대로/.test(await pause(true, guess)));
    ok('⏸ — 끄면 예전처럼 시각', /\d{2}:\d{2}에 풀리면/.test(await pause(false, guess)));
    ok('⏸ — 풀리는 시각을 알면 그대로', /\d{2}:\d{2}에 풀리면/.test(await pause(true, { kind: 'usage', until: now() + 3600 })));
    ok('⏸ — 과부하는 그대로', /\d{2}:\d{2}에 풀리면/.test(await pause(true, { kind: 'overload' })));
  }
  // ⑤ 서랍과 메일 차례 — 같은 비서 DM
  eq('서랍 차례', await notices({ setup: () => stop({ ended_at: now() - 10 }), text: `[서랍 차례 ${'a'.repeat(32)}]\n오늘 할 일 알려 줘`,
    extra: { pushed: true, drawer: true } }), [ENDED]);
  // ⑥ 방과 다른 DM — 구독 사정을 안 적는다(예전 말)
  for (const channel of ['C_ROOM', 'D_OTHER']) {
    const got = await notices({ queue: [refused(SUB_OFF)], setup: channel === 'D_OTHER' ? () => stop({ ended_at: now() - 10 }) : undefined, extra: { channel } });
    eq(`${channel} — 안내 한 번`, got.length, 1);
    ok(`★ ${channel} — 새 말이 안 나감 · ${got[0]}`, OLD.test(got[0] ?? ''));
  }
  // ⑦ 스위치를 끄면 모두 예전 말 · 파일이 없어도 꺼짐
  for (const [name, o] of [['끝난 멈춤', { setup: () => stop({ ended_at: now() - 10 }) }], ['거절 글', { queue: [refused(SUB_OFF)] }],
    ['스위치 파일 없음', { setup: () => { stop({ ended_at: now() - 10 }); fs.rmSync(SWITCHES, { force: true }); } }]]) {
    const got = await notices({ ...o, on: false });
    ok(`★ 끔 — ${name} · ${got[0]}`, got.length === 1 && OLD.test(got[0]));
  }
  // ⑧ 판정 — 지난 멈춤, 없는 파일, 깨진 파일은 거짓 · 봇이 적은 멈춤은 끝난 때를 안 적음
  stop({ ended_at: now() - 10, until: now() - 1 });
  eq('이미 풀린 멈춤은 끝난 것으로 안 봄', claudeSubscriptionEnded(), false);
  fs.writeFileSync(T.subStops, '{깨짐', 'utf-8');
  eq('깨진 파일', claudeSubscriptionEnded(), false);
  fs.rmSync(T.subStops, { force: true });
  eq('파일 없음', claudeSubscriptionEnded(), false);
  recordAutoSubscriptionStop(SUB_OFF);
  eq('봇이 스스로 적은 멈춤', claudeSubscriptionEnded(), false);
  stop({ ended_at: now() - 10 });
  recordAutoSubscriptionStop(SUB_OFF);
  eq('사람이 적은 끝난 때를 봇이 안 지움', claudeSubscriptionEnded(), true);
  // 사람이 적은 멈춤의 기한이 지난 뒤 Claude 가 또 거절 — 그사이 된 적이 없으면 여전히 끝난 구독이다
  for (const [name, okAt, text, want] of [['된 적 없음', null, SUB_OFF, true], ['끝나기 전에만 됨', -100, SUB_OFF, true],
    ['끝난 뒤에 됨(새 구독)', -5, SUB_OFF, false], ['로그인 기한 글', null, LOGIN_END, false]]) {
    T.reset({ fallback: true });
    if (okAt !== null) fs.writeFileSync(T.ENV.ENGINE_STATE_FILE, JSON.stringify({ v: 1, engines: { claude: { blocked: null, lastOkAt: now() + okAt, uses: [] } } }), 'utf-8');
    stop({ ended_at: now() - 50, until: now() - 1 });
    recordAutoSubscriptionStop(text);
    eq(`★ 기한이 지난 뒤 또 거절 — ${name}`, claudeSubscriptionEnded(), want);
    recordAutoSubscriptionStop(text);
    eq(`이어서 또 거절 — ${name}`, claudeSubscriptionEnded(), want);
  }
} catch (err) {
  T.fails.push(`검사가 터짐 — ${err?.stack ?? err}`);
}
T.finish('통과 — 멈춤 안내 말 (구독이 끝난 것이 확실할 때만 그 말 · 까닭을 모르면 「쓸 수 없어」 · 시각을 모르면 시각 없음 · 방과 끔은 예전 말)');
