#!/usr/bin/env node
/**
 * 세나 DM 답의 합쇼체 끝말 바꾸기 점검 — `src/reply-tone.ts`(2026-12-26 · work-assistant TSK-141.161).
 *
 *   npm run build
 *   npm run check:tone
 *
 * 규칙대로 바뀌는 끝말, 앞말을 봐야 갈리는 끝말, 못 갈라 두는 끝말, 안 바꾸는 곳(코드, 인용, 주소, 초안, 굳은 인사말),
 * 스위치가 꺼졌을 때 그대로인지, 답 길에 실제로 붙어 있는지를 본다. **모델을 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'check-tone-'));
process.env.WORK_ASSISTANT_STATE = state;          // 운영 스위치 파일을 읽지 않게
const T = require(path.join(ROOT, 'dist', 'reply-tone.js'));

const fails = [];
const eq = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) fails.push(`${label}\n    받음 ${a}\n    기대 ${b}`);
};
const ok = (label, cond) => { if (!cond) fails.push(label); };
const say = (text, question = '') => T.politeReply(text, question).text;

// 1. 규칙대로 바뀌는 끝말
for (const [from, to] of Object.entries({
  필요합니다: '필요해요', 됩니다: '돼요', 있습니다: '있어요', 없습니다: '없어요', 못했습니다: '못했어요', 않았습니다: '않았어요',
  모릅니다: '몰라요', 어렵습니다: '어려워요', 이렇습니다: '이래요', 여쭙니다: '여쭤요', 올립니다: '올려요', 지웁니다: '지워요', 바꿉니다: '바꿔요',
  바뀝니다: '바뀌어요', 만듭니다: '만들어요', 돕니다: '돌아요', 압니다: '알아요', 큽니다: '커요', 나쁩니다: '나빠요', 셉니다: '세어요',
  보입니다: '보여요', 붙입니다: '붙여요', 움직입니다: '움직여요', 커보입니다: '커보여요', 정보입니다: '정보예요', 후보입니다: '후보예요',
  것입니다: '거예요', 뿐입니다: '뿐이에요', 때문입니다: '때문이에요', 아닙니다: '아니에요', 하십니다: '하세요', 마십니다: '마셔요', 싣습니다: '실어요',
  하겠습니다: '할게요', 만들겠습니다: '만들게요', 확인하겠습니다: '확인할게요', 좋겠습니다: '좋겠어요', 알겠습니다: '알겠어요',
  주시겠습니까: '주시겠어요', 있습니까: '있나요', 무엇입니까: '무엇인가요', 주십시오: '주세요', 마십시오: '마세요', 보여줍니다: '보여줘요',
})) eq(from, T.politeWord(from), to);

// 2. 앞말을 봐야 갈리는 끝말
for (const [from, to] of [
  ['알려 줍니다.', '알려 줘요.'], ['근거를 줍니다.', '근거를 줘요.'], ['건수가 줍니다.', '건수가 줍니다.'],
  ['했을 겁니다.', '했을 거예요.'], ['내일 보일 겁니다.', '내일 보일 거예요.'], ['전화를 겁니다.', '전화를 걸어요.'],
  ['예약을 겁니다.', '예약을 겁니다.'], ['내일 겁니다.', '내일 겁니다.'],
  ['예산을 줄입니다.', '예산을 줄여요.'], ['명령 한 줄입니다.', '명령 한 줄이에요.'], ['남긴 줄입니다.', '남긴 줄입니다.'],
  ['실장님께 묻습니다.', '실장님께 물어요.'], ['기록에 묻습니다.', '기록에 묻습니다.'],
  ['모두 3입니다.', '모두 3이에요.'], ['모두 45입니다.', '모두 45예요.'], ['81%입니다.', '81%예요.'], ['$1.80입니다.', '$1.80예요.'],
  ['마지막이 09:52입니다.', '마지막이 09:52이에요.'], ['10/2입니다.', '10/2입니다.'], ['**2.8건**입니다.', '**2.8건**이에요.'],
  ['「알림」입니다.', '「알림」이에요.'], ['「괜찮아요」입니다.', '「괜찮아요」예요.'], ['HTML입니다.', 'HTML이에요.'], ['PoC입니다.', 'PoC입니다.'],
]) eq(from, say(from), to);

// 3. 못 가르거나 바꾸면 안 되는 끝말은 그대로
for (const t of ['거기 삽니다.', '감사합니다', '죄송합니다', '필요하겠습니다', '값이 올라가겠습니다', '되겠습니다', '바랍니다', '달아 놨답니다!',
  '있습니다만', '아니다', '매니저니까', '바쁘니까요']) eq(`그대로: ${t}`, T.politeReply(t).text, t);

// 4. 안 바꾸는 곳
for (const t of ['「반영했습니다」 같은 말', '`필요합니다` 라는 글자', '```\n필요합니다.\n```', '> 검토가 필요합니다.', '&gt; 검토가 필요합니다.',
  '“필요합니다”', '"필요합니다"', "'필요합니다'", '<https://a.b/c|필요합니다>', '[필요합니다](https://a.b/필요합니다)']) {
  if (t.startsWith('[')) eq(`주소 안: ${t}`, say(t), '[필요해요](https://a.b/필요합니다)');
  else eq(`안 바꿈: ${t}`, say(t), t);
}
eq('인용은 두고 바깥만', say('「반영했습니다」라고 적혀 있습니다.'), '「반영했습니다」라고 적혀 있어요.');

// 5. 남에게 보낼 초안 — 인사말, 맺음말, 머리가 있으면 통째로. 써 달라고 하신 말이면 세나 말이 없는 줄만 둔다
for (const t of ['안녕하세요, 홍길동입니다.\n자료를 보냅니다.', '검토가 필요합니다.\n감사합니다.', '메일 초안:\n검토가 필요합니다.', '제목: 회신\n검토했습니다.',
  '자료를 보냅니다.\n홍길동 드림']) eq(`초안: ${t}`, say(t), t);
eq('「알려 드림」은 맺음말이 아님', say('• 결과를 나눠 알려 드림\n• 파일은 없습니다.'), '• 결과를 나눠 알려 드림\n• 파일은 없어요.');
eq('초안 줄은 두고 세나 줄만', say('일정이 바뀌었습니다. 확인 바랍니다.\n이대로 넣어 둘게요. 발송은 직접 하시면 됩니다.', '회신 메일 써 줘'),
  '일정이 바뀌었습니다. 확인 바랍니다.\n이대로 넣어 둘게요. 발송은 직접 하시면 돼요.');

// 독립 검토가 짚은 것(12/26) — 고쳐 달라는 말 뒤의 초안, 짐작을 약속으로, 동사를 이름씨로, 옮긴 말과 파일 이름
eq('고쳐 달라고 하신 초안', say('이렇게 바꿨어요.\n\n내일 일정을 공유합니다.', '더 정중하게 바꿔 줘'), '이렇게 바꿨어요.\n\n내일 일정을 공유합니다.');
eq('부탁 없이 따로 선 합쇼체 문단', say('이렇게 두면 어때요?\n\n내일 일정을 공유합니다.'), '이렇게 두면 어때요?\n\n내일 일정을 공유합니다.');
for (const t of ['주요 안건은 다음과 같습니다.', '필요 시 다시 공유합니다.']) eq(`초안 줄의 「요」: ${t}`, say(t, '메일 써 줘'), t);
for (const t of ['일정이 위험하겠습니다', '영향을 받겠습니다', '시간이 더 들어가겠습니다', '화면에 보입니까?', '값을 높입니까?', '결과가 달라보입니다', '저는 사용자랍니다', '눈이 부십니다',
  '>>> 안건 공유\n검토가 필요합니다', '첨부는 안내드립니다.docx', '자료/필요합니다 폴더', '확인했습니다 라고 적혀 있어요']) eq(`그대로: ${t}`, say(t), t);
for (const [a, b] of [['서버를 사들입니다', '서버를 사들여요'], ['카드가 깜빡입니다', '카드가 깜빡여요'], ['남은 것들입니다', '남은 것들이에요'],
  ['마감은 16:00입니다', '마감은 16:00예요'], ['값이 모자랍니다', '값이 모자라요']]) eq(a, say(a), b);

// 6. 스위치 — 파일이 없거나 꺼졌으면 그대로, 켜면 바꿈
const file = path.join(state, 'stanley', 'sena-switches.json');
eq('파일 없음', T.toneReply('필요합니다.'), '필요합니다.');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, '{"reply_tone": false}');
eq('꺼짐', T.toneReply('필요합니다.'), '필요합니다.');
fs.writeFileSync(file, '{"reply_tone": true}');
eq('켜짐', T.toneReply('필요합니다.'), '필요해요.');
eq('넘어지면 그대로', T.toneReply('필요합니다.', '', () => { throw new Error('x'); }), '필요합니다.');

// 7. 배선 — DM 답과 대체 엔진 답이 거친다. 서랍은 안 거친다(서랍 쓰기의 몫)
const handler = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
ok('배선: DM 답', /this\.formatMessage\(toned\(t\), last\)/.test(handler));
ok('배선: DM 이고 서랍이 아닐 때만', /const toned = \(t: string\) => \(isDM && !event\.drawer \? toneReply\(t, text \|\| ''\) : t\);/.test(handler));
ok('배선: 대체 엔진 답', /return isDM && !event\.drawer \? toneReply\(out, event\.text \|\| ''\) : out;/.test(handler));

fs.rmSync(state, { recursive: true, force: true });
if (fails.length) {
  console.error(`실패 ${fails.length}건:\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
console.log('check:tone — 통과');
