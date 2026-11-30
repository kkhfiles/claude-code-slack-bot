/**
 * **스레드 댓글 「이어서」는 세션 고르기 목록을 열지 않는다** (2026-11-30).
 *
 * 11/30 11:38 실장이 세나의 「멈춘 일」 알림 스레드(첫 글 11:23)에 「이어서」를 달았더니, 봇이 이를
 * `-r` 과 같은 말로 읽어 세션 고르기 목록을 열었다. 5분 뒤 그 목록이 「세션 목록 만료」로 바뀌었고,
 * 세나 세션에는 아무것도 안 갔다. 대시 없는 말(「이어서」·「계속」·「resume」 …)은 스레드 안에서는
 * 그 스레드에 하는 말이라 일반 답으로 넘기고, 목록은 맨 위 글과 대시 명령(`-r`)에서만 연다.
 *
 *   npm run build
 *   npm run check:resumepicker
 *
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

const { SlackHandler } = await import('../dist/slack-handler.js');
const parse = (text, threadTs, ts) => SlackHandler.prototype.parseResumeCommand.call({}, text, threadTs, ts);

// ── 1. 증상 그대로 — 멈춘 일 알림 스레드에 단 「이어서」(11/30 로그의 그 이벤트) ──
const noticeThread = '1796005438.004219';
const reply = '1796006325.926829';
ok('알림 스레드 댓글 「이어서」는 목록을 안 엶', parse('이어서', noticeThread, reply) === null);
for (const w of ['계속', '계속하자', '다시', '진행', 'resume', 'continue', 'keep going', 'ㄱㄱ']) {
  ok(`스레드 댓글 「${w}」도 목록을 안 엶`, parse(w, noticeThread, reply) === null);
}

// ── 2. 지나치게 막지 않는다 ──────────────────────────────────────────────
ok('맨 위 글 「이어서」는 그대로 목록', parse('이어서', undefined, reply)?.mode === 'picker');
ok('맨 위 글 「계속」은 그대로 목록', parse('계속', undefined, reply)?.mode === 'picker');
ok('스레드 첫 글 자신(thread_ts = ts)은 맨 위 글로 봄', parse('이어서', reply, reply)?.mode === 'picker');
ok('스레드 안 `-r` 은 그대로 목록', parse('-r', noticeThread, reply)?.mode === 'picker');
ok('스레드 안 `-resume` 은 그대로 목록', parse('-resume', noticeThread, reply)?.mode === 'picker');
ok('스레드 안 `-c` 는 그대로 이어 가기', parse('-c', noticeThread, reply)?.mode === 'continue');

// ── 3. handleMessage 가 이벤트의 스레드를 넘긴다 — 안 넘기면 1이 통과해도 실제로는 그대로 ──
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf8');
const calls = [...src.matchAll(/this\.parseResumeCommand\(([^)]*)\)/g)].map((m) => m[1]);
ok('parseResumeCommand 부르는 곳을 찾음(0개면 이 검사가 헛돎)', calls.length > 0);
for (const args of calls) {
  ok(`parseResumeCommand(${args}) 가 thread_ts 와 ts 를 넘김`, /thread_ts/.test(args) && /\bts\b/.test(args.replace(/thread_ts/g, '')));
}

if (fails.length) {
  console.error(`✗ check:resumepicker — ${fails.length}건 실패`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`✓ check:resumepicker — 스레드 댓글은 목록을 안 엶 · 맨 위 글과 대시 명령은 그대로(부르는 곳 ${calls.length})`);
}
