/**
 * 막힌 메일 차례가 빈 머리 줄을 올리지 않나.
 *
 *   npm run check:mailheld
 *
 * 왜 재나 — 12/21 08:06~09:35 에 모든 엔진이 막힌 동안 답 없는 「📬 새 메일 — …」 한 줄이 10분마다 열 번 나갔다. 폴러는 표시를
 * 안 옮기고 풀린 뒤 다시 읽으므로 그 줄은 정보가 없다. 반대로 **폴러가 표시를 옮기는 차례는 답이 비어도 머리 줄이 나가야 한다** —
 * 안 나가면 그 메일이 자국 없이 사라진다. 두 곳이 같은 판정(`mailReadsAgain`)을 쓰는지도 본다. 슬랙도 세션도 안 부른다.
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-mailheld-'));
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.WORK_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.ASSISTANT_DM_CHANNEL = 'D_ME';
process.env.BOT_ALLOW_USERS = process.env.ALLOW_USERS = 'U_ME';
process.env.ALERT_ROUTE_DESK = 'off';
const { config } = require(path.join(ROOT, 'dist', 'config.js'));
config.assistant.dmChannel = 'D_ME';
config.bot.allowUsers = ['U_ME'];
const { SlackHandler } = require(path.join(ROOT, 'dist', 'slack-handler.js'));

const fails = [];
let pass = 0;
const ok = (name, cond, got) => {
  if (cond) { pass++; return; }
  fails.push(`${name} — 받음 ${JSON.stringify(got)}`);
};

async function turn(sink, reply = '', opts = {}) {
  const posted = [];
  const h = Object.assign(Object.create(SlackHandler.prototype), {
    app: { client: { chat: { postMessage: async (m) => { posted.push(m.text); return { ts: '1.1' }; } } } },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    handleMessage: async (event, say) => { if (reply) await say(reply); Object.assign(event.outcomeSink, sink); },
  });
  const out = await h.askFromBoard('[메일] 후보 1건', '📬 새 메일 — 「제목」', '', undefined,
    { single: true, noWeb: true, mailRoute: true, ...opts });
  return { posted, out };
}

const held = { outcome: 'limited', engine: 'claude', writeRan: false, steps: [] };
let r = await turn(held);
ok('막혀서 답이 없으면 아무것도 안 올림', r.posted.length === 0, r.posted);
ok('결과는 그대로 돌려줌 — 폴러가 표시를 안 옮기게', r.out.outcome === 'limited' && r.out.writeRan === false, r.out);
r = await turn({ ...held, outcome: 'overload' });
ok('과부하도 같음', r.posted.length === 0, r.posted);
r = await turn({ ...held, writeRan: true });
ok('쓰다가 막힌 차례는 표시가 옮겨지므로 머리 줄이 나감', r.posted.length === 1, r.posted);
r = await turn({ ...held, engine: 'agy-gemini' });
ok('다른 엔진이 답하고 몫을 남긴 차례도 나감', r.posted.length === 1, r.posted);
r = await turn(held, '한도에 걸리기 전까지 본 것이에요');
ok('막혔어도 답이 있으면 나감', r.posted.length === 1 && r.posted[0].includes('본 것'), r.posted);
r = await turn({ outcome: 'ok' });
ok('잘 끝났는데 답이 비면 머리 줄만 — 메일이 자국 없이 사라지지 않게', r.posted.length === 1, r.posted);
r = await turn({ outcome: 'error' });
ok('터진 차례도 나감', r.posted.length === 1, r.posted);
r = await turn(held, '', { mailRoute: false });
ok('메일 폴러가 아닌 한 통 차례는 그대로', r.posted.length === 1, r.posted);

const sched = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
ok('폴러가 같은 판정으로 표시를 안 옮김', /if \(out && mailReadsAgain\(out\)\) \{/.test(sched), '');

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.error(`실패 ${fails.length}건\n`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`통과 ${pass} — 막힌 메일 차례는 빈 머리 줄을 안 올림, 표시가 옮겨지는 차례는 그대로`);
process.exit(0);
