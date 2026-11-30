/**
 * **명령 안내 줄은 DM 에 안 나간다** — 「`-stop` 중단 · `-reset` 새 세션 · `-plan` 계획 먼저 · `-help` 전체 명령어」
 * (`src/thread-hint.ts`, 2026-11-30 실장 결정). 채널 새 스레드에는 그대로 나가고, 명령 자체는 DM 에서도 동작한다.
 *
 *   npm run build
 *   npm run check:threadhint
 *
 * 세 가지를 본다.
 *   1. 고르는 규칙 — DM 은 끔, 채널 새 세션은 켬, 서랍 · 봇이 넘긴 차례 · 이미 낸 스레드 · 이어 가는 세션은 끔
 *   2. 소스에서 안내 줄을 올리는 곳이 그 규칙을 거치는지 — 규칙이 맞아도 올리는 쪽이 안 부르면 효과가 0이다
 *   3. 명령 해석은 그대로 — `-stop` · `-reset` · `-help` · `-plan` 을 DM 글로 넣어도 명령으로 읽는다
 *
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

const { wantThreadHint } = await import('../dist/thread-hint.js');

// ── 1. 고르는 규칙 ────────────────────────────────────────────────────────
const base = { isDM: false, isNewSession: true, drawer: false, pushed: false, shown: false };
ok('채널 새 세션 · 사람이 건 말 → 안내 줄 냄', wantThreadHint(base) === true);
ok('DM 새 세션 → 안 냄', wantThreadHint({ ...base, isDM: true }) === false);
ok('DM 이어 가는 세션 → 안 냄', wantThreadHint({ ...base, isDM: true, isNewSession: false }) === false);
ok('채널 이어 가는 세션 → 안 냄', wantThreadHint({ ...base, isNewSession: false }) === false);
ok('서랍 차례 → 안 냄', wantThreadHint({ ...base, drawer: true }) === false);
ok('봇이 넘긴 차례 → 안 냄', wantThreadHint({ ...base, pushed: true }) === false);
ok('이미 낸 스레드 → 안 냄', wantThreadHint({ ...base, shown: true }) === false);

// ── 2. 올리는 곳이 규칙을 거치나 ─────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf8');
const uses = src.split('\n').map((l, i) => [i, l]).filter(([, l]) => l.includes("'hint.threadStart'"));
ok('안내 줄을 올리는 곳이 있음(0곳이면 이 검사가 헛돎)', uses.length > 0);
for (const [i] of uses) {
  const before = src.split('\n').slice(Math.max(0, i - 8), i).join('\n');
  ok(`slack-handler.ts:${i + 1} 의 안내 줄이 wantThreadHint 안에서만 올라감`, /if \(wantThreadHint\(\{\s*isDM/.test(before));
}

// ── 3. 명령은 그대로 ─────────────────────────────────────────────────────
const { SlackHandler } = await import('../dist/slack-handler.js');
const P = SlackHandler.prototype;
ok('-stop 을 명령으로 읽음', P.isStopCommand.call({}, '-stop') === true);
ok('-reset 을 명령으로 읽음', P.isResetCommand.call({}, '-reset') === true);
ok('-help 를 명령으로 읽음', P.isHelpCommand.call({}, '-help') === true);
ok('-plan 을 명령으로 읽음', P.parsePlanCommand.call({}, '-plan 계획 세워 줘') !== null);

if (fails.length) {
  console.error(`✗ check:threadhint — ${fails.length}건 실패`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ check:threadhint — DM 에는 명령 안내 줄 없음 · 채널은 그대로 · 명령 해석 그대로');
}
