/**
 * 한 통으로 모으는 차례(메일 후보)의 마지막 메시지 — 머리 줄 + 답 + 엔진 표시 줄을 한 통으로(2026-11-09 실장 결정 V2
 * 「답 한 통만」). 전에는 머리 줄을 먼저 올리고 그 스레드에 명령어 안내 · 답 · 엔진 줄이 따로 붙어 차례마다 네 통이었다.
 *
 * 모으는 쪽은 `slack-handler.ts` `singleSay` — 버튼이 든 글은 그 자리에서 따로 올리고 나머지는 마지막 글만 든다.
 */
import { isQuietReply } from './dm-fallback';

/**
 * 봇이 차례 처음에 올리는 진행 상태 한 줄(채널 「🤔 *생각 중...*」, DM 「잠깐만요, 볼게요」)의 표시 — 답이 아니다.
 * 서랍 차례와 메일 차례의 `say` 가 이 표시로 걸러 답으로 안 센다(2026-11-19 서랍 답이 「생각 중」으로 굳은 일).
 * **글자로 가리지 않는다**(work-assistant TSK-141.20) — 예전에는 상태 줄 문구와 글자가 같으면 걸러, 세나 답 전체가 「살펴볼게요」
 * 같은 한 줄이면 그 답도 빈 답이 됐다. 기호 칸이라 슬랙 API 로는 안 나간다.
 */
const STATUS = Symbol.for('slack-bot.statusLine');

/** 상태 줄로 표시한 `say` 인자. */
export function markStatus<T extends object>(msg: T): T {
  return Object.assign(msg, { [STATUS]: true });
}

/** `say` 로 온 것이 봇이 표시한 상태 줄인가. */
export function isStatusMessage(msg: unknown): boolean {
  return !!msg && typeof msg === 'object' && (msg as any)[STATUS] === true;
}

/**
 * 슬랙에 올릴 한 통. 답이 `[조용히]` 이거나 비었으면 머리 줄만 — 메일 차례가 자국 없이 사라지지 않게.
 * 상태 줄은 모으는 쪽(`singleSay`)이 이미 걸렀다. 엔진 표시 줄은 작은 글(context)로 아래에 붙인다.
 */
export function singleMessage(channel: string, head: string, text: string, marker: string): {
  channel: string; text: string; blocks?: unknown[];
} {
  const body = text.trim() && !isQuietReply(text) ? text.trim() : '';
  const full = body ? `${head}\n${body}` : head;
  if (!marker.trim()) return { channel, text: full };
  return {
    channel,
    text: `${full}\n${marker}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: full.slice(0, 2900) } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: marker }] },
    ],
  };
}
