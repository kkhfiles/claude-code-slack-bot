/**
 * 구독 접근 막힘의 자동 구독 멈춤 — Claude 가 「Your organization has disabled Claude subscription access」를 내면 봇이
 * 구독 멈춤 파일에 스스로 적어 다음 차례부터 GPT 로 넘기나(2026-12-04). 슬랙도 네트워크도 안 탄다.
 *
 *   npm run check:substop     (먼저 `npm run build`)
 *
 * 보는 것 — 글 판정(좁게) · 처음 적으면 한 시간과 알림 · 알림이 나간 같은 막힘은 알림 없이 연장하고 시작 시각 유지 · 알림을
 * 못 보냈으면 다음 감지 때 다시 · 풀린 지 6시간(경계 포함)은 같은 막힘, 넘으면 새 막힘 · 사람이 적은 멈춤은 안 덮음 · 다른 도구
 * 칸 보존 · 잠금을 남이 쥐고 있으면 안 씀 · 깨진 파일은 안 덮음 · 엔진 연습이 낸 글이면 연습 끝까지만, 알림 없이 ·
 * 전송 탭은 엔진 상태 대신 멈춤 파일(`errors[]` 의 글도) · 던진 오류도 멈춤 파일.
 *
 * **운영 파일을 안 건드린다** — 상태 폴더 · 엔진 상태 · 연습 파일을 임시 자리로 옮긴 뒤에 dist 를 부른다.
 *
 * 변이 시험 — ① 사람이 적은 멈춤을 덮음 ② 알림이 나간 같은 막힘에도 알림 ③ 탭이 엔진 상태 `claude` 칸에 적음 — 셋 다 실패해야 한다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-sub-stop-'));

// ⚠️ dist 를 부르기 **전에** 자리를 옮긴다
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.RATE_LIMIT_UNTIL_FILE = path.join(TMP, 'legacy.json');
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'state');
process.env.ENGINE_DRILL_FILE = path.join(TMP, 'drill.json');

const { isSubscriptionOffText, resultErrorText } = require(path.join(DIST, 'rate-limit-utils.js'));
const { recordAutoSubscriptionStop, markAutoSubscriptionNotified, claudeSubscriptionStop, onAutoSubscriptionStop, clearLoginStop, claudeLoginStopped,
  AUTO_SUB_STOP_SEC, AUTO_SUB_STOP_SAME_SEC } = require(path.join(DIST, 'dm-fallback.js'));
const { ClaudeTap, thrownClaudeBlock } = require(path.join(DIST, 'engine-tap.js'));
const { EngineState } = require(path.join(DIST, 'engine-state.js'));

const fails = [];
function eq(name, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
}
function ok(name, cond) { if (!cond) fails.push(name); }

const OFF = 'Claude Code returned an error result: Your organization has disabled Claude subscription access for Claude Code · '
  + 'Use an Anthropic API key instead, or ask your admin to enable access (exit code: 1)';
const dir = path.join(TMP, 'case');
const file = path.join(dir, 'stanley', 'sub-stops.json');
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (d) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof d === 'string' ? d : JSON.stringify(d)); };
const notes = [];
let deliver = true;   // 봇의 슬랙 전송이 됐나 — 됐을 때만 「알림 나감」을 적는다
onAutoSubscriptionStop((b) => { notes.push(b); if (deliver) markAutoSubscriptionNotified(b.since, dir); });

// 글 판정 — 좁게
ok('구독 접근 막힘 글을 앎', isSubscriptionOffText(OFF));
// Claude Code 2.1.352 부터의 문구 — 개인 플랜과 Team(2026-12-22 실행 파일에서 뽑음)
const ENDED = "Claude Code returned an error result: Claude Code can't use your Claude subscription, usually because your plan has ended or "
  + 'a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly) (exit code: 1)';
ok('구독 종료 글을 앎 — 새 문구', isSubscriptionOffText(ENDED));
ok('구독 종료 글을 앎 — 굽은 따옴표', isSubscriptionOffText(ENDED.replace("'", '\u2019')));
for (const t of ['Invalid API key · Please run /login', "You've hit your weekly limit · resets 10am", 'Credit balance is too low',
  'Overloaded', '']) {
  ok(`다른 글은 아님 — ${t || '(빈 글)'}`, !isSubscriptionOffText(t));
}
eq('오류 결과의 글 — result 와 errors[]', resultErrorText({ result: 'a', errors: ['b', 3, ''] }), 'a\nb');

// 처음 적음 — 한 시간, 알림, 다른 도구 칸 보존
const T0 = 1_800_000_000;
write({ codex: { until: T0 + 99, why: '사람', at: T0 } });
const b1 = recordAutoSubscriptionStop(OFF, T0, dir);
eq('처음 — 막힘 모양', b1, { kind: 'auth', until: T0 + AUTO_SUB_STOP_SEC, since: T0, untilKnown: false });
eq('처음 — 알림 한 번', notes.length, 1);
eq('다른 도구 칸은 그대로', read().codex, { until: T0 + 99, why: '사람', at: T0 });
ok('자동 표시 · 까닭 · 알림 나감', read().claude.auto === true && read().claude.why.startsWith('자동 — Claude 구독 접근 막힘')
  && read().claude.notified === true);
ok('잠금 파일을 남기지 않음', !fs.existsSync(`${file}.lock`));
eq('읽는 쪽도 같은 막힘', claudeSubscriptionStop(T0 + 1, dir), { kind: 'auth', until: T0 + AUTO_SUB_STOP_SEC, since: T0, untilKnown: false });

// 같은 막힘 — 알림 없이 연장, 시작 시각 유지
const b2 = recordAutoSubscriptionStop(OFF, T0 + 600, dir);
eq('같은 막힘 — 알림 없음', notes.length, 1);
eq('같은 막힘 — 시작 시각 유지, 끝은 연장', [b2.since, b2.until], [T0, T0 + 600 + AUTO_SUB_STOP_SEC]);
eq('표시 줄 기준(since)도 처음 시각', claudeSubscriptionStop(T0 + 601, dir).since, T0);

// 풀린 지 정확히 6시간 — 같은 막힘(경계 포함)
const t3 = b2.until + AUTO_SUB_STOP_SAME_SEC;
ok('풀린 뒤에는 멈춤 아님', claudeSubscriptionStop(t3, dir) === null);
const b3 = recordAutoSubscriptionStop(OFF, t3, dir);
eq('풀린 지 정확히 6시간 — 알림 없음, 시작 시각 유지', [notes.length, b3.since], [1, T0]);

// 풀린 지 6시간 1초 — 새 막힘, 알림 다시
const t4 = b3.until + AUTO_SUB_STOP_SAME_SEC + 1;
const b4 = recordAutoSubscriptionStop(OFF, t4, dir);
eq('새 막힘 — 알림, 새 시작 시각', [notes.length, b4.since], [2, t4]);

// 알림을 못 보냄 — 같은 막힘의 다음 감지 때 다시
deliver = false;
const t5 = b4.until + AUTO_SUB_STOP_SAME_SEC + 10;
recordAutoSubscriptionStop(OFF, t5, dir);
eq('못 보낸 알림 — 「나감」 안 적힘', [notes.length, read().claude.notified ?? null], [3, null]);
deliver = true;
recordAutoSubscriptionStop(OFF, t5 + 60, dir);
eq('다음 감지 때 다시 보내고 적힘', [notes.length, read().claude.notified], [4, true]);
recordAutoSubscriptionStop(OFF, t5 + 120, dir);
eq('그 뒤로는 안 보냄', notes.length, 4);
eq('다른 막힘(since)에는 「나감」 안 적음', markAutoSubscriptionNotified(12345, dir), false);

// 사람이 적은 멈춤은 안 덮음 · 지났으면 덮음
write({ claude: { until: T0 + 86400, why: '실장님 말씀', at: T0 } });
const b5 = recordAutoSubscriptionStop(OFF, T0 + 10, dir);
eq('사람 멈춤 — 그대로 돌려줌', b5, { kind: 'auth', until: T0 + 86400, since: T0, untilKnown: false });
eq('사람 멈춤 — 파일 그대로', read().claude, { until: T0 + 86400, why: '실장님 말씀', at: T0 });
const n5 = notes.length;
const b6 = recordAutoSubscriptionStop(OFF, T0 + 86401, dir);
ok('지난 사람 멈춤은 자동으로 바꿈', read().claude.auto === true && b6.until === T0 + 86401 + AUTO_SUB_STOP_SEC && notes.length === n5 + 1);

// 잠금 — 남이 쥐고 있으면 안 씀(파이썬 `stanley_send.py` 의 `Lock` 과 같은 파일)
write({ claude: { until: T0 + 86400, why: '실장님 말씀', at: T0 } });
fs.writeFileSync(`${file}.lock`, '1\n');
eq('잠금을 남이 쥠 — 안 씀(null)', recordAutoSubscriptionStop(OFF, T0 + 86401, dir), null);
eq('잠금을 남이 쥠 — 파일 그대로', read().claude.why, '실장님 말씀');
fs.rmSync(`${file}.lock`, { force: true });

// 깨진 파일 — 안 덮음(사람이 적은 다른 칸이 있을 수 있음)
write('{깨짐');
eq('깨진 파일 — 안 씀(null)', recordAutoSubscriptionStop(OFF, T0, dir), null);
eq('깨진 파일 — 그대로', fs.readFileSync(file, 'utf8'), '{깨짐');

// 엔진 연습(`subscription`)이 낸 글 — 연습 끝까지만, 알림 없이
fs.rmSync(file);
const nowReal = Math.floor(Date.now() / 1000);
fs.writeFileSync(process.env.ENGINE_DRILL_FILE, JSON.stringify({ claude: 'subscription', expiresAt: nowReal + 300 }));
const n7 = notes.length;
const b7 = recordAutoSubscriptionStop(OFF, nowReal, dir);
ok(`연습 — 연습이 끝나는 시각까지만(${b7?.until - nowReal}초)`, b7 && b7.until <= nowReal + 300);
eq('연습 — 알림 없음', notes.length, n7);
fs.rmSync(process.env.ENGINE_DRILL_FILE);

// 전송 탭 — 엔진 상태에는 안 적고 멈춤 파일(WORK_ASSISTANT_STATE)에 적음 · errors[] 의 글도
const real = path.join(process.env.WORK_ASSISTANT_STATE, 'stanley', 'sub-stops.json');
const store = new EngineState({ file: path.join(TMP, 'tap-engine.json'), legacyFile: path.join(TMP, 'tap-legacy.json') });
new ClaudeTap(store, 'claude').see({ type: 'result', is_error: true, result: OFF });
ok('탭 — 엔진 상태 claude 칸에 막힘 없음', !store.isBlocked('claude'));
ok('탭 — 구독 멈춤 파일에 자동 멈춤', fs.existsSync(real) && JSON.parse(fs.readFileSync(real, 'utf8')).claude?.auto === true);
fs.rmSync(real, { force: true });
new ClaudeTap(store, 'claude').see({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [OFF] });
ok('탭 — errors[] 에 담긴 글도', !store.isBlocked('claude') && fs.existsSync(real));
fs.rmSync(real, { force: true });
new ClaudeTap(store, 'claude').see({ type: 'result', is_error: true, result: ENDED });
ok('탭 — 새 구독 종료 문구도 멈춤 파일에', !store.isBlocked('claude') && fs.existsSync(real));
fs.rmSync(real, { force: true });
new ClaudeTap(store, 'claude').see({ type: 'assistant', error: 'oauth_org_not_allowed', message: { content: [{ type: 'text', text: '모르는 문구' }] } });
ok('탭 — 문구를 몰라도 SDK 오류 칸으로 멈춤 파일에', !store.isBlocked('claude') && fs.existsSync(real));
fs.rmSync(real, { force: true });
new ClaudeTap(store, 'claude-api').see({ type: 'assistant', error: 'oauth_org_not_allowed', message: { content: [] } });
ok('탭 — 크레딧 칸의 오류 칸은 구독 멈춤이 아님', !fs.existsSync(real));
new ClaudeTap(store, 'claude').see({ type: 'result', is_error: true, result: "You've hit your weekly limit · resets 10am" });
ok('탭 — 한도 글은 예전처럼 엔진 상태에', store.isBlocked('claude'));

// 로그인 기한이 끝남(2026-12-25, work-assistant ic-20261225-3) — 같은 멈춤 파일에 적되 「결제나 구독을 봐 주세요」 알림은 안 보낸다
const LOGIN = 'Claude Code returned an error result: Failed to authenticate: this login reached its time limit and cannot be renewed. '
  + 'Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';
ok('로그인 끝남 글을 앎', isSubscriptionOffText(LOGIN));
fs.rmSync(file, { force: true });
const nL = notes.length;
const l1 = recordAutoSubscriptionStop(LOGIN, T0, dir);
eq('로그인 — 한 시간 막힘, 구독 알림 없음', [l1.kind, l1.until - T0, notes.length], ['auth', AUTO_SUB_STOP_SEC, nL]);
eq('로그인 — 멈춤 표시', [claudeLoginStopped(T0 + 1, dir), claudeLoginStopped(l1.until + 1, dir)], [true, false]);
recordAutoSubscriptionStop(OFF, T0 + 60, dir);
eq('로그인 뒤 구독이 막힘 — 다른 막힘이라 알림', [notes.length, claudeLoginStopped(T0 + 61, dir)], [nL + 1, false]);
eq('구독 멈춤은 로그인으로 안 걷음', [clearLoginStop(dir), claudeSubscriptionStop(T0 + 61, dir) !== null], [false, true]);
write({ claude: { until: T0 + 86400, why: '실장님 말씀', at: T0 }, codex: { until: T0 + 99, why: '사람', at: T0 } });
eq('사람이 적은 멈춤도 안 걷음', [clearLoginStop(dir), Object.keys(read())], [false, ['claude', 'codex']]);
write({ codex: { until: T0 + 99, why: '사람', at: T0 } });
recordAutoSubscriptionStop(LOGIN, T0, dir);
eq('다시 로그인하심 — 로그인 멈춤만 걷음', [clearLoginStop(dir), Object.keys(read())], [true, ['codex']]);

// 던진 오류 — 엔진 상태가 아니라 멈춤 파일
const store2 = new EngineState({ file: path.join(TMP, 'thrown-engine.json'), legacyFile: path.join(TMP, 'thrown-legacy.json') });
const tb = thrownClaudeBlock(new Error(OFF), store2);
ok('던진 오류 — auth 막힘을 돌려줌', tb?.kind === 'auth');
ok('던진 오류 — 엔진 상태에 안 적음 · 멈춤 파일에 적음', !store2.isBlocked('claude') && fs.existsSync(real));

onAutoSubscriptionStop(null);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 — 못 지워도 실패 아님 */ }
if (fails.length) {
  console.log(`실패 ${fails.length}건\n`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exitCode = 1;
} else {
  console.log('통과 — 구독 접근 막힘 자동 멈춤 (글 판정 좁게 · 처음 한 시간과 알림 · 알림 나간 같은 막힘은 연장만 · 못 보낸 알림은 다시 '
    + '· 6시간 경계 · 사람 멈춤 안 덮음 · 다른 칸 보존 · 잠금 · 깨진 파일 안 덮음 · 연습은 연습 끝까지 · 탭과 던진 오류는 멈춤 파일)');
}
