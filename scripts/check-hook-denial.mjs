/**
 * 안전 훅이 막은 명령에 승인 단추를 안 띄우나(2026-12-23 · 사고 ic-20261223-7).
 *
 *   npm run check:hookdenial
 *
 * 왜 재나 — SDK 의 `permission_denials` 에는 권한 거절과 **PreToolUse 훅이 막은 것**이 함께 온다. 12/23 07:31 겹 역슬래시와
 * 12:05 wezterm 명령은 훅이 막았고 세나가 그 차례 안에서 고쳐 다시 돌렸는데, 봇은 승인 단추를 띄웠다. 훅은 승인해도 다시
 * 막으므로 누르면 할 일 없는 차례만 하나 돈다.
 *
 * 보는 것 — 훅만 막은 차례는 단추 없이 정상으로 끝남(캡처도 닫음) · 권한 규칙, 물을 곳 없음, 자동 모드 점검, 훅이 사람에게
 * 물으라고 한 것(`ask`)은 단추 · 섞이면 진짜 거절의 도구만 단추 · 도구 결과를 못 봤으면 단추(모르면 묻는다).
 *
 * 도구 결과 글의 출처 — 자동 모드 점검과 종료 코드 2 훅은 세션 기록, 나머지는 SDK 0.3.354 로 봇이 쓰는 실행 파일
 * (Claude Code 2.1.357)을 불러 받은 것(명령 부분만 줄임). 조각 배열과 문구가 섞인 거절은 받은 적 없는 모양이라 지어서 넣었다.
 * 슬랙도 Claude 도 안 부른다. 대화 처리기는 `dist` 의 진짜 `handleMessage` 다(`check:cutchain` 과 같은 방식).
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-denial-'));
const WA_ROOT = path.join(TMP, 'wa-root');
fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'raise SystemExit(2)', 'utf-8');
fs.mkdirSync(path.join(TMP, 'home'), { recursive: true });
const ENV = {
  ENGINE_STATE_FILE: path.join(TMP, 'engine-state.json'),
  RATE_LIMIT_UNTIL_FILE: path.join(TMP, 'rate-limit-until.json'),
  WORK_ASSISTANT_HOME: path.join(TMP, 'wa-home'),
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
const { waitGuardHook } = require(path.join(ROOT, 'dist', 'wait-guard.js'));

const bridge = { captures: 0, closed: [] };
wa.isWorkAssistantEnabled = () => true;
wa.captureToInbox = () => ({ id: `cap-${++bridge.captures}` });
wa.checkinMap = async () => '';
wa.quickUpdate = async () => ({ kind: 'not-quick' });
wa.markCaptureFailed = async () => {};
wa.dropCapture = async () => {};
wa.pendingHeld = async () => ({ run: [], tell: [] });
wa.closeDmCapture = async (id) => { bridge.closed.push(id); };

// ---------------------------------------------------------------- 실제로 받은 도구 결과 글
const HOOK_EXIT2 = 'PreToolUse:Bash hook error: [python "$HOME/.claude/hooks/block-backslash-in-shell.py"]: '
  + 'BLOCKED [block-backslash-in-shell]: Bash 명령에 겹 역슬래시가 있습니다.\r\n';
const HOOK_WEZTERM = 'PreToolUse:Bash hook error: [f="$CLAUDE_PROJECT_DIR/.claude/hooks/block-bare-wezterm.py"; '
  + '[ -z "$CLAUDE_BOT_SESSION$SENA_RUNNER" ] || [ ! -f "$f" ] || python -X utf8 "$f"]: BLOCKED [block-bare-wezterm]: '
  + '`wezterm cli` 에 `--no-auto-start` 가 없습니다.\r\n';
const HOOK_JSON = 'PreToolUse:Bash hook error: REASON-TEXT wait too long';
const HOOK_MCP = 'PreToolUse:mcp__google-calendar__create-event hook error: REASON-TEXT wait too long';
const CLASSIFIER = 'Permission for this action was denied by the Claude Code auto mode classifier. '
  + 'Reason: [Destructive or Unwanted Actions]. If you have other tasks that don\'t depend on this action, continue working on those.';
const RULE = 'Permission to use Bash with command node -e "x" has been denied.';
const NO_ASK = 'This command requires approval';
const HOOK_ASK = 'REASON-ASK';

// ---------------------------------------------------------------- Claude 가짜
const SID = '01234567-89ab-4cde-8fab-012345678900';
let events = [];
SdkHandler.queryFn = () => (async function* () {
  for (const e of events) { await new Promise((r) => setImmediate(r)); yield e; }
})();
/**
 * 거절마다 도구 부름, 도구 결과, 차례 끝의 `permission_denials` 를 만든다.
 * `result` 가 없으면 도구 결과를 안 내보낸다 · `parts` 면 글을 조각 배열로 · `parent` 면 하위 에이전트 안의 부름.
 */
function turnEvents(denials) {
  const out = [{ type: 'system', subtype: 'init', session_id: SID, tools: [] }];
  denials.forEach((d, i) => {
    const id = `toolu_${i}`;
    const parent_tool_use_id = d.parent ?? null;
    out.push({ type: 'assistant', session_id: SID, parent_tool_use_id,
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name: d.tool, input: {} }] } });
    if (d.result) {
      const content = d.parts ? [{ type: 'text', text: d.result }] : d.result;
      out.push({ type: 'user', session_id: SID, parent_tool_use_id,
        message: { role: 'user', content: [{ type: 'tool_result', is_error: true, tool_use_id: id, content }] } });
    }
  });
  out.push({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text: '다 했어요.' }] } });
  out.push({ type: 'result', subtype: 'success', is_error: false, result: '다 했어요.', session_id: SID, total_cost_usd: 0, duration_ms: 1,
    permission_denials: denials.map((d, i) => ({ tool_name: d.tool, tool_use_id: `toolu_${i}`, tool_input: {} })) });
  return out;
}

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
  h.logger = { info() {}, warn() {}, error(m, e) { fails.push(`${m} — ${e?.message ?? e}`); }, debug() {} };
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
  const send = (text, channel) => h.handleMessage({ user: 'U_ME', channel, ts: nextTs(), text }, say);
  return { h, posts, send };
}

/** 한 차례 — 단추가 가리키는 도구(없으면 빈 목록), 눌렀을 때 승인될 도구, 닫은 캡처 수 */
async function turn(denials, channel = 'D_DM') {
  events = turnEvents(denials);
  bridge.closed = [];
  const t = makeHandler();
  await t.send('이것 좀 확인해 줘', channel);
  const ids = t.posts.flatMap((p) => p.blocks ?? []).filter((b) => b.type === 'actions')
    .flatMap((b) => b.elements).map((e) => e.action_id);
  return {
    answered: t.posts.some((p) => String(p.text ?? '').includes('다 했어요.')),
    buttons: ids.filter((id) => id.startsWith('allow_denied_tool_')).map((id) => id.slice('allow_denied_tool_'.length)),
    all: ids.includes('allow_all_denied_tools'),
    pending: [...t.h.pendingDenials.values()].flatMap((d) => d.deniedTools),
    closed: bridge.closed.length,
  };
}
const quiet = { answered: true, buttons: [], all: false, pending: [], closed: 1 };
const asks = (...tools) => ({ answered: true, buttons: tools, all: true, pending: tools, closed: 0 });

// 단추가 만드는 10분 타이머가 시험을 붙들지 않게
const schedule = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { const x = schedule(fn, ms, ...a); if (ms >= 60_000) x.unref?.(); return x; };

try {
  // ---- 훅만 막은 차례 — 단추 없이 정상으로 끝난다
  eq('★ 겹 역슬래시 훅(12/23 07:31)', await turn([{ tool: 'Bash', result: HOOK_EXIT2 }]), quiet);
  eq('★ wezterm 훅(12/23 12:05)', await turn([{ tool: 'Bash', result: HOOK_WEZTERM }]), quiet);
  eq('훅이 JSON 으로 막음(문서 문체, 공개 push)', await turn([{ tool: 'Bash', result: HOOK_JSON }]), quiet);
  // 재발(12/23 12:13) — 봇 스스로 거는 긴 기다림 점검. 글은 진짜 점검이 만들고 SDK 가 붙이는 첫머리만 더한다
  const wait = await waitGuardHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 40; tail -3 a.log' } }, () => true);
  const why = wait.hookSpecificOutput?.permissionDecisionReason ?? '';
  eq('긴 기다림 점검이 실제로 막음', [wait.hookSpecificOutput?.permissionDecision, why.startsWith('[봇 점검]')], ['deny', true]);
  eq('★ 봇의 긴 기다림 점검(12/23 12:13 재발)', await turn([{ tool: 'Bash', result: `PreToolUse:Bash hook error: ${why}` }]), quiet);
  eq('훅이 막은 MCP 도구', await turn([{ tool: 'mcp__google-calendar__create-event', result: HOOK_MCP }]), quiet);
  eq('도구 결과가 조각 배열이어도 같음', await turn([{ tool: 'Bash', result: HOOK_JSON, parts: true }]), quiet);
  eq('하위 에이전트 안에서 훅이 막음', await turn([{ tool: 'Bash', result: HOOK_JSON, parent: 'toolu_agent' }]), quiet);
  eq('훅이 두 번 막음', await turn([{ tool: 'Bash', result: HOOK_EXIT2 }, { tool: 'Bash', result: HOOK_WEZTERM }]), quiet);
  eq('채널에서도 단추 없음', (await turn([{ tool: 'Bash', result: HOOK_EXIT2 }], 'C_ROOM')).pending, []);

  // ---- 진짜 거절 — 지금처럼 단추
  eq('자동 모드 점검', await turn([{ tool: 'Bash', result: CLASSIFIER }]), asks('Bash'));
  eq('권한 규칙', await turn([{ tool: 'Bash', result: RULE }]), asks('Bash'));
  eq('승인이 필요한데 물을 곳이 없음', await turn([{ tool: 'Bash', result: NO_ASK }]), asks('Bash'));
  eq('훅이 사람에게 물으라고 함(ask)', await turn([{ tool: 'Bash', result: HOOK_ASK }]), asks('Bash'));
  eq('도구 결과를 못 봤으면 묻는다', await turn([{ tool: 'Bash' }]), asks('Bash'));
  eq('거절 글 안쪽에 훅 문구가 섞여도 진짜 거절', await turn([{ tool: 'Bash', result: `${CLASSIFIER} ${HOOK_JSON}` }]), asks('Bash'));

  // ---- 섞인 차례 — 진짜 거절의 도구만
  eq('훅(Bash) + 자동 모드 점검(Write) — Write 만',
    await turn([{ tool: 'Bash', result: HOOK_EXIT2 }, { tool: 'Write', result: CLASSIFIER }]), asks('Write'));
  eq('같은 도구가 훅에도 규칙에도 막힘 — 단추 하나',
    await turn([{ tool: 'Bash', result: HOOK_EXIT2 }, { tool: 'Bash', result: RULE }]), asks('Bash'));
} catch (e) {
  fails.push(`시험이 넘어짐 — ${e?.stack ?? e}`);
} finally {
  globalThis.setTimeout = schedule;
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 그만 */ }
}

if (fails.length) {
  console.error(`실패 ${fails.length}건\n- ${fails.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('훅이 막은 명령에는 단추가 없고 진짜 거절에만 단추가 뜹니다 (18건)');
}
