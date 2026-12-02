/**
 * **서랍 답 모양(JSON)이 DM 에 그대로 나가지 않는다** — 도구 허락 뒤 재개처럼 서랍 차례가 아닌 길로 불린 세나 세션이
 * `{"facts":…,"answer":…}` 로 답하면 DM 에는 answer 만(`src/drawer-leak.ts`, 12/02 16:31 재발).
 *
 *   npm run build
 *   npm run check:drawerleak
 *
 * 본다 — 실제 새어 나간 모양(울타리 없음, 울타리 있음)에서 answer 만, 서랍 칸이 없는 JSON 과 보통 글은 그대로,
 * 감싼 say 가 블록을 걷고 글만 바꿈, handleMessage 가 서랍 차례가 아닐 때만 감쌈. **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawerAnswer, guardDrawerLeak } from '../dist/drawer-leak.js';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

const leaked = '{"facts":["아까 탭이 안 보인 까닭"],"basis":"WezTerm 탭 화면 확인","blocks":[],"answer":"이번에는 보일 거예요!\\n아까는 꺼졌어요."}';
ok('울타리 없는 서랍 답 → answer', drawerAnswer(leaked) === '이번에는 보일 거예요!\n아까는 꺼졌어요.');
ok('울타리 있는 서랍 답 → answer', drawerAnswer('```' + leaked + '```') === '이번에는 보일 거예요!\n아까는 꺼졌어요.');
ok('json 표시 울타리 → answer', drawerAnswer('```json\n' + leaked + '\n```') === '이번에는 보일 거예요!\n아까는 꺼졌어요.');
ok('answer 만 있는 JSON 은 그대로', drawerAnswer('{"answer":"다른 용도"}') === null);
ok('보통 글은 그대로', drawerAnswer('실장님, {괄호} 든 말이에요') === null);
ok('깨진 JSON 은 그대로', drawerAnswer('{"facts":[,"answer":"x"}') === null);
ok('빈 answer 는 그대로', drawerAnswer('{"facts":[],"answer":"  "}') === null);

const sent = [];
const say = guardDrawerLeak(async (m) => { sent.push(m); return {}; });
await say({ text: leaked, thread_ts: '1.2', blocks: [{ type: 'section' }] });
await say({ text: '보통 답이에요', thread_ts: '1.2' });
await say(leaked);
ok('감싼 say — 글은 answer, 스레드는 그대로, 블록은 걷음',
  sent[0].text === '이번에는 보일 거예요!\n아까는 꺼졌어요.' && sent[0].thread_ts === '1.2' && !('blocks' in sent[0]));
ok('감싼 say — 보통 글 그대로', sent[1].text === '보통 답이에요');
ok('감싼 say — 문자열도', sent[2] === '이번에는 보일 거예요!\n아까는 꺼졌어요.');

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf-8');
const head = src.slice(src.indexOf('async handleMessage(event: MessageEvent'), src.indexOf('async handleMessage(event: MessageEvent') + 600);
ok('handleMessage 가 서랍 차례가 아닐 때만 감쌈', /if \(!event\.drawer\) say = guardDrawerLeak\(say\);/.test(head));

if (fails.length) {
  console.error('check:drawerleak 실패\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('check:drawerleak 통과 — 서랍 답 모양 7갈래, 감싼 say 3갈래, 배선');
