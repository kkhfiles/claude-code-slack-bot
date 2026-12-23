/**
 * 연달아 끊긴 말씀이 하나도 안 사라지나(2026-12-23 · 사고 ic-20261223-4).
 *
 *   npm run check:cutchain
 *
 * 왜 재나 — 12/23 07:23 물음(B2A 보고서)이 47초 뒤 둘째 말에 끊기고, 둘째 차례도 5분 뒤 셋째 말에 끊겼다. 봇은 셋째
 * 차례에 **둘째 말만** 넘겨 첫 물음이 사라졌다. 끊긴 차례의 캡처는 「정상 끝」으로 닫혀 안전망에도 안 남았고, 한 시간 뒤
 * 실장님이 다시 물으실 때까지 아무도 몰랐다. 12/17 13:04 에는 서랍으로 온 데스크 답이 끊겼는데 이어받은 차례가 없었다.
 *
 * 보는 것 — 끊긴 말씀은 넷 중 하나로 끝난다: 이어받은 차례가 답함(캡처 닫음), 또 끊겨 그다음 차례로 넘어감, 답을 못 받아
 * 실패로 적고 드레인이 그 말만 다시 돌림, 사람이 `-stop` 으로 버림.
 *
 * 슬랙도 Claude 도 안 부른다. 대화 처리기는 `dist` 의 진짜 `handleMessage` 를 껍데기에 얹고, Claude 는 SDK 의 `query` 를
 * 바꿔 끼운다(`check:defercatch` 와 같은 방식).
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-chain-'));
const WA_ROOT = path.join(TMP, 'wa-root');
fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
// 업무 비서 뿌리로 알아보는 표시 — 없으면 대체 엔진으로 넘기지 않는다
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'raise SystemExit(2)', 'utf-8');
fs.mkdirSync(path.join(TMP, 'home'), { recursive: true });
const STATE = path.join(TMP, 'wa-state');
fs.mkdirSync(path.join(STATE, 'stanley'), { recursive: true });
const ENV = {
  ENGINE_STATE_FILE: path.join(TMP, 'engine-state.json'),
  RATE_LIMIT_UNTIL_FILE: path.join(TMP, 'rate-limit-until.json'),
  HELD_FILES_DIR: path.join(TMP, 'held'),
  WORK_ASSISTANT_STATE: STATE,
  WORK_ASSISTANT_HOME: path.join(TMP, 'wa-home'),
  WORK_EVENTS_FILE: path.join(TMP, 'events.jsonl'),
  INFLIGHT_SESSIONS_FILE: path.join(TMP, 'inflight.json'),
  FALLBACK_LEDGER_FILE: path.join(TMP, 'ledger.jsonl'),
  ENGINE_DRILL_FILE: path.join(TMP, 'drill.json'),
  SENA_EPISODES_DIR: path.join(TMP, 'episodes'),
  USERPROFILE: path.join(TMP, 'home'),
  HOME: path.join(TMP, 'home'),
  CODEX_QUOTA_PYTHON: 'python-없는-이름-2026',
  LADDER_PYTHON: 'python-없는-이름-2026',
  LLM_PLAYBOOK_MODELS: path.join(TMP, 'no-models.json'),
};
const setEnv = () => { Object.assign(process.env, ENV); };
setEnv();
fs.mkdirSync(ENV.WORK_ASSISTANT_HOME, { recursive: true });

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { config } = require(path.join(ROOT, 'dist', 'config.js'));
setEnv();
config.workAssistant.root = WA_ROOT;
config.assistant.dmChannel = 'D_DM';
config.bot.allowUsers = ['U_ME'];
for (const k of ['DM_FALLBACK', 'DM_FALLBACK_AGY', 'ENGINE_NOTICE', 'HOLD_V2']) delete process.env[k];

const wa = require(path.join(ROOT, 'dist', 'work-assistant.js'));
const dmf = require(path.join(ROOT, 'dist', 'dm-fallback.js'));
const { EngineNotice } = require(path.join(ROOT, 'dist', 'engine-notice.js'));
const { ChannelGate } = require(path.join(ROOT, 'dist', 'hold-replay.js'));
const { SdkHandler } = require(path.join(ROOT, 'dist', 'sdk-handler.js'));
const { FileHandler } = require(path.join(ROOT, 'dist', 'file-handler.js'));
const { SlackHandler } = require(path.join(ROOT, 'dist', 'slack-handler.js'));

// 파이썬 다리 — 가짜(닫은 캡처와 실패로 적은 캡처를 센다)
const bridge = { captures: 0, closed: [], failed: [] };
wa.isWorkAssistantEnabled = () => true;
wa.captureToInbox = () => ({ id: `cap-${++bridge.captures}` });
wa.checkinMap = async () => '';
wa.quickUpdate = async () => ({ kind: 'not-quick' });
wa.markCaptureFailed = async (id, why, extra) => { bridge.failed.push({ id, why, extra }); };
wa.dropCapture = async () => {};
wa.pendingHeld = async () => ({ run: [], tell: [] });
wa.closeDmCapture = async (id) => { bridge.closed.push(id); };

// ---------------------------------------------------------------- Claude 가짜 — 부를 때마다 줄에서 하나씩 꺼낸다
const SID = 'sess-1';
const ev = {
  init: { type: 'system', subtype: 'init', session_id: SID, tools: [] },
  text: (t) => ({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text: t }] } }),
  ok: (t) => ({ type: 'result', subtype: 'success', is_error: false, result: t, session_id: SID,
    total_cost_usd: 0, duration_ms: 1, permission_denials: [] }),
  err: () => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '도구가 넘어졌습니다',
    session_id: SID, total_cost_usd: 0, duration_ms: 1, permission_denials: [] }),
};
const answer = (t) => [ev.init, ev.text(t), ev.ok(t)];
let queue = [];
const claudeCalls = [];
SdkHandler.queryFn = ({ prompt, options }) => {
  claudeCalls.push({ prompt: typeof prompt === 'string' ? prompt : '(흐름)', options });
  const events = queue.shift() ?? answer('(줄에 없는 차례)');
  return (async function* () {
    for (const e of events) {
      if (options?.abortController?.signal?.aborted) return;
      if (e.sleep) {
        await sleep(e.sleep);
        if (options?.abortController?.signal?.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        continue;
      }
      await new Promise((r) => setImmediate(r));
      yield e;
    }
  })();
};

function sessionStore() {
  const m = new Map();
  return {
    getSessionKey: (u, c, t) => `${u}-${c}-${t || 'direct'}`,
    getSession(u, c, t) { return m.get(this.getSessionKey(u, c, t)); },
    createSession(u, c, t) {
      const s = { userId: u, channelId: c, threadTs: t, isActive: true, lastActivity: new Date() };
      m.set(this.getSessionKey(u, c, t), s);
      return s;
    },
    removeSession() { return true; }, scheduleSave() {}, saveNow() {},
  };
}

let tsBase = Math.floor(Date.now() / 1000) + 1000;
function makeHandler() {
  const h = Object.create(SlackHandler.prototype);
  const posts = [];
  const nextTs = () => `${++tsBase}.000100`;
  h.logger = { info() {}, warn() {}, error(m, e) { if (e instanceof Error) fails.push(`${m} — ${e.message}`); }, debug() {} };
  h.app = { client: {
    chat: {
      postMessage: async (m) => { posts.push(m); return { ts: nextTs() }; },
      update: async () => ({}), delete: async () => ({}),
    },
    reactions: { add: async () => ({}), remove: async () => ({}) },
    conversations: { history: async () => ({ messages: [] }), replies: async () => ({ messages: [] }) },
    users: { info: async () => ({ user: { locale: 'ko-KR' } }) },
    auth: { test: async () => ({ user_id: 'UBOT' }) },
  } };
  h.botUserId = 'UBOT';
  h.userLocales = new Map([['U_ME', 'ko']]);
  h.workingDirManager = {
    parseSetCommand: () => null, isGetCommand: () => false,
    getWorkingDirectory: () => WA_ROOT, hasChannelWorkingDirectory: () => true,
  };
  h.mcpManager = {};
  h.fileHandler = new FileHandler();
  h.fileHandler.cleanupTempFiles = async () => {};
  h.todoManager = { cleanupSession() {} };
  h.sessionScanner = { registerSession() {} };
  h.accountManager = { syncFromCredentialsFile() {}, getAccessToken: async () => null };
  h.cliHandler = sessionStore();
  h.sdkHandler = new SdkHandler({ getServerConfiguration: () => ({}), getDefaultAllowedTools: () => [] });
  h.sdkHandler.prewarm = () => {};
  for (const k of ['activeProcesses', 'fallbackRuns', 'todoMessages', 'originalMessages', 'currentReactions', 'slackChain',
    'channelModels', 'channelPermissionModes', 'channelAlwaysApproveTools', 'lastQueryCosts', 'pendingDenials',
    'pendingOneTimeTools', 'pendingPlans']) h[k] = new Map();
  h.hintShownThreads = new Set();
  h.emojiToReaction = {};
  h.updateMessageReaction = async () => {};
  h.ANCHOR_REACTION = 'hourglass_flowing_sand';
  h.holdGate = new ChannelGate();
  h.assistantScheduler = null;
  h.engineNotice = new EngineNotice({
    ladder: () => dmf.dmLadder(), post: async () => {}, enabled: () => false,
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  const say = async (m) => { posts.push(typeof m === 'string' ? { text: m } : m); return { ts: nextTs() }; };
  const dm = (text, extra = {}) => h.handleMessage({ user: 'U_ME', channel: 'D_DM', ts: nextTs(), text, ...extra }, say);
  return { h, posts, dm };
}

const texts = (posts) => posts.map((p) => String(p.text ?? ''));
const has = (posts, s) => texts(posts).some((t) => t.includes(s));
const reset = (o = {}) => {
  queue = o.queue ?? [];
  claudeCalls.length = 0;
  bridge.captures = 0;
  bridge.closed = [];
  bridge.failed = [];
  fs.rmSync(ENV.INFLIGHT_SESSIONS_FILE, { force: true });
};
/** 도구 하나를 돌리다 `ms` 동안 매달린 차례 — 그 사이 새 DM 이 오면 답 전에 끊긴다 */
const working = (cmd, ms = 400) => [ev.init,
  { type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${cmd}`, name: 'Bash', input: { command: cmd } }] } },
  { type: 'user', session_id: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${cmd}`, content: 'ok' }] } },
  { sleep: ms }, ev.text('끊겨야 할 답'), ev.ok('끊겨야 할 답')];
/** Claude 가 n 번째로 떠서 도구 하나를 돌릴 때까지 기다린다 */
const running = async (n) => {
  for (let i = 0; i < 200 && claudeCalls.length < n; i++) await sleep(10);
  await sleep(80);
};
const prompt = (n) => String(claudeCalls[n - 1]?.prompt ?? '');
const failedIds = () => bridge.failed.map((f) => f.id).sort();
const closedIds = () => [...bridge.closed].sort();
/** 드레인은 부른 횟수만 센다 — 다시 돌리는 규칙은 `check:hold` 가 본다 */
const withDrain = (t) => { t.drains = []; t.h.drainStuck = async (why) => { t.drains.push(why); }; return t; };
const Q1 = 'B2A 보고서 올리기로 한 건 어디까지 했지?';
const Q2 = 'KAI 자료가 맞는 자료인지 다시 볼 것';
const Q3 = '내년 일하는 방법 자료 숙지해 두렴';

process.env.HOLD_V2 = 'on';
try {
  // ================================================================ ① 사고 모양 — 47초 뒤 둘째 말, 5분 뒤 셋째 말. 둘 다 답 전에 끊김
  {
    reset({ queue: [working('recall b2a'), working('mail find KAI'),
      answer('셋 다 봤어요!\n• B2A 는 검토 중\n• KAI 는 맞음\n• 자료 숙지함\n[앞 말씀 1 답함]\n[앞 말씀 2 답함]')] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    const b = t.dm(Q2); await running(2);
    ok('첫 끊김 — 둘째 차례가 첫 말씀을 받음', prompt(2).includes(Q1));
    await a;
    eq('끊긴 차례의 캡처는 이어받은 차례가 답하기 전에 안 닫음', closedIds(), []);
    const c = t.dm(Q3);
    await Promise.all([b, c]);
    ok('★ 연달아 끊김 — 셋째 차례가 첫 말씀도 받음(ic-20261223-4)', prompt(3).includes(Q1));
    ok('연달아 끊김 — 셋째 차례가 둘째 말씀을 받음', prompt(3).includes(Q2));
    ok('연달아 끊김 — 앞 차례마다 한 쓰기를 넘김', prompt(3).includes('recall b2a') && prompt(3).includes('mail find KAI'));
    ok('답은 나감', has(t.posts, 'B2A 는 검토 중'));
    ok('봇만 읽는 표시는 안 나감', !has(t.posts, '[앞 말씀'));
    eq('다 답했으면 앞 말씀 캡처도 닫음', closedIds(), ['cap-1', 'cap-2', 'cap-3']);
    eq('다 답했으면 다시 안 돌림', [failedIds(), t.drains], [[], []]);
  }

  // ================================================================ ② 이어받은 차례가 앞 말씀 하나를 빠뜨림 — 그 말씀만 다시 돌림
  {
    reset({ queue: [working('recall b2a'), working('mail find KAI'), answer('KAI 와 자료만 답함\n[앞 말씀 2 답함]')] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    const b = t.dm(Q2); await running(2);
    await Promise.all([a, b, t.dm(Q3)]);
    await sleep(20);
    eq('빠뜨린 말씀만 실패로 적음', failedIds(), ['cap-1']);
    eq('답한 말씀과 이번 말씀은 닫음', closedIds(), ['cap-2', 'cap-3']);
    const extra = bridge.failed[0]?.extra ?? {};
    ok('다시 돌릴 때 이미 한 쓰기를 넘김(뒤 차례가 한 것까지)', ['recall b2a', 'mail find KAI']
      .every((s) => (extra.done_steps ?? []).some((l) => l.includes(s))));
    eq('30분을 안 기다리고 바로 드레인', t.drains.length, 1);
  }

  // ================================================================ ③ 이어받은 차례가 오류로 끝남 — 앞 말씀을 잃지 않음
  {
    reset({ queue: [working('recall b2a'), [ev.init, ev.err()]] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    await Promise.all([a, t.dm(Q2)]);
    ok('이어받은 차례 오류 — 앞 말씀을 다시 돌림', failedIds().includes('cap-1'));
  }

  // ================================================================ ④ 서랍에서 온 말(데스크 답)이 끊김 — 12/17 13:04 모양
  {
    reset({ queue: [working('answers pending'), answer('데스크 답대로 했고 개선도 맡겼어요\n[앞 말씀 1 답함]')] });
    const t = withDrain(makeHandler());
    const sink = {};
    const a = t.dm(`[서랍 차례 ${'a'.repeat(32)}]\n실장님 답: 「1/4에 다시 구독 예정」`, { pushed: true, drawer: true, outcomeSink: sink });
    await running(1);
    await Promise.all([a, t.dm(Q2)]);
    ok('서랍 말도 다음 차례가 이어받음', prompt(2).includes('1/4에 다시 구독 예정'));
    ok('서랍 차례 번호는 안 넘김(그 서랍 차례는 이미 끝남)', !prompt(2).includes('[서랍 차례'));
    eq('끊긴 차례의 결과는 ok 가 아님', sink.outcome, 'cut');
  }

  // ================================================================ ⑤ 메일 차례가 끊김 — 이어받지 않고 봇이 다시 돌림
  {
    reset({ queue: [working('mail candidates'), answer('KAI 봤어요')] });
    const t = withDrain(makeHandler());
    const sink = {};
    const a = t.dm('[메일] 후보 1건', { pushed: true, mail: true, outcomeSink: sink });
    await running(1);
    await Promise.all([a, t.dm(Q2)]);
    await sleep(20);
    ok('메일 말은 실장님 답에 안 섞음', !prompt(2).includes('[메일] 후보'));
    eq('메일 차례는 실패로 적음', failedIds(), ['cap-1']);
    eq('메일 차례의 결과는 ok 가 아님', sink.outcome, 'cut');
    eq('드레인은 모든 차례가 끝난 뒤 한 번', t.drains.length, 1);
  }

  // ================================================================ ⑥ 첨부가 든 말이 끊김 — 첨부를 보관해 그 말만 다시 돌림
  {
    reset({ queue: [working('read image'), answer('KAI 봤어요')] });
    const t = withDrain(makeHandler());
    const f = path.join(TMP, 'shot.txt');
    fs.writeFileSync(f, '첨부 내용', 'utf-8');
    t.h.fileHandler.downloadAndProcessFiles = async () => [{ path: f, name: 'shot.txt', mimetype: 'text/plain', isImage: false, isText: true, size: 5, tempPath: f }];
    const a = t.dm('이 화면 봐 줘', { files: [{ id: 'F1' }] });
    await running(1);
    await Promise.all([a, t.dm(Q2)]);
    eq('첨부가 든 말은 실패로 적음', failedIds(), ['cap-1']);
    eq('첨부를 보관함', (bridge.failed[0]?.extra?.files ?? []).map((x) => x.name), ['shot.txt']);
  }

  // ================================================================ ⑦ 재시작 — 도는 차례의 기록에 넘겨받은 말씀이 남아 기동이 줍는다
  {
    reset({ queue: [working('recall b2a'), working('mail find KAI', 500)] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    const b = t.dm(Q2); await running(2);
    const rec = Object.values(JSON.parse(fs.readFileSync(ENV.INFLIGHT_SESSIONS_FILE, 'utf-8')))[0];
    eq('도는 차례의 기록에 넘겨받은 캡처', (rec?.carried ?? []).map((c) => c.captureId), ['cap-1']);
    await Promise.all([a, b]);
    bridge.failed = [];
    // 그 순간 봇이 다시 뜬 것처럼 — 기록의 시작 시각을 지난 기동으로 돌리고 기동 점검을 부른다
    fs.writeFileSync(ENV.INFLIGHT_SESSIONS_FILE, JSON.stringify({ k: { ...rec, startedAt: '2026-12-01T00:00:00Z' } }), 'utf-8');
    await t.h.reportInterruptedSessions();
    eq('기동이 둘 다 실패로 적음', failedIds(), ['cap-1', 'cap-2']);
  }

  // ================================================================ ⑧ 사람이 -stop — 넘겨받은 말씀도 다시 안 돌림(사람이 고른 것)
  {
    reset({ queue: [working('recall b2a'), working('mail find KAI')] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    const b = t.dm(Q2); await running(2);
    await t.dm('-stop');
    await Promise.all([a, b]);
    eq('-stop 뒤에는 다시 안 돌림', [failedIds(), t.drains], [[], []]);
  }

  // ================================================================ ⑨ 이어받은 차례에서 Claude 가 막힘 — 대체 엔진도 앞 말씀을 받고, 거기서 -stop 하면 다시 안 돌림
  for (const [label, fb, wantFailed, wantClosed] of [
    ['대체 엔진이 둘 다 답함', { result: 'ok', answer: '답', mark: '답이에요\n[앞 말씀 1 답함]' }, [], ['cap-1', 'cap-2']],
    ['대체 엔진이 앞 말씀을 빠뜨림', { result: 'ok', answer: '답', mark: '답이에요' }, ['cap-1'], ['cap-2']],
    ['대체 엔진 중에 -stop', { result: 'stopped' }, [], []],
  ]) {
    const limited = [ev.init, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } },
      { type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit", session_id: SID, total_cost_usd: 0, duration_ms: 1, permission_denials: [] }];
    reset({ queue: [working('recall b2a'), limited] });
    fs.rmSync(ENV.ENGINE_STATE_FILE, { force: true });
    process.env.DM_FALLBACK = 'on';
    const t = withDrain(makeHandler());
    let got = null;
    t.h.runDmFallback = t.h.runClaudeApiFallback = async (a) => {
      got = a;
      if (fb.mark) await a.say({ text: fb.mark });
      return { steps: [], writeRan: false, answer: '', ...fb };
    };
    const a = t.dm(Q1); await running(1);
    await Promise.all([a, t.dm(Q2)]);
    delete process.env.DM_FALLBACK;
    ok(`${label} — 앞 말씀 메모를 받음`, !!got?.cutNote?.includes(Q1));
    eq(`${label} — 다시 돌릴 것`, failedIds(), wantFailed);
    eq(`${label} — 닫은 것`, closedIds(), wantClosed);
    eq(`${label} — 처리 중 기록이 안 남음`, Object.keys(JSON.parse(fs.readFileSync(ENV.INFLIGHT_SESSIONS_FILE, 'utf-8'))), []);
  }
  fs.rmSync(ENV.ENGINE_STATE_FILE, { force: true });

  // ================================================================ ⑩ 끝맺는 중(캡처 닫기 전)에 봇이 다시 떠도 앞 말씀이 기록에 있음
  {
    reset({ queue: [working('recall b2a'), answer('둘 다 답함\n[앞 말씀 1 답함]')] });
    const t = withDrain(makeHandler());
    let during = null;
    const close = wa.closeDmCapture;
    wa.closeDmCapture = async (id) => {
      if (id === 'cap-1') during = Object.values(JSON.parse(fs.readFileSync(ENV.INFLIGHT_SESSIONS_FILE, 'utf-8'))).map((r) => r.captureId);
      return close(id);
    };
    const a = t.dm(Q1); await running(1);
    await Promise.all([a, t.dm(Q2)]);
    wa.closeDmCapture = close;
    eq('끝맺는 동안 앞 말씀만 기록에 있음', during, ['cap-1']);
    eq('끝맺은 뒤 기록이 비었음', Object.keys(JSON.parse(fs.readFileSync(ENV.INFLIGHT_SESSIONS_FILE, 'utf-8'))), []);
  }

  // ================================================================ ⑪ 1초 안에 말씀 둘이 옴 — 앞 말씀은 한쪽에만 넘어감
  {
    reset({ queue: [working('recall b2a'), answer('답 하나\n[앞 말씀 1 답함]'), answer('답 둘\n[앞 말씀 1 답함]')] });
    const t = withDrain(makeHandler());
    const a = t.dm(Q1); await running(1);
    await Promise.all([a, t.dm(Q2), t.dm(Q3)]);
    eq('앞 말씀을 받은 차례는 하나', claudeCalls.slice(1).filter((c) => String(c.prompt).includes(Q1)).length, 1);
  }

  // ================================================================ ⑫ 한도 글을 받은 직후 끊김 — 앞 말씀을 두 차례가 함께 처리하지 않음
  {
    const cutAtLimit = [ev.init, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } }, { sleep: 400 }];
    reset({ queue: [cutAtLimit, answer('답이에요\n[앞 말씀 1 답함]')] });
    fs.rmSync(ENV.ENGINE_STATE_FILE, { force: true });
    process.env.DM_FALLBACK = 'on';
    const t = withDrain(makeHandler());
    const got = [];
    t.h.runDmFallback = async (a) => {
      got.push(`${a.cutNote}${a.finalPrompt}`);
      await a.say({ text: '답이에요\n[앞 말씀 1 답함]' });
      return { result: 'ok', steps: [], writeRan: false, answer: '답' };
    };
    const a = t.dm(Q1); await running(1);
    await Promise.all([a, t.dm(Q2)]);
    delete process.env.DM_FALLBACK;
    fs.rmSync(ENV.ENGINE_STATE_FILE, { force: true });
    const all = [...got, ...claudeCalls.slice(1).map((c) => String(c.prompt))];
    eq('앞 말씀을 처리한 차례는 하나', all.filter((p) => p.includes(Q1)).length, 1);
    eq('다시 돌릴 것도 없음', failedIds(), []);
  }

  // ================================================================ ⑬ 끊김이 없으면 예전 그대로
  {
    reset({ queue: [answer('했어요')] });
    const t = withDrain(makeHandler());
    await t.dm(Q1);
    ok('끊김 없음 — 넘김 메모 없음', !prompt(1).includes('앞 말씀'));
    eq('끊김 없음 — 자기 캡처만 닫음', [closedIds(), failedIds(), t.drains], [['cap-1'], [], []]);
  }
} finally {
  await sleep(500);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 */ }
}

if (fails.length) {
  console.log(`연달아 끊긴 말씀 — ${fails.length}개 실패`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('연달아 끊긴 말씀 — 넘기기, 빠뜨림 다시 돌리기, 서랍, 메일, 첨부, 재시작, -stop 모두 통과');
process.exit(0);
