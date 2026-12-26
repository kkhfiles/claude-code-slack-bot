/**
 * 주 대화(실장 DM 의 스레드 밖 말씀, 데스크 답, 서랍)의 세션이 늘 하나 띄워져 있나(2026-12-27).
 *
 *   npm run check:mainwarm     (먼저 `npm run build`)
 *
 * 진짜 프로세스도, 슬랙도, 파이썬도 안 부른다 — `SdkHandler.queryFn` 과 파이썬 다리를 바꿔 끼우고 대화 처리기를 통째로 돌린다.
 *
 * 보는 것
 *   1. 미리 띄우기(`keepMainWarm`)가 지은 옵션을 **실제 차례가 그대로 받아 쓰나** — 한 칸만 달라도 못 쓰므로 진짜 차례로 잰다
 *   2. 다시 띄워야 할 때만 띄우나 — 봇이 다시 뜸, 토큰 바뀜, 시간 지남은 띄우고, 쓸 것이 있으면 그대로 둠
 *   3. 띄우면 안 될 때 안 띄우나 — 밤, 차례가 도는 중, Claude 막힘, 세션 없음, 메모리 높음
 *   4. 띄워 둔 프로세스가 죽어 있으면 그 말씀을 새 세션이 받나
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'main-warm-'));
const WA_ROOT = path.join(TMP, 'wa');
fs.mkdirSync(WA_ROOT, { recursive: true });
// **require 보다 먼저** — 운영 상태와 기록을 안 건드린다
Object.assign(process.env, {
  WORK_EVENTS_FILE: path.join(TMP, 'ev.jsonl'),
  ENGINE_STATE_FILE: path.join(TMP, 'engine-state.json'),
  ENGINE_DRILL_FILE: path.join(TMP, 'engine-drill.json'),
  FALLBACK_LEDGER_FILE: path.join(TMP, 'ledger.jsonl'),
  INFLIGHT_SESSIONS_FILE: path.join(TMP, 'inflight.json'),
  WORK_ASSISTANT_STATE: path.join(TMP, 'state'),
  WORK_CAPTURE_STATE_DIR: path.join(TMP, 'capture'),
  BOT_ACTIVITY_DIR: '',
});
const require = createRequire(import.meta.url);
const load = (n) => require(path.join(ROOT, 'dist', `${n}.js`));
const { config } = load('config');
for (const k of ['DM_FALLBACK', 'DM_FALLBACK_AGY', 'ENGINE_NOTICE', 'HOLD_V2']) delete process.env[k];
config.assistant.dmChannel = 'D_DM';
config.bot.allowUsers = ['U_ME'];

const wa = load('work-assistant');
wa.isWorkAssistantEnabled = () => true;
wa.workAssistantRoot = () => WA_ROOT;
let caps = 0;
wa.captureToInbox = () => ({ id: `cap-${++caps}` });
wa.checkinMap = async () => '';
wa.quickUpdate = async () => ({ kind: 'not-quick' });
wa.markCaptureFailed = async () => { };
wa.dropCapture = async () => { };
wa.closeDmCapture = async () => { };
const { engineState } = load('engine-state');
const { EngineNotice } = load('engine-notice');
const { ChannelGate } = load('hold-replay');
const { FileHandler } = load('file-handler');
const { SdkHandler } = load('sdk-handler');
const { SlackHandler, mainWarmTtl } = load('slack-handler');

const fails = [];
let n = 0;
const eq = (label, got, want) => {
  n++;
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
};
const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); };

// --- 시각을 바꿔 끼운다 — 밤에 돌려도 낮처럼 잰다 --------------------------------
const RealDate = Date;
let shift = 0;
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + shift); }
  static now() { return RealDate.now() + shift; }
};
const at = (h, m = 0) => { const d = new RealDate(); d.setHours(h, m, 0, 0); shift = d.getTime() - RealDate.now(); };

// --- 가짜 Claude — 미리 띄운 것은 말이 들어올 때까지 기다린다 ------------------------
const spawned = [];
let uuid = 0;
SdkHandler.queryFn = ({ prompt, options }) => {
  const rec = { warm: typeof prompt !== 'string', prompt: typeof prompt === 'string' ? prompt : '', options, dead: false };
  spawned.push(rec);
  return (async function* () {
    if (rec.dead) throw new Error('Claude Code process exited with code 1');
    if (rec.warm) for await (const m of prompt) { rec.prompt = m.message.content; break; }
    const sid = options.resume ?? `sess-${spawned.length}`;
    yield { type: 'system', subtype: 'init', session_id: sid, tools: [] };
    yield { type: 'assistant', uuid: `u-${++uuid}`, session_id: sid, message: { role: 'assistant', content: [{ type: 'text', text: '답' }] } };
    yield { type: 'result', subtype: 'success', is_error: false, result: '답', session_id: sid, total_cost_usd: 0, duration_ms: 1, permission_denials: [] };
  })();
};

const mcp = { getServerConfiguration: () => ({}), getDefaultAllowedTools: () => [] };
function makeHandler() {
  const h = Object.create(SlackHandler.prototype);
  let ts = Math.floor(RealDate.now() / 1000) + 1000;
  const nextTs = () => `${++ts}.000100`;
  const posts = [];
  h.logger = { info() {}, warn() {}, error() {}, debug() {} };
  h.app = { client: {
    chat: { postMessage: async (m) => { posts.push(m); return { ts: nextTs() }; }, update: async () => ({}), delete: async () => ({}) },
    reactions: { add: async () => ({}), remove: async () => ({}) },
    conversations: { history: async () => ({ messages: [] }), replies: async () => ({ messages: [] }) },
    users: { info: async () => ({ user: { locale: 'ko-KR' } }) }, auth: { test: async () => ({ user_id: 'UBOT' }) },
  } };
  h.botUserId = 'UBOT';
  h.userLocales = new Map([['U_ME', 'ko']]);
  h.workingDirManager = { parseSetCommand: () => null, isGetCommand: () => false, getWorkingDirectory: () => WA_ROOT, hasChannelWorkingDirectory: () => true };
  h.mcpManager = mcp;
  h.fileHandler = new FileHandler();
  h.fileHandler.cleanupTempFiles = async () => {};
  h.todoManager = { cleanupSession() {} };
  h.sessionScanner = { registerSession() {} };
  h.token = 'tok-1';
  h.accountManager = { syncFromCredentialsFile() {}, getAccessToken: async () => h.token, tokenNow: () => h.token };
  const m = new Map();
  h.cliHandler = {
    getSessionKey: (u, c, t) => `${u}-${c}-${t || 'direct'}`,
    getSession(u, c, t) { return m.get(this.getSessionKey(u, c, t)); },
    createSession(u, c, t) { const s = { userId: u, channelId: c, threadTs: t, isActive: true, lastActivity: new Date() }; m.set(this.getSessionKey(u, c, t), s); return s; },
    removeSession() { return true; }, scheduleSave() {}, saveNow() {},
  };
  h.sdkHandler = new SdkHandler(mcp);
  for (const k of ['activeProcesses', 'fallbackRuns', 'todoMessages', 'originalMessages', 'currentReactions', 'slackChain', 'channelModels',
    'channelPermissionModes', 'channelAlwaysApproveTools', 'lastQueryCosts', 'pendingDenials', 'pendingOneTimeTools', 'pendingPlans']) h[k] = new Map();
  h.hintShownThreads = new Set();
  h.emojiToReaction = {};
  h.updateMessageReaction = async () => {};
  h.ANCHOR_REACTION = 'hourglass_flowing_sand';
  h.holdGate = new ChannelGate();
  h.assistantScheduler = null;
  h.engineNotice = new EngineNotice({ ladder: () => ['claude'], post: async () => {}, enabled: () => false, log: h.logger });
  const say = async (x) => { posts.push(typeof x === 'string' ? { text: x } : x); return { ts: nextTs() }; };
  const turn = async (text, extra = {}) => {
    await h.handleMessage({ user: 'U_ME', channel: 'D_DM', ts: nextTs(), text, outcomeSink: {}, ...extra }, say);
    await new Promise((r) => setTimeout(r, 5));
  };
  /** 데스크 답이 들어오는 길 — 서랍 차례(`askFromBoard` 의 `drawer`). */
  const desk = () => turn(`[서랍 차례 ${'a'.repeat(32)}] [데스크 답] 추천대로`, { pushed: true, drawer: true });
  return { h, posts, turn, desk };
}
const reset = () => { spawned.length = 0; for (const f of [process.env.ENGINE_STATE_FILE, process.env.WORK_EVENTS_FILE]) fs.rmSync(f, { force: true }); };
const colds = () => spawned.filter((s) => !s.warm).length;

const prevErr = console.error, prevLog = console.log;
console.error = console.log = () => {};
try {
  // 1. 봇이 다시 뜬 뒤(띄워 둔 것 없음) — 띄워 두면 데스크 답이 그것을 쓴다
  at(10);
  reset();
  const t = makeHandler();
  await t.desk();
  eq('첫 차례는 새로 뜬다', colds(), 1);
  eq('차례 뒤에 하나 띄워 둔다', t.h.sdkHandler.warmCount, 1);
  t.h.sdkHandler.dropAllWarm('봇이 다시 뜬 것처럼');
  await t.h.keepMainWarm();
  eq('없으면 하나 띄운다', t.h.sdkHandler.warmCount, 1);
  let before = spawned.length;
  await t.h.keepMainWarm();
  eq('쓸 것이 있으면 또 안 띄운다', spawned.length, before);
  const kept = spawned.at(-1);
  await t.desk();
  eq('DM 세션의 Bash 출력 한도 — 하루 기록이 한 번에 실리게', kept.options.env.BASH_MAX_OUTPUT_LENGTH, '50000');
  eq('⛔ 데스크 답이 띄워 둔 것을 그대로 쓴다(옵션이 한 칸도 안 다름)', [colds(), /데스크 답/.test(kept.prompt)], [1, true]);
  await t.turn('이어서 하나만 더');
  eq('사람이 친 DM 도 그 다음 자리를 쓴다', colds(), 1);

  // 2. 토큰이 바뀜 — 옛 자리를 버리고 새로 띄운다
  t.h.token = 'tok-2';
  before = spawned.length;
  const old = spawned.at(-1);
  await t.h.keepMainWarm();
  eq('토큰이 바뀌면 다시 띄운다', [spawned.length - before, t.h.sdkHandler.warmCount], [1, 1]);
  eq('같은 세션의 옛 자리는 버린다', old.options.abortController.signal.aborted, true);
  await t.desk();
  eq('바뀐 뒤의 답도 띄워 둔 것을 쓴다', colds(), 1);

  // 3. 90분이 지나도 그날은 그대로 쓴다
  at(12, 30);
  await t.desk();
  eq('두 시간 반 뒤의 답도 띄워 둔 것을 쓴다', colds(), 1);

  // 4. 다른 스레드가 둘 오가도 주 대화의 자리는 안 밀린다
  await t.turn('다른 일', { thread_ts: '111.1' });
  await t.turn('또 다른 일', { thread_ts: '222.2' });
  const c = colds();
  await t.desk();
  eq('다른 스레드에 안 밀린다', [colds(), t.h.sdkHandler.warmCount], [c, SdkHandler.MAX_WARM]);

  // 5. 띄우면 안 될 때
  const drop = () => { t.h.sdkHandler.dropAllWarm('시험'); before = spawned.length; };
  drop();
  at(3);
  await t.h.keepMainWarm();
  eq('밤에는 안 띄운다', spawned.length, before);
  at(10);
  t.h.activeProcesses.set('U_ME-D_DM-direct', {});
  await t.h.keepMainWarm();
  eq('차례가 도는 중이면 안 띄운다', spawned.length, before);
  t.h.activeProcesses.clear();
  engineState.recordBlocked('claude', { kind: 'usage', until: Math.floor(Date.now() / 1000) + 3600 });
  await t.h.keepMainWarm();
  eq('Claude 가 막혔으면 안 띄운다', spawned.length, before);
  fs.rmSync(process.env.ENGINE_STATE_FILE, { force: true });
  engineState.recordOk?.('claude');
  t.h.sdkHandler.memoryGate.observe(90);
  const evs = () => (fs.existsSync(process.env.WORK_EVENTS_FILE) ? fs.readFileSync(process.env.WORK_EVENTS_FILE, 'utf-8').split('\n').length : 0);
  const e0 = evs();
  await t.h.keepMainWarm();
  await t.h.keepMainWarm();
  eq('메모리가 높으면 안 띄우고 기록도 안 쌓는다', [spawned.length, evs()], [before, e0]);
  const fresh = makeHandler();
  await fresh.h.keepMainWarm();
  eq('이어 갈 세션이 없으면 안 띄운다', spawned.length, before);

  // 5-1. 메모리를 재는 사이 차례가 시작되면 접는다 — 같은 세션이 하나 더 뜨지 않게(독립 검토)
  reset();
  const r = makeHandler();
  await r.desk();
  r.h.sdkHandler.dropAllWarm('시험');
  let measured;
  r.h.sdkHandler.memorySample = () => new Promise((ok) => { measured = () => ok(50); });
  await r.h.keepMainWarm();
  before = spawned.length;
  const main = r.h.cliHandler.getSession('U_ME', 'D_DM');
  const running = r.h.sdkHandler.runQuery('그 사이 온 말', { session: main, workingDirectory: WA_ROOT });
  measured();
  await new Promise((ok) => setTimeout(ok, 5));
  eq('재는 사이 차례가 시작되면 안 띄운다', [spawned.length - before, r.h.sdkHandler.warmCount], [1, 0]);
  for await (const _ of running);
  delete r.h.sdkHandler.memorySample;

  // 5-2. 세션을 새로 시작하면(`-reset`) 옛 주 대화의 자리는 버린다
  await r.h.keepMainWarm();
  const stale = spawned.at(-1);
  main.sessionId = 'sess-new';
  await r.h.keepMainWarm();
  eq('주 대화의 자리는 하나뿐이다', [stale.options.abortController.signal.aborted, r.h.sdkHandler.warmCount], [true, 1]);

  // 5-3. 3분마다 도는 일이 토큰을 갱신하지 않는다 — 같은 때 온 말씀도 갱신하면 같은 갱신 토큰을 두 번 써 로그인이 끊긴다
  let refreshes = 0;
  const { AccountManager } = load('account-manager');
  const am = Object.create(AccountManager.prototype);
  const min = (k) => Date.now() + k * 60_000;
  const saved = { accessToken: 'tok-3', refreshToken: 'r', email: 'a', expiresAt: min(300) };
  Object.assign(am, { logger: r.h.logger, loadAccounts: () => ({ accounts: { 'account-1': saved } }), saveAccounts() {}, syncToCredentialsIfActive() {},
    syncFromCredentialsFile() {}, getTerminalActiveEmail: () => 'b', refreshOAuthToken: async () => { refreshes++; return null; } });
  r.h.accountManager = am;
  r.h.sdkHandler.dropAllWarm('시험');
  await r.h.keepMainWarm();
  eq('쓸 수 있는 토큰이면 띄운다', [spawned.at(-1).options.env.CLAUDE_CODE_OAUTH_TOKEN, r.h.sdkHandler.warmCount], ['tok-3', 1]);
  r.h.sdkHandler.dropAllWarm('시험');
  saved.expiresAt = min(5);
  await r.h.keepMainWarm();
  eq('⛔ 곧 끝나는 토큰은 갱신하지 않고 기다린다', [refreshes, r.h.sdkHandler.warmCount], [0, 0]);
  am.getTerminalActiveEmail = () => 'a';
  await r.h.keepMainWarm();
  eq('터미널이 쓰는 계정이면 끝날 때까지 그 토큰으로 띄운다', [refreshes, r.h.sdkHandler.warmCount], [0, 1]);

  // 6. 띄워 둔 프로세스가 죽어 있음 — 새 세션이 그 말을 받는다. 한 번만
  reset();
  const d = makeHandler();
  await d.desk();
  const dead = spawned.at(-1);
  dead.dead = true;
  d.posts.length = 0;
  await d.turn('죽은 뒤에 한 말');
  const got = spawned.filter((s) => !s.warm).at(-1);
  eq('⛔ 죽어 있으면 새로 떠서 그 말을 받는다', [colds(), /죽은 뒤에 한 말/.test(got.prompt)], [2, true]);
  eq('이어 가던 세션과 지점 그대로', [got.options.resume, got.options.resumeSessionAt], [dead.options.resume, dead.options.resumeSessionAt]);
  eq('오류 글이 안 나간다', d.posts.some((p) => /exited with code/.test(JSON.stringify(p))), false);
  const h2 = new SdkHandler(mcp);
  const O = { workingDirectory: WA_ROOT, model: 'm', permissionMode: 'auto' };
  h2.prewarm(O);
  const real = SdkHandler.queryFn;
  let tries = 0;
  spawned.at(-1).dead = true;
  SdkHandler.queryFn = () => { tries++; return (async function* () { throw new Error('Claude Code process exited with code 1'); })(); };
  const out = [];
  for await (const e of h2.runQuery('말', O)) out.push(e);
  eq('새로 띄운 것도 죽으면 거기서 오류로 끝난다', [tries, out.length, out[0]?.is_error], [1, 1, true]);
  tries = 0;
  for await (const e of h2.runQuery('말', O)) out.push(e);
  eq('미리 띄운 것이 아니면 다시 안 띄운다', tries, 1);
  SdkHandler.queryFn = real;
  // 사람이 끊은 것은 다시 안 띄운다
  h2.prewarm(O);
  before = spawned.length;
  spawned.at(-1).dead = true;
  const p = h2.runQuery('말', O);
  p.interrupt();
  for await (const e of p) out.push(e);
  eq('사람이 끊었으면 다시 안 띄운다', spawned.length, before);

  // 7. 얼마나 두나
  const day = (h, m) => new RealDate(2026, 11, 27, h, m);
  eq('06:10 전에는 안 띄운다', [mainWarmTtl(day(0, 0)), mainWarmTtl(day(6, 9))], [0, 0]);
  eq('그날 자정까지', [mainWarmTtl(day(6, 10)), mainWarmTtl(day(23, 59))], [(17 * 60 + 50) * 60_000, 60_000]);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
  eq('타이머가 걸려 있다', src.includes("every({ name: 'chat:main-warm', everyMs: MAIN_WARM_EVERY_MS, run: keepWarm })"), true);
  eq('실제 차례와 미리 띄우기가 같은 곳에서 옵션을 짓는다', src.split('this.chatSdkOpts(').length - 1, 2);
  await until(() => true);
} catch (e) {
  fails.push(`시험이 넘어짐 — ${e?.stack || e}`);
} finally {
  console.error = prevErr;
  console.log = prevLog;
}
fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.log(`실패 ${fails.length}건\n`);
  for (const f of fails) console.log('  ✗ ' + f);
} else console.log(`통과 ${n}개 — 주 대화의 세션을 늘 하나 띄워 둠`);
process.exit(fails.length ? 1 : 0);
