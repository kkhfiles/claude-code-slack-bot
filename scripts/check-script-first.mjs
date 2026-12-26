/**
 * 스크립트가 먼저 끝내는 주간 분석 — 모델 없이 끝나나, 한도가 막아도 나머지가 가나(2026-12-26, work-assistant TSK-141.199).
 * 실제 스케줄러 클래스를 띄우되 회차 열기, 저장, 모델 호출은 가짜로 바꾼다. 파이썬 스크립트도 가짜 저장소의 것이다.
 */
import './lib/fresh-dist.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'script-first-'));
process.env.REPORT_LOG_STATE = path.join(root, 'state');
process.env.ANALYSIS_RETRY_FILE = path.join(root, 'retry.json');
const wd = path.join(root, 'repo');
for (const d of ['assistant/prompts', 'mycelium/batch', 'reports/pipeline-runs', '../state/tmp']) fs.mkdirSync(path.join(wd, d), { recursive: true });
fs.writeFileSync(path.join(wd, 'mycelium/batch/__init__.py'), '');
fs.writeFileSync(path.join(wd, 'mycelium/batch/weekly_script.py'), `
import argparse, json, pathlib
a = argparse.ArgumentParser(); [a.add_argument(x) for x in ('--type', '--date', '--out')]; a = a.parse_args()
if a.type == 'dead': raise SystemExit(3)
pathlib.Path(a.out).write_text('# ok\\n', encoding='utf-8')
need = a.type == 'alarm'
if a.type != 'silent':
    pathlib.Path('../reports/pipeline-runs', f'{a.date}-weekly-{a.type}.json').write_text(json.dumps({'needs_model': need}))
    print(json.dumps({'ok': True, 'needsModel': need, 'new': ['새로 생김'] if need else []}))
`);

const { parseScriptResult, groupStepAfterLimit, scriptFirstOn } = await import('../dist/script-first.js');
assert.deepEqual(parseScriptResult('잡음\n{"ok":true,"needsModel":false,"new":[]}\n', 0), { ok: true, needsModel: false, reasons: [] });
assert.equal(parseScriptResult('{"ok":true,"needsModel":false}', 1).needsModel, true, '종료 코드가 실패면 모델이 본다');
assert.equal(parseScriptResult('아무 줄도 없음', 0).needsModel, true, '결과를 못 읽으면 조용히 넘기지 않는다');
assert.equal(scriptFirstOn({ scriptFirst: { enabled: false } }), null);
assert.equal(groupStepAfterLimit({ scriptFirst: { enabled: true } }, true), 'run');
assert.equal(groupStepAfterLimit({}, true), 'defer');
assert.equal(groupStepAfterLimit({}, false), 'run');

const { AssistantScheduler, renderAvoidList } = await import('../dist/assistant-scheduler.js');
const s = Object.create(AssistantScheduler.prototype);
const sf = { enabled: true, scriptFirst: { enabled: true, timeoutMinutes: 1 } };
const saved = []; const asked = []; let queued = null; const journal = [];
Object.assign(s, {
  workingDir: wd, promptsDir: path.join(wd, 'assistant/prompts'), analysisRetryTimers: new Map(),
  logger: { info() {}, warn() {}, error(...a) { console.error(...a); }, debug() {} },
  config: { analysis: { schedule: 'saturday-00:00', defaults: { allowedTools: [], writablePaths: [], maxRetries: 0 }, types: {
    limited: { enabled: true }, quiet: sf, alarm: sf, silent: sf, later: { enabled: true }, digest: { enabled: true, afterGroup: true },
  } } },
  openReportRun: async (type, slot) => ({ runId: `r-${type}`, out: path.join(root, 'state/tmp', `${type}.md`), type, slot }),
  finishReportRun: async (run, end, r) => { saved.push([run.type, end, r?.byScript === true]); return { status: 'complete' }; },
  analysisFallbackOpen: async () => false, creditOpen: () => false, sendMessage: async () => {},
  appendAnalysisJournal: (_s, r) => journal.push(r),
  scheduleAnalysisRetry: (_s, _o, q) => { queued = q.map((e) => e.type); },
  promptValues: async () => ({}), gptRunnerAnalysis: async () => null, recordSessionCost() {}, claudeUnavailable: () => true,
  spawnOrFallback: async (_l, p) => { asked.push(p); return { text: '', costUsd: 0, sessionId: 'x', subtype: 'success', isError: true, rateLimited: true, toolCalls: 1 }; },
});
for (const t of ['limited', 'quiet', 'alarm', 'silent', 'later', 'digest']) fs.writeFileSync(path.join(wd, 'assistant/prompts', `analysis-${t}.md`), t);
await s.runAnalysisGroup('saturday-00:00', Object.keys(s.config.analysis.types), { slot: '2027-01-09', trigger: 'scheduled' });

assert.deepEqual(asked, ['limited'], '한도 뒤에는 모델을 한 번도 더 안 부른다');
assert.deepEqual(saved.filter((x) => x[1] === 'completed'), [['quiet', 'completed', true]], '이상 없는 종류는 막힌 그룹에서도 끝까지 간다');
assert.deepEqual([...queued].sort(), ['alarm', 'digest', 'later', 'limited', 'silent'], '모델이 필요한 것만 재시도로');
assert.equal(queued.at(-1), 'digest', '다이제스트는 맨 뒤');
assert.deepEqual(journal.find((r) => r.type === 'limited').deferred, ['later', 'digest']);

// 재시도 — 이미 끝낸 스크립트는 다시 돌리지 않는다
const out = path.join(root, 'state/tmp/alarm.md'); fs.writeFileSync(out, '# 그대로\n');
await s.runSingleAnalysis('alarm', undefined, false, { slot: '2027-01-09', run: { runId: 'r-alarm', out, type: 'alarm', slot: '2027-01-09' } });
assert.equal(fs.readFileSync(out, 'utf8'), '# 그대로\n'); assert.equal(asked.at(-1), 'alarm');

assert.match(renderAvoidList([{ id: 'a', state: 'approved', title: '제목', why: '까닭' }]), /승인됨, 처리 대기 · 제목 — 까닭/);
// 저장 전에 봇이 다시 떴어도 깨끗한 회차는 모델 없이 끝난다
const before = asked.length;
const run = (type) => ({ slot: '2027-01-09', run: { runId: `r-${type}`, out: path.join(root, 'state/tmp', `${type}.md`), type, slot: '2027-01-09' } });
assert.equal((await s.runSingleAnalysis('quiet', undefined, false, run('quiet'))).byScript, true);
// 산출물 없이 죽은 스크립트는 실패로 적힌다 — 빈 파일을 모델에게 주지 않는다
s.config.analysis.types.dead = sf; fs.writeFileSync(path.join(wd, 'assistant/prompts/analysis-dead.md'), 'dead');
assert.match((await s.runSingleAnalysis('dead', undefined, false, run('dead'))).failed, /스크립트 — 결과 줄 없음/);
assert.equal(asked.length, before);

fs.rmSync(root, { recursive: true, force: true });
console.log('스크립트 먼저 — 통과');
