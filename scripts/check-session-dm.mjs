/**
 * **실장님이 연 세션의 결정 DM — 터미널에서 풀면 닫힘** (`src/session-dm.ts`, work-assistant 11/30 열린세션DM).
 *
 *   npm run build
 *   npm run check:sessiondm
 *
 * 본다 — 닫힌 결과만 고침, 묻기 실패면 아무것도 안 고침(열린 결정이 닫힌 것처럼 보이면 안 됨), 고치다 실패하면 남겨 다시,
 * 이레 넘으면 따라가기 그만, 닫힌 글이 물음 줄을 링크 없이 줄 그음. 그리고 소스에서 스케줄러가 보낸 번호를 적고 2분 점검에서
 * 닫기를 부르는지 센다 — 모듈이 맞아도 안 부르면 효과가 0이다.
 *
 * **외부 서비스를 안 부른다** — 슬랙과 파이썬 자리에 가짜 함수.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

const dm = await import('../dist/session-dm.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-dm-'));
const file = path.join(dir, 'session-dm.json');
const NOW = 1_800_000_000_000;
const text = 'CT2612 폴더 일에서 결정 2건을 기다립니다. 먼저 — 계정 경로만 가릴까요? <https://x/board/#sena-result=a|서랍에서 보기>\n터미널에서 직접 처리하셔도 됩니다.';

dm.track({ rids: ['a-1'], ts: '1.1', text, at: NOW }, file);
dm.track({ rids: ['b-2'], ts: '2.2', text, at: NOW }, file);
dm.track({ rids: ['b-2'], ts: '2.2', text, at: NOW }, file);
eq('같은 메시지 번호는 한 번만', dm.load(file).map((x) => x.ts), ['1.1', '2.2']);

const edits = [];
const update = async (ts, t) => { edits.push([ts, t]); };

eq('묻기 실패면 아무것도 안 고침', await dm.sweep(async () => null, update, NOW, file), 0);
eq('묻기 실패 뒤 그대로 남음', dm.load(file).length, 2);
eq('고친 글 없음', edits.length, 0);

eq('닫힌 결과만 고침', await dm.sweep(async (rids) => { eq('한 번에 묻는 번호', rids.sort(), ['a-1', 'b-2']); return ['a-1']; },
  update, NOW + 60_000, file), 1);
eq('고친 메시지', edits.map((x) => x[0]), ['1.1']);
ok('닫힌 글 머리', edits[0][1].startsWith(dm.CLOSED_HEAD));
ok('물음 줄은 링크 없이 줄 그음', edits[0][1].includes('~CT2612 폴더 일에서 결정 2건을 기다립니다. 먼저 — 계정 경로만 가릴까요?~')
  && !edits[0][1].includes('<http'));
eq('닫힌 것은 빠짐', dm.load(file).map((x) => x.ts), ['2.2']);

const flaky = async () => { throw new Error('slack'); };
eq('고치다 실패하면 0', await dm.sweep(async () => ['b-2'], flaky, NOW + 120_000, file), 0);
eq('고치다 실패하면 남겨 다시', dm.load(file).map((x) => x.ts), ['2.2']);

let asked = false;
eq('이레 넘으면 안 묻고 버림', await dm.sweep(async () => { asked = true; return []; }, update, NOW + dm.TRACK_MS + 1, file), 0);
ok('이레 넘은 것만 있으면 파이썬을 안 부름', !asked);
eq('이레 넘은 것은 빠짐', dm.load(file).length, 0);

dm.track({ rids: ['c-3', 'c-4'], ts: '3.3', text, at: NOW }, file);
eq('묶음은 다 닫혀야 고침', await dm.sweep(async () => ['c-3'], update, NOW, file), 0);
eq('묶음 하나만 닫히면 남음', dm.load(file).length, 1);

fs.writeFileSync(file, '{깨진');
eq('깨진 파일은 빈 목록', dm.load(file), []);

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'assistant-scheduler.ts'), 'utf-8');
ok('스케줄러가 보낸 번호를 적음', /sessionDm\.track\(\{ rids: it\.track, ts/.test(src));
ok('스케줄러가 2분 점검에서 닫기를 부름', /sessionDm\.sweep\(sessionDmClosed, update\)/.test(src));
ok('닫기는 울릴 것이 없는 회차에도 — 빈 목록 반환보다 앞', src.indexOf('sessionDm.sweep(') < src.indexOf('if (!due.length) return failure;'));
const handler = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf-8');
ok('봇이 고치기 함수를 넘김', /updateMessage: async \(ts, text\)/.test(handler));

fs.rmSync(dir, { recursive: true, force: true });
if (fails.length) {
  console.error(`✗ 세션 결정 DM ${fails.length}건 실패\n  - ${fails.join('\n  - ')}`);
  process.exit(1);
}
console.log('✓ 세션 결정 DM — 닫힌 것만 고침 · 묻기 실패면 그대로 · 실패하면 다시 · 이레 뒤 그만 · 스케줄러와 봇이 부름');
