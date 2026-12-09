/**
 * 08시 아침 브리핑 일정에 「출장과 겹침」을 단다 — 결정론(12/09 ic-20261209-1: KAI 종일 출장 날 브리핑이 출장과
 * 09:00 데일리 미팅을 나란히 실음, 실장님 「나 오늘 카이 출장이잖아」).
 *
 * 무엇이 내 종일 자리 비움인지는 `work-assistant` `config.json` 의 `calendar.me` 와 `calendar.away_words` 한 곳이
 * 정한다. 파이썬 `cal.away_event` 도 같은 값을 읽어 그날 08:55 데일리 전 알림을 안 보낸다. 공유 달력에 남의 휴가와
 * 출장이 같이 올라오므로 제목에 내 이름이 있어야 한다.
 */
import fs from 'fs';
import path from 'path';

export interface AwayRule { me: string; words: RegExp; present: RegExp | null }
export interface BriefEvent { title: string; isAllDay: boolean; startTime: string }

/** config.json 의 규칙 — 못 읽거나 비었으면 null(표시 안 함). */
export function awayRule(root: string | null): AwayRule | null {
  if (!root) return null;
  try {
    const cal = (JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf-8')) as {
      calendar?: { me?: unknown; away_words?: unknown; present_words?: unknown };
    }).calendar ?? {};
    if (typeof cal.me !== 'string' || !cal.me || typeof cal.away_words !== 'string' || !cal.away_words) return null;
    const present = typeof cal.present_words === 'string' && cal.present_words ? new RegExp(cal.present_words) : null;
    return { me: cal.me, words: new RegExp(cal.away_words), present };
  } catch {
    return null;
  }
}

/** 「과」·「와」 — 끝 글자에 받침이 있으면 「과」. */
function gwa(word: string): string {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0 ? '과' : '와';
}

/**
 * 일정마다 제목 뒤에 붙일 꼬리. 오늘 내 종일 자리 비움이 있으면 시각 일정에 「 (출장과 겹침)」 — 오전 반차면 13시 전
 * 일정만. 없으면 전부 빈 글. 캐시가 오늘에 걸친 일정만 들고 있어 날짜는 안 본다. 같은 날 내 종일 일정에 `present`
 * (오후반차)가 있으면 표시 안 함 — 실 공유 달력이 반차를 「[이름] 휴가」로 올림(12/11 꼴, 파이썬 `cal.away_event` 와 같음).
 */
export function awayMarks(events: BriefEvent[], rule: AwayRule | null): string[] {
  const mine = rule ? events.filter((e) => e.isAllDay && e.title.includes(rule.me)) : [];
  const here = rule?.present ? mine.some((e) => rule.present!.test(e.title)) : false;
  const away = rule && !here ? mine.find((e) => rule.words.test(e.title)) : undefined;
  const m = away && rule ? away.title.match(rule.words) : null;
  if (!m) return events.map(() => '');
  const word = m[0].replace(/\s/g, '');
  const tail = ` (${word}${gwa(word)} 겹침)`;
  return events.map((e) => {
    if (e.isAllDay) return '';
    if (word.includes('반차') && new Date(e.startTime).getHours() >= 13) return '';
    return tail;
  });
}
