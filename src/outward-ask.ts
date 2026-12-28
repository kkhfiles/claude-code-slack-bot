/**
 * 슬랙 DM 세션이 연결된 서비스에 쓰기 전에 실장님께 묻는 훅과, 승인 단추에 무엇을 허락하는지 보이는 글 — 2026-12-29, work-assistant TSK-141.201.
 *
 * **왜** — 승인 없이 밖으로 나가는 길을 세어 보니(F3, 12/28) DM 세션은 구글 달력 도구 전체를 묻지 않는 목록에 넣고 떴다
 * (`mcp-manager.ts` `getDefaultAllowedTools`). 참석자를 넣은 일정은 넣는 순간 초대가 남에게 간다. 또 승인 단추에는 「PC 명령 허락」만
 * 보여, 무엇을 허락하는지 모르고 누르시게 돼 있었다.
 *
 * **묻는 것** — 남이 받거나 되돌리기 어려운 쓰기. 달력은 참석자가 든 넣기, 고치기, 지우기, 초대 답하기. claude.ai 연결 도구(`mcp__claude_ai_*`)는
 * 읽기와 초안 저장이 아닌 것 전부. **참석자 없는 일정 넣기는 안 묻는다** — 실장님 달력에만 들어가고 늘 하던 일이다.
 *
 * **어떻게** — PreToolUse 훅이 「물음」을 돌려주면 SDK 가 그 부름을 멈추고 `permission_denials` 에 싣는다. 봇은 늘 하던 대로 승인 단추를
 * 띄우고, 누르시면 같은 세션을 이어 가며 그 차례에만 통과시킨다(`allowOutward`, 차례 끝에 `endOutward`).
 *
 * **스위치** — `sena-switches.json` 의 `outward_ask`(묻기), `approval_detail`(단추 위에 내용 보이기). 부를 때마다 읽는다.
 */
import { controlOn } from './control-switch';
import { Logger } from './logger';

const logger = new Logger('OutwardAsk');

export const OUTWARD_ASK = 'outward_ask';
export const APPROVAL_DETAIL = 'approval_detail';

const CALENDAR = /^mcp__(?:google-calendar|claude_ai_Google_Calendar)__(.+)$/;
const CONNECTOR = /^mcp__claude_ai_.+?__(.+)$/;
/** 이름만으로 읽기인 것과 남에게 안 가는 초안 */
const READS = /^(?:slack_)?(?:read|list|get|search|suggest|guide|query|export)(?:_|$)|_draft$/;

const people = (input: any): string[] => [input, ...(Array.isArray(input?.events) ? input.events : [])]
  .flatMap((e: any) => (Array.isArray(e?.attendees) ? e.attendees : []))
  .map((a: any) => String(a?.email ?? a?.displayName ?? a)).filter(Boolean);

/** 묻고 보낼 부름인가. */
export function needsAsk(tool: string, input: any): boolean {
  const cal = CALENDAR.exec(tool);
  if (cal) {
    const verb = cal[1].replace(/_/g, '-');
    if (/^create-events?$/.test(verb)) return people(input).length > 0;
    return /^(?:update|delete|respond|move|patch|manage)/.test(verb);
  }
  const other = CONNECTOR.exec(tool);
  return !!other && !READS.test(other[1]);
}

/** 이어 가는 차례에서 허락하신 도구 — 세션 번호마다. 차례가 끝나면 지운다. */
const allowed = new Map<string, Set<string>>();

export function allowOutward(sessionId: string, tools: readonly string[]): void {
  if (sessionId && tools.length) allowed.set(sessionId, new Set(tools));
}
export function endOutward(sessionId: string): void {
  allowed.delete(sessionId);
}

/** SDK PreToolUse 훅 — 물을 부름이면 `ask`. 넘어지면 묻는다(모르는 채로 내보내지 않는다). */
export async function outwardAskHook(input: any, on: () => boolean = () => controlOn(OUTWARD_ASK)): Promise<Record<string, unknown>> {
  if (input?.hook_event_name !== 'PreToolUse' || !on()) return {};
  const tool = String(input.tool_name ?? '');
  let ask = true;
  try {
    ask = needsAsk(tool, input.tool_input);
  } catch (error) {
    logger.warn('밖으로 나가는 부름인지 못 가려 묻습니다', { tool, error: String(error) });
  }
  if (!ask || allowed.get(input.session_id)?.has(tool)) return {};
  logger.info('실장님께 묻고 보낼 부름', { tool });
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'ask',
      permissionDecisionReason: '남이 받거나 되돌리기 어려운 쓰기라 실장님 허락이 필요해요. 봇이 승인 단추를 띄우니 다른 길로 보내지 말고, 무엇을 하려는지 한 줄로 알려 드리고 멈춰 주세요.',
    },
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (${s.length - n}자 더)` : s);
const NAMES: Record<string, string> = {
  summary: '제목', title: '제목', start: '시작', end: '끝', attendees: '초대', location: '곳', eventId: '일정 번호', event_id: '일정 번호', response: '답',
  sendUpdates: '알림', channel_id: '받는 곳', message: '글', text: '글', description: '설명', file_path: '파일',
};

/** 승인 단추 위에 보일 글 — 거절된 부름마다 무엇을 하려는지. 넘치면 몇 건인지 밝힌다. */
export function approvalDetail(denials: ReadonlyArray<{ tool_name: string; tool_input?: any }>, max = 4): string {
  const lines = denials.slice(0, max).map((d) => {
    const i = d.tool_input;
    if (typeof i?.command === 'string') return '```\n' + esc(cut(i.command, 500)).replace(/```/g, "'''") + '\n```';
    const shown = Object.entries(i && typeof i === 'object' ? i : {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .sort(([a], [b]) => Number(b in NAMES) - Number(a in NAMES)).slice(0, 8)
      .map(([k, v]) => {
        const val = k === 'attendees' ? people({ attendees: v }).join(', ') : typeof v === 'string' ? v : v && typeof v === 'object'
          ? String((v as any).dateTime ?? (v as any).date ?? JSON.stringify(v)) : String(v);
        return `    ◦ ${NAMES[k] ?? k}: ${esc(cut(val.replace(/\s+/g, ' '), 300))}`;
      });
    return [`• ${esc(d.tool_name.replace(/^mcp__/, '').replace(/__/g, ' '))}`, ...shown].join('\n');
  });
  if (denials.length > max) lines.push(`• 그 밖에 ${denials.length - max}건`);
  return cut(lines.join('\n'), 2800);
}
