/**
 * 30초 알림 점검(`scheduler:remind`)에서 2분 보류 점검(`scheduler:held`)으로 옮긴 일 둘이 제자리에 있는가(2026-12-07).
 *
 *   node scripts/check-poll-jobs.mjs
 *
 * 왜 재나 — 알림 점검은 「그 시각에 울린다」가 이름인데 열세 단계 중 여섯이 알림과 무관한 일이었다(점검 일 표
 * `P:/d/sena-check-jobs-20261207.md` 「옮길 후보」). 첫 묶음 — 모아 둔 결정 답 보내기(`sena_results.flush_answers`)와
 * 메모리 정리 한 회차(`session_relief.run`) — 를 보류 점검으로 옮겼다. 두 점검의 일은 파이썬 한 프로세스 안에서 돌아
 * (`tasks.py remind`, `stanley_send.py --deliver-held`) 봇 소스만 봐서는 안 보이므로, 레포 경계를 넘어 파이썬 소스를 본다.
 *
 * 무엇을 보나
 * - 봇: 알림 점검은 `remindDue`(`tasks.py remind`)를, 보류 점검은 `deliverHeld`(`stanley_send.py --deliver-held`)를 부름
 * - 파이썬: `tasks.py` 의 알림 점검 경로가 두 일을 안 부름, `--deliver-held` 블록이 둘을 부름
 * - 시간 조건 — 메모리 정리는 `remind_window`(업무일 08~20시, 「조용히」 아님) 안에서만. 답 보내기는 세션에 넣는 것이라 늘 부르되,
 *   밤과 쉬는 날에는 그렇다고 알림(`off_hours`, 12/27 work-assistant 3b09dec1 — 연휴에 고른 답이 업무일 아침까지 기다리던 것)
 * - 실패는 조용히 안 삼킴 — 둘 다 제 이름(`answers`, `relief`)을 `errors` 에 실음(봇이 그 회차를 실패로 적음)
 *
 * 업무 비서 폴더는 `WORK_ASSISTANT_ROOT`(작업 트리를 시험할 때) 또는 설정의 `workAssistant.root`.
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { config } = require(path.join(ROOT, 'dist', 'config.js'));
const WA_ROOT = process.env.WORK_ASSISTANT_ROOT || config.workAssistant.root;

let pass = 0;
const fails = [];
const check = (name, ok) => {
  if (ok) { pass++; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}`);
};

// 함수 하나의 본문 — 다음 최상위 정의(`def `/`class `/`async function`/`private` 등 같은 들여쓰기)까지
const body = (src, start, next) => {
  const i = src.indexOf(start);
  if (i < 0) return '';
  const j = src.indexOf(next, i + start.length);
  return src.slice(i, j < 0 ? undefined : j);
};

const sched = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
const wa = fs.readFileSync(path.join(ROOT, 'src', 'work-assistant.ts'), 'utf-8');
const remindTs = body(sched, 'private async runRemindPoll(', '\n  private ');
const heldTs = body(sched, 'async runHeldPoll(', '\n  /**');
check('봇 — 알림 점검이 remindDue 를 부름', /await remindDue\(\)/.test(remindTs));
check('봇 — 알림 점검이 deliverHeld 를 안 부름', remindTs.length > 0 && !/deliverHeld\(/.test(remindTs));
check('봇 — 보류 점검이 deliverHeld 를 부름', /await deliverHeld\(\)/.test(heldTs));
check('봇 — remindDue 는 tasks.py remind', /pollJson<RemindItem>\(\['remind'\]/.test(wa));
check('봇 — deliverHeld 는 stanley_send.py --deliver-held', /\['--deliver-held', '--json'\],[^)]*'bin\/stanley_send\.py'/.test(wa));

const tasksPy = path.join(WA_ROOT || '', 'bin', 'tasks.py');
const sendPy = path.join(WA_ROOT || '', 'bin', 'stanley_send.py');
if (!WA_ROOT || !fs.existsSync(tasksPy) || !fs.existsSync(sendPy)) {
  console.error(`업무 비서 파이썬을 못 찾았습니다 — ${WA_ROOT || '(설정 없음)'}`);
  process.exit(1);
}
const tasks = fs.readFileSync(tasksPy, 'utf-8');
const send = fs.readFileSync(sendPy, 'utf-8');

// 알림 점검 경로 — cmd_remind 와 그 안에서 부르는 고르기 함수들
const remindPy = ['def _result_due(', 'def _relief_due(', 'def _credit_due(', 'def cmd_remind(']
  .map((d) => body(tasks, d, '\ndef ')).join('\n');
check('파이썬 — 알림 점검 경로를 찾음', remindPy.includes('def cmd_remind(') && remindPy.includes('def _result_due('));
check('파이썬 — 알림 점검이 flush_answers 를 안 부름', !/flush_answers\(/.test(remindPy));
check('파이썬 — 알림 점검이 session_relief.run 을 안 부름', !/session_relief\.run\(/.test(remindPy));
check('파이썬 — 알림 점검은 메모리 정리 알릴 줄(notices)을 그대로 냄', /session_relief\.notices\(\)/.test(remindPy));

const held = body(send, 'if args.deliver_held:', "print(json.dumps(out");
const win = held.indexOf('remind_window()');
const flush = held.indexOf('flush_answers(off_hours=not day)');
const relief = held.indexOf('session_relief.run(');
check('파이썬 — 보류 점검 블록을 찾음', held.length > 0);
check('파이썬 — 보류 점검이 flush_answers 를 부름', flush > 0);
check('파이썬 — 보류 점검이 session_relief.run 을 부름', relief > 0);
const gate = held.indexOf('if day:');
check('파이썬 — 답 보내기 앞에서 알림 시간 조건(remind_window)을 읽음', win > 0 && win < flush);
check('파이썬 — 메모리 정리는 알림 시간 안에서만(if day)', gate > win && gate < relief && held.indexOf('if day:', gate + 1) < 0);
check('파이썬 — 실패는 이름을 실음(answers, relief)',
  /errors\.append\('answers'\)/.test(held) && /errors\.append\('relief'\)/.test(held));
check('파이썬 — remind_window 가 08~20시, 업무일, 「조용히」 아님',
  /def remind_window\([\s\S]*?8 <= now\.hour < 20 and is_workday\(now\.date\(\)\) and not is_quiet\(\)/.test(tasks));

console.log(`\n${pass} 통과 · ${fails.length} 실패`);
if (fails.length) process.exit(1);
