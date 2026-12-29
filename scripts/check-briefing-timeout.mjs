/**
 * 아침 브리핑 — **Claude 가 응답이 없어도 끝나나** (2026-12-29 · work-assistant TSK-141.161).
 *
 *   npm run build
 *   npm run check:brieftimeout
 *
 * 브리핑 세션에 시간 제한이 없어, Claude 가 대답 없이 붙들고 있으면 그날 브리핑이 끝나지 않았다(폴백도 안 탐).
 * 가짜 1차는 실제 세션 띄우기(`runAssistantSession`)와 같게 군다 — 제한(`maxDurationMs`)을 받으면 그때 끊겨
 * `error_timeout` 으로 돌아오고, 안 받으면 영영 안 돌아온다. 본다
 *   ① 브리핑이 끝난다(안 끝나면 이 검사가 3초 뒤 실패로 적는다)
 *   ② 제한은 10분
 *   ③ 끊긴 뒤 이미 있는 폴백(`spawnOrFallback`)을 부르러 간다
 *
 * **외부를 안 부른다** — 폴백은 없는 실행체라 빈손으로 물러나고, 기록은 임시 폴더로 간다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
process.env.LADDER_PYTHON = 'python-없는-이름-2026';
process.env.BOARD_NARROW_CODEX_BIN = 'codex-없는-이름-2026';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-timeout-'));
const EVENTS = path.join(TMP, 'events.jsonl');
process.env.WORK_EVENTS_FILE = EVENTS;
process.env.BOT_ERRORS_FILE = path.join(TMP, 'errors.jsonl');
process.env.ASSISTANT_COSTS_FILE = path.join(TMP, 'costs.json');
process.env.BRIEFING_DELIVERED_FILE = path.join(TMP, 'briefing-delivered.json');
process.env.ANALYSIS_RETRY_FILE = path.join(TMP, 'analysis-retry.json');
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'wa-state');
process.env.WORK_ASSISTANT_ROOT = path.join(TMP, 'wa-없음');
process.env.REPORT_LOG_STATE = path.join(TMP, 'report-log-state');
process.env.REPORT_LOG_REPO = path.join(TMP, 'report-log-없는-클론');
delete process.env.DM_FALLBACK_AGY;
delete process.env.SESSION_FALLBACK;
delete process.env.BUSY_HOLD;

const require = createRequire(import.meta.url);
const { AssistantScheduler } = require('../dist/assistant-scheduler.js');
const { codexQuota } = require('../dist/codex-quota.js');
codexQuota.fetch = async () => null;

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

fs.mkdirSync(path.join(TMP, 'prompts'), { recursive: true });
fs.writeFileSync(path.join(TMP, 'prompts', 'morning-briefing.md'), '# 아침 브리핑 {excludeCalendars}\n', 'utf-8');
fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify({
  briefing: { time: '08:00', enabled: true, excludeCalendars: [] },
  reminders: { enabled: false, beforeMinutes: 10, pollingIntervalMinutes: 5, workingHoursStart: '08:00', workingHoursEnd: '20:00' },
  analysis: { schedule: 'saturday-00:00', defaults: {}, types: {} },
}), 'utf-8');

const spawns = [];
/** 응답 없는 Claude — 제한이 있으면 그때 끊긴 것으로, 없으면 안 돌아온다. */
const hung = (prompt, opts) => {
  spawns.push(opts);
  if (!opts.maxDurationMs) return new Promise(() => {});
  return Promise.resolve({ text: '', costUsd: 0, sessionId: 's', subtype: 'error_timeout', isError: true,
    turns: 0, toolCalls: 0, writeToolCalls: 0 });
};
const s = new AssistantScheduler(async () => {}, hung, TMP, undefined,
  { reportLog: async () => ({ error: '시험 — report-log 를 안 부른다' }) });
s.loadConfig();
s.saveCosts = () => {};
s.briefingPrechecks = async () => [];
s.mondayBriefingExtra = async () => '';

let timer;
const r = await Promise.race([
  s.executeBriefing(),
  new Promise((res) => { timer = setTimeout(() => res('안 끝남'), 3000); }),
]);
clearTimeout(timer);

if (r === '안 끝남') {
  fails.push(`① 브리핑이 끝나지 않는다 — 1차에 준 제한(maxDurationMs): ${JSON.stringify(spawns[0]?.maxDurationMs ?? null)}`);
} else {
  eq('② 제한은 10분', spawns[0]?.maxDurationMs, 10 * 60_000);
  eq('토큰 갱신을 기다리지 않는다 — 제한이 생겨도 늦게 뜨지 않게', spawns[0]?.noTokenWait, true);
  const ev = (fs.existsSync(EVENTS) ? fs.readFileSync(EVENTS, 'utf-8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
    .filter((e) => e.label === '아침 브리핑');
  eq('③ 끊긴 뒤 폴백을 부르러 간다', ev.map((e) => [e.why, e.skipped ?? null]), [['error_timeout', null]]);
}

if (fails.length) {
  console.error(`✗ 아침 브리핑 시간 제한 — ${fails.length}건`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ 아침 브리핑 — 응답 없는 Claude 를 10분에 끊고 폴백으로 넘김');
}
// 안 돌아오는 가짜 1차와 스케줄러 타이머가 남아 있어도 끝낸다
setTimeout(() => process.exit(process.exitCode ?? 0), 50);
