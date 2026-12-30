/**
 * 엔진 안내 — DM 을 어느 엔진이 맡는지가 바뀌면 **한 줄로 한 번** 알린다. 안내는 여기 한 곳에서만 짓는다.
 *
 * DM 을 맡는 차례는 Claude → GPT(codex) → agy 의 Gemini → agy 의 Claude(Sonnet) → 없음(모아 두고 회복 때
 * 처리)이다. 앞이 막히면 다음으로 내려가고, 풀리면 올라온다. 받는 사람이 알아야 하는 것은 「지금
 * 누가 답하나 · 무엇이 달라지나 · 다시 보내야 하나」 셋이라 그것만 쓴다.
 *
 * **모델 이름은 표에서 읽는다** — llm-playbook 의 `models.json`(별칭 → 실제 모델). 판 번호를 여기
 * 적으면 새 모델이 나올 때 안내만 낡는다. 표를 못 읽으면 판 없이 「GPT」·「Gemini」로만 쓴다.
 *
 * **기본은 꺼짐**(`ENGINE_NOTICE=on` 일 때만 보냄) — 꺼져 있으면 보낼 줄을 로그에만 남긴다. 봇은 실제로
 * 붙은 칸만 사다리로 넘긴다(`DM_FALLBACK=on` 이면 Claude · GPT, `DM_FALLBACK_AGY=on` 이면 agy 두 칸까지,
 * 꺼져 있으면 Claude 하나) —
 * 안 붙은 엔진을 「이어 갑니다」로 알리면 사실이 아니다.
 * 마지막으로 알린 차례는 엔진 상태에 적어 재시작해도 같은 안내를 되풀이하지 않는다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from './logger';
import { engineState, ENGINES, type Engine, type EngineState, type EngineStateData } from './engine-state';
import { DM_LADDER_AGY } from './engine-ladder';
import { SUB_END_WORDS, controlOn } from './control-switch';

export type Rung = Engine | 'none';
const RUNGS: readonly Rung[] = [...ENGINES, 'none'];

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export interface ModelLabels {
  /** codex 상위 등급 모델 id. 표를 못 읽으면 빈 글자. */
  codex: string;
  /** agy 안의 Claude 표시 이름. */
  agyClaude: string;
  /** agy 의 Gemini 상위 등급 표시 이름. */
  gemini: string;
}

/** 모델 표 자리 — `LLM_PLAYBOOK_MODELS` 로 바꾼다. 기본은 이 저장소 옆의 llm-playbook. */
export function modelsFile(): string {
  return process.env.LLM_PLAYBOOK_MODELS
    || path.resolve(__dirname, '..', '..', 'llm-playbook', 'llm_playbook', 'models.json');
}

/**
 * 표에서 이름 셋을 읽는다 — codex 는 `tiers.top.codex` 별칭(`<별칭>-<깊이>`)의 `codex.models[별칭].id`,
 * Gemini 와 agy Claude 는 `service_fallback.agy` 의 앞 · 뒤 별칭의 `agy.models` 값(6단계 · 표에 없으면
 * `flash-high` · `sonnet-thinking` · agy 의 Opus 는 안 씀).
 * **부를 때마다 읽는다** — 표를 고치면 다음 안내부터 바로 따라온다.
 */
export function loadModelLabels(file: string = modelsFile(), primary?: string, effort?: string): ModelLabels {
  try {
    const t = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const top = String(t?.tiers?.top?.codex ?? '');
    const codexModels: Record<string, { id?: string }> = t?.codex?.models ?? {};
    let alias = Object.keys(codexModels)
      .filter((k) => top === k || top.startsWith(`${k}-`))
      .sort((a, b) => b.length - a.length)[0];
    // 서비스 폴백 대응표가 있으면 1차(Claude) 모델에 맞춘 codex 칸 — DM 폴백이 실제로 부르는 모델과 같게
    // (`model-ladder.ts` `serviceCodex` 와 같은 규칙 · 별칭 · id · 집안 이름으로 맞춘다).
    const svc: Record<string, unknown> = t?.service_fallback?.codex ?? {};
    const aliases: Record<string, string> = t?.claude?.aliases ?? {};
    const p = (primary ?? '').toLowerCase().replace(/\[.*\]$/, '');
    const fam = p ? Object.keys(svc).find((k) => {
      const id = String(aliases[k] ?? '').toLowerCase();
      return p === k || (id !== '' && (p === id || p.startsWith(id))) || p.includes(k);
    }) : undefined;
    const cell = fam ? svc[fam] : undefined;
    if (typeof cell === 'string' && codexModels[cell]) alias = cell;
    // 대응표 모양(깊이마다 「별칭-깊이」) — 1차 깊이의 칸 · 모르면 high 줄(`model-ladder.ts` `serviceCodex` 와 같은 규칙)
    if (cell && typeof cell === 'object') {
      const row = cell as Record<string, unknown>;
      const spec = String(row[effort && row[effort] ? effort : 'high'] ?? '');
      const hit = Object.keys(codexModels).filter((k) => spec === k || spec.startsWith(`${k}-`))
        .sort((a, b) => b.length - a.length)[0];
      if (hit) alias = hit;
    }
    const agy: Record<string, string> = t?.agy?.models ?? {};
    const sf: unknown[] = Array.isArray(t?.service_fallback?.agy) ? t.service_fallback.agy : [];
    const at = (i: number, dflt: string) => (typeof sf[i] === 'string' && sf[i] ? String(sf[i]) : dflt);
    return {
      codex: (alias && codexModels[alias]?.id) || '',
      agyClaude: agy[at(1, 'sonnet-thinking')] || '',
      gemini: agy[at(0, 'flash-high')] || '',
    };
  } catch {
    return { codex: '', agyClaude: '', gemini: '' };
  }
}

/** `10/19(월) 10:00` — 한국 시각. */
export function formatKst(epochSec: number): string {
  const d = new Date((epochSec + 9 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}(${WEEKDAYS[d.getUTCDay()]}) `
    + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function activeBlock(st: EngineStateData, e: Engine, nowSec: number) {
  const b = st.engines[e].blocked;
  return b && b.until !== null && b.until > nowSec ? b : null;
}

/**
 * 지금 DM 을 맡을 차례 — 막히지 않은 첫 엔진. 다 막혔으면 `none`.
 * `ladder` 는 실제로 붙은 칸만 넘긴다(5단계는 Claude · GPT) — 안 붙은 agy 를 「이어 갑니다」로 알리지 않게.
 */
export function dmRung(st: EngineStateData, nowSec: number, ladder: readonly Engine[] = DM_LADDER_AGY): Rung {
  for (const e of ladder) if (!activeBlock(st, e, nowSec)) return e;
  return 'none';
}

/** 차례의 위아래 — 사다리가 바뀌어도(폴백을 켜고 끔) 같은 순서로 견준다. */
function rank(r: Rung): number {
  return r === 'none' ? RUNGS.length : RUNGS.indexOf(r);
}

/**
 * 「누가 답하나」 이름 — **모델 번호를 안 쓴다**(2026-11-30 실장 결정 「문구반영 — 전부」 · 모델 번호는 배관 정보).
 * agy 칸도 「agy」라는 창구 이름 대신 모델 집안 이름만.
 */
export const WHO: Record<Engine, string> = {
  claude: 'Claude', 'claude-api': 'Claude API', codex: 'GPT', 'agy-claude': 'Claude Sonnet', 'agy-gemini': 'Gemini',
};

/** agy 칸으로 내려갈 때 덧붙이는 말 — 할 수 있는 일이 좁고 지시문이 달라 답이 다를 수 있다(사용자 지적). */
function targetTail(to: Engine): string {
  if (to === 'agy-gemini') return ' 답이 느리고, 업무 보기와 적기만 할 수 있어요. 답이 평소와 다를 수 있어요.';
  if (to === 'agy-claude') return ' 업무 보기와 적기만 할 수 있어요. 답이 평소와 다를 수 있어요.';
  return '';
}

/** 막힌 까닭을 이음말로 — 「한도라」, 「서버가 붐벼서」. */
const KIND_BECAUSE: Record<string, string> = { usage: '한도라', overload: '서버가 붐벼서', auth: '로그인 문제로', unknown: '응답 오류로' };

/**
 * 막힌 엔진 하나를 짧은 구로(표시 줄과 상태 줄이 씀) — 「Claude 한도, 10/19(월) 10:00에 풀림」. 개조식 칸이라 끝을
 * 명사형으로 둔다. 막힘이 없거나 지났으면 「답을 못 함」(막힘이 아니라 실패로 끝난 칸).
 */
export function blockPhrase(name: string, b: { kind: string; until: number | null; untilKnown?: boolean } | null,
  nowSec?: number): string {
  if (!b || (nowSec !== undefined && (b.until === null || b.until <= nowSec))) return `${name} 답을 못 함`;
  const what = b.kind === 'usage' ? '한도' : b.kind === 'overload' ? '서버가 붐빔' : b.kind === 'auth' ? '로그인 문제' : '응답 오류';
  const when = b.until === null ? '' : b.kind === 'usage' && b.untilKnown ? `, ${formatKst(b.until)}에 풀림`
    : `, ${formatKst(b.until)}에 다시 봄`;
  return `${name} ${what}${when}`;
}

/** 막힌 엔진 하나를 문장 앞부분으로 — 「Claude 한도라」 + 뒤에 붙일 때 문장. */
function blockedOne(st: EngineStateData, e: Engine, nowSec: number): { because: string; when: string } {
  const b = activeBlock(st, e, nowSec);
  if (!b) return { because: `${WHO[e]} 가 막혀서`, when: '' };
  const when = b.until === null ? ''
    : b.kind === 'usage' && b.untilKnown ? ` ${formatKst(b.until)}에 풀려요.` : ` ${formatKst(b.until)}에 다시 볼게요.`;
  return { because: `${WHO[e]} ${KIND_BECAUSE[b.kind] ?? '가 막혀서'}`, when };
}

/**
 * 차례가 `from` 에서 `to` 로 바뀔 때 보낼 한 줄. 바뀌지 않았으면 `null`.
 *
 * - 내려감 — 「🔁 <막힌 것> — <다음 엔진>로 이어 갑니다」 · 다 막히면 「⏸ …」(가장 빠른 회복 시각)
 * - 올라감 — 「✅ <돌아온 엔진> 회복 — …」 · Claude 로 돌아오면 「돌아왔습니다」
 *
 * `knownOnly`(스위치 `sub_end_words`) — 다 막혔을 때 가장 이른 시각이 풀리는 시각이 아니라 다시 써 보는 간격이면(로그인 거절,
 * 까닭 모름, 시각 없는 한도) 시각 대신 「풀리는 대로」. 과부하는 봇이 정한 다시 볼 시각이라 그대로 적는다.
 */
export function composeTransition(
  from: Rung, to: Rung, st: EngineStateData, labels: ModelLabels, nowSec: number,
  ladder: readonly Engine[] = DM_LADDER_AGY, knownOnly = false,
): string | null {
  if (from === to) return null;
  if (to === 'none') {
    const first = ladder.map((e) => activeBlock(st, e, nowSec))
      .filter((b): b is NonNullable<typeof b> => !!b)
      .sort((a, b) => (a.until ?? 0) - (b.until ?? 0))[0];
    const guess = knownOnly && first && !first.untilKnown && first.kind !== 'overload';
    const next = guess ? undefined : first?.until ?? undefined;
    const when = next !== undefined ? `${formatKst(next)}에 풀리면` : '풀리는 대로';
    return `⏸ 지금은 모든 엔진이 막혀서 받은 말씀은 모아 둘게요. ${when} 차례대로 처리해요. 다시 보내실 필요 없어요.`;
  }
  if (rank(to) < rank(from) && to === 'claude') return '✅ Claude 가 돌아왔어요.';
  // Claude 가 아닌 칸으로 올라가면(모두 막힘 → GPT 가 풀림 · 폴백을 켬) 「회복」이라 하지 않고 지금 모양을
  // 그대로 말한다 — 폴백을 켜는 순간에는 GPT 가 막힌 적이 없는데 「✅ GPT 회복」이 나갔다(5단계 검토).
  void labels;   // 모델 번호는 안내에 안 쓴다(위 `WHO`) — 인자는 부르는 쪽 모양을 지키려고 남김
  const above = ladder.slice(0, Math.max(0, ladder.indexOf(to)));
  let because: string;
  let when = '';
  if (above.length === 1) {
    ({ because, when } = blockedOne(st, above[0], nowSec));
  } else {
    const names = above.map((e) => WHO[e]);
    const allUsage = above.every((e) => activeBlock(st, e, nowSec)?.kind === 'usage');
    const list = names.length === 2 ? `${names[0]} 와 ${names[1]}` : names.join(', ');
    because = `${list} 가 다 ${allUsage ? '한도라' : '막혀서'}`;
  }
  // agy 칸은 지시문이 Claude 세션과 달라 답이 다를 수 있다 — 모델이 같다고 단정하지 않는다(사용자 지적).
  return `🔁 ${because} 이제부터 ${WHO[to]} 가 답해요.${when}${targetTail(to)}`;
}

export interface EngineNoticeOptions {
  store?: EngineState;
  /** 켜져 있을 때 한 줄을 보낸다(봇: 비서 DM). */
  post?: (text: string) => Promise<unknown>;
  /** 기본 — `ENGINE_NOTICE=on` 일 때만 켜짐. */
  enabled?: () => boolean;
  labels?: () => ModelLabels;
  /** DM 을 맡는 칸 — 기본은 네 엔진 전부. 봇은 실제로 붙은 칸만 넘긴다(`dm-fallback.ts` `dmLadder`). */
  ladder?: () => readonly Engine[];
  /**
   * 조용히 할 때(봇: 밤 22~08시) — 이때는 **DM 차례가 실제로 그 엔진으로 간 것만** 알린다(`hold` 를 놓을 때). 차례 밖의
   * 변화(예약 작업이 막힘을 적음, 저절로 풀림)는 안 보내고 차례도 안 적어, 아침까지 바뀐 채면 다음에 볼 때 한 번 나간다.
   */
  quiet?: () => boolean;
  log?: { info: (msg: string, data?: any) => void; warn: (msg: string, data?: any) => void };
}

/**
 * 미루기 상한 — 차례 하나가 사다리를 다 내려가도(칸마다 3분 · `FALLBACK_TIMEOUT_MS`) 이 안에 끝난다. 놓아 주는 쪽이
 * 넘어져 안 놓아도 이 시각에 스스로 풀리고 그때 지금 모양을 알린다.
 */
export const NOTICE_HOLD_MAX_MS = 15 * 60_000;

/** 밤(한국 시각 22~08시) — 봇이 `quiet` 로 넘긴다. */
export function isNight(ms: number = Date.now()): boolean {
  const h = new Date(ms + 9 * 3600_000).getUTCHours();
  return h >= 22 || h < 8;
}

export class EngineNotice {
  private store: EngineState;
  private log: NonNullable<EngineNoticeOptions['log']>;
  private unsubscribe: (() => void) | null = null;
  /** 사다리를 내려가는 중인 차례(`hold`) — 하나라도 있으면 안내를 미룬다. */
  private holds = new Set<symbol>();
  /** 미루기 시작한 시각(초) — 이 뒤에 성공을 적은 엔진만 「이 차례에 답했다」로 본다 */
  private heldSince = 0;

  constructor(private opts: EngineNoticeOptions = {}) {
    this.store = opts.store ?? engineState;
    this.log = opts.log ?? new Logger('EngineNotice');
  }

  get enabled(): boolean {
    return this.opts.enabled ? this.opts.enabled() : process.env.ENGINE_NOTICE === 'on';
  }

  /** 기동 때 한 번 — 막힘이 바뀔 때마다 본다. */
  init(): void {
    if (!this.unsubscribe) this.unsubscribe = this.store.subscribe(() => { void this.check(); });
    void this.check();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /**
   * **차례 하나가 사다리를 내려가는 동안 안내를 미룬다**(2026-10-16) — 돌려주는 함수로 놓는다. 한 차례에 Gemini 가
   * 막혀 agy 의 Sonnet 으로 내려가자 「🔁 … — Gemini 로 이어 갑니다」와 「🔁 … Gemini 소진 — agy 의 Sonnet 으로 이어
   * 갑니다」가 잇달아 나갔다. 사용자 결정: **한 차례에는 실제로 답한 엔진 하나만**(다 막혔으면 ⏸ 하나) — 거쳐 간 칸은
   * 마지막 줄의 「… 소진」 목록에 이미 있다.
   *
   * - **미루는 동안 차례를 안 적는다** — 놓을 때 「마지막으로 알린 차례 → 지금」 한 줄이 나가므로 사이 칸은 저절로 빠지고,
   *   잃는 것이 없다(차례가 넘어져 놓지 못해도 다음 `check` 가 지금 모양을 알린다)
   * - **마지막 하나를 놓을 때 한 번 본다** · 상한(`NOTICE_HOLD_MAX_MS`)이 지나면 스스로 놓는다
   * - 차례 밖의 변화(회복 ✅ 등)는 미루는 차례가 없으면 그대로 바로 나간다
   */
  hold(maxMs: number = NOTICE_HOLD_MAX_MS): () => void {
    const id = Symbol('notice-hold');
    if (this.holds.size === 0) this.heldSince = this.store.nowSec();
    this.holds.add(id);
    let done = false;
    const release = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.holds.delete(id);
      if (this.holds.size === 0) void this.check(true);
    };
    const timer = setTimeout(release, maxMs);
    timer.unref?.();
    return release;
  }

  /**
   * 지금 엔진 상태로 본 DM 차례 — 알린 차례가 아니라 지금 값. **⏸ 가 이 보류를 말하나**를 가르는 데 쓴다
   * (켜져 있고 이것이 `none` 이면 ⏸ 가 이미 나갔거나 미룬 것을 놓을 때 나간다).
   */
  rungNow(): Rung {
    return dmRung(this.store.load(), this.store.nowSec(), this.opts.ladder?.() ?? DM_LADDER_AGY);
  }

  /**
   * 차례가 바뀌었으면 한 줄을 짓고 알린다(꺼져 있으면 로그만). 지은 줄을 돌려준다.
   * **알리기 전에 차례를 적는다** — 보내다 실패해도 같은 줄이 되풀이되지 않게.
   * `turn` — DM 차례가 끝나 보는 것(`hold`). 조용히 할 때도 이것은 알린다(지금 누가 답했는지라 필요).
   */
  async check(turn = false): Promise<string | null> {
    try {
      // 사다리를 내려가는 차례가 있으면 차례를 안 적고 기다린다 — 놓을 때 다시 본다(`hold`).
      if (this.holds.size > 0) {
        this.log.info('차례가 사다리를 내려가는 중이라 엔진 안내를 미룹니다');
        return null;
      }
      const st = this.store.load();
      const now = this.store.nowSec();
      const ladder = this.opts.ladder?.() ?? DM_LADDER_AGY;
      let rung = dmRung(st, now, ladder);
      const last = (st.ladder?.rung ?? 'claude') as Rung;
      // 위 칸은 시각만 지나고 아직 답을 못 했는데(시간 초과처럼 막힘으로 안 적히는 실패) 이 DM 차례를 아래 칸이 답했으면 그 칸으로
      // 짓는다 — 안 그러면 답이 계속 오는데 마지막 안내는 「모아 둘게요」로 남는다. **막힘이 없다고 답한 것은 아니다** — 이 차례에 성공을
      // 적은 칸만 본다. 아래 칸이 시간 초과로 답을 못 냈는데 「이제부터 Gemini 가 답해요」가 나갔다(12/28 RV1 11번)
      if (turn && rung !== 'none' && st.engines[rung].blocked) {
        rung = ladder.find((e) => !st.engines[e].blocked && (st.engines[e].lastOkAt ?? 0) >= this.heldSince) ?? rung;
      }
      if (rung === last) return null;
      // **위 칸으로 올라가는 것은 그 엔진이 실제로 된 뒤에만 알린다**(2026-10-15 검토 Claude, 12/26 GPT 와 agy) — 막힘
      // 시각이 지난 것만으로는 된 것이 아니다(떠 보기 · 밀린 것이 다시 막힐 수 있다). 막힘 기록은 성공(`recordOk`)이
      // 지우므로, 남아 있으면 차례를 안 적고 기다린다 — 지워질 때 다시 불려(`subscribe`) 그때 한 번 낸다. 그사이 다시
      // 막히면 아무 줄도 안 나간다. 12/20 20:22 와 21:23 에 「이제부터 Claude Sonnet 가 답해요」 8초 뒤 「모든 엔진이 막혀서」가 나갔다.
      if (rung !== 'none' && rank(rung) < rank(last) && st.engines[rung].blocked) {
        this.log.info(`${WHO[rung]} 막힘 시각이 지났지만 아직 된 차례가 없어 안내를 미룹니다`);
        return null;
      }
      // 12/22 00:01, 00:06, 01:01 에 예약 작업 탓의 막힘과 회복이 한밤에 세 통 나갔다 — 아무도 말을 안 걸던 때
      if (!turn && this.opts.quiet?.()) {
        this.log.info('밤이라 차례 밖의 엔진 안내를 미룹니다', { from: last, to: rung });
        return null;
      }
      const line = composeTransition(last, rung, st, (this.opts.labels ?? loadModelLabels)(), now, ladder, controlOn(SUB_END_WORDS));
      this.store.setLadder(rung, `${last}>${rung}`);
      if (!line) return null;
      if (!this.enabled) {
        this.log.info('엔진 안내 — 꺼져 있어 보내지 않음(ENGINE_NOTICE)', { line });
      } else if (this.opts.post) {
        await this.opts.post(line);
      }
      return line;
    } catch (err: any) {
      this.log.warn('엔진 안내를 못 냈습니다', { err: String(err?.message ?? err) });
      return null;
    }
  }
}
