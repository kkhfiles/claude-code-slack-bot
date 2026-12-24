/**
 * 분석 회차가 report-log 에 쓰는 길 — 5단계(쓰는 쪽 전환) 스탠리 몫.
 *
 *   npm run build
 *   npm run check:reportrun
 *
 * 무엇을 재나 — 계획 `report-log/docs/stage5-plan.md` 「쓰는 흐름」 의 스탠리 차례.
 *
 *   - 회차 열기 · 예정일(예약 발화 시각의 한국 날짜) · 재시도는 같은 회차 · 수동은 오늘
 *   - 프롬프트 자리 치환 · 남은 `{{` 면 세션을 안 띄움
 *   - 쓰기 범위(임시 파일 폴더) · 저장 시점 · 「썼나」 판정 · 저장 시점 · 산출물 없음이 정상인 종류 · 판정 필요 종류 · 러너 환경 · 월요일 보고 WEEK_INPUT · 처리 백엔드
 *   - 러너 미리 띄우기의 환경 변수 · `--date` · 주간 보고(그 주 첫 업무일)의 `{{WEEK_INPUT}}`
 *   - agy 위임 경로가 걷혔나
 *
 * **외부를 안 부른다** — report-log 명령은 가짜(`deps.reportLog`)로, 세션은 가짜
 * `spawnSession` 으로, 러너 기동은 인스턴스에서 갈아 끼운다. 상태 경로는 **모듈을
 * 읽기 전에** 임시 폴더로 돌린다 — 경로를 모듈이 읽힐 때 잡는 곳이 있어, 늦게 돌리면
 * 시험이 운영 상태 파일에 한 줄을 남긴다(앞서 실제로 그랬다).
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 크레딧 장부는 없는 파이썬으로 — 진짜 장부가 키를 주면(물길 workdays) Claude 막힘 문이 열려 시험이 그날 예산에 따라 갈린다(12/07)
process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'report-run-'));
const STATE = path.join(TMP, 'report-log-state');
process.env.REPORT_LOG_STATE = STATE;
process.env.REPORT_LOG_REPO = path.join(TMP, 'report-log-없는-클론');
process.env.WORK_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'wa-state');
// 폴백이 진짜 실행체를 부르지 않게 — 없는 이름이면 빈손으로 물러난다.
process.env.BOARD_NARROW_CODEX_BIN = 'codex-없는-이름-2026';
process.env.LADDER_PYTHON = 'python-없는-이름-2026';
// 엔진 상태 · 브리핑 자국 · 한도 재시도 계획 — 운영 파일을 읽으면 그날 막힘에 따라 1차를 안 띄우고, 쓰면 운영이 바뀐다.
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.BRIEFING_DELIVERED_FILE = path.join(TMP, 'briefing-delivered.json');
process.env.ANALYSIS_RETRY_FILE = path.join(TMP, 'analysis-retry.json');
fs.mkdirSync(path.join(STATE, 'tmp'), { recursive: true });

const require = createRequire(import.meta.url);

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };

/** 주석을 지운 소스 — 규칙을 설명하는 주석이 위반으로 걸리지 않게. */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const SRC = path.join(ROOT, 'src');
const schedSrc = stripComments(fs.readFileSync(path.join(SRC, 'assistant-scheduler.ts'), 'utf-8'));

const S = require('../dist/assistant-scheduler.js');
const { AssistantScheduler } = S;
const { errorCollector } = require('../dist/error-collector.js');
const wa = require('../dist/work-assistant.js');
const ladder = require('../dist/model-ladder.js');
// 폴백 둘을 시험 내내 빈손으로 — 시험이 엇나가 1차가 터져도 진짜 codex · 사다리를 띄우지 않게.
// (없는 실행체 이름이 두 번째 문이다.) 폴백을 재는 절만 잠깐 갈아 끼운다.
/** codex 한 차례를 가짜로 — 글을 돌려주는 함수를 `codexTurn` 결과 모양으로 감싼다(빈 글이면 실패). */
const codexSays = (fn) => async (prompt, opts) => {
  const text = await fn(prompt, opts);
  return { text: text || '', kind: text ? 'ok' : 'fail', steps: [], writeRan: false, ms: 0 };
};
const quietCodex = codexSays(async () => '');
const quietLadder = async () => null;
wa.codexTurn = quietCodex;
ladder.ladderText = quietLadder;

// ── 임시 레포 모양 — assistant/config.json + prompts ─────────────────
const REPO = path.join(TMP, 'repo');
const CFG = path.join(REPO, 'assistant');
const PROMPTS = path.join(CFG, 'prompts');
fs.mkdirSync(PROMPTS, { recursive: true });
const writeConfig = (extra = {}) => fs.writeFileSync(path.join(CFG, 'config.json'), JSON.stringify({
  briefing: { time: '08:00', enabled: false, excludeCalendars: [] },
  reminders: { enabled: false, beforeMinutes: 15, pollingIntervalMinutes: 5,
    workingHoursStart: '08:00', workingHoursEnd: '20:00' },
  analysis: {
    schedule: 'saturday-00:00',
    defaults: { allowedTools: ['Read', 'Write'], writablePaths: ['reports/', 'references/'], maxRetries: 1 },
    types: {
      probe: { enabled: true, model: 'sonnet', effort: 'low' },
      second: { enabled: true, model: 'sonnet', effort: 'low' },
      third: { enabled: true, model: 'sonnet', effort: 'low' },
      'kg-regression': { enabled: true, model: 'sonnet', effort: 'low' },
      ...extra,
    },
  },
}), 'utf-8');
writeConfig();
const writePrompt = (type, body) => fs.writeFileSync(path.join(PROMPTS, `analysis-${type}.md`), body, 'utf-8');
for (const t of ['probe', 'second', 'third', 'kg-regression', 'digest']) {
  writePrompt(t, `# ${t}\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n`);
}

const argOf = (args, flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

/**
 * 가짜 report-log — 부른 명령을 모으고 약속대로 답한다. `commit` 답은 차례로 줄 수 있다
 * (잠금 실패 → 성공 같은 순서). 회차 번호는 부를 때마다 새로 짓는다.
 */
let fakeSeq = 0;
function fakeReportLog(o = {}) {
  const calls = [];
  let n = 0;
  // 임시 파일 이름은 가짜마다 다르게 — 회차 번호가 같아도(r1) 앞 시험이 남긴 파일을 이번 성과로
  // 읽지 않게(진짜 report-log 는 번호에 무작위 꼬리가 붙는다).
  const tag = `f${++fakeSeq}`;
  const commits = [...(o.commits ?? [])];
  const fn = async (script, args) => {
    calls.push([script, ...args]);
    const cmd = args[0];
    if (cmd === 'open') {
      if (o.openError) return { error: o.openError };
      n += 1;
      const type = argOf(args, '--type');
      const slot = argOf(args, '--slot');
      const runId = `${slot}-${type}-r${n}`;
      return { run_id: runId, out: path.join(STATE, 'tmp', `${tag}-${runId}.md`), type, slot };
    }
    if (cmd === 'commit') {
      if (commits.length) return commits.shift();
      return { run_id: argOf(args, '--run'), id: 'x/y', status: args.includes('--partial') ? 'partial' : 'complete' };
    }
    if (cmd === 'prompt-context') return o.context ?? { prev: null, avoid: [] };
    if (cmd === 'week-input') return o.week ?? [];
    return { error: `가짜 report-log 가 모르는 명령: ${cmd}` };
  };
  const of = (cmd) => calls.filter((c) => c[1] === cmd);
  return { fn, calls, of };
}

/** 회차마다 다른 결과를 주는 가짜 세션 · 가짜 report-log 를 꽂은 스케줄러. */
function harness({ results = [], rl = fakeReportLog(), onSpawn } = {}) {
  const spawns = [];
  const sent = [];
  const launches = [];
  const sched = new AssistantScheduler(
    async (text) => { sent.push(text); },
    async (prompt, opts) => {
      spawns.push({ prompt, opts });
      if (onSpawn) onSpawn(spawns.length, prompt, opts);
      const r = results.shift();
      if (!r) throw new Error('예상보다 많이 불렀다');
      return typeof r === 'function' ? r(prompt, opts) : { ...r };
    },
    CFG,
    undefined,
    { reportLog: rl.fn },
  );
  sched.loadConfig();
  sched.recordSessionCost = () => {};            // 비용 원장(실파일)에 안 남긴다
  sched.launchPipelineRunner = async (...a) => { launches.push(a); };  // 진짜 러너를 안 띄운다
  // 뒤쪽 타입을 폴백이 받을 수 있나 — 기본은 「못 받음」(codex 도 막힘 · 한도 조회를 실제로 안 부른다).
  sched.analysisFallbackOpen = async () => false;
  const news = [];   // DM 없이 로그에만 남는 소식
  sched.quietNews = (t) => { news.push(t); };
  return { sched, spawns, sent, news, launches, rl };
}

const WORKED = { text: '보고서를 썼다', costUsd: 0.01, sessionId: 's1', subtype: 'success', isError: false, toolCalls: 4 };

/** 프롬프트에 박힌 회차 임시 파일 경로(`{{REPORT_OUT}}` 자리) — 가짜 세션이 거기에 쓴다. */
const outIn = (prompt) => {
  const tmp = path.join(STATE, 'tmp').replace(/\\/g, '/');
  const m = new RegExp(`${tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^\\s]+?\\.md`).exec(prompt || '');
  return m ? m[0] : null;
};
/** 가짜 세션 — 받은 프롬프트의 임시 파일에 `body` 를 쓰고 `result` 를 돌려준다. */
const writes = (body, result = WORKED) => (prompt) => {
  const out = outIn(prompt);
  if (!out) throw new Error('프롬프트에 임시 파일 경로가 없다');
  fs.writeFileSync(out, body, 'utf-8');
  return { ...result };
};

const JOURNAL_DIR = path.join(REPO, 'reports', 'pipeline-runs');
/** 이 스케줄의 시도 기록(저널) 줄 — 회차 번호가 실렸는지 본다. */
function journal(schedule = 'saturday-00:00') {
  const slug = schedule.replace(/[^A-Za-z0-9]+/g, '-');
  const file = path.join(JOURNAL_DIR, `${S.kstDate(new Date())}-analysis-${slug}.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const resetJournal = () => fs.rmSync(JOURNAL_DIR, { recursive: true, force: true });
const opensOf = (rl) => rl.of('open').map((c) => [argOf(c, '--type'), argOf(c, '--slot'), argOf(c, '--trigger')]);

// ── S1 회차 열기 · 예정일 · 시작 방식 ─────────────────────────────────
{
  // 예정일 = 한국 날짜. 자정(한국)을 넘는 순간 날짜가 바뀐다.
  eq('한국 자정 직전은 그날', S.kstDate(new Date('2026-10-02T14:59:59Z')), '2026-10-02');
  eq('한국 자정이면 다음 날', S.kstDate(new Date('2026-10-02T15:00:00Z')), '2026-10-03');
  eq('날짜 옮기기 — 7일 전', S.shiftDate('2026-10-03', -7), '2026-09-26');
  eq('날짜 옮기기 — 달 넘김', S.shiftDate('2026-03-01', -1), '2026-02-28');
}
{
  // 예약 그룹의 예정일은 **예약 발화 시각(nextFire)의 한국 날짜** — 실제로 돈 시각이 아니다.
  // 어제 23:59:30(한국)으로 잡힌 회차가 오늘 돌아도 예정일은 어제다.
  const today = S.kstDate(new Date());
  const lateFire = new Date(Date.parse(`${today}T00:00:00+09:00`) - 30_000);
  const { sched } = harness();
  let calls = 0;
  sched.getNextAnalysisTime = () => (calls++ === 0 ? lateFire : new Date(Date.now() + 86_400_000));
  const got = [];
  sched.runAnalysisGroup = async (schedule, types, origin) => { got.push(origin); };
  sched.scheduleAnalysisGroup('saturday-00:00', ['probe']);
  await new Promise((r) => setTimeout(r, 50));
  sched.stop();
  eq('예약 그룹은 nextFire 의 한국 날짜 · scheduled 로 돈다', got, [{ slot: S.kstDate(lateFire), trigger: 'scheduled' }]);
  ok('(전제) 늦게 깬 회차라 오늘 날짜와 다르다', S.kstDate(lateFire) !== today);
}
{
  // 그룹 — 첫 시도 전에 연다 · 타임아웃 재시도는 같은 회차를 쓴다.
  resetJournal();
  const order = [];
  const rl = fakeReportLog();
  const fn = rl.fn;
  rl.fn = async (script, args) => { if (args[0] === 'open') order.push(`open:${argOf(args, '--type')}`); return fn(script, args); };
  const { sched, spawns } = harness({
    rl,
    results: [{ ...WORKED, subtype: 'error_timeout' }, WORKED, WORKED],
    onSpawn: () => order.push('spawn'),
  });
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'second'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('세션 셋(타임아웃 재시도 포함)', spawns.length, 3);
  eq('회차는 종류마다 한 번 — 재시도가 새로 안 연다',
    opensOf(rl), [['probe', '2026-10-03', 'scheduled'], ['second', '2026-10-03', 'scheduled']]);
  eq('여는 것이 첫 시도보다 먼저', order, ['open:probe', 'spawn', 'spawn', 'open:second', 'spawn']);
  const j = journal();
  eq('계획 줄에 예정일 · 시작 방식', j.filter((r) => r.kind === 'plan').map((r) => [r.slot, r.trigger]), [['2026-10-03', 'scheduled']]);
  eq('결과 줄에 회차 번호', j.filter((r) => r.kind === 'outcome').map((r) => [r.type, r.runId]),
    [['probe', '2026-10-03-probe-r1'], ['second', '2026-10-03-second-r2']]);
}
{
  // 한도 → 재시도 큐가 회차를 들고 간다 · 못 돈 뒤쪽 종류도 회차를 연다 · 재시도는 새로 안 연다.
  resetJournal();
  const rl = fakeReportLog();
  const LIMITED = { ...WORKED, sessionId: 'sL', rateLimited: true, rateLimitResetsAt: Math.floor(Date.now() / 1000) + 600 };
  const { sched, spawns } = harness({ rl, results: [WORKED, LIMITED, WORKED, WORKED] });
  let captured = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue, when) => { captured = { schedule, origin, queue, when }; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'third'], { slot: '2026-10-03', trigger: 'scheduled' });
  ok('재시도를 예약했다', !!captured);
  eq('큐 — 당사자는 세션 · 회차 · 뒤쪽은 회차만',
    captured && captured.queue.map((q) => [q.type, q.sessionId ?? null, q.run && q.run.runId]),
    [['second', 'sL', '2026-10-03-second-r2'], ['third', null, '2026-10-03-third-r3']]);
  eq('못 돈 뒤쪽 종류도 원래 예정일 · 시작 방식으로 연다', opensOf(rl).at(-1), ['third', '2026-10-03', 'scheduled']);
  const opensBefore = rl.of('open').length;
  // 재시도가 다른 날 돈다고 쳐도 — 같은 회차 · 같은 예정일.
  await sched.runAnalysisRetry(captured.schedule, captured.origin, captured.queue);
  eq('재시도는 회차를 새로 안 연다', rl.of('open').length, opensBefore);
  eq('당사자는 이어받는다', [spawns[2].prompt, spawns[2].opts.resumeSessionId], ['continue', 'sL']);
  eq('재시도 결과 줄도 원래 회차 번호',
    journal().filter((r) => r.viaRetry).map((r) => [r.type, r.runId]),
    [['second', '2026-10-03-second-r2'], ['third', '2026-10-03-third-r3']]);
}
{
  // 그 주 보고서를 모으는 종류 — 아래 세 절에서만 둔다(수동 그룹 시험이 기본 스케줄의 종류를 다 센다).
  writeConfig({ digest: { enabled: true, model: 'sonnet', effort: 'low', afterGroup: true } });
  // 2026-11-07 의 모양 — 쓰기를 한 뒤 한도에 걸린 종류가 있어도 codex 가 받을 수 있으면 그룹을 안 끊는다.
  // 뒤쪽 종류는 지금 돌고(실제로는 시작할 때 「Claude 막힘」을 보고 codex 로 간다), 당사자만 이어받기로
  // 남고, 그 주 보고서를 모으는 종류(afterGroup)는 당사자 재시도 뒤로 밀린다.
  resetJournal();
  const rl = fakeReportLog();
  const LIMITED = { ...WORKED, sessionId: 'sW', writeToolCalls: 7, rateLimited: true,
    rateLimitResetsAt: Math.floor(Date.now() / 1000) + 58 * 3600 };
  const { sched, spawns, sent } = harness({ rl, results: [WORKED, LIMITED, WORKED, WORKED, WORKED] });
  sched.analysisFallbackOpen = async () => true;
  let captured = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue, when) => { captured = { schedule, origin, queue, when }; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'third', 'digest'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('폴백이 받으면 — 셋째는 지금 돈다 · 모으는 종류는 안 돈다', spawns.length, 3);
  eq('큐 — 당사자(이어받기) 다음에 모으는 종류',
    captured && captured.queue.map((q) => [q.type, q.sessionId ?? null, q.run && q.run.runId]),
    [['second', 'sW', '2026-10-03-second-r2'], ['digest', null, '2026-10-03-digest-r4']]);
  eq('결과 줄 — 셋째는 완료 · 모으는 종류는 아직 없음',
    journal().filter((r) => r.kind === 'outcome').map((r) => [r.type, r.outcome]),
    [['probe', 'completed'], ['second', 'rate_limited'], ['third', 'completed']]);
  ok('완료 메시지에 미실행 줄이 없다', !sent.some((t) => t.includes('중단으로 미실행')));
  ok('완료 메시지가 기다리는 종류를 적는다', sent.some((t) => t.includes('⏸ 앞 종류 재시도 뒤에 실행: digest')));
  await sched.runAnalysisRetry(captured.schedule, captured.origin, captured.queue);
  eq('재시도 — 당사자 이어받기 다음에 모으는 종류를 새로',
    spawns.slice(3).map((s) => s.opts.resumeSessionId ?? null), ['sW', null]);
}
{
  // codex 도 막혔으면 예전 그대로 — 뒤쪽 종류(모으는 종류 포함)를 큐에 넣고 그룹을 끊는다(2026-08-22 보호).
  resetJournal();
  const rl = fakeReportLog();
  const LIMITED = { ...WORKED, sessionId: 'sW', writeToolCalls: 7, rateLimited: true };
  const { sched, spawns, sent } = harness({ rl, results: [LIMITED] });
  let captured = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => { captured = { queue }; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'third', 'digest'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('codex 도 막힘 — 첫 종류 뒤로 안 돈다', spawns.length, 1);
  eq('큐 — 당사자 · 뒤쪽 둘', captured && captured.queue.map((q) => q.type), ['probe', 'third', 'digest']);
  ok('완료 메시지가 미실행을 적는다', sent.some((t) => t.includes('중단으로 미실행: third, digest')));
}
{
  // 실제 연결 — 위 두 절은 「폴백이 받나」를 갈아 끼웠다. 여기서는 진짜 `analysisFallbackOpen` 과
  // `spawnOrFallback` 의 「Claude 막힘 → 1차 안 띄움 → codex」 길을 탄다(가짜는 codex 한 차례와 한도 조회뿐).
  // 둘째 종류가 쓰기 뒤 한도에 걸리는 순간 엔진 상태에 Claude 막힘이 적힌다(실제로는 전송 탭이 적는다).
  const { engineState } = require('../dist/engine-state.js');
  const { codexQuota } = require('../dist/codex-quota.js');
  const realFetch = codexQuota.fetch;
  const until = Math.floor(Date.now() / 1000) + 3600;
  const LIMITED = { ...WORKED, sessionId: 'sW', writeToolCalls: 7, rateLimited: true, rateLimitResetsAt: until };
  const reset = () => {
    engineState.clearBlocked('claude', 'usage');
    engineState.clearBlocked('codex', 'usage');
    codexQuota.forget();
  };
  /** 같은 모양을 한 번 돌린다 — `codexBlocked` 면 둘째에서 codex 막힘도 같이 적는다. */
  const run = async (codexBlocked) => {
    resetJournal();
    reset();
    codexQuota.fetch = async () => null;        // 한도 조회 실패 = 모름(막힘으로 안 침)
    const rl = fakeReportLog();
    const h = harness({ rl, results: [WORKED, LIMITED], onSpawn: (n) => {
      if (n !== 2) return;
      engineState.recordBlocked('claude', { kind: 'usage', until });
      if (codexBlocked) engineState.recordBlocked('codex', { kind: 'usage', until });
    } });
    delete h.sched.analysisFallbackOpen;        // 하네스가 꽂은 가짜를 걷어 진짜 함수로
    const asked = [];
    wa.codexTurn = codexSays(async (prompt) => {
      const out = outIn(prompt);
      asked.push(out);
      if (out) fs.writeFileSync(out, '# third\n본문\n', 'utf-8');
      return 'codex 가 보고서를 썼다';
    });
    let queue = null;
    h.sched.scheduleAnalysisRetry = (schedule, origin, q) => { queue = q; };
    try {
      await h.sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'third'], { slot: '2026-10-03', trigger: 'scheduled' });
    } finally {
      wa.codexTurn = quietCodex;
      codexQuota.fetch = realFetch;
      reset();
    }
    return { ...h, asked, queue };
  };

  const a = await run(false);
  eq('실제 — Claude 막힘이면 셋째는 1차 세션을 안 띄운다', a.spawns.length, 2);
  eq('실제 — 셋째는 codex 가 한 번 받는다', a.asked.length, 1);
  eq('실제 — 큐에는 쓰기 뒤 한도에 걸린 둘째만(이어받기)',
    a.queue && a.queue.map((q) => [q.type, q.sessionId ?? null]), [['second', 'sW']]);
  eq('실제 — 셋째 결과 줄은 완료',
    journal().filter((r) => r.kind === 'outcome').map((r) => [r.type, r.outcome]),
    [['probe', 'completed'], ['second', 'rate_limited'], ['third', 'completed']]);

  const b = await run(true);
  eq('실제 — codex 도 막혔으면 셋째를 안 돌린다(세션 · codex 둘 다)', [b.spawns.length, b.asked.length], [2, 0]);
  eq('실제 — codex 도 막혔으면 뒤쪽을 큐에 넣는다', b.queue && b.queue.map((q) => q.type), ['second', 'third']);
}
{
  // 앞에서 밀린 것이 없으면 모으는 종류도 그냥 돈다.
  const rl = fakeReportLog();
  const { sched, spawns } = harness({ rl, results: [WORKED, WORKED] });
  let scheduled = false;
  sched.scheduleAnalysisRetry = () => { scheduled = true; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'digest'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('밀린 것 없음 — 둘 다 돈다 · 재시도 없음', [spawns.length, scheduled], [2, false]);
  writeConfig();
}
{
  // 원래 회차를 못 연 칸 — 재시도에서 처음 열 때만 `retry` · 예정일은 원래 것.
  const rl = fakeReportLog();
  const { sched } = harness({ rl, results: [WORKED] });
  await sched.runAnalysisRetry('saturday-00:00', { slot: '2026-10-03', trigger: 'scheduled' }, [{ type: 'probe', run: null }]);
  eq('회차 없는 칸은 retry 로 연다', opensOf(rl), [['probe', '2026-10-03', 'retry']]);
}
{
  // 수동 — 단일 · 그룹 모두 manual · 오늘(한국 날짜).
  const today = S.kstDate(new Date());
  const rl = fakeReportLog();
  const { sched } = harness({ rl, results: [WORKED] });
  await sched.runAnalysisManual('probe');
  eq('-analyze <종류> 는 manual · 오늘', opensOf(rl), [['probe', today, 'manual']]);

  const rl2 = fakeReportLog();
  const { sched: g } = harness({ rl: rl2, results: [WORKED, WORKED, WORKED, WORKED] });
  await g.runAnalysisManual();
  eq('-analyze(그룹)도 manual · 오늘', [...new Set(opensOf(rl2).map((o) => `${o[1]} ${o[2]}`))], [`${today} manual`]);
  eq('그룹 수동은 기본 스케줄의 종류마다 연다', opensOf(rl2).map((o) => o[0]).sort(),
    ['kg-regression', 'probe', 'second', 'third']);
}

// ── S2 프롬프트 자리 치환 · 남은 `{{` 거부 ────────────────────────────
{
  const f = S.fillPrompt('A {{SLOT}} B {{REPORT_OUT}}', { SLOT: '2026-10-03', REPORT_OUT: 'C:/x/y.md' });
  eq('아는 자리는 다 채운다', f, { text: 'A 2026-10-03 B C:/x/y.md', left: [] });
  eq('값이 없는 자리는 남김으로 센다', S.fillPrompt('{{SLOT}} {{FOO}}', { SLOT: 'd' }).left, ['{{FOO}}']);
  eq('이름 모양이 아닌 {{ 도 남김', S.fillPrompt('x {{ foo }} y', {}).left, ['{{ foo }}']);
  const v = S.fillPrompt('{{PREV_REPORT}}', { PREV_REPORT: '본문에 {{SLOT}} 과 {{ 가 있다' });
  eq('넣은 값 안의 {{ 는 세지 않고 다시 바꾸지도 않는다', v, { text: '본문에 {{SLOT}} 과 {{ 가 있다', left: [] });
  eq('$ 가 든 값도 그대로', S.fillPrompt('{{SLOT}}', { SLOT: '$& $1' }).text, '$& $1');
  eq('경로는 / 로', S.slashPath('C:\\Users\\a\\.report-log\\tmp\\r.md'), 'C:/Users/a/.report-log/tmp/r.md');

  ok('직전 보고서 없음', S.renderPrevReport(null).includes('직전 보고서 없음'));
  const prev = S.renderPrevReport({ id: 'cli-usage/2026-09-26', slot: '2026-09-26', status: 'complete', title: 'CLI 사용 분석', body: '# 본문\n내용' });
  ok(`직전 보고서 머리 · 본문 — 받음 ${prev}`, prev.includes('cli-usage/2026-09-26') && prev.includes('complete')
    && prev.includes('CLI 사용 분석') && prev.includes('# 본문\n내용'));
  const long = S.renderPrevReport({ id: 'a/b', slot: 's', status: 'complete', body: 'x'.repeat(13_000) });
  ok('긴 본문은 상한에서 자른다', long.length < 12_400 && long.includes('1000자 생략'));
  eq('피할 권고 없음', S.renderAvoidList([]), '(피할 권고 없음)');
  eq('피할 권고 목록', S.renderAvoidList([{ id: 'a-20260926-01', title: '훅 추가', state: 'rejected' },
    { id: 'a-20260926-02', title: '정리', state: 'held' }]), '- a-20260926-01 · 거절 · 훅 추가\n- a-20260926-02 · 보류 · 정리');
  const wk = S.renderWeekInput([{ type: 'cli-usage', slot: '2026-09-26', status: 'complete', title: 'CLI', actions: '## 권장 액션\n- [ ] 하나' }]);
  ok(`그 주 판 목록 — 받음 ${wk}`, wk.includes('cli-usage · 2026-09-26 · complete — CLI') && wk.includes('- [ ] 하나'));
  eq('그 주 판 없음', S.renderWeekInput([]), '(이 기간에 저장된 판 없음)');
  ok('모르는 모양은 JSON 그대로', S.renderWeekInput({ odd: 1 }).includes('"odd": 1'));
}
{
  // 다섯 자리를 다 쓰는 틀 — 값이 본문에 들어가고 남은 `{{` 가 없다.
  writePrompt('probe', '# probe\n\n출력 {{REPORT_OUT}} · 예정일 {{SLOT}}\n\n## 직전\n{{PREV_REPORT}}\n\n## 피할 것\n{{AVOID_LIST}}\n\n## 그 주\n{{WEEK_INPUT}}\n');
  const rl = fakeReportLog({
    context: { prev: { id: 'probe/2026-09-26', slot: '2026-09-26', status: 'complete', title: '지난주', body: '지난주 본문 {{SLOT}}' },
      avoid: [{ id: 'a-20260926-01', title: '훅 추가', state: 'rejected' }] },
    week: [{ type: 'second', slot: '2026-10-03', status: 'complete', title: '둘째', actions: '- [ ] 권고' }],
  });
  const { sched, spawns } = harness({ rl, results: [WORKED] });
  const run = { runId: 'r-probe', out: path.join(STATE, 'tmp', 'r-probe.md'), type: 'probe', slot: '2026-10-03' };
  await sched.runSingleAnalysis('probe', undefined, false, { slot: '2026-10-03', run });
  const p = spawns[0]?.prompt ?? '';
  ok('출력 자리 = 회차 임시 파일(/ 경로)', p.includes(`출력 ${S.slashPath(run.out)}`));
  ok('예정일 자리', p.includes('예정일 2026-10-03'));
  ok('직전 보고서 본문이 들어간다', p.includes('지난주 본문 {{SLOT}}'));
  ok('피할 권고가 들어간다', p.includes('a-20260926-01 · 거절 · 훅 추가'));
  ok('그 주 판 목록이 들어간다', p.includes('second · 2026-10-03 · complete — 둘째') && p.includes('- [ ] 권고'));
  ok('틀의 자리는 남지 않는다', !/\{\{(REPORT_OUT|SLOT|PREV_REPORT|AVOID_LIST|WEEK_INPUT)\}\}/.test(p.replace('지난주 본문 {{SLOT}}', '')));
  eq('prompt-context 는 종류 · 예정일 앞으로 묻는다', rl.of('prompt-context').map((c) => [argOf(c, '--type'), argOf(c, '--before')]), [['probe', '2026-10-03']]);
  // report-log 의 week-input 실제 모양(목록 · recommended_actions)도 그린다
  const real = S.renderWeekInput([{ id: 'cli-usage/2026-10-03', type: 'cli-usage', slot: '2026-10-03', status: 'complete', title: 'CLI', recommended_actions: '- [ ] 실제 모양' }]);
  ok('week-input 실제 모양(recommended_actions)', real.includes('- [ ] 실제 모양'));

  // S14 — 판 머리는 `##` · 끼워 넣은 「권장 액션」 절의 제목은 두 단계 내린다(머리와 같은 단계로 안 읽히게)
  const nested = S.renderWeekInput([{ type: 'kg-health', slot: '2026-10-03', status: 'complete', title: 'KG',
    recommended_actions: '### 즉시\n- [ ] 하나\n#### 이번 주\n- [ ] 둘\n##### 깊음\n```\n### 울타리 안\n```' }]);
  const lines = nested.split('\n');
  ok(`판 머리는 ## — 받음 ${lines[0]}`, lines[0] === '## kg-health · 2026-10-03 · complete — KG');
  ok('### 즉시 → ##### 즉시', lines.includes('##### 즉시') && !lines.includes('### 즉시'));
  ok('#### → ######', lines.includes('###### 이번 주'));
  ok('6단계 넘게는 안 내린다', lines.includes('###### 깊음'));
  ok('코드 울타리 안은 그대로', lines.includes('### 울타리 안'));
  ok('판 머리보다 얕은 제목이 안에 없다', !lines.slice(1).some((l) => /^#{1,2}\s/.test(l)));
  eq('제목 내리기 — 기본 두 단계', S.demoteHeadings('# a\n본문 #태그\n## b'), '### a\n본문 #태그\n#### b');
  eq('week-input 은 예정일 7일 전부터', rl.of('week-input').map((c) => argOf(c, '--since')), ['2026-09-26']);
  // 안 쓰는 자리는 안 묻는다
  writePrompt('second', '# second\n\n{{REPORT_OUT}} {{SLOT}}\n');
  const rl2 = fakeReportLog();
  const { sched: s2 } = harness({ rl: rl2, results: [WORKED] });
  await s2.runSingleAnalysis('second', undefined, false, { slot: '2026-10-03', run: { ...run, type: 'second' } });
  eq('틀에 없는 자리는 report-log 에 안 묻는다', rl2.calls.length, 0);
}
{
  // 다른 종류의 직전 보고서 — {{PREV_REPORT:<종류>}} (skill-review 가 session-efficiency 것을 본다)
  eq('이름 붙은 자리도 자리 모양', S.fillPrompt('{{PREV_REPORT:session-efficiency}}', { 'PREV_REPORT:session-efficiency': 'v' }), { text: 'v', left: [] });
  eq('이름 붙은 자리에 값이 없으면 남김', S.fillPrompt('{{PREV_REPORT:x-y}}', {}).left, ['{{PREV_REPORT:x-y}}']);
  writePrompt('second', '# second\n\n{{REPORT_OUT}} {{SLOT}}\n\n## 내 직전\n{{PREV_REPORT}}\n\n## 다른 종류 직전\n{{PREV_REPORT:session-efficiency}}\n\n## 내 것 또\n{{PREV_REPORT:second}}\n');
  const bodies = { second: '둘째 지난 본문', 'session-efficiency': '세션 효율 지난 본문 ' + 'y'.repeat(13_000) };
  const rl = fakeReportLog();
  const fn = rl.fn;
  rl.fn = async (script, args) => {
    if (args[0] === 'prompt-context') {
      rl.calls.push([script, ...args]);
      const t = argOf(args, '--type');
      return { prev: { id: `${t}/2026-09-26`, slot: '2026-09-26', status: 'complete', body: bodies[t] }, avoid: [] };
    }
    return fn(script, args);
  };
  const { sched, spawns } = harness({ rl, results: [WORKED] });
  let errN = null;
  try {
    await sched.runSingleAnalysis('second', undefined, false,
      { slot: '2026-10-03', run: { runId: 'r-n', out: path.join(STATE, 'tmp', 'r-n.md'), type: 'second', slot: '2026-10-03' } });
  } catch (e) { errN = e; }
  eq('이름 붙은 자리를 채워 세션을 띄운다(거부 없음)', errN && errN.message, null);
  const p = spawns[0]?.prompt ?? '';
  ok('다른 종류의 직전 보고서가 들어간다', p.includes('session-efficiency/2026-09-26') && p.includes('세션 효율 지난 본문'));
  ok('같은 상한으로 자른다', p.includes('자 생략') && p.length < 30_000);
  eq('종류마다 한 번씩만 묻는다', rl.of('prompt-context').map((c) => argOf(c, '--type')).sort(), ['second', 'session-efficiency']);
  eq('직전 = 제 종류는 예정일 앞 판 · 다른 종류는 같은 예정일까지',
    rl.of('prompt-context').map((c) => [argOf(c, '--type'), argOf(c, '--before')]).sort(),
    [['second', '2026-10-03'], ['session-efficiency', '2026-10-04']]);
  writePrompt('second', '# second\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');
}
{
  // 남은 `{{` → 세션을 안 띄움 · 오류
  writePrompt('third', '# third\n\n{{REPORT_OUT}} {{SLOT}} {{FOO}}\n');
  const { sched, spawns } = harness({ results: [WORKED] });
  const run = { runId: 'r3', out: path.join(STATE, 'tmp', 'r3.md'), type: 'third', slot: '2026-10-03' };
  let err = null;
  try { await sched.runSingleAnalysis('third', undefined, false, { slot: '2026-10-03', run }); } catch (e) { err = e; }
  eq('모르는 자리가 남으면 세션을 안 띄운다', spawns.length, 0);
  ok(`오류로 끝난다 — 받음 ${err && err.message}`, !!err && /\{\{FOO\}\}/.test(err.message));
  writePrompt('third', '# third\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');

  // 회차를 못 열면 출력 자리가 비어 → 세션을 안 띄움 · 그룹은 오류 결과로 적는다
  resetJournal();
  const rl = fakeReportLog({ openError: '잠금 없음 시험' });
  const g = harness({ rl, results: [WORKED, WORKED, WORKED] });
  await g.sched.runAnalysisGroup('saturday-00:00', ['third'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('회차를 못 열면 세션 0회', g.spawns.length, 0);
  eq('그룹은 오류 결과를 남긴다', journal().filter((r) => r.kind === 'outcome').map((r) => [r.type, r.outcome]), [['third', 'error']]);

  // prompt-context 가 실패하면 직전 보고서 자리가 비어 → 안 띄움
  writePrompt('third', '# third\n\n{{REPORT_OUT}} {{SLOT}}\n{{PREV_REPORT}}\n');
  const rl3 = fakeReportLog({ context: { error: 'rc 1 · 시험' } });
  const h3 = harness({ rl: rl3, results: [WORKED] });
  let err3 = null;
  try { await h3.sched.runSingleAnalysis('third', undefined, false, { slot: '2026-10-03', run }); } catch (e) { err3 = e; }
  ok('prompt-context 실패면 안 띄운다', h3.spawns.length === 0 && !!err3 && err3.message.includes('{{PREV_REPORT}}'));

  // 이어받는 회차는 채울 것이 없다 — 'continue' 한 낱말 · report-log 를 안 부른다
  const rl4 = fakeReportLog();
  const h4 = harness({ rl: rl4, results: [WORKED] });
  await h4.sched.runSingleAnalysis('third', 'resume-1', false, { slot: '2026-10-03', run });
  eq('이어받기는 continue 그대로', [h4.spawns[0]?.prompt, rl4.calls.length], ['continue', 0]);
  writePrompt('third', '# third\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');
}

// ── S3 쓰기 범위 — 임시 파일 폴더 ───────────────────────────────────
{
  const TMPDIR_RL = path.join(STATE, 'tmp');
  eq('옛 보고서 폴더만 빼고 임시 파일 폴더를 더한다',
    S.analysisWritable(['reports/', 'references/', 'reports/eval/', 'reports'], TMPDIR_RL),
    ['references/', 'reports/eval/', S.slashPath(TMPDIR_RL)]);

  const { sched, spawns } = harness({ results: [WORKED] });
  const run = { runId: 'r-s3', out: path.join(TMPDIR_RL, 'r-s3.md'), type: 'second', slot: '2026-10-03' };
  await sched.runSingleAnalysis('second', undefined, false, { slot: '2026-10-03', run });
  const o = spawns[0].opts;
  eq('Claude 추가 폴더 = 임시 파일 폴더', o.additionalDirectories, [TMPDIR_RL]);
  ok('Codex 쓰기 허용에 임시 파일 폴더', o.fallbackScope && o.fallbackScope.writable.includes(TMPDIR_RL));
  eq('Codex 작업 폴더는 그대로', o.fallbackScope && o.fallbackScope.cwd, REPO);
  ok(`시스템 문구의 쓰기 허용 = 설정(reports/ 뺌) + 임시 파일 폴더 — 받음 ${o.appendSystemPrompt.split('\n')[0]}`,
    o.appendSystemPrompt.startsWith(`CRITICAL: references/, ${S.slashPath(TMPDIR_RL)} 디렉토리에만`));
  ok('예약 실행 지시는 그대로 붙는다', o.appendSystemPrompt.includes('사람이 없는 예약 실행'));

  // 폴더가 아직 없으면 실행체에 안 넘긴다(넘기면 넘어진다) — 시스템 문구에는 남는다.
  const saved = process.env.REPORT_LOG_STATE;
  process.env.REPORT_LOG_STATE = path.join(TMP, 'tmp-없는-상태');
  try {
    const h = harness({ results: [WORKED] });
    await h.sched.runSingleAnalysis('second', undefined, false, { slot: '2026-10-03', run });
    eq('없는 폴더는 추가 폴더로 안 넘긴다', h.spawns[0].opts.additionalDirectories, []);
  } finally {
    process.env.REPORT_LOG_STATE = saved;
  }
}

// ── S5 「썼나」 판정 — 회차 임시 파일 ─────────────────────────────────
{
  const dir = path.join(STATE, 'tmp');
  const put = (name, body, ageMs = 0) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body, 'utf-8');
    if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(p, t, t); }
    return p;
  };
  const since = Date.now();
  ok('없는 파일은 안 냄', !S.reportProduced(path.join(dir, '없음.md'), since));
  ok('세션 시작 뒤 쓴 본문은 냄', S.reportProduced(put('p-a.md', '# 보고서\n본문\n'), since));
  ok('세션 시작 전 파일(앞 세션 · 앞 시도)은 안 냄', !S.reportProduced(put('p-b.md', '# 옛것\n본문\n', 3_600_000), since));
  ok('빈 파일은 안 냄', !S.reportProduced(put('p-c.md', '  \n'), since));
  ok('머리말만 있으면 안 냄', !S.reportProduced(put('p-d.md', '---\ntype: x\n---\n\n'), since));
  ok('대기 표식이 남은 기계본은 안 냄', !S.reportProduced(put('p-e.md', `# 기계본\n${S.PENDING_MARK}\n`), since));
  ok('자리표시자가 남은 본문은 안 냄', !S.reportProduced(put('p-f.md', '# kg-health\n_(filled in by analysis-kg-health prompt)_\n'), since));
}
{
  // 러너 종류 — 러너가 세션 도중 기계본을 썼는데(시각은 새것) 세션이 한도로 끊김 → 「안 냄」 · 이어받기.
  const LIM = { ...WORKED, sessionId: 'sK', rateLimited: true, rateLimitResetsAt: Math.floor(Date.now() / 1000) + 600 };
  const run = { runId: 'r-kgr', out: path.join(STATE, 'tmp', 'r-kgr.md'), type: 'kg-regression', slot: '2026-10-03' };
  const h = harness({ results: [writes(`# 기계본\n${S.PENDING_MARK}\n수치\n`, LIM)] });
  const r = await h.sched.runSingleAnalysis('kg-regression', undefined, false, { slot: '2026-10-03', run });
  eq('러너 종류 — 대기 표식이 남으면 한도 그대로(이어받음)', [r.rateLimited, r.produced], [true, false]);
  const h2 = harness({ results: [writes('# 판정본\n수치 · 판정\n', LIM)] });
  const r2 = await h2.sched.runSingleAnalysis('kg-regression', undefined, false, { slot: '2026-10-03', run });
  eq('대기 표식을 지운 판정본이면 백스톱이 완료로', [r2.rateLimited, r2.produced], [false, true]);
  // 회차가 없으면(못 엶) 낸 것이 없다
  const h3 = harness({ results: [WORKED] });
  writePrompt('second', '# second\n\n고정 문구 — 자리 없음\n');
  const r3 = await h3.sched.runSingleAnalysis('second', undefined, false, { slot: '2026-10-03', run: null });
  eq('회차가 없으면 produced=false', r3.produced, false);
  writePrompt('second', '# second\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');
}

// ── S4 저장 시점 · --partial · 이어받을 때 저장 안 함 · 잠금 재시도 ────────
const commitsOf = (rl) => rl.of('commit').map((c) => [argOf(c, '--run'), argOf(c, '--backend'), c.includes('--partial')]);
{
  const P = S.commitPlan;
  const n = { runner: false, empty: false, produced: true };
  eq('완료 + 냄 → 그대로', P('completed', n), { partial: false });
  eq('완료인데 이번 세션이 안 냄 → partial', P('completed', { ...n, produced: false }), { partial: true });
  eq('이어받을 예정 → 저장 안 함', P('resume', n), null);
  eq('손도 안 댐 → 저장 안 함', P('not-tried', n), null);
  eq('마지막 시도까지 실패 → partial', P('failed', { ...n, produced: false }), { partial: true });
  eq('되물음 · 빈 파일 → --partial 없이 저장(report-log 가 no-output)', P('no-output', { ...n, empty: true, produced: false }), { partial: false });
  eq('완료인데 빈 파일(변경 없음) → --partial 없이(no-output)', P('completed', { ...n, empty: true, produced: false }), { partial: false });
  eq('실패 · 빈 파일 → --partial 없이(no-output)', P('failed', { ...n, empty: true, produced: false }), { partial: false });
  eq('러너 종류 · 빈 임시 파일 → 저장 안 함(러너가 아직 씀)', P('failed', { runner: true, empty: true, produced: false }), null);
  eq('러너 종류 · 기계본 있음 → partial(report-log 가 machine 으로)', P('completed', { runner: true, empty: false, produced: false }), { partial: true });
  ok('빈 파일 판정 — 없는 파일', S.outIsEmpty(path.join(STATE, 'tmp', '없음.md')));
}
const LIMIT = (sid = 'sL') => ({ ...WORKED, sessionId: sid, rateLimited: true, rateLimitResetsAt: Math.floor(Date.now() / 1000) + 600 });
{
  // 완료 → --partial 없이 · 처리 백엔드
  const rl = fakeReportLog();
  const { sched } = harness({ rl, results: [writes('# probe\n본문\n')] });
  writePrompt('probe', '# probe\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');
  await sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('완료는 그대로 저장 · --backend claude', commitsOf(rl), [['2026-10-03-probe-r1', 'claude', false]]);
}
{
  // 한도로 이어받을 예정 → 당사자도 뒤쪽도 지금은 저장 안 함 → 재시도에서 저장.
  // (한도에 걸린 세션이 판정까지 된 본문을 남겼으면 백스톱이 완료로 친다 — 여기서는 안 남긴다.)
  const rl = fakeReportLog();
  let resumedOut = null;
  const { sched } = harness({
    rl,
    results: [
      LIMIT(),
      () => { fs.writeFileSync(resumedOut, '# probe 이어받아 끝\n', 'utf-8'); return { ...WORKED }; },
      writes('# second\n'),
    ],
  });
  let q = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => { q = { schedule, origin, queue }; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'second'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('이어받을 예정이면 저장 안 함', rl.of('commit').length, 0);
  resumedOut = q.queue[0].run.out;
  await sched.runAnalysisRetry(q.schedule, q.origin, q.queue);
  eq('재시도가 끝나면 같은 회차로 저장', commitsOf(rl),
    [['2026-10-03-probe-r1', 'claude', false], ['2026-10-03-second-r2', 'claude', false]]);
}
{
  // 재시도가 또 막히면 그 칸은 --partial · 손도 안 댄 칸은 남김.
  // 이어받은 세션이 반쪽을 남겼다고 친다(자리표시자 — 「냈다」 가 아니므로 백스톱이 완료로 안 바꾼다).
  const rl = fakeReportLog();
  let qOut = null;
  const { sched } = harness({ rl, results: [LIMIT(), () => {
    fs.writeFileSync(qOut, '# probe 반쪽\n_(filled in by 이어받은 세션)_\n', 'utf-8');
    return LIMIT('sL2');
  }] });
  let q = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => { q = { schedule, origin, queue }; };
  await sched.runAnalysisGroup('saturday-00:00', ['probe', 'second'], { slot: '2026-10-03', trigger: 'scheduled' });
  qOut = q.queue[0].run.out;
  await sched.runAnalysisRetry(q.schedule, q.origin, q.queue);
  eq('재시도도 막힘 → 당사자만 --partial · 미시도 칸은 저장 안 함', commitsOf(rl), [['2026-10-03-probe-r1', 'claude', true]]);
}
{
  // 데일리(재시도 안 잡음) 한도 → 마지막 시도 → 저장(반쪽이 있으면 --partial)
  writeConfig({ probe: { enabled: true, schedule: 'daily-12:00', model: 'sonnet', effort: 'low' } });
  const rl = fakeReportLog();
  const { sched } = harness({ rl, results: [writes('# 반쪽\n_(filled in by 끊긴 세션)_\n', LIMIT())] });
  let scheduled = false;
  sched.scheduleAnalysisRetry = () => { scheduled = true; };
  await sched.runAnalysisGroup('daily-12:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('재시도를 안 잡는 한도는 마지막 시도 → --partial', [scheduled, commitsOf(rl)], [false, [['2026-10-03-probe-r1', 'claude', true]]]);
  writeConfig();
}
{
  // 타임아웃 — 시도가 남으면 저장 안 하고 다시 · 마지막이면 --partial
  const rl = fakeReportLog();
  const TO = { ...WORKED, subtype: 'error_timeout' };
  const { sched, spawns } = harness({ rl, results: [writes('# 1차 반쪽\n', TO), writes('# 2차 반쪽\n', TO)] });
  await sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('타임아웃 두 번(maxRetries 1) → 한 번만 --partial 저장', [spawns.length, commitsOf(rl)], [2, [['2026-10-03-probe-r1', 'claude', true]]]);
}
{
  // 되물음 두 번(아무것도 안 씀) → 저장(빈 파일 → report-log 가 no-output)
  const rl = fakeReportLog();
  const ASK = { ...WORKED, toolCalls: 0, text: 'what would you like me to do?' };
  const { sched } = harness({ rl, results: [ASK, ASK] });
  await sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('되물음 → 저장한다(빈 파일이라 --partial 없이 · report-log 가 no-output)', commitsOf(rl), [['2026-10-03-probe-r1', 'claude', false]]);
}
{
  // 변경이 없으면 안 쓰는 것이 정상인 종류(mode: change-detection) — 빈 결과는 실패가 아니다.
  writeConfig({ probe: { enabled: true, model: 'sonnet', effort: 'low', mode: 'change-detection' } });
  // Claude 가 도구를 돌리고 아무것도 안 씀 → 완료 · --partial 없이(no-output)
  const rl = fakeReportLog();
  const h = harness({ rl, results: [WORKED] });
  await h.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('조용한 회차 → 세션 한 번 · --partial 없이 저장', [h.spawns.length, commitsOf(rl)], [1, [['2026-10-03-probe-r1', 'claude', false]]]);
  // 폴백(codex · 도구 0회로 돌아옴)이 빈손 → 되물음으로 안 침(다시 안 돌림) · --backend codex
  const prevCodex = wa.codexTurn;
  wa.codexTurn = codexSays(async () => '바뀐 것 없음');
  try {
    const rl2 = fakeReportLog();
    const FAIL0 = { ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 };
    const h2 = harness({ rl: rl2, results: [FAIL0] });
    await h2.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
    eq('폴백 빈손은 되물음 아님 · codex 로 저장', [h2.spawns.length, commitsOf(rl2)], [1, [['2026-10-03-probe-r1', 'codex', false]]]);
    eq('조용한 회차는 완료로 적는다', journal().filter((r) => r.kind === 'outcome').at(-1)?.outcome, 'completed');
  } finally {
    wa.codexTurn = prevCodex;
  }
  // 같은 종류라도 Claude 가 도구 0회로 끝나면 여전히 되물음 — 확인도 안 한 것이다
  const rl3 = fakeReportLog();
  const ASK = { ...WORKED, toolCalls: 0, text: 'what would you like me to do?' };
  const h3 = harness({ rl: rl3, results: [ASK, WORKED] });
  await h3.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('Claude 도구 0회는 그대로 다시 돌린다', h3.spawns.length, 2);
  writeConfig();
}

// ── S11 산출물 없음이 정상인 종류 — 설정 `noOutputOk: true` (옛 표기 mode: change-detection 도) ──
{
  eq('noOutputOk: true', S.noOutputOkType({ noOutputOk: true }), true);
  eq('옛 표기 mode: change-detection', S.noOutputOkType({ mode: 'change-detection' }), true);
  eq('표시 없음', S.noOutputOkType({}), false);
  eq('설정 없음', S.noOutputOkType(undefined), false);
  eq('참 글자는 안 받음(true 만)', S.noOutputOkType({ noOutputOk: 'true' }), false);

  const prevCodex = wa.codexTurn;
  wa.codexTurn = codexSays(async () => '조용한 날 — 쓸 것 없음');
  const FAIL0 = { ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 };
  try {
    // mode 없이 noOutputOk 만 — 폴백 빈손은 되물음 아님 · 완료 · --partial 없이(no-output)
    writeConfig({ probe: { enabled: true, model: 'sonnet', effort: 'low', noOutputOk: true } });
    resetJournal();
    const rl = fakeReportLog();
    const h = harness({ rl, results: [FAIL0] });
    await h.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
    eq('noOutputOk — 폴백 빈손은 다시 안 돌림 · codex 로 no-output 저장', [h.spawns.length, commitsOf(rl)], [1, [['2026-10-03-probe-r1', 'codex', false]]]);
    eq('noOutputOk — 완료로 적는다', journal().filter((r) => r.kind === 'outcome').map((r) => r.outcome), ['completed']);
    // 표시가 없는 종류는 같은 모양이 되물음 — 다시 돌린다(대조군)
    writeConfig();
    const rl2 = fakeReportLog();
    const h2 = harness({ rl: rl2, results: [FAIL0, FAIL0] });
    await h2.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
    eq('표시 없는 종류 — 폴백 빈손은 되물음으로 다시 돌림', h2.spawns.length, 2);
  } finally {
    wa.codexTurn = prevCodex;
    writeConfig();
  }
}

// ── 판정이 필요한 종류 두 모양 — 러너 기계본(대기 표식) · kg-health(자리표시자) ──────────
{
  writeConfig({ 'kg-health': { enabled: true, model: 'sonnet', effort: 'low' } });
  writePrompt('kg-health', '# kg-health\n\naudit 를 --out {{REPORT_OUT}} 로 돌리고 같은 파일을 고친다. 예정일 {{SLOT}}.\n');
  const AUDIT = '# KG health 2026-10-03\n\n수치 표\n\n## 해설\n_(filled in by analysis-kg-health prompt)_\n';
  // 세션이 audit 만 돌리고 정상 종료 → 「안 냄」 → --partial(report-log 가 partial)
  const rl = fakeReportLog();
  const h = harness({ rl, results: [writes(AUDIT)] });
  await h.sched.runAnalysisGroup('saturday-00:00', ['kg-health'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('kg-health — 자리표시자가 남으면 판정 전 → --partial', commitsOf(rl), [['2026-10-03-kg-health-r1', 'claude', true]]);
  // 한도로 끊겼는데 자리표시자만 있음 → 완료로 바꾸지 않고 이어받음(저장 안 함)
  const rl2 = fakeReportLog();
  const h2 = harness({ rl: rl2, results: [writes(AUDIT, LIMIT())] });
  let q = null;
  h2.sched.scheduleAnalysisRetry = (schedule, origin, queue) => { q = queue; };
  await h2.sched.runAnalysisGroup('saturday-00:00', ['kg-health'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('kg-health — 자리표시자만 남은 채 한도 → 이어받기 · 저장 안 함', [q && q.map((e) => e.type), rl2.of('commit').length], [['kg-health'], 0]);
  // 해설을 채웠으면 완료 → --partial 없이
  const rl3 = fakeReportLog();
  const h3 = harness({ rl: rl3, results: [writes('# KG health 2026-10-03\n\n수치 표\n\n## 해설\n판정 끝\n')] });
  await h3.sched.runAnalysisGroup('saturday-00:00', ['kg-health'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('kg-health — 해설을 채우면 그대로 저장', commitsOf(rl3), [['2026-10-03-kg-health-r1', 'claude', false]]);
  writeConfig();
}
{
  // 잠금 실패 → 한 번 더 · 그래도 실패면 그대로 둔다(정리 작업 몫)
  const LOCK = { error: '잠금을 120초 안에 못 얻음: …/lock' };
  const rl = fakeReportLog({ commits: [LOCK, { run_id: 'x', status: 'complete' }] });
  const { sched } = harness({ rl, results: [writes('# probe\n')] });
  await sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('잠금 실패면 한 번 더 부른다', rl.of('commit').length, 2);
  const rl2 = fakeReportLog({ commits: [LOCK, LOCK, LOCK] });
  const h2 = harness({ rl: rl2, results: [writes('# probe\n')] });
  await h2.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('두 번째도 잠금이면 거기서 멈춘다(세 번째 없음)', rl2.of('commit').length, 2);
  const rl3 = fakeReportLog({ commits: [{ error: 'downgrade — complete 를 낮추려 함' }] });
  const h3 = harness({ rl: rl3, results: [writes('# probe\n')] });
  await h3.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('잠금이 아닌 실패는 다시 안 부른다', rl3.of('commit').length, 1);
}
{
  // 러너 종류 — 임시 파일이 비었으면 저장 안 함(러너가 아직 씀) · 기계본만 있으면 --partial(→ machine)
  const rl = fakeReportLog();
  const h = harness({ rl, results: [{ ...WORKED, subtype: 'error_timeout' }, { ...WORKED, subtype: 'error_timeout' }] });
  await h.sched.runAnalysisGroup('saturday-00:00', ['kg-regression'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('러너 종류 · 빈 임시 파일 → 저장 안 함', rl.of('commit').length, 0);
  const rl2 = fakeReportLog();
  const h2 = harness({ rl: rl2, results: [writes(`# 기계본\n${S.PENDING_MARK}\n`)] });
  await h2.sched.runAnalysisGroup('saturday-00:00', ['kg-regression'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('러너 종류 · 판정 안 된 기계본 → --partial', commitsOf(rl2), [['2026-10-03-kg-regression-r1', 'claude', true]]);
}
{
  // 수동 단일 — 결과 메시지에 저장 상태
  const rl = fakeReportLog();
  const { sched } = harness({ rl, results: [writes('# probe\n본문\n')] });
  const msg = await sched.runAnalysisManual('probe');
  ok(`수동 결과 메시지에 저장 상태 — 받음 ${msg}`, msg.includes('저장 complete') && msg.includes('처리 claude'));
  eq('수동도 저장한다', rl.of('commit').length, 1);
}

// ── S7 러너 미리 띄우기 — 환경 변수 · --date ────────────────────────
{
  const run = { runId: 'r-ds', out: path.join(STATE, 'tmp', 'r-ds.md'), type: 'data-sync', slot: '2026-10-03' };
  const spec = { argv: ['-m', 'batch.kg_regression_weekly', '--detach'], cwdSub: 'mycelium' };
  const L = S.runnerLaunch(spec, REPO, { slot: '2026-10-03', run });
  eq('인자 — 원래 argv 뒤에 --date <예정일>', L.args, ['-X', 'utf8', '-m', 'batch.kg_regression_weekly', '--detach', '--date', '2026-10-03']);
  eq('폴더 — cwdSub', L.cwd, path.join(REPO, 'mycelium'));
  eq('환경 — 회차 넷(경로는 / 로)', [L.env.REPORT_RUN, L.env.REPORT_OUT, L.env.REPORT_SLOT, L.env.REPORT_TYPE],
    ['r-ds', S.slashPath(run.out), '2026-10-03', 'data-sync']);
  ok('환경의 REPORT_OUT 에 역슬래시 없음', !L.env.REPORT_OUT.includes('\\'));
  eq('환경 — 파이썬 설정은 그대로', [L.env.PYTHONDONTWRITEBYTECODE, L.env.PYTHONIOENCODING], ['1', 'utf-8']);
  // 회차가 없으면 REPORT_* 를 지운다 — 바깥 환경에 남은 값이 새지 않게(러너가 스스로 연다)
  process.env.REPORT_OUT = path.join(TMP, '바깥에-남은-값.md');
  try {
    const L2 = S.runnerLaunch(spec, REPO, { slot: '2026-10-03', run: null });
    eq('회차 없음 → REPORT_* 없음 · --date 는 있음', [L2.env.REPORT_OUT, L2.env.REPORT_RUN, L2.args.at(-1)], [undefined, undefined, '2026-10-03']);
  } finally {
    delete process.env.REPORT_OUT;
  }

  // 분석 한 번 — 러너를 회차 문맥으로 띄우고, 세션에도 회차를 알린다
  const h = harness({ results: [writes('# 판정본\n')] });
  const runK = { runId: 'r-kgr2', out: path.join(STATE, 'tmp', 'r-kgr2.md'), type: 'kg-regression', slot: '2026-10-03' };
  await h.sched.runSingleAnalysis('kg-regression', undefined, false, { slot: '2026-10-03', run: runK });
  eq('러너 종류는 회차 문맥으로 띄운다', h.launches.map(([t, sp, ctx]) => [t, sp.argv.at(-1), ctx.slot, ctx.run && ctx.run.runId]),
    [['kg-regression', '--detach', '2026-10-03', 'r-kgr2']]);
  const env = h.spawns[0].opts.env;
  eq('세션 환경에도 회차', [env.REPORT_RUN, env.REPORT_OUT, env.REPORT_SLOT, env.REPORT_TYPE],
    ['r-kgr2', S.slashPath(runK.out), '2026-10-03', 'kg-regression']);
  const h2 = harness({ results: [writes('# s\n')] });
  await h2.sched.runSingleAnalysis('second', undefined, false, { slot: '2026-10-03', run: { ...runK, type: 'second' } });
  eq('러너 없는 종류는 안 띄운다', h2.launches.length, 0);
}

// ── S8 주간 보고(그 주 첫 업무일) · weekly-digest 의 {{WEEK_INPUT}} ─────────────────
{
  const MONDAY = new Date('2026-10-05T03:00:00Z');   // 한국 10/5(월) 12:00 — UTC 로도 월요일
  const TUESDAY = new Date('2026-10-06T03:00:00Z');
  fs.writeFileSync(path.join(PROMPTS, 'monday-briefing-extra.md'), '## 지난주 판\n\n{{WEEK_INPUT}}\n', 'utf-8');
  const rl = fakeReportLog({ week: [{ type: 'cli-usage', slot: '2026-10-03', status: 'complete', title: 'CLI', actions: '- [ ] 권고 하나' }] });
  const { sched } = harness({ rl });
  const extra = await sched.mondayBriefingExtra(MONDAY);
  ok(`월요일 보고에 그 주 판이 들어간다 — 받음 ${extra}`, extra.includes('cli-usage · 2026-10-03 · complete — CLI') && extra.includes('- [ ] 권고 하나'));
  ok('월요일 보고에 {{WEEK_INPUT}} 가 안 남는다', !extra.includes('{{WEEK_INPUT}}'));
  eq('그 주 = 오늘(한국) 7일 전부터', rl.of('week-input').map((c) => argOf(c, '--since')), ['2026-09-28']);
  // {{COST_FILE}} — 비용 원장의 절대 경로(`/` 로). 상대 경로로 적으면 다른 폴더에서 도는 GPT 가 못 찾았다(2026-10-19)
  fs.writeFileSync(path.join(PROMPTS, 'monday-briefing-extra.md'), '{{WEEK_INPUT}}\n원장: {{COST_FILE}}\n', 'utf-8');
  const costWant = S.slashPath(path.resolve(process.env.ASSISTANT_COSTS_FILE || path.join(ROOT, '.assistant-costs.json')));
  const withCost = await harness({ rl: fakeReportLog({ week: [] }) }).sched.mondayBriefingExtra(MONDAY);
  eq('{{COST_FILE}} → 비용 원장 절대 경로', withCost.split('\n').find((l) => l.startsWith('원장: ')), `원장: ${costWant}`);
  ok(`비용 원장 경로는 절대 · 역슬래시 없음 — 받음 ${costWant}`, path.isAbsolute(costWant) && !costWant.includes('\\'));
  fs.writeFileSync(path.join(PROMPTS, 'monday-briefing-extra.md'), '## 지난주 판\n\n{{WEEK_INPUT}}\n', 'utf-8');

  // 그 주 첫 업무일 — 월요일이 쉬는 주는 처음 일하는 날에 붙인다(2026-10-05 대체공휴일 주에 빠졌다)
  // 쉬는 날은 시험이 정한다 — 운영 휴일 목록(config.json)에 기대지 않는다
  const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const offWith = (days) => (d) => ({ skip: d.getDay() === 0 || d.getDay() === 6 || days.includes(ymdOf(d)) });
  const at = (s) => new Date(`${s}T03:00:00Z`);   // 한국 12:00 — UTC 로도 같은 날
  const weekCase = async (label, today, off, wantSince) => {
    const rlW = fakeReportLog({ week: [] });
    const hw = harness({ rl: rlW });
    hw.sched.isNonWorkingDay = offWith(off);
    const got = await hw.sched.mondayBriefingExtra(at(today));
    eq(`${label} — 붙음`, got !== '', wantSince !== null);
    eq(`${label} — 판 목록 시작`, rlW.of('week-input').map((c) => argOf(c, '--since')), wantSince ? [wantSince] : []);
  };
  await weekCase('평범한 월요일', '2026-10-12', [], '2026-10-05');
  await weekCase('월요일이 일한 주의 화요일', '2026-10-13', [], null);
  await weekCase('쉬는 월요일 다음 화요일', '2026-10-06', ['2026-10-05'], '2026-09-28');
  await weekCase('월 · 화를 쉰 주의 수요일', '2026-10-07', ['2026-10-05', '2026-10-06'], '2026-09-28');
  await weekCase('월요일만 쉰 주의 수요일(화요일에 이미 붙음)', '2026-10-07', ['2026-10-05'], null);
  await weekCase('쉬는 월요일 그날 손으로 부른 브리핑', '2026-10-05', ['2026-10-05'], '2026-09-28');
  await weekCase('주말', '2026-10-10', [], null);
  await weekCase('월~금을 다 쉰 주의 토요일', '2026-10-10', ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'], null);
  // 이 시험의 화요일(10/6)은 월요일이 일한 주로 놓는다 — 실제 10/5 는 운영 휴일 목록에 있다
  const hT = harness({ rl: fakeReportLog({ week: [] }) });
  hT.sched.isNonWorkingDay = offWith([]);
  eq('월요일이 일한 주의 화요일은 빈 글자', await hT.sched.mondayBriefingExtra(TUESDAY), '');

  // 못 채우면 덧붙임 없이(빈 글자) · 오류를 남긴다 — 브리핑 본문은 그대로 나간다
  errorCollector.getAndClear();
  const rlErr = fakeReportLog({ week: { error: 'rc 1 · 시험' } });
  const h = harness({ rl: rlErr });
  eq('목록을 못 읽으면 덧붙임 없음', await h.sched.mondayBriefingExtra(MONDAY), '');
  ok('그 사실을 시스템 이슈로 남긴다', errorCollector.getAndClear().some((e) => e.message.includes('주간 보고를 못 채워')));
  fs.writeFileSync(path.join(PROMPTS, 'monday-briefing-extra.md'), '{{WEEK_INPUT}}\n{{MYSTERY}}\n', 'utf-8');
  eq('다른 자리가 남아도 덧붙임 없음', await sched.mondayBriefingExtra(MONDAY), '');
  ok('남은 자리도 시스템 이슈로', errorCollector.getAndClear().some((e) => e.message.includes('{{MYSTERY}}')));
  fs.writeFileSync(path.join(PROMPTS, 'monday-briefing-extra.md'), '## 지난주 판\n\n{{WEEK_INPUT}}\n', 'utf-8');
  const hb0 = harness({ rl: fakeReportLog({ week: { error: 'rc 1' } }), results: [{ ...WORKED, text: '☀️ 브리핑' }] });
  fs.writeFileSync(path.join(PROMPTS, 'morning-briefing.md'), '# 아침 브리핑 {excludeCalendars}\n', 'utf-8');
  hb0.sched.mondayBriefingExtra = async () => '';
  const br = await hb0.sched.executeBriefing();
  ok('덧붙임이 없어도 브리핑은 돈다', hb0.spawns.length === 1 && br.text.includes('☀️'));

  // 배선 — 브리핑이 이 글을 실제로 붙이는가
  fs.writeFileSync(path.join(PROMPTS, 'morning-briefing.md'), '# 아침 브리핑 {excludeCalendars}\n', 'utf-8');
  const hb = harness({ results: [{ ...WORKED, text: '☀️ 브리핑' }] });
  hb.sched.mondayBriefingExtra = async () => '## 월요일 덧붙임 표지';
  await hb.sched.executeBriefing();
  ok('브리핑 프롬프트에 월요일 덧붙임이 붙는다', (hb.spawns[0]?.prompt ?? '').includes('## 월요일 덧붙임 표지'));

  // weekly-digest — 분석 프롬프트의 {{WEEK_INPUT}} 은 예정일 7일 전부터
  writePrompt('third', '# weekly-digest\n\n{{REPORT_OUT}} {{SLOT}}\n\n{{WEEK_INPUT}}\n');
  const rlD = fakeReportLog({ week: [] });
  const hd = harness({ rl: rlD, results: [WORKED] });
  await hd.sched.runSingleAnalysis('third', undefined, false,
    { slot: '2026-10-03', run: { runId: 'r-d', out: path.join(STATE, 'tmp', 'r-d.md'), type: 'third', slot: '2026-10-03' } });
  eq('다이제스트 — week-input --since 예정일-7', rlD.of('week-input').map((c) => argOf(c, '--since')), ['2026-09-26']);
  ok('다이제스트 프롬프트에 빈 주 표시', (hd.spawns[0]?.prompt ?? '').includes('(이 기간에 저장된 판 없음)'));
  writePrompt('third', '# third\n\n보고서를 {{REPORT_OUT}} 에 쓴다. 예정일 {{SLOT}}.\n');
}

// ── S12 로컬 트리거 `?type=@group` — 기본 스케줄 그룹 수동 실행 ──────────
{
  writeConfig();
  const today = S.kstDate(new Date());
  const rl = fakeReportLog();
  const { sched, spawns } = harness({ rl, results: [WORKED, WORKED, WORKED, WORKED] });
  const msg = await sched.runAnalysisTrigger(S.TRIGGER_GROUP);
  eq('@group 은 기본 스케줄 그룹 — 종류마다 manual · 오늘',
    opensOf(rl).map((o) => o.join(' ')).sort(),
    ['kg-regression', 'probe', 'second', 'third'].map((t) => `${t} ${today} manual`));
  eq('@group — 세션 넷', spawns.length, 4);
  ok(`@group — 그룹 결과 메시지 · 받음 ${msg}`, msg.includes('분석 실행 완료'));
  eq('@group 표기', S.TRIGGER_GROUP, '@group');

  const rl2 = fakeReportLog();
  const h2 = harness({ rl: rl2, results: [writes('# probe\n')] });
  const one = await h2.sched.runAnalysisTrigger('probe');
  eq('그 밖은 그 종류 하나 · manual', opensOf(rl2), [['probe', today, 'manual']]);
  ok(`종류 하나 — 단일 결과 메시지 · 받음 ${one}`, one.includes('probe') && one.includes('처리 claude'));

  // 배선 — 로컬 서버 콜백이 이 입구를 부르는가(서버를 띄우면 칸반 주소 파일을 쓰므로 소스로 본다)
  const handler = stripComments(fs.readFileSync(path.join(SRC, 'slack-handler.ts'), 'utf-8'));
  const cb = handler.slice(handler.indexOf('setTriggerCallback('), handler.indexOf('setTriggerCallback(') + 400);
  ok('로컬 서버 트리거가 runAnalysisTrigger 를 부른다', cb.includes('scheduler.runAnalysisTrigger(type)'));
}

// ── S13 열린 채 남은 회차 정리 — 한 시간마다 sweep --older-than 6 ─────────
{
  // 한 차례 — 인자 · 결과 기록 · 실패해도 안 던짐
  const swept = { swept: [
    { run_id: 'a', id: 'cli-usage/2026-10-03', action: 'committed', status: 'partial', commit: 'c1' },
    { run_id: 'b', id: 'probe/2026-10-03', action: 'abandoned' },
    { run_id: 'c', id: 'kg-health/2026-10-03', action: 'error', error: 'git 실패 시험' },
  ], recent: 1, pushed: true };
  const rl = fakeReportLog();
  const fn = rl.fn;
  rl.fn = async (script, args) => (args[0] === 'sweep' ? (rl.calls.push([script, ...args]), swept) : fn(script, args));
  const { sched } = harness({ rl });
  errorCollector.getAndClear();
  const got = await sched.sweepReportRuns();
  eq('sweep 은 --older-than 6 으로 부른다', rl.of('sweep').map((c) => c.slice(1)), [['sweep', '--older-than', '6']]);
  eq('결과를 돌려준다', got && got.swept.length, 3);
  ok('항목 실패는 시스템 이슈로', errorCollector.getAndClear().some((e) => e.message.includes('kg-health/2026-10-03')));

  const rlErr = fakeReportLog();
  rlErr.fn = async () => ({ error: '잠금을 120초 안에 못 얻음', code: 'lock' });
  const h2 = harness({ rl: rlErr });
  let threw = null;
  try { await h2.sched.sweepReportRuns(); } catch (e) { threw = e; }
  ok('명령 실패에도 안 던진다', threw === null);
  ok('명령 실패는 시스템 이슈로', errorCollector.getAndClear().some((e) => e.message.includes('회차 정리(sweep) 실패')));
  const h3 = harness({ rl: { ...rlErr, fn: async () => { throw new Error('터짐 시험'); } } });
  let threw3 = null;
  try { await h3.sched.sweepReportRuns(); } catch (e) { threw3 = e; }
  ok('report-log 호출이 던져도 안 던진다', threw3 === null && errorCollector.getAndClear().some((e) => e.message.includes('터짐 시험')));

  // 타이머 — report-log 가 있으면 한 시간 간격으로 걸고, 터지면 sweep 한 차례
  const fakeClone = path.join(process.env.REPORT_LOG_REPO, 'tools');
  fs.mkdirSync(fakeClone, { recursive: true });
  fs.writeFileSync(path.join(fakeClone, 'flow.py'), '', 'utf-8');
  const realSetInterval = globalThis.setInterval;
  const armed = [];
  globalThis.setInterval = (cb, ms) => { armed.push({ cb, ms }); return { unref() {} }; };
  try {
    const h4 = harness({ rl: fakeReportLog() });
    let calls = 0;
    h4.sched.sweepReportRuns = async () => { calls += 1; return null; };
    h4.sched.startRunSweeper();
    eq('정리 타이머는 한 시간 간격', armed.map((a) => a.ms), [3_600_000]);
    armed[0]?.cb();
    eq('타이머가 터지면 sweep 한 차례', calls, 1);
  } finally {
    globalThis.setInterval = realSetInterval;
    fs.rmSync(fakeClone, { recursive: true, force: true });
  }
  // report-log 가 없으면 안 건다
  const armed2 = [];
  globalThis.setInterval = (cb, ms) => { armed2.push(ms); return { unref() {} }; };
  try {
    harness({ rl: fakeReportLog() }).sched.startRunSweeper();
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  eq('report-log 클론이 없으면 정리 타이머를 안 건다', armed2, []);
}

// ── S15 메시지 — 저장 결과를 같이 · 저장 실패면 ✅ 로 시작하지 않음 ──────────
{
  writeConfig();
  const RUN = { runId: 'r', out: 'x', type: 't', slot: '2026-10-03' };
  eq('저장됨', S.saveTag(RUN, { status: 'complete' }), '저장 complete');
  eq('저장 안 함 → sweep', S.saveTag(RUN, null, 'failed'), '저장 안 함 → sweep');
  eq('이어받을 예정', S.saveTag(RUN, null, 'resume'), '저장 보류 → 재시도');
  eq('저장 실패(코드)', S.saveTag(RUN, { error: '…', code: 'downgrade' }), '저장 실패(downgrade)');
  eq('회차 없음', S.saveTag(null, null), '회차 없음');

  // 수동 단일 — 저장이 거부되면 ✅ 가 아니고 사유를 적는다
  const DOWN = { error: 'cli-usage/2026-10-03 은 이미 complete — machine 로 낮추지 않음 · 덮으려면 --force', code: 'downgrade' };
  const rl = fakeReportLog({ commits: [DOWN] });
  const h = harness({ rl, results: [writes('# probe\n본문\n')] });
  const msg = await h.sched.runAnalysisManual('probe');
  ok(`저장 거부면 ✅ 로 시작하지 않는다 — 받음 ${msg}`, !msg.startsWith('✅'));
  ok('저장 실패와 사유가 보인다', msg.includes('저장 실패(downgrade)') && msg.includes('이미 complete'));
  // 러너 종류가 빈 임시 파일로 끝나면(저장 안 함) — ✅ 아님 · 정리 작업 몫
  const hr = harness({ rl: fakeReportLog(), results: [WORKED] });
  const msgR = await hr.sched.runAnalysisManual('kg-regression');
  ok(`저장 안 한 수동 실행도 ✅ 아님 — 받음 ${msgR}`, !msgR.startsWith('✅') && msgR.includes('저장 안 함 → sweep'));

  // 그룹 완료 메시지 — 종류마다 저장 결과(· Claude 가 아니면 처리 백엔드)
  const rlG = fakeReportLog({ commits: [{ run_id: 'p', id: 'probe/2026-10-03', status: 'complete' }, DOWN] });
  const TO = { ...WORKED, subtype: 'error_timeout' };
  const g = harness({ rl: rlG, results: [writes('# probe\n'), writes('# second\n'), TO, TO] });
  await g.sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'kg-regression'], { slot: '2026-10-03', trigger: 'scheduled' });
  const done = g.sent.find((t) => t.startsWith('📊')) ?? '';
  // 잘 저장된 것은 「저장 complete」를 안 붙인다(2026-11-30 「문구반영 — 매일까지」) — 문제인 저장만 보인다
  ok(`완료 줄에 잘 저장된 것은 이름만 — 받음 ${done}`, /완료: probe(, |\n|$)/.test(done) && !done.includes('저장 complete'));
  ok('완료 줄에 저장 실패', done.includes('second(저장 실패(downgrade))'));
  ok('타임아웃 줄에 저장 안 함 → sweep(러너 종류 · 빈 임시 파일)', done.includes('⏱️ 타임아웃: kg-regression(저장 안 함 → sweep)'));

  // 폴백이 받은 종류는 처리 백엔드도
  const prevCodex = wa.codexTurn;
  wa.codexTurn = codexSays(async (prompt) => { const o = outIn(prompt); if (o) fs.writeFileSync(o, '# codex\n', 'utf-8'); return '썼다'; });
  try {
    const gc = harness({ rl: fakeReportLog(), results: [{ ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 }] });
    await gc.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
    const line = gc.sent.find((t) => t.startsWith('📊')) ?? '';
    ok(`폴백이 받으면 처리 백엔드 — 받음 ${line}`, line.includes('probe(codex)'));
  } finally {
    wa.codexTurn = prevCodex;
  }

  // 재시도 완료 메시지도 같은 모양
  let qOut = null;
  const gr = harness({ rl: fakeReportLog(), results: [LIMIT(), () => { fs.writeFileSync(qOut, '# 이어받아 끝\n', 'utf-8'); return { ...WORKED }; }] });
  let q = null;
  gr.sched.scheduleAnalysisRetry = (schedule, origin, queue) => { q = { schedule, origin, queue }; };
  await gr.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  qOut = q.queue[0].run.out;
  await gr.sched.runAnalysisRetry(q.schedule, q.origin, q.queue);
  // 한도로 미룸과 재시도 끝남은 손대실 것이 없어 DM 없이 로그에만(work-assistant TSK-141.161)
  ok(`한도와 재시도 소식은 DM 으로 안 감 — ${gr.sent.join(' | ')}`, !gr.sent.some((t) => /재시도/.test(t)));
  const rline = gr.news.find((t) => t.startsWith('📊 재시도 완료')) ?? '';
  ok(`재시도 완료 줄에 저장 결과 — 받음 ${rline}`, rline.includes('probe(저장 complete)'));
}

// ── S6 처리 백엔드 — servedBy ───────────────────────────────────────
{
  // 1차가 해냄 → claude
  const { sched } = harness({ results: [WORKED] });
  const r = await sched.spawnOrFallback('시험', '아무 말', { workingDirectory: TMP });
  eq('1차가 해내면 servedBy=claude', r.servedBy, 'claude');

  // 1차가 도구 0회로 실패 → codex 가 받음 → codex
  const prevCodex = wa.codexTurn;
  // codex 가 보고서를 남겼다고 친다 — 안 남기면 도구 0회 재시도(되물음)가 Claude 로 다시 돈다.
  wa.codexTurn = codexSays(async (prompt) => {
    const out = outIn(prompt);
    if (out) fs.writeFileSync(out, '# codex 보고서\n', 'utf-8');
    return 'codex 가 썼다';
  });
  try {
    const { sched: s2 } = harness({ results: [{ ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 }] });
    const r2 = await s2.spawnOrFallback('시험', '아무 말', { workingDirectory: TMP });
    eq('폴백(codex)이 받으면 servedBy=codex', [r2.text, r2.servedBy], ['codex 가 썼다', 'codex']);

    // 수동 실행 결과 메시지에 처리한 백엔드
    const { sched: s3 } = harness({ results: [{ ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 }] });
    const msg = await s3.runAnalysisManual('probe');
    ok(`수동 실행 메시지에 「처리 codex」 — 받음 ${msg}`, msg.includes('처리 codex'));
  } finally {
    wa.codexTurn = prevCodex;
  }

  // 도구 없는 회차가 사다리의 agy 로 넘어가면 → agy
  const prevLadder = ladder.ladderText;
  ladder.ladderText = async () => ({ text: 'agy 가 답함', backend: 'agy', model: 'm' });
  try {
    const { sched: s4 } = harness({ results: [{ ...WORKED, text: '', isError: true, subtype: 'error', toolCalls: 0 }] });
    const r4 = await s4.spawnOrFallback('시험', '아무 말', { workingDirectory: TMP, tools: [] });
    eq('사다리의 agy 가 받으면 servedBy=agy', r4.servedBy, 'agy');
  } finally {
    ladder.ladderText = prevLadder;
  }

  const { sched: s5 } = harness({ results: [WORKED] });
  const msg5 = await s5.runAnalysisManual('probe');
  ok(`수동 실행 메시지에 「처리 claude」 — 받음 ${msg5}`, msg5.includes('처리 claude'));
}

// ── S16 결과 줄에도 예정일 · 시작 방식 — 계획 줄과 같은 이름(slot · trigger) ───────────
// 시도 기록 파일 이름은 쓰는 날의 날짜라, 날을 넘긴 재시도의 결과 줄은 다음 날 파일에 들어간다. 결과 줄에
// 예정일이 없어 완주 검사(M12)가 파일 날짜로 대신 읽었고, 원래 예정일 회차를 「기록 없음」으로 거짓 보고했다
// (2026-10-07 검토 K8). 결과 줄을 만드는 곳 모두 — 그룹 · 재시도 · 던짐 · 회차 못 엶 · 데일리 한도.
{
  writeConfig();
  resetJournal();
  const origin = { slot: '2026-10-03', trigger: 'scheduled' };
  const TO = { ...WORKED, subtype: 'error_timeout' };
  const ASK = { ...WORKED, toolCalls: 0, text: 'what would you like me to do?' };
  // 완료 · 타임아웃 · 되물음(no-output)
  const g1 = harness({ results: [writes('# probe\n본문\n'), TO, TO, ASK, ASK] });
  await g1.sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'third'], origin);
  // 한도(재시도 예약) → 재시도에서 완료 · 오류
  const g2 = harness({ results: [LIMIT()] });
  let q = null;
  g2.sched.scheduleAnalysisRetry = (schedule, o, queue) => { q = { schedule, o, queue }; };
  await g2.sched.runAnalysisGroup('saturday-00:00', ['probe', 'second'], origin);
  g2.sched.runSingleAnalysis = async (type) => {
    if (type === 'second') throw new Error('재시도 터짐 시험');
    return { rateLimited: false, timedOut: false, costUsd: 0 };
  };
  await g2.sched.runAnalysisRetry(q.schedule, q.o, q.queue);
  // 한도가 던져진 모양
  const g3 = harness();
  g3.sched.runSingleAnalysis = async () => { throw new Error('Claude usage limit reached'); };
  await g3.sched.runAnalysisGroup('saturday-00:00', ['probe'], origin);
  // 회차를 못 엶 → 오류
  const g4 = harness({ rl: fakeReportLog({ openError: '잠금 없음 시험' }) });
  await g4.sched.runAnalysisGroup('saturday-00:00', ['third'], origin);
  // 데일리 · 재시도 없는 한도 — 손으로 연 회차(manual)
  writeConfig({ probe: { enabled: true, schedule: 'daily-12:00', model: 'sonnet', effort: 'low' } });
  const daily = { slot: '2026-10-04', trigger: 'manual' };
  const g5 = harness({ results: [LIMIT()] });
  await g5.sched.runAnalysisGroup('daily-12:00', ['probe'], daily);
  writeConfig();

  const weekly = journal().filter((r) => r.kind === 'outcome');
  const dailyLines = journal('daily-12:00').filter((r) => r.kind === 'outcome');
  const shape = (r) => `${r.outcome}${r.viaRetry ? '(재시도)' : ''}${r.viaThrow ? '(던짐)' : ''}`;
  const made = new Set([...weekly, ...dailyLines].map(shape));
  const want = ['completed', 'timeout', 'no-output', 'rate_limited', 'error', 'completed(재시도)', 'error(재시도)', 'rate_limited(던짐)'];
  ok(`(전제) 결과 줄 모양을 고루 만들었다 — 만든 것 ${[...made].join(' · ')}`, want.every((k) => made.has(k)));
  eq('결과 줄마다 계획 줄과 같은 예정일 · 시작 방식',
    weekly.filter((r) => r.slot !== origin.slot || r.trigger !== origin.trigger).map((r) => `${r.type}:${shape(r)}`), []);
  eq('데일리 한도 결과 줄도 그 회차의 예정일 · 시작 방식(manual)',
    dailyLines.map((r) => [r.outcome, r.slot, r.trigger]), [['rate_limited', '2026-10-04', 'manual']]);
}

// ── S17 권고 등록 실패 — 저장은 됐는데 처리 제안이 안 생긴 것을 「시스템 이슈」로 ───────────
// report-log 는 complete 저장 뒤 권고를 따로 등록하고, 실패해도 저장은 그대로 둔다. 그 실패가 저장 결과
// 어디에도 안 보여 처리 제안이 조용히 안 생겼다(2026-10-07 검토 W3). 키 이름은 report-log 의 run 기록과
// 같은 `register_error` 로 본다 — 직접 저장 · 정리 작업(sweep) 결과 둘 다.
{
  writeConfig();
  errorCollector.getAndClear();
  const REG = { run_id: 'p', id: 'probe/2026-10-03', status: 'complete', commit: 'c1', register_error: '권고 절을 못 읽음 시험' };
  const g = harness({ rl: fakeReportLog({ commits: [REG] }), results: [writes('# probe\n본문\n')] });
  await g.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  const got = errorCollector.getAndClear().map((e) => e.message);
  ok(`권고 등록 실패는 시스템 이슈로 — 종류 · 예정일 · 사유 · 받음 ${JSON.stringify(got)}`,
    got.some((m) => m.includes('권고 등록') && m.includes('probe 2026-10-03') && m.includes('권고 절을 못 읽음 시험')));
  const ok2 = harness({ results: [writes('# probe\n본문\n')] });
  await ok2.sched.runAnalysisGroup('saturday-00:00', ['probe'], { slot: '2026-10-03', trigger: 'scheduled' });
  ok('등록까지 된 저장은 권고 등록 이슈 없음', !errorCollector.getAndClear().some((e) => e.message.includes('권고 등록')));

  const rl = fakeReportLog();
  rl.fn = async (script, args) => (args[0] === 'sweep'
    ? { swept: [{ run_id: 'a', id: 'cli-usage/2026-10-03', action: 'committed', status: 'complete', register_error: '정리 등록 실패 시험' }] }
    : { error: '시험 — 정리 말고는 안 부름' });
  await harness({ rl }).sched.sweepReportRuns();
  ok('정리 작업이 저장한 회차에 실려 와도 시스템 이슈로',
    errorCollector.getAndClear().some((e) => e.message.includes('cli-usage/2026-10-03') && e.message.includes('정리 등록 실패 시험')));
}

// ── S18 실패로 끝났는데 빈 임시 파일이라 no-output 으로 저장된 회차 — 정상 「산출물 없음」과 갈라 보인다 ──
// report-log 는 본문이 비면 --partial 이든 아니든 no-output 으로 닫는다. 그래서 한도(재시도 없음) · 던진 한도 ·
// 세션 오류로 끝난 회차가, 특히 산출물 없음이 정상인 종류(noOutputOk)에서 그룹 완료 메시지 · 「시스템 이슈」 ·
// 시도 기록 어디에도 실패로 안 보였다. 세션 오류는 「완료」로까지 적혔다(2026-10-07 검토 W4).
{
  const QUIET = { probe: { enabled: true, schedule: 'daily-00:00', model: 'sonnet', effort: 'low', noOutputOk: true } };
  const slot = { slot: '2026-10-03', trigger: 'scheduled' };
  const NOOUT = () => fakeReportLog({ commits: [{ run_id: 'r', id: 'probe/2026-10-03', status: 'no-output' }] });
  const SESSION_ERR = { ...WORKED, text: '', isError: true, subtype: 'error_during_execution', toolCalls: 5 };
  /** 데일리 그룹 한 번 — 완료 메시지 · 시스템 이슈 · 결과 줄을 돌려준다. */
  const once = async (results, tweak) => {
    writeConfig(QUIET);
    resetJournal();
    errorCollector.getAndClear();
    const h = harness({ rl: NOOUT(), results });
    if (tweak) tweak(h.sched);
    await h.sched.runAnalysisGroup('daily-00:00', ['probe'], slot);
    writeConfig();
    return {
      msg: h.sent.find((t) => t.startsWith('📊')) ?? '',
      issues: errorCollector.getAndClear().map((e) => e.message),
      outcomes: journal('daily-00:00').filter((r) => r.kind === 'outcome').map((r) => r.outcome),
    };
  };
  // 대조 — 조용한 날(도구를 돌리고 쓸 것이 없음)은 완료 · no-output · 시스템 이슈 없음.
  // 다 잘 된 데일리는 DM 을 안 보낸다(2026-11-30 실장 결정 「문구반영 — 매일까지」)
  const calm = await once([WORKED]);
  ok(`대조: 조용한 날은 동기화 소식 안 보냄 — 받음 ${calm.msg}`, calm.msg === '');
  ok('대조: 조용한 날은 시스템 이슈 없음', !calm.issues.some((m) => m.includes('분석 실패')));
  eq('대조: 조용한 날 결과 줄은 completed', calm.outcomes, ['completed']);

  for (const [label, results, tweak, why, outcome] of [
    ['한도(재시도 없음)', [LIMIT()], null, '한도 · 재시도 없음', 'rate_limited'],
    ['한도(던짐)', [], (s) => { s.runSingleAnalysis = async () => { throw new Error('Claude usage limit reached'); }; }, '한도(던짐)', 'rate_limited'],
    ['세션 오류(도구를 돌린 뒤)', [SESSION_ERR], null, '세션 오류 error_during_execution', 'error'],
    ['오류(던짐)', [], (s) => { s.runSingleAnalysis = async () => { throw new Error('터짐 시험'); }; }, '오류 — 터짐 시험', 'error'],
  ]) {
    const r = await once(results, tweak);
    ok(`${label} — 세나 말투 머리 · 받음 ${r.msg}`, r.msg.startsWith('📊 야간 동기화에서 확인하실 게 있어요\n'));
    ok(`${label} — 완료 줄에 안 들어간다 · 받음 ${r.msg}`, r.msg.includes('완료: (없음)'));
    ok(`${label} — ❌ 실패 줄에 까닭 · 저장 상태`, r.msg.includes(`❌ 실패: probe(${why} · 저장 no-output)`));
    ok(`${label} — 시스템 이슈에 종류 · 예정일 · 까닭 · 저장 상태 · 받음 ${JSON.stringify(r.issues)}`,
      r.issues.filter((m) => m.includes('분석 실패 (probe 2026-10-03)') && m.includes(why) && m.includes('저장 no-output')).length === 1);
    eq(`${label} — 결과 줄은 실패 모양`, r.outcomes, [outcome]);
  }

  // 재시도에서 실패한 것도 시스템 이슈로(재시도 완료 메시지에만 있던 것)
  writeConfig();
  resetJournal();
  errorCollector.getAndClear();
  const rr = harness({ rl: NOOUT(), results: [SESSION_ERR] });
  await rr.sched.runAnalysisRetry('saturday-00:00', slot, [{ type: 'probe', run: null }]);
  ok('재시도 실패 줄', (rr.sent.find((t) => t.startsWith('📊 재시도')) ?? '').includes('⚠️ 재시도 실패: probe'));
  const retryIssues = errorCollector.getAndClear().map((e) => e.message);
  ok(`재시도 실패는 시스템 이슈에 종류 · 예정일 · 결과 · 저장 상태 · 받음 ${JSON.stringify(retryIssues)}`,
    retryIssues.some((m) => m.includes('분석 재시도 실패 (probe 2026-10-03)') && m.includes('error') && m.includes('저장 no-output')));
  eq('재시도 세션 오류 결과 줄은 error', journal().filter((r) => r.viaRetry).map((r) => r.outcome), ['error']);

  // 수동 단일 — 세션 오류는 ✅ 가 아니다
  const m = harness({ rl: NOOUT(), results: [SESSION_ERR] });
  const said = await m.sched.runAnalysisManual('probe');
  ok(`수동 단일 세션 오류는 ❌ — 받음 ${said}`, said.startsWith('❌') && said.includes('error_during_execution'));
}

// ── S9 agy 위임 경로 — 걷혔나 ─────────────────────────────────────
{
  ok('src/agy-handler.ts 가 남아 있다 — 부르는 곳이 없는 폐기 모듈', !fs.existsSync(path.join(SRC, 'agy-handler.ts')));
  for (const name of fs.readdirSync(SRC).filter((f) => f.endsWith('.ts'))) {
    const text = stripComments(fs.readFileSync(path.join(SRC, name), 'utf-8'));
    for (const word of ['shouldUseAgy', 'runAgyAnalysis', 'ANALYSIS_AGY_TYPES', './agy-handler']) {
      ok(`${name}: ${word} 가 남아 있다 — agy 는 폴백으로만 쓴다`, !text.includes(word));
    }
  }
}

// ── S10 데일리 러너 끝 시각 — 분석 완료 로그 재료(12/08) ─────────────────
{
  const W = path.join(TMP, 'runner-span');
  const runs = path.join(W, 'reports', 'pipeline-runs');
  fs.mkdirSync(runs, { recursive: true });
  const daily = { argv: ['-m', 'mycelium.batch.daily_pipeline_run', '--cycle', 'midnight', '--detach'] };
  eq('데일리 러너가 아니면 null', S.dailyRunnerSpan({ argv: ['-m', 'batch.kg_regression_weekly', '--detach'] }, W, '2026-12-08'), null);
  eq('러너 없는 종류(undefined)는 null', S.dailyRunnerSpan(undefined, W, '2026-12-08'), null);
  eq('결과 파일이 없으면 null', S.dailyRunnerSpan(daily, W, '2026-12-08'), null);
  fs.writeFileSync(path.join(runs, '2026-12-08-midnight.json'),
    JSON.stringify({ status: 'complete', started_at: '2026-12-07T22:00:01', finished_at: '2026-12-07T23:15:23' }), 'utf-8');
  eq('현지 시각을 ISO(UTC) 로 — 상태 · 시작 · 끝', S.dailyRunnerSpan(daily, W, '2026-12-08'), {
    status: 'complete',
    startedAt: new Date('2026-12-07T22:00:01').toISOString(),
    finishedAt: new Date('2026-12-07T23:15:23').toISOString(),
  });
  fs.writeFileSync(path.join(runs, '2026-12-09-noon.json'), JSON.stringify({ status: 'running', started_at: '2026-12-09T12:00:00', finished_at: null }), 'utf-8');
  eq('진행 중이면 끝 시각 없음', S.dailyRunnerSpan({ argv: ['-m', 'mycelium.batch.daily_pipeline_run', '--cycle', 'noon'] }, W, '2026-12-09').finishedAt, undefined);
  fs.writeFileSync(path.join(runs, '2026-12-10-midnight.json'), '{깨짐', 'utf-8');
  eq('깨진 파일은 null(안 던짐)', S.dailyRunnerSpan(daily, W, '2026-12-10'), null);
}

{
  // 12/21 — 재시도 도중 러너 종이 한도에 걸려도 다른 엔진이 받는 종은 계속 돌고, 남은 러너 종은 다음 계획으로 넘어간다
  // (예전에는 break 로 남은 칸이 시도 없이 열린 채 남아 6시간 뒤 정리 작업이 abandoned 로 닫았다)
  resetJournal();
  const rl = fakeReportLog();
  const LIMITED = { ...WORKED, sessionId: 'sK', rateLimited: true };
  const { sched, spawns, sent } = harness({ rl, results: [LIMITED, WORKED] });
  let captured = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => { captured = { schedule, origin, queue }; };
  const run = (type, n) => ({ runId: `2026-12-19-${type}-${n}`, out: path.join(STATE, 'tmp', `c-${n}.md`), type, slot: '2026-12-19' });
  await sched.runAnalysisRetry('saturday-00:00', { slot: '2026-12-19', trigger: 'scheduled' }, [
    { type: 'kg-regression', run: run('kg-regression', 'a') },
    { type: 'probe', run: run('probe', 'b') },
    { type: 'kg-regression', run: run('kg-regression', 'c') },
  ]);
  eq('러너 종 한도 뒤 — 다른 엔진이 받는 종은 돈다', spawns.length, 2);
  eq('러너 종 한도 뒤 — 남은 러너 종은 회차를 든 채 다음 계획으로',
    captured && captured.queue.map((q) => [q.type, q.run && q.run.runId]), [['kg-regression', '2026-12-19-kg-regression-c']]);
  eq('넘긴 칸은 requeue 줄', journal().filter((r) => r.kind === 'requeue').map((r) => [r.type, r.why]), [['kg-regression', 'limit']]);
  ok('메시지가 넘긴 종을 적는다', sent.some((t) => t.includes('한도로 다음 재시도에 넘김: kg-regression')));
}
{
  // 러너가 아닌 종까지 한도 — 폴백도 막힌 것이라 남은 칸을 모두 넘긴다(시도하지 않음)
  resetJournal();
  const rl = fakeReportLog();
  const { sched, spawns } = harness({ rl, results: [{ ...WORKED, rateLimited: true }] });
  let captured = null;
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => { captured = { queue }; };
  await sched.runAnalysisRetry('saturday-00:00', { slot: '2026-12-19', trigger: 'scheduled' },
    [{ type: 'probe', run: null }, { type: 'second', run: null }, { type: 'kg-regression', run: null }]);
  eq('모두 막힘 — 첫 칸 뒤로 안 돈다', spawns.length, 1);
  eq('모두 막힘 — 남은 둘을 넘긴다', captured && captured.queue.map((q) => q.type), ['second', 'kg-regression']);
}
{
  // 기다리는 동안 정리 작업이 닫은 회차는 새로 연다(닫힌 회차에 쓰면 저장이 거절된다)
  resetJournal();
  const rl = fakeReportLog();
  const fn = rl.fn;
  rl.fn = async (script, args) => (args[0] === 'runs'
    ? [{ run_id: 'old-probe', status: 'abandoned' }, { run_id: 'live-second', status: 'open' }] : fn(script, args));
  const { sched } = harness({ rl, results: [WORKED, WORKED] });
  await sched.runAnalysisRetry('saturday-00:00', { slot: '2026-12-19', trigger: 'scheduled' }, [
    { type: 'probe', run: { runId: 'old-probe', out: path.join(STATE, 'tmp', 'old-probe.md'), type: 'probe', slot: '2026-12-19' } },
    { type: 'second', run: { runId: 'live-second', out: path.join(STATE, 'tmp', 'live-second.md'), type: 'second', slot: '2026-12-19' } },
  ]);
  eq('닫힌 회차만 retry 로 새로 연다', opensOf(rl), [['probe', '2026-12-19', 'retry']]);
}

{
  // 정기 그룹 — GPT 가 막혀도 크레딧 칸이 받으면 그룹을 안 끊는다(재시도 문 `retryHeld` 와 같은 기준, 12/21)
  resetJournal();
  const h = harness({ results: [{ ...WORKED, sessionId: 'sW', writeToolCalls: 7, rateLimited: true }, WORKED, WORKED] });
  h.sched.creditOpen = () => true;
  h.sched.scheduleAnalysisRetry = () => {};
  await h.sched.runAnalysisGroup('saturday-00:00', ['probe', 'second', 'third'], { slot: '2026-10-03', trigger: 'scheduled' });
  eq('크레딧이 받으면 뒤쪽 종류는 지금 돈다', h.spawns.length, 3);
}
{
  // 러너 종이 든 계획을 Claude 막힘에 돌리면 — 러너 종만 남겨 기다리고 나머지는 새 계획으로 지금(12/21, 12/19 8종이 58시간 묶임)
  // 러너 종 폴백을 끈 때(`RUNNER_FALLBACK=off`)의 동작 — 켜져 있으면 러너 종도 기다리지 않는다(아래 절)
  process.env.RUNNER_FALLBACK = 'off';
  process.env.ANALYSIS_RETRY_FILE = path.join(TMP, 'analysis-retry.json');
  const { sched } = harness({ results: [] });
  sched.retryHeld = async () => false;
  sched.claudeUnavailable = () => true;
  sched.armRetryPlan = () => {};
  const planned = [];
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => planned.push(queue.map((e) => e.type));
  sched.saveRetryPlans([{ id: 'p1', schedule: 'saturday-00:00', origin: { slot: '2026-12-19', trigger: 'scheduled' },
    queue: [{ type: 'probe', run: null }, { type: 'kg-regression', run: null }, { type: 'second', run: null }], due: Date.now() - 1 }]);
  eq('나눔 — 안 돌리고 기다림', await sched.runRetryPlanIfClear('p1', '시험'), false);
  eq('나눔 — 나머지는 새 계획으로', planned, [['probe', 'second']]);
  eq('나눔 — 기다리는 계획에는 러너 종만', sched.loadRetryPlans().map((p) => [p.id, p.queue.map((e) => e.type)]), [['p1', ['kg-regression']]]);
  sched.saveRetryPlans([]);
  delete process.env.ANALYSIS_RETRY_FILE;
  delete process.env.RUNNER_FALLBACK;
}
{
  // 러너폴백 「해설만넘김」(12/21) — 켜져 있으면 러너 종이 든 계획도 Claude 를 기다리지 않고 지금 돈다(나누지 않음)
  process.env.ANALYSIS_RETRY_FILE = path.join(TMP, 'analysis-retry.json');
  const { sched } = harness({ results: [] });
  sched.retryHeld = async () => false;
  sched.claudeUnavailable = () => true;
  sched.armRetryPlan = () => {};
  const planned = [];
  const ran = [];
  sched.scheduleAnalysisRetry = (schedule, origin, queue) => planned.push(queue.map((e) => e.type));
  sched.runAnalysisRetry = async (schedule, origin, queue) => { ran.push(queue.map((e) => e.type)); };
  sched.saveRetryPlans([{ id: 'p2', schedule: 'saturday-00:00', origin: { slot: '2026-12-19', trigger: 'scheduled' },
    queue: [{ type: 'probe', run: null }, { type: 'kg-regression', run: null }], due: Date.now() - 1 }]);
  await sched.runRetryPlanIfClear('p2', '시험');
  eq('해설만넘김 — 새 계획으로 안 나눔', planned, []);
  eq('해설만넘김 — 러너 종까지 한 계획으로 지금 돔', ran, [['probe', 'kg-regression']]);
  sched.saveRetryPlans([]);
  delete process.env.ANALYSIS_RETRY_FILE;
}

fs.rmSync(TMP, { recursive: true, force: true });

if (fails.length) {
  console.error(`\n실패 ${fails.length}건\n\n  ✗ ${fails.join('\n\n  ✗ ')}\n`);
  process.exitCode = 1;
} else {
  console.log('통과 — 분석 회차 쓰는 길 (회차 열기 · 예정일 · 재시도 같은 회차 · 수동 manual · 프롬프트 자리 · 남은 {{ 거부 · 쓰기 범위 · 「썼나」 판정 · 저장 시점 · 산출물 없음이 정상인 종류 · 판정 필요 종류 · 러너 환경 · 주간 보고 WEEK_INPUT(그 주 첫 업무일) · 처리 백엔드 · agy 위임 경로 걷힘)');
}
