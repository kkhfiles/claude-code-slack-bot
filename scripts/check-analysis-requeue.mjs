/**
 * 러너를 기다리는 정기 분석이 끊겨도 해설까지 잇는가 — 2026-12-12 실장님 결정 정오해설고침 「둘다」.
 *
 *   npm run build
 *   npm run check:requeue
 *
 *   ① 러너 종(정오와 밤 동기화, 주간 러너 넷)은 러너 끝을 확인하기 전에는 폴백 범위가 없다(`null`, 12/21 해설만넘김) — 12/11 정오에 Codex 가 받아 러너 완주를 안 기다리고
 *      「진행 중이라 확인 못 함」으로 끝났다. 러너 없는 종은 그대로 폴백 범위를 받는다
 *   ② 러너 종이 든 재시도 계획은 Claude 를 못 쓰는 동안 미룬다 — 안 미루면 한 번뿐인 재시도가 곧장 한도로 끝난다
 *   ③ 봇 재시작으로 끊긴 회차 고르기(11/30 정오 모양) — 열린 회차 · 러너 종 · 6시간 안 · 계획 줄 있음 · 결과 줄과 다시 넣은 줄 없음 ·
 *      이미 계획에 든 회차 아님. 하나라도 어긋나면 안 고른다(한 회차는 한 번만, 정리 작업이 닫은 것은 건드리지 않음)
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../dist/assistant-scheduler.js');

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

// ① 폴백 범위 — 러너 종은 러너 끝을 확인했을 때만(12/21 러너폴백 「해설만넘김」), 끈 문(`RUNNER_FALLBACK=off`)이면 예전처럼 없음
const RUNNER_TYPES = ['data-sync', 'data-sync-noon', 'product-docs-sync', 'archive-sync', 'kg-regression', 'discovery-improvement'];
for (const t of RUNNER_TYPES) {
  ok(`① ${t} 는 러너 끝 확인 전 폴백 없음`, S.analysisFallbackScope(t, 'W', ['A']) === null);
  const s = S.analysisFallbackScope(t, 'W', ['A'], true);
  ok(`① ${t} 는 러너 끝 확인 뒤 폴백`, s && s.cwd === 'W' && s.writable.join() === 'A');
  process.env.RUNNER_FALLBACK = 'off';
  ok(`① ${t} 는 끈 문이면 러너가 끝나도 폴백 없음`, S.analysisFallbackScope(t, 'W', ['A'], true) === null);
  delete process.env.RUNNER_FALLBACK;
}
const scope = S.analysisFallbackScope('mycelium-issues', 'W', ['A', 'B']);
ok('① 러너 없는 종은 폴백 범위 그대로', scope && scope.cwd === 'W' && scope.writable.join() === 'A,B');

// ①-1 러너가 끝났나 — 러너가 스스로 쓰는 파일로(데일리는 status complete, 주간은 살아 있는 표식이 먼저)
{
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const W = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-state-'));
  const dir = path.join(W, 'reports', 'pipeline-runs');
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, obj) => fs.writeFileSync(path.join(dir, name), JSON.stringify(obj));
  const SLOT = '2026-12-19';
  ok('①-1 데일리 기록 없음 → absent', S.runnerState('data-sync-noon', W, SLOT) === 'absent');
  put(`${SLOT}-noon.json`, { status: 'running' });
  ok('①-1 데일리 진행 중 → running', S.runnerState('data-sync-noon', W, SLOT) === 'running');
  put(`${SLOT}-noon.json`, { status: 'complete' });
  ok('①-1 데일리 complete → done', S.runnerState('data-sync-noon', W, SLOT) === 'done');
  ok('①-1 다른 회차(밤)는 안 섞임', S.runnerState('data-sync', W, SLOT) === 'absent');
  ok('①-1 주간 기록 없음 → absent', S.runnerState('kg-regression', W, SLOT) === 'absent');
  put(`${SLOT}-kg-regression.running.json`, { pid: 4242 });
  put(`${SLOT}-kg-regression.json`, { finished_at: 'x' });
  ok('①-1 주간 표식이 살아 있으면 완주 기록이 있어도 running', S.runnerState('kg-regression', W, SLOT, () => true) === 'running');
  ok('①-1 주간 표식 pid 가 죽었으면 완주 기록으로 done', S.runnerState('kg-regression', W, SLOT, () => false) === 'done');
  put(`${SLOT}-product-docs.json`, { finished_at: 'x' });
  ok('①-1 product-docs-sync 는 kind product-docs 로 찾음', S.runnerState('product-docs-sync', W, SLOT) === 'done');
  ok('①-1 러너 아닌 종 → absent', S.runnerState('mycelium-issues', W, SLOT) === 'absent');

  // 기다리기 — 가짜 시계로. 끝나면 true, 기한이 지나면 false, 기록이 2분 넘게 없으면 false
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
  put(`${SLOT}-noon.json`, { status: 'running' });
  let c = clock();
  let polls = 0;
  const flip = { ...c, sleep: async (ms) => { await c.sleep(ms); if (++polls === 3) put(`${SLOT}-noon.json`, { status: 'complete' }); } };
  ok('①-1 기다리다 끝나면 true', await S.waitRunnerDone('data-sync-noon', W, SLOT, 3_600_000, { pollMs: 30_000, ...flip }) === true);
  put(`${SLOT}-noon.json`, { status: 'running' });
  c = clock();
  ok('①-1 기한이 지나면 false', await S.waitRunnerDone('data-sync-noon', W, SLOT, 600_000, { pollMs: 30_000, ...c }) === false);
  ok('①-1 기한까지만 기다림', c.now() === 600_000);
  c = clock();
  ok('①-1 기록이 끝내 안 생기면 false', await S.waitRunnerDone('archive-sync', W, SLOT, 3_600_000, { pollMs: 30_000, ...c }) === false);
  ok('①-1 기록 없음은 2분까지만 기다림', c.now() === 120_000);
  fs.rmSync(W, { recursive: true, force: true });
}

// ② 재시도 미룸 — 끈 문(`RUNNER_FALLBACK=off`)일 때만 러너 종이 Claude 를 기다림
ok('② 러너 종 + Claude 못 씀 + 끈 문 → 미룸', S.retryWaitsForClaude([{ type: 'mycelium-issues' }, { type: 'data-sync-noon' }], true, false) === true);
ok('② 러너 종 + Claude 못 씀 + 해설만넘김 → 돌림', S.retryWaitsForClaude([{ type: 'mycelium-issues' }, { type: 'data-sync-noon' }], true, true) === false);
ok('② 기본값은 해설만넘김', S.retryWaitsForClaude([{ type: 'data-sync-noon' }], true) === false);
ok('② 러너 종 + Claude 씀 → 돌림', S.retryWaitsForClaude([{ type: 'data-sync-noon' }], false, false) === false);
ok('② 러너 없는 종만 → 돌림(GPT 가 받음)', S.retryWaitsForClaude([{ type: 'mycelium-issues' }], true, false) === false);

// ②-1 계획 나누기와 한도 뒤 다음 칸(12/21 「claude에 너무 의존적인 것들 고쳐놓기」)
const split = S.splitRunnerQueue([{ type: 'mycelium-issues' }, { type: 'kg-regression' }, { type: 'weekly-digest' }, { type: 'data-sync' }]);
ok('②-1 러너 종만 기다림', split.runners.map((e) => e.type).join() === 'kg-regression,data-sync');
ok('②-1 나머지는 순서 그대로 지금', split.rest.map((e) => e.type).join() === 'mycelium-issues,weekly-digest');
ok('②-1 한도 전에는 돈다', S.retryStepAfterLimit('kg-regression', 'none') === 'run');
ok('②-1 러너 종 한도 뒤 러너 종은 넘김', S.retryStepAfterLimit('data-sync', 'claude') === 'carry');
ok('②-1 러너 종 한도 뒤 나머지는 돈다', S.retryStepAfterLimit('weekly-digest', 'claude') === 'run');
ok('②-1 모두 막히면 다 넘김', S.retryStepAfterLimit('weekly-digest', 'all') === 'carry');

// ③ 끊긴 회차 고르기
const NOW = Date.parse('2026-11-30T12:50:00+09:00');
const H = 3_600_000;
const run = (over = {}) => ({
  run_id: '2026-11-30-data-sync-noon-abc123', type: 'data-sync-noon', slot: '2026-11-30', trigger: 'scheduled',
  status: 'open', opened_at: '2026-11-30T12:00:00+09:00', ...over,
});
const plan = { kind: 'plan', schedule: 'daily-12:00', slot: '2026-11-30', trigger: 'scheduled', planned: ['data-sync-noon'] };
const pick = (runs, journal = [plan], queued = new Set()) => S.interruptedRuns(runs, journal, queued, NOW, 6 * H);

const got = pick([run()]);
ok('③ 11/30 모양 — 고름', got.length === 1 && got[0].schedule === 'daily-12:00' && got[0].runId === run().run_id
  && got[0].trigger === 'scheduled' && got[0].slot === '2026-11-30');
ok('③ 결과 줄이 있으면 안 고름', pick([run()], [plan, { kind: 'outcome', runId: run().run_id, type: 'data-sync-noon' }]).length === 0);
ok('③ 다시 넣은 줄이 있으면 안 고름(한 번만)', pick([run()], [plan, { kind: 'requeue', runId: run().run_id }]).length === 0);
ok('③ 이미 재시도 계획에 들었으면 안 고름', pick([run()], [plan], new Set([run().run_id])).length === 0);
ok('③ 6시간 넘게 지난 회차는 정리 작업 몫', pick([run({ opened_at: '2026-11-30T06:40:00+09:00' })]).length === 0);
ok('③ 러너 없는 종은 안 고름', pick([run({ type: 'mycelium-issues' })], [{ ...plan, planned: ['mycelium-issues'] }]).length === 0);
ok('③ 닫힌 회차는 안 고름', pick([run({ status: 'committed' })]).length === 0);
ok('③ 계획 줄이 없으면 안 고름(일정을 모름)', pick([run()], []).length === 0);
ok('③ 다른 예정일 계획은 안 맞음', pick([run()], [{ ...plan, slot: '2026-11-29' }]).length === 0);
ok('③ 시각을 못 읽으면 안 고름', pick([run({ opened_at: '' })]).length === 0);
ok('③ 재시도로 연 회차는 시작 방식을 그대로', pick([run({ trigger: 'retry' })])[0]?.trigger === 'retry');
ok('③ 모르는 시작 방식은 예약으로', pick([run({ trigger: 'weird' })])[0]?.trigger === 'scheduled');

if (fails.length) {
  console.error(`check:requeue 실패 ${fails.length}건\n - ${fails.join('\n - ')}`);
  process.exit(1);
}
console.log('check:requeue 통과 — 폴백 범위 19, 러너 끝 판정과 기다리기 17, 재시도 미룸 5, 계획 나누기 6, 끊긴 회차 고르기 12');
