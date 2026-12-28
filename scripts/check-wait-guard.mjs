#!/usr/bin/env node
/**
 * 답 차례 안의 긴 기다림을 막는 훅 — `src/wait-guard.ts`(사고 ic-20261223-3).
 *
 *   npm run build
 *   npm run check:waitguard
 *
 * 12월에 실제로 부른 명령의 모양으로 본다 — 막을 것(45초, 60초, 75초, 10초씩 50번)과 보낼 것(짧은 확인, 파일로 쓰는 코드,
 * 글 속의 낱말, 뒤로 보낸 것). 스위치가 꺼지면 아무것도 안 막는지, 훅이 DM 세션 옵션에 실리는지도 본다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const W = require(path.join(ROOT, 'dist', 'wait-guard.js'));
const { LABEL_HOOKS } = require(path.join(ROOT, 'dist', 'internal-labels.js'));
const { controlOn } = require(path.join(ROOT, 'dist', 'control-switch.js'));

const fails = [];
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}: ${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`);
};
const wait = (command, more = {}) => W.waitSeconds({ command, ...more });

// 1. 막을 것 — 12월 세나 대화 세션이 실제로 부른 모양
const LAUNCH = "cd $W && python -X utf8 - <<'EOF'\ns = s.replace(\"a\", 'b')\nEOF\nnohup python -X utf8 run.py > run.out 2>&1 &\nsleep 45; cat progress.log";
const LONG = [
  ['12/18 17:24 띄우고 45초', LAUNCH, {}, 45],
  ['60초 사이 두고 세기', 'date; grep -c "^  - " "$J/a.log"; sleep 60; date', { timeout: 120000 }, 60],
  ['괄호로 띄우고 75초', '(nohup python -X utf8 gpt.py > run.out 2>&1 &) ; sleep 75; tail -4 progress.log', { timeout: 200000 }, 75],
  ['10초씩 50번', 'for i in $(seq 1 50); do sleep 10; S=$(python -X utf8 a.py status); case "$S" in *done*) break;; esac; done', { timeout: 560000 }, 500],
  ['5초씩 110번(제한 시간이 더 김)', "for i in $(seq 1 110); do grep -q '\"type\":\"result\"' run2.jsonl && break; sleep 5; done; date", { timeout: 600000 }, 550],
  ['반복이 제한 시간보다 길면 제한 시간', 'for i in {1..54}; do sleep 10; done', { timeout: 300000 }, 300],
  ['끝이 없는 반복은 기본 제한 시간', 'until grep -q ok run.log; do sleep 2; done', {}, 120],
  ['C 꼴 반복', 'for ((i=0; i<20; i++)); do sleep 3; done', {}, 60],
  ['분 단위', 'make && sleep 1m', {}, 60],
  ['앞 반복이 끝난 뒤의 기다림은 안 곱함', 'for i in 1 2 3; do echo $i; done; sleep 40', {}, 40],
  ['뒤로 띄운 묶음 다음의 기다림은 셈', '(nohup x > a 2>&1 &) && sleep 75', {}, 75],
  ['PowerShell', 'Start-Process x; Start-Sleep -Seconds 40; Get-Content a.log', {}, 40],
];
for (const [name, c, more, want] of LONG) eq(name, wait(c, more), want);

// 2. 보낼 것
const SHORT = [
  ['짧은 확인 되풀이', "for i in $(seq 20); do grep -q '10%' progress.log && break; sleep 0.5; done", {}, 10],
  ['20초', 'cd P:/x; sleep 20; python -X utf8 bin/stanley_sessions.py', {}, 20],
  ['파일로 쓰는 코드 안', "cat > wait.sh <<'EOF'\nsleep 600\nEOF\nbash -n wait.sh", {}, 0],
  ['업무 기록 글 안', 'python -X utf8 bin/tasks.py log --id TSK-141 --text "답 차례; sleep 45 로 기다림"', {}, 0],
  ['찾는 낱말', "grep -rn 'x; sleep 60' src; rg sleep 60", {}, 0],
  ['뒤로 보낸 기다림', '(sleep 600; python x.py) & echo ok; sleep 300 & echo ok', {}, 0],
  ['뒤로 보낸 반복', 'for i in $(seq 50); do sleep 10; done &\necho ok', {}, 0],
  ['출력을 돌려 뒤로 보낸 반복', 'for i in $(seq 50); do sleep 10; done > a.log 2>&1 &', {}, 0],
  ['묶음째 뒤로 보낸 반복', '(for i in $(seq 50); do sleep 10; done; x) > a 2>&1 &', {}, 0],
  ['이어진 명령째 뒤로 보냄', 'sleep 60 && x $(y) > a 2>&1 &', {}, 0],
  ['줄을 읽는 반복은 횟수를 몰라 한 번', 'while IFS= read -r f; do sleep 1; done < l; cat l | while read f; do sleep 1; done', {}, 2],
  ['뒤에서 도는 명령', 'sleep 600; cat a.log', { run_in_background: true }, 0],
  ['PowerShell 밀리초', 'Start-Sleep -Milliseconds 500', {}, 0.5],
  ['횟수를 모르는 목록은 한 번', 'for f in *.log; do sleep 1; done', {}, 1],
  ['명령이 없음', undefined, {}, 0],
];
for (const [name, c, more, want] of SHORT) eq(name, wait(c, more), want);

// 3. 훅 — 켜졌을 때만, 긴 것만, 셸만 막음
const ask = (command, on = true, tool_name = 'Bash') =>
  W.waitGuardHook({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command } }, () => on);
{
  const out = (await ask(LAUNCH)).hookSpecificOutput;
  eq('막음', [out?.hookEventName, out?.permissionDecision], ['PreToolUse', 'deny']);
  if (!/길게는 45초/.test(out?.permissionDecisionReason) || !/stanley_send\.py --at/.test(out.permissionDecisionReason)) {
    fails.push(`까닭 글에 시간이나 예약 명령이 없음: ${out?.permissionDecisionReason}`);
  }
  eq('스위치 꺼짐 — 그대로', await ask(LAUNCH, false), {});
  eq('기준 바로 아래 — 그대로', await ask('sleep 29'), {});
  eq('기준 — 막음', (await ask('sleep 30')).hookSpecificOutput?.permissionDecision, 'deny');
  eq('다른 도구 — 그대로', await ask(LAUNCH, true, 'Write'), {});
  eq('입력이 깨짐 — 그대로', await W.waitGuardHook(null, () => true), {});
  eq('스위치 판정이 터짐 — 그대로', await W.waitGuardHook(
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 60' } }, () => { throw new Error('x'); }), {});
}

// 4. 스위치는 파일의 `true` 일 때만
{
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wait-guard-')), 'sena-switches.json');
  eq('파일 없음 — 꺼짐', controlOn(W.WAIT_GUARD, f), false);
  fs.writeFileSync(f, JSON.stringify({ [W.WAIT_GUARD]: true }));
  eq('켜짐', controlOn(W.WAIT_GUARD, f), true);
  fs.rmSync(path.dirname(f), { recursive: true });
}

// 5. 배선 — 답 번호 점검(Stop)은 그대로 있고, DM 세션이 이 묶음을 쓴다
eq('Stop 훅이 그대로', W.DM_HOOKS.Stop, LABEL_HOOKS.Stop);
eq('지문에 찍히는 모양', JSON.parse(JSON.stringify(W.DM_HOOKS)), { Stop: [{ hooks: [null] }], PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [null] }, { matcher: 'mcp__.*', hooks: [null] }] });
if (!/isDM \? \{ hooks: DM_HOOKS \}/.test(fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8'))) fails.push('DM 세션 옵션에 훅이 안 실림');

if (fails.length) {
  console.error(`실패 ${fails.length}건:\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
console.log('check:waitguard — 통과');
