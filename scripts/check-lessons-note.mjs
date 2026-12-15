/**
 * 세나 교훈 칸(`lessons-note.ts`, work-assistant TSK-141.38) — 서랍과 DM 차례 말 끝에 교훈 몇 줄이 붙나, 꺼지면 글자 하나 안 바뀌나.
 *
 *   npm run check:lessons
 *
 * 슬랙도 Claude 도 진짜 교훈 장부도 안 부른다. 교훈 명령(work-assistant `bin/sena_lessons.py`)은 임시 폴더에 가짜를 두고 **진짜로
 * 띄운다**(파이썬 계약 — 인자를 받고 표준 출력 글을 받는 길까지 잰다). 대화 처리기는 `dist` 의 진짜 `handleMessage` 를 껍데기에
 * 얹고, Claude 는 SDK 의 `query` 를 바꿔 끼운다(`check:defercatch` 와 같은 방식).
 *
 * 보는 것 — 스위치가 꺼졌으면 명령을 안 부르고 차례 말과 옵션이 켰을 때에서 교훈 칸만 뺀 것과 같음 · 켜면 사람 DM 과 서랍 차례 말
 * 끝에 붙고 시스템 프롬프트(미리 띄우기 옵션)는 그대로 · 판 버튼 차례에는 안 붙음 · 명령이 넘어지거나 늦어도 빈 글로 차례는 돎.
 *
 * **왜 기계로 세나** — 틀려도 조용하다. 꺼진 채로 한 글자라도 바뀌면 미리 띄운 세션을 조용히 못 쓰고(옵션) 이어 가는 세션 말이
 * 바뀌는데, 오류도 로그도 없다.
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-note-'));
const WA_ROOT = path.join(TMP, 'wa-root');
fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'home'), { recursive: true });
const STATE = path.join(TMP, 'wa-state');
fs.mkdirSync(path.join(STATE, 'stanley'), { recursive: true });
const SWITCHES = path.join(STATE, 'stanley', 'sena-switches.json');
const CALLS = path.join(TMP, 'lessons-calls.jsonl');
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
  SENA_CARD_FILE: path.join(TMP, 'card.txt'),
  SENA_SETTINGS_FILE: path.join(TMP, 'chat.settings.json'),
  SENA_IDENTITY_DIR: path.join(TMP, 'identity'),
  USERPROFILE: path.join(TMP, 'home'),
  HOME: path.join(TMP, 'home'),
  CODEX_QUOTA_PYTHON: 'python-없는-이름-2026',
  LADDER_PYTHON: 'python-없는-이름-2026',
  LLM_PLAYBOOK_MODELS: path.join(TMP, 'no-models.json'),
  FAKE_LESSONS_LOG: CALLS,
};
const setEnv = () => { Object.assign(process.env, ENV); };
setEnv();
fs.mkdirSync(ENV.WORK_ASSISTANT_HOME, { recursive: true });
fs.writeFileSync(ENV.SENA_CARD_FILE, '[세나 기억 카드 — 시험]\n답 대기 0건\n', 'utf-8');

// ---------------------------------------------------------------- 가짜 교훈 명령(진짜로 띄움)
const BLOCK = '[세나가 겪은 것에서 배운 것 — 시험. 참고만]\n- 묻기 전에 이미 답했는지 봄';
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'import sys\nsys.exit(2)\n', 'utf-8');
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'stanley_persona.md'), '세나는 실장님 한 사람의 시험 비서다.\n', 'utf-8');
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'sena_lessons.py'), [
  'import json, os, sys, time',
  "with open(os.environ['FAKE_LESSONS_LOG'], 'a', encoding='utf-8') as fh:",
  '    fh.write(json.dumps(sys.argv[1:], ensure_ascii=False) + chr(10))',
  "mode = os.environ.get('FAKE_LESSONS_MODE', 'ok')",
  "if mode == 'slow':",
  '    time.sleep(4)',
  "if mode == 'fail':",
  "    print('터짐', file=sys.stderr)",
  '    sys.exit(1)',
  `print(${JSON.stringify(BLOCK)})`,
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

const ln = require(path.join(ROOT, 'dist', 'lessons-note.js'));
const wa = require(path.join(ROOT, 'dist', 'work-assistant.js'));
const dmf = require(path.join(ROOT, 'dist', 'dm-fallback.js'));
const { EngineNotice } = require(path.join(ROOT, 'dist', 'engine-notice.js'));
const { ChannelGate } = require(path.join(ROOT, 'dist', 'hold-replay.js'));
const { SdkHandler } = require(path.join(ROOT, 'dist', 'sdk-handler.js'));
const { FileHandler } = require(path.join(ROOT, 'dist', 'file-handler.js'));
const { SlackHandler } = require(path.join(ROOT, 'dist', 'slack-handler.js'));

wa.isWorkAssistantEnabled = () => true;
let captures = 0;
wa.captureToInbox = () => ({ id: `cap-${++captures}` });
wa.checkinMap = async () => '';
wa.quickUpdate = async () => ({ kind: 'not-quick' });
wa.markCaptureFailed = async () => {};
wa.dropCapture = async () => {};
wa.closeDmCapture = async () => {};

const setSwitch = (v) => {
  if (v === undefined) fs.rmSync(SWITCHES, { force: true });
  else fs.writeFileSync(SWITCHES, typeof v === 'string' ? v : JSON.stringify(v), 'utf-8');
};

// ---------------------------------------------------------------- Claude 가짜 — 받은 말과 옵션을 적어 둔다
let n = 0;
const claudeCalls = [];
SdkHandler.queryFn = ({ prompt, options }) => {
  claudeCalls.push({ prompt: typeof prompt === 'string' ? prompt : '(흐름)', options });
  const sid = `sess-${++n}`;
  const events = [
    { type: 'system', subtype: 'init', session_id: sid, tools: [] },
    { type: 'assistant', session_id: sid, message: { role: 'assistant', content: [{ type: 'text', text: '네, 실장님.' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: '네, 실장님.', session_id: sid, total_cost_usd: 0, duration_ms: 1,
      permission_denials: [] },
  ];
  return (async function* () {
    for (const e of events) { await new Promise((r) => setImmediate(r)); yield e; }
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

/** 한 차례를 돌려 Claude 가 받은 말과 옵션(비교할 수 있는 칸만) */
async function turn(text, extra = {}) {
  claudeCalls.length = 0;
  fs.rmSync(CALLS, { force: true });
  fs.rmSync(ENV.INFLIGHT_SESSIONS_FILE, { force: true });
  const t = makeHandler();
  await t.dm(text, extra);
  const c = claudeCalls[0] ?? { prompt: '', options: {} };
  const o = c.options ?? {};
  // 비교할 수 있는 옵션 — 함수와 끊기 신호는 차례마다 새것이라 뺌
  const opts = JSON.stringify(o, (k, v) => (typeof v === 'function' || k === 'abortController' ? undefined : v));
  return { prompt: c.prompt, system: o.systemPrompt, opts, calls: readLines(CALLS), posts: t.posts };
}

try {
  // ================================================================ ① 모듈 — 스위치와 계약
  {
    setSwitch(undefined);
    eq('스위치 파일이 없으면 꺼짐', ln.lessonsLiveOn(SWITCHES), false);
    setSwitch({ lessons: true });
    eq('첫 조각 스위치(lessons)만으로는 꺼짐', ln.lessonsLiveOn(SWITCHES), false);
    setSwitch({ lessons_live: 'true' });
    eq('true 가 아니면 꺼짐(글자 "true")', ln.lessonsLiveOn(SWITCHES), false);
    setSwitch('{깨진');
    eq('못 읽으면 꺼짐', ln.lessonsLiveOn(SWITCHES), false);
    setSwitch({ lessons_live: true });
    eq('true 면 켜짐', ln.lessonsLiveOn(SWITCHES), true);
    eq('기본 자리에서 읽음', ln.lessonsLiveOn(), true);

    let ran = 0;
    const run = (r) => async () => { ran += 1; return r; };
    eq('꺼짐 — 명령을 안 부르고 빈 글', [await ln.lessonsNote(run({ code: 0, stdout: 'x' }), () => false), ran], ['', 0]);
    eq('켜짐 — 표준 출력을 다듬어 그대로', await ln.lessonsNote(run({ code: 0, stdout: `\n${BLOCK}\n` }), () => true), BLOCK);
    eq('켜짐 — Windows 줄 끝은 한 줄 바꿈으로', await ln.lessonsNote(run({ code: 0, stdout: `${BLOCK.split('\n').join('\r\n')}\r\n` }),
      () => true), BLOCK);
    eq('rc 가 0이 아니면 빈 글', await ln.lessonsNote(run({ code: 1, stdout: BLOCK }), () => true), '');
    eq('명령이 던지면 빈 글', await ln.lessonsNote(async () => { throw new Error('없음'); }, () => true), '');
    const t0 = Date.now();
    const late = () => new Promise((r) => { setTimeout(() => r({ code: 0, stdout: '늦은 글' }), 400); });
    eq('늦으면 빈 글', await ln.lessonsNote(late, () => true, 50), '');
    ok('늦으면 기다리지 않음', Date.now() - t0 < 1000);

    // 진짜로 띄운다 — 인자가 넘어가고 한글이 그대로 돌아오나
    process.env.FAKE_LESSONS_MODE = 'ok';
    fs.rmSync(CALLS, { force: true });
    eq('가짜 명령 — 글이 그대로', await ln.lessonsNote(), BLOCK);
    eq('가짜 명령 — render --surface chat 으로 부름', readLines(CALLS), [['render', '--surface', 'chat']]);
    process.env.FAKE_LESSONS_MODE = 'fail';
    eq('명령 rc 1 → 빈 글', await ln.lessonsNote(), '');
    process.env.FAKE_LESSONS_MODE = 'ok';
  }

  // ================================================================ ② 꺼짐과 켜짐 — 차례 말과 시스템 프롬프트
  {
    setSwitch(undefined);
    const off = await turn('오늘 뭐 남았지');
    eq('꺼짐 — 교훈 명령 안 부름', off.calls.length, 0);
    ok('꺼짐 — 교훈 칸 없음', off.prompt && !off.prompt.includes('겪은 것에서 배운 것'));
    ok('꺼짐 — 기억 카드는 그대로 붙음', off.prompt.includes('[세나 기억 카드 — 시험]'));

    setSwitch({ lessons_live: true });
    const on = await turn('오늘 뭐 남았지');
    eq('켜짐 — 한 번 부름', on.calls, [['render', '--surface', 'chat']]);
    ok('켜짐 — 기억 카드 바로 뒤에 교훈 칸', on.prompt.includes(`[세나 기억 카드 — 시험]\n답 대기 0건\n${BLOCK}`));
    eq('켜짐에서 교훈 칸만 빼면 꺼짐과 같음(한 글자도)', on.prompt.replace(`\n${BLOCK}`, ''), off.prompt);
    ok('시스템 프롬프트가 실려 있음', JSON.stringify(on.system ?? '').includes('시험 비서'));
    eq('시스템 프롬프트는 켜도 같음', on.system, off.system);
    eq('Claude 옵션 전체(미리 띄우기 지문의 재료)는 켜도 같음', on.opts, off.opts);
    ok('시스템 프롬프트에는 교훈이 없음', !JSON.stringify(on.system ?? '').includes('겪은 것에서 배운 것'));

    const drawer = await turn(`[서랍 차례 ${'a'.repeat(32)}]\n오늘 뭐 남았지`, { pushed: true, drawer: true });
    ok('서랍 차례 — 붙음', drawer.prompt.includes(BLOCK));

    const board = await turn('[진행판] TSK-1 「시험」 완료', { pushed: true });
    eq('판 버튼 차례 — 명령 안 부름', board.calls.length, 0);
    ok('판 버튼 차례 — 안 붙음', !board.prompt.includes(BLOCK));

    process.env.FAKE_LESSONS_MODE = 'fail';
    const failed = await turn('오늘 뭐 남았지');
    eq('명령이 넘어지면 꺼짐과 같은 말로 차례가 돎', failed.prompt, off.prompt);
    ok('명령이 넘어져도 답이 나감', failed.posts.some((p) => String(p.text ?? '').includes('네, 실장님.')));
    process.env.FAKE_LESSONS_MODE = 'ok';
  }
} finally {
  await sleep(500);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 */ }
}

if (fails.length) {
  console.log(`교훈 칸 — ${fails.length}개 실패`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('교훈 칸 — 스위치, 꺼짐에 같은 말, 켜짐에 말 끝만, 시스템 프롬프트 그대로, 서랍과 판 버튼, 명령 실패 모두 통과');
process.exit(0);
