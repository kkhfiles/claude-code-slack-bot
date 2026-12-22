/**
 * 새 DM 이 끊은 앞 차례가 이미 성공했으면 「❌ 오류 발생」으로 끝내지 않는다(사고 ic-20261214-1).
 *
 *   npm run check:superseded
 *
 * 왜 재나 — 2026-12-11 08:40 같은 스레드에 새 DM 이 오자 봇이 앞 차례를 끊었다(`interrupt`). 앞 차례는 이미
 * 답을 다 써서 `success` 결과가 먼저 왔고, 0.54초 뒤 SDK 래퍼가 중단 예외를 `error_timeout`(`aborted`) 결과로
 * 하나 더 만들었다. 봇은 `is_error` 만 보고 오류로 세어 답 「이제 떴어요」와 「❌ 오류 발생」이 같이 나갔다.
 * 그래서 그 차례의 결과 두 건을 그대로 다시 흘려 본다(증상이 났던 모양).
 *
 * 2026-12-15 13:15 — 앞 차례가 업무 등록(TSK-191)과 일정 조사를 하다 답 전에 끊겨 「❌ 오류 발생」만 남았다.
 * 등록은 됐는데 실장님은 실패로 읽었고, 끊긴 차례의 ❌ 반응이 새 메시지에 붙었다(대화마다 메시지 자리가 하나).
 *
 * 보는 것
 * - 성공 뒤 새 DM 중단 결과 — 오류로 안 셈(사고 모양)
 * - 답 전에 새 DM 으로 끊김 — 오류로 안 세고 다음 차례가 이어 받음(12/15 모양), 앞 말씀과 이미 한 쓰기를 넘김
 * - 새 DM 이 없는데 온 중단 결과, 성공 뒤 실제 실행 오류 — 지금처럼 오류
 * - 배선 — 끊을 때 표시하고 사유를 남기며, 결과 처리에서 이 판정을 거친 뒤에만 오류로 셈
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TurnErrorTally, supersededNote } = require(path.join(ROOT, 'dist', 'superseded-turn.js'));

const fails = [];
const ok = (name, cond) => { if (!cond) fails.push(name); };

// 12/11 08:40:30 봇 로그의 결과 두 건 그대로(앞은 `success`, 0.54초 뒤 `sdk-handler` 가 만든 중단 결과)
const SUCCESS = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 1.7455787, duration_ms: 58324, result: '이제 떴어요. 이번엔 진짜로요 🎉' };
const ABORTED = { type: 'result', subtype: 'error_timeout', is_error: true, total_cost_usd: 0, duration_ms: 0, result: 'aborted' };
const REAL_ERROR = { type: 'result', subtype: 'error', is_error: true, result: 'API Error: 500' };

/** 결과를 차례대로 흘려 차례가 오류로 끝나는지 돌려준다 — 핸들러가 하는 일과 같은 순서 */
function replay(results, superseded) {
  const tally = new TurnErrorTally();
  const seen = results.map((r) => tally.see(r, superseded));
  return { error: tally.error, seen };
}

{
  const r = replay([SUCCESS, ABORTED], true);
  ok('성공 뒤 새 DM 중단 결과는 오류로 안 셈(사고 모양)', r.error === false);
  ok('중단 결과는 「성공 뒤 중단」으로 판정', r.seen[1] === 'abort-after-success');
}
{
  const r = replay([ABORTED], true);
  ok('답 전에 새 DM 으로 끊김은 오류로 안 셈(12/15 모양)', r.error === false);
  ok('답 전 중단은 「끊김」으로 판정', r.seen[0] === 'superseded');
}
{
  // 12/15 13:15 모양 — 업무 등록은 끝났고 진행 로그를 쓰던 중에 끊김
  const steps = [
    { id: 'a', name: 'Bash', input: 'python -X utf8 bin/tasks.py find "정부과제"', done: true },
    { id: 'b', name: 'Bash', input: 'python -X utf8 bin/tasks.py add --title "2027-SW-02 정부과제 제안 대응 계획"', done: true, write: true },
    { id: 'c', name: 'Bash', input: 'python -X utf8 bin/tasks.py log --id TSK-191 --text "[일정 조사] …"', done: false, write: true },
  ];
  const note = supersededNote([{ captureId: 'c', text: '구체적인 일정 찾아보고 대응 계획 마련해야하니까 업무로 등록해둘 것.', steps }]);
  ok('넘김 메모에 앞 말씀 원문', note.includes('「구체적인 일정 찾아보고 대응 계획 마련해야하니까 업무로 등록해둘 것.」'));
  ok('넘김 메모에 끝난 쓰기는 「완료」', note.includes('- 완료 · Bash · python -X utf8 bin/tasks.py add'));
  ok('넘김 메모에 결과 못 받은 쓰기는 「결과 모름」', note.includes('- 결과 모름 · Bash · python -X utf8 bin/tasks.py log'));
  ok('넘김 메모에 읽기는 안 실음', !note.includes('tasks.py find'));
  ok('넘김 메모가 두 말씀에 함께 답하라고 함', note.includes('어디까지 했는지 한 줄로 함께 알린다'));
  ok('이어받은 말씀이 없으면 메모 없음', supersededNote([]) === '');
  ok('쓰기 없이 끊긴 차례도 앞 말씀은 넘김', supersededNote([{ captureId: 'c', text: '보통 몇 명이 필요할까?', steps: [steps[0]] }]).includes('그 차례가 한 쓰기 — 없음'));
}
{
  const r = replay([SUCCESS, ABORTED], false);
  ok('새 DM 이 없는데 온 중단 결과는 오류', r.error === true);
}
{
  const r = replay([SUCCESS, REAL_ERROR], true);
  ok('성공 뒤 실제 실행 오류는 오류', r.error === true);
}
{
  const r = replay([SUCCESS], false);
  ok('성공만 온 차례는 오류 아님', r.error === false && r.seen[0] === 'ok');
}
{
  // 결과가 둘인 스트림(하위 에이전트를 뒤에 돌린 차례) — 둘째가 실제 오류면 그대로 오류
  const r = replay([SUCCESS, { ...SUCCESS }, REAL_ERROR], true);
  ok('결과가 여럿이어도 실제 오류는 오류', r.error === true);
}

// 배선 — 끊는 자리와 결과 처리가 이 판정을 쓰는지 글자로 본다
const src = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
ok('배선: 새 DM 이 앞 차례를 끊을 때 표시', /supersededTurns \?\?= new WeakSet\(\)\)\.add\(existingProcess\)/.test(src));
ok('배선: 끊은 사유를 로그에 남김', /새 DM 으로 앞 차례를 끊음/.test(src));
ok('배선: 결과 처리가 판정을 거침', /errorTally\.see\(resultEvent, this\.supersededTurns\?\.has\(cliProcess\)/.test(src));
ok('배선: 오류 블록이 판정 결과로만 열림', /if \(verdict === 'error'\) \{\s*cliError = true;/.test(src));
ok('배선: 끊을 때 앞 말씀을 넘김 메모로', src.includes('const cutNote = supersededNote(carried);'));
ok('배선: 넘김 메모가 대체 엔진 셋(Claude API, GPT, agy)의 말에도 실림', (src.match(/a\.cutNote/g) ?? []).length === 4);
ok('배선: 넘김 메모가 세션 프롬프트에 실림', src.includes('const sessionPrompt = [event.replayNote, ledgerNote(served), controlHead, unseen, ledgerDelta, cutNote,'));
// 차례 안의 반응은 자기 메시지(`myMsg`)에만 — 대화 자리로 달면 새 DM 이 끊은 뒤 새 메시지에 붙는다(12/15 already_reacted)
const turnBody = src.slice(src.indexOf('const myMsg: MsgRef'), src.indexOf('private getToolReactionEmoji'));
ok('배선: 차례의 반응은 자기 메시지에만', turnBody.length > 0
  && !/updateMessageReaction\(sessionKey, [^,)]+\)|(add|remove)AnchorReaction\(sessionKey\)/.test(turnBody));
ok('배선: 끊긴 차례가 새 차례의 손잡이를 안 지움', src.includes('if (!turnHandle || this.activeProcesses.get(sessionKey) === turnHandle) this.activeProcesses.delete(sessionKey);'));
ok('배선: 끊겨 터진 차례는 실패 표시를 안 남김', /if \(cutThrown\) \{\s*this\.logger\.info/.test(src));

if (fails.length) {
  console.error(`실패 ${fails.length}건`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('새 DM 중단 결과 판정 — 통과');
