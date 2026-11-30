/**
 * **매일 나가는 세나 DM 운영 소식 문구** — 2026-11-30 실장 결정 「문구반영 — 매일까지」.
 *
 *   npm run build
 *   npm run check:dailywording
 *
 * 본다.
 *   1. 동기화 소식 — 다 잘 됐으면 안 보냄(`syncAllGood`). 실패 · 타임아웃 · 산출물 없음 · 중단 · 대기 · 저장 실패가
 *      하나라도 있으면 보냄. 주기라 건너뛴 것은 문제가 아님
 *      (실제 그룹 실행의 보냄 · 안 보냄은 `check:reportrun` 이 본다)
 *   2. 브리핑 끝 칸 — 머리 「봇 쪽에서 있었던 일」, 출처는 클래스 이름 대신 한국어, 추정 비용 줄 없음
 *   3. NAS 확인 — 「컨펌」 대신 「NAS 로 옮길 파일 확인」
 *   4. 메일 소식 대체 머리 — 「메일 후보」 대신 「새 메일」
 *
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

const { syncAllGood } = await import('../dist/assistant-scheduler.js');
const { issueSourceLabel, ISSUE_HEAD } = await import('../dist/issue-summary.js');

// ── 1. 동기화 소식 ───────────────────────────────────────────────────────
const good = { failed: 0, timedOut: 0, noOutput: 0, deferred: 0, waiting: 0, saves: ['저장 complete', '저장 no-output'] };
ok('다 잘 됨 → 안 보냄', syncAllGood(good) === true);
ok('끝난 것 없음(전부 건너뜀) → 안 보냄', syncAllGood({ ...good, saves: [] }) === true);
for (const k of ['failed', 'timedOut', 'noOutput', 'deferred', 'waiting']) {
  ok(`${k} 1건 → 보냄`, syncAllGood({ ...good, [k]: 1 }) === false);
}
for (const s of ['저장 실패(downgrade)', '저장 안 함 → sweep', '저장 보류 → 재시도', '회차 없음', undefined]) {
  ok(`저장 「${s}」 → 보냄`, syncAllGood({ ...good, saves: ['저장 complete', s] }) === false);
}

// ── 2. 브리핑 끝 칸 ──────────────────────────────────────────────────────
ok('머리가 「봇 쪽에서 있었던 일」', ISSUE_HEAD.includes('봇 쪽에서 있었던 일') && !ISSUE_HEAD.includes('시스템 이슈'));
for (const src of ['AssistantScheduler', 'CalendarPoller', 'AccountManager', 'CliHandler', 'SdkHandler', 'McpManager', 'MemoryWatchdog', '폴백']) {
  const l = issueSourceLabel(src);
  ok(`출처 ${src} → 한국어(받음 「${l}」)`, l !== src && !/[A-Za-z]/.test(l));
}
ok('이미 한국어인 출처는 그대로', issueSourceLabel('처리 제안') === '처리 제안');

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, '..', 'src', f), 'utf8');
const sched = read('assistant-scheduler.ts');
ok('브리핑에 추정 비용 줄 없음', !sched.includes('💰 *비용*') && !/formatCostLine\(\)/.test(sched));
ok('브리핑 끝 칸이 출처를 한국어로 적음', /issueSourceLabel\(g\.source\)/.test(sched));
ok('동기화 소식이 syncAllGood 로 거름', /const quiet = isDaily && syncAllGood\(/.test(sched) && /if \(quiet\)/.test(sched));

// ── 3. NAS ───────────────────────────────────────────────────────────────
const all = ['assistant-scheduler.ts', 'nas-confirm.ts', 'slack-handler.ts'].map(read).join('\n');
ok('「NAS 이동 컨펌 대기」 문구 없음', !all.includes('컨펌 대기'));
ok('NAS 머리가 「NAS 로 옮길 파일 확인」', read('nas-confirm.ts').includes('NAS 로 옮길 파일 확인'));

// ── 4. 메일 대체 머리 ────────────────────────────────────────────────────
ok('메일 대체 머리가 「새 메일」', sched.includes('📬 새 메일 ${r.threads.length}건') && !sched.includes('📬 메일 후보 ${'));

if (fails.length) {
  console.error(`✗ check:dailywording — ${fails.length}건 실패`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ check:dailywording — 동기화는 문제일 때만 · 브리핑 끝 칸 한국어 · 비용 줄 없음 · NAS 와 메일 머리');
}
