/**
 * **실장님이 연 세션의 결정 DM — 터미널에서 풀면 저절로 닫힘** (work-assistant 11/30 실장님 결정 열린세션DM, 스위치 `session_dm`).
 *
 * 결과 알림 중 `track` 이 붙은 것(세션 결과 「결정 대기」)을 보내면 그 메시지 번호(ts)와 결과 번호를 상태 파일에 적어 둔다.
 * 2분 점검마다 파이썬(`sena_results.py dm-closed`)에 닫힌 결과를 묻고, 닫힌 DM 은 「처리하셔서 닫았어요」로 고친다(터미널에서 말씀하셨거나 데스크에서 고르심 — 12/15 실장님 결정 데스크닫힘).
 *
 * **판정은 파이썬 한 곳** — 열린 결정의 정의(`waiting_decisions`)는 서랍, 답 대기, 묶음 DM 과 같다. 여기서는 나르기만 한다.
 * **묻다 실패하면 아무것도 안 고친다** — 닫힘을 모르는 채 고치면 열린 결정이 닫힌 것처럼 보인다. 다음 회차에 다시 묻는다.
 * **이레 넘으면 따라가기를 그만둔다** — 그 결정은 서랍의 접음 묶음으로 내려가고(같은 이레), 상태 파일이 끝없이 늘지 않게.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TrackedDm {
  /** 결과 번호(r 접두 없는 rid) — 이 결과들에 열린 결정이 안 남으면 닫음 */
  rids: string[];
  /** 슬랙 메시지 번호 */
  ts: string;
  /** 보낸 글 — 닫을 때 물음 줄을 지운 줄로 남긴다 */
  text: string;
  /** 보낸 시각(ms) */
  at: number;
}

export const TRACK_MS = 7 * 86_400_000;
export const CLOSED_HEAD = '✅ 처리하셔서 닫았어요';

export function stateFile(): string {
  return process.env.SENA_SESSION_DM_FILE
    || path.join(os.homedir(), '.claude', 'state', 'stanley', 'session-dm.json');
}

function valid(x: unknown): x is TrackedDm {
  const t = x as TrackedDm;
  return !!t && Array.isArray(t.rids) && t.rids.every((r) => typeof r === 'string') && typeof t.ts === 'string'
    && typeof t.text === 'string' && typeof t.at === 'number';
}

/** 못 읽으면 빈 목록 — 따라가기를 잃을 뿐 DM 은 이미 나갔다. */
export function load(file = stateFile()): TrackedDm[] {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(d) ? d.filter(valid) : [];
  } catch {
    return [];
  }
}

export function save(list: TrackedDm[], file = stateFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list), 'utf-8');
  fs.renameSync(tmp, file);
}

/** 보낸 DM 하나를 따라가기에 더한다 — 같은 메시지 번호는 한 번만. */
export function track(entry: TrackedDm, file = stateFile()): void {
  const list = load(file).filter((x) => x.ts !== entry.ts);
  list.push(entry);
  save(list, file);
}

/** 닫힌 DM 의 새 글 — 머리 한 줄과, 물음 줄을 지운 줄(슬랙 링크 꼴 `<주소|글>` 은 걷음). */
export function closedText(text: string): string {
  const first = (text.split('\n')[0] ?? '').replace(/<[^>|]*\|[^>]*>/g, '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return first ? `${CLOSED_HEAD}\n~${first}~` : CLOSED_HEAD;
}

/**
 * 한 차례 — 이레 넘은 것은 버리고, 남은 것의 결과 번호를 한 번에 묻고, 닫힌 DM 을 고친다. 고친 수를 돌려준다.
 * `closedRids` 가 null 이면(묻기 실패) 아무것도 안 고친다. 고치다 실패한 DM 은 남겨 다음 회차에 다시.
 */
export async function sweep(
  closedRids: (rids: string[]) => Promise<string[] | null>,
  update: (ts: string, text: string) => Promise<void>,
  now = Date.now(),
  file = stateFile(),
): Promise<number> {
  const all = load(file);
  if (!all.length) return 0;
  const live = all.filter((x) => now - x.at <= TRACK_MS);
  if (!live.length) { save([], file); return 0; }
  const closed = await closedRids([...new Set(live.flatMap((x) => x.rids))]);
  if (!closed) {
    if (live.length !== all.length) save(live, file);
    return 0;
  }
  const done = new Set(closed);
  const keep: TrackedDm[] = [];
  let n = 0;
  for (const x of live) {
    if (!x.rids.every((r) => done.has(r))) { keep.push(x); continue; }
    try {
      await update(x.ts, closedText(x.text));
      n += 1;
    } catch {
      keep.push(x);
    }
  }
  if (keep.length !== all.length) save(keep, file);
  return n;
}
