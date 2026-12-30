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
const { asksTodayPlan, missingTodayDue } = createRequire(import.meta.url)(path.join(ROOT, 'dist', 'today-due.js'));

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

// 앞 답에 이미 나온 업무를 또 알리지 않는가 — [제목, 말씀, 답, 알려야 하나]. 애매하면 알리는 쪽이 맞다.
const TITLE = '김하늘 전임에게 답하기 — 홍보용 MCP 서버 반영 여부';
const DUE = [
  // 12/24 12:48 — 말 순서만 바꿔 적은 업무를 또 알렸다(이름만 바꿈)
  [TITLE, '', '    ◦ 김하늘 전임에게 홍보용 MCP 서버 반영 여부 답하기: 김하늘 전임은 오후 반차', false],
  [TITLE, '', '• *김하늘 전임께* 홍보용 MCP 서버의 반영 여부를 답하기', false],
  [TITLE, '오늘 홍보용 MCP 서버 반영 여부 김하늘 전임에게 답하기, 산책', '네', false],
  ['견적서 검토', '', '• 견적서를 검토', false],
  ['견적서 검토', '', '• 견적서 검토: 오전에 하시면 됩니다', false],
  // 비슷하지만 다른 일이거나 애매하다
  [TITLE, '', '• 이바다 전임에게 홍보용 MCP 서버 반영 여부 답하기', true],
  [TITLE, '', '• 김하늘 전임에게 홍보용 MCP 서버 일정 답하기', true],
  [TITLE, '', '• 김하늘 전임에게 답하기\n• 홍보용 MCP 서버 반영 여부', true],
  ['견적서 검토', '', '• 견적서 보내기, 검토 회의', true],
  ['견적서 검토', '', '• 견적서, 검토 회의', true],
  ['견적서 검토', '', '• 검토 견적서 양식 만들기', true],
  ['견적서 검토', '', '• 견적서 보내고 계약서 검토', true],
  ['자료를 본사에서 지사로 옮기기', '', '• 자료를 지사에서 본사로 옮기기', true],
  ['2027 상반기 목표 정하기 회의', '', '• 2026 상반기 목표 정하기 회의', true],
  ['정기 모임 준비', '', '• 모임 대화방 마무리 인사', true],
  // 독립 검토(12/31)가 찾은 것 — 낱말 끝 글자, 바뀐 순서, 기호만 다른 딴 일
  ['설계도 검토', '', '• 설계 검토는 오후에 하시면 됩니다', true],
  ['견적가 검토', '', '• 견적 검토', true],
  ['앱 1.2 배포 준비', '', '• 앱 2.1 배포 준비', true],
  ['서버 점검 전 백업 확인', '', '• 백업 서버 점검 전 확인', true],
  ['영업팀의 개발팀 지원 계획', '', '• 개발팀의 영업팀 지원 계획', true],
  ['신입이 멘토를 평가하기', '', '• 신입을 멘토가 평가하기', true],
  ['C++ 교육 자료 만들기', '', '• C# 교육 자료 만들기', true],
  ['견적서 검토', '', '• 견적서 / 검토 회의 참석', true],
  ['견적서 검토', '', '• 견적서의 검토 양식 만들기', true],
  ['12월 정산', '', '• 1~2월 정산', true],
  ['디자인 검토 — 계약서', '', '• 디자인 계약서 검토', true],
  ['견적서 검토', '', '• 견적서 (검토 회의는 따로)', true],
  ['부서 봇 — 시트 교대 · 간식', '', '• *부서 봇 — 시트 교대·간식(TSK-9)* 기록에 남김', false],
];
for (const [title, request, answer, tell] of DUE) {
  if (!!missingTodayDue([{ id: 'TSK-1', title, kind: 'soft' }], request, answer) !== tell) {
    bad.push(`${tell ? '알려야 하는데 뺌' : '이미 나왔는데 또 알림'} — ${title} / ${(request + answer).trim()}`);
  }
}
// 초벌이 준비된 업무는 답이 초벌까지 말해야 나온 것이다
const withDraft = [{ id: 'TSK-1', title: TITLE, kind: 'soft', draft: '답장 초벌' }];
if (!missingTodayDue(withDraft, '', DUE[0][2])) bad.push('초벌을 안 말했는데 뺌');
if (missingTodayDue(withDraft, '', `• ${TITLE}\n• 답장 초벌: 준비 완료`)) bad.push('초벌까지 말했는데 또 알림');

for (const b of bad) console.log('  ✗ ' + b);
console.log(bad.length ? `실패 ${bad.length}건` : `통과 ${YES.length + NO.length + DUE.length + 2}개 — 오늘 할 일을 말씀하셨는지, 이미 나온 업무를 또 알리지 않는지`);
process.exit(bad.length ? 1 : 0);
