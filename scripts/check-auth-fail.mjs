/**
 * 구독 Claude 의 로그인 오류가 다른 엔진으로 넘어가나(work-assistant TSK-141.161 · L1 「안 적어 두면 로그인 거절에서 샙니다」).
 *
 *   npm run check:authfail     (먼저 `npm run build`)
 *
 * 왜 재나 — 로그인이 거절되면 SDK 가 오류 칸 `authentication_failed` 와 영어 글(「Failed to authenticate…」, 「… · Please run /login」)을
 * 낸다. 봇은 「login reached its time limit」만 알아, 나머지는 영어 오류 글이 실장님 DM 과 서랍에 답으로 나가고 GPT 로 안 넘어갔다.
 *
 * 보는 것 — 오류 표시가 붙은 로그인 오류는 엔진 막힘 `auth` 10분으로 적히고(구독 멈춤 파일이 아님), 같은 사다리를 타며 영어 글이
 * 안 나간다. 월 API 크레딧 키의 오류와 보통 답이 이 문구를 설명하는 것은 뺀다. 서랍, 메일 차례도 같은 길. 채널은 모아 둔다.
 * 글은 2026-12-24 판 Claude Code 실행 파일에서 뽑은 것. 슬랙도 모델도 안 부른다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('auth-fail');
const { ev, eq, ok } = T;
const rl = T.dist('rate-limit-utils.js');
const { ClaudeTap } = T.dist('engine-tap.js');
const { EngineState } = T.dist('engine-state.js');
const ENGLISH = /Failed to authenticate|Please run|OAuth token|authentication_error|logged in/i;
const english = (posts) => posts.some((p) => ENGLISH.test(`${p.text ?? ''} ${JSON.stringify(p.blocks ?? [])}`));
const gpt = () => T.fake.calls().length;
const nowSec = () => Math.floor(Date.now() / 1000);
const errResult = (text) => ({ type: 'result', subtype: 'success', is_error: true, result: text, session_id: T.SID,
  total_cost_usd: 0, duration_ms: 0, permission_denials: [] });
/** SDK 가 대신 만든 오류 메시지(오류 칸) + 오류 결과 */
const flagged = (text, error = 'authentication_failed') => [ev.init, ev.text(text, { error }), errResult(text)];
/** 오류 칸 없이 글만 오고 오류 결과로 끝남 — 더 나쁜 쪽 */
const plain = (text) => [ev.init, ev.text(text), errResult(text)];
const EXPIRED_401 = 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. '
  + 'Please obtain a new token or refresh your existing token."}}';
// 실행 파일에서 뽑은 글
const TEXTS = [
  EXPIRED_401,
  'Failed to authenticate: your claude.ai login expired.',
  'Failed to authenticate: OAuth token revoked. Log in again.',
  'OAuth token revoked · Please run /login',
  'Login expired · Please run /login',
  'Not logged in · Please run /login',
  'Session expired. Please run /login',
  'Your session has expired. Please run /login to sign in again.',
  'OAuth token has been revoked',
];
const authBlock = () => {
  const b = T.engineState.blocked('claude');
  return b ? [b.kind, Math.round((b.until - nowSec()) / 60)] : null;
};

try {
  // ① 사람 DM — 오류 칸이 붙은 로그인 오류
  {
    T.reset({ fallback: true, queue: [flagged(EXPIRED_401)] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await t.dm('오늘 할 일 알려 줘');
    ok('★ 영어 오류 글을 안 올림', !english(t.posts));
    eq('★ GPT 가 이어 받음', [gpt() - n0, sink.engine, sink.outcome], [1, 'codex', 'ok']);
    ok('GPT 답이 나감', T.has(t.posts, 'GPT 가 처음부터 다시 쓴 답'));
    eq('★ 엔진 막힘 auth 10분', authBlock(), ['auth', 10]);
    ok('구독 멈춤 파일에는 안 적음(로그인 기한 끝남과 다른 길)', !fs.existsSync(T.subStops));
    // 10분 안의 다음 말씀 — Claude 를 안 띄우고 바로 GPT
    T.claudeCalls.length = 0;
    await t.dm('그럼 내일은?');
    eq('막힌 동안 다음 말씀은 Claude 를 안 띄움', [T.claudeCalls.length, gpt() - n0], [0, 2]);
  }
  // ② 실행 파일의 글마다 — 오류 칸 없이 글과 오류 결과만 와도
  for (const text of TEXTS) {
    T.reset({ fallback: true, queue: [plain(text)] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm('오늘 할 일 알려 줘');
    ok(`「${text.slice(0, 40)}」 — 영어 오류 글을 안 올림`, !english(t.posts));
    eq(`「${text.slice(0, 40)}」 — GPT 가 받고 auth 10분`, [gpt() - n0, authBlock()], [1, ['auth', 10]]);
  }
  // ③ 처음 보는 글 — 오류 칸만으로
  {
    T.reset({ fallback: true, queue: [flagged('Sign-in problem (처음 보는 글)')] });
    const n0 = gpt();
    const t = T.makeHandler();
    await t.dm('오늘 할 일 알려 줘');
    ok('오류 칸만으로 — 그 글을 안 올림', !T.has(t.posts, 'Sign-in problem'));
    eq('오류 칸만으로 — GPT 가 받고 auth 10분', [gpt() - n0, authBlock()], [1, ['auth', 10]]);
  }
  // ④ 서랍 차례와 메일 차례 — 같은 길
  for (const [name, text, extra] of [
    ['서랍', `[서랍 차례 ${'a'.repeat(32)}]\n오늘 할 일 알려 줘`, { pushed: true, drawer: true }],
    ['메일', '[메일] 후보 1건', { pushed: true, mail: true }],
  ]) {
    T.reset({ fallback: true, queue: [flagged(EXPIRED_401)] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await t.dm(text, extra);
    ok(`${name} 차례 — 영어 오류 글을 안 올림`, !english(t.posts));
    eq(`${name} 차례 — GPT 가 이어 받음`, [gpt() - n0, sink.engine], [1, 'codex']);
  }
  // ⑤ 넘길 수 없는 차례(채널) — 영어 글 없이 예전 한도 길로 모아 둠
  {
    T.reset({ fallback: true, queue: [flagged(EXPIRED_401)] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await t.dm('이 저장소 빌드 좀 봐 줘', { channel: 'C_ROOM' });
    ok('채널 — 영어 오류 글을 안 올림', !english(t.posts));
    eq('채널 — 안 넘기고 모아 둠', [gpt() - n0, sink.outcome, T.bridge.failed.map((f) => f.why)], [0, 'limited', ['limit']]);
  }
  // ⑥ 보통 답이 이 문구를 설명 — 오류가 아니다
  {
    const said = '어제 멈춘 까닭은 로그인이에요.\n• 로그에 「OAuth token revoked · Please run /login」이 찍혔어요\n• 다시 로그인하신 뒤로는 괜찮아요';
    T.reset({ fallback: true, queue: [T.answer(said)] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await t.dm('어제 왜 멈췄어?');
    ok('설명하는 답은 그대로 나감', T.has(t.posts, 'Please run /login'));
    eq('설명하는 답 — 막힘도 넘김도 없음', [gpt() - n0, T.engineState.blocked('claude'), sink.outcome], [0, null, 'ok']);
  }
  // ⑦ 판정 함수 — 월 API 크레딧 키의 오류와 오류 표시 없는 글은 뺀다
  {
    const f = rl.isClaudeLoginFailure ?? (() => '함수 없음');
    for (const text of TEXTS) eq(`오류 결과의 「${text.slice(0, 30)}」`, f(true, text), true);
    eq('오류 칸만', f('authentication_failed', ''), true);
    eq('API 키 — Invalid API key', f('authentication_failed', 'Invalid API key · Fix external API key'), false);
    eq('API 키 — invalid x-api-key', f(true, 'Failed to authenticate. API Error: 401 {"error":{"type":"authentication_error","message":"invalid x-api-key"}}'), false);
    eq('크레딧 소진', f('billing_error', 'Credit balance too low · Add funds'), false);
    eq('오류 표시 없는 글', f(undefined, 'OAuth token revoked · Please run /login'), false);
    eq('다른 오류 칸과 다른 글', f('overloaded', 'API Error: 529 Overloaded'), false);
    eq('도구가 낸 글 — not logged in 만으로는 아님', f(true, 'gh: not logged in to any hosts'), false);
  }
  // ⑧ 전송 탭 — 구독 흐름만 적고 월 API 크레딧 흐름은 안 적는다. 예약 일도 같은 탭을 지난다
  {
    const mk = () => new EngineState({ file: `${T.TMP}/tap-${Math.random()}.json`, legacyFile: `${T.TMP}/tap-none.json` });
    const kind = (s, e = 'claude') => s.blocked(e)?.kind ?? null;
    let s = mk();
    new ClaudeTap(s, 'claude').see(ev.text(EXPIRED_401, { error: 'authentication_failed' }));
    eq('탭 — 구독 흐름의 오류 칸', [kind(s), Math.round((s.blocked('claude')?.until - s.nowSec()) / 60)], ['auth', 10]);
    s = mk();
    new ClaudeTap(s, 'claude').see(errResult('OAuth token revoked · Please run /login'));
    eq('탭 — 구독 흐름의 오류 결과', kind(s), 'auth');
    s = mk();
    { const tap = new ClaudeTap(s, 'claude'); tap.see(ev.text(EXPIRED_401, { error: 'authentication_failed' })); tap.see(errResult(EXPIRED_401)); }
    eq('탭 — 한 흐름에 한 번만(10분 그대로)', Math.round((s.blocked('claude')?.until - s.nowSec()) / 60), 10);
    s = mk();
    new ClaudeTap(s, 'claude-api').see(ev.text('Invalid API key · Fix external API key', { error: 'authentication_failed' }));
    new ClaudeTap(s, 'claude-api').see(errResult('Invalid API key · Fix external API key'));
    eq('탭 — 월 API 크레딧 흐름은 구독 칸에 안 적음', kind(s), null);
    s = mk();
    new ClaudeTap(s, 'claude').see(ev.text('보통 답이에요. OAuth token revoked · Please run /login 이라고 찍혔어요'));
    new ClaudeTap(s, 'claude').see(ev.ok('끝'));
    eq('탭 — 보통 답은 안 적음', kind(s), null);
    s = mk();
    s.recordBlocked('claude-api', { kind: 'auth' });
    eq('다른 auth 는 그대로 한 시간', Math.round((s.blocked('claude-api').until - s.nowSec()) / 60), 60);
  }
  // ⑧-2 결과 없이 던진 로그인 오류 — 같은 갈래로 적고 영어 글은 안 나간다
  {
    T.reset({ fallback: true, queue: [[ev.init, { throw: 'OAuth token revoked · Please run /login' }]] });
    const t = T.makeHandler({ quietErrors: true });
    const error = new Error('OAuth token revoked · Please run /login');
    t.h.sdkHandler.runQuery = () => ({ interrupt() {}, async *[Symbol.asyncIterator]() { yield ev.init; throw error; } });
    await t.dm('오늘 할 일 알려 줘');
    ok('던진 로그인 오류 — 영어 글을 안 올림', !english(t.posts));
    eq('던진 로그인 오류 — auth 10분, 모아 둠', [authBlock(), T.bridge.failed.map((f) => f.why)], [['auth', 10], ['limit']]);
  }
  // ⑨ 다시 로그인하시면 10분을 기다리지 않고 바로 Claude 로 — 다른 막힘은 그대로 둔다
  {
    T.reset();
    const { h } = T.makeHandler();
    let drained = 0;
    h.drainStuck = async () => { drained += 1; };
    h.engineRecovery = { init() {} };
    h.engineNotice = { init() {} };
    const watch = T.engineState.startWatch;
    T.engineState.startWatch = () => {};
    h.startEngineWatch();
    T.engineState.startWatch = watch;
    T.engineState.recordBlocked('claude', { kind: 'auth', retrySec: 600 });
    h.accountManager.onSynced();
    eq('다시 로그인하심 — 로그인 막힘을 걷고 밀린 것을 돌림', [T.engineState.blocked('claude'), drained], [null, 1]);
    T.engineState.recordBlocked('claude', { kind: 'usage' });
    h.accountManager.onSynced();
    eq('한도 막힘은 로그인으로 안 걷음', [T.engineState.blocked('claude')?.kind, drained], ['usage', 1]);
  }
} catch (e) {
  T.fails.push(`검사가 터짐 — ${e?.stack ?? e}`);
}
T.finish('통과 — 구독 Claude 로그인 오류 (영어 글 안 올림 · GPT 가 이어 받음 · 엔진 막힘 auth 10분 · 서랍과 메일도 같은 길 · 채널은 모아 둠 · API 키 오류와 설명하는 답은 뺌)');
