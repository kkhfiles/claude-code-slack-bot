/**
 * 08시 아침 브리핑 일정의 「출장과 겹침」 꼬리 — 12/09 KAI 종일 출장 날의 달력 그대로 재현(ic-20261209-1).
 *
 *   npm run check:away     (먼저 `npm run build`)
 *
 * 그날 브리핑이 「종일 [이름] 출장」과 「09:00 데일리 미팅」을 나란히 실었다. 이름은 가짜로 바꿔 넣는다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { awayMarks, awayRule } = require(path.join(ROOT, 'dist', 'away-mark.js'));

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
};

const ME = '홍길동';
const WORDS = '출장|휴가|연차|휴무|병가|외근|대체휴일|오전 ?반차';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'away-mark-'));
fs.writeFileSync(path.join(dir, 'config.json'),
  JSON.stringify({ calendar: { me: ME, away_words: WORDS, present_words: '오후 ?반차' } }), 'utf-8');
const rule = awayRule(dir);

const allday = (title) => ({ title, isAllDay: true, startTime: 'all-day:2026-12-09' });
const at = (hm, title) => ({ title, isAllDay: false, startTime: `2026-12-09T${hm}:00+09:00` });
const DAY = [allday(`[${ME}] 출장 - 감항인증 부서 DCCC 설명`), at('09:00', '데일리 미팅'), at('10:00', '연구소 데모'),
  at('12:00', '연구소장님 팀장 점심식사')];

eq('12/09 그대로 — 시각 일정 셋에 꼬리', awayMarks(DAY, rule), ['', ' (출장과 겹침)', ' (출장과 겹침)', ' (출장과 겹침)']);
eq('남의 출장은 안 겹침', awayMarks([allday('[다른사람] 출장 - 미팅'), at('09:00', '데일리 미팅')], rule), ['', '']);
eq('오후반차는 데일리가 열림', awayMarks([allday(`${ME} 오후반차`), at('09:00', '데일리 미팅')], rule), ['', '']);
eq('휴가는 「와」', awayMarks([allday(`${ME} 휴가`), at('09:00', '데일리 미팅')], rule), ['', ' (휴가와 겹침)']);
eq('오전 반차는 13시 전만', awayMarks([allday(`${ME} 오전 반차`), at('09:00', '데일리'), at('14:00', '회의')], rule),
  ['', ' (오전반차와 겹침)', '']);
eq('12/11 꼴 — 「[이름] 휴가」와 「이름 오후반차」가 함께면 오전 데일리는 열림',
  awayMarks([allday(`[${ME}] 휴가`), allday(`${ME} 오후반차`), at('09:00', '데일리 미팅')], rule), ['', '', '']);
eq('남의 오후반차는 안 봄', awayMarks([allday(`[${ME}] 휴가`), allday('[다른사람] 오후반차'), at('09:00', '데일리')], rule),
  ['', '', ' (휴가와 겹침)']);
eq('규칙이 없으면 표시 안 함', awayMarks(DAY, null), ['', '', '', '']);
eq('config 를 못 읽으면 규칙 없음', awayRule(path.join(dir, '없음')), null);
fs.rmSync(dir, { recursive: true, force: true });

if (fails.length) {
  console.error(`❌ 출장 겹침 표시 ${fails.length}건 실패\n  ` + fails.join('\n  '));
  process.exit(1);
}
console.log('✅ 출장 겹침 표시 — 12/09 재현, 남의 출장, 반차, 조사, 규칙 없음');
