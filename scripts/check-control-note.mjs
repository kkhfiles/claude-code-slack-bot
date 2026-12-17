/**
 * 세나 관제판(`control-note.ts`, work-assistant `bin/sena_control.py`) — 차례 앞에 글이 붙나, 꺼지면 글자 하나 안 바뀌나, 늦거나 넘어져도 차례가 도나.
 *
 *   npm run check:control
 *
 * 슬랙도 Claude 도 진짜 장부도 안 부른다. 관제판과 총괄 명령은 임시 폴더에 가짜를 두고 **진짜로 띄운다**(파이썬 계약). 대화 처리기는 `dist` 의 진짜
 * `handleMessage` 를 껍데기에 얹고 Claude 는 SDK 의 `query` 를 바꿔 끼운다(`check:lessons` 와 같은 방식).
 *
 * 보는 것 — 꺼짐이면 명령을 안 부르고 차례 말, 옵션, 일지 줄이 켰을 때에서 관제판 몫만 뺀 것과 같음 · 켜지면 사람 말 앞에(서랍과 메일은 말 끝에) 붙고
 * 시스템 프롬프트는 그대로 · 판 버튼 차례에는 안 붙고 메일 차례에는 붙음 · 개인 글이 든 줄은 빠짐 · 명령이 넘어지거나 늦으면 안 붙이고 제때 답함 · 총괄 적기는
 * 차례를 띄운 뒤에 걸고 기다리지 않음.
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'control-note-'));
const WA_ROOT = path.join(TMP, 'wa-root');
fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'home'), { recursive: true });
const STATE = path.join(TMP, 'wa-state');
fs.mkdirSync(path.join(STATE, 'stanley'), { recursive: true });
const SWITCHES = path.join(STATE, 'stanley', 'sena-switches.json');
const CALLS = path.join(TMP, 'control-calls.jsonl');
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
  FAKE_CONTROL_LOG: CALLS,
};
const setEnv = () => { Object.assign(process.env, ENV); };
setEnv();
fs.mkdirSync(ENV.WORK_ASSISTANT_HOME, { recursive: true });
fs.writeFileSync(ENV.SENA_CARD_FILE, '[세나 기억 카드 — 시험]\n답 대기 0건\n', 'utf-8');

// ---------------------------------------------------------------- 가짜 관제판, 총괄 명령(진짜로 띄움)
const BLOCK = '[관제판 — 시험]\n지금 하는 일\n- 08:29부터 실행기: 「일정 오류 고치기」\n같은 일이면 이어 보냄';
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'import sys\nsys.exit(2)\n', 'utf-8');
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'stanley_persona.md'), '세나는 실장님 한 사람의 시험 비서다.\n', 'utf-8');
const fakePy = (name, body) => fs.writeFileSync(path.join(WA_ROOT, 'bin', name), [
  'import json, os, sys, time',
  "mode = os.environ.get('FAKE_CONTROL_MODE', 'ok')",
  "with open(os.environ['FAKE_CONTROL_LOG'], 'a', encoding='utf-8') as fh:",
  `    fh.write(json.dumps([${JSON.stringify(name)}] + sys.argv[1:], ensure_ascii=False) + chr(10))`,
  "if mode == 'slow':",
  '    time.sleep(3)',
  "if mode == 'fail':",
  '    sys.exit(1)',
  ...body, '',
].join('\n'), 'utf-8');
fakePy('sena_control.py', [`print(${JSON.stringify(BLOCK)})`]);
fakePy('sena_overseer.py', []);
const DAILY_ROWS = [
  { id: 'TSK-90', title: '자료 공유와 포털 반영', kind: 'soft', draft: '공유 메일과 포털 반영 초벌' },
  { id: 'TSK-91', title: '소개 영상 검토', kind: 'hard' },
];
fakePy('sena_today_due.py', [
  "with open(os.environ['FAKE_CONTROL_LOG'], encoding='utf-8') as fh:",
  '    reread = sum(1 for _ in fh) > 1',
  `print('[]' if mode == 'moved' and reread else ${JSON.stringify(JSON.stringify(DAILY_ROWS))})`,
]);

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

const cn = require(path.join(ROOT, 'dist', 'control-note.js'));
const cs = require(path.join(ROOT, 'dist', 'control-switch.js'));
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
let claudeReply = '네, 실장님.';
const claudeCalls = [];
SdkHandler.queryFn = ({ prompt, options }) => {
  claudeCalls.push({ prompt: typeof prompt === 'string' ? prompt : '(흐름)', options });
  const sid = `sess-${++n}`;
  const events = [
    { type: 'system', subtype: 'init', session_id: sid, tools: [] },
    { type: 'assistant', session_id: sid, message: { role: 'assistant', content: [{ type: 'text', text: claudeReply }] } },
    { type: 'result', subtype: 'success', is_error: false, result: claudeReply, session_id: sid, total_cost_usd: 0, duration_ms: 1,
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
  const day = fs.readdirSync(ENV.SENA_EPISODES_DIR).sort().pop();
  const start = readLines(path.join(ENV.SENA_EPISODES_DIR, day)).filter((r) => r.kind === 'turn-start').pop();
  return { prompt: c.prompt, system: o.systemPrompt, opts, calls: readLines(CALLS), posts: t.posts, start };
}

const none = () => false;
/** 차례마다 다른 값(일지 번호, 시각)을 뺀 일지 시작 줄 */
const bare = (r) => { const { id, at, ...rest } = r ?? {}; return rest; };
/** 총괄 명령은 차례와 따로 돌아 늦게 적힌다 — 적힐 때까지 잠깐 기다림 */
const callsSoon = async (want) => {
  for (let i = 0; i < 40 && readLines(CALLS).length < want; i += 1) await sleep(100);
  return readLines(CALLS).map((c) => [c[0], c[1]]);
};

try {
  // 당일 업무를 네 줄로 전달했고, 별도 초벌 완료 건은 모델 답에서 누락됐다.
  {
    setSwitch(undefined);
    const list = ['오늘 내가 반드시 끝내야 하는 일은', '• 소개 영상 검토', '• 영문 백서 검토',
      '• 대응 자료 검토와 피드백', '• 기준 매핑표 초안 공유'].join('\n');
    const planned = await turn(list);
    eq('당일 목록에서 답 작성 전과 최종 답 뒤에 볼트 조회', planned.calls, [['sena_today_due.py'], ['sena_today_due.py']]);
    ok('모델 입력에 초벌 완료 근거', planned.prompt.includes('공유 메일과 포털 반영 초벌'));
    const sent = planned.posts.filter((p) => p.text.includes('자료 공유와 포털 반영'));
    eq('모델이 빼먹은 업무를 같은 스레드에 한 번 추가', sent.length, 1);
    ok('목표일과 초벌 완료를 함께 표시', sent[0]?.text.includes('목표일') && sent[0]?.text.includes('초벌 준비 완료'));
    ok('사용자가 말한 업무는 중복 추가하지 않음', !sent[0]?.text.includes('소개 영상 검토'));
    ok('답과 같은 스레드', sent[0]?.thread_ts === planned.posts.find((p) => p.text.includes('네, 실장님.'))?.thread_ts);
    const unrelated = await turn('오늘 소개 영상 파일 보내 줘');
    eq('당일 전체 목록이 아닌 요청은 조회하지 않음', unrelated.calls, []);
    const otherDm = await turn(list, { channel: 'D_OTHER' });
    eq('지정된 실장 DM 밖에는 자료를 조회하지 않음', otherDm.calls, []);
    const pushed = await turn(list, { pushed: true });
    eq('봇이 넣은 차례는 조회하지 않음', pushed.calls, []);
    claudeReply = '자료 공유와 포털 반영은 초벌 준비 완료예요.';
    const covered = await turn(list);
    ok('준비 완료까지 답한 업무는 보충하지 않음', !covered.posts.some((post) => post.text.includes('오늘 함께 확인하실 업무')));
    claudeReply = '자료 공유와 포털 반영은 초벌 준비 완료 여부를 확인할게요.';
    const unknown = await turn(list);
    ok('준비 여부만 물은 답은 완료 정보로 보충', unknown.posts.some((post) => post.text.includes('오늘 함께 확인하실 업무')));
    claudeReply = '네, 실장님.';
    process.env.FAKE_CONTROL_MODE = 'fail';
    const unavailable = await turn(list);
    ok('조회 실패 때 기존 답을 보내고 마감 정보를 추정하지 않음',
      unavailable.posts.some((post) => post.text.includes(claudeReply))
      && !unavailable.posts.some((post) => post.text.includes('오늘 함께 확인하실 업무')));
    process.env.FAKE_CONTROL_MODE = 'moved';
    const moved = await turn(list);
    ok('답변 중 목표일을 옮긴 업무는 보충하지 않음', moved.prompt.includes('공유 메일과 포털 반영 초벌')
      && !moved.posts.some((post) => post.text.includes('오늘 함께 확인하실 업무')));
    delete process.env.FAKE_CONTROL_MODE;
  }

  // ================================================================ ① 모듈 — 스위치와 계약
  {
    setSwitch(undefined);
    eq('스위치 파일이 없으면 셋 다 꺼짐', [cs.CONTROL_NOTE, cs.CONTROL_WRITE, cs.OVERSEER_LOG].map((n) => cs.controlOn(n)), [false, false, false]);
    setSwitch({ control_note: 'true' });
    eq('true 가 아니면 꺼짐(글자 "true")', cs.controlOn(cs.CONTROL_NOTE), false);
    setSwitch('{깨진');
    eq('못 읽으면 꺼짐', cs.controlOn(cs.CONTROL_NOTE), false);
    eq('적기가 꺼지면 일지에 더할 칸 없음', cs.controlStamp(), {});
    setSwitch({ control_write: true });
    eq('적기만 켜도 붙이기는 꺼짐', cs.controlOn(cs.CONTROL_NOTE), false);
    eq('적기가 켜지면 봇의 프로세스 번호', cs.controlStamp(), { pid: process.pid });

    let ran = [];
    const run = (r) => async (args, ms, script) => { ran.push([script, ...args]); return r; };
    const o = { ep: 'ep-1', session: 's-1', isPrivate: none };
    eq('꺼짐 — 명령을 안 부르고 빈 글', [await cn.controlNote(o, run({ code: 0, stdout: BLOCK }), () => false), ran.length], ['', 0]);
    eq('켜짐 — 글 그대로, 줄 끝은 한 줄 바꿈', await cn.controlNote(o, run({ code: 0, stdout: `${BLOCK.split('\n').join('\r\n')}\r\n` }), () => true), BLOCK);
    eq('제 차례와 제 세션 번호를 넘김', ran, [['bin/sena_control.py', 'note', '--ep', 'ep-1', '--session', 's-1']]);
    ran = [];
    await cn.controlNote({ ep: '', isPrivate: none }, run({ code: 0, stdout: '' }), () => true);
    eq('번호가 없으면 빼고 부름', ran, [['bin/sena_control.py', 'note']]);
    eq('rc 가 0이 아니면 빈 글', await cn.controlNote(o, run({ code: 1, stdout: BLOCK }), () => true), '');
    eq('명령이 던지면 빈 글', await cn.controlNote(o, async () => { throw new Error('없음'); }, () => true), '');
    const two = BLOCK.replace('\n같은', '\n- 비밀 이야기\n같은');
    eq('개인 글이 든 줄만 빠짐', await cn.controlNote({ ...o, isPrivate: (t) => t.includes('비밀') }, run({ code: 0, stdout: two }), () => true), BLOCK);
    eq('남은 항목이 없으면 머리만 싣지 않음',
      await cn.controlNote({ ...o, isPrivate: (t) => t.startsWith('- ') }, run({ code: 0, stdout: BLOCK }), () => true), '');
    const t0 = Date.now();
    const late = () => new Promise((r) => { setTimeout(() => r({ code: 0, stdout: BLOCK }), 600); });
    eq('늦으면 빈 글', await cn.controlNote(o, late, () => true, 50), '');
    ok('늦으면 기다리지 않음', Date.now() - t0 < 400);

    ran = [];
    cn.observeTurn('ep-1', 's-1', run({ code: 0, stdout: '' }), () => false);
    cn.observeTurn('', 's-1', run({ code: 0, stdout: '' }), () => true);
    eq('총괄 — 꺼졌거나 일지 번호가 없으면 안 부름', ran, []);
    cn.observeTurn('ep-1', undefined, run({ code: 0, stdout: '' }), () => true);
    eq('총괄 — 제 차례만 넘김', ran, [['bin/sena_overseer.py', 'turn', '--ep', 'ep-1']]);
    cn.observeTurn('ep-1', 's-1', async () => { throw new Error('없음'); }, () => true);
    cn.observeTurn('ep-1', 's-1', () => { throw new Error('바로 터짐'); }, () => true);
  }

  // ================================================================ ② 꺼짐과 켜짐 — 차례 말, 옵션, 일지
  {
    setSwitch(undefined);
    const off = await turn('오늘 일정 왜 빠졌어');
    await sleep(300);
    eq('꺼짐 — 명령 안 부름', readLines(CALLS).length, 0);
    ok('꺼짐 — 관제판 글 없음', off.prompt && !off.prompt.includes('관제판'));
    ok('꺼짐 — 일지 줄에 새 칸 없음', off.start && !('pid' in off.start));

    setSwitch({ control_note: true, control_write: true, overseer_log: true });
    const on = await turn('오늘 일정 왜 빠졌어');
    ok('켜짐 — 사람 말 앞에 한 줄 띄고 붙음', on.prompt.startsWith(`${BLOCK}\n\n`) && on.prompt.indexOf('오늘 일정 왜 빠졌어') > BLOCK.length);
    eq('켜짐에서 관제판 글만 빼면 꺼짐과 같음(한 글자도)', on.prompt.slice(BLOCK.length + 2), off.prompt);
    eq('시스템 프롬프트는 켜도 같음', on.system, off.system);
    eq('Claude 옵션 전체(미리 띄우기 지문의 재료)는 켜도 같음', on.opts, off.opts);
    eq('일지 시작 줄 — 프로세스 번호 하나만 더함', bare(on.start), { ...bare(off.start), pid: process.pid });
    eq('붙이기 뒤에 총괄 적기', await callsSoon(2), [['sena_control.py', 'note'], ['sena_overseer.py', 'turn']]);
    eq('제 차례의 일지 번호를 넘김', readLines(CALLS).map((c) => c[3]), [on.start.id, on.start.id]);

    setSwitch({ control_note: true });
    const drawer = await turn(`[서랍 차례 ${'a'.repeat(32)}]\n오늘 뭐 남았지`, { pushed: true, drawer: true });
    ok('서랍 차례 — 말 끝에 붙음(첫 줄 표시는 그대로 맨 앞)', drawer.prompt.startsWith('[서랍 차례 ') && drawer.prompt.includes(BLOCK));
    const mail = await turn('[메일] 후보 1건\n1. 시험', { pushed: true, mail: true });
    ok('메일 차례 — 말 끝에 붙음(업무를 만들 수 있는 차례)', mail.prompt.startsWith('[메일]') && mail.prompt.includes(BLOCK));
    const board = await turn('[진행판] TSK-1 「시험」 완료', { pushed: true });
    eq('판 버튼 차례 — 명령 안 부름', board.calls.length, 0);
    ok('판 버튼 차례 — 안 붙음', !board.prompt.includes('관제판'));

    process.env.FAKE_CONTROL_MODE = 'fail';
    const failed = await turn('오늘 일정 왜 빠졌어');
    eq('명령이 넘어지면 꺼짐과 같은 말로 차례가 돎', failed.prompt, off.prompt);
    process.env.FAKE_CONTROL_MODE = 'slow';
    setSwitch({ control_note: true, overseer_log: true });
    const t0 = Date.now();
    const slow = await turn('오늘 일정 왜 빠졌어');
    const took = Date.now() - t0;
    eq('늦으면 꺼짐과 같은 말로 차례가 돎', slow.prompt, off.prompt);
    ok(`늦은 명령이 차례를 상한(${cn.CONTROL_MS}ms) 넘게 안 붙잡음 — ${took}ms`, took < cn.CONTROL_MS + 1500);
    ok('늦어도 답이 나감', slow.posts.some((p) => String(p.text ?? '').includes('네, 실장님.')));
    process.env.FAKE_CONTROL_MODE = 'ok';
  }
} finally {
  await sleep(3500);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 */ }
}

if (fails.length) {
  console.log(`관제판 — ${fails.length}개 실패`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('관제판 — 스위치, 꺼짐에 같은 말과 같은 일지, 켜짐에 말 앞만, 서랍과 메일과 판 버튼, 개인 글 줄, 실패와 늦음 모두 통과');
process.exit(0);
