/**
 * 러너 분석 종 — **해설 세션이 Claude 막힘(결제 끝남, 로그인 거절)으로 끝난 첫 회차가 조용히 빠지지 않나**
 * (2026-12-29 · work-assistant TSK-141.161).
 *
 *   npm run build
 *   npm run check:runnerblocked
 *
 * 러너 종(정오와 밤 동기화, 주간 넷)은 러너가 끝난 것을 모르면 다른 엔진으로 안 넘긴다. 그래서 Claude 가 구독 접근 막힘이나
 * 로그인 거절 글로 끝난 첫 회차는 보통 실패로 적히고 재시도도 없었다(한도는 재시도 대기로 간다). 본다
 *   ① 결제 끝남 글로 끝남 → 재시도 대기(`.analysis-retry.json`)에 들어간다 · 기록은 한도 · 「실패」로 안 알린다
 *   ② 로그인 거절 글로 끝남 → 같다
 *   ③ 다시 볼 때는 구독 멈춤이 적힌 시각이 아니라 곧(10분 안) — 그 시각은 풀리는 때가 아니다
 *   ④ 도구를 안 돌린 회차는 이어받지 않고 새로 돌린다
 *   ⑤ 보통 실패(코드 오류)는 지금대로 — 재시도 대기에 안 넣는다
 *   ⑥ 러너가 아닌 종은 지금대로
 *   ⑦ 재시도에서 또 막히면 거기서 끝난다 — 대기에 다시 안 넣는다(재시도는 한 번)
 *
 * **외부를 안 부른다** — 세션과 report-log 는 가짜, 러너는 안 띄우고, 폴백은 빈손, 상태 파일은 임시 폴더.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
process.env.BOARD_NARROW_CODEX_BIN = 'codex-없는-이름-2026';
process.env.LADDER_PYTHON = 'python-없는-이름-2026';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-blocked-'));
const STATE = path.join(TMP, 'report-log-state');
const WA_STATE = path.join(TMP, 'wa-state');
const RETRY = path.join(TMP, 'analysis-retry.json');
process.env.REPORT_LOG_STATE = STATE;
process.env.REPORT_LOG_REPO = path.join(TMP, 'report-log-없는-클론');
process.env.WORK_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.BOT_ERRORS_FILE = path.join(TMP, 'errors.jsonl');
process.env.WORK_ASSISTANT_STATE = WA_STATE;
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.BRIEFING_DELIVERED_FILE = path.join(TMP, 'briefing-delivered.json');
process.env.ASSISTANT_COSTS_FILE = path.join(TMP, 'costs.json');
process.env.ANALYSIS_RETRY_FILE = RETRY;
delete process.env.DM_FALLBACK_AGY;
delete process.env.RUNNER_FALLBACK;
fs.mkdirSync(path.join(STATE, 'tmp'), { recursive: true });

const require = createRequire(import.meta.url);
const S = require('../dist/assistant-scheduler.js');
const { AssistantScheduler } = S;
const wa = require('../dist/work-assistant.js');
const ladder = require('../dist/model-ladder.js');
const { recordAutoSubscriptionStop } = require('../dist/dm-fallback.js');
// 폴백은 시험 내내 빈손 — 진짜 codex 와 사다리를 안 띄운다
wa.codexTurn = async () => ({ text: '', kind: 'fail', steps: [], writeRan: false, ms: 0 });
ladder.ladderText = async () => null;

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };

const REPO = path.join(TMP, 'repo');
const CFG = path.join(REPO, 'assistant');
fs.mkdirSync(path.join(CFG, 'prompts'), { recursive: true });
fs.writeFileSync(path.join(CFG, 'config.json'), JSON.stringify({
  briefing: { time: '08:00', enabled: false, excludeCalendars: [] },
  reminders: { enabled: false, beforeMinutes: 15, pollingIntervalMinutes: 5, workingHoursStart: '08:00', workingHoursEnd: '20:00' },
  analysis: {
    schedule: 'saturday-00:00',
    defaults: { allowedTools: ['Read', 'Write'], writablePaths: ['reports/'], maxRetries: 1 },
    types: {
      probe: { enabled: true, model: 'sonnet', effort: 'low' },
      'kg-regression': { enabled: true, model: 'sonnet', effort: 'low' },
    },
  },
}), 'utf-8');
for (const t of ['probe', 'kg-regression']) {
  fs.writeFileSync(path.join(CFG, 'prompts', `analysis-${t}.md`), `# ${t}\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n`, 'utf-8');
}

const argOf = (args, flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
let seq = 0;
function fakeReportLog() {
  const calls = [];
  const tag = `f${++seq}`;
  let n = 0;
  const fn = async (script, args) => {
    calls.push([script, ...args]);
    const cmd = args[0];
    if (cmd === 'open') {
      n += 1;
      const type = argOf(args, '--type');
      const slot = argOf(args, '--slot');
      const runId = `${slot}-${type}-r${n}`;
      return { run_id: runId, out: path.join(STATE, 'tmp', `${tag}-${runId}.md`), type, slot };
    }
    if (cmd === 'commit') return { run_id: argOf(args, '--run'), id: 'x/y', status: args.includes('--partial') ? 'partial' : 'complete' };
    if (cmd === 'prompt-context') return { prev: null, avoid: [] };
    if (cmd === 'week-input') return [];
    if (cmd === 'runs') return [];
    return { error: `가짜 report-log 가 모르는 명령: ${cmd}` };
  };
  return { fn, calls };
}

function harness(results) {
  const spawns = [];
  const sent = [];
  const sched = new AssistantScheduler(
    async (text) => { sent.push(text); },
    async (prompt, opts) => {
      spawns.push({ prompt, opts });
      const r = results.shift();
      if (!r) throw new Error('예상보다 많이 불렀다');
      return typeof r === 'function' ? r() : { ...r };
    },
    CFG, undefined, { reportLog: fakeReportLog().fn },
  );
  sched.loadConfig();
  sched.recordSessionCost = () => {};
  sched.launchPipelineRunner = async () => {};   // 진짜 러너를 안 띄운다
  sched.analysisFallbackOpen = async () => false;
  sched.quietNews = () => {};
  return { sched, spawns, sent };
}

const JOURNAL_DIR = path.join(REPO, 'reports', 'pipeline-runs');
const journal = () => {
  const file = path.join(JOURNAL_DIR, `${S.kstDate(new Date())}-analysis-saturday-00-00.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const outcomes = () => journal().filter((j) => j.kind === 'outcome').map((j) => [j.type, j.outcome, j.willRetry ?? null, j.viaRetry ?? null]);
const plans = () => { try { return JSON.parse(fs.readFileSync(RETRY, 'utf-8')).plans; } catch { return []; } };
/** 갈래 사이 — 계획, 타이머, 기록, 멈춤을 비운다. */
const reset = (sched) => {
  if (sched) sched.clearAllTimers('stop');
  fs.rmSync(RETRY, { force: true });
  fs.rmSync(JOURNAL_DIR, { recursive: true, force: true });
  fs.rmSync(WA_STATE, { recursive: true, force: true });
  fs.rmSync(process.env.ENGINE_STATE_FILE, { force: true });
};

// 설치된 Claude Code 실행 파일의 글(2.1.358)
const BILLING = "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)";
const LOGIN = 'Login expired · Please run /login';
const ERR = { costUsd: 0, sessionId: 'sE', subtype: 'success', isError: true, toolCalls: 0, writeToolCalls: 0 };
const ORIGIN = { slot: '2026-10-03', trigger: 'scheduled' };

// ── ① 결제 끝남 — 전송 탭이 하듯 구독 멈춤을 적고 오류 글로 끝난다 ──
{
  const h = harness([() => { recordAutoSubscriptionStop(BILLING); return { ...ERR, text: BILLING }; }]);
  const t0 = Date.now();
  await h.sched.runAnalysisGroup('saturday-00:00', ['kg-regression'], ORIGIN);
  eq('① 결제 끝남 — 기록은 한도, 재시도 예정', outcomes(), [['kg-regression', 'rate_limited', true, null]]);
  eq('① 결제 끝남 — 재시도 대기에 들어간다', plans().map((p) => p.queue.map((e) => e.type)), [['kg-regression']]);
  ok(`① 「실패」로 알리지 않는다 (받음 ${JSON.stringify(h.sent)})`, !h.sent.some((t) => t.includes('❌')));
  // ③ 구독 멈춤은 한 시간 뒤로 적히지만 그때는 풀리는 때가 아니다 — 곧 다시 본다(그때도 막혀 있으면 GPT 가 받거나 회복을 기다림)
  const due = plans()[0]?.due ?? 0;
  ok(`③ 다시 볼 때는 10분 안 (받음 ${Math.round((due - t0) / 60_000)}분 뒤)`, due > t0 && due - t0 <= 10 * 60_000);
  // ④ 도구를 안 돌린 회차는 새로
  eq('④ 도구를 안 돌린 회차는 이어받지 않는다', plans()[0]?.queue[0]?.sessionId ?? null, null);
  reset(h.sched);
}

// ── ② 로그인 거절 — 어디에도 안 적힌 채 오류 글만 ──
{
  const h = harness([{ ...ERR, text: LOGIN }]);
  await h.sched.runAnalysisGroup('saturday-00:00', ['kg-regression'], ORIGIN);
  eq('② 로그인 거절 — 기록은 한도, 재시도 예정', outcomes(), [['kg-regression', 'rate_limited', true, null]]);
  eq('② 로그인 거절 — 재시도 대기에 들어간다', plans().map((p) => p.queue.map((e) => e.type)), [['kg-regression']]);

  // ── ⑦ 재시도에서 또 막힘 — 거기서 끝난다 ──
  const plan = plans()[0];
  h.sched.clearAllTimers('stop');
  fs.rmSync(RETRY, { force: true });
  const h2 = harness([{ ...ERR, text: LOGIN }]);
  if (plan) await h2.sched.runAnalysisRetry(plan.schedule, plan.origin, plan.queue);
  eq('⑦ 재시도는 한 번 — Claude 를 한 번만 부른다', h2.spawns.length, plan ? 1 : 0);
  eq('⑦ 또 막히면 대기에 다시 안 넣는다', plans().length, 0);
  ok(`⑦ 끝내 못 낸 것은 알린다 (받음 ${JSON.stringify(h2.sent)})`, !plan || h2.sent.some((t) => t.includes('재시도 실패') && t.includes('kg-regression')));
  reset(h2.sched);
}

// ── ⑤ 보통 실패 — 지금대로 ──
{
  const h = harness([{ ...ERR, text: 'API Error: 500 Internal server error', subtype: 'error_during_execution' }]);
  await h.sched.runAnalysisGroup('saturday-00:00', ['kg-regression'], ORIGIN);
  eq('⑤ 보통 실패는 오류로 적는다', outcomes(), [['kg-regression', 'error', null, null]]);
  eq('⑤ 보통 실패는 재시도 대기에 안 넣는다', plans().length, 0);
  ok('⑤ 보통 실패는 「실패」로 알린다', h.sent.some((t) => t.includes('❌') && t.includes('kg-regression')));
  reset(h.sched);
}

// ── ⑥ 러너가 아닌 종 — 지금대로(폴백이 받는 길이 따로 있다) ──
{
  const h = harness([{ ...ERR, text: LOGIN }]);
  await h.sched.runAnalysisGroup('saturday-00:00', ['probe'], ORIGIN);
  eq('⑥ 러너가 아닌 종은 지금대로', [outcomes(), plans().length], [[['probe', 'error', null, null]], 0]);
  reset(h.sched);
}

// ── 판정 하나만 — 크레딧 키 오류와 다른 엔진의 실패는 막힘이 아니다 ──
if (typeof S.claudeBlockedFailure === 'function') {
  const f = S.claudeBlockedFailure;
  eq('판정 — 결제 끝남, 로그인 거절 셋, 로그인 기한 끝남', [
    f({ isError: true, text: BILLING }, false), f({ isError: true, text: LOGIN }, false),
    f({ isError: true, text: 'OAuth token revoked · Please run /login' }, false),
    f({ isError: true, text: 'Not logged in · Please run /login' }, false),
    f({ isError: true, text: 'Failed to authenticate: this login reached its time limit and cannot be renewed.' }, false),
  ], [true, true, true, true, true]);
  eq('판정 — 글을 몰라도 그 세션 뒤 Claude 가 막힘으로 적혔으면 막힘', f({ isError: true, text: '' }, true), true);
  eq('판정 — 보통 오류, 정상 답, 크레딧 키 회차, 다른 엔진', [
    f({ isError: true, text: 'API Error: 500' }, false),
    f({ isError: false, text: `보고서 — 「${LOGIN}」 글이 3번 나옴` }, true),
    f({ isError: true, text: LOGIN, fellBackTo: 'claude-api' }, true),
    f({ isError: true, text: LOGIN, servedBy: 'codex' }, true),
  ], [false, false, false, false]);
} else {
  fails.push('판정 함수 claudeBlockedFailure 가 없다');
}

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.error(`✗ 러너 종의 막힘 실패 — ${fails.length}건`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ 러너 종 — 결제 끝남과 로그인 거절로 끝난 첫 회차가 재시도 대기로, 보통 실패는 그대로, 재시도는 한 번');
}
setTimeout(() => process.exit(process.exitCode ?? 0), 50);
