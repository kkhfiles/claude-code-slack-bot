/**
 * `dist` 가 `src` 보다 낡았으면 멈춘다.
 *
 * ⛔ **왜 있나** — 검사들은 `src` 가 아니라 `dist` 를 읽는데, 빌드는
 * `npm test`(check-all) 만 한다. 그래서 TypeScript 를 고치고 검사 하나만
 * 돌리면 **옛 코드가 통과 도장을 받는다.** 2026-08-29 에 실제로 겪었다 —
 * 새로 넣은 문 셋을 변이 시험으로 재 보니 셋 다 「못 잡음」이 나왔고,
 * 원인은 코드가 아니라 안 지어진 `dist` 였다.
 *
 * **통과가 거짓말을 하느니 멈추는 편이 낫다.**
 *
 * 쓰는 법 — 파일 맨 위에 한 줄. 부작용으로 돈다.
 *     import './lib/fresh-dist.mjs';
 *
 * 새 검사가 이것을 빠뜨리면 `check:fresh` 가 잡는다(사람 기억에 안 맡긴다).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 어느 디렉터리에서 가장 최근에 손댄 파일의 시각. 없으면 0. */
function newest(dir, ext) {
  let best = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(ext)) {
        const m = fs.statSync(p).mtimeMs;
        if (m > best) best = m;
      }
    }
  };
  walk(dir);
  return best;
}

const src = newest(path.join(ROOT, 'src'), '.ts');
const dist = newest(path.join(ROOT, 'dist'), '.js');

if (!dist) {
  console.error('dist 가 없습니다 — 먼저 `npm run build`');
  process.exit(1);
}
// 1초는 봐준다 — 빌드가 막 끝난 직후 파일 시각이 뒤집혀 보이는 일이 있다.
if (src > dist + 1000) {
  console.error('dist 가 src 보다 낡았습니다 — `npm run build` 뒤에 다시 도세요');
  process.exit(1);
}

// **봇이 자식 세션에 주는 변수는 뺀다** — `npm test` 는 이미 뺀다(check-all.mjs `BOT_CHILD_ENV`, 2026-12-10). 검사를 하나만 돌려도
// 같아야 한다 — 봇이나 세나가 띄운 세션에서 `check:dmfallback` 을 돌리면 빈 `WORK_ASSISTANT_CAPTURE_FILE` 때문에 한 건 실패했다(2026-12-22).
for (const k of ['WORK_ASSISTANT_CAPTURE', 'WORK_ASSISTANT_CAPTURE_FILE', 'CLAUDE_BOT_SESSION', 'SENA_RUNNER']) delete process.env[k];

// **검사는 운영 엔진 상태에 안 쓴다**(2026-10-23) — SDK 처리기를 지나는 검사(`check:noaccounts` 등)는 전송 탭이 막힘과
// 성공을 기본 자리(저장소 루트 `.engine-state.json`)에 적었다. 구독이 멀쩡한데 「Claude 사용량 소진」 안내가 나간 원인이다
// (같은 초에 성공과 막힘 · 검사를 돌린 시각마다). 엔진 상태 자리를 직접 정하는 검사는 이 값을 덮어쓴다 — 옛 검사처럼
// `RATE_LIMIT_UNTIL_FILE` 만 옮기는 검사도 그 옆으로 가게 그 값이 있으면 건드리지 않는다.
if (!process.env.ENGINE_STATE_FILE && !process.env.RATE_LIMIT_UNTIL_FILE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-engine-state-'));
  process.env.ENGINE_STATE_FILE = path.join(dir, '.engine-state.json');
}

// **검사는 운영 크레딧 장부를 안 읽고 안 쓴다**(2026-11-27) — SDK 처리기를 지나는 검사가 진짜 장부의 키를 골라 세션 환경에 넣거나
// 쓴 금액 · 막힘을 적으면 안 된다. 없는 장부를 가리키면 장부 명령(`pick`)이 `null`(구독)을 준다. 장부를 직접 정하는 검사는 덮어쓴다.
if (!process.env.LLM_PLAYBOOK_CREDITS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-credits-'));
  process.env.LLM_PLAYBOOK_CREDITS = path.join(dir, 'none', 'api-credits.json');
}

// **검사를 하나씩 돌려도 운영 기록에 안 쓴다**(2026-12-03) — `npm test`(check-all)는 오류 기록과 관찰 기록을 검사마다
// 임시 파일로 넘기지만, `npm run check:xxx` 로 따로 돌리면 그 값이 없어 운영 파일(`~/.claude/state/work-events.jsonl` 등)에
// 시험 줄이 쌓였다(11/26~12/02 관찰 기록의 미리 띄우기 줄 1,303줄 중 1,066줄). 검사마다 막지 않고 여기서 한 번에 막는다 —
// 봇 코드가 환경 변수로 받는 운영 자리(기본값이 집 폴더 `~/.claude/state`, 저장소 루트, 대화 봇 폴더)를 모두 임시 폴더로
// 돌린다. 캡처 가리킴(`capture-pointer.ts`)도 2026-12-03 부터 `WORK_CAPTURE_STATE_DIR` 로 받아 여기서 막는다.
// 자리를 직접 정하는 검사는 이 값을 덮어쓴다(이미 정해진 값은 안 건드린다).
// **새 운영 자리를 `process.env.X || 기본 경로` 로 만들면 여기에도 한 줄** — 빠지면 `check:isolate` 가 잡는다.
// 검사가 일부러 운영 자리를 읽는 값(`REPORT_LOG_STATE` 자동 기록 클론 · `SENA_SETTINGS_FILE` 유머 설정 · 설정 파일과
// 캡처 큐 자리를 함께 정하는 `WORK_ASSISTANT_HOME`)은 뺐다 — 목록은 `ISOLATE_SKIP`.
export const ISOLATE_FILES = [
  // 집 폴더 아래 (`~/.claude/state/…`)
  'WORK_EVENTS_FILE', 'BOT_ERRORS_FILE', 'TURN_FAIL_ALERT_FILE', 'MEMORY_WATCHDOG_EVENTS_FILE', 'MEMORY_WATCHDOG_OPTIONS_FILE',
  'SENA_SESSION_DM_FILE', 'SENA_CARD_FILE', 'BOARD_QUEUE_DONE_FILE', 'BOT_TIMERS_FILE',
  // 저장소 루트 (`.inflight-sessions.json` 등 — 운영 폴더에서 검사를 돌리면 운영 파일)
  'INFLIGHT_SESSIONS_FILE', 'FALLBACK_LEDGER_FILE', 'ENGINE_DRILL_FILE', 'ACTIONS_THREADS_FILE', 'ACTIONS_RESUME_FILE',
  'BRIEFING_DELIVERED_FILE', 'ANALYSIS_RETRY_FILE', 'ASSISTANT_COSTS_FILE',
];
export const ISOLATE_DIRS = ['SENA_EPISODES_DIR', 'SENA_IDENTITY_DIR', 'HELD_FILES_DIR', 'WORK_ASSISTANT_STATE', 'CHATBOT_ALIVE_DIR',
  'WORK_CAPTURE_STATE_DIR', 'SENA_STATE', 'STANLEY_STATE'];
export const ISOLATE_SKIP = ['REPORT_LOG_STATE', 'REPORT_LOG_REPO', 'SENA_SETTINGS_FILE', 'WORK_ASSISTANT_HOME'];

{
  const open = [...ISOLATE_FILES, ...ISOLATE_DIRS].filter((k) => !process.env[k]);
  if (open.length) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-isolated-'));
    for (const k of open) {
      const p = path.join(dir, k.toLowerCase());
      // 파이썬 `tasks.py` 의 상태 폴더는 있어야 쓴다(봇의 `codexWritableDirs` 도 있는 폴더만 센다)
      if (k === 'WORK_ASSISTANT_STATE') fs.mkdirSync(p, { recursive: true });
      process.env[k] = p;
    }
    // 검사가 끝나면 지운다 — 검사마다 폴더 하나라 안 지우면 `npm test` 한 번에 백 개씩 쌓인다. 못 지워도 실패로 안 친다.
    process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 그만 */ } });
  }
}
