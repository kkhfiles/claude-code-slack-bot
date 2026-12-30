/**
 * 커밋 걷기(`tasks.py commits`)의 경고가 봇 로그에 남나(work-assistant TSK-141.242). 슬랙도 네트워크도 안 탄다.
 *
 *   npm run check:harvest     (먼저 `npm run build`)
 *
 * 왜 재나 — 같은 명령에 붙은 카드 만들기는 실패해도 표준 오류에 한 줄만 쓰고 성공(0)으로 끝난다. 봇은 표준 출력이 있으면
 * 표준 오류를 안 읽어, 며칠째 카드가 안 만들어져도 로그에는 「커밋 없음」만 남았다.
 *
 * 보는 것 — 성공으로 끝나도 경고 줄이 WARN 으로 · 걷은 결과 줄은 그대로 INFO · 경고가 없으면 WARN 없음 · 경고 아닌 표준 오류는
 * 안 옮김 · 실패(2)면 실패 줄과 경고 둘 다 · 줄 수와 길이 상한. 진짜 `runCommitHarvest` 를 가짜 `tasks.py` 에 얹는다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-harvest-'));
// ⚠️ dist 를 부르기 **전에** 자리를 옮긴다 — 운영 장부를 안 건드리게
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'state');
process.env.WORK_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.BOT_ERRORS_FILE = path.join(TMP, 'errors.jsonl');
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');

const { config } = require(path.join(ROOT, 'dist', 'config.js'));
const { AssistantScheduler } = require(path.join(ROOT, 'dist', 'assistant-scheduler.js'));
fs.mkdirSync(path.join(TMP, 'bin'), { recursive: true });
config.workAssistant.root = TMP;

const fails = [];
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
};

/** 가짜 `tasks.py` 로 한 번 걷고 남은 로그를 돌려준다. */
async function run(out, err, code = 0) {
  fs.writeFileSync(path.join(TMP, 'bin', 'tasks.py'), [
    'import sys',
    "assert sys.argv[1:] == ['commits'], sys.argv",
    `sys.stdout.write(${JSON.stringify(out)})`,
    `sys.stderr.write(${JSON.stringify(err)})`,
    `sys.exit(${code})`, ''].join('\n'), 'utf-8');
  const logs = [];
  const s = Object.create(AssistantScheduler.prototype);
  s.logger = { info: (m) => logs.push(['INFO', m]), warn: (m) => logs.push(['WARN', m]), error: (m) => logs.push(['ERROR', m]), debug() {} };
  await s.runCommitHarvest();
  return logs;
}

const CARD = '⚠️ 프로젝트 할 일을 카드로 못 올림 — ValueError 없는 단계';
eq('★ 성공으로 끝나도 경고가 남음', await run('커밋 없음\n', `${CARD}\n`),
  [['INFO', 'Commit harvest — 커밋 없음'], ['WARN', `Commit harvest warning — ${CARD}`]]);
eq('걷은 것이 있고 링크 줄이 붙어도 같음', await run('커밋 TSK-1(2)\n🗂 http://x\n', `${CARD}\n`),
  [['INFO', 'Commit harvest — 커밋 TSK-1(2)'], ['WARN', `Commit harvest warning — ${CARD}`]]);
eq('경고가 없으면 예전 그대로', await run('커밋 TSK-1(2)\n', ''), [['INFO', 'Commit harvest — 커밋 TSK-1(2)']]);
eq('경고가 아닌 표준 오류는 안 옮김', await run('커밋 없음\n', 'DeprecationWarning: x\n\n'), [['INFO', 'Commit harvest — 커밋 없음']]);
eq('쓰기 실패(2)와 경고가 함께', await run('커밋 없음 · 쓰기 실패 TSK-2\n', `${CARD}\n`, 2),
  [['WARN', 'Commit harvest failed — 커밋 없음 · 쓰기 실패 TSK-2'], ['WARN', `Commit harvest warning — ${CARD}`]]);
{
  const got = await run('커밋 없음\n', `⚠️ ${'가'.repeat(900)}\n`.repeat(9));
  eq('줄 수와 길이 상한', [got.length, Math.max(0, ...got.slice(1).map(([, m]) => m.length)) <= 330], [6, true]);
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 — 못 지워도 실패 아님 */ }
if (fails.length) {
  console.log(`실패 ${fails.length}건\n`);
  for (const f of fails) console.log(`  ✗ ${f}`);
} else console.log('통과 — 커밋 걷기 경고 (성공으로 끝나도 경고 줄이 로그에 · 없으면 예전 그대로)');
process.exit(fails.length ? 1 : 0);
