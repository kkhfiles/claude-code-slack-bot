/**
 * 맡기신 일 소식 한 통과 단추(work-assistant `bin/sena_item_notify.py`, 2026-12-08 실장님 결정 결과알림 「바로」, 스위치 item_notify).
 *
 *   npm run build
 *   npm run check:itemnotify
 *
 * 여기서 지키려는 것:
 *   ① 단추 값 — 사건 번호 모양과 정해진 동작만 파이썬에 넘김(값은 사용자 쪽에서 보이므로 믿지 않음). 넘기는 인자 모양
 *   ② 파이썬 답 — ok, note, stale 을 그대로, 못 부르거나 rc 가 0 이 아니거나 JSON 이 깨지면 ok 거짓(던지지 않음)
 *   ③ 소스 — 2분 점검이 `items:` 를 블록과 함께 보내는 갈래로 먼저 가르고(결과 갈래에 빨려 들지 않게), 단추 처리기가 등록되어
 *      누른 줄만 바꾸는 `decisionReply` 를 씀. 모듈이 맞아도 안 부르면 효과가 0이다
 *
 * **진짜 work-assistant 를 안 부른다** — 가짜 `bin/sena_item_notify.py` 를 임시로 짓는다.
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'item-notify-check-'));
const WA = path.join(TMP, 'wa');
fs.mkdirSync(path.join(WA, 'bin'), { recursive: true });
fs.writeFileSync(path.join(WA, 'bin', 'tasks.py'), '');
const LOG = path.join(TMP, 'calls.jsonl');
fs.writeFileSync(path.join(WA, 'bin', 'sena_item_notify.py'), [
  'import json, os, sys',
  'a = sys.argv[1:]',
  "open(os.environ['FAKE_ITEM_LOG'], 'a', encoding='utf-8').write(json.dumps(a) + chr(10))",
  "ev = a[a.index('--event') + 1]",
  "if ev.endswith('-9'):",
  '    sys.exit(2)',
  "if ev.endswith('-8'):",
  "    print('not json')",
  '    sys.exit(0)',
  "print(json.dumps({'ok': ev.endswith('-1'), 'note': 'n:' + a[a.index('--verb') + 1], 'stale': ev.endswith('-2')}))",
].join('\n'));
process.env.WORK_ASSISTANT_ROOT = WA;
process.env.FAKE_ITEM_LOG = LOG;

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf-8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []);

const { pressItemButton, ITEM_EVENT_RE } = require(path.join(ROOT, 'dist', 'work-assistant.js'));

// ① 단추 값
for (const [verb, value, why] of [
  ['rm', 'ev-TSK-1.2-1', '모르는 동작'],
  ['ok', '', '빈 값'],
  ['ok', 'ev-TSK-1.2-1;rm', '사건 번호 모양 아님'],
  ['ok', '../ev-TSK-1.2-1', '사건 번호 모양 아님'],
]) {
  eq(`거절 — ${why}`, (await pressItemButton(verb, value)).ok, false);
}
eq('거절한 값은 파이썬을 안 부름', calls().length, 0);
ok('사건 번호 모양 — 파이썬과 같게', ITEM_EVENT_RE.test('ev-TSK-141.12-3') && ITEM_EVENT_RE.test('ev-devrel-sync.1-1')
  && !ITEM_EVENT_RE.test('ev-TSK 1-1'));

eq('확인 단추', await pressItemButton('ok', 'ev-TSK-1.2-1'), { ok: true, note: 'n:ok', stale: false });
eq('고르기 단추 — 결과#결정#선택을 --value 로', await pressItemButton('pick', 'ev-TSK-1.2-2 abcdef123456-1796700000#1#2'),
  { ok: false, note: 'n:pick', stale: true });
const got = calls();
eq('넘긴 인자', got, [
  ['press', '--event', 'ev-TSK-1.2-1', '--verb', 'ok', '--json'],
  ['press', '--event', 'ev-TSK-1.2-2', '--verb', 'pick', '--value', 'abcdef123456-1796700000#1#2', '--json'],
]);

// ② 파이썬 실패
eq('rc 가 0 이 아니면 ok 거짓', (await pressItemButton('drop', 'ev-TSK-1.2-9')).ok, false);
eq('JSON 이 깨지면 ok 거짓', (await pressItemButton('drop', 'ev-TSK-1.2-8')).ok, false);

// ③ 소스
const sched = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
const items = sched.indexOf("it.id.startsWith('items:')");
const result = sched.indexOf("it.id.startsWith('result:') && it.ask");
ok('2분 점검이 items: 를 결과 갈래보다 먼저 가름', items > 0 && result > items);
ok('items: 는 블록과 함께 remindItems 로', /startsWith\('items:'\)\)\s*await this\.remindItems\(text, it\.blocks\)/.test(sched));
const handler = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
ok('단추 처리기 등록 — 번호 붙은 이름도', handler.includes('this.action(/^senaitem_(pick|resume|drop|ok)(_\\d+)?$/'));
ok('번호를 떼고 동작만 읽음', handler.includes(".replace(/^senaitem_/, '').replace(/_\\d+$/, '')"));
{
  const re = /^senaitem_(pick|resume|drop|ok)(_\d+)?$/;
  ok('단추 이름 판정', re.test('senaitem_pick_3') && re.test('senaitem_ok') && !re.test('senaitem_pick_x') && !re.test('senaitem_nuke_1'));
}
ok('누른 줄만 바꿈 — decisionReply 와 사건 번호', /decisionReply\(r, \(body as any\)\.message, value\.split\(' '\)\[0\]/.test(handler));
// 파이썬이 그리는 블록의 번호와 봇이 바꾸는 번호가 같아야 한다(`actb_<사건>`)
const wa = process.env.WA_REPO || '';
if (wa && fs.existsSync(path.join(wa, 'bin', 'sena_item_notify.py'))) {
  const py = fs.readFileSync(path.join(wa, 'bin', 'sena_item_notify.py'), 'utf-8');
  ok('파이썬 블록 번호 actb_<사건>', py.includes("'block_id': f'actb_{e[\"event\"][\"id\"]}'"));
}

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.error(`✗ check:itemnotify ${fails.length}건\n  ` + fails.join('\n  '));
  process.exit(1);
}
console.log('✓ check:itemnotify — 단추 값 거르기, 파이썬 답 나르기, 2분 점검 갈래, 단추 처리기');
