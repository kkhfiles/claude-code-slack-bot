/**
 * 약속잡기(`defer-catch.ts`, 2026-12-09) — 세나 DM 차례가 끝난 뒤 미루는 말을 찾아 같은 세션에 한 차례를 더 넣나.
 *
 *   npm run check:defercatch
 *
 * 슬랙도 Claude 도 진짜 판정기도 안 부른다. 판정기(work-assistant `bin/sena_defer.py`)는 임시 폴더에 가짜를 두고 **진짜로
 * 띄운다**(파이썬 계약 — 파일로 넘기고 JSON 한 줄을 받는 길까지 잰다). 대화 처리기는 `dist` 의 진짜 `handleMessage` 를
 * 껍데기에 얹고, Claude 는 SDK 의 `query` 를 바꿔 끼운다(`check:dmfallback` 과 같은 방식).
 *
 * 보는 것 — 스위치가 꺼졌으면 판정기를 안 부름 · 안 걸리면 다시 안 넣음 · 걸리면 한 번만 다시 넣고 그 답은 다시 검사하지
 * 않음 · 판정기가 넘어져도 원래 답은 이미 나감 · 실장님의 새 말이 오면 다시 넣기를 버림 · 서랍, 판, 오류 차례는 검사 안 함.
 *
 * **왜 기계로 세나** — 틀려도 조용하다. 다시 넣기가 되풀이되면 세나가 혼자 같은 말을 계속하고, 안 걸리면 미룬 말이 그대로
 * 남는다. 둘 다 오류도 로그도 없다.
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'defer-catch-'));
const WA_ROOT = path.join(TMP, 'wa-root');
fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'home'), { recursive: true });
const STATE = path.join(TMP, 'wa-state');
fs.mkdirSync(path.join(STATE, 'stanley'), { recursive: true });
const SWITCHES = path.join(STATE, 'stanley', 'sena-switches.json');
const DEFER_LOG = path.join(TMP, 'defer-calls.jsonl');
const EVENTS = path.join(TMP, 'events.jsonl');
const ENV = {
  ENGINE_STATE_FILE: path.join(TMP, 'engine-state.json'),
  RATE_LIMIT_UNTIL_FILE: path.join(TMP, 'rate-limit-until.json'),
  HELD_FILES_DIR: path.join(TMP, 'held'),
  WORK_ASSISTANT_STATE: STATE,
  WORK_ASSISTANT_HOME: path.join(TMP, 'wa-home'),
  WORK_EVENTS_FILE: EVENTS,
  INFLIGHT_SESSIONS_FILE: path.join(TMP, 'inflight.json'),
  FALLBACK_LEDGER_FILE: path.join(TMP, 'ledger.jsonl'),
  ENGINE_DRILL_FILE: path.join(TMP, 'drill.json'),
  SENA_EPISODES_DIR: path.join(TMP, 'episodes'),
  USERPROFILE: path.join(TMP, 'home'),
  HOME: path.join(TMP, 'home'),
  CODEX_QUOTA_PYTHON: 'python-없는-이름-2026',
  LADDER_PYTHON: 'python-없는-이름-2026',
  LLM_PLAYBOOK_MODELS: path.join(TMP, 'no-models.json'),
  FAKE_DEFER_LOG: DEFER_LOG,
};
const setEnv = () => { Object.assign(process.env, ENV); };
setEnv();
fs.mkdirSync(ENV.WORK_ASSISTANT_HOME, { recursive: true });

// ---------------------------------------------------------------- 가짜 판정기(진짜로 띄움)
// 걸리는 규칙은 하나 — 답에 「내일」이 있으면 걸림. 받은 글은 기록에 남겨 몇 번 불렸고 무엇을 받았는지 센다.
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'import sys\nsys.exit(2)\n', 'utf-8');
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'sena_defer.py'), [
  'import json, os, sys, time',
  'args = sys.argv[1:]',
  "f = args[args.index('--file') + 1]",
  "text = open(f, encoding='utf-8').read()",
  "with open(os.environ['FAKE_DEFER_LOG'], 'a', encoding='utf-8') as fh:",
  "    fh.write(json.dumps({'cmd': args[0], 'text': text}, ensure_ascii=False) + chr(10))",
  "mode = os.environ.get('FAKE_DEFER_MODE', 'ok')",
  "if mode == 'slow':",
  '    time.sleep(1.5)',
  "if mode == 'fail':",
  "    print('터짐', file=sys.stderr)",
  '    sys.exit(1)',
  "if mode == 'garbage':",
  "    print('{not json')",
  '    sys.exit(0)',
  "hit = '내일' in text",
  "phrases = [l for l in text.splitlines() if '내일' in l]",
  "prompt = '[약속잡기] 방금 답에서 미룬 일을 지금 하거나 약속으로 적어 주세요.' if hit else ''",
  "print(json.dumps({'hit': hit, 'phrases': phrases, 'prompt': prompt}, ensure_ascii=False))",
  '',
].join('\n'), 'utf-8');

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readLines = (f) => { try { return fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

const { config } = require(path.join(ROOT, 'dist', 'config.js'));
setEnv();
config.workAssistant.root = WA_ROOT;
config.assistant.dmChannel = 'D_DM';
config.bot.allowUsers = ['U_ME'];
for (const k of ['DM_FALLBACK', 'DM_FALLBACK_AGY', 'ENGINE_NOTICE', 'HOLD_V2']) delete process.env[k];

const dc = require(path.join(ROOT, 'dist', 'defer-catch.js'));
const wa = require(path.join(ROOT, 'dist', 'work-assistant.js'));
const dmf = require(path.join(ROOT, 'dist', 'dm-fallback.js'));
const { EngineNotice } = require(path.join(ROOT, 'dist', 'engine-notice.js'));
const { ChannelGate } = require(path.join(ROOT, 'dist', 'hold-replay.js'));
const { SdkHandler } = require(path.join(ROOT, 'dist', 'sdk-handler.js'));
const { FileHandler } = require(path.join(ROOT, 'dist', 'file-handler.js'));
const { SlackHandler } = require(path.join(ROOT, 'dist', 'slack-handler.js'));

// 파이썬 다리 — 판정기 말고는 가짜(캡처, 체크인 번호표, 짧은 문법)
const bridge = { captures: 0, quick: 0 };
wa.isWorkAssistantEnabled = () => true;
wa.captureToInbox = () => ({ id: `cap-${++bridge.captures}` });
wa.checkinMap = async () => '';
wa.quickUpdate = async () => { bridge.quick += 1; return { kind: 'not-quick' }; };
wa.markCaptureFailed = async () => {};
wa.dropCapture = async () => {};
wa.closeDmCapture = async () => {};

const setSwitch = (v) => {
  if (v === undefined) fs.rmSync(SWITCHES, { force: true });
  else fs.writeFileSync(SWITCHES, typeof v === 'string' ? v : JSON.stringify(v), 'utf-8');
};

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
  h.logger = { info() {}, warn() {}, error() {}, debug() {} };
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
  bridge.quick = 0;
  bridge.captures = 0;
  fs.rmSync(DEFER_LOG, { force: true });
  fs.rmSync(EVENTS, { force: true });
  fs.rmSync(ENV.INFLIGHT_SESSIONS_FILE, { force: true });
  setSwitch(o.switch);
  process.env.FAKE_DEFER_MODE = o.mode ?? 'ok';
};
const deferEvents = () => readLines(EVENTS).filter((e) => e.kind === 'defer_catch');
const PUT_OFF = '정리는 내일 지울게요.';
const ON = { defer_catch: true, other: true };

try {
  // ================================================================ ① 모듈 — 스위치, 판정, 계약
  {
    setSwitch(undefined);
    eq('스위치 파일이 없으면 꺼짐', dc.deferCatchOn(SWITCHES), false);
    setSwitch({ other: true });
    eq('값이 없으면 꺼짐', dc.deferCatchOn(SWITCHES), false);
    setSwitch({ defer_catch: 'true' });
    eq('true 가 아니면 꺼짐(글자 "true")', dc.deferCatchOn(SWITCHES), false);
    setSwitch('{깨진');
    eq('못 읽으면 꺼짐', dc.deferCatchOn(SWITCHES), false);
    setSwitch(ON);
    eq('true 면 켜짐', dc.deferCatchOn(SWITCHES), true);
    eq('기본 자리는 WORK_ASSISTANT_STATE/stanley/sena-switches.json', dc.switchesFile(), SWITCHES);

    const base = { isDM: true, pushed: false, drawer: false, replay: false, deferFollow: false, approvalResume: false,
      planMode: false, resumeCmd: false, failed: false, answers: ['첫 답', '[조용히]', '둘째 답'] };
    eq('사람 DM 성공 차례 — 보낸 답을 합침(조용히 줄은 뺌)', dc.deferAnswer(base), '첫 답\n\n둘째 답');
    for (const k of ['pushed', 'drawer', 'replay', 'deferFollow', 'approvalResume', 'planMode', 'resumeCmd', 'failed']) {
      eq(`${k} 차례는 검사 안 함`, dc.deferAnswer({ ...base, [k]: true }), '');
    }
    eq('채널 차례는 검사 안 함', dc.deferAnswer({ ...base, isDM: false }), '');
    eq('보낸 답이 없으면 검사 안 함', dc.deferAnswer({ ...base, answers: [] }), '');

    eq('rc 가 0이 아니면 안 걸림', dc.parseVerdict(1, '{"hit":true,"phrases":[],"prompt":"x"}').hit, false);
    eq('JSON 이 깨지면 안 걸림', dc.parseVerdict(0, '{hit').hit, false);
    eq('hit 이 true 가 아니면 안 걸림', dc.parseVerdict(0, '{"hit":"yes","prompt":"x"}').hit, false);
    eq('걸렸어도 다시 넣을 말이 없으면 안 걸림', dc.parseVerdict(0, '{"hit":true,"phrases":["a"],"prompt":" "}').hit, false);
    eq('마지막 줄을 읽음(앞의 경고 줄은 무시)', dc.parseVerdict(0, 'warn\n{"hit":true,"phrases":["a",3],"prompt":"p"}'),
      { hit: true, phrases: ['a'], prompt: 'p' });
    const clipped = dc.clipPhrases(['내일 ' + '가'.repeat(300), '짧음']);
    eq('걸린 문장은 120자로 자름', clipped.map((p) => p.length), [120, 2]);

    // 진짜로 띄운다 — 한글이 파일로 넘어가고 JSON 이 돌아오나, 임시 파일은 지웠나
    reset({ switch: ON });
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('sena-defer-')).length;
    const hit = await dc.checkDefer(`확인했습니다.\n${PUT_OFF}`);
    eq('가짜 판정기 — 걸림', [hit.hit, hit.phrases, !!hit.prompt], [true, [PUT_OFF], true]);
    const calls = readLines(DEFER_LOG);
    eq('판정기에 check 와 답 전문(한글 그대로)이 넘어감', calls.map((c) => [c.cmd, c.text]), [['check', `확인했습니다.\n${PUT_OFF}`]]);
    eq('임시 파일을 지움', fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('sena-defer-')).length, before);
    eq('안 걸림', (await dc.checkDefer('다 했습니다.')).hit, false);
    process.env.FAKE_DEFER_MODE = 'fail';
    eq('판정기 rc 1 → 안 걸림', (await dc.checkDefer(PUT_OFF)).hit, false);
    process.env.FAKE_DEFER_MODE = 'garbage';
    eq('판정기 출력이 깨짐 → 안 걸림', (await dc.checkDefer(PUT_OFF)).hit, false);
    eq('빈 답은 판정기를 안 부름', (await dc.checkDefer('  ')).hit, false);
  }

  // ================================================================ ② 스위치가 꺼졌으면 판정기를 안 부름
  {
    reset({ switch: undefined, queue: [answer(PUT_OFF)] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    await t.h.lastDeferCatch;
    eq('꺼짐 — 판정기 안 부름', readLines(DEFER_LOG).length, 0);
    eq('꺼짐 — 다시 안 넣음', claudeCalls.length, 1);
    ok('꺼짐 — 원래 답은 나감', has(t.posts, PUT_OFF));
  }

  // ================================================================ ③ 안 걸리면 다시 안 넣음
  {
    reset({ switch: ON, queue: [answer('다 지웠습니다.')] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    await t.h.lastDeferCatch;
    eq('안 걸림 — 판정기는 한 번', readLines(DEFER_LOG).length, 1);
    eq('안 걸림 — Claude 는 한 번', claudeCalls.length, 1);
    eq('안 걸림 — 활동 기록 없음', deferEvents().length, 0);
  }

  // ================================================================ ④ 걸리면 같은 세션에 한 번만, 그 답은 다시 검사 안 함
  {
    const longLine = `내일 ${'가'.repeat(200)}`;
    // 다시 넣은 차례의 답에도 「내일」을 넣는다 — 다시 검사하면 또 걸려 세 번째 차례가 뜬다
    reset({ switch: ON, queue: [answer(`확인했습니다.\n${longLine}`), answer('지금 지웠고 나머지는 내일 약속으로 적었습니다.')] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    await t.h.lastDeferCatch;
    await sleep(50);
    const calls = readLines(DEFER_LOG);
    eq('걸림 — 판정기는 원래 답에만 한 번', calls.length, 1);
    eq('걸림 — Claude 는 두 번(원래 + 다시 넣음)', claudeCalls.length, 2);
    ok('걸림 — 다시 넣은 말이 파이썬의 prompt', String(claudeCalls[1]?.prompt).includes('[약속잡기] 방금 답에서 미룬 일을'));
    eq('걸림 — 같은 세션을 이어 감', claudeCalls[1]?.options?.resume, SID);
    eq('걸림 — 같은 작업 디렉터리', claudeCalls[1]?.options?.cwd, claudeCalls[0]?.options?.cwd);
    ok('걸림 — 다시 넣은 차례의 답이 DM 에 나감', has(t.posts, '지금 지웠고 나머지는'));
    eq('걸림 — 다시 넣은 차례는 캡처를 안 남김(원래 말 하나뿐)', bridge.captures, 1);
    const evs = deferEvents();
    eq('활동 기록 한 줄 — 다시 넣음', evs.map((e) => e.result), ['rerun']);
    eq('활동 기록의 걸린 문장은 120자 안', evs[0]?.phrases?.map((p) => p.length <= 120), [true]);
    eq('다시 넣은 차례는 짧은 문법을 안 거침', bridge.quick, 1);
  }

  // ================================================================ ⑤ 다시 넣은 차례가 [조용히] 면 아무것도 안 보냄(기존 장치)
  {
    reset({ switch: ON, queue: [answer(PUT_OFF), answer('[조용히]')] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    await t.h.lastDeferCatch;
    eq('조용히 — Claude 는 두 번', claudeCalls.length, 2);
    ok('조용히 — [조용히] 줄은 안 나감', !has(t.posts, '[조용히]'));
  }

  // ================================================================ ⑥ 판정기가 넘어져도 원래 답은 이미 나감
  for (const mode of ['fail', 'garbage']) {
    reset({ switch: ON, mode, queue: [answer(PUT_OFF)] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    ok(`판정기 ${mode} — 검사 전에 원래 답이 이미 나감`, has(t.posts, PUT_OFF));
    await t.h.lastDeferCatch;
    eq(`판정기 ${mode} — 다시 안 넣음`, claudeCalls.length, 1);
  }

  // ================================================================ ⑦ 실장님의 새 말이 오면 다시 넣기를 버림(검사 중에 옴)
  {
    reset({ switch: ON, mode: 'slow', queue: [answer(PUT_OFF), answer('알겠습니다.')] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    const pending = t.h.lastDeferCatch;
    await sleep(300);                       // 판정기가 1.5초 도는 사이에 새 말
    await t.dm('그건 됐고 다른 거');
    await pending;
    await t.h.lastDeferCatch;
    eq('새 말 — Claude 는 두 번(원래 + 새 말), 다시 넣은 차례 없음', claudeCalls.length, 2);
    ok('새 말 — 새 말의 답이 나감', has(t.posts, '알겠습니다.'));
    eq('새 말 — 버렸다는 기록', deferEvents().map((e) => [e.result, e.why]), [['dropped', 'new_turn']]);
  }

  // ================================================================ ⑧ 시작 전에 번호가 바뀐 다시 넣기는 띄우지 않음
  {
    reset({ switch: ON, queue: [answer('안 나가야 할 답')] });
    const t = makeHandler();
    await t.h.handleMessage({ user: 'U_ME', channel: 'D_DM', ts: `${++tsBase}.000100`, text: '[약속잡기] 다시',
      pushed: true, deferFollow: { seq: 99 } }, t.h.pushedSay('D_DM'));
    eq('낡은 다시 넣기 — Claude 를 안 띄움', claudeCalls.length, 0);
    eq('낡은 다시 넣기 — 버렸다는 기록', deferEvents().map((e) => e.result), ['dropped']);
  }

  // ================================================================ ⑨ 다시 넣은 차례가 도는 중 새 말이 오면 기존대로 끊김
  {
    reset({ switch: ON, queue: [answer(PUT_OFF), [ev.init, { sleep: 1500 }, ev.text('끊겨야 할 답'), ev.ok('끊겨야 할 답')],
      answer('새 말에 답합니다.')] });
    const t = makeHandler();
    await t.dm('정리해 줘');
    const pending = t.h.lastDeferCatch;
    for (let i = 0; i < 100 && claudeCalls.length < 2; i++) await sleep(20);
    eq('다시 넣은 차례가 떴음', claudeCalls.length, 2);
    await t.dm('잠깐, 이거 먼저');
    await pending;
    ok('끊김 — 다시 넣은 차례의 답은 안 나감', !has(t.posts, '끊겨야 할 답'));
    ok('끊김 — 새 말의 답이 나감', has(t.posts, '새 말에 답합니다.'));
    eq('끊김 — 새 말은 다시 넣기를 안 부름(판정기 두 번: 원래 + 새 말)', readLines(DEFER_LOG).length, 2);
  }

  // ================================================================ ⑩ 서랍, 판, 오류 차례는 판정기를 안 부름
  {
    reset({ switch: ON, queue: [answer(PUT_OFF)] });
    let t = makeHandler();
    await t.dm(`[서랍 차례 ${'a'.repeat(32)}]\n정리해 줘`, { pushed: true, drawer: true });
    await t.h.lastDeferCatch;
    eq('서랍 차례 — 판정기 안 부름', readLines(DEFER_LOG).length, 0);

    reset({ switch: ON, queue: [answer(PUT_OFF)] });
    t = makeHandler();
    await t.dm('[진행판] TSK-1 「시험」 내일 할게', { pushed: true });
    await t.h.lastDeferCatch;
    eq('판 차례 — 판정기 안 부름', readLines(DEFER_LOG).length, 0);

    reset({ switch: ON, queue: [[ev.init, ev.text(PUT_OFF), ev.err()]] });
    t = makeHandler();
    await t.dm('정리해 줘');
    await t.h.lastDeferCatch;
    eq('오류 차례 — 판정기 안 부름', readLines(DEFER_LOG).length, 0);
    eq('오류 차례 — 다시 안 넣음', claudeCalls.length, 1);
  }
} finally {
  // 차례 끝의 뒤처리(일지 카드 등)가 띄운 파이썬이 아직 이 폴더에 있으면 Windows 가 지우기를 막는다 — 잠깐 기다리고, 그래도
  // 막히면 임시 폴더라 둔다
  await sleep(500);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 */ }
}

if (fails.length) {
  console.log(`약속잡기 — ${fails.length}개 실패`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('약속잡기 — 스위치, 한 번만 다시 넣기, 판정기 실패, 새 말 우선, 검사 안 하는 차례 모두 통과');
// 차례 끝의 5분 정리 타이머가 프로세스를 붙잡는다 — 다 봤으니 끝낸다
process.exit(0);
