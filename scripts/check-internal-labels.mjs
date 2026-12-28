#!/usr/bin/env node
/**
 * 세나 DM 답의 내부 번호 점검 — `src/internal-labels.ts`(2026-11-23 · 사고 ic-20261123-4).
 *
 *   npm run build
 *   npm run check:labels
 *
 * 17:09 답 「답 대기에 `q-1123-mistake-rule`로 걸어 뒀어요」 그대로를 넣어 본다 — 봇이 붙잡고, Stop 훅이 같은 차례 안에서
 * 돌려보내고, 다시 쓴 답만 올라가는지. 훅이 봇보다 먼저 도는 겨루기 두 갈래와 훅이 아예 안 도는 경우(답을 잃지 않음),
 * 거르지 않는 차례(판, 서랍, 채널, 번호를 묻는 말), 미리 띄우기 지문이 안 흔들리는지, 옵션이 SDK 까지 가는지도 본다.
 *
 * 번호 모양은 업무 비서 레포 `bin/sena_labels.json` 이 정본이다 — 환경 변수 `SENA_LABELS_FILE` 이 있으면 그것을,
 * 없으면 이웃한 업무 비서 레포(`../work-assistant`)의 것을 읽는다. **진짜 모델을 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
// 스위치는 임시 폴더에서 읽는다 — 운영에서 켜고 꺼도 이 검사가 흔들리지 않게
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'check-labels-'));
process.env.WORK_ASSISTANT_STATE = STATE;
const L = require(path.join(ROOT, 'dist', 'internal-labels.js'));
const { SdkHandler } = require(path.join(ROOT, 'dist', 'sdk-handler.js'));

const RULES = process.env.SENA_LABELS_FILE || path.resolve(ROOT, '..', 'work-assistant', 'bin', 'sena_labels.json');
if (!fs.existsSync(RULES)) {
  console.error(`번호 모양 정본이 없습니다: ${RULES} — SENA_LABELS_FILE 로 알려 주세요`);
  process.exit(1);
}
L.setRulesFileForTest(RULES);

const fails = [];
const eq = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) fails.push(`${label}\n    받음 ${a}\n    기대 ${b}`);
};
const ok = (label, cond) => { if (!cond) fails.push(label); };

const INCIDENT = '문안은 이렇게 정해 두고, 답 대기에 `q-1123-mistake-rule`로 걸어 뒀어요. 승인하시면 반영할게요.';
const REWRITE = '고칠 문안을 드렸고, 실장님이 반영하라고 하시면 바로 고칠게요.';
const USER = '실수는 계속 고칠 수 있도록 기록해야함. 같은 실수를 반복하지 않는 것이 최우선임. 명시해둘 것.';
const stop = (sid, last, active = false) => L.labelStopHook({ hook_event_name: 'Stop', session_id: sid, stop_hook_active: active, last_assistant_message: last });

// 1. 찾기 — 사고 문장, 안 거를 글, 번호를 묻는 말
eq('17:09 답의 물음 번호', L.findLabels(INCIDENT), ['q-1123-mistake-rule']);
eq('한글 바로 뒤 번호', L.findLabels('물음q-1123-mistake-rule로'), ['q-1123-mistake-rule']);
eq('지시, 사고, 커밋 번호', L.findLabels('지시 90ea6219196b 를 사고 ic-20261123-4 에 이었고 `f56d3c8` 로 고쳤어요'),
  ['90ea6219196b', 'ic-20261123-4', 'f56d3c8']);
for (const t of ['TSK-141 은 오늘 마감이에요', '<https://dispatchflow.cc/board/3aa7487f9d2181ba8627fab6e496335d|판에서 보기>',
  '<!here> 확인했어요', '11/23(월) 17:09 에 보냈어요', '20261123 기준 3건']) eq(`안 거름: ${t}`, L.findLabels(t), []);
eq('번호를 물으신 말', L.findLabels(INCIDENT, '그 물음 번호 뭐야'), []);

// 2. 거르는 차례
eq('사람이 친 DM', L.wantGuard({ isDM: true, pushed: false, drawer: false, userText: USER }), true);
eq('판·메일이 넘긴 차례', L.wantGuard({ isDM: true, pushed: true, drawer: false, userText: USER }), false);
eq('서랍 차례', L.wantGuard({ isDM: true, pushed: false, drawer: true, userText: USER }), false);
eq('채널', L.wantGuard({ isDM: false, pushed: false, drawer: false, userText: USER }), false);
eq('번호를 묻는 DM', L.wantGuard({ isDM: true, pushed: false, drawer: false, userText: '근거 번호 알려 줘' }), false);
process.env.LABEL_GUARD = 'off';
eq('끄는 문', L.wantGuard({ isDM: true, pushed: false, drawer: false, userText: USER }), false);
delete process.env.LABEL_GUARD;

// 3. 사고 그대로 — 붙잡고, 돌려보내고, 다시 쓴 답만 올라감
{
  const sid = 's-incident';
  eq('번호 든 답은 안 올림', L.noteText(sid, INCIDENT, true, USER), 'hold');
  const r = await stop(sid, INCIDENT);
  eq('훅이 돌려보냄', r.decision, 'block');
  ok('돌려보내는 말에 붙잡은 번호와 답이 있음', r.reason?.includes('q-1123-mistake-rule') && r.reason?.includes(INCIDENT));
  eq('같은 글이 결과로 다시 와도 안 올림', L.noteText(sid, INCIDENT, true, USER), 'hold');
  eq('다시 쓴 답은 올림', L.noteText(sid, REWRITE, true, USER), 'post');
  eq('두 번째 멈춤은 그냥 둠', await stop(sid, REWRITE, true), {});
  eq('차례 끝에 따로 올릴 것 없음', L.finishTurn(sid), []);
}

// 4. 다시 쓴 답에도 번호가 남으면 그대로 올림(다시 돌려보낼 길이 없어 답을 잃지 않게)
{
  const sid = 's-stubborn';
  L.noteText(sid, INCIDENT, true, USER);
  await stop(sid, INCIDENT);
  eq('다시 쓴 답에 번호가 남아도 올림', L.noteText(sid, '여전히 q-1123-mistake-rule 이에요', true, USER), 'post');
  eq('차례 끝 남은 것 없음', L.finishTurn(sid), []);
}

// 5. 겨루기 — 훅이 봇보다 먼저 돌고, 기다리는 사이 봇이 읽음
{
  const sid = 's-race-a';
  const p = stop(sid, INCIDENT);   // 아직 봇은 그 세션의 글을 못 읽음 — 기록조차 없음
  // 기록이 없는 세션은 거르지 않는 세션이다 — 첫 글이 먼저 와야 한다. 앞 글 하나를 읽은 상태로 다시 잰다
  eq('기록 없는 세션은 그냥 멈춤', await p, {});
  L.noteText(sid, '확인해 볼게요', true, USER);
  const q = stop(sid, INCIDENT);
  await new Promise((r) => setTimeout(r, 100));
  eq('기다리는 사이 읽은 번호 답은 안 올림', L.noteText(sid, INCIDENT, true, USER), 'hold');
  const r = await q;
  eq('훅이 그 글을 보고 돌려보냄', r.decision, 'block');
  // 돌려보낸 뒤 다시 쓴 글이 안 왔다(한도, 오류) — 답을 잃지 않게 붙잡은 글을 그대로 올린다
  eq('다시 쓴 글이 없으면 붙잡은 답을 돌려줌', L.finishTurn(sid), [INCIDENT.trim()]);
}

// 6. 겨루기 — 기다려도 봇이 못 읽으면 훅이 그 글만 보고 돌려보내고, 뒤늦게 온 글은 안 올림
{
  const sid = 's-race-b';
  L.noteText(sid, '확인해 볼게요', true, USER);
  const t0 = Date.now();
  const r = await stop(sid, INCIDENT);
  eq('못 읽었어도 돌려보냄', r.decision, 'block');
  ok(`기다린 시간이 상한 안(${Date.now() - t0}ms)`, Date.now() - t0 < L.SEEN_WAIT_MS + 500);
  eq('뒤늦게 온 같은 글은 안 올림', L.noteText(sid, INCIDENT, true, USER), 'hold');
  eq('다시 쓴 답은 올림', L.noteText(sid, REWRITE, true, USER), 'post');
  eq('차례 끝 남은 것 없음', L.finishTurn(sid), []);
}

// 7. 훅이 아예 안 돌면(한도로 끊김 등) 붙잡은 답을 차례 끝에 그대로 돌려줌 — 답을 잃지 않음
{
  const sid = 's-nohook';
  L.noteText(sid, INCIDENT, true, USER);
  eq('붙잡은 답을 돌려줌', L.finishTurn(sid), [INCIDENT.trim()]);
}

// 7-b. 겹친 차례(ic-20261123-4 재검토 · 11/27 08:00) — 사람이 새 DM 으로 앞 차례 A 를 끊었고(기다리지 않음), 새 차례 B 가
//      같은 세션에서 번호 든 답을 붙잡은 뒤 A 가 먼저 끝났다. 예전에는 기록이 세션 하나라 A 의 차례 끝이 B 의 붙잡은 글을 그대로 올렸다
{
  const sid = 's-overlap';
  const a = L.newTurn();
  const b = L.newTurn();
  ok('차례 표는 차례마다 다름', a !== b);
  eq('A 가 번호 든 답을 붙잡음', L.noteText(sid, INCIDENT, true, USER, a), 'hold');
  L.claimTurn(sid, b);                                   // 사람이 새 DM — B 가 지금 차례
  eq('B 도 번호 든 답을 붙잡음', L.noteText(sid, '다른 답 q-1201-x-y 이에요', true, USER, b), 'hold');
  eq('끊긴 A 의 차례 끝은 아무것도 안 올림', L.finishTurn(a), []);
  const r = await stop(sid, '다른 답 q-1201-x-y 이에요');
  eq('훅은 B 의 붙잡은 글을 돌려보냄', r.decision, 'block');
  ok('돌려보내는 말에 A 의 글은 없음', !r.reason?.includes(INCIDENT));
  eq('B 의 다시 쓴 답은 올림', L.noteText(sid, REWRITE, true, USER, b), 'post');
  eq('B 의 차례 끝 남은 것 없음', L.finishTurn(b), []);
  // 훅이 못 돈 B 는 붙잡은 글을 차례 끝에 그대로 받음(답을 잃지 않음 — 끊긴 것은 A 뿐)
  const c = L.newTurn();
  L.claimTurn(sid, c);
  L.noteText(sid, INCIDENT, true, USER, c);
  eq('지금 차례는 붙잡은 글을 돌려받음', L.finishTurn(c), [INCIDENT.trim()]);
}

// 7-c. 끊긴 A 의 Stop 훅이 B 가 지금 차례가 된 뒤에 옴(work-assistant TSK-141.20 · d4271a06f986 결과의 위험) — 훅은 세션 번호로
//      지금 차례(B)를 찾으므로, A 의 마지막 글로 B 의 기록을 덮으면 B 의 붙잡은 답이 A 쪽으로 돌려보내져 「돌려보냄」 표시만 남고
//      B 의 훅은 그냥 멈추고 B 의 차례 끝도 안 올려 **B 의 답을 잃는다.** A 의 글이 번호가 있든 없든, A 가 거르는 차례든 아니든
{
  const B_HELD = '다른 답 q-1201-x-y 이에요';
  const cases = [
    ['번호 없는 A 의 마지막 글', '앞 차례는 여기까지 했어요.', true],
    ['번호 든 A 의 마지막 글', '앞 차례 답 q-1130-old-one 이에요', true],
    ['거르지 않던 A(판이 넘긴 차례)', '앞 차례 답 q-1130-old-two 이에요', false],
  ];
  for (const [name, aLast, aWant] of cases) {
    const sid = `s-late-${name}`;
    const a = L.newTurn();
    const b = L.newTurn();
    L.noteText(sid, aLast, aWant, USER, a);
    L.claimTurn(sid, b);
    eq(`${name}: B 가 번호 든 답을 붙잡음`, L.noteText(sid, B_HELD, true, USER, b), 'hold');
    eq(`${name}: A 의 늦은 훅은 그냥 멈추게 둠`, await stop(sid, aLast), {});
    const rb = await stop(sid, B_HELD);
    eq(`${name}: B 의 훅은 B 의 글을 돌려보냄`, rb.decision, 'block');
    ok(`${name}: 돌려보내는 말에 A 의 글은 없음`, !rb.reason?.includes(aLast));
    eq(`${name}: 끊긴 A 의 차례 끝은 아무것도 안 올림`, L.finishTurn(a), []);
    eq(`${name}: B 의 다시 쓴 답은 올림`, L.noteText(sid, REWRITE, true, USER, b), 'post');
    eq(`${name}: B 의 차례 끝 남은 것 없음`, L.finishTurn(b), []);
  }
  // 겨루기 — A 의 훅이 봇보다 먼저 A 의 마지막 글을 받음. 봇이 그 글을 A 차례로 읽으면 A 의 훅임을 안다
  {
    const sid = 's-late-race';
    const a = L.newTurn();
    const b = L.newTurn();
    const aLast = '앞 차례는 여기까지 했어요.';
    L.claimTurn(sid, b);
    L.noteText(sid, B_HELD, true, USER, b);
    const pending = stop(sid, aLast);
    setTimeout(() => L.noteText(sid, aLast, true, USER, a), 200);
    eq('겨루기: A 의 늦은 훅은 그냥 멈추게 둠', await pending, {});
    eq('겨루기: B 의 훅은 B 의 글을 돌려보냄', (await stop(sid, B_HELD)).decision, 'block');
    L.finishTurn(a);
    L.finishTurn(b);
  }
}

// 8. 거르지 않는 차례는 번호가 있어도 올리고 훅도 그냥 둠
{
  const sid = 's-off';
  eq('거르지 않는 차례', L.noteText(sid, INCIDENT, false, USER), 'post');
  eq('훅은 그냥 둠', await stop(sid, INCIDENT), {});
}

// 8-b. 대체 엔진(Claude API 크레딧, GPT, agy) 답 — 다시 쓰게 할 길이 없어 서랍 답처럼 보통 말로 바꿔 넣는다(work-assistant
//      TSK-141.20, 사고 ic-20261123-4 의 다음 개발 거리). 바꾼 글은 파이썬 `sena_labels.scrub` 과 글자까지 같아야 한다(정본 하나)
{
  eq('물음 번호', L.scrubLabels(INCIDENT), '문안은 이렇게 정해 두고, 답 대기에 그 물음로 걸어 뒀어요. 승인하시면 반영할게요.');
  eq('지시, 사고, 커밋 번호', L.scrubLabels('지시 90ea6219196b 를 사고 ic-20261123-4 에 이었고 `f56d3c8` 로 고쳤어요'),
    '지시 … 를 사고 그 사고 기록 에 이었고 … 로 고쳤어요');
  eq('주소 안은 안 바꿈', L.scrubLabels('<https://desk.dispatchflow.cc/r/90ea6219196b|데스크> 에서 90ea6219196b 확인'),
    '<https://desk.dispatchflow.cc/r/90ea6219196b|데스크> 에서 … 확인');
  eq('번호를 물으신 말이면 그대로', L.scrubLabels(INCIDENT, '그 물음 번호 뭐야'), INCIDENT);
  eq('번호 없는 글은 그대로', L.scrubLabels(REWRITE), REWRITE);

  const dm = { isDM: true, pushed: false, drawer: false, userText: USER };
  delete process.env.LABEL_GUARD_FALLBACK;
  eq('스위치 꺼짐(기본) — 그대로', L.scrubFallbackReply(dm, INCIDENT), INCIDENT);
  process.env.LABEL_GUARD_FALLBACK = 'on';
  eq('켜면 사람이 친 DM 은 바꿈', L.scrubFallbackReply(dm, INCIDENT), L.scrubLabels(INCIDENT));
  eq('켜도 판·메일이 넘긴 차례는 그대로', L.scrubFallbackReply({ ...dm, pushed: true }, INCIDENT), INCIDENT);
  eq('켜도 서랍 차례는 그대로(서랍 쓰기가 거름)', L.scrubFallbackReply({ ...dm, drawer: true }, INCIDENT), INCIDENT);
  eq('켜도 채널은 그대로', L.scrubFallbackReply({ ...dm, isDM: false }, INCIDENT), INCIDENT);
  process.env.LABEL_GUARD = 'off';
  eq('번호 문 전체를 끄면 그대로', L.scrubFallbackReply(dm, INCIDENT), INCIDENT);
  delete process.env.LABEL_GUARD;
  delete process.env.LABEL_GUARD_FALLBACK;

  // 배선 — 대체 칸 셋이 답을 올리기 전에 거침
  const handler = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
  ok('Claude API 칸', /const reply = this\.fallbackReply\(event, channel, text\.trim\(\)\);/.test(handler));
  ok('GPT 칸', /const reply = this\.fallbackReply\(event, channel, r\.text\.trim\(\)\);/.test(handler));
  ok('agy 칸', /const said = this\.fallbackReply\(event, channel, plan\.reply\);/.test(handler));
}

// 10. 안쪽 말 일곱(스위치 inner_words) — 꺼져 있으면 지금처럼 나가고, 켜면 같은 길로 다시 쓰게 한다
{
  const ANSWER = '세나 실행기에 맡겨 뒀어요. 장부에도 적었어요.';
  eq('안쪽 말 찾기', L.findInner(ANSWER), ['실행기', '장부']);
  eq('실장님이 쓰신 낱말은 뺌', L.findInner(ANSWER, '실행기는 왜 멈췄어?'), ['장부']);
  for (const t of ['현관문을 닫았어요', '공장부터 볼게요', '실장부터 여쭤요', '실행기록을 봤어요', '실행기간이 길어요', '「스위치 켜기」 업무예요', '`병합` 이라고 적혀 있어요',
    '<https://a.b/|병합 기록>을 보세요', '> 브랜치 병합 요청드립니다', '원가_병합본.xlsx 를 올렸어요', "'병합'이라는 말"]) eq(`안쪽 말 아님: ${t}`, L.findInner(t), []);
  // 제품과 사무 낱말, 남에게 보내실 글(12/28 RV1)
  for (const t of ['고객사 네트워크 스위치를 바꿨어요', '테스트 실행기 설정만 남았어요', '엑셀 셀 병합을 풀었어요', 'PR 이 오늘 병합됐어요', '장부 마감은 내일이에요',
    '안녕하세요, 홍길동입니다.\n요청하신 실행기 설정과 병합 일정을 안내드립니다.\n감사합니다.']) eq(`안쪽 말 아님: ${t}`, L.findInner(t), []);
  for (const t of ['이번 심사가 첫 관문이에요', '회의실 스위치는 문 옆이에요', '은행에서 번호표 뽑고 기다려요']) eq(`안쪽 말 아님: ${t}`, L.findInner(t), []);
  eq('써 달라고 하신 글은 안 봄', L.findInner('실행기 점검으로 하루 멈춥니다', '팀장들한테 뭐라고 하지'), []);
  for (const q of ['메일 온 거 정리해 줘', '보고서 작성 어디까지 됐어?', '그 세션 뭐라고 했어?', '한글 문서 정리는 언제 해']) eq(`평범한 물음에는 그대로 봄: ${q}`, L.findInner(ANSWER, q), ['실행기', '장부']);
  eq('세나의 것은 그대로 잡음', L.findInner('말씀 장부 정리를 끝냈고 스위치를 켰어요. 커밋, 병합까지 했어요'), ['장부', '병합', '스위치']);
  eq('붙여 쓴 작업트리', L.findInner('작업트리에서 고쳤어요'), ['작업 트리']);
  const sid = 'inner-off';
  eq('스위치 꺼짐(기본) — 올림', L.noteText(sid, ANSWER, true, USER), 'post');
  L.finishTurn(sid);
  fs.mkdirSync(path.join(STATE, 'stanley'), { recursive: true });
  fs.writeFileSync(path.join(STATE, 'stanley', 'sena-switches.json'), '{"inner_words": true}');
  const on = 'inner-on';
  eq('켜면 안 올림', L.noteText(on, ANSWER, true, USER), 'hold');
  const out = await stop(on, ANSWER);
  eq('돌려보냄', out.decision, 'block');
  ok('안내에 걸린 낱말과 풀어 쓸 말', /안쪽 말\(실행기, 장부\)/.test(out.reason) && /실행기: 제가 맡긴/.test(out.reason) && /나머지는 글자 그대로/.test(out.reason) && /더하지 않아요/.test(out.reason) && !/스위치:/.test(out.reason));
  eq('다시 쓴 답은 낱말이 남아도 올림', L.noteText(on, '장부에 적어 뒀어요', true, USER), 'post');
  eq('차례 끝에 따로 올릴 것 없음', L.finishTurn(on), []);
  const both = 'inner-both';
  L.noteText(both, `${INCIDENT} 스위치는 꺼 뒀어요.`, true, USER);
  const b = await stop(both, `${INCIDENT} 스위치는 꺼 뒀어요.`);
  ok('번호와 낱말이 함께면 둘 다 알림', /내부 번호\(q-1123-mistake-rule\)와 안쪽 말\(스위치\)/.test(b.reason) && /처음부터 다시/.test(b.reason));
  L.finishTurn(both);
  // 돌려보낸 뒤 온 글이 중간 글이라 버려지고 차례가 끊기면 붙잡은 답을 올린다(12/29 RV2)
  L.noteText('inner-cut', ANSWER, true, USER);
  await stop('inner-cut', ANSWER);
  L.noteText('inner-cut', '다시 확인해 볼게요', true, USER);
  L.forgetRewrite('inner-cut');
  eq('중간 글만 오고 끊김 — 붙잡은 답을 잃지 않음', L.finishTurn('inner-cut'), [ANSWER]);
  L.noteText('inner-two', ANSWER, true, USER);
  await stop('inner-two', ANSWER);
  L.noteText('inner-two', '맡겨 뒀어요', true, USER);
  L.markPosted('inner-two');
  L.forgetRewrite('inner-two');
  eq('다시 쓴 답이 올라간 뒤 버려진 중간 글 — 원래 답을 또 안 올림', L.finishTurn('inner-two'), []);
  eq('거르지 않는 차례는 켜져도 올림', L.noteText('inner-want', ANSWER, false, USER), 'post');
  L.finishTurn('inner-want');
  eq('대체 엔진 답의 번호 바꾸기는 낱말을 안 건드림', L.scrubLabels(ANSWER), ANSWER);
  fs.rmSync(STATE, { recursive: true, force: true });
}

// 9. 미리 띄우기 지문과 SDK 옵션 — 훅 객체는 늘 같고 SDK 까지 간다
eq('지문에 찍히는 모양', JSON.parse(JSON.stringify(L.LABEL_HOOKS)), { Stop: [{ hooks: [null] }] });
{
  let seen = null;
  SdkHandler.queryFn = ({ options }) => { seen = options; return { async *[Symbol.asyncIterator]() {}, interrupt() {} }; };
  const h = new SdkHandler({ getServerConfiguration: () => ({}), getDefaultAllowedTools: () => [] });
  h.runQuery('x', { workingDirectory: ROOT, hooks: L.LABEL_HOOKS });
  ok('훅이 SDK 옵션에 실림', seen?.hooks === L.LABEL_HOOKS);
}

if (fails.length) {
  console.error(`실패 ${fails.length}건:\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
console.log('check:labels — 통과');
