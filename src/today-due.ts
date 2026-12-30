import { runTasks } from './work-assistant';

interface DueWork {
  id: string;
  title: string;
  kind: 'hard' | 'soft';
  draft?: string;
}

/**
 * 할 일을 한 문장으로 말씀하셨나(2026-12-27) — 「오늘 …해야 하고 …써야 함」처럼 할 것이 둘 넘거나 「오늘 할 일은 …」. 묻는 말과
 * 붙여 넣은 긴 글은 뺀다. 할 것 하나만 말씀하신 것은 그 일을 시키신 것이라 안 센다. 지난 말씀 7,518건에 대 보니 헛걸린 것 0.
 */
function saysTodayPlan(head: string): boolean {
  if (!/^(?:오늘|금일)(?:은|도|의)?\s*/.test(head) || head.length > 200) return false;
  if (/[?？]\s*$|뭐|무엇|어디|언제|왜/.test(head)) return false;
  // 까닭을 대는 말(「쉬어야 해서」), 옮긴 말(「줄여야 한다고」), 망설임(「해야 할지」)은 할 일을 세는 말이 아니다(12/29 RV2)
  return (head.match(/[가-힣]야\s*(?!해서|하니|한다[고는]|할지)(?:하|함|해|할|한|돼|됨|된)/g) ?? []).length >= 2
    || /^(?:오늘|금일)(?:의)?\s*(?:내가\s*)?할\s*일은\s+\S/.test(head);
}

export function asksTodayPlan(text: string): boolean {
  const [head, ...rest] = text.trim().split(/\r?\n/);
  if (saysTodayPlan(head)) return true;
  const scope = /^(?:오늘|금일)(?:은|도|의)?\s/;
  if (!scope.test(head)) return false;
  const namesWork = /(?:할\s*일|해야\s*(?:할|하는)\s*(?:일|업무)|(?:마칠|끝낼|끝내야\s*(?:할|하는))\s*(?:일|업무)|(?:마감|목표일)(?:\s|[?!？]|$))/;
  const listed = rest.filter((line) => /^\s*(?:[-*•◦]|\d+[.)])\s+\S/.test(line)).length >= 2;
  const asks = /(?:뭐|무엇)(?:부터|를|가)?\s*(?:하지|할까|해야|있)|(?:보여|알려|정리해|빠진|남았)|[?？]$/;
  return (listed && namesWork.test(head)) || (asks.test(head) && (namesWork.test(head)
    || /^(?:오늘|금일)(?:은|도)?\s+(?:뭐|무엇)(?:부터|를|가)?\s*(?:하지|할까|해야)/.test(head)));
}

function isDueWork(row: unknown): row is DueWork {
  if (!row || typeof row !== 'object') return false;
  const { id, title, kind, draft } = row as Partial<DueWork>;
  return typeof id === 'string' && typeof title === 'string' && title.length > 0
    && (kind === 'hard' || kind === 'soft') && (draft === undefined || typeof draft === 'string');
}

export async function todayDue(isPrivate: (text: string) => boolean): Promise<DueWork[]> {
  try {
    const { code, stdout } = await runTasks([], 2_000, 'bin/sena_today_due.py');
    if (code !== 0) return [];
    const rows: unknown = JSON.parse(stdout);
    if (!Array.isArray(rows)) return [];
    return rows.filter(isDueWork).filter((row) => !isPrivate([row.title, row.draft].filter(Boolean).join(' ')));
  } catch {
    return [];
  }
}

const dateLabel = (row: DueWork) => row.kind === 'hard' ? '오늘 마감' : '오늘 목표일';

export function todayDueNote(rows: DueWork[]): string {
  if (!rows.length) return '';
  return ['[업무 볼트와 세나 결과 확인 — 빠진 업무와 준비된 초벌은 추가로 알리고, 아래 업무의 날짜는 이 자료만 보고 바꾸지 않음]',
    ...rows.map((row) => `- ${row.title} (${row.id}) — ${dateLabel(row)}${row.draft ? `, 초벌 준비 완료: ${row.draft}` : ''}`),
  ].join('\n');
}

const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const slackEscape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * 낱말과 기호로 나누고, 떼어도 뜻이 안 바뀌는 조사만 뗀다. 「설계도, 견적가」처럼 낱말 끝일 수 있는 「도, 가, 이」와 방향을 가르는
 * 「에서, 로」는 둔다. 쉼표와 빗금 같은 기호도 하나로 세어, 끊어 적은 두 일이 한 업무로 이어지지 않는다.
 */
const words = (text: string) => (compact(text).replace(/\*/g, ' ')
  .match(/[\p{L}\p{N}][\p{L}\p{N}+#]*(?:\.\p{N}+)*|[^\s\p{L}\p{N}]/gu) ?? []).map((word) => word
  .replace(/^([가-힣]{2,})(?:께|한테)$/, '$1에게')
  .replace(/^([가-힣]{2,})[은는을를의]$/, '$1'));

/**
 * 말 순서나 조사만 다르게 적은 같은 업무인가(12/24 — 앞 답에 나온 업무를 또 알림). 순서는 「앞 — 뒤」 꼴 제목의 두 토막이 바뀐 것과
 * 「누구에게 답하기 — 무엇」의 끝말이 맨 뒤로 간 것만 받고, 뒤에 낱말이 더 붙으면(「견적서의 검토 양식」) 딴 일로 본다.
 * 빠진 업무를 말없이 빼는 쪽이 더 나빠서 그 밖은 애매한 것으로 보고 알린다.
 */
function saysTitle(lines: string[][], title: string): boolean {
  const orders = [words(title)];
  const [head, ...rest] = title.split(/\s[—–-]\s/).map(words);
  const tail = rest.flat();
  if (head.length && tail.length) {
    orders.push([...head, ...tail], [...tail, ...head]);
    if (head.slice(0, -1).some((word) => word.endsWith('에게'))) orders.push([...head.slice(0, -1), ...tail, ...head.slice(-1)]);
  }
  return orders.some((order) => order.length > 1 && lines.some((line) =>
    line.some((_, i) => order.every((word, j) => line[i + j] === word) && !/^[\p{L}\p{N}]/u.test(line[i + order.length] ?? ''))));
}

export function missingTodayDue(rows: DueWork[], request: string, answer: string): string {
  const mentioned = new Set([...`${request}\n${answer}`.matchAll(/\bTSK-\d+\b/gi)].map(([id]) => id.toUpperCase()));
  const combined = compact(`${request}\n${answer}`);
  const lines = `${request}\n${answer}`.split('\n').map(words);
  const answerLines = answer.split('\n').map(compact);
  const ready = /(?:초벌|초안).*?(?:준비\s*(?:완료|됐|되었)|완성했|완성됐)/;
  const uncertain = /아직|미완료|미확인|여부|확인\s*필요/;
  const missing = rows.filter((row) => {
    const title = compact(row.title);
    if (!row.draft) return !mentioned.has(row.id.toUpperCase()) && !combined.includes(title)
      && !saysTitle(lines, row.title);
    const draft = compact(row.draft);
    return !answerLines.some((line) => ready.test(line) && !uncertain.test(line)
      && (line.includes(title) || line.includes(draft)));
  });
  if (!missing.length) return '';
  return ['• 오늘 함께 확인하실 업무', ...missing.map((row) =>
    `    ◦ ${slackEscape(row.title)} — ${dateLabel(row)}${row.draft ? `, 초벌 준비 완료 (${slackEscape(row.draft)})` : ''}`),
  ].join('\n');
}
