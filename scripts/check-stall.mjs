/**
 * 소식이 끊긴 Claude 차례를 끊고 다음 엔진으로 넘기나(work-assistant TSK-141.161 · L1 「응답 없음 — DM 이 끝나지 않음」).
 *
 *   npm run check:stall     (먼저 `npm run build`)
 *
 * 왜 재나 — Claude 가 아무 소식 없이 멈추면 대화 차례가 끝없이 기다렸다. DM 은 답이 없고 서랍은 판 단추까지 섰다.
 *
 * 보는 것
 *   - 시계(`stall-watch.ts`) — 모델을 기다리는 구간(시작 뒤 첫 소식 전, 도구 결과 뒤)에서만 잰다. 도구가 도는 동안과 하위 에이전트,
 *     결과 뒤의 침묵은 안 잰다. 재시도 알림(`api_retry`)은 진전이 아니다. 끊어도 안 닫히는 흐름에 안 매달린다. 타이머가 안 남는다
 *   - 대화 차례 — 끊은 뒤 과부하처럼 10분 막힘으로 적고 GPT 가 받는다. 이미 돈 쓰기는 「이미 한 것」으로 넘어간다. 쥔 글과 GPT 답이
 *     함께 나가지 않는다. 사람이 끊은 것, 새 DM 이 끊은 것은 막힘으로 안 적는다
 * 슬랙도 모델도 안 부른다. 시험은 제한을 0.3초로 줄여 돈다(운영 기본 5분).
 */
import './lib/fresh-dist.mjs';
import { setupTurns } from './lib/turn-harness.mjs';

const T = setupTurns('stall');
const { ev, eq, ok, sleep } = T;
const SW = T.dist('stall-watch.js');
const MS = 300;
const gpt = () => T.fake.calls().length;
const nowSec = () => Math.floor(Date.now() / 1000);
/** 차례가 `ms` 안에 끝나나 — 안 끝나면 'hung' */
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'hung')]);

// ---------------------------------------------------------------- 시계
const retry = { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 100, error_status: null, error: 'unknown' };
const delta = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '가' } } };
const inner = (e) => ({ ...e, parent_tool_use_id: 'task-1' });
const taskUse = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'task-1', name: 'Task', input: {} }] } };
const taskRes = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'task-1', content: 'ok' }] } };
/** 흐름 하나를 시계에 얹어 돌린다 — 숫자는 그만큼 쉬고, `'hang'` 은 영영 안 닫힌다 */
async function watch(script, ms = MS) {
  const src = (async function* () {
    for (const e of script) {
      if (typeof e === 'number') { await sleep(e); continue; }
      if (e === 'hang') await new Promise(() => {});
      yield e;
    }
  })();
  let stall = null;
  const seen = [];
  const t0 = Date.now();
  for await (const e of SW.watchStall(src, ms, (info) => { stall = info; })) seen.push(e.type === 'system' ? e.subtype : e.type);
  return { stall: stall ? stall.phase : null, seen, took: Date.now() - t0 };
}

try {
  {
    let r = await watch(['hang']);
    eq('시계 — 시작 뒤 첫 소식이 없으면 끊음', [r.stall, r.took >= MS - 20 && r.took < MS + 400], ['model', true]);
    r = await watch([ev.init, ev.tool('t1', 'python slow.py'), MS * 3, ev.res('t1'), ev.text('끝'), ev.ok('끝')]);
    eq('시계 — 도구가 도는 동안의 침묵은 안 끊음', [r.stall, r.seen.at(-1)], [null, 'result']);
    r = await watch([ev.init, taskUse, inner(ev.text('안쪽 글')), inner(ev.tool('in-1', 'grep x')), MS * 2, inner(ev.res('in-1')), MS * 2,
      taskRes, ev.text('끝'), ev.ok('끝')]);
    eq('시계 — 하위 에이전트가 도는 동안은 안 끊음(안쪽 도구가 끝나도)', [r.stall, r.seen.at(-1)], [null, 'result']);
    r = await watch([ev.init, ev.tool('t1', 'x'), ev.res('t1'), 'hang']);
    eq('시계 — 도구 결과 뒤 소식이 없으면 끊음', r.stall, 'model');
    r = await watch([ev.init, taskUse, MS * 2, taskRes, 'hang']);
    eq('시계 — 하위 에이전트가 끝난 뒤 소식이 없으면 끊음', r.stall, 'model');
    r = await watch([ev.init, ...Array.from({ length: 12 }, () => [MS / 3, retry]).flat(), ev.text('늦은 답'), ev.ok('늦은 답')]);
    eq('시계 — 재시도 알림만 되풀이되면 끊음(진전이 아님)', [r.stall, r.took < MS * 2], ['model', true]);
    r = await watch([ev.init, ...Array.from({ length: 9 }, () => [MS / 3, delta]).flat(), ev.text('긴 답'), ev.ok('긴 답')]);
    eq('시계 — 조각 글이 오는 동안은 안 끊음', [r.stall, r.seen.at(-1)], [null, 'result']);
    r = await watch([ev.init, ev.text('먼저 답'), ev.ok('먼저 답'), MS * 3, ev.text('뒤에 온 답'), ev.ok('뒤에 온 답')]);
    eq('시계 — 결과 뒤의 침묵(뒤에 돌린 하위 에이전트)은 안 끊음', [r.stall, r.seen.filter((x) => x === 'result').length], [null, 2]);
    r = await watch([ev.init, ev.text('먼저 답'), ev.ok('먼저 답'), MS * 2, ev.text('다시 시작'), 'hang']);
    eq('시계 — 결과 뒤 다시 소식이 온 다음 끊기면 끊음', r.stall, 'model');
    r = await watch([ev.init, taskUse, taskRes, ev.text('먼저 답'), ev.ok('먼저 답'), inner(ev.tool('in-1', 'grep x')), MS * 3, inner(ev.res('in-1')),
      ev.text('조사 결과'), ev.ok('조사 결과')]);
    eq('★ 시계 — 답한 뒤 뒤에 돌린 하위 에이전트의 안쪽 도구가 오래 돌아도 안 끊음', [r.stall, r.seen.at(-1)], [null, 'result']);
    r = await watch([ev.init, MS * 2, ev.text('끝'), ev.ok('끝')], 0);
    eq('시계 — 0 이면 끔', [r.stall, r.seen.at(-1)], [null, 'result']);
    // 타이머가 안 남나 — 시계가 건 타이머는 모두 지워져야 한다
    const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    const live = new Set();
    globalThis.setTimeout = (fn, ms, ...a) => { const h = realSet(fn, ms, ...a); if (ms > 50_000) live.add(h); return h; };
    globalThis.clearTimeout = (h) => { live.delete(h); return realClear(h); };
    try {
      await watch([ev.init, ev.text('가'), ev.tool('t1', 'x'), ev.res('t1'), ev.text('끝'), ev.ok('끝')], 60_000);
      eq('시계 — 끝난 뒤 남은 타이머 없음', live.size, 0);
      const gen = SW.watchStall((async function* () { yield ev.init; yield ev.text('가'); await new Promise(() => {}); })(), 60_000, () => {});
      await gen.next(); await gen.next();
      const pending = gen.next();
      await sleep(20);
      void pending; await Promise.race([gen.return(), sleep(50)]);
      ok('시계 — 받는 쪽이 먼저 나가도 타이머가 안 남음(대조: 기다리는 동안은 하나)', live.size <= 1);
    } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; }
    const keep = process.env.TURN_STALL_MS;
    delete process.env.TURN_STALL_MS;
    eq('값 — 기본 5분', SW.stallMs(), 300_000);
    process.env.TURN_STALL_MS = '0'; eq('값 — 0 이면 끔', SW.stallMs(), 0);
    process.env.TURN_STALL_MS = '엉뚱'; eq('값 — 못 읽으면 기본', SW.stallMs(), 300_000);
    if (keep === undefined) delete process.env.TURN_STALL_MS; else process.env.TURN_STALL_MS = keep;
  }

  // ---------------------------------------------------------------- 대화 차례
  process.env.TURN_STALL_MS = String(MS);
  const overload = () => { const b = T.engineState.blocked('claude'); return b ? [b.kind, Math.round((b.until - nowSec()) / 60)] : null; };
  const CMD = 'python -X utf8 bin/tasks.py log --id TSK-1 --text 시작';
  // ① 사람 DM — 끊어도 안 닫히는 흐름
  {
    T.reset({ fallback: true, queue: [[ev.init, { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm('오늘 할 일 알려 줘'), 5000);
    ok('★ 소식이 없는 차례가 끝남(끊어도 안 닫히는 흐름)', sink !== 'hung');
    eq('★ GPT 가 이어 받음', [gpt() - n0, sink.engine, sink.outcome], [1, 'codex', 'ok']);
    ok('GPT 답이 나감', T.has(t.posts, 'GPT 가 처음부터 다시 쓴 답'));
    eq('★ 과부하처럼 10분 막힘', overload(), ['overload', 10]);
    // 다음 말씀은 또 기다리지 않는다
    T.claudeCalls.length = 0;
    const t1 = Date.now();
    await within(t.dm('그럼 내일은?'), 5000);
    eq('다음 말씀은 Claude 를 안 띄우고 바로 GPT', [T.claudeCalls.length, gpt() - n0], [0, 2]);
    ok('다음 말씀은 제한 시간을 또 기다리지 않음', Date.now() - t1 < 5000);
  }
  // ② 쓰기 도구를 돌린 뒤 소식이 끊김 — 「이미 한 것」으로 넘어감
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.tool('t1', CMD), ev.res('t1'), { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm('TSK-1 에 시작했다고 적어 줘'), 5000);
    eq('쓰기 뒤 끊김 — GPT 가 받음', [sink === 'hung', gpt() - n0], [false, 1]);
    const prompt = String(T.fake.calls().at(-1)?.prompt ?? '');
    ok('★ 이미 돈 쓰기를 「이미 한 것」으로 넘김', prompt.includes('이미 한 것') && prompt.includes('tasks.py log'));
  }
  // ③ 도구가 오래 도는 차례 — 안 끊고 Claude 가 답함
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.tool('t1', 'python slow.py'), { sleep: MS * 3 }, ev.res('t1'), ev.text('오래 걸렸지만 끝났어요'),
      ev.ok('오래 걸렸지만 끝났어요')]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm('긴 작업 돌려 줘'), 8000);
    ok('도구가 오래 돌아도 Claude 가 답함', T.has(t.posts, '오래 걸렸지만 끝났어요'));
    eq('도구가 오래 돎 — 넘기지도 막지도 않음', [gpt() - n0, T.engineState.blocked('claude'), sink.outcome], [0, null, 'ok']);
  }
  // ④ 글을 쥔 채 소식이 끊김 — 쥔 글과 GPT 답이 함께 나가지 않는다
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.text('확인해 볼게요. 쥔 글이에요.'), { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    await within(t.dm('오늘 할 일 알려 줘'), 5000);
    eq('쥔 글 — 답은 GPT 것 하나', [T.has(t.posts, '쥔 글이에요'), T.has(t.posts, 'GPT 가 처음부터 다시 쓴 답'), gpt() - n0], [false, true, 1]);
  }
  // ⑤ 서랍 차례 — 같은 길
  {
    T.reset({ fallback: true, queue: [[ev.init, { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm(`[서랍 차례 ${'a'.repeat(32)}]\n오늘 할 일 알려 줘`, { pushed: true, drawer: true }), 5000);
    eq('서랍 차례 — 끝나고 GPT 가 받음', [sink === 'hung', gpt() - n0, sink.engine], [false, 1, 'codex']);
  }
  // ⑥ 넘길 수 없는 차례(채널) — 끝나고 모아 둠. 「붐벼서 잠깐 멈췄어요」(이미 있는 문구)
  {
    T.reset({ fallback: true, queue: [[ev.init, { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm('이 저장소 빌드 좀 봐 줘', { channel: 'C_ROOM' }), 5000);
    eq('채널 — 끝나고 모아 둠', [sink === 'hung', gpt() - n0, sink.outcome, T.bridge.failed.map((f) => f.why)], [false, 0, 'overload', ['limit']]);
    ok('채널 — 과부하 안내(있던 문구)', T.has(t.posts, '붐벼서'));
  }
  // ⑦ 사람이 끊은 차례(-stop)의 흐름이 안 닫힘 — 막힘으로 안 적고 다른 엔진으로도 안 넘김
  {
    T.reset({ fallback: true, queue: [[ev.init, { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const a = t.dm('오늘 할 일 알려 줘');
    await T.running(1, 30);
    const proc = [...t.h.activeProcesses.values()][0];
    (t.h.stoppedTurns ??= new WeakSet()).add(proc);
    proc.interrupt();
    const sink = await within(a, 5000);
    eq('사람이 끊음 — 끝나되 막힘도 넘김도 없음', [sink === 'hung', gpt() - n0, T.engineState.blocked('claude')], [false, 0, null]);
  }
  // ⑧ 새 DM 이 끊은 차례의 흐름이 안 닫힘 — 막힘으로 안 적고, 답은 새 차례 것 하나
  {
    const NEW = '둘 다 봤어요\n[앞 말씀 1 답함]';
    T.reset({ fallback: true, hold: true, queue: [[ev.init, { hang: true }], [ev.init, ev.text(NEW), ev.ok(NEW)]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const a = t.dm('B2A 보고서 어디까지 했지?');
    await T.running(1, 30);
    const b = t.dm('KAI 자료도 같이 봐 줘');
    const done = await within(Promise.all([a, b]), 6000);
    eq('새 DM 이 끊음 — 두 차례 다 끝나고 막힘도 넘김도 없음', [done === 'hung', gpt() - n0, T.engineState.blocked('claude')], [false, 0, null]);
    ok('새 DM 이 끊음 — 새 답이 나감', T.has(t.posts, '둘 다 봤어요'));
  }
  // ⑧-2 이미 답이 나간 차례가 뒤 구간에서 멈춤 — 끝내되 GPT 가 같은 말씀에 또 답하지 않는다
  {
    T.reset({ fallback: true, queue: [[ev.init, ev.text('첫 답이에요'), ev.ok('첫 답이에요'), ev.tool('t1', 'x'), ev.res('t1'), { hang: true }]] });
    const n0 = gpt();
    const t = T.makeHandler();
    const sink = await within(t.dm('이거 조사해 줘'), 5000);
    eq('★ 답한 뒤 멈춤 — 끝나고 답은 하나', [sink === 'hung', T.has(t.posts, '첫 답이에요'), gpt() - n0, sink.outcome], [false, true, 0, 'ok']);
    eq('답한 뒤 멈춤 — 실패로 안 적음', T.bridge.failed, []);
  }
  // ⑨ 대조 — 보통 차례는 그대로
  {
    T.reset({ fallback: true, queue: [T.answer('보통 답이에요')] });
    const t = T.makeHandler();
    const sink = await within(t.dm('안녕'), 5000);
    eq('보통 차례(대조)', [T.has(t.posts, '보통 답이에요'), sink.outcome, T.engineState.blocked('claude')], [true, 'ok', null]);
  }
} catch (e) {
  T.fails.push(`검사가 터짐 — ${e?.stack ?? e}`);
}
T.finish('통과 — 소식이 끊긴 차례 (모델을 기다리는 구간만 잼 · 도구와 하위 에이전트와 결과 뒤는 안 잼 · 재시도 알림은 진전 아님 · 안 닫히는 흐름에 안 매달림 · 타이머 안 남음 · 10분 막힘과 GPT · 이미 한 것 넘김 · 사람과 새 DM 이 끊은 것과 안 섞임)');
