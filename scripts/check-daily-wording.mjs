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
ok('한도로 미뤄 저절로 다시 도는 것만으로는 안 보냄', /deferred: 0, waiting: 0, saves:/.test(sched));
ok('재시도까지 실패한 것은 시스템 이슈로 올림', (sched.match(/`분석 재시도 실패 \(/g) || []).length === 2);

// ── 3. NAS ───────────────────────────────────────────────────────────────
const all = ['assistant-scheduler.ts', 'nas-confirm.ts', 'slack-handler.ts'].map(read).join('\n');
ok('「NAS 이동 컨펌 대기」 문구 없음', !all.includes('컨펌 대기'));
ok('NAS 머리가 「NAS 로 옮길 파일 확인」', read('nas-confirm.ts').includes('NAS 로 옮길 파일 확인'));

// ── 4. 메일 대체 머리 ────────────────────────────────────────────────────
ok('메일 대체 머리가 「새 메일」', sched.includes('📬 새 메일 ${r.threads.length}건') && !sched.includes('📬 메일 후보 ${'));

// ── 5. 엔진 · 한도 · 오류 안내와 영어 문구(같은 날 「문구반영 — 전부」) ──────────────────────
const { markerLines, claudeApiMarkerLines, agyMarkerLines, displayFamily } = await import('../dist/dm-fallback.js');
const { t } = await import('../dist/messages.js');
const blk = { kind: 'usage', until: Math.floor(Date.now() / 1000) + 3600, untilKnown: true, since: 1 };
const shown = [
  ...markerLines({ model: 'gpt-9.9-sol', block: blk, handover: 2 }),
  ...claudeApiMarkerLines({ block: blk }),
  ...agyMarkerLines({ display: 'Gemini 9 Flash (High)', claudeBlock: blk, above: ['claude'], st: { engines: {} }, nowSec: 0 }),
].join('\n');
ok(`표시 줄에 모델 번호 · 깊이 · 운영 말 없음 — ${shown}`, !/gpt-9|9 Flash|\(High\)|Sonnet\)|사용량 소진|가 답함/.test(shown));
ok('표시 줄은 해요체', /대신 답했어요/.test(shown) && /마무리했어요/.test(shown));
ok('agy 표시 이름은 집안 이름만', displayFamily('agy 의 Claude Sonnet 9.9 (High)') === 'Claude Sonnet' && displayFamily('Gemini 9 Flash (High)') === 'Gemini');
const notice = read('engine-notice.ts');
ok('엔진 안내가 표의 모델 이름(labels.*)을 안 씀', !/labels\.(codex|gemini|agyClaude)/.test(notice));
ok('오류 글에 원문(영어 SDK 글)을 안 실음', !t('error.generic', 'ko').includes('{{message}}') && /다시 보내 주세요/.test(t('error.generic', 'ko')));
ok('한도 안내에 보낸 말(프롬프트) 줄 없음', !read('slack-handler.ts').includes("t('rateLimit.prompt'"));
ok('한도 안내는 해요체', /요\.$/.test(t('rateLimit.reached', 'ko')) && /요\.$/.test(t('rateLimit.retryEstimate', 'ko', { time: 'x', minutes: 1 })));
ok('로그인 만료 안내에 계정 메일 칸 없음', !t('account.tokenExpired', 'ko').includes('{{accounts}}'));
// 로그 줄(`logger.*`)은 사람에게 안 보이므로 보낸 글의 꼴로만 찾는다
const english = ["'❌ Briefing failed", '`❌ Analysis failed', 'Morning briefing failed', 'Usage: `-as', 'Unknown subcommand', 'Briefing is disabled', 'Config not loaded',
  'No analysis types enabled', 'Unknown analysis type', 'is disabled.', 'No types in default', 'Catch-up 브리핑',
  "'🔴 Kill'", "'⏸️ Ignore'", "'🚫 Exclude'", 'Directory not found', "error: 'Path is not a directory'", 'Directory does not exist', '쿠키 ${'];
const allSrc = ['assistant-scheduler.ts', 'slack-handler.ts', 'process-memory-watchdog.ts', 'working-directory-manager.ts', 'daou-login.ts']
  .map(read).join('\n');
for (const e of english) ok(`영어 · 배관 문구 「${e}」 없음`, !allSrc.includes(e));

if (fails.length) {
  console.error(`✗ check:dailywording — ${fails.length}건 실패`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('✓ check:dailywording — 동기화는 문제일 때만 · 브리핑 끝 칸 한국어 · 비용 줄 없음 · NAS 와 메일 머리');
}
