/**
 * 오늘 할 일을 말씀하신 DM 인가(`asksTodayPlan`) — 맞으면 오늘 마감인데 빠진 업무를 답 뒤에 덧붙인다.
 *
 *   npm run check:todaydue     (먼저 `npm run build`)
 *
 * 헛걸리면 상관없는 답 뒤에 업무 목록이 붙으므로 **안 걸려야 할 것**을 더 많이 본다. 문장은 모두 지어낸 것이다.
 */
import './lib/fresh-dist.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { asksTodayPlan } = createRequire(import.meta.url)(path.join(ROOT, 'dist', 'today-due.js'));

const YES = [
  // 전부터 — 묻는 말, 두 줄 넘는 목록
  '오늘 할 일 뭐 있지?',
  '오늘 할 일은?',
  '오늘 내가 끝내야 하는 일은\n• 보고서 검토하기\n• 자료 보내기',
  // 한 문장(2026-12-27)
  '오늘 은행 들러야하고 화분 물 줘야하고, 책 반납해야하고(두 권), 영수증 내야함.',
  '오늘은 견적서를 보내야 하고 회의실도 잡아야 해',
  '오늘할일은 책상 정리와 서류 고치기와 산책',
  '오늘 내가 할 일은 자료 검토, 메일 답장',
];
const NO = [
  '오늘 보고해야 하는데 지난 회의 내용 정리해줘',            // 할 일 하나를 시키심
  '오늘 퇴근 전까지 보고서 보내기',
  '오늘 회의에서 말해야 하고 자료도 봐야 하는데 어디 있지?',   // 다른 것을 물으심
  '오늘 왜 이렇게 느려야 하고 멈춰야 하는지',
  '오늘은 좀 쉬어야 한다',
  '내일 자료 보내야 하고 회의도 해야 해',
  '어제 말한 대로 오늘 보내야 하고 확인도 해야 해',
  '난 오늘 검토만 하고 끝',
  '오늘은 쉬어야 해서 그건 내일 해야 해',
  '오늘 회의에서 예산 줄여야 한다고 했고 인원도 줄여야 한다는데',
  `오늘 결과 — 확인해야 하고 고쳐야 하는 것 ${'긴 글 '.repeat(80)}`,  // 붙여 넣은 긴 글
];
const bad = [...YES.filter((t) => !asksTodayPlan(t)).map((t) => `걸려야 하는데 안 걸림 — ${t}`),
  ...NO.filter((t) => asksTodayPlan(t)).map((t) => `안 걸려야 하는데 걸림 — ${t.slice(0, 60)}`)];
for (const b of bad) console.log('  ✗ ' + b);
console.log(bad.length ? `실패 ${bad.length}건` : `통과 ${YES.length + NO.length}개 — 오늘 할 일을 말씀하셨는지`);
process.exit(bad.length ? 1 : 0);
