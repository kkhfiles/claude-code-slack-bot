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
 * 보는 것
 * - 성공 뒤 새 DM 중단 결과 — 오류로 안 셈(사고 모양)
 * - 답 전에 새 DM 으로 끊김 — 지금처럼 오류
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
const { TurnErrorTally } = require(path.join(ROOT, 'dist', 'superseded-turn.js'));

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
  ok('답 전에 새 DM 으로 끊김은 오류', r.error === true);
  ok('답 전 중단은 「오류」로 판정', r.seen[0] === 'error');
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

if (fails.length) {
  console.error(`실패 ${fails.length}건`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('새 DM 중단 결과 판정 — 통과');
