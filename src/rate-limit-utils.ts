/**
 * Shared rate limit detection utilities.
 * Used by slack-handler (user sessions), assistant-scheduler, and calendar-poller.
 */

// `429` 는 낱말 경계로만 — 맨 숫자로 두면 오류 글 속 메시지 번호(…-9d6fee4299bd)를 한도로 읽는다(2026-11-19 08:47
// 「No message found with message.uuid」 한 번에 Claude 를 한 시간 막힘으로 적음 · `classifyClaudeErrorText` 의 RATE_PATTERN 과 같은 모양)
const RATE_LIMIT_PATTERN = /rate.?limit|overloaded|\b429\b|too many requests|capacity|usage limit|spending.?cap|hit your (?:[a-z]+ )?limit|resets\s+(?:[a-z]{3,9}\.?\s+\d{1,2},?\s+)?\d{1,2}(?::\d{2})?\s*(am|pm)/i;

export function isRateLimitText(text: string): boolean {
  return RATE_LIMIT_PATTERN.test(text);
}

// **구독 접근 막힘**(결제 실패 · 해지 · 2026-11-30 과 12/01 실측 글) — 한도가 아니라 엔진 상태에는 안 적고 구독 멈춤
// 파일에 적는다(`dm-fallback.ts` `recordAutoSubscriptionStop`). 시료는 llm-playbook `tests/limit_samples.json` 의 credit_cases.
// 좁게 둔다 — 「API key」 · 「subscription」 낱말만으로는 크레딧 키 오류와 섞인다.
// Claude Code 2.1.352 가 문구를 바꿨다 — 「Claude Code can't use your Claude subscription, usually because your plan has ended or a
// payment is past due · …」(개인)과 「… because your organization's payment is past due, its plan has ended, …」(Team). 2026-12-22 실행
// 파일에서 뽑음. 옛 문구는 지난 판을 쓰는 길 때문에 남긴다.
const SUBSCRIPTION_OFF_PATTERN = /disabled Claude subscription access|can.t use your Claude subscription/i;
// **로그인 기한이 끝남**(2026-12-25 실측 글 · work-assistant ic-20261225-3) — 「Failed to authenticate: this login reached its time limit
// and cannot be renewed. Run `claude auth login` …」. 다시 로그인하실 때까지 구독으로는 못 부르므로 구독 접근 막힘과 같은 길로 넘긴다.
// 같은 정규식이 work-assistant `sena_login.py` 에 있다.
const LOGIN_EXPIRED_PATTERN = /login reached its time limit/i;

export function isLoginExpiredText(text: string): boolean {
  return LOGIN_EXPIRED_PATTERN.test(text);
}

export function isSubscriptionOffText(text: string): boolean {
  return SUBSCRIPTION_OFF_PATTERN.test(text) || isLoginExpiredText(text);
}

/**
 * 어시스턴트 메시지의 SDK 오류 칸(`error`)이 구독 접근 막힘인가 — 문구가 판마다 바뀌어(2.1.352) 글만으로는 놓친다.
 * `billing_error` · `authentication_failed` 는 안 넣는다 — 크레딧 키 오류와 잠깐의 로그인 오류가 섞인다.
 */
export function isSubscriptionOffCode(error: unknown): boolean {
  return error === 'oauth_org_not_allowed';
}

// **구독 Claude 의 로그인 오류**(work-assistant TSK-141.161) — 로그인 기한 말고도 토큰이 거절되면 SDK 가 오류 칸 `authentication_failed` 와
// 아래 글을 낸다. 2026-12-24 판 실행 파일에서 뽑음 — 「Failed to authenticate. API Error: 401 …」, 「Failed to authenticate: your claude.ai
// login expired.」, 「Failed to authenticate: OAuth token revoked. …」, 「OAuth token revoked · Please run /login」, 「Login expired · Please run
// /login」, 「Not logged in · Please run /login」, 「Session expired. Please run /login」, 「Your session has expired. Please run /login」,
// 「OAuth token has been revoked」. 서버 글 「OAuth token has expired」도 같은 갈래.
// 「Not logged in」, 「Session expired」만으로는 안 본다 — 도구가 낸 글과 섞인다. 실행 파일의 글은 모두 「Please run /login」이 붙는다.
const LOGIN_FAIL_PATTERN = /failed to authenticate|please run \/login|oauth token (?:has (?:been )?)?(?:revoked|expired)/i;
// 월 API 크레딧 키의 오류는 뺀다 — 「Invalid API key · Fix external API key」, 「invalid x-api-key」. 그쪽은 `credit-route.ts` 가 키를 막는다
const API_KEY_PATTERN = /api[ -]key|credit balance/i;

/**
 * 구독 Claude 의 로그인 오류인가 — **오류 표시가 붙은 것만 넣는다**(어시스턴트 메시지의 `error` 칸, 오류 결과의 글).
 * 보통 답이 이 문구를 설명하며 쓸 수 있어 답 본문에는 쓰지 않는다. `error` 는 SDK 오류 칸 값(오류 결과면 `true`).
 */
export function isClaudeLoginFailure(error: unknown, text: string): boolean {
  if (!error || API_KEY_PATTERN.test(text || '')) return false;
  return error === 'authentication_failed' || LOGIN_FAIL_PATTERN.test(text || '');
}

/** 로그인 오류 글인가 — 오류로 끝난 차례가 앞서 쥔 같은 글을 버릴 때만 쓴다. */
export function isLoginFailureText(text: string): boolean {
  return LOGIN_FAIL_PATTERN.test(text || '') && !API_KEY_PATTERN.test(text || '');
}

/** 오류 결과의 글 — `result` 와 `errors[]`(SDK 의 오류 결과형은 글을 여기 담기도 한다 · 2026-12-04 독립 검토)를 함께. */
export function resultErrorText(ev: any): string {
  const parts = [ev?.result, ...(Array.isArray(ev?.errors) ? ev.errors : [])];
  return parts.filter((x) => typeof x === 'string' && x).join('\n');
}

/** `isSessionRateLimited` 가 보는 것 — 세션 하나의 결말. */
export interface LimitVerdictInput {
  /** `rate_limit_event.status === 'rejected'` 로 세운 구조화 신호. */
  rateLimited?: boolean;
  /** result 이벤트의 `is_error`. */
  isError?: boolean;
  /** 세션의 마지막 응답 본문. */
  text?: string;
}

/**
 * 이 세션이 **바깥 한도**에 막혔나 — 판정은 여기 한 곳에서만 한다.
 *
 * **정상 완료한 세션의 본문은 보지 않는다.** 예전에는 세 곳이 제각각
 * `isRateLimitText(result.text)` 를 불렀는데, 이 봇이 돌리는 분석의 주제가
 * 「사용량·한도·실패」라 보고서가 잘 나올수록 `429`·`usage limit` 이 요약문에
 * 들어간다. 그래서 2026-05-22~08-22 사이 13번을 오탐했고(전부 `subtype: success`,
 * 보고서도 이미 나온 뒤였다) 그때마다 그룹 뒤쪽 분석이 통째로 날아갔다.
 * 감지 어휘와 분석 주제가 같은 공간을 쓰는 한 정규식을 다듬어도 안 갈린다.
 *
 * 텍스트 검사는 **에러일 때만** 연다 — 구조화 신호가 없던 옛 CLI 응답을 위한
 * 뒷문이고, 정상 완료에는 닿지 않는다.
 *
 * **자기 예산 상한(`error_max_budget_usd`)은 여기 안 넣는다.** 그건 스스로 건
 * 값이라 「막혔다」와 뜻이 다르고, 부르는 쪽마다 대응이 갈린다(분석은 재시도,
 * 브리핑은 있는 만큼 전달).
 */
export function isSessionRateLimited(r: LimitVerdictInput): boolean {
  if (r.rateLimited === true) return true;
  return r.isError === true && isRateLimitText(r.text ?? '');
}

/**
 * 붙잡아 둔 글이 답이 아니라 막힘 글 자체인가 — 그 차례의 오류 글과 같거나, 구독 접근 막힘이나 로그인 오류 글.
 * 한도 낱말로는 안 훑는다 — 답이 「rate limit」을 설명할 수 있다(`isSessionRateLimited` 와 같은 까닭).
 */
export function isLimitNotice(text: string, errorText?: string): boolean {
  const t = (text || '').trim();
  const e = (errorText || '').trim();
  if (!t) return true;
  if (e && (t === e || t.includes(e) || e.includes(t))) return true;
  return isSubscriptionOffText(t) || isLoginFailureText(t);
}

export function isRateLimitError(error: any): boolean {
  const msg = error?.message || '';
  return isRateLimitText(msg);
}

// --- 엔진 상태에 적을 판정 (2026-10-14) ---------------------------------------
//
// 위 판정은 「막혔나」만 가른다. 엔진 상태(`engine-state.ts`)는 **무엇에 막혔나**까지 알아야
// 다시 해 볼 시각을 정한다 — 사용량 소진은 서버가 알려 준 시각까지, 과부하는 10분부터.
// 이 둘을 한 갈래로 묶었던 것이 2026-08-24 에 과부하를 5시간 들고 있던 까닭이다.

/**
 * 사용량 소진. 봇 로그에 실제로 온 글 —
 * 「You've hit your session limit · resets 4:10pm (Asia/Seoul)」 ·
 * 「You've hit your limit · resets 1pm (Asia/Seoul)」 ·
 * 「You've hit your weekly limit · resets Oct 5, 10am (Asia/Seoul)」.
 */
// 「Your credit balance is too low to access the Anthropic API.」 · 「Credit balance too low · Add funds」 — 월 API
// 크레딧이 바닥난 세션(`claude-api` · platform.claude.com 「API credits for Max and Team plans」 원문). 크레딧은 다음 결제
// 주기에 들어오므로 시각이 없다 — 한 시간 뒤에 다시 본다.
const USAGE_PATTERN = /hit your (?:[a-z]+ )?limit|usage limit|session limit|weekly limit|spending.?cap|credit balance (?:is )?too low/i;
/** 서버 과부하 — 「API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.」 */
const OVERLOAD_PATTERN = /overloaded|\b529\b|capacity/i;
/**
 * 그 밖의 빈도 제한 — 「429 {"type":"error","error":{"type":"rate_limit_error","message":"This request
 * would exceed your account's rate limit. Please try again later."}}」. 풀리는 시각이 없어 사용량
 * 소진으로 적되 한 시간 뒤에 다시 본다(`engine-state.ts` `REPROBE_SEC`).
 */
const RATE_PATTERN = /rate.?limit|too many requests|\b429\b|resets\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)/i;

/**
 * 성공한 세션의 로그 줄에도 실려 오는 이벤트 이름 — 지우고 읽는다(llm-playbook `limits.py` `_EVENT_NAMES` 와 같다).
 * 「{"type":"rate_limit_event","rate_limit_info":{"status":"allowed",…}}」 가 `rate.?limit` 에 걸려 사용량 소진이 되면
 * 안 된다(공유 시료 `limit_samples.json`). 대소문자 그대로 — 「ratelimited」 같은 글은 남긴다.
 */
const EVENT_NAMES = /rate_limit_event|rate_limit_info|rateLimit[A-Za-z]*/g;

export function stripEventNames(text: string): string {
  return text.replace(EVENT_NAMES, ' ');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** 해 없는 날짜가 이보다 뒤면 지난해로 읽는다 — 한도는 길어야 이레 뒤에 풀린다. */
const HALF_YEAR_MS = 183 * 86_400_000;

/** 그 시각대가 UTC 보다 몇 밀리초 앞서나. 시각대를 모르면 이 PC 의 것을 쓴다. */
function tzOffsetMs(tz: string | undefined, atMs: number): number {
  const local = -new Date(atMs).getTimezoneOffset() * 60_000;
  if (!tz) return local;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    } as Intl.DateTimeFormatOptions).formatToParts(new Date(atMs));
    const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
    return asUtc - Math.floor(atMs / 1000) * 1000;
  } catch {
    return local;
  }
}

/**
 * 글에 적힌 「풀리는 시각」을 epoch 초로. 못 읽으면 `null`.
 *
 * - `resets 4:10pm (Asia/Seoul)` · `resets 1pm` — 오늘 그 시각, 이미 지났으면 내일
 * - `resets Oct 5, 10am (Asia/Seoul)` — 그 날짜(하루 넘게 지났으면 내년 · 반년 넘게 뒤면 지난해 — 1/1 에 읽은 「Dec 31」)
 * - `retry after 30` (초) · `in 5 minutes`
 */
export function parseResetAt(text: string, nowMs: number = Date.now()): number | null {
  const m = text.match(/resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i);
  if (m) {
    const [, mon, day, hh, mm, ampm, tz] = m;
    const off = tzOffsetMs(tz?.trim(), nowMs);
    const wall = new Date(nowMs + off);
    const hour = (Number(hh) % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
    const min = mm ? Number(mm) : 0;
    const year = wall.getUTCFullYear();
    const mi = mon ? MONTHS.indexOf(mon.toLowerCase()) : -1;
    if (mi >= 0) {
      const at = (y: number): number => Date.UTC(y, mi, Number(day), hour, min) - off;
      let t = at(year);
      // 글에 해가 없다 — 반년 넘게 뒤면 해가 바뀐 뒤에 읽은 지난해 날짜다(안 그러면 한 해를 막힘으로 적는다)
      if (t > nowMs + HALF_YEAR_MS) t = at(year - 1);
      else if (t <= nowMs - 86_400_000) t = at(year + 1);
      return Math.floor(t / 1000);
    }
    let t = Date.UTC(year, wall.getUTCMonth(), wall.getUTCDate(), hour, min) - off;
    if (t <= nowMs) t += 86_400_000;
    return Math.floor(t / 1000);
  }
  const after = text.match(/retry.?after[:\s]+(\d+)/i);
  if (after) return Math.floor(nowMs / 1000) + Number(after[1]);
  const inN = text.match(/(?:in|after)\s+(\d+)\s*(seconds?|minutes?|hours?)\b/i);
  if (inN) {
    const unit = inN[2].toLowerCase().startsWith('h') ? 3600 : inN[2].toLowerCase().startsWith('m') ? 60 : 1;
    return Math.floor(nowMs / 1000) + Number(inN[1]) * unit;
  }
  return null;
}

/** `rate_limit_event` 하나의 판정 — 막힘(있으면)과 사용률(실려 왔으면). */
export interface ClaudeEventVerdict {
  block: { kind: 'usage'; until?: number; limitType?: string } | null;
  util?: { limitType: string; utilization: number };
}

/**
 * `rate_limit_event` 를 가른다. **`rejected` 만 막힘이다** — `allowed_warning` 은 한도에 가까워졌다는
 * 예고일 뿐 요청은 통과했다. 곁의 `overageStatus` 는 안 본다(정액 초과분 거절이라 `allowed` 와
 * 함께 늘 온다).
 */
export function classifyClaudeEvent(ev: any): ClaudeEventVerdict {
  const info = ev?.rate_limit_info ?? ev ?? {};
  const util = typeof info.utilization === 'number' && typeof info.rateLimitType === 'string'
    ? { limitType: info.rateLimitType, utilization: info.utilization } : undefined;
  if (info.status !== 'rejected') return { block: null, ...(util ? { util } : {}) };
  return {
    block: {
      kind: 'usage',
      ...(typeof info.resetsAt === 'number' ? { until: info.resetsAt } : {}),
      ...(typeof info.rateLimitType === 'string' ? { limitType: info.rateLimitType } : {}),
    },
    ...(util ? { util } : {}),
  };
}

/**
 * 오류 글을 가른다 — 사용량 소진(`usage` · 풀리는 시각을 읽으면 `until`)인가, 서버 과부하
 * (`overload` · 시각은 엔진 상태가 정한다)인가. 둘 다 아니면 `null`.
 *
 * **오류 글에만 쓴다** — 정상으로 끝난 세션의 본문은 넣지 않는다(`isSessionRateLimited` 와 같은 까닭:
 * 이 봇이 돌리는 분석의 주제가 「사용량·한도」라 보고서 본문에 그 낱말이 들어간다).
 * 「hit your … limit」을 과부하보다 먼저 본다 — 그 글이 있으면 서버가 계정을 막은 것이 확실하다.
 */
export function classifyClaudeErrorText(
  text: string, nowMs: number = Date.now(),
): { kind: 'usage' | 'overload'; until?: number } | null {
  if (!text) return null;
  text = stripEventNames(text);
  if (USAGE_PATTERN.test(text) || (!OVERLOAD_PATTERN.test(text) && RATE_PATTERN.test(text))) {
    const until = parseResetAt(text, nowMs);
    return until !== null ? { kind: 'usage', until } : { kind: 'usage' };
  }
  if (OVERLOAD_PATTERN.test(text)) return { kind: 'overload' };
  return null;
}

// --- codex (2026-10-14) -------------------------------------------------------
//
// codex 의 한도 글은 아직 봇 로그에 온 적이 없다 — 실측 전이라 codex 가 내는 문구와 llm-playbook 이
// 겪은 글을 함께 받는다. **아는 문구만 사용량 소진으로 본다** — 그 밖의 실패(네트워크 · 모델 오류)를
// 막힘으로 적으면 한 시간 동안 codex 를 건너뛴다.
//   「You've hit your usage limit. Upgrade to Pro (…) or try again at 3:45 PM.」 · 옛 판 「… try again in
//   2 hours 5 minutes.」 · 「Your workspace is out of credits」(팀 플랜 · llm-playbook 2026-09-16) ·
//   「exceeded retry limit, last status: 429 Too Many Requests」 · 서버 글의 `usage_limit_reached`.
// 「try again」 하나만으로는 안 본다 — 일시 오류도 그렇게 끝난다. 뒤에 시각(at · in)이 붙을 때만.

const CODEX_USAGE_PATTERN = new RegExp([
  'usage[ _]limit', 'hit your (?:[a-z]+ )?limit', 'out of credits', 'credits? (?:depleted|exhausted)',
  'quota exceeded', 'rate[ _-]?limit', 'too many requests', '\\b429\\b',
  'try again (?:at|in) \\d', `try again at (?:${MONTHS.join('|')})`,
].join('|'), 'i');

/**
 * codex 글에 적힌 「풀리는 시각」 — epoch 초. 못 읽으면 `null`.
 *
 * - `try again at 3:45 PM` — 이 PC 시각대로 오늘(지났으면 내일) · codex 가 같은 PC 시각으로 적는다
 * - `try again at Oct 5th, 2026 3:45 PM` — 그 날짜 · 해가 없으면 Claude 글과 같게(하루 넘게 지났으면 내년 · 반년 넘게 뒤면 지난해)
 * - `try again in 2 hours 5 minutes` · `in 3 days 1 hour` — 더한 값
 * - `"resets_at": 1789534414` · `"resets_in_seconds": 1200` — 서버 글이 그대로 실려 올 때
 * - 그 밖은 Claude 와 같은 규칙(`parseResetAt` · `retry after N` 등)
 */
export function parseCodexResetAt(text: string, nowMs: number = Date.now()): number | null {
  const nowSec = Math.floor(nowMs / 1000);
  const epoch = text.match(/resets_at"?\s*[:=]\s*(\d{10})\b/);
  if (epoch) return Number(epoch[1]);
  const secs = text.match(/resets_in_seconds"?\s*[:=]\s*(\d+)/);
  if (secs) return nowSec + Number(secs[1]);
  const at = text.match(
    /try again at (?:([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})?,? ?)?(\d{1,2}):(\d{2})(?:\s*([AP]M))?/i,
  );
  if (at) {
    const [, mon, day, year, hh, mm, ampm] = at;
    // 오전·오후가 없으면 24시간 표기로 읽는다.
    const hour = ampm ? (Number(hh) % 12) + (ampm.toUpperCase() === 'PM' ? 12 : 0) : Number(hh);
    const now = new Date(nowMs);
    const mi = mon ? MONTHS.indexOf(mon.toLowerCase()) : -1;
    if (mi >= 0) {
      const at = (y: number): number => new Date(y, mi, Number(day), hour, Number(mm)).getTime();
      if (year) return Math.floor(at(Number(year)) / 1000);
      let t = at(now.getFullYear());
      if (t > nowMs + HALF_YEAR_MS) t = at(now.getFullYear() - 1);
      else if (t <= nowMs - 86_400_000) t = at(now.getFullYear() + 1);
      return Math.floor(t / 1000);
    }
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, Number(mm));
    if (t.getTime() <= nowMs) t.setDate(t.getDate() + 1);
    return Math.floor(t.getTime() / 1000);
  }
  const inPart = text.match(/try again in ((?:\d+\s*(?:days?|hours?|minutes?|seconds?)(?:\s*,?\s*(?:and\s+)?)?)+)/i);
  if (inPart) {
    let sum = 0;
    for (const m of inPart[1].matchAll(/(\d+)\s*(day|hour|minute|second)/gi)) {
      const unit = m[2].toLowerCase();
      sum += Number(m[1]) * (unit === 'day' ? 86_400 : unit === 'hour' ? 3_600 : unit === 'minute' ? 60 : 1);
    }
    if (sum > 0) return nowSec + sum;
  }
  return parseResetAt(text, nowMs);
}

/**
 * codex 실패 글을 가른다 — 사용량 소진이면 `{kind: 'usage', until?}`, 아니면 `null`(막힘으로 안 적음).
 * **실패한 회차의 글에만 쓴다** — 정상으로 끝난 답 본문은 넣지 않는다(Claude 쪽과 같은 까닭).
 */
export function classifyCodexErrorText(
  text: string, nowMs: number = Date.now(),
): { kind: 'usage'; until?: number } | null {
  if (!text) return null;
  text = stripEventNames(text);
  if (!CODEX_USAGE_PATTERN.test(text)) return null;
  const until = parseCodexResetAt(text, nowMs);
  return until !== null ? { kind: 'usage', until } : { kind: 'usage' };
}
