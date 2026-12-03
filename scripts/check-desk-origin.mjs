/**
 * 데스크 주소를 한 곳에서 — `board-queue.ts` 의 `deskOrigin()` 이 work-assistant `config.json` 의 `desk_url` 을 읽는다(2026-12-02).
 *
 *   npm run build
 *   npm run check:deskorigin
 *
 * 여기서 지키려는 것:
 *   ① `desk_url` 이 https 면 그 호스트(origin)만 — 경로(`/stanley/`)는 떼고
 *   ② 설정이 없거나, 키가 없거나, 깨졌거나, https 가 아니면 null — 부르는 쪽이 `DESK_SITE` 로 떨어진다
 *   ③ 아침 한 줄 — report-log 가 site 를 안 주면 `desk_url` 의 호스트, 그것도 못 읽으면 `DESK_SITE`
 *
 * **진짜 work-assistant · report-log 를 안 부른다** — 가짜 폴더를 임시로 짓는다.
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 접두사에 「sk-」가 들어가면 공개 저장소 푸시 검사가 열쇠로 오탐한다(12/03) — 붙여 씀
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'deskorigin-check-'));

// **모듈을 불러오기 전에 정한다** — `config` 가 불러올 때 한 번 읽는다
const WA = path.join(TMP, 'wa');
fs.mkdirSync(path.join(WA, 'bin'), { recursive: true });
fs.writeFileSync(path.join(WA, 'bin', 'tasks.py'), '');
fs.writeFileSync(path.join(WA, 'bin', 'mail.py'), [
  'import json, sys',
  'a = sys.argv[1:]',
  "if a[0] == 'quiet':",
  "    if '--mark' in a:",
  "        print('mark')",
  '    else:',
  "        print(json.dumps({'count': 1, 'threads': 2, 'newest': '2026-12-02T08:00:00'}))",
].join('\n'));
process.env.WORK_ASSISTANT_ROOT = WA;
const RL = path.join(TMP, 'report-log');
fs.mkdirSync(path.join(RL, 'tools'), { recursive: true });
fs.writeFileSync(path.join(RL, 'tools', 'flow.py'), '');
process.env.REPORT_LOG_REPO = RL;
process.env.BRIEFING_DELIVERED_FILE = path.join(TMP, 'briefing-delivered.json');

const { deskOrigin } = require(path.join(ROOT, 'dist', 'board-queue.js'));
const { DESK_SITE } = require(path.join(ROOT, 'dist', 'alert-route.js'));

const fails = [];
const ok = (name, cond) => { if (!cond) fails.push(name); };
const eq = (name, a, b) => ok(`${name} — ${JSON.stringify(a)}`, JSON.stringify(a) === JSON.stringify(b));
const WA_CFG = path.join(WA, 'config.json');
const setCfg = (obj) => fs.writeFileSync(WA_CFG, typeof obj === 'string' ? obj : JSON.stringify(obj));

// ① https 면 호스트만
setCfg({ desk_url: 'https://desk.example.test/stanley/' });
eq('https 면 경로를 떼고 호스트만', deskOrigin(), 'https://desk.example.test');
setCfg({ desk_url: 'https://desk.example.test:8443/x?y=1' });
eq('포트는 남김', deskOrigin(), 'https://desk.example.test:8443');

// ② 못 읽으면 null
fs.rmSync(WA_CFG, { force: true });
eq('설정 파일 없음', deskOrigin(), null);
setCfg({ board_url: 'https://board.example.test/board/' });
eq('desk_url 키 없음', deskOrigin(), null);
setCfg({ desk_url: '' });
eq('desk_url 빈 값(데스크 끔)', deskOrigin(), null);
setCfg({ desk_url: 'http://desk.example.test/stanley/' });
eq('http 는 안 받음', deskOrigin(), null);
setCfg({ desk_url: 'javascript:alert(1)' });
eq('https 아닌 다른 꼴도 안 받음', deskOrigin(), null);
setCfg({ desk_url: 'not a url' });
eq('주소가 아니면 null', deskOrigin(), null);
setCfg('{ 깨진 json');
eq('깨진 json 이면 null', deskOrigin(), null);

// ③ 아침 한 줄 — report-log site → desk_url → DESK_SITE
const { AssistantScheduler } = require(path.join(ROOT, 'dist', 'assistant-scheduler.js'));
const CFG = path.join(TMP, 'cfg');
fs.mkdirSync(path.join(CFG, 'prompts'), { recursive: true });
fs.writeFileSync(path.join(CFG, 'config.json'), JSON.stringify({
  briefing: { time: '00:00', enabled: true, excludeCalendars: [] },
  reminders: { enabled: false, beforeMinutes: 15, pollingIntervalMinutes: 5, workingHoursStart: '08:00', workingHoursEnd: '20:00' },
  analysis: { schedule: 'saturday-00:00', defaults: {}, types: {} },
}));
const morning = async (site) => {
  const sent = [];
  const s = new AssistantScheduler(async (text) => { sent.push(text); },
    async () => { throw new Error('시험이 세션을 불렀다'); }, CFG);
  s.actionPipeline.digestCount = async () => ({ need: 3, site });
  s.actionPipeline.postDigest = async () => { sent.push('OLD_DIGEST'); return 'sent'; };
  await s.postActionDigest();
  return sent;
};
const link = (host) => `🗂 처리 제안 3건 · 메일 처리 2건 — <${host}/actions/|desk 에서 보기>`;
try {
  process.env.ALERT_ROUTE_DESK = 'on';
  setCfg({ desk_url: 'https://desk.example.test/stanley/' });
  eq('report-log 가 site 를 주면 그 주소', await morning('https://rl.example.test'), [link('https://rl.example.test')]);
  eq('site 가 비면 desk_url 의 호스트', await morning(''), [link('https://desk.example.test')]);
  setCfg({ desk_url: 'http://desk.example.test/stanley/' });
  eq('desk_url 이 https 가 아니면 DESK_SITE', await morning(''), [link(DESK_SITE)]);
  fs.rmSync(WA_CFG, { force: true });
  eq('설정을 못 읽으면 DESK_SITE', await morning(''), [link(DESK_SITE)]);
} finally {
  delete process.env.ALERT_ROUTE_DESK;
}

// 배선 — 두 곳 다 같은 순서로
const src = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
eq('site → deskOrigin → DESK_SITE 두 곳', (src.match(/d\?\.site \|\| deskOrigin\(\) \|\| DESK_SITE/g) || []).length, 2);
eq('기본값만 쓰는 곳이 남지 않음', (src.match(/d\?\.site \|\| DESK_SITE/g) || []).length, 0);

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.error(`실패 ${fails.length}건\n`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('통과 — deskOrigin(https 호스트만 · 못 읽으면 null) · 아침 한 줄(site → desk_url → DESK_SITE) · 배선 두 곳');
