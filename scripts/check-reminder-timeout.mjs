/**
 * 회의 알림 판단 — **Claude 가 응답이 없어도 끝나고, 다음 차례가 막히지 않나** (2026-12-29 · work-assistant TSK-141.161).
 *
 *   npm run build
 *   npm run check:remindertimeout
 *
 * 판단 세션에 시간 제한이 없어, Claude 가 대답 없이 붙들고 있으면 그 차례가 끝나지 않았고 「도는 중」 표시가 안 풀려
 * 그 뒤 폴링(일정 변경 판단, 때가 된 알림 보내기)이 전부 건너뛰어졌다.
 * 가짜 Claude 는 실제 세션 띄우기와 같게 군다 — 제한(`maxDurationMs`)을 받으면 그때 끊겨 `error_timeout` 으로
 * 돌아오고, 안 받으면 영영 안 돌아온다. 본다
 *   ① 판단이 끝난다 · 제한은 90초 · 끊기면 사다리로 넘어가 「못 함」(null)으로 돌아온다
 *   ② 폴링 한 차례가 끝나고, 다음 차례가 같은 변경을 다시 판단한다(막히지 않는다)
 *
 * **외부를 안 부른다** — 달력과 토큰은 갈아 끼우고, 사다리는 없는 파이썬이라 빈손으로 물러난다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
process.env.LADDER_PYTHON = 'python-없는-이름-2026';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-timeout-'));
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'wa-state');
process.env.WORK_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.BOT_ERRORS_FILE = path.join(TMP, 'errors.jsonl');
delete process.env.DM_FALLBACK_AGY;

const require = createRequire(import.meta.url);
const { CalendarPoller } = require('../dist/calendar-poller.js');

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

const PROMPTS = path.join(TMP, 'prompts');
fs.mkdirSync(PROMPTS, { recursive: true });
fs.writeFileSync(path.join(PROMPTS, 'calendar-judgment.md'),
  '추가: {addedEvents}\n삭제: {removedEvents}\n변경: {modifiedEvents}\n기존: {existingNotifications}\n', 'utf-8');
const CFG = { reminders: { enabled: true, beforeMinutes: 10, pollingIntervalMinutes: 5, maxBudgetUsd: 0.15 } };
const H = 3_600_000;
const ev = (id, inMs) => ({
  id, calendarId: 'c', calendarName: '시험', title: `회의 ${id}`, location: '',
  startTime: new Date(Date.now() + inMs).toISOString(), endTime: new Date(Date.now() + inMs + H).toISOString(),
  isAllDay: false, description: '', status: 'confirmed', updated: '',
});
const E1 = ev('e1', 2 * H);

const spawns = [];
/** 응답 없는 Claude — 제한이 있으면 그때 끊긴 것으로, 없으면 안 돌아온다. */
const hung = (prompt, opts) => {
  spawns.push(opts);
  if (!opts.maxDurationMs) return new Promise(() => {});
  return Promise.resolve({ text: '', costUsd: 0, sessionId: '', subtype: 'error_timeout', isError: true });
};
const p = new CalendarPoller(async () => {}, hung, PROMPTS, () => CFG, () => {}, () => true);
p.cacheFile = path.join(TMP, 'calendar-cache.json');
p.notificationsFile = path.join(TMP, 'calendar-notifications.json');
p.mutedEventsFile = path.join(TMP, 'calendar-muted.json');
p.getAccessToken = async () => 'tok-시험';
p.fetchAllEvents = async () => ({ events: [{ ...E1 }], missing: [] });

/** 3초 안에 안 끝나면 '안 끝남'. */
const within = async (run) => {
  let timer;
  const r = await Promise.race([
    run().then((v) => ({ v })),
    new Promise((res) => { timer = setTimeout(() => res('안 끝남'), 3000); }),
  ]);
  clearTimeout(timer);
  return r;
};

// ① 판단 하나
{
  const r = await within(() => p.getAIJudgment({ added: [ev('d1', 2 * H)], removed: [], modified: [] }));
  if (r === '안 끝남') {
    fails.push(`① 판단이 끝나지 않는다 — Claude 에 준 제한(maxDurationMs): ${JSON.stringify(spawns[0]?.maxDurationMs ?? null)}`);
  } else {
    eq('① 제한은 90초', spawns[0]?.maxDurationMs, 90_000);
  eq('토큰 갱신을 기다리지 않는다 — 제한이 생겨도 늦게 뜨지 않게', spawns[0]?.noTokenWait, true);
    eq('① 끊기고 사다리도 못 하면 「못 함」(null)', r.v, null);
  }
}

// ② 폴링 — 한 차례가 끝나고 다음 차례가 다시 판단한다
{
  const n0 = spawns.length;
  const first = await within(() => p.poll());
  if (first === '안 끝남') fails.push('② 폴링 한 차례가 끝나지 않는다(「도는 중」 표시가 안 풀림)');
  await within(() => p.poll());
  eq('② 다음 차례가 같은 변경을 다시 판단한다(판단을 부른 횟수)', spawns.length - n0, 2);
}

if (fails.length) {
  console.error(`✗ 회의 알림 판단 시간 제한 — ${fails.length}건`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ 회의 알림 판단 — 응답 없는 Claude 를 90초에 끊고 사다리로, 다음 차례가 막히지 않음');
}
// 안 돌아오는 가짜 Claude 가 남아 있어도 끝낸다
setTimeout(() => process.exit(process.exitCode ?? 0), 50);
