import {
  query,
  type Query,
  type SDKMessage,
  type CanUseTool,
  type PermissionMode as SdkPermissionMode,
} from '@anthropic-ai/claude-agent-sdk';
import { createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Logger } from './logger';
import { McpManager } from './mcp-manager';
import { errorCollector } from './error-collector';
import { event as recordEvent } from './board-queue';
import { SECRETARY_REL, secretaryDir, withoutAutoMemory } from './child-env';
import { callerOf, creditEnv, creditStream, type Billing, type CreditPick } from './credit-route';
import { config } from './config';
import { ClaudeTap } from './engine-tap';
import { engineState, type Engine } from './engine-state';
import { afterFirstToolResult, claudeDrill, claudeDrillEvents, drillQuery, limitTail, type DrillScope } from './engine-drill';
import type {
  CliEvent,
  CliInitEvent,
  CliAssistantEvent,
  CliStreamEvent,
  CliUserEvent,
  CliRateLimitEvent,
  CliResultEvent,
} from './cli-handler';
import type { ConversationSession } from './types';


/**
 * Strip CLI-style permission pattern off a tool name.
 *   'Bash(python:*)' → 'Bash'
 *   'Read'           → 'Read'
 *   'mcp__x__y'      → 'mcp__x__y'
 */
function toBaseToolName(entry: string): string {
  const idx = entry.indexOf('(');
  return idx > 0 ? entry.substring(0, idx) : entry;
}

/**
 * SDK 가 띄울 Claude Code 실행 파일 — **시스템에 깔린 것을 먼저** 쓴다.
 *
 * SDK 패키지에 딸린 실행 파일은 패키지를 올리기 전까지 낡은 채로 남고, 모델 별칭(`sonnet`·`opus`)을
 * 푸는 것이 그 실행 파일이다. 실측 2026-09-29: 딸린 2.1.280 은 `sonnet` 을 한 세대 전 모델로 풀었고,
 * 사람이 올리는 시스템 쪽 2.1.284 는 새 세대로 풀었다. `CLAUDE_CLI_PATH` → PATH 의 `claude` 순서로
 * 찾고, 못 찾으면 `undefined` 를 줘서 SDK 가 자기 것을 쓰게 둔다. 윈도에서는 `.exe` 만 본다 —
 * npm 의 `claude.cmd` 는 셸 없이 띄울 수 없다.
 *
 * **부를 때마다 다시 찾는다** — 한 번 찾은 값을 붙들면 Claude Code 가 스스로 업데이트하는 사이 파일이
 * 잠깐 없을 때 띄우기가 실패하고, 못 찾은 값을 붙들면 재시작 전까지 한 세대 전 모델에 머문다.
 * 결과가 바뀔 때만 기록하고, 못 찾으면 **경고**로 남긴다(조용한 판내림이라서).
 */
let lastExecutable: string | undefined | null = null;
export function resolveClaudeExecutable(): string | undefined {
  const envp = process.env.CLAUDE_CLI_PATH;
  const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  const found = envp && existsSync(envp) ? envp
    : (process.env.PATH || '').split(path.delimiter).filter(Boolean)
        .flatMap(dir => names.map(n => path.join(dir, n)))
        .find(p => existsSync(p));
  if (found !== lastExecutable) {
    const log = new Logger('SdkHandler');
    if (found) log.info('Claude Code 실행 파일 — 시스템 것을 씀', { path: found });
    else log.warn('Claude Code 실행 파일 — 못 찾아 SDK 에 딸린 것을 씀 · 모델 별칭이 한 세대 전으로 풀릴 수 있음');
    lastExecutable = found;
  }
  return found;
}

// --- SDK message → CliEvent translation -----------------------------------

/**
 * SDK 0.3.143 message stream → CliEvent shape (Phase 1.5 §6 interpretSdkEvents).
 *
 * SDKMessage `type` values mostly mirror stream-json types so we cast through.
 * SDKPartialAssistantMessage carries `type: 'stream_event'` and is structurally
 * compatible with CliStreamEvent (same `event.type`/`content_block`/`delta`/
 * `index` shape) — used by interactive Slack chat for real-time tool status.
 * Hook events remain dropped.
 */
export function interpretSdkMessage(msg: SDKMessage): CliEvent | null {
  const t = (msg as any).type as string | undefined;
  if (!t) return null;
  switch (t) {
    case 'system':
      return msg as unknown as CliInitEvent;
    case 'assistant':
      return msg as unknown as CliAssistantEvent;
    case 'user':
      return msg as unknown as CliUserEvent;
    case 'stream_event':
      return msg as unknown as CliStreamEvent;
    case 'rate_limit_event':
      return msg as unknown as CliRateLimitEvent;
    case 'result':
      return msg as unknown as CliResultEvent;
    default:
      return null;
  }
}

// --- SdkProcess: mirrors CliProcess interface -----------------------------

export class SdkProcess {
  private query: Query;
  private abortController: AbortController;
  private done = false;
  private logger = new Logger('SdkProcess');

  /**
   * `engine` — 엔진 상태를 어느 열쇠에 적나. 월 API 크레딧 세션은 `claude-api`(`billing: 'api'`).
   * `retryFresh` — 이어 갈 지점(`resumeSessionAt`)을 Claude 가 못 찾으면 그 지점 없이 다시 띄우는 길(한 번만).
   * `ran` — 「됐다」를 적을 열쇠(`ClaudeTap`). 보통 차례는 크레딧 키로 떴으면 `claude-api`, 구독으로 다시 뜨면 `claude`(runQuery).
   * `respawn` — 미리 띄운 세션을 쓴 차례만. 들고 있는 사이 그 프로세스가 죽었으면 같은 옵션으로 새로 띄우는 길(한 번만).
   */
  constructor(q: Query, abortController: AbortController, private engine: Engine = 'claude',
              private retryFresh?: () => { q: Query; ac: AbortController }, private ran?: () => Engine,
              private respawn?: () => { q: Query; ac: AbortController }) {
    this.query = q;
    this.abortController = abortController;
  }

  async *[Symbol.asyncIterator](): AsyncIterableIterator<CliEvent> {
    // 엔진 상태를 적는 곳 — 내보내는 이벤트를 하나도 빼지 않고 본다(`engine-tap.ts`).
    const tap = new ClaudeTap(engineState, this.engine, this.ran);
    // **이어 갈 지점을 못 찾은 차례는 그 지점 없이 한 번 더 띄운다**(2026-11-19). 세션에 적힌 지점이 대화에서 빠진
    // 메시지(도구를 부르다 끊긴 것)면 Claude 는 「No message found with message.uuid」로 아무 글 없이 끝나고, 그 세션의
    // 다음 차례도 전부 같다. 아직 대화 글을 내보내지 않았을 때만 다시 한다 — 그때까지 오류 결과는 들고 있는다.
    // ⚠️ 시작 알림(`system` init)과 한도 알림은 「내보냄」으로 안 센다 — 실제 SDK 는 그 오류 결과보다 init 을 먼저
    // 내보내서, 그것까지 세면 다시 띄우는 길이 한 번도 안 열렸다(10:43 메일 차례, 7cee60b)
    const held: CliEvent[] = [];
    let sent = false;
    const unresolved = (s: string) => /No message found with message\.uuid/.test(s);
    try {
      for await (const sdkMsg of this.query) {
        const event = interpretSdkMessage(sdkMsg);
        if (!event) continue;
        if (!sent && this.retryFresh && event.type === 'result' && (event as CliResultEvent).is_error) {
          held.push(event);
          continue;
        }
        for (const h of held.splice(0)) { tap.see(h); yield h; }
        if (event.type !== 'system' && event.type !== 'rate_limit_event') sent = true;
        tap.see(event);
        yield event;
      }
      if (!sent && this.retryFresh && held.some((h) => unresolved(String((h as CliResultEvent).result ?? '')))) {
        yield* this.again();
        return;
      }
      if (!sent && !held.length && this.respawn && !this.abortController.signal.aborted) {
        yield* this.afresh();
        return;
      }
      for (const h of held.splice(0)) { tap.see(h); yield h; }
    } catch (err: any) {
      if (!sent && this.retryFresh && unresolved(String(err?.message || err))) {
        yield* this.again();
        return;
      }
      // **미리 띄운 프로세스가 들고 있는 사이 죽었다**(2026-12-27) — 답을 하나도 안 냈으면 새로 띄워 그 말을 다시 준다.
      // 전에는 그 말씀이 「process exited with code 1」 오류로 끝났다(실물로 확인).
      if (!sent && !held.length && this.respawn && !this.abortController.signal.aborted && err?.name !== 'AbortError') {
        yield* this.afresh();
        return;
      }
      for (const h of held.splice(0)) { tap.see(h); yield h; }
      const isAbort = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      if (!isAbort) {
        this.logger.error('SDK query threw', err);
        errorCollector.add('SdkHandler', `SDK query 실패: ${err?.message || err}`);
      }
      const failed = {
        type: 'result',
        subtype: isAbort ? 'error_timeout' : 'error',
        session_id: '',
        total_cost_usd: 0,
        duration_ms: 0,
        permission_denials: [],
        is_error: true,
        result: isAbort ? 'aborted' : String(err?.message || err),
      } as CliResultEvent;
      tap.see(failed);
      yield failed;
    } finally {
      this.done = true;
    }
  }

  /** 이어 갈 지점 없이 다시 띄워 그 이벤트를 내보낸다 — 한 번만(`retryFresh` 를 비운다). */
  private async *again(): AsyncIterableIterator<CliEvent> {
    const make = this.retryFresh!;
    this.retryFresh = undefined;
    this.logger.warn('이어 갈 지점을 못 찾음 — 그 지점 없이 다시 띄웁니다');
    yield* this.restart(make);
  }

  /** 미리 띄운 프로세스가 죽어 있던 차례를 같은 옵션으로 새로 띄운다 — 한 번만(`respawn` 을 비운다). */
  private async *afresh(): AsyncIterableIterator<CliEvent> {
    const make = this.respawn!;
    this.respawn = undefined;
    this.logger.warn('미리 띄운 세션이 죽어 있음 — 새로 띄웁니다');
    yield* this.restart(make);
  }

  private async *restart(make: () => { q: Query; ac: AbortController }): AsyncIterableIterator<CliEvent> {
    try { this.abortController.abort(); } catch { /* 이미 끝났다 */ }
    const fresh = make();
    this.query = fresh.q;
    this.abortController = fresh.ac;
    this.done = false;
    yield* this[Symbol.asyncIterator]();
  }

  interrupt(): void {
    if (!this.done) this.abortController.abort();
  }

  kill(): void {
    this.interrupt();
  }

  get pid(): number | undefined {
    return undefined;
  }

  get isDone(): boolean {
    return this.done;
  }
}

// --- SdkHandler: mirrors CliHandler.runQuery interface --------------------

export interface SdkRunOptions {
  workingDirectory?: string;
  session?: ConversationSession;
  resumeSessionId?: string;
  continueLastSession?: boolean;
  model?: string;
  permissionMode?: 'default' | 'safe' | 'trust' | 'plan' | 'auto';
  allowedTools?: string[];
  appendSystemPrompt?: string;
  systemPrompt?: string;
  env?: Record<string, string>;
  maxBudgetUsd?: number;
  skipMcp?: boolean;
  noSessionPersistence?: boolean;
  tools?: string[];
  /** 이 차례에서 쓸 수 없는 도구 — 권한 방식(auto 포함)과 상관없이 막힌다. 메일 후보 차례의 웹 도구(2026-11-23) */
  disallowedTools?: string[];
  // SDK-specific extensions:
  canUseTool?: CanUseTool;
  /**
   * 사고 깊이. **사고를 조절하는 손잡이는 이것 하나다.**
   *
   * 지금 모델(Claude 5)은 적응형 사고 — 턴마다 얼마나 생각할지 모델이 스스로
   * 정하고, `effort` 가 그 깊이를 안내한다. 기본값은 `'high'`.
   *
   * SDK 의 `thinking: {type:'enabled', budgetTokens}` 는 쓰지 않는다. 타입 주석이
   * "older models" 라고 못박은 고정 예산 경로라, 넘기는 순간 적응형이 꺼져
   * **쉬운 턴에서 알아서 줄이는 성질까지 잃는다**(2026-08-05).
   */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * 설정을 **덧씌우는 층**(SDK 의 "flag settings"). 사용자·프로젝트·로컬 설정을
   * 지우지 않고 그 위에 얹히므로, 여기 몇 개만 넣어도 허용 목록은 그대로 산다.
   */
  settings?: Record<string, unknown>;
  /**
   * 설정을 **어디서 읽나**. 생략하면 `['user','project','local']` 셋 다 — 대화형
   * 세션의 기본값이다. `[]` 로 비우면 규칙 파일(CLAUDE.md)까지 안 읽으므로,
   * 프롬프트 하나로 끝나는 자동 세션은 여기서 들고 시작하는 값을 크게 줄인다.
   * **허용 규칙도 같이 사라진다** — `settings` 로 필요한 것만 직접 준다.
   */
  settingSources?: ('user' | 'project' | 'local')[];
  /** 작업 폴더 밖에 읽고 쓸 폴더 — CLI 의 `--add-dir` 와 같다. */
  additionalDirectories?: string[];
  /**
   * Skill catalog injected into the system prompt so the model can invoke the
   * `Skill` tool by name. SDK Options docs say "omitted = no SDK auto-config",
   * which in headless (`-p`) mode means user-level `~/.claude/skills/` are not
   * surfaced to the model unless this is explicit. Pass `'all'` to expose every
   * discovered skill or a list of skill names to scope.
   */
  skills?: 'all' | string[];
  /** 엔진 연습을 받는 차례인가 — 대화 차례는 `interactive`(생략하면 예약 일 · `engine-drill.ts`). */
  drillScope?: DrillScope;
  /**
   * 어느 돈으로 띄우나 — **생략하면 크레딧 장부의 물길대로**(2026-11-27 사용자 결정 「크레딧물꼬」 · 판단은 `credit-route.ts` 한 곳).
   * `'api'` 는 크레딧을 명시한 길(`claude-api` 칸 · 미리 띄운 세션과 엔진 연습을 안 쓰고 엔진 상태는 `claude-api`, 쓸 키가 없으면
   * 던진다), `'subscription'` 은 늘 구독(크레딧 오류 뒤 같은 차례를 다시 띄울 때).
   */
  billing?: Billing;
  /**
   * SDK 훅(봇 프로세스 안에서 도는 함수) — 지금은 세나 DM 의 내부 번호 점검 Stop 훅 하나(`internal-labels.ts`).
   * 늘 같은 객체를 넘겨야 미리 띄우기 지문이 안 흔들린다(함수는 지문에서 `null` 로 찍힌다).
   */
  hooks?: Record<string, unknown>;
}

export class SdkHandler {
  private logger = new Logger('SdkHandler');
  private mcpManager: McpManager;

  constructor(mcpManager: McpManager) {
    this.mcpManager = mcpManager;
  }

  /**
   * 미리 띄워 둔 세션 — **옵션이 한 글자도 안 다를 때만 쓴다.**
   *
   * 실측 (2026-08-29 · 시스템 프롬프트 140KB · opus-5 · effort low):
   *   매번 새로 8.3초 · 미리 이어만 둠 5.0초 · 이어 두고 한 마디로 데움 4.7초
   * **데우는 한 마디는 안 쓴다** — 92%를 이어 두는 것만으로 벌고, 그 한 마디가
   * 대화에 남으면 판단이 달라질 수 있다(정확도가 첫째다).
   *
   * ⛔ **08-29 저녁에 걷었다가 08-31 에 되살렸다.** 걷은 이유는 실물에서 한 번도
   * 안 쓰였기 때문이고, 원인은 **캡처 id 가 시스템 프롬프트와 `env` 양쪽에 박혀
   * 프로세스를 띄울 때 굳는 것**이었다. 08-31 에 그 id 를 파일로 넘기게 바꿔
   * (`WORK_ASSISTANT_CAPTURE_FILE`) 옵션이 차례마다 같아졌다.
   *
   * ⚠️ **배관을 안 고치고 되살리면 안전망이 깨진다** — 억지로 쓰면 앞 차례의
   * 캡처를 닫고 이번 것이 큐에 남는다(원문 유실을 막는 마지막 장치).
   */
  /**
   * **옵션 지문별 자리** (2026-10-01) — 전에는 자리가 하나라 옵션이 다른 호출(좁은 길)이
   * 오면 대화용으로 띄워 둔 것을 **버렸다**(8/31 이후 「못 씀」 25번 중 9번). 이제 지문마다
   * 따로 두고 다른 옵션의 호출은 남의 자리를 안 건드린다. 자리는 `MAX_WARM` 까지 —
   * 대화형 하나(커밋 약 830MB · MCP 서버 포함)와 좁은 길형 하나(약 460MB).
   */
  private warms = new Map<string, {
    key: string; q: Query; send: (t: string) => void;
    abortController: AbortController; bornAt: number; ttlMs: number;
    /** 이어 갈 세션 — 같은 세션의 옛 자리를 가려 버린다. 세션이 없으면 빈 글자. */
    sid: string;
    /** 주 대화의 자리 — 자리가 차도 다른 스레드에 안 밀린다(`keepWarm`). */
    main: boolean;
  }>();

  /**
   * 미리 띄운 것을 얼마나 들고 있나. 넘으면 버리고 새로 띄운다. **띄운 때부터 잰다 —
   * 다른 호출로 늘리지 않는다.** 10분 → 30분(2026-10-01): 다음 차례까지 간격 중앙이
   * 대화 30분 · 판 프롬프트 20분이라 10분은 대부분 놓쳤다(적중 25%). 60분은 더 얻는
   * 몫(12~13%p)보다 메모리를 오래 쥐는 값이 커서 안 골랐다(GPT 6.1 sol 검토와 같음).
   */
  static WARM_TTL_MS = 30 * 60_000;
  /**
   * 세나 대화(DM, 서랍) 차례 뒤에 띄운 것은 90분(2026-11-26) — 11/19~26 「띄워 둔 것 없음」 55건 중 30분 밖 36건이었고
   * 그중 20건이 90분 안이었다(60분이면 12건). 서랍 차례는 놓치면 띄우기 7.0초, 맞으면 1.4초. 메모리는 85% 문
   * (`WARM_MEMORY_HIGH_PCT`)이 그대로 걷는다 — 11/23 16:51 그 문이 다 버리고 내려갈 때까지 안 띄운 것을 기록으로 확인.
   * 측정 `P:/d/autonomy-lab/speed-20261124/warm_why.py`.
   */
  static CHAT_WARM_TTL_MS = 90 * 60_000;
  /** 동시에 들고 있는 미리 띄운 프로세스 수. 차면 가장 오래된 것을 버린다. */
  static MAX_WARM = 2;

  /** 메모리 문 — 감시기가 잰 커밋 비율을 넣는다(`observe`). */
  memoryGate = new WarmMemoryGate();
  /**
   * **메모리가 높은가** — 높으면 미리 띄우지 않는다. 기본은 메모리 문을 본다 — 감시기가
   * 없는 PC(시험 포함)에서는 아무도 안 채워 「안 높음」으로 그대로 돈다.
   */
  memoryHigh: () => boolean = () => this.memoryGate.high;
  /**
   * **띄우기 직전에 메모리를 한 번 잰다**(있으면). 커밋을 재는 것이 PowerShell 한 번이라
   * 주기로 자주 재지 않고 띄울 때만 잰다 — 띄우기는 차례가 끝난 뒤라 응답을 안 늦춘다.
   * 감시기의 정기 측정(3분)은 들고 있던 것을 버리는 쪽에 쓴다(`dropAllWarm`).
   */
  memorySample?: () => Promise<number | null>;

  /** 미리 띄운 것과 실제 호출을 맞대는 지문 — 옵션 + 띄울 때 읽은 파일들의 시각. */
  private keyOf(sdkOptions: any): string {
    return warmKey({ ...sdkOptions, __ctx: contextStamp(sdkOptions?.cwd) });
  }

  /**
   * `query` 를 한 겹 감싸 둔다 — **시험이 바꿔 끼우려고**.
   *
   * 미리 띄우기의 값은 「언제 재사용하나」라는 규칙에 있는데, 진짜 프로세스를
   * 띄워 재면 한 번에 몇 초씩 들고 구독 한도를 먹는다. 여기를 바꿔 끼우면
   * 규칙만 따로 잴 수 있다.
   */
  static queryFn: typeof query = query;

  /**
   * 다음 호출을 위해 하나 띄워 둔다. **방금 쓴 것과 같은 옵션으로** 부르면
   * 판에서 오는 말처럼 모양이 같은 것이 이어질 때 그대로 맞는다.
   *
   * ⚠️ **여기서 터져도 아무 일도 없어야 한다** — 이것은 빠르게 하는 장치이지
   * 반영의 일부가 아니다.
   */
  /**
   * `since` — 부른 차례가 자기 `runQuery` 직전에 읽은 `runCount`. 주면 그 뒤에 같은 세션의 다른 차례가 시작됐는지를
   * 본다(앞 차례를 끊고 들어온 차례, 앞 차례가 끝나기를 기다리던 차례가 이 차례의 뒤처리 중에 먼저 뜬 경우). 안 주면
   * 부탁받은 때부터 잰다.
   */
  prewarm(opts: SdkRunOptions, ttlMs: number = SdkHandler.WARM_TTL_MS, since?: number, main = false): void {
    // 크레딧을 명시한 칸(`claude-api`)은 미리 띄우지 않는다 — 폴백 차례는 드물어 맞을 일이 없다. 장부가 키를 준 보통 차례는
    // 미리 띄운다: 같은 `buildOptions` 를 지나 키가 지문(환경)에 들어가므로, 키가 바뀌거나 구독으로 돌면 그 자리는 안 맞고 새로 뜬다.
    if (opts.billing === 'api') { skipWarm('api', opts); return; }
    // 부탁받은 때의 차례 번호 — 메모리를 재는 동안 같은 세션의 다음 차례가 시작됐는지 가른다(`superseded`).
    const sid = opts.resumeSessionId ?? opts.session?.sessionId ?? '';
    // 차례 쪽이 자기 시작 직전 번호(`since`)를 주면 그것부터 — 이 차례 자신의 시작(since + 1)은 같은 세션이어도 안 센다.
    const askedAt = since === undefined ? this.runSeq : since + 1;
    // 메모리를 잴 수단이 있으면 재고 띄운다(비동기) · 없으면 곧바로(시험이 이 길이다).
    if (this.memorySample) {
      this.memorySample()
        .then((pct) => { if (pct !== null) this.memoryGate.observe(pct); })
        .catch(() => { /* 못 재면 마지막 판정을 그대로 쓴다 */ })
        .finally(() => this.prewarmNow(opts, ttlMs, sid, askedAt, main));
      return;
    }
    this.prewarmNow(opts, ttlMs, sid, askedAt, main);
  }

  /**
   * **주 대화의 자리를 늘 하나 둔다**(2026-12-27) — 몇 분마다 부른다(`SlackHandler.keepMainWarm`). 쓸 수 있는 자리가 있으면 아무것도
   * 안 한다. 차례 뒤에 띄운 것만으로는 90분이 지나거나 봇이 다시 뜨거나 날, 토큰, 규칙 파일이 바뀌면 다음 말씀이 새로 떴다
   * (12/01~26 주 대화의 사람 차례 243번 중 131번만 맞음). 메모리 문이 닫혔으면 안 띄운다 — 부를 때마다 까닭을 적으면 관찰 기록이
   * 그 줄로 차므로 여기서 먼저 보고 조용히 돌아간다.
   */
  keepWarm(opts: SdkRunOptions, ttlMs: number): void {
    if (this.memoryHigh()) return;
    const w = this.warms.get(this.keyOf(this.buildOptions('', opts).sdkOptions));
    if (w && SdkHandler.usable(w)) return;
    // `since` 를 안 넘긴다 — 부른 차례가 없어, 메모리를 재는 사이 시작된 첫 차례부터 접어야 한다
    this.prewarm(opts, ttlMs, undefined, true);
  }

  /** 아직 쓸 수 있는 자리인가 — 보관 시간 안이고, 띄운 날이 오늘(띄울 때의 오늘 날짜를 들고 있다). */
  private static usable(w: { bornAt: number; ttlMs: number }): boolean {
    return Date.now() - w.bornAt < w.ttlMs && sameLocalDay(w.bornAt, Date.now());
  }

  /**
   * 차례 번호 — `runQuery` 가 시작될 때마다 하나 올리고, 세션별 마지막 시작 번호를 들고 있다(2026-12-03).
   * 메모리를 재는 사이(PowerShell 한 번) 같은 세션의 다음 차례가 이미 시작됐으면, 지금 띄우는 것은 그 차례가 못 썼고
   * 그 차례가 끝나면 이어 갈 지점이 옮겨 가 영영 안 맞는다 — 띄우면 낡은 위치로 자리만 90분 차지한다.
   */
  private runSeq = 0;
  private sessionRuns = new Map<string, number>();
  /** 지금까지 시작한 차례 수 — 차례 쪽이 `runQuery` 직전에 읽어 `prewarm` 의 `since` 로 넘긴다. */
  get runCount(): number { return this.runSeq; }
  /** 세션별 기록은 이만큼만 — 오래된 것부터 버린다(봇이 며칠 떠 있어도 안 불어나게). */
  static SESSION_RUNS_KEEP = 200;

  private noteRun(sid: string): void {
    this.runSeq += 1;
    if (!sid) return;
    this.sessionRuns.delete(sid);
    this.sessionRuns.set(sid, this.runSeq);
    while (this.sessionRuns.size > SdkHandler.SESSION_RUNS_KEEP) {
      this.sessionRuns.delete(this.sessionRuns.keys().next().value as string);
    }
  }

  private prewarmNow(opts: SdkRunOptions, ttlMs: number, sid = '', askedAt = this.runSeq, main = false): void {
    try {
      // **부탁받은 뒤 같은 세션의 다음 차례가 시작됐으면 안 띄운다** — 위 `runSeq` 설명.
      if (sid && (this.sessionRuns.get(sid) ?? 0) > askedAt) {
        skipWarm('superseded', opts);
        return;
      }
      // **메모리가 높으면 안 띄우고 들고 있던 것도 버린다** — 빠르게 하는 장치가 감시기의
      // 종료 문턱(90%)을 앞당기면 안 된다. 미리 띄운 것은 다시 띄우면 그만인 것이다.
      if (this.memoryHigh()) {
        if (this.warms.size) this.dropAllWarm('메모리가 높음');
        skipWarm('memory', opts);
        return;
      }
      const built = this.buildOptions('', opts);
      const key = this.keyOf(built.sdkOptions);
      const have = this.warms.get(key);
      if (have && SdkHandler.usable(have)) return;
      if (have) this.dropWarm(key);
      // **같은 세션의 옛 자리는 버린다**(2026-12-27) — 이어 갈 지점, 토큰, 규칙 파일이 바뀌어 지문이 갈린 것이라 다시 맞을 일이 없는데
      // 자리를 차지해 다른 스레드의 자리를 밀어냈다.
      // 주 대화의 자리는 하나뿐이다 — 세션을 새로 시작하면(`-reset`) 옛 세션의 자리가 자정까지 남지 않게 함께 버린다.
      for (const [k, w] of [...this.warms]) if ((sid && w.sid === sid) || (main && w.main)) this.dropWarm(k);
      // 자리가 차면 가장 오래된 것을 버린다(Map 은 넣은 순서를 지킨다). 주 대화의 자리는 마지막에 버린다.
      while (this.warms.size >= SdkHandler.MAX_WARM) {
        const all = [...this.warms];
        this.dropWarm((all.find(([, w]) => !w.main) ?? all[0])[0]);
      }
      const input = pushableInput();
      const q = SdkHandler.queryFn({ prompt: input.stream, options: built.sdkOptions });
      const mine = {
        key, q, send: input.send,
        abortController: built.abortController, bornAt: Date.now(), ttlMs, sid, main,
      };
      this.warms.set(key, mine);
      // ⚠️ **안 쓰이면 스스로 죽는다.** 다음 호출이 와야 낡은 것을 버린다면,
      // 조용한 밤에는 프로세스 하나(커밋 수백 MB)가 아침까지 앉아 있는다.
      setTimeout(() => { if (this.warms.get(key) === mine) this.dropWarm(key); },
        ttlMs).unref?.();
      this.logger.info('세션을 미리 띄워 둠', { slots: this.warms.size, ttlMin: Math.round(ttlMs / 60_000) });
    } catch (err) {
      this.logger.error('미리 띄우기 실패 (평소대로 돕니다)', err);
      skipWarm('error', opts);
    }
  }

  /** 들고 있던 것 하나를 버린다 — 낡았거나 자리가 찼을 때. */
  private dropWarm(key: string): void {
    const w = this.warms.get(key);
    this.warms.delete(key);
    if (!w) return;
    try { w.abortController.abort(); } catch { /* 이미 죽었다 */ }
  }

  /** 들고 있던 것을 다 버린다 — 메모리가 높을 때(감시기가 부른다). */
  dropAllWarm(why: string): void {
    if (!this.warms.size) return;
    const n = this.warms.size;
    for (const key of [...this.warms.keys()]) this.dropWarm(key);
    this.logger.info('미리 띄운 것을 다 버림', { why, n });
  }

  /** 지금 들고 있는 자리 수 — 시험과 로그가 본다. */
  get warmCount(): number { return this.warms.size; }

  runQuery(prompt: string, opts: SdkRunOptions): SdkProcess {
    // 차례가 시작됐다는 표시 — 메모리를 재며 기다리던 미리 띄우기가 이 세션이면 접는다(`prewarmNow`)
    this.noteRun(opts.resumeSessionId ?? opts.session?.sessionId ?? '');
    // 크레딧으로 띄운 흐름 — 쓴 금액 · 크레딧 오류는 `credit-route.ts` 가 본다. 보통 길은 내보내기 전의 크레딧 오류를 구독으로 한 번 다시
    // 엔진 상태 열쇠 — 장부가 키를 준 보통 차례는 `claude-api`, 구독이면 `claude`. 11/27 물길 `all` 뒤로 보통 차례가 크레딧으로
    // 돌면서도 `claude`(구독) 칸에 「됐다」를 적어, 구독이 카드 한도로 멈춘 11/30 에도 그 칸이 12:25 성공으로 남았다
    // (work-assistant ic-20261130-3). 크레딧 오류로 구독으로 다시 뜨면 그때부터 `claude`.
    let engine: Engine = 'claude';
    const credited = (q: Query, b: { sdkOptions: any; abortController: AbortController; credit: CreditPick | null }): Query => {
      engine = b.credit ? 'claude-api' : 'claude';
      return creditStream(q, b.credit, {
        signal: b.abortController.signal, resumed: !!(b.sdkOptions.resume || b.sdkOptions.continue), caller: callerOf(opts),
        retry: opts.billing === 'api' ? undefined : () => {
          const s = this.buildOptions(prompt, { ...opts, billing: 'subscription' });
          engine = 'claude';
          return { q: SdkHandler.queryFn({ prompt, options: s.sdkOptions }), ac: s.abortController };
        },
      }) as Query;
    };
    if (opts.billing === 'api') {
      const built = this.buildOptions(prompt, opts);
      return new SdkProcess(credited(SdkHandler.queryFn({ prompt, options: built.sdkOptions }), built), built.abortController, 'claude-api');
    }
    // 엔진 연습(`engine-drill.ts`) — 막힌 모양을 재생한다. 처음부터 막힌 갈래는 진짜를 안 띄우고,
    // `usage-after-tool` 은 진짜 차례(미리 띄운 것 포함)를 첫 도구 결과까지 돌린 뒤 꼬리를 끼운다.
    const drill = claudeDrill(opts.drillScope);
    const sid = opts.resumeSessionId ?? opts.session?.sessionId ?? '';
    if (drill === 'usage' || drill === 'overload' || drill === 'subscription') {
      const ac = new AbortController();
      return new SdkProcess(drillQuery(claudeDrillEvents(drill, sid), ac.signal) as unknown as Query, ac);
    }
    const built = this.buildOptions(prompt, opts);
    // 이어 갈 지점을 못 찾으면 그 지점 없이 다시 띄우는 길(`SdkProcess.again`) — 지점을 준 차례에만
    const retry = built.sdkOptions.resumeSessionAt ? () => {
      const b = this.buildOptions(prompt, { ...opts, session: { ...opts.session!, lastAssistantUuid: undefined } });
      return { q: credited(SdkHandler.queryFn({ prompt, options: b.sdkOptions }), b), ac: b.abortController };
    } : undefined;
    const respawn = () => {
      const b = this.buildOptions(prompt, opts);
      return { q: credited(SdkHandler.queryFn({ prompt, options: b.sdkOptions }), b), ac: b.abortController };
    };
    const wrap = (q: Query, ac: AbortController, warm = false): SdkProcess => (drill === 'usage-after-tool'
      ? new SdkProcess(afterFirstToolResult(q, () => ac.abort(), () => limitTail(sid)) as unknown as Query, ac)
      : new SdkProcess(q, ac, 'claude', retry, () => engine, warm ? respawn : undefined));
    const key = this.keyOf(built.sdkOptions);

    // **미리 띄운 것이 맞으면 그것을 쓴다.** 지문이 같은 자리만 본다 — 남의 옵션으로 뜬
    // 세션에 이 대화를 밀어 넣으면 조용히 다른 규칙으로 답한다.
    // **맞았나 · 왜 안 맞았나를 관찰 기록에 남긴다** (2026-10-02) — 로그 한 줄로는 하루에 몇 번
    // 맞았는지를 못 센다. 미리 띄우기가 있는 두 길(좁은 길 · 대화 세션)만 적는다 — 분석 세션까지
    // 「없음」으로 적으면 맞힌 비율이 저절로 낮아 보인다. 값은 안 싣고 칸 이름만(`warmDiff`).
    const mode = warmModeOf(opts);
    const w = this.warms.get(key);
    if (w) {
      // 날짜가 바뀌었으면 안 쓴다 — 띄울 때의 오늘 날짜를 들고 있어, 자정을 넘긴 차례가 어제로 답한다(90분 보관 재검토 2026-11-26)
      if (SdkHandler.usable(w)) {
        this.warms.delete(key);
        this.logger.info('미리 띄운 세션을 씀', { agedMs: Date.now() - w.bornAt });
        if (mode) recordEvent('prewarm', { hit: true, mode, aged_s: Math.round((Date.now() - w.bornAt) / 1000) });
        w.send(prompt);
        return wrap(credited(w.q, { ...built, abortController: w.abortController }), w.abortController, true);
      }
      this.logger.info('미리 띄운 것을 못 씀 — 새로 띄웁니다', { reason: '낡음' });
      if (mode) recordEvent('prewarm', { hit: false, mode, why: 'stale' });
      this.dropWarm(key);
    } else if (this.warms.size) {
      // **다른 옵션의 자리는 그대로 둔다** — 버리면 그 자리의 다음 차례가 새로 뜬다.
      // ⚠️ **왜 안 맞았는지 같이 남긴다** — 08-29 에 이 줄이 「옵션이 다름」만 말해서,
      // 원인을 짚으려고 탐침을 따로 짜야 했다. 가장 최근 자리와 견준다.
      const last = [...this.warms.values()].pop()!;
      const diff = warmDiff(last.key, key);
      this.logger.info('미리 띄운 것과 옵션이 다름 — 그대로 두고 새로 띄웁니다',
        { reason: '옵션이 다름', diff });
      if (mode) recordEvent('prewarm', { hit: false, mode, why: 'diff', diff });
    } else if (mode) {
      recordEvent('prewarm', { hit: false, mode, why: 'none' });
    }

    const q = SdkHandler.queryFn({ prompt, options: built.sdkOptions });
    return wrap(credited(q, built), built.abortController);
  }

  private buildOptions(prompt: string, opts: SdkRunOptions):
      { sdkOptions: any; abortController: AbortController; credit: CreditPick | null } {
    const abortController = new AbortController();

    // 'default' would prompt the user for risky tool calls, but background
    // analyses cannot answer prompts and the call hangs/denies. 'dontAsk' uses
    // pre-approved permission patterns from settings (via settingSources) and
    // silently denies anything else — matches CLI --print behavior with settings.local.json.
    const sdkPermissionMode: SdkPermissionMode =
      opts.permissionMode === 'trust' ? 'bypassPermissions' :
      opts.permissionMode === 'plan'  ? 'plan' :
      // 'auto' = 읽기 전용은 분류기가 통과시키고 나머지는 설정의 허용 목록이
      // 정한다. 대화형 슬랙 세션의 기본값 — 'dontAsk' 는 허용 목록에 없는
      // 것을 조용히 거부해서, 업무 등록·수정 같은 정상 작업이 말없이 안 된다.
      opts.permissionMode === 'auto'  ? 'auto' :
                                         'dontAsk';

    const sdkOptions: any = {
      permissionMode: sdkPermissionMode,
      // 'project' alone misses .claude/settings.local.json where operator-only
      // permissions live (e.g. Bash(python:*) for analysis scripts). CLI auto-merges
      // all three; SDK requires explicit listing. Precedence: user < project < local.
      settingSources: ['user', 'project', 'local'],
      // CLI persists sessions by default; opt out only when caller asks. Previously
      // hardcoded to false, so the interface field was a lie and analysis sessions
      // never showed up in ~/.claude/projects/ when run via SDK.
      persistSession: !opts.noSessionPersistence,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      // Interactive Slack chat shows "Using <tool>" status by listening to
      // content_block_start stream events. SDKPartialAssistantMessage carries
      // these; assistant-scheduler/calendar paths just ignore unrecognised
      // events, so flipping this on is safe across all callers.
      includePartialMessages: true,
      // 프롬프트 속 `@경로` 펼침·슬래시 명령을 끈다 — 메일 본문 같은 남의 글이 들어오는데, 끄지 않으면
      // 글 속 `@C:/…` 가 그 파일 내용을 모델에 붙인다(도구를 꺼도 붙는다 · 실측 2026-09-29). 슬랙 대화에서
      // `@파일` 을 쓰는 일은 없다(사용자 · 기록된 프롬프트 3,162건 중 `/`·`@경로` 로 기대는 것 0).
      // 설명서는 첫 턴 스킬 목록·CLAUDE.md 도 빠질 수 있다고 하나, 이 설정으로 재 보니 셋 다 보였다.
      verbatimPrompts: true,
      abortController,
    };
    const exe = resolveClaudeExecutable();
    if (exe) sdkOptions.pathToClaudeCodeExecutable = exe;

    if (sdkPermissionMode === 'bypassPermissions') {
      sdkOptions.allowDangerouslySkipPermissions = true;
    }

    if (opts.model) sdkOptions.model = opts.model;
    if (opts.maxBudgetUsd && opts.maxBudgetUsd > 0) sdkOptions.maxBudgetUsd = opts.maxBudgetUsd;
    if (opts.workingDirectory) sdkOptions.cwd = opts.workingDirectory;
    // SDK destructures Options as `env: H = {...process.env}` — passing opts.env REPLACES
    // process.env entirely, dropping PATH/HOME/TZ/USERPROFILE etc. Merge instead so the
    // subprocess keeps standard env and only opts.env overrides on top.
    // **`opts.env` 가 없어도 늘 넘긴다** — 안 넘기면 SDK 가 `process.env` 를 그대로 써서
    // PC 에 남은 API 키가 세션으로 샌다(`child-env.ts`).
    // **구독이냐 크레딧이냐는 장부가 정한다**(`credit-route.ts` · 2026-11-27) — 키를 주면 그 키, 아니면 구독(API 키를 뺌).
    // 미리 띄운 세션도 이 길을 지나므로 키가 바뀌면 지문이 달라져 그 자리는 안 맞는다.
    const route = creditEnv({ ...process.env, ...opts.env }, opts.billing);
    sdkOptions.env = route.env;
    // 세나는 Claude 자동 메모리를 안 쓴다(11/11 실장님) — 업무 비서 폴더에서 도는 세션만. 미리 띄운 세션도 이 길을 지나 같은 값이다
    sdkOptions.env = withoutAutoMemory(sdkOptions.env, opts.workingDirectory, config.workAssistant.root || undefined);
    if (opts.canUseTool) sdkOptions.canUseTool = opts.canUseTool;

    if (opts.effort) sdkOptions.effort = opts.effort;
    if (opts.settings) sdkOptions.settings = opts.settings;
    // 설정을 어디서 읽나. **이 목록이 곧 CLAUDE.md 를 읽느냐다** — 규칙 파일은
    // 설정과 같은 출처를 따라오므로, 두 CLAUDE.md 가 6.8만 자(한글이라 토큰은 그
    // 이상)인 이 PC 에서는 세션 하나가 들고 시작하는 값이 여기서 갈린다. 대신
    // 허용 규칙도 같이 사라지니 `settings` 로 필요한 만큼만 직접 준다.
    if (opts.settingSources) sdkOptions.settingSources = opts.settingSources;
    if (opts.additionalDirectories?.length) sdkOptions.additionalDirectories = opts.additionalDirectories;
    // 비서 규칙(`prompts/secretary/CLAUDE.md`)은 업무 비서 폴더에서 프로젝트 설정을 읽는 세션에만 추가 폴더로 싣는다(12/09 지시문분리).
    // 프로젝트 설정을 안 읽는 세션(`settingSources: []` — 좁은 길, 요약, 브리핑)은 루트 CLAUDE.md 도 안 읽으므로 그대로 둔다.
    // 미리 띄운 세션도 이 길을 지나 같은 값이다(지문은 `contextStamp` 가 비서 파일까지 본다).
    const secDir = secretaryDir(opts.workingDirectory, config.workAssistant.root || undefined);
    if (secDir && (sdkOptions.settingSources ?? []).includes('project')) {
      sdkOptions.additionalDirectories = [...(sdkOptions.additionalDirectories ?? []), secDir];
      sdkOptions.env = { ...sdkOptions.env, CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' };
    }

    if (opts.skills !== undefined) sdkOptions.skills = opts.skills;
    if (opts.hooks) sdkOptions.hooks = opts.hooks;

    // System prompt: replace > append (matches cli-handler precedence)
    // Top-level `appendSystemPrompt` is NOT a public SDK option — silently dropped.
    // The public surface is systemPrompt: { type:'preset', preset:'claude_code', append }.
    if (opts.systemPrompt) {
      sdkOptions.systemPrompt = opts.systemPrompt;
    } else if (opts.appendSystemPrompt) {
      sdkOptions.systemPrompt = {
        type: 'preset',
        preset: 'claude_code',
        append: opts.appendSystemPrompt,
      };
    }

    // SDK separates two concepts that the CLI bridges through one variadic flag:
    //   - `tools`: base set of built-in tools the model can see at all. [] disables all.
    //   - `allowedTools`: tools auto-approved without a permission prompt.
    // Previously opts.tools was misrouted into allowedTools, so `tools: []` (calendar
    // judgment) only worked because dontAsk mode silently denied unlisted tools, not
    // because tools were actually unavailable. Route each option to its real target.
    // CLI accepts permission patterns ('Bash(python:*)'); SDK expects bare names.
    if (opts.disallowedTools?.length) sdkOptions.disallowedTools = opts.disallowedTools.map(toBaseToolName);
    if (opts.tools !== undefined) {
      sdkOptions.tools = opts.tools.length === 0 ? [] : opts.tools.map(toBaseToolName);
    }

    let resolvedAllowedTools: string[] | undefined;
    if (opts.allowedTools && opts.allowedTools.length > 0 && sdkPermissionMode !== 'bypassPermissions') {
      resolvedAllowedTools = Array.from(new Set(opts.allowedTools.map(toBaseToolName)));
    }

    // MCP
    if (opts.skipMcp) {
      // Omitting mcpServers does not exclude user/project MCP configurations.
      sdkOptions.strictMcpConfig = true;
      // MCP 를 안 띄우는 세션의 허락 목록에 MCP 도구가 있으면 없는 도구다 — 아침 브리핑이 「대신 쓸 달력 도구」를 이렇게
      // 적어 둬, 정작 쓸 날에 모델이 「도구가 이 세션에 없어」를 실장 DM 에 적었다(2026-12-16 ic-20261216-5).
      const absent = resolvedAllowedTools?.filter((t) => t.startsWith('mcp__')) ?? [];
      if (absent.length) {
        this.logger.warn('MCP 를 안 띄우는 세션에 MCP 도구가 적혀 있어 뺐습니다', { tools: absent });
        resolvedAllowedTools = resolvedAllowedTools!.filter((t) => !t.startsWith('mcp__'));
      }
    } else {
      const mcpServers = this.mcpManager.getServerConfiguration();
      if (mcpServers && Object.keys(mcpServers).length > 0) {
        sdkOptions.mcpServers = mcpServers;
        if (!resolvedAllowedTools) {
          const defaultMcpTools = this.mcpManager.getDefaultAllowedTools();
          if (defaultMcpTools.length > 0) resolvedAllowedTools = defaultMcpTools;
        }
      }
    }

    if (resolvedAllowedTools) sdkOptions.allowedTools = resolvedAllowedTools;

    // Resume
    if (opts.resumeSessionId) {
      sdkOptions.resume = opts.resumeSessionId;
    } else if (opts.continueLastSession) {
      sdkOptions.continue = true;
    } else if (opts.session?.sessionId) {
      sdkOptions.resume = opts.session.sessionId;
      if (opts.session.lastAssistantUuid) {
        sdkOptions.resumeSessionAt = opts.session.lastAssistantUuid;
      }
    }

    // 말이 없는 것은 미리 띄우기 — 몇 분마다 지문만 짓는 길(`keepWarm`)까지 적으면 로그가 그 줄로 찬다
    if (prompt) this.logger.info('Building SDK query', {
      prompt: prompt.substring(0, 200) + (prompt.length > 200 ? '...' : ''),
      permissionMode: sdkPermissionMode,
      resumeSessionId: opts.resumeSessionId,
      continueLastSession: opts.continueLastSession,
      sessionId: opts.session?.sessionId,
      model: opts.model,
      allowedToolsCount: resolvedAllowedTools?.length,
      cwd: opts.workingDirectory,
      effort: sdkOptions.effort,
    });

    return { sdkOptions, abortController, credit: route.credit };
  }
}


/**
 * 프롬프트를 나중에 밀어 넣을 수 있는 입력 흐름.
 *
 * `query()` 는 만들자마자 프로세스를 띄운다(읽기를 시작하지 않아도 뜬다). 그래서
 * 프롬프트를 흐름으로 주면 **띄워 놓고 나중에 말을 넣을 수 있다** — 미리 띄우기가
 * 서는 자리다.
 */
export function pushableInput(): { stream: AsyncIterable<any>; send: (t: string) => void } {
  const queue: any[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const stream = (async function* () {
    for (;;) {
      if (queue.length) { yield queue.shift(); continue; }
      if (closed) return;
      await new Promise<void>((r) => { wake = r; });
    }
  })();
  return {
    stream,
    send(t: string) {
      queue.push({
        type: 'user',
        message: { role: 'user', content: t },
        parent_tool_use_id: null,
        session_id: '',
      });
      closed = true;
      const w = wake; wake = null; w?.();
    },
  };
}

/** 두 시각(ms)이 이 PC 의 같은 날인가 — 미리 띄운 세션이 들고 있는 오늘 날짜가 아직 맞는지 본다. */
export function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/**
 * 옵션 지문. **다르면 미리 띄운 것을 안 쓴다.**
 *
 * 함수와 중단기는 뺀다 — 값이 없어 견줄 수 없고, 견줄 필요도 없다(모양이 같으면
 * 같은 자리에서 만들어진 것이다).
 */
export function warmKey(sdkOptions: any): string {
  return JSON.stringify(sdkOptions, (k, v) =>
    (k === 'abortController' || typeof v === 'function' ? undefined : v));
}

/**
 * **미리 띄운 프로세스가 띄울 때 읽은 것** — 규칙 파일(`CLAUDE.md`) · 설정 · 실행 파일의
 * 수정 시각. 지문에 같이 넣어, 그 사이 바뀌었으면 옛 규칙으로 답하는 것을 안 쓴다
 * (2026-10-01 · GPT 6.1 sol 검토). 내용 대신 시각만 본다 — 지문을 만들 때마다 읽는다.
 * MCP 설정은 내용째 옵션(`mcpServers`)에 이미 들어 있다.
 *
 * **`AGENTS.md` 도 본다**(2026-10-02) — 다른 사람과 쓰는 저장소는 규칙 본문을 `AGENTS.md` 에 두고
 * `CLAUDE.md` 는 그것을 불러오는 한 줄(`@AGENTS.md`)만 둔다. 그러면 규칙을 고쳐도 `CLAUDE.md` 의
 * 시각은 그대로라, 이것을 안 보면 미리 띄운 프로세스가 옛 규칙으로 답한다.
 */
export function contextStamp(cwd?: string): Record<string, string> {
  const home = os.homedir();
  const files: Array<[string, string | undefined]> = [
    ['CLAUDE.md', cwd && path.join(cwd, 'CLAUDE.md')],
    ['AGENTS.md', cwd && path.join(cwd, 'AGENTS.md')],
    ['project settings.json', cwd && path.join(cwd, '.claude', 'settings.json')],
    ['project settings.local.json', cwd && path.join(cwd, '.claude', 'settings.local.json')],
    // 비서 규칙(12/09 지시문분리) — 업무 비서 폴더에서만 있는 파일, 다른 폴더는 없는 파일이라 지문이 늘 같다
    ['secretary CLAUDE.md', cwd && path.join(cwd, SECRETARY_REL, 'CLAUDE.md')],
    ['user CLAUDE.md', path.join(home, '.claude', 'CLAUDE.md')],
    ['user settings.json', path.join(home, '.claude', 'settings.json')],
    ['claude', resolveClaudeExecutable()],
  ];
  const out: Record<string, string> = {};
  for (const [name, f] of files) {
    if (!f) continue;
    // **사용자 설정은 시각이 아니라 내용으로 본다**(2026-11-03) — 스피너 문구 훅(`spinner-pick-next.py`)이
    // 어느 세션이든 말을 보낼 때마다 이 파일을 다시 써서, 시각으로 보면 미리 띄운 것이 거의 늘 「다름」이었다
    // (11월 실패 25번 중 13번이 이 칸만 달랐다). 스피너 문구는 SDK 세션에 아무 영향이 없으므로 빼고 견준다.
    out[name] = name === 'user settings.json' ? settingsDigest(f) : mtimeOf(f);
  }
  return out;
}

function mtimeOf(f: string): string {
  try { return String(Math.round(statSync(f).mtimeMs)); } catch { return '0'; }
}

/**
 * 화면 표시만 바꾸는 칸 — 세션 동작에 영향이 없어 견주지 않는다. 스피너 훅 둘이 어느 세션이든 말을 보낼 때마다 다시 쓴다
 * (`spinner-pick-next.py` → spinnerVerbs, `spinner-tips-rotate.py` → spinnerTipsOverride). 2026-11-24 — 뒤 칸을 빼먹어
 * 11/19~24 미리 띄운 세션 38번이 「옵션이 다름(user settings.json)」으로 버려졌다(찬 띄우기 중앙 8.2초).
 */
export const DISPLAY_ONLY_SETTINGS = ['spinnerVerbs', 'spinnerTipsOverride'];

/** 사용자 설정 내용의 지문 — 화면 표시 칸(`DISPLAY_ONLY_SETTINGS`)은 뺀다. 못 읽으면 수정 시각으로 돌아간다. */
export function settingsDigest(f: string): string {
  try {
    const value = JSON.parse(readFileSync(f, 'utf-8'));
    if (value && typeof value === 'object') for (const k of DISPLAY_ONLY_SETTINGS) delete value[k];
    return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
  } catch {
    return mtimeOf(f);
  }
}

/** 시스템 커밋이 이만큼이면 미리 띄우지 않고 들고 있던 것도 버린다. */
export const WARM_MEMORY_HIGH_PCT = 85;
/** 다시 띄우는 것은 이 아래가 **두 번 잇달아** 잡힌 뒤 — 경계에서 띄웠다 버렸다를 막는다. */
export const WARM_MEMORY_RESUME_PCT = 80;

/** 메모리 문 — 85% 에서 닫고 80% 이하 두 번에 연다(이력 현상). */
export class WarmMemoryGate {
  high = false;
  private lowStreak = 0;
  observe(pct: number): boolean {
    if (pct >= WARM_MEMORY_HIGH_PCT) { this.high = true; this.lowStreak = 0; }
    else if (pct <= WARM_MEMORY_RESUME_PCT) {
      this.lowStreak += 1;
      if (this.lowStreak >= 2) this.high = false;
    } else this.lowStreak = 0;
    return this.high;
  }
}

/** 미리 띄우기가 있는 두 길 — 좁은 길(`narrow`)과 세나 대화(`chat`). 그 밖은 빈 글자(관찰 기록에 안 적음). */
export function warmModeOf(opts: SdkRunOptions): '' | 'narrow' | 'chat' {
  return opts.env?.ASSISTANT_MODE === 'narrow' ? 'narrow'
    : opts.env?.WORK_ASSISTANT_CAPTURE_FILE ? 'chat' : '';
}

/**
 * **미리 띄우기를 생략한 까닭을 관찰 기록에 남긴다**(2026-12-03) — 전에는 메모리 문이 닫혀 안 띄운 것이 기록에
 * 없어서, 다음 차례의 「자리 없음(none)」이 왜 났는지 못 갈랐다. 까닭은 짧은 영문 낱말 하나(값과 프롬프트는 안 실음).
 * 문턱은 안 바꾼다 — 세기만 한다.
 */
export function skipWarm(why: string, opts?: SdkRunOptions): void {
  const mode = opts ? warmModeOf(opts) : '';
  recordEvent('prewarm_skip', mode ? { why, mode } : { why });
}

/**
 * 차례가 끝난 뒤 미리 띄울 옵션 — **그 차례에만 붙은 도구 제한(`disallowedTools`)을 뺀다**(2026-12-03).
 * 메일 후보 차례(`noWeb`)만 웹 도구를 막는데, 그 옵션 그대로 띄우면 다음 DM, 서랍 차례와 지문이 늘 갈려
 * 메일 차례 뒤의 대화 차례가 매번 새로 떴다. 세션 위치(`session` 객체)를 비롯한 나머지 칸은 같은 값 그대로다.
 * 미리 띄운 세션은 지문이 실제 차례와 같을 때만 쓰이므로, 웹을 막아야 하는 메일 차례가 이 자리를 받는 일은 없다
 * (`check-prewarm` 25). 제한이 없으면 받은 객체를 그대로 돌려준다.
 */
export function warmOptsAfter(opts: SdkRunOptions): SdkRunOptions {
  if (!opts.disallowedTools) return opts;
  const { disallowedTools: _limitOfThisTurn, ...rest } = opts;
  return rest;
}

/**
 * 두 지문이 **어느 칸에서** 갈렸나. 로그 한 줄에 담을 만큼만 낸다.
 *
 * ⚠️ **값을 안 찍는다** — 지문에는 OAuth 토큰과 시스템 프롬프트가 들어 있다.
 * 칸 이름만으로도 원인을 짚기에 충분하다(08-29 에 필요했던 것이 그것이다).
 */
export function warmDiff(a: string, b: string): string {
  let x: any, y: any;
  try { x = JSON.parse(a); y = JSON.parse(b); } catch { return '읽을 수 없음'; }
  const keys = [...new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})])];
  const off = keys.filter((k) => JSON.stringify(x?.[k]) !== JSON.stringify(y?.[k]));
  // 띄울 때 읽은 파일이 달랐으면 **어느 파일인지** 이름을 붙인다(2026-11-03) — 「__ctx」만으로는 원인을 못 짚었다
  const named = off.map((k) => {
    const a = x?.[k], c = y?.[k];
    if (k !== '__ctx' || !a || !c || typeof a !== 'object' || typeof c !== 'object') return k;
    const files = [...new Set([...Object.keys(a), ...Object.keys(c)])].filter((f) => a[f] !== c[f]);
    return files.length ? `__ctx(${files.join('|')})` : k;
  });
  return named.length ? named.join(',') : '(같은데 안 맞음)';
}
