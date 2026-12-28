#!/usr/bin/env node
/**
 * DM 세션이 밖으로 쓰기 전에 묻는가, 승인 단추에 무엇을 허락하는지 보이는가 — `src/outward-ask.ts`(work-assistant TSK-141.201).
 *
 *   npm run build
 *   npm run check:outward
 *
 * 묻는 것과 안 묻는 것, 스위치, 허락하신 차례만 지나가는지, 단추 위의 글, 메일 차례 표시, 배선을 본다. **모델도 슬랙도 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-outward-'));
process.env.WORK_ASSISTANT_STATE = TMP;
process.env.WORK_CAPTURE_STATE_DIR = path.join(TMP, 'cap');
const O = require(path.join(ROOT, 'dist', 'outward-ask.js'));
const P = require(path.join(ROOT, 'dist', 'capture-pointer.js'));
const F = require(path.join(ROOT, 'dist', 'dm-fallback.js'));
const { SlackHandler } = require(path.join(ROOT, 'dist', 'slack-handler.js'));

const fails = [];
const eq = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) fails.push(`${label}\n    받음 ${a}\n    기대 ${b}`);
};
const ok = (label, cond) => { if (!cond) fails.push(label); };
const CAL = 'mcp__google-calendar__';
const guest = { summary: '회의', attendees: [{ email: 'a@example.com' }] };

// 1. 무엇을 묻나
for (const [tool, input] of [[`${CAL}create-event`, guest], [`${CAL}create-events`, { events: [{ summary: '혼자' }, guest] }], [`${CAL}update-event`, {}],
  [`${CAL}delete-event`, {}], [`${CAL}respond-to-event`, {}], ['mcp__claude_ai_Google_Calendar__create_event', guest], ['mcp__claude_ai_Google_Calendar__delete_event', {}],
  ['mcp__claude_ai_Slack__slack_send_message', {}], ['mcp__claude_ai_Slack__slack_schedule_message', {}], ['mcp__claude_ai_Google_Docs__update_doc', {}],
  ['mcp__claude_ai_Google_Sheets__append_values', {}], [`${CAL}create-event`, { summary: '회의', attendees: '[{"email":"a@example.com"}]' }],
  [`${CAL}create-event`, { event: { attendees: [{ email: 'a@example.com' }] } }], [`${CAL}quick-add-event`, {}], ['mcp__google_calendar__delete-event', {}], ['mcp__notion__create_page', {}]]) ok(`물어야 함: ${tool}`, O.needsAsk(tool, input));
for (const [tool, input] of [[`${CAL}create-event`, { summary: '혼자 정리' }], [`${CAL}create-event`, { summary: '혼자', attendees: [] }], [`${CAL}create-event`, { summary: '혼자', calendarId: 'me@example.com' }], [`${CAL}list-events`, {}], [`${CAL}get-freebusy`, {}],
  ['mcp__claude_ai_Slack__slack_read_channel', {}], ['mcp__claude_ai_Slack__slack_search_public', {}], ['mcp__claude_ai_Slack__slack_send_message_draft', {}],
  ['mcp__claude_ai_Google_Docs__read_doc', {}], ['mcp__claude_ai_Google_Calendar__suggest_time', {}], ['Bash', { command: 'ls' }]]) ok(`안 물음: ${tool} ${JSON.stringify(input)}`, !O.needsAsk(tool, input));

// 2. 훅 — 스위치가 꺼지면 그대로, 켜지면 물음, 허락하신 세션의 그 도구만 지나가고 차례가 끝나면 다시 물음
const call = (tool, input = guest, sid = 's1') => O.outwardAskHook({ hook_event_name: 'PreToolUse', session_id: sid, tool_name: tool, tool_input: input });
const said = async (...a) => (await call(...a)).hookSpecificOutput?.permissionDecision ?? '';
eq('스위치 없음', await said(`${CAL}create-event`), '');
fs.mkdirSync(path.join(TMP, 'stanley'), { recursive: true });
const switches = (o) => fs.writeFileSync(path.join(TMP, 'stanley', 'sena-switches.json'), JSON.stringify(o));
switches({ outward_ask: true, approval_detail: true });
eq('초대가 든 일정', await said(`${CAL}create-event`), 'ask');
eq('혼자 쓰는 일정', await said(`${CAL}create-event`, { summary: '혼자' }), '');
O.allowOutward('s1', [{ tool_name: `${CAL}create-event`, tool_input: guest }]);
eq('허락하신 부름', await said(`${CAL}create-event`, { attendees: guest.attendees, summary: guest.summary }), '');
eq('같은 도구로 다른 분을 초대하면 다시 물음', await said(`${CAL}create-event`, { ...guest, attendees: [{ email: 'b@example.com' }] }), 'ask');
eq('허락 안 하신 다른 도구', await said(`${CAL}delete-event`), 'ask');
eq('다른 세션', await said(`${CAL}create-event`, guest, 's2'), 'ask');
O.endOutward('s1');
eq('차례가 끝난 뒤', await said(`${CAL}create-event`), 'ask');
eq('입력을 못 읽으면 묻는다', await said(`${CAL}create-event`, { get attendees() { throw new Error('x'); } }), 'ask');

// 3. 단추 위의 글
const cal = O.approvalDetail([{ tool_name: `${CAL}create-event`, tool_input: { calendarId: 'primary', summary: '주간 <회의>', start: { dateTime: '2026-12-30T14:00' }, attendees: [{ email: 'a@example.com' }, { email: 'b@example.com' }] } }]);
ok(`제목, 때, 초대할 분이 보임: ${cal}`, /제목: 주간 &lt;회의&gt;/.test(cal) && /시작: 2026-12-30T14:00/.test(cal) && /초대: a@example\.com, b@example\.com/.test(cal));
const sh = O.approvalDetail([{ tool_name: 'Bash', tool_input: { command: `echo \`\`\`; ${'가'.repeat(600)}` } }]);
ok('명령이 보이고 길면 잘렸다고 밝힘', sh.startsWith('```\necho \'\'\';') && /자 더\)/.test(sh) && sh.endsWith('```'));
ok('넘치면 몇 건인지', /그 밖에 2건/.test(O.approvalDetail(Array.from({ length: 6 }, () => ({ tool_name: 'Bash', tool_input: { command: 'ls' } })))));
const many = O.approvalDetail([{ tool_name: `${CAL}create-events`, tool_input: { events: Array.from({ length: 6 }, (_, i) => ({ summary: `회의 ${i}`, start: '2026-12-30T14:00', attendees: [{ email: `p${i}@example.com` }] })) } }]);
ok(`여러 일정은 건마다 초대할 분이 보임: ${many}`, [0, 1, 2, 3, 4, 5].every((i) => many.includes(`p${i}@example.com`)));
const amps = O.approvalDetail(Array.from({ length: 4 }, () => ({ tool_name: 'Bash', tool_input: { command: '&& '.repeat(200) } })));
ok('코드 울타리가 짝이 맞고 상한 안', (amps.match(/```/g) ?? []).length % 2 === 0 && amps.length < 3000);
ok('슬랙 한 칸 상한 안', O.approvalDetail(Array.from({ length: 4 }, () => ({ tool_name: 'X', tool_input: Object.fromEntries('abcdefgh'.split('').map((k) => [k, '나'.repeat(900)])) }))).length < 3000);
const shown = async (channel) => {
  let msg = null;
  const h = Object.assign(Object.create(SlackHandler.prototype), { pendingDenials: new Map() });
  const keep = globalThis.setTimeout; globalThis.setTimeout = () => ({ unref() {} });
  try { await h.showPermissionDenialButtons(channel, undefined, 'U1', [{ tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'python send.py' } }], 's', async (m) => { msg = m; return {}; }, 'ko', '1', ''); } finally { globalThis.setTimeout = keep; }
  return JSON.stringify(msg.blocks);
};
ok('DM 단추에 명령이 보임', (await shown('D1')).includes('python send.py'));
ok('방 단추에는 안 보임', !(await shown('C1')).includes('python send.py'));
switches({ outward_ask: true });
ok('스위치가 꺼지면 앞처럼', !(await shown('D1')).includes('python send.py'));

// 4. 메일 차례 표시 — 업무 비서 `stanley_send.py` 가 읽는다
const read = (k) => JSON.parse(fs.readFileSync(P.capturePointer(k), 'utf-8'));
P.writeCapturePointer('k1', 'cap1', true);
eq('메일 차례', [read('k1').id, read('k1').mail], ['cap1', true]);
P.writeCapturePointer('k1', 'cap2');
eq('다음 차례에는 표시가 없음', [read('k1').id, read('k1').mail], ['cap2', undefined]);
P.writeCapturePointer('k2', '', true);
eq('번호가 없어도 표시는 남음', read('k2').mail, true);
P.clearCapturePointer('k2', '');
ok('차례 끝에 지움', !fs.existsSync(P.capturePointer('k2')));
eq('대체 엔진', [F.fallbackEnv('c', true).WORK_ASSISTANT_MAIL_TURN, F.fallbackEnv('c').WORK_ASSISTANT_MAIL_TURN], ['1', undefined]);

// 5. 배선
const handler = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
ok('배선: 허락하신 도구를 넘기고 차례 끝에 지움', /allowOutward\(outwardSid, event\.approvalResume\?\.calls/.test(handler) && /endOutward\(outwardSid\)/.test(handler) && /calls: denial\.calls/.test(handler));
ok('배선: 메일 차례 표시', /writeCapturePointer\(sessionKey, capture\?\.id \?\? '', isMailTurn\(text \|\| ''\)\)/.test(handler));
eq('배선: 대체 칸 셋', (handler.match(/fallbackEnv\(captureId, isMailTurn\(a\.finalPrompt\)\)/g) ?? []).length, 3);
const { DM_HOOKS } = require(path.join(ROOT, 'dist', 'wait-guard.js'));
ok('배선: DM 훅에 들어 있음', DM_HOOKS.PreToolUse.some((h) => h.matcher === 'mcp__.*'));

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) {
  console.error(`실패 ${fails.length}건:\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
console.log('check:outward — 통과');
process.exit(0);
