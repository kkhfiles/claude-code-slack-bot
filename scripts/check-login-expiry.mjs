/**
 * Claude 로그인 기한(2026-12-25 · work-assistant ic-20261225-3) — 봇이 토큰을 갱신해도 자격 파일의 로그인 기한이 남나, 한 시간 점검의
 * 안내는 세나 점검(`sena_login.py`)이 아는 만료일 때만 쉬나, 다시 로그인하시면 알려 주나. 슬랙도 네트워크도 안 탄다.
 *
 *   npm run check:login     (먼저 `npm run build`)
 *
 * **운영 파일을 안 건드린다** — 홈 폴더를 임시 자리로 옮긴 뒤에 dist 를 부른다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'login-expiry-'));
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.WORK_ASSISTANT_STATE = path.join(TMP, 'state');

const fails = [];
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
};
if (os.homedir() !== TMP) throw new Error('홈 폴더를 못 옮김 — 운영 자격 파일을 건드리지 않게 멈춤');

const { AccountManager, senaKnowsLoginExpired } = require(path.join(ROOT, 'dist', 'account-manager.js'));
const cred = path.join(TMP, '.claude', '.credentials.json');
const accounts = path.join(TMP, '.claude', '.bot-accounts.json');
const state = path.join(TMP, 'state', 'sena', 'login.json');
const put = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d)); };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const NOW = Date.now();
const H = 3_600_000;

put(path.join(TMP, '.claude.json'), { oauthAccount: { emailAddress: 'a@example.com' } });
const oauth = { accessToken: 'old', refreshToken: 'r1', expiresAt: NOW - H, refreshTokenExpiresAt: NOW + 200 * H, accountUuid: 'u' };
put(cred, { mcpOAuth: { x: 1 }, claudeAiOauth: oauth });
put(accounts, { currentAccount: 'account-1', accounts: { 'account-1': { accessToken: 'old', refreshToken: 'r1', expiresAt: NOW - H, email: 'a@example.com' } } });

const am = new AccountManager();
let synced = 0;
am.onSynced = () => { synced += 1; };
try {
  // 봇이 갱신해 터미널 자격 파일에 쓸 때 — 모르는 칸(로그인 기한, 계정 번호)을 지우면 이레 전 알림이 조용히 사라진다
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ access_token: 'new', refresh_token: 'r2', expires_in: 28800 }) });
  eq('갱신됨', await am.getAccessToken(), 'new');
  const after = read(cred);
  eq('갱신 뒤에도 로그인 기한과 다른 칸이 남음', [after.claudeAiOauth.accessToken, after.claudeAiOauth.refreshToken,
    after.claudeAiOauth.refreshTokenExpiresAt, after.claudeAiOauth.accountUuid, after.mcpOAuth],
  ['new', 'r2', oauth.refreshTokenExpiresAt, 'u', { x: 1 }]);
  eq('봇이 스스로 갱신한 것은 새 로그인이 아님', synced, 0);

  // 터미널에서 다시 로그인하심
  put(cred, { claudeAiOauth: { ...oauth, accessToken: 'login', refreshToken: 'r9', expiresAt: NOW + 8 * H } });
  am.syncFromCredentialsFile();
  eq('다시 로그인하시면 한 번 알림', synced, 1);
  am.syncFromCredentialsFile();
  eq('같은 토큰이면 안 알림', synced, 1);

  // 세나 점검이 아는 만료인가 — 아는 것만 봇이 쉰다
  put(cred, { claudeAiOauth: { ...oauth, refreshTokenExpiresAt: NOW - 5 * H } });
  eq('자격 파일이 끝남 — 세나가 앎', senaKnowsLoginExpired(NOW), true);
  put(cred, { claudeAiOauth: { ...oauth, refreshTokenExpiresAt: NOW + 5 * H } });
  eq('기한이 남았는데 갱신이 거절됨 — 세나가 모르므로 봇이 알림', senaKnowsLoginExpired(NOW), false);
  put(cred, { claudeAiOauth: { ...oauth, refreshTokenExpiresAt: undefined } });
  eq('기한 칸이 없음 — 봇이 알림', senaKnowsLoginExpired(NOW), false);
  put(state, { failed: NOW / 1000 });
  eq('실행기가 만료 글을 받음 — 세나가 앎', senaKnowsLoginExpired(NOW), true);
  put(cred, { claudeAiOauth: { ...oauth, expiresAt: NOW + 8 * H, refreshTokenExpiresAt: NOW + 900 * H } });
  eq('그 뒤 다시 로그인하심 — 묵은 표시는 안 봄', senaKnowsLoginExpired(NOW), false);
} finally {
  am.destroy();
}
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 임시 폴더 — 못 지워도 실패 아님 */ }
if (fails.length) {
  console.log(`실패 ${fails.length}건\n`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exitCode = 1;
} else {
  console.log('통과 — Claude 로그인 기한 (봇 갱신 뒤에도 기한이 남음 · 다시 로그인하시면 한 번 · 세나가 아는 만료일 때만 봇 안내가 쉼)');
}
