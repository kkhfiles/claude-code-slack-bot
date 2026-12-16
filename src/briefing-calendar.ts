/**
 * 아침 브리핑의 일정 자리 — 달력을 못 읽은 날 **봇이** 무엇을 적나(2026-12-16 ic-20261216-5).
 *
 * 그날 모델은 「캘린더 데이터가 오지 않았고 캘린더 도구도 이 세션에 없어」를 실장 DM 에 적었다. 지시문으로 「사정을 적지
 * 말라」고만 하면 엔진이 바뀔 때마다 다시 샐 수 있어, 못 읽은 날의 일정 줄은 모델에게 안 맡기고 여기서 걷고 넣는다.
 */
import type { CalendarDown } from './calendar-poller';

/** 못 읽은 까닭 — `off` 는 달력 읽기를 설정에서 끈 것(나중에 보낼 것이 없다). */
export interface CalendarGap { why: CalendarDown | 'off'; missing?: string[] }

/** 달력을 하나도 못 읽은 날 지시문 끝에 붙이는 절. */
export const CALENDAR_BY_BOT = '## 오늘의 캘린더 데이터\n'
  + '(오늘은 일정을 못 받았습니다.) 앞에 캘린더를 조회하라는 안내가 있어도 따르지 말고, 캘린더 도구를 찾지 마세요. '
  + '「• 일정」 불릿과 첫 줄의 일정 건수를 빼고 쓰세요. 일정이 왜 없는지도 적지 마세요 — 그 줄은 봇이 넣습니다.';

const isTop = (line: string) => /^[•*-]\s/.test(line);
const CALENDAR_HEAD = /^[•*-]\s*\*?(오늘\s*)?일정/;
const TODO_HEAD = /^[•*-]\s*\*?오늘\s.*할\s*일/;
/**
 * 일정 불릿 밖에 새어 나온 안쪽 사정 — 데이터나 도구가 **없다, 못 했다**는 설명일 때만. 「캘린더 데이터 동기화 점검」 같은
 * 할 일 줄은 남긴다(넓게 잡으면 할 일이 말없이 사라진다).
 */
const INSIDE = /(캘린더|달력)\s*(데이터|도구)[^,—·]*?(없|못|않|안\s)|이\s*세션에/;
/** 한 줄에서 사정을 설명한 구절만 걷는다(「• 날씨 — 7°C, 캘린더 도구가 없어 …」 → 「• 날씨 — 7°C」). 줄 전체가 사정이면 null. */
function scrub(line: string): string | null {
  if (!INSIDE.test(line)) return line;
  const cut = line.replace(/(,\s*|\s+[—·]\s+)[^,—·]*/g, (seg) => (INSIDE.test(seg) ? '' : seg));
  return INSIDE.test(cut) ? null : cut;
}

function gapLine(gap: CalendarGap): string {
  if (gap.missing?.length) {
    return `• 일정 일부 — ${gap.missing.map((n) => `「${n}」`).join(', ')} 달력이 잠시 응답하지 않음, 확인되는 대로 남은 일정을 다시 보냄`;
  }
  if (gap.why === 'off') return '• 일정 — 달력 읽기가 꺼져 있음';
  if (gap.why === 'auth') return '• 일정 — 구글 달력 로그인이 풀려 못 읽음, 다시 로그인하시면 따로 보냄';
  return '• 일정 — 구글 달력이 잠시 응답하지 않음, 확인되는 대로 따로 보냄';
}

/** 브리핑 글에 정한 한 줄을 넣는다. 하나도 못 읽은 날은 모델이 쓴 일정 줄과 안쪽 사정을 먼저 걷는다. */
export function withCalendarGap(text: string, gap: CalendarGap): string {
  const lines = text.split('\n');
  const at = lines.findIndex(isTop);
  const head = at < 0 ? lines : lines.slice(0, at);
  let blocks: string[][] = [];
  for (const line of at < 0 ? [] : lines.slice(at)) {
    if (isTop(line)) blocks.push([line]);
    else blocks[blocks.length - 1].push(line);
  }
  if (!gap.missing?.length) {
    if (head.length) {
      const first = head[0].replace(/[,.]?\s*일정.*$/, '');
      if (first !== head[0]) head[0] = /[요.!]$/.test(first) ? first.replace(/요$/, '요.') : `${first}이에요.`;
    }
    blocks = blocks.map((b) => {
      // 일정 불릿은 들여 쓴 하위 줄까지 걷는다 — 빈 줄 뒤에 이어진 주간 요약은 남긴다
      const end = b.findIndex((l, i) => i > 0 && !/^\s+\S/.test(l));
      const kept = CALENDAR_HEAD.test(b[0]) ? (end < 0 ? [] : b.slice(end)) : b;
      return kept.map(scrub).filter((l): l is string => l !== null);
    }).filter((b) => b.length);
  }
  const after = Math.max(
    blocks.findIndex((b) => CALENDAR_HEAD.test(b[0])),
    blocks.findIndex((b) => TODO_HEAD.test(b[0])),
  );
  blocks.splice(after + 1, 0, [gapLine(gap)]);
  return [...head, ...blocks.flat()].join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * 달력이 돌아온 뒤 일정만 보내는 글. `items` 는 아직 안 끝난 일정(「HH:MM 제목」이나 「종일 제목」), `ended` 는 이미 끝나
 * 뺀 건수 — 낮에 돌아온 날 지난 회의를 할 일처럼 늘어놓지 않고, 뺀 것이 있다는 것은 알린다.
 */
export function owedCalendarText(items: string[], ended = 0): string {
  const past = ended ? ` ${ended}건은 이미 끝났어요.` : '';
  if (!items.length) return `🗓 실장님, 아침에 못 읽은 구글 달력을 확인했어요. 오늘 ${ended ? '남은 ' : ''}일정은 없어요.${past}`;
  return `🗓 실장님, 아침에 못 보낸 오늘 일정 ${ended ? '중 남은 ' : ''}${items.length}건이에요.${past}\n• 일정\n${items.map((i) => `    ◦ ${esc(i)}`).join('\n')}`;
}
