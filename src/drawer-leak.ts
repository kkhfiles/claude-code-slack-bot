/**
 * **서랍 답 모양(JSON)이 DM 에 그대로 나가지 않게** — 세나 세션은 서랍 차례에 `{"facts":…, "blocks":…, "answer":…}` 한 덩어리로
 * 답한다(`work-assistant/prompts/drawer-answer.md`). 그 세션이 서랍 차례가 아닌 길로 다시 불리면(도구 허락 뒤 재개, 대체 엔진)
 * 같은 모양으로 답하고, DM 쪽 출력은 그 글을 그대로 올렸다 — 12/01 15:34 두 번, 12/02 16:31 「🔓 승인된 도구로 재개 중...」
 * 뒤에 한 번(실장님 「세나 말투랑 이상한 답변. 문제」). DM 으로 나가는 글이 그 모양이면 세나가 실장님께 하는 말(answer)만 꺼낸다.
 */

/** 글 전체가 서랍 답 모양이면 answer 글, 아니면 null. 코드 울타리(```json … ```)에 싸여 와도 받는다. */
export function drawerAnswer(text: string, knownDrawer = false): string | null {
  let s = String(text ?? '').trim();
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(s);
  if (fence) s = fence[1].trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  let o: unknown;
  try { o = JSON.parse(s); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  // 서랍 답의 칸 — answer 하나만 있는 JSON(다른 용도)과 가르려고 facts, blocks, basis 중 하나가 같이 있어야 함
  if (typeof r.answer !== 'string' || (!knownDrawer && !('facts' in r || 'blocks' in r || 'basis' in r))) return null;
  const a = r.answer.trim();
  return a || null;
}

/** DM 쪽 `say` 를 감싼다 — 서랍 답 모양의 글은 answer 만 올린다. 그 밖의 글은 그대로. */
export function guardDrawerLeak<T>(say: (msg: any) => Promise<T>): (msg: any) => Promise<T> {
  return async (msg: any) => {
    if (typeof msg === 'string') {
      const a = drawerAnswer(msg);
      return say(a ?? msg);
    }
    if (msg && typeof msg.text === 'string') {
      const a = drawerAnswer(msg.text);
      if (a) {
        const { blocks: _blocks, ...rest } = msg;
        return say({ ...rest, text: a });
      }
    }
    return say(msg);
  };
}
