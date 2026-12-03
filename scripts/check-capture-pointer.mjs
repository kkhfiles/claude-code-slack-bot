/**
 * 겹친 두 차례가 서로의 캡처 가리킴을 덮거나 지우지 않는가 — 슬랙도 네트워크도 안 탄다.
 *
 *   npm run check:capptr     (먼저 `npm run build`)
 *
 * **왜 있나.** 봇은 차례마다 캡처 id 를 가리킴 파일에 적고 세션은 `WORK_ASSISTANT_CAPTURE_FILE` 로 받은 경로에서
 * 읽는다(업무 비서 `tasks.py` 의 `_capture_id`). 가리킴이 대화방마다 하나라, 같은 DM 방의 다른 스레드 차례 둘이
 * 겹치면 뒤 차례가 앞 차례의 id 를 덮고 앞 차례의 차례 끝이 그 파일을 지웠다 — 뒤 차례는 가리킴 없이 돌아 자기
 * 캡처를 못 닫았다(11/30 캡처 5c40c485). 겹친 동안 앞 차례의 쓰기는 뒤 차례의 캡처를 닫을 수 있었다.
 * 2026-12-03 부터 가리킴은 대화 세션(`sessionKey`)마다 하나이고, 지우기는 자기가 쓴 값일 때만 한다.
 *
 * 보는 것 넷.
 * - 경로 — 같은 대화 세션은 차례마다 같은 경로(미리 띄운 세션의 지문이 안 갈림), 같은 방의 다른 스레드는 다른 경로,
 *   이름은 재시작 검사(`scripts/restart.mjs`)가 훑는 `work-capture-*.json`
 * - 겹친 두 스레드(11/30 사고 순서) — A 쓰기 → B 쓰기 → A 끝 → B 세션이 여전히 자기 id 를 읽고, 겹친 동안 A 세션이
 *   읽는 값은 A 의 id. 읽기는 진짜 `tasks.py` 의 `_capture_id` 로(세션이 띄울 때 굳은 경로 그대로)
 * - 같은 세션에서 끊고 들어온 차례 — 끊긴 앞 차례의 늦은 차례 끝이 뒤 차례의 값을 안 지움
 * - 배선 — 대화 처리기가 대화 세션 열쇠로 쓰고, 넘기고, 자기 id 로 지움
 *
 * 변이 시험 — `slack-handler.ts` 에서 열쇠를 `channel` 로 되돌리면 배선이, `clearCapturePointer` 의 비교를 빼면
 * 끊고 들어온 차례가 실패해야 한다.
 *
 * **운영 가리킴 폴더(`~/.claude/state`)와 캡처 큐를 안 건드린다** — `WORK_CAPTURE_STATE_DIR`, `WORK_ASSISTANT_HOME` 을
 * 임시 폴더로 돌린다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSIST = process.env.WORK_ASSISTANT_DIR || path.join(path.dirname(ROOT), 'work-assistant');
const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'capptr-'));
const DIR = path.join(TMP, 'state');
const HOME = path.join(TMP, 'home');
fs.mkdirSync(HOME, { recursive: true });
fs.copyFileSync(path.join(ASSIST, 'config.json'), path.join(HOME, 'config.json'));
process.env.WORK_CAPTURE_STATE_DIR = DIR;

/** 세션이 읽는 값 — 띄울 때 굳은 경로(`file`)로 진짜 `tasks.py` 의 `_capture_id` 를 부른다. */
function sessionReads(file) {
  const env = { ...process.env, WORK_ASSISTANT_HOME: HOME, WORK_ASSISTANT_STATE: HOME,
    WORK_ASSISTANT_CAPTURE_FILE: file, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.WORK_ASSISTANT_CAPTURE;
  const r = spawnSync('python', ['-X', 'utf8', '-c',
    "import sys; sys.path.insert(0, 'bin'); import tasks; print(tasks._capture_id())"],
  { cwd: ASSIST, env, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`tasks._capture_id 실패: ${r.stderr}`);
  return r.stdout.trim();
}

try {
  const { capturePointer, writeCapturePointer, clearCapturePointer } =
    await import(new URL('../dist/capture-pointer.js', import.meta.url).href);
  const { CliHandler } = await import(new URL('../dist/cli-handler.js', import.meta.url).href);
  // 대화 처리기와 같은 열쇠 — 사람, 대화방, 스레드(DM 최상위는 `direct`). 가짜 아이디만 쓴다.
  const keyOf = (thread) => CliHandler.prototype.getSessionKey.call(null, 'U0TEST', 'D0TEST', thread);
  const kDirect = keyOf(undefined);
  const kA = keyOf('1700000000.000100');
  const kB = keyOf('1700000000.000200');

  // ---------- 경로 ----------
  eq('같은 대화 세션은 차례마다 같은 경로', capturePointer(kA) === capturePointer(kA), true);
  eq('같은 방의 다른 스레드는 다른 경로', capturePointer(kA) === capturePointer(kB), false);
  eq('스레드와 방 최상위도 다른 경로', capturePointer(kA) === capturePointer(kDirect), false);
  eq('가리킴 폴더는 WORK_CAPTURE_STATE_DIR', path.dirname(capturePointer(kA)), DIR);
  eq('이름은 재시작 검사가 훑는 모양', /^work-capture-[A-Za-z0-9_-]+\.json$/.test(path.basename(capturePointer(kA))), true);

  // ---------- 겹친 두 스레드 (11/30 사고 순서) ----------
  // 세션 환경은 띄울 때 굳는다 — 각 차례가 넘긴 경로를 들고 읽는다
  const fileA = capturePointer(kA);
  const fileB = capturePointer(kB);
  writeCapturePointer(kA, 'cap-A');          // 1. 차례 A 시작
  writeCapturePointer(kB, 'cap-B');          // 2. 차례 B 시작(A 가 아직 돎)
  eq('겹친 동안 A 세션은 A 의 id 를 읽는다', sessionReads(fileA), 'cap-A');
  eq('겹친 동안 B 세션은 B 의 id 를 읽는다', sessionReads(fileB), 'cap-B');
  clearCapturePointer(kA, 'cap-A');          // 3. A 끝
  eq('A 가 끝난 뒤에도 B 세션은 자기 id 를 읽는다', sessionReads(fileB), 'cap-B');
  eq('A 가 끝나면 A 의 가리킴은 비었다', sessionReads(fileA), '');
  clearCapturePointer(kB, 'cap-B');          // 4. B 끝
  eq('B 가 끝나면 B 의 가리킴도 비었다', fs.existsSync(fileB), false);

  // ---------- 같은 세션에서 끊고 들어온 차례 ----------
  writeCapturePointer(kDirect, 'cap-1');     // 앞 차례
  writeCapturePointer(kDirect, 'cap-2');     // 사람이 새 말로 앞 차례를 끊고 들어옴
  clearCapturePointer(kDirect, 'cap-1');     // 끊긴 앞 차례의 차례 끝이 늦게 옴
  eq('끊긴 앞 차례의 차례 끝이 뒤 차례의 값을 안 지운다', sessionReads(capturePointer(kDirect)), 'cap-2');
  clearCapturePointer(kDirect, 'cap-2');
  eq('뒤 차례가 끝나면 지운다', fs.existsSync(capturePointer(kDirect)), false);

  // 캡처가 없는 차례 — 시작에 비우고, 끝에서 뒤 차례의 값은 안 지운다
  writeCapturePointer(kDirect, 'cap-3');
  writeCapturePointer(kDirect, '');
  eq('캡처 없는 차례는 앞 값을 물려받지 않는다', fs.existsSync(capturePointer(kDirect)), false);
  clearCapturePointer(kDirect, '');
  writeCapturePointer(kDirect, 'cap-4');
  clearCapturePointer(kDirect, '');
  eq('캡처 없는 차례의 늦은 끝이 뒤 차례의 값을 안 지운다', sessionReads(capturePointer(kDirect)), 'cap-4');
  // 못 읽는 파일은 누구의 것도 아니다
  fs.writeFileSync(capturePointer(kDirect), '{깨짐');
  clearCapturePointer(kDirect, 'cap-5');
  eq('깨진 가리킴은 지운다', fs.existsSync(capturePointer(kDirect)), false);
  clearCapturePointer(kDirect, 'cap-5');     // 없는 파일 — 아무 일 없음

  // ---------- 배선 ----------
  const src = fs.readFileSync(path.join(ROOT, 'dist', 'slack-handler.js'), 'utf8');
  eq('차례 시작에 대화 세션 열쇠로 쓴다', /writeCapturePointer\)?\(sessionKey, /.test(src), true);
  eq('세션에 대화 세션 열쇠의 경로를 넘긴다', /WORK_ASSISTANT_CAPTURE_FILE: [^}\n]*capturePointer\)?\(sessionKey\)/.test(src), true);
  eq('차례 끝에 자기 id 로만 지운다', /clearCapturePointer\)?\(sessionKey, captureId\)/.test(src), true);
  eq('대화방 열쇠로 쓰는 곳이 없다', /[cC]apturePointer\)?\(channel\b/.test(src), false);
} catch (e) {
  fails.push(`터짐: ${e?.stack || e}`);
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 그만 */ }
}

if (fails.length) {
  console.log(`✗ 캡처 가리킴 ${fails.length}건 실패`);
  for (const f of fails) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('✓ 캡처 가리킴 — 대화 세션마다 하나, 겹친 차례가 서로의 값을 덮거나 지우지 않음');
