/**
 * **세션이 못 본 대화방 글** — DM 차례를 띄우기 전에 슬랙에서 읽어 사람 말 앞에 붙인다 (2026-10-13).
 *
 * 사람은 슬랙 화면을 보고 말하는데 세션은 자기 기록만 본다. 둘이 어긋나는 길이 둘이었다
 * (9/13 ~ 10/13 봇 로그):
 *
 *   - **스레드 댓글** — DM 스레드는 세션 열쇠가 따로라 빈 새 세션이 뜨고, 사람이 댓글을 단
 *     그 글(대개 봇이 물은 말)을 모른다. 댓글 7건 중 3건이 그렇게 떴다 — 메일 질문에 단
 *     「참고임」이 「내용이 안 왔다」로 처리됐다(10/13 08:56).
 *   - **세션 밖에서 나간 봇 글** — 좁은 길의 ❓·💬 · 넛지 · 알림은 세션 기록에 없다. 그 글이
 *     15분 안에 있던 짧은 답 9건 중 3건이 되물음으로 돌아왔다(09/15 · 10/01 · 10/13 10:14).
 *     10/13 에는 「직전 되물음」 메모가 시스템 프롬프트에 있었는데도 세션은 이어받은 메일
 *     대화를 짚었다 — 그래서 **시스템 프롬프트가 아니라 사람 말 바로 앞에** 순서대로 붙인다.
 *
 * 고르는 규칙은 `unseenBlock` 하나이고 슬랙을 읽는 것은 `readUnseen` 이다. 읽기가 늦거나
 * 실패하면 빈 문자열 — 이 장치 때문에 차례가 막히면 안 된다.
 */
import { Logger } from './logger';

const logger = new Logger('DmContext');

export interface SlackMsg {
  ts?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  subtype?: string;
  thread_ts?: string;
  /** 스레드 첫 글에만 — 댓글 수와 마지막 댓글 ts(history 가 준다) */
  reply_count?: number;
  latest_reply?: string;
  /** 봇이 붙임 — 이 글이 스레드 댓글이면 그 스레드 첫 글 앞부분(`readUnseen` 이 채움) */
  thread_head?: string;
  /** 슬랙 글에 안 보이게 붙은 표시 정보 — 읽을 때 `include_all_metadata` 를 줘야 온다 */
  metadata?: { event_type?: string; event_payload?: Record<string, unknown> };
}

/**
 * 세나 각성 DM 의 번호표(2026-11-23) — 실장님 글에는 물음 번호와 세션 번호를 안 넣으므로(업무 비서 `sena_wake.py`), 봇이
 * 글을 보낼 때 이 이름의 표시 정보로 붙이고(`sena-wake.ts`) 여기서 세나 글 옆에 적는다.
 *
 * 11/23 16:01 「*업무 비서 마무리 작업*(작업 트리에서 도는 세션)… precompact 보낼까요?」에 실장님이 답하자, DM 세션은
 * 글에 번호가 없어 세션 목록에서 이름이 비슷한 다른 세션을 골라 「작업 중」이라 답하고 그 세션에 지시까지 보냈다.
 */
export const WAKE_REF_EVENT = 'sena_wake_dm';

/**
 * 알림 번호표(2026-11-24 실장님 결정 슬랙답 「스레드와 이모지」) — 세션 지시 결과 DM 에 그 알림 번호(r-…)를 안 보이게 싣는다.
 * 실장님이 그 글에 스레드로 답하거나 반응 이모지를 달면 세나가 이 번호로만 대상을 정한다(`r-` 뒤가 결과 번호 — 결과 장부
 * `sena_results.py` 가 원래 세션을 안다. 설계안에 있던 `sena_alerts.py who` 는 만들어지지 않았다 · 12/02 확인). 글의 「자세히」
 * 링크에도 번호가 있으나 긴 결과는 붙이는 글이 MAX_CHARS 에서 잘려 번호가 사라진다.
 */
export const ALERT_REF_EVENT = 'sena_alert_ref';
const ALERT_ID = /^(r-[A-Za-z0-9._-]{1,38}|wk-\d{10}-\d{1,2}|pp-\d{10}-\d|[a-z0-9][a-z0-9_-]{0,39})$/;

export function alertRefMetadata(id: string): { event_type: string; event_payload: Record<string, string> } | undefined {
  return ALERT_ID.test(id) ? { event_type: ALERT_REF_EVENT, event_payload: { alert: id } } : undefined;
}

/** 봇 글에 실린 알림 번호 — 없거나 모양이 틀리면 ''. */
export function alertRefOf(m: SlackMsg): string {
  if (m.metadata?.event_type !== ALERT_REF_EVENT) return '';
  const id = m.metadata.event_payload?.alert;
  return typeof id === 'string' && ALERT_ID.test(id) ? id : '';
}

function refsOf(m: SlackMsg): string {
  const alert = alertRefOf(m);
  return alert ? `알림 ${alert}` : wakeRefsOf(m);
}

/** 각성 DM 번호표(q- 물음 번호와 세션 앞 8자) — 반응 이모지를 세나에 넘길 때도 쓴다. */
export function wakeRefsOf(m: SlackMsg): string {
  if (m.metadata?.event_type !== WAKE_REF_EVENT) return '';
  const refs = m.metadata.event_payload?.refs;
  if (typeof refs !== 'string') return '';
  // 줄 단위로 자른다 — 글자로 자르면 뒤 항목의 q- 번호가 반쯤 잘려 그 번호로는 보낼 수 없다(11/23 재검토). 쓰는 쪽 상한은
  // 10줄 × 약 250자(`sena-wake.ts` `refsMetadata`)라 평소에는 다 들어간다
  const kept: string[] = [];
  let size = 0;
  for (const line of refs.trim().split('\n')) {
    if (size + line.length > REFS_MAX_CHARS) break;
    kept.push(line);
    size += line.length + 1;
  }
  return kept.join('\n');
}

export const REFS_MAX_CHARS = 2600;

export interface UnseenOpts {
  /** 사람이 지금 보낸 글 — 이것은 붙이지 않는다 */
  currentTs: string;
  /** 이 시각(슬랙 ts 초) 뒤에 올라온 글만 — 세션이 마지막 차례를 끝낸 때. 없으면 전부 */
  sinceSec?: number;
  /** 스레드 첫 글 ts — 스레드 댓글일 때. 세션이 처음이면 첫 글을 늘 붙인다 */
  threadTs?: string;
  /** 세션이 새로 뜨나 — 새 세션은 스레드 첫 글을 본 적이 없다 */
  isNewSession: boolean;
  botUserId: string;
  /** 개인 글 조각이 들었나 — 들었으면 뺀다(`privacy-guard.ts` `containsPrivate`) */
  isPrivate: (text: string) => boolean;
  /** 시각 표시 — 시험에서 시간대를 고정하려고 받는다 */
  clock?: (sec: number) => string;
  /**
   * 머리 줄 · 꼬리 줄을 바꾼다 — 밀린 요청을 다시 돌릴 때(`hold-replay.ts`)는 「바로 위 글에 대한
   * 답」 안내가 맞지 않고, 며칠에 걸친 글이라 날짜까지 적는다(`withDate`). 없으면 대화 차례용 그대로.
   */
  frame?: { header: string; footer: string[]; withDate?: boolean };
}

/** 붙이는 글 수와 글마다 길이 — 넛지·좁은 길 답은 한두 줄이라 이 정도면 남는다. */
export const MAX_MSGS = 8;
export const MAX_CHARS = 500;
/** 새 세션이 최상위에서 뜰 때 거슬러 읽는 시간 — 그보다 옛 글은 「바로 위」가 아니다. */
export const NEW_SESSION_LOOKBACK_SEC = 12 * 3600;
/** 슬랙 읽기 상한 — 넘으면 안 붙이고 그냥 띄운다. */
export const READ_TIMEOUT_MS = 2500;
/**
 * 최상위 차례에 함께 읽는 스레드 수 — 세션이 마지막 차례를 끝낸 뒤 댓글이 달린 스레드(2026-12-14).
 *
 * DM 스레드는 세션 열쇠가 따로라, 스레드에서 끝난 이야기를 본 DM 세션이 모른다. 12/14 09:40 본 세션이 메일 차례로
 * 「Max 구독 취소를 직접 하셨나요」를 묻고, 09:43 실장님이 그 글에 댓글로 답해 스레드 세션이 답 장부에 적었는데(09:44:00),
 * 09:44 최상위로 온 다른 말을 받은 본 세션은 그 댓글을 못 보고 「아직 답을 기다리고 있어요」를 덧붙였다
 * (실장님 「댓글로 이야기를 끝낸 사안인데 아직 답을 기다리고 있다고 함」). 최상위 history 는 스레드 댓글을 안 준다.
 */
export const MAX_THREADS = 3;
/** 스레드 첫 글을 댓글 옆에 적는 길이 — 어느 글에 단 댓글인지만 알면 된다 */
export const THREAD_HEAD_CHARS = 60;

const kst = (sec: number): string => {
  const d = new Date((sec + 9 * 3600) * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

const kstDate = (sec: number): string => {
  const d = new Date((sec + 9 * 3600) * 1000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')} ${kst(sec)}`;
};

/**
 * 세션 앞에 붙일 덩어리. 붙일 것이 없으면 빈 문자열.
 *
 * - 사람이 지금 보낸 글 · 그보다 뒤의 글 · 삭제 표시 같은 부속 글 · 빈 글은 뺀다
 * - 스레드 첫 글은 **새 세션일 때만** 붙인다 — 이어받는 세션은 첫 차례에 이미 받았다
 * - 그 밖의 글은 세션이 마지막 차례를 끝낸 뒤의 것만 — 그 전 것은 세션 기록에 있다
 * - 개인 글 조각이 든 글은 빼고 뺐다는 사실만 적는다
 */
export function unseenBlock(msgs: SlackMsg[], o: UnseenOpts): string {
  const now = Number(o.currentTs);
  const clock = o.clock ?? (o.frame?.withDate ? kstDate : kst);
  const picked: { sec: number; who: string; text: string; head: boolean; refs: string; thread: string }[] = [];
  let hidden = 0;
  const seen = new Set<string>();
  for (const m of msgs) {
    const ts = String(m.ts ?? '');
    const sec = Number(ts);
    if (!ts || seen.has(ts) || !Number.isFinite(sec)) continue;
    seen.add(ts);
    if (ts === o.currentTs || sec >= now) continue;
    if (m.subtype && m.subtype !== 'bot_message' && m.subtype !== 'thread_broadcast') continue;
    const text = String(m.text ?? '').trim();
    if (!text) continue;
    const head = Boolean(o.threadTs) && ts === o.threadTs;
    if (head ? !o.isNewSession : (o.sinceSec !== undefined && sec <= o.sinceSec)) continue;
    if (o.isPrivate(text)) { hidden += 1; continue; }
    const mine = Boolean(m.bot_id || (o.botUserId && m.user === o.botUserId));
    // 번호표는 봇 글의 것만 — 사람 글에 붙은 표시 정보는 안 믿는다
    picked.push({ sec, who: mine ? '세나' : '사용자', text, head, refs: mine ? refsOf(m) : '', thread: m.thread_head ?? '' });
  }
  if (!picked.length && !hidden) return '';
  picked.sort((a, b) => a.sec - b.sec);
  // 첫 글은 늘 남기고 나머지는 최근 것부터 — 「바로 위」가 잘리면 이 장치가 할 일이 없다.
  const headMsg = picked.find((p) => p.head);
  const rest = picked.filter((p) => !p.head).slice(-(headMsg ? MAX_MSGS - 1 : MAX_MSGS));
  const shown = headMsg ? [headMsg, ...rest] : rest;
  const lines = [
    o.frame?.header ?? '[세션이 못 본 대화방 글 — 봇이 슬랙에서 읽어 붙임 · 오래된 것부터 · 맨 아래가 바로 위 글]',
  ];
  for (const p of shown) {
    const body = p.text.length > MAX_CHARS ? `${p.text.slice(0, MAX_CHARS)}…` : p.text;
    const tag = p.head ? `${p.who}(스레드 첫 글 — 사람이 이 글에 댓글을 달았다)`
      : p.thread ? `${p.who}(스레드 댓글 — 「${p.thread}」 글에 단 것)` : p.who;
    // 번호표는 글을 자른 뒤에 붙인다 — 긴 각성 글에 잘려 나가면 이 장치가 할 일이 없다
    const refs = p.refs ? ` [번호표 — 슬랙 화면에는 안 보임: ${p.refs.replace(/\n+/g, ' / ')}]` : '';
    lines.push(`- ${clock(p.sec)} ${tag}: ${body.replace(/\n+/g, ' / ')}${refs}`);
  }
  if (hidden) lines.push(`(개인 글이 든 ${hidden}건은 뺐다)`);
  // 밀린 요청을 다시 돌리는 길(frame)에도 같은 안내 — 번호표만 있고 쓰는 법이 없으면 이름으로 고르던 대로 돌아간다(11/23 재검토)
  if (shown.some((p) => p.refs && !p.refs.startsWith('알림 '))) {
    lines.push(
      '세나 글 뒤 [번호표] 는 그 글이 묻는 물음 번호(q-…)와 세션 앞 8자다. 사람 말이 그 물음에 답하는 것이면 대상은 이 번호로만 정한다 — '
      + '세션 목록에서 이름이나 폴더로 고르지 않는다(세션에 보낼 때 `stanley_send.py --question <q-…>`).',
    );
  }
  // 알림 번호표(11/24) — 그 글에 단 사람 말은 서랍의 「알림 답」과 같다
  if (shown.some((p) => p.refs.startsWith('알림 '))) {
    lines.push(
      '세나 글 뒤 [번호표 — 알림 r-…] 는 그 알림의 번호다. 사람 말이 그 글에 대한 답이면 대상은 이 번호로만 정한다 — '
      + '글이나 이름으로 짐작하지 않는다. `r-` 뒤가 결과 번호다(결과 장부가 원래 세션을 안다) — 결정을 고르는 말이면 '
      + '`bin/sena_results.py answer --rid <결과 번호> …`, 원래 세션에 더 전할 말이면 '
      + '`bin/sena_results.py ask --rid <결과 번호> --text-file <파일>`. `r-` 가 아닌 번호는 짐작하지 말고 그 알림만 되묻는다.',
    );
  }
  // 스레드에서 끝난 이야기(12/14) — 이 세션이 물었어도 답은 스레드 세션이 받아 장부에 적었다
  if (shown.some((p) => p.thread)) {
    lines.push(
      '스레드 댓글은 다른 세션이 받아 처리한 대화다. 거기서 답하신 물음이나 끝낸 일은 이 세션이 물었던 것이라도 다시 묻거나 '
      + '「답을 기다린다」고 하지 않는다 — 답을 기다리는지는 답 장부(`bin/sena_answers.py pending`)로 본다.',
    );
  }
  if (o.frame) return [...lines, ...o.frame.footer].join('\n');
  lines.push(
    '아래 사람 말이 대상을 짚지 않았으면 **맨 아래 글(바로 위)에 대한 답으로 먼저 읽는다** — '
    + '그 글이 묻는 업무·메일에 반영하고, 이름이 비슷한 다른 대상을 짐작하지 않는다. '
    + '바로 위 글과 무관한 말이면 이 덩어리는 무시한다.',
    '',
    '[사람 말]',
  );
  return lines.join('\n');
}

interface HistoryClient {
  conversations: {
    history(a: { channel: string; oldest?: string; latest?: string; limit?: number; inclusive?: boolean; include_all_metadata?: boolean }): Promise<{ messages?: SlackMsg[] }>;
    replies(a: { channel: string; ts: string; limit?: number; include_all_metadata?: boolean }): Promise<{ messages?: SlackMsg[] }>;
  };
}

/**
 * 슬랙에서 읽어 `unseenBlock` 을 만든다. 늦거나 실패하면 빈 문자열.
 *
 * 스레드 댓글이면 그 스레드를, 아니면 대화방 최상위를 읽는다. 최상위는 세션이 마지막
 * 차례를 끝낸 뒤부터(새 세션이면 12시간 전부터) 사람이 지금 보낸 글 전까지.
 */
export async function readUnseen(
  client: HistoryClient, channel: string, o: Omit<UnseenOpts, 'clock'>,
): Promise<string> {
  const read = (async () => {
    if (o.threadTs) {
      // 표시 정보(세나 각성 번호표)는 이 값을 줘야 온다
      const r = await client.conversations.replies({ channel, ts: o.threadTs, limit: 30, include_all_metadata: true });
      return unseenBlock(r.messages ?? [], o);
    }
    const lookback = Number(o.currentTs) - NEW_SESSION_LOOKBACK_SEC;
    const since = o.sinceSec ?? lookback;
    // 세션이 본 글에 그 뒤 댓글이 달렸을 수 있어 첫 글은 12시간 전부터 본다 — 최상위 글은 `unseenBlock` 이 since 로 거른다
    const r = await client.conversations.history({
      channel, oldest: String(Math.min(since, lookback)), latest: o.currentTs, inclusive: false, limit: 20, include_all_metadata: true,
    });
    const top = r.messages ?? [];
    const threads = top
      .filter((m) => (m.reply_count ?? 0) > 0 && Number(m.latest_reply ?? 0) > since && m.ts && m.ts !== o.currentTs)
      .sort((a, b) => Number(b.latest_reply) - Number(a.latest_reply))
      .slice(0, MAX_THREADS);
    // 스레드 하나를 못 읽어도 최상위 글은 붙인다 — 고치기 전에는 history 만 읽어 이 실패가 없었다(재검토)
    const replies = await Promise.all(threads.map(async (t) => {
      try {
        const rr = await client.conversations.replies({ channel, ts: String(t.ts), limit: 30, include_all_metadata: true });
        const full = String(t.text ?? '').replace(/\s+/g, ' ').trim();
        // 첫 글 앞부분도 개인 글 문을 거친다 — 댓글만 거르면 첫 글 조각이 이름표로 샌다
        const head = o.isPrivate(full) ? '개인 글' : full.slice(0, THREAD_HEAD_CHARS);
        return (rr.messages ?? [])
          .filter((m) => m.ts !== t.ts && Number(m.ts) > since && m.subtype !== 'thread_broadcast')
          .map((m) => ({ ...m, thread_head: head }));
      } catch (error) {
        logger.warn('스레드 댓글을 못 읽어 그 스레드만 뺍니다', { why: String((error as any)?.data?.error ?? (error as Error)?.message ?? error) });
        return [];
      }
    }));
    return unseenBlock([...top, ...replies.flat()], { ...o, sinceSec: since });
  })();
  // **못 읽은 것은 로그에 남긴다** — 조용히 빈 문자열만 내면 권한이 빠져도 이 장치가
  // 아무 일도 안 하는 것을 아무도 모른다. 글은 안 남기고 까닭만.
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      logger.warn('세션이 못 본 글을 제때 못 읽어 안 붙입니다', { ms: READ_TIMEOUT_MS });
      resolve('');
    }, READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read.catch((error) => {
      logger.warn('세션이 못 본 글을 못 읽어 안 붙입니다', { why: String((error as any)?.data?.error ?? (error as Error)?.message ?? error) });
      return '';
    }), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
