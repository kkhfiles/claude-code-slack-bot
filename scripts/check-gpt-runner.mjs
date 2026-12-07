/**
 * 예약 분석의 **GPT 크레딧 도구 실행기** 칸(2026-12-07) — 켜는 문, 원래 길로 돌아가는 조건, 명세 모양을 실행으로 잰다.
 *
 *   npm run build
 *   npm run check:gptrunner
 *
 * 지키는 것:
 *   ① 켜는 문(`gptRunner.enabled`)이 닫혔으면 실행기를 안 띄우고 Claude 세션
 *   ② 실행기가 받으면 Claude 세션을 안 띄움 · 모델은 서비스 폴백 대응표(sonnet high → terra-high) · 쓰기 폴더와 명령 목록이 명세로
 *   ③ 크레딧 없음, 쓰기 없는 실패, 결과 파일 없는 죽음 → 원래 길(Claude)
 *   ④ 쓰기가 돈 뒤 실패 → Claude 로 다시 안 돌림(그 쓰기가 두 번 된다)
 *   ⑤ 봇 시간 상한 — 트리째 죽이고 진행 기록의 쓰기 횟수를 돌려줌
 *
 * **외부 서비스를 안 부른다** — 가짜 실행기(`lib/fake-gpt-runner.mjs`)와 가짜 spawnSession.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const rlState = fs.mkdtempSync(path.join(os.tmpdir(), 'gptrunner-rl-'));
fs.mkdirSync(path.join(rlState, 'tmp'), { recursive: true });
process.env.REPORT_LOG_STATE = rlState;
process.env.WORK_EVENTS_FILE = path.join(rlState, 'events.jsonl');
process.env.ENGINE_STATE_FILE = path.join(rlState, 'engine-state.json');
process.env.WORK_ASSISTANT_STATE = path.join(rlState, 'wa-state');
process.env.BRIEFING_DELIVERED_FILE = path.join(rlState, 'briefing-delivered.json');
process.env.ANALYSIS_RETRY_FILE = path.join(rlState, 'analysis-retry.json');
process.env.GPT_RUNNER_CMD = JSON.stringify([process.execPath, path.join(HERE, 'lib', 'fake-gpt-runner.mjs')]);
// 모델 표는 시험용 작은 표 — 작업 트리 옆에 llm-playbook 이 없어도, 운영 표가 바뀌어도 같은 답(사용자 덮어쓰기도 끔)
const models = path.join(rlState, 'models.json');
fs.writeFileSync(models, JSON.stringify({
  claude: { aliases: { sonnet: 'claude-sonnet-x' } },
  codex: { models: { terra: { id: 'gpt-terra-x', efforts: ['low', 'medium', 'high'] } } },
  service_fallback: { codex: { sonnet: { low: 'terra-low', high: 'terra-high' } }, agy: [] },
}), 'utf-8');
process.env.LLM_PLAYBOOK_MODELS = models;
process.env.LLM_PLAYBOOK_CONFIG = path.join(rlState, '사용자-설정-없음.json');
const specCopy = path.join(rlState, 'spec-copy.json');
process.env.FAKE_GPT_SPEC_COPY = specCopy;

const { AssistantScheduler } = await import('../dist/assistant-scheduler.js');
const { runGptTools } = await import('../dist/gpt-runner.js');

const COMMANDS = [{ argv: ['python', '-X', 'utf8', '-m', 'mycelium.batch.github_issue_scan'], writes: false }];
function repo(enabled) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptrunner-'));
  const cfgDir = path.join(root, 'assistant');
  fs.mkdirSync(path.join(cfgDir, 'prompts'), { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({
    briefing: { time: '08:00', enabled: false, excludeCalendars: [] },
    reminders: { enabled: false, beforeMinutes: 15, pollingIntervalMinutes: 5,
      workingHoursStart: '08:00', workingHoursEnd: '20:00' },
    analysis: {
      schedule: 'saturday-00:00',
      defaults: { allowedTools: ['Read', 'Write'], writablePaths: [], maxRetries: 0 },
      types: { probe: { enabled: true, model: 'sonnet', effort: 'high', writablePaths: ['out/'],
        gptRunner: { enabled, commands: COMMANDS, readRoots: ['P:/elsewhere'], maxUsd: 1.5 } } },
    },
  }), 'utf-8');
  fs.writeFileSync(path.join(cfgDir, 'prompts', 'analysis-probe.md'), '# Probe\n\n이슈를 분석합니다.\n', 'utf-8');
  return { root, cfgDir };
}

const CLAUDE = { text: 'Claude 가 썼다', costUsd: 0.3, sessionId: 's1', subtype: 'success', isError: false, toolCalls: 4 };
function harness(enabled, result) {
  const { root, cfgDir } = repo(enabled);
  const calls = [];
  const sched = new AssistantScheduler(async () => {}, async (prompt, opts) => {
    calls.push({ prompt, opts });
    return CLAUDE;
  }, cfgDir);
  sched.loadConfig();
  sched.recordSessionCost = () => {};
  process.env.FAKE_GPT_RESULT = typeof result === 'string' ? result : JSON.stringify(result);
  try { fs.unlinkSync(specCopy); } catch { /* 없음 */ }
  return { sched, calls, root };
}
const spec = () => (fs.existsSync(specCopy) ? JSON.parse(fs.readFileSync(specCopy, 'utf-8')) : null);

// ── ① 켜는 문이 닫힘 → Claude ──
{
  const { sched, calls } = harness(false, { status: 'ok', text: 'GPT', tool_calls: 3, write_calls: 1 });
  const r = await sched.runSingleAnalysis('probe');
  eq('① 닫힌 문 — 실행기 안 띄움', spec(), null);
  eq('① Claude 세션 한 번', calls.length, 1);
  eq('① Claude 가 처리', r.servedBy, 'claude');
}

// ── ② 실행기가 받음 → Claude 안 띄움, 명세 모양 ──
{
  const { sched, calls, root } = harness(true, { status: 'ok', text: 'GPT 가 썼다', tool_calls: 6, write_calls: 1,
    cost_usd: 0.12, model: 'gpt-x' });
  const r = await sched.runSingleAnalysis('probe');
  const s = spec();
  eq('② Claude 세션 안 띄움', calls.length, 0);
  eq('② 처리한 백엔드는 GPT', r.servedBy, 'codex');
  eq('② 대응표 모델(sonnet high → terra-high)', s?.model, 'terra-high');
  eq('② 명령 목록과 읽기 폴더, 상한 금액', [s?.commands, s?.read_roots, s?.max_usd], [COMMANDS, ['P:/elsewhere'], 1.5]);
  const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
  const roots = (s?.write_roots ?? []).map(norm);
  ok('② 쓰기 폴더 — 종류의 폴더(작업 폴더 기준 절대 경로)', roots.includes(norm(path.join(root, 'out'))));
  ok('② 쓰기 폴더 — 회차 임시 파일 폴더', roots.includes(norm(path.join(rlState, 'tmp'))));
  ok('② 작업 폴더는 봇 작업 폴더', norm(s?.cwd ?? '') === norm(root));
  ok('② 프롬프트 그대로', s?.prompt?.startsWith('# Probe'));
  ok('② 예약 실행 지시와 쓰기 제한이 시스템 지시로', /CRITICAL: .*디렉토리에만/.test(s?.system ?? '')
     && /사람이 없는 예약 실행/.test(s?.system ?? ''));
  eq('② 회차 환경 변수', [s?.env?.ASSISTANT_MODE, s?.env?.CLAUDE_SCHEDULED], ['analysis', '1']);
}

// ── ③ 원래 길로 — 크레딧 없음, 쓰기 없는 실패, 결과 없는 죽음 ──
for (const [label, res] of [
  ['크레딧 없음', { status: 'no_credit', why: '오늘 예산 넘음', write_calls: 0 }],
  ['쓰기 없는 실패', { status: 'failed', why: 'overload', tool_calls: 2, write_calls: 0 }],
  ['결과 없는 죽음', 'crash'],
]) {
  const { sched, calls } = harness(true, res);
  const r = await sched.runSingleAnalysis('probe');
  eq(`③ ${label} — Claude 세션 한 번`, calls.length, 1);
  eq(`③ ${label} — Claude 가 처리`, r.servedBy, 'claude');
}

// ── ④ 쓰기가 돈 뒤 실패 → 다시 안 돌림 ──
{
  const { sched, calls } = harness(true, { status: 'failed', why: 'overload', tool_calls: 5, write_calls: 1 });
  const r = await sched.runSingleAnalysis('probe');
  eq('④ Claude 로 다시 안 돌림', calls.length, 0);
  ok('④ 실패로 돌아옴(완료 아님)', !!r.failed || r.noOutput === true);
}

// ── ⑤ 봇 시간 상한 — 트리째 죽이고 진행 기록의 쓰기 횟수 ──
{
  process.env.FAKE_GPT_RESULT = 'hang';
  const t0 = Date.now();
  const r = await runGptTools({ label: 't', prompt: 'p', model: 'terra-high', cwd: os.tmpdir() }, 1500);
  eq('⑤ 시간 초과로 돌아옴', r.status, 'timeout');
  eq('⑤ 진행 기록의 쓰기 횟수', r.write_calls, 1);
  ok('⑤ 상한 근처에서 끝남', Date.now() - t0 < 15_000);
}

if (fails.length) {
  console.error(`check-gpt-runner: ${fails.length}건 실패\n  - ${fails.join('\n  - ')}`);
  process.exit(1);
}
console.log('check-gpt-runner: 통과');
process.exit(0);
