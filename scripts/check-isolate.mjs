/**
 * 검사를 하나씩 돌려도 운영 기록에 안 쓰나 — 공통 모듈(`lib/fresh-dist.mjs`)이 운영 자리를 임시 폴더로 돌리는지 잰다.
 *
 *   npm run check:isolate     (먼저 `npm run build`)
 *
 * 왜 — `npm test`(check-all)는 오류 기록과 관찰 기록을 검사마다 임시 파일로 넘기지만, `npm run check:xxx` 로 따로 돌리면
 * 그 값이 없어 운영 관찰 기록(`~/.claude/state/work-events.jsonl`)에 시험 줄이 쌓였다(11/26~12/02 미리 띄우기 줄
 * 1,303줄 중 1,066줄). 검사마다 막으면 새 검사 하나가 빠뜨린다 — 그래서 공통 모듈 한 곳에서 막고, 이 검사가 그 목록을 센다.
 *
 *   ① 목록 — 봇 코드(`src`)가 환경 변수로 받는 파일 · 폴더 자리(`…_FILE` · `…_DIR` · `…_STATE` · `…_REPO`)가 모두
 *      공통 모듈의 격리 목록이나 「일부러 안 돌림」 목록에 있다. 새 운영 자리를 만들고 목록에 안 넣으면 여기서 멈춘다.
 *   ② 실제로 — 가짜 집 폴더(`HOME` · `USERPROFILE`)에 운영 상태 폴더를 만들어 두고, 격리 환경 변수를 다 뺀 새 node 가
 *      공통 모듈을 부른 뒤 관찰 기록 · 오류 기록 · 크레딧 · 엔진 상태를 쓴다. 가짜 집 폴더에 아무 파일도 안 생기고,
 *      쓴 줄은 임시 폴더에 있어야 한다.
 *   ③ 변이 — 같은 일을 공통 모듈 없이 하면 가짜 집 폴더에 관찰 기록이 생긴다(②가 헛돌지 않는다는 증거).
 */
import './lib/fresh-dist.mjs';
import { ISOLATE_FILES, ISOLATE_DIRS, ISOLATE_SKIP } from './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

// ── ① 목록 ────────────────────────────────────────────────────────
/** 공통 모듈이 따로 다루는 것(엔진 상태 · 크레딧 장부). */
const HANDLED_ELSEWHERE = ['ENGINE_STATE_FILE', 'RATE_LIMIT_UNTIL_FILE', 'LLM_PLAYBOOK_CREDITS'];
/** 자리 이름 모양이지만 운영 기록이 아닌 것 — 기본값이 빈 글(꺼짐)이거나 코드 폴더. */
const NOT_STATE = {
  ASSISTANT_CONFIG_DIR: '기본값 빈 글(꺼짐)',
  BOT_ACTIVITY_DIR: '기본값 빈 글(꺼짐)',
  PREMIUM_SEAT_WORKER_DIR: '코드 폴더(읽기)',
  MYCELIUM_REPO: '코드 폴더(읽기)',
};
const known = new Set([...ISOLATE_FILES, ...ISOLATE_DIRS, ...ISOLATE_SKIP, ...HANDLED_ELSEWHERE, ...Object.keys(NOT_STATE)]);
const seen = new Set();
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.ts')) {
      for (const m of fs.readFileSync(p, 'utf-8').matchAll(/process\.env\.([A-Z][A-Z0-9_]*_(?:FILE|DIR|STATE|REPO))\b/g)) seen.add(m[1]);
    }
  }
};
walk(path.join(ROOT, 'src'));
ok(`src 에서 자리 환경 변수를 찾음 (${seen.size}개) — 찾는 규칙이 헛돌지 않음`, seen.size >= 20);
for (const k of [...seen].sort()) {
  ok(`${k} — 공통 모듈(lib/fresh-dist.mjs)의 ISOLATE_FILES · ISOLATE_DIRS · ISOLATE_SKIP 어디에도 없음`, known.has(k));
}
for (const k of [...ISOLATE_FILES, ...ISOLATE_DIRS]) {
  ok(`${k} — 격리 목록에 있는데 src 가 안 씀(지운 자리면 목록에서도 뺌)`, seen.has(k));
}

// ── ② 실제로 · ③ 변이 ────────────────────────────────────────────
const STRIP = new Set([...ISOLATE_FILES, ...ISOLATE_DIRS, ...HANDLED_ELSEWHERE]);
const FRESH = pathToFileURL(path.join(ROOT, 'scripts', 'lib', 'fresh-dist.mjs')).href;
const MARK = `isolate-probe-${process.pid}-${Date.now()}`;

/** 가짜 집에서 새 node 를 띄워 운영 자리 쓰기를 흉내 낸다. 가짜 집에 생긴 파일과 자식이 본 자리를 돌려준다. */
function probe(withGuard) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'isolate-home-'));
  fs.mkdirSync(path.join(home, '.claude', 'state', 'stanley'), { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of STRIP) delete env[k];
  const body = [
    withGuard ? `await import(${JSON.stringify(FRESH)});` : '',
    "const { createRequire } = await import('node:module');",
    `const require = createRequire(${JSON.stringify(path.join(ROOT, 'scripts', 'x.js'))});`,
    `const dist = (m) => require(${JSON.stringify(path.join(ROOT, 'dist'))} + '/' + m);`,
    `dist('board-queue.js').event(${JSON.stringify(MARK)});`,
    `const { errorCollector } = dist('error-collector.js'); errorCollector.add('check', ${JSON.stringify(MARK)});`,
    "const seen = {};",
    `for (const k of ${JSON.stringify([...STRIP])}) seen[k] = process.env[k] || null;`,
    // 임시 폴더는 자식이 끝날 때 지워지므로 쓴 줄은 자식이 읽어 알린다
    "const fs = await import('node:fs');",
    `let landed = false; try { landed = fs.readFileSync(process.env.WORK_EVENTS_FILE, 'utf-8').includes(${JSON.stringify(MARK)}); } catch {}`,
    "seen.__landed = landed;",
    "console.log(JSON.stringify(seen));",
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: ROOT, env, encoding: 'utf-8', timeout: 60_000 });
  const files = [];
  const list = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) list(p);
      else files.push(path.relative(home, p).replace(/\\/g, '/'));
    }
  };
  list(home);
  let seenEnv = {};
  try { seenEnv = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* 아래에서 실패로 셈 */ }
  fs.rmSync(home, { recursive: true, force: true });
  return { rc: r.status, err: (r.stderr || '').trim(), files, seenEnv };
}

const guarded = probe(true);
ok(`공통 모듈을 부른 자식이 끝까지 돎 — rc ${guarded.rc} ${guarded.err.split('\n').pop()}`, guarded.rc === 0);
ok(`공통 모듈을 부르면 가짜 집에 아무것도 안 생김 — ${guarded.files.join(', ')}`, guarded.files.length === 0);
const tmpRoot = path.resolve(os.tmpdir());
for (const k of STRIP) {
  const v = guarded.seenEnv[k];
  if (k === 'RATE_LIMIT_UNTIL_FILE') continue;   // 엔진 상태는 ENGINE_STATE_FILE 하나로 돌린다
  ok(`${k} 가 임시 폴더를 가리킴 — ${v}`, typeof v === 'string' && path.resolve(v).startsWith(tmpRoot + path.sep));
}
ok('관찰 기록 줄은 임시 파일에 들어감', guarded.seenEnv.__landed === true);

const bare = probe(false);
ok(`변이 — 공통 모듈 없이는 가짜 집에 관찰 기록이 생김(이 검사가 헛돌지 않음) — ${bare.files.join(', ') || '없음'}`,
  bare.files.includes('.claude/state/work-events.jsonl'));

if (fails.length) {
  console.error(`실패 ${fails.length}건\n`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exitCode = 1;
} else {
  console.log(`통과 — 검사 격리 (src 자리 환경 변수 ${seen.size}개 모두 목록에 있음 · 공통 모듈을 부르면 집 폴더에 안 씀`
    + ` · 없으면 씀(변이))`);
}
