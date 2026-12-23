/**
 * 훅이 막은 것과 권한 거절을 가른다(2026-12-23 · 사고 ic-20261223-7 · 검사 `check:hookdenial`).
 *
 * SDK 의 `result.permission_denials` 에는 둘이 표시 없이 섞여 온다. **훅이 막은 것은 승인 단추로 못 푼다** — 도구를
 * 허용해도 훅은 같은 명령을 또 막고, 세나는 막힌 까닭을 읽고 그 차례 안에서 고쳐 돌린다. 그래서 단추 대상에서 뺀다.
 *
 * 가르는 근거는 도구 결과의 첫머리다 — 훅은 종료 코드 2, JSON `deny`, `block` 모두 `PreToolUse:<도구> hook error:` 로
 * 시작하고, 자동 모드 점검, 권한 규칙, 물을 곳 없음, 훅의 `ask` 는 이 첫머리가 없다(SDK 0.3.354 실측). 결과를 못 봤거나
 * 문구가 바뀌면 단추를 띄운다 — 모르면 묻는 쪽이 진짜 승인 요청을 잃는 것보다 낫다.
 */
const HOOK_BLOCK = /^PreToolUse:\S+ hook error:/;

export class HookBlocks {
  private ids = new Set<string>();

  /** 스트림 이벤트를 하나씩 본다 — 훅이 막은 도구 부름의 id 를 모은다. */
  see(ev: any): void {
    const parts = ev?.type === 'user' ? ev.message?.content : null;
    if (!Array.isArray(parts)) return;
    for (const p of parts) {
      if (p?.type !== 'tool_result' || p.is_error !== true) continue;
      const text = typeof p.content === 'string' ? p.content : p.content?.[0]?.text;
      if (typeof text === 'string' && HOOK_BLOCK.test(text)) this.ids.add(p.tool_use_id);
    }
  }

  /** 사람이 승인하면 풀리는 거절만 남긴다. */
  approvable<T extends { tool_use_id: string }>(denials: readonly T[]): T[] {
    return denials.filter((d) => !this.ids.has(d.tool_use_id));
  }
}
