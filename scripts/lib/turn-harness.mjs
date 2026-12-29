/**
 * 대화 차례 검사의 껍데기 — `dist` 의 진짜 `handleMessage` 를 가짜 슬랙, 가짜 Claude(SDK `query` 바꿔 끼움), 가짜 codex 에 얹는다.
 * `check:cutchain`, `check:dmfallback` 이 저마다 들고 있던 것과 같은 모양이고, 새 검사(`check:heldlimit`, `check:cutanswer`,
 * `check:authfail`, `check:stall`, `check:guardhold`)가 함께 쓴다. 슬랙도 모델도 안 부르고, 장부는 모두 임시 폴더에 쓴다.
 *
 *   const T = setupTurns('held-limit');
 *   T.reset({ queue: [[T.ev.init, T.ev.text('답'), T.ev.ok('답')]] });
 *   const t = T.makeHandler(); await t.dm('말씀');
 *
 * 가짜 Claude 가 아는 것 — 이벤트 그대로, `{ sleep: ms }`(끊기면 AbortError), `{ stop: 글 }`(SDK Stop 훅을 부름),
 * `{ hang: true }`(끊어도 안 닫히는 흐름), `{ hang: 'abortable' }`(끊으면 AbortError), `{ throw: 글 }`.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFakeCodex } from './fake-codex.mjs';

export function setupTurns(name) {
  process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
  const require = createRequire(import.meta.url);
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const WA_ROOT = path.join(TMP, 'wa-root');
  fs.mkdirSync(path.join(WA_ROOT, 'bin'), { recursive: true });
  // 업무 비서 뿌리로 알아보는 표시 — 없으면 대체 엔진으로 넘기지 않는다
  fs.writeFileSync(path.join(WA_ROOT, 'bin', 'tasks.py'), 'raise SystemExit(2)', 'utf-8');
  // 내부 번호 모양 — 물음 번호 하나만(정본은 업무 비서 `bin/sena_labels.json`, 여기서는 읽지 않는다)
  fs.writeFileSync(path.join(WA_ROOT, 'bin', 'sena_labels.json'), JSON.stringify({
    patterns: [{ name: '물음 번호', re: '(?<![A-Za-z0-9_-])q-(?:rv|cx|dn|[0-9]{4})-[A-Za-z0-9][A-Za-z0-9-]*' }],
    strip: [], ask: '번호|근거',
  }), 'utf-8');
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
    BOT_ERRORS_FILE: path.join(TMP, 'errors.jsonl'),
    INFLIGHT_SESSIONS_FILE: path.join(TMP, 'inflight.json'),
    FALLBACK_LEDGER_FILE: path.join(TMP, 'ledger.jsonl'),
    ENGINE_DRILL_FILE: path.join(TMP, 'drill.json'),
    SENA_EPISODES_DIR: path.join(TMP, 'episodes'),
    USERPROFILE: path.join(TMP, 'home'),
    HOME: path.join(TMP, 'home'),
    CODEX_QUOTA_PYTHON: 'python-없는-이름-2026',
    LADDER_PYTHON: 'python-없는-이름-2026',
    LLM_PLAYBOOK_MODELS: path.join(TMP, 'no-models.json'),
    SESSION_FALLBACK_CODEX_MODEL: 'gpt-test-sol',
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

  fs.mkdirSync(path.join(TMP, 'fake'), { recursive: true });
  const fake = makeFakeCodex(path.join(TMP, 'fake'));
  const dist = (f) => require(path.join(ROOT, 'dist', f));
  const { config } = dist('config.js');
  setEnv();   // `.env` 가 같은 이름을 들고 와도 시험 값이 이긴다
  process.env.BOARD_NARROW_CODEX_BIN = fake.bin;
  config.workAssistant.root = WA_ROOT;
  config.assistant.dmChannel = 'D_DM';
  config.bot.allowUsers = ['U_ME'];
  for (const k of ['DM_FALLBACK', 'DM_FALLBACK_AGY', 'ENGINE_NOTICE', 'HOLD_V2', 'LABEL_GUARD', 'LABEL_GUARD_FALLBACK']) delete process.env[k];

  const wa = dist('work-assistant.js');
  const dmf = dist('dm-fallback.js');
  const { engineState } = dist('engine-state.js');
  const { EngineNotice } = dist('engine-notice.js');
  const { ChannelGate } = dist('hold-replay.js');
  const { SdkHandler } = dist('sdk-handler.js');
  const { FileHandler } = dist('file-handler.js');
  const { SlackHandler } = dist('slack-handler.js');

  // 파이썬 다리 — 가짜(닫은 캡처와 실패로 적은 캡처를 센다)
  const bridge = { captures: 0, closed: [], failed: [], dropped: [] };
  wa.isWorkAssistantEnabled = () => true;
  wa.workAssistantRoot = () => WA_ROOT;
  wa.captureToInbox = () => ({ id: `cap-${++bridge.captures}` });
  wa.checkinMap = async () => '';
  wa.quickUpdate = async () => ({ kind: 'not-quick' });
  wa.markCaptureFailed = async (id, why, extra) => { bridge.failed.push({ id, why, extra }); };
  wa.dropCapture = async (id, why) => { bridge.dropped.push({ id, why }); };
  wa.pendingHeld = async () => ({ run: [], tell: [] });
  wa.closeDmCapture = async (id) => { bridge.closed.push(id); };

  const SID = 'sess-1';
  const ev = {
    init: { type: 'system', subtype: 'init', session_id: SID, tools: [] },
    text: (t, extra = {}) => ({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text: t }] }, ...extra }),
    tool: (id, cmd) => ({ type: 'assistant', session_id: SID,
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: cmd } }] } }),
    res: (id) => ({ type: 'user', session_id: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }),
    ok: (t) => ({ type: 'result', subtype: 'success', is_error: false, result: t, session_id: SID,
      total_cost_usd: 0, duration_ms: 1, permission_denials: [] }),
    err: (t = '도구가 넘어졌습니다', extra = {}) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result: t,
      session_id: SID, total_cost_usd: 0, duration_ms: 1, permission_denials: [], ...extra }),
    /** 사용량 한도로 거절 — 거절 알림, 한도 글, 오류 결과(운영 로그의 모양 · `engine-drill.ts` `limitTail`) */
    limit: (text = "You've hit your session limit · resets 4:10pm (Asia/Seoul)") => [
      { type: 'rate_limit_event', session_id: SID,
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600 } },
      { type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text }] } },
      { type: 'result', subtype: 'success', is_error: true, result: text, session_id: SID, total_cost_usd: 0, duration_ms: 0, permission_denials: [] },
    ],
  };
  const answer = (t) => [ev.init, ev.text(t), ev.ok(t)];

  let queue = [];
  const claudeCalls = [];
  const aborted = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
  SdkHandler.queryFn = ({ prompt, options }) => {
    claudeCalls.push({ prompt: typeof prompt === 'string' ? prompt : '(흐름)', options });
    const events = queue.shift() ?? answer('(줄에 없는 차례)');
    const signal = options?.abortController?.signal;
    return (async function* () {
      for (const e of events) {
        // `force` 가 붙은 것은 끊긴 뒤에도 나온다(끊어도 바로 안 닫히는 흐름)
        if (signal?.aborted && !e.force) return;
        if (e.sleep) {
          await sleep(e.sleep);
          if (signal?.aborted && !e.force) throw aborted();
          continue;
        }
        if (e.hang) {
          // 소식 없이 매달린 흐름 — `true` 면 끊어도 안 닫힌다(스트림이 안 닫히는 경우), `'abortable'` 이면 끊을 때 던진다
          await new Promise((_, rej) => { if (e.hang === 'abortable') signal?.addEventListener('abort', () => rej(aborted())); });
        }
        if (e.throw) throw new Error(e.throw);
        if (e.stop !== undefined) {
          // SDK Stop 훅 — 돌려보내면 흐름이 이어지고(다음 이벤트), 아니면 여기서 다음 이벤트(결과)로 간다
          for (const m of options?.hooks?.Stop ?? []) for (const h of m.hooks) {
            await h({ hook_event_name: 'Stop', session_id: SID, stop_hook_active: false, last_assistant_message: e.stop });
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
  function makeHandler(o = {}) {
    const h = Object.create(SlackHandler.prototype);
    const posts = [];
    const logs = [];
    const reacts = [];
    const nextTs = () => `${++tsBase}.000100`;
    h.logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m),
      error(m, e) { logs.push(m); if (e instanceof Error && !o.quietErrors) fails.push(`${m} — ${e.message}`); }, debug() {} };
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
    h.updateMessageReaction = async (_k, emoji) => { reacts.push(emoji); };
    h.ANCHOR_REACTION = 'hourglass_flowing_sand';
    h.holdGate = new ChannelGate();
    h.assistantScheduler = null;
    h.engineNotice = new EngineNotice({
      ladder: () => dmf.dmLadder(), post: async () => {}, enabled: () => false,
      log: { info() {}, warn() {}, error() {}, debug() {} },
    });
    h.drainStuck = async () => {};
    const say = o.say ?? (async (m) => { posts.push(typeof m === 'string' ? { text: m } : m); return { ts: nextTs() }; });
    const dm = async (text, extra = {}) => {
      const sink = {};
      await h.handleMessage({ user: 'U_ME', channel: extra.channel ?? 'D_DM', ts: nextTs(), text, outcomeSink: sink, ...extra }, say);
      return sink;
    };
    return { h, posts, logs, reacts, dm, say };
  }

  const subStops = path.join(STATE, 'stanley', 'sub-stops.json');
  const reset = (o = {}) => {
    queue = o.queue ?? [];
    claudeCalls.length = 0;
    bridge.captures = 0;
    bridge.closed = []; bridge.failed = []; bridge.dropped = [];
    for (const f of [ENV.INFLIGHT_SESSIONS_FILE, ENV.ENGINE_STATE_FILE, ENV.FALLBACK_LEDGER_FILE, subStops]) fs.rmSync(f, { force: true });
    dmf.resetMarked?.();
    for (const k of ['DM_FALLBACK', 'HOLD_V2']) delete process.env[k];
    if (o.fallback) process.env.DM_FALLBACK = 'on';
    if (o.hold) process.env.HOLD_V2 = 'on';
    process.env.FAKE_CODEX_MODE = o.codex ?? 'ok-noop';
    process.env.FAKE_CODEX_REPLY = o.codexReply ?? 'GPT 가 처음부터 다시 쓴 답';
  };
  const texts = (posts) => posts.map((p) => String(p.text ?? ''));
  const has = (posts, s) => texts(posts).some((t) => t.includes(s));
  /** Claude 가 n 번째로 뜰 때까지 기다린다 */
  const running = async (n, settle = 80) => {
    for (let i = 0; i < 300 && claudeCalls.length < n; i++) await sleep(10);
    await sleep(settle);
  };
  const finish = (passLine) => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 — 못 지워도 실패 아님 */ }
    if (fails.length) {
      console.log(`실패 ${fails.length}건\n`);
      for (const f of fails) console.log(`  ✗ ${f}`);
    } else console.log(passLine);
    // 차례마다 5분 뒤 정리 타이머가 남는다 — 기다리지 않고 끝낸다(`check:cutchain` 과 같음)
    process.exit(fails.length ? 1 : 0);
  };
  return { ROOT, TMP, ENV, SID, ev, answer, fake, bridge, claudeCalls, engineState, dmf, dist, config, subStops,
    fails, eq, ok, sleep, makeHandler, reset, texts, has, running, finish };
}
