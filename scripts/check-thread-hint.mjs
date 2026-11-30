/**
 * **명령 안내 줄은 어디에도 안 나간다** — 「`-stop` 중단 · `-reset` 새 세션 · `-plan` 계획 먼저 · `-help` 전체 명령어」.
 * 2026-11-30 실장 결정: DM 에서 빼고(오전), 같은 날 채널에서도 뺌(「채널안내 — 채널도」). 명령 자체는 그대로 동작한다.
 *
 *   npm run build
 *   npm run check:threadhint
 *
 * 두 가지를 본다.
 *   1. 소스 어디에도 안내 줄을 올리는 곳이 없음 — 메시지 키와 문구 둘 다
 *   2. 명령 해석은 그대로 — `-stop` · `-reset` · `-help` · `-plan` 을 글로 넣어도 명령으로 읽는다
 *
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

// ── 1. 올리는 곳이 없다 ──────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const files = fs.readdirSync(srcDir, { recursive: true }).filter((f) => String(f).endsWith('.ts'));
ok('src 의 .ts 를 찾음(0개면 이 검사가 헛돎)', files.length > 20);
for (const f of files) {
  const body = fs.readFileSync(path.join(srcDir, String(f)), 'utf8');
  ok(`${f} 에 안내 줄 메시지 키(hint.threadStart) 없음`, !body.includes('hint.threadStart'));
  ok(`${f} 에 안내 줄 문구 없음`, !/`-stop` 중단 · `-reset` 새 세션/.test(body));
}

// ── 2. 명령은 그대로 ─────────────────────────────────────────────────────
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
  console.log(`✓ check:threadhint — 명령 안내 줄을 올리는 곳 없음(${files.length}파일) · 명령 해석 그대로`);
}
