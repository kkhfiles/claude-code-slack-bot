import { exec, execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { Logger } from './logger';
import { caught, every, type Task } from './recurring';
import { errorCollector } from './error-collector';
import { t, Locale } from './messages';
import { pythonCommand } from './python-command';
import {
  Analysis, MemOption, MemSnapshot, analysisText, optionButtons, optionsInstructions, snapshotDigest, snapshotHeadline,
  vetOptions,
} from './memory-analysis';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/** Process info from OS query */
interface ProcessInfo {
  pid: number;
  name: string;
  commitMB: number;
  /** 프로세스 인스턴스 식별자. PID 는 재사용되므로 이것과 짝지어야 같은 놈인지 안다.
   *
   *  **문자열이다.** ticks 는 19자리라 JS 의 안전 정수 범위(2^53)를 넘어, 숫자로 받으면
   *  값이 뭉개져 원래 값과 다시 비교했을 때 늘 어긋난다 — 그러면 감시기가 겉보기엔
   *  멀쩡한데 아무것도 못 죽인다(실측으로 잡았다).
   *  빈 문자열·'0' = 읽지 못함(권한). 확인 못 한 것은 죽이지 않는다. */
  startTicks: string;
}

/** Pending kill confirmation state */
interface PendingKill {
  pid: number;
  name: string;
  commitMB: number;
  startTicks: string;
  messageTs: string;
  timer: ReturnType<typeof setTimeout>;
}

/** System commit memory status */
export interface CommitStatus {
  committedMB: number;
  limitMB: number;
  usagePct: number;
}

/** Callback types */
type SendMessageFn = (text: string, blocks?: any[]) => Promise<string>;
type UpdateMessageFn = (ts: string, text: string, blocks?: any[]) => Promise<void>;
type OnProcessKilledFn = (pid: number, name: string) => void;

/**
 * 알림에 붙는 조치 버튼. **한 번 눌러 되돌릴 수 있는 것만** 버튼으로 낸다.
 *
 * 없는 것에 이유가 있다 — 핸들 누수(`winhealth-handles`)는 2026-08-28 사건에서
 * 누수 주체가 사내 네트워크 접근 제어 서비스였고 표준 사용자에게 중지 권한이
 * 없었다. 버튼으로 끊으면 네트워크가 잠깐 끊기므로 사람이 절차를 보고 판단한다.
 * 메모리 고갈 이벤트도 이미 일어난 일의 기록이라 되돌릴 대상이 아니다.
 *
 * **가동 일수에는 알림 자체가 없다**(2026-08-28 폐기). 오래 켜 둔 것은 고장이 아니라
 * 상관 지표라, 실제로 나빠진 것이 없는데도 재부팅할 때까지 계속 뜨는 경고가 됐다.
 * 재시작 버튼은 재시작이 실제로 고치는 항목(커밋 압박)에만 남긴다.
 *
 * 재시작은 두 단계다. 슬랙 버튼은 휴대폰에서 잘못 눌리고, 그 한 번이 저장 안 한
 * 작업을 날린다. 예약 뒤에도 지연 시간 안에는 취소 버튼이 남는다.
 */
const HEALTH_FIX_BUTTONS: Record<string, Array<{
  label: string; actionId: string; style?: 'primary' | 'danger';
}>> = {
  'winhealth-explorer': [
    { label: '🧹 유령 Explorer 정리', actionId: 'health_fix_explorer', style: 'primary' },
  ],
  'winhealth-watchers': [
    { label: '🧹 오래된 감시 프로세스 정리', actionId: 'health_fix_watchers', style: 'primary' },
  ],
  'winhealth-commit': [
    { label: '🧹 유령 Explorer 정리', actionId: 'health_fix_explorer', style: 'primary' },
    { label: '🧹 감시 프로세스 정리', actionId: 'health_fix_watchers' },
    { label: '🔄 재시작 예약', actionId: 'health_reboot_ask', style: 'danger' },
  ],
};

// System processes that must never be killed
const PROTECTED_PROCESSES = new Set([
  'system', 'idle', 'smss', 'csrss', 'wininit', 'winlogon',
  'lsass', 'services', 'svchost', 'dwm', 'fontdrvhost',
  'sihost', 'ctfmon', 'conhost', 'wudfhost', 'taskhostw',
  'runtimebroker', 'searchhost', 'startmenuexperiencehost',
  'textinputhost', 'shellexperiencehost', 'memory compression',
  'registry', 'secure system', 'ntoskrnl',
]);

// ── 종료 대상 판정 (2026-09-29) ────────────────────────────────────────
//
// **목적은 이 PC 에서 상시 도는 작업이 메모리 고갈로 넘어지지 않게 하는 것이다.** 감시기가 그
// 작업을 직접 죽이는 것도 같은 사고다. 4~9월 실측으로 두 경로가 갈렸다.
//   - 실제 가상 메모리 부족(윈도 이벤트 2004) 22일 중 19일은 한 프로세스가 혼자 8~65GB 로
//     부푼 폭주였다 — 프로세스 기준(7GB)이 그 대부분을 먼저 잡았다.
//   - 시스템 90% 는 5/20 이후 33번 울렸는데 실제 부족과 겹친 것은 4번이다. 나머지는 자정 ·
//     정오 동기화의 봉우리였고, 「가장 큰 것」으로 고른 대상은 대개 그 동기화의 python 이었다
//     (sync-v2 커밋 데몬을 겨눈 것만 6번 · 그중 4번이 반영 미완으로 끝났다).
// 그래서 — 폭주는 빨리 끊고, 상시 작업은 폭주가 아닌 한 끊지 않고(계보로 판정 · 기계),
// 그 사이 애매한 판단은 AI 검토(Opus · medium)에 맡긴다.

export type Role = 'host' | 'stanley' | 'pipeline' | 'interactive';
export type Path = 'runaway' | 'system';

/**
 * 대화형 터미널 계보(터미널과 그 안의 세션) — 사용자가 일하는 곳이라 폭주해도 **심각할 때만** 끊는다
 * (2026-09-29 사용자 결정 「터미널 폭주는 좀 더 봐주고 심각해지면 죽인다」).
 * 심각 = 커밋 97% 이상 또는 그 프로세스 하나가 16GB 이상. 근거 — 9/2 터미널 11.2GB · 최고 95.4% 는
 * 실제 부족 없이 지나갔고(사용자가 제외함) · 실제 부족은 커밋 100% 근처에서 났으며 그때 세션 주범은
 * 8~65GB 였다. 97% 부터는 남은 여유가 1.5GB 안팎이라 심각이면 유예를 1분으로 줄인다.
 */
// WezTerm 은 2026-10-27 에 넣었다 — 세션을 그리로 옮긴 뒤 그 안의 세션이 「역할 없음」으로 보여 시스템 경로의 종료 후보가 됐다
export const INTERACTIVE_HOSTS = new Set(['windowsterminal', 'wezterm-gui']);
export const INTERACTIVE_SEVERE_PCT = 97;
export const INTERACTIVE_SEVERE_MB = 16384;
export const INTERACTIVE_SEVERE_DELAY_SEC = 60;

/** 프로세스 표 한 줄 — 계보를 따라가려고 부모와 명령줄을 같이 받는다. */
export interface ProcRow { pid: number; ppid: number; name: string; cmd: string }

export interface Candidate {
  pid: number;
  name: string;
  commitMB: number;
  startTicks: string;
  role: Role | null;
  /** 최근 몇 회차(3분 간격) 사이 늘어난 MB · 기록이 없으면 null */
  growthMB: number | null;
  parent: string;
  cmd: string;
}

export interface Verdict { action: 'kill' | 'wait'; pid: number | null; reason: string }

export interface Decision {
  kind: 'kill' | 'alert';
  target?: Candidate;
  delaySec: number;
  source: 'ai' | 'rule' | 'none';
  reason: string;
}

const ROLE_LABEL: Record<Role, string> = {
  host: '세나를 띄운 쪽', stanley: '세나 세션', pipeline: '자정 · 정오 동기화',
  interactive: '대화형 터미널',
};

/**
 * 상시 작업의 계보를 가른다 — 스탠리의 조상(`host` · 죽이면 감시기도 같이 죽는다), 스탠리의
 * 자손(`stanley` · 예약 분석 · 처리 제안 세션 등), 파이프라인 러너와 그 자손(`pipeline`).
 * 러너는 세션 밖에서 떨어져 돌아(DETACHED) 스탠리 계보에 안 걸리므로 잠금 파일의 PID 로 잡는다.
 */
export function classifyRoles(rows: ProcRow[], roots: { botPid: number; pipelinePid?: number | null }):
    Map<number, Role> {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const children = new Map<number, number[]>();
  for (const r of rows) {
    if (r.ppid === r.pid) continue;
    const list = children.get(r.ppid) || [];
    list.push(r.pid);
    children.set(r.ppid, list);
  }
  const roles = new Map<number, Role>();
  const descend = (root: number, role: Role) => {
    const stack = [root];
    while (stack.length) {
      const pid = stack.pop()!;
      if (roles.has(pid) && pid !== root) continue;
      roles.set(pid, role);
      for (const c of children.get(pid) || []) if (!roles.has(c)) stack.push(c);
    }
  };
  if (roots.pipelinePid && byPid.has(roots.pipelinePid)) descend(roots.pipelinePid, 'pipeline');
  descend(roots.botPid, 'stanley');
  roles.delete(roots.botPid);
  // 대화형 터미널과 그 안의 세션 — 위 상시 작업 역할이 이미 붙은 것은 덮지 않는다
  for (const r of rows) {
    if (!INTERACTIVE_HOSTS.has(r.name.toLowerCase()) || roles.has(r.pid)) continue;
    const stack = [r.pid];
    while (stack.length) {
      const pid = stack.pop()!;
      if (roles.has(pid)) continue;
      roles.set(pid, 'interactive');
      for (const c of children.get(pid) || []) stack.push(c);
    }
  }
  // 조상은 마지막에 덮는다 — 무엇보다 먼저 지켜야 한다
  let cur = byPid.get(roots.botPid);
  for (let i = 0; cur && i < 50; i += 1) {
    const parent = byPid.get(cur.ppid);
    if (!parent || parent.pid === cur.pid) break;
    roles.set(parent.pid, 'host');
    cur = parent;
  }
  return roles;
}

/** AI 답 → 판정. 모양이 어긋나면 null(= 실패로 처리). */
export function parseVerdict(text: string | null | undefined): Verdict | null {
  if (!text) return null;
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    const d = JSON.parse(text.slice(s, e + 1));
    if (d.action !== 'kill' && d.action !== 'wait') return null;
    const pid = d.pid === null || d.pid === undefined ? null : Number(d.pid);
    if (d.action === 'kill' && !Number.isInteger(pid)) return null;
    return { action: d.action, pid: d.action === 'kill' ? pid : null, reason: String(d.reason || '').slice(0, 300) };
  } catch {
    return null;
  }
}

export function interactiveSevere(c: { commitMB: number }, systemPct: number): boolean {
  return systemPct >= INTERACTIVE_SEVERE_PCT || c.commitMB >= INTERACTIVE_SEVERE_MB;
}

/**
 * 판정 규칙 — AI 답이 있든 없든 여기서 최종 결정한다(AI 는 규칙 안에서만 고른다).
 *
 * | 경로 | 죽일 수 있는 것 | AI 가 kill | AI 가 wait | AI 실패 |
 * |---|---|---|---|---|
 * | 폭주 | 기준 넘은 것(스탠리 조상 빼고 · 대화형 터미널 계보는 심각할 때만) | 그것 | 시스템도 기준 넘었으면 거절 → 규칙 | 가장 큰 폭주 |
 * | 시스템 | 상시 작업 · 대화형 터미널 계보 밖 | 그것 | 알림만 | 알림만 |
 */
export function decide(input: {
  path: Path; candidates: Candidate[]; verdict: Verdict | null; systemHigh: boolean;
  /** 지금 커밋 % — 대화형 터미널 계보의 「심각」 판정에 쓴다 */
  systemPct: number;
  processThresholdMB: number; runawayDelaySec: number; systemDelaySec: number;
  /** 프로세스 표를 읽었나. 못 읽었으면 누가 상시 작업인지 모르므로 시스템 경로는 아무것도 안 죽인다. */
  lineageKnown: boolean;
  /** 관찰 모드 — AI 답을 안 받은 까닭을 「실패」가 아니라 「관찰 기간」으로 적는다 */
  observe?: boolean;
}): Decision {
  const { path: p, candidates, verdict } = input;
  const runaways = candidates.filter((c) => c.commitMB >= input.processThresholdMB && c.role !== 'host');
  const outside = input.lineageKnown ? candidates.filter((c) => c.role === null) : [];
  const runawayKillable = runaways.filter((c) => c.role !== 'interactive' || interactiveSevere(c, input.systemPct));
  // 폭주 경로라도 시스템이 기준을 넘었으면 상시 작업 밖의 다른 후보도 AI 가 고를 수 있다 —
  // 두고 보는 터미널 대신 브라우저를 끊어 압박을 덜 수 있게
  const killable = p === 'runaway'
    ? [...runawayKillable, ...(input.systemHigh ? outside.filter((c) => !runawayKillable.includes(c)) : [])]
    : outside;
  const delayFor = (c: Candidate) => (p === 'system' ? input.systemDelaySec
    : c.role === 'interactive' ? Math.min(input.runawayDelaySec, INTERACTIVE_SEVERE_DELAY_SEC) : input.runawayDelaySec);
  if (verdict?.action === 'kill') {
    const hit = killable.find((c) => c.pid === verdict.pid);
    if (hit) return { kind: 'kill', target: hit, delaySec: delayFor(hit), source: 'ai', reason: verdict.reason };
  }
  if (p === 'runaway' && !runawayKillable.length && runaways.some((c) => c.role === 'interactive')) {
    return { kind: 'alert', delaySec: 0, source: 'rule',
      reason: `대화형 터미널의 폭주 — 심각(커밋 ${INTERACTIVE_SEVERE_PCT}% 이상 또는 ${INTERACTIVE_SEVERE_MB / 1024}GB 이상) 전까지는 두고 봄` };
  }
  if (verdict?.action === 'wait' && !(p === 'runaway' && input.systemHigh)) {
    return { kind: 'alert', delaySec: 0, source: 'ai', reason: verdict.reason };
  }
  // 여기부터는 AI 가 없거나 · 실패했거나 · 규칙 밖을 골랐다
  const why = !input.lineageKnown && p === 'system' ? '프로세스 계보를 못 읽음'
    : !verdict && input.observe ? '관찰 기간(규칙만 결정)'
    : !verdict ? 'AI 검토 실패'
      : verdict.action === 'kill' ? `AI 가 고른 PID ${verdict.pid} 는 종료할 수 없는 대상`
        : '폭주 중에 시스템도 기준을 넘어 기다릴 수 없음';
  if (p === 'runaway' && runawayKillable.length) {
    const top = [...runawayKillable].sort((a, b) => b.commitMB - a.commitMB)[0];
    return { kind: 'kill', target: top, delaySec: delayFor(top), source: 'rule', reason: `${why} — 가장 큰 폭주를 규칙대로` };
  }
  return { kind: 'alert', delaySec: 0, source: 'none', reason: `${why} — 상시 작업을 지키려고 자동 종료하지 않음` };
}

/** 자동 종료 직전 — 그 사이 압박이 풀렸으면 쏘지 않는다(2026-09-29: 종료 순간 89.4% 였다). */
export function stillWarranted(p: Path, now: { usagePct: number | null; targetMB: number | null },
                               th: { thresholdPct: number; processThresholdMB: number },
                               interactive = false): boolean {
  if (p === 'system') return now.usagePct !== null && now.usagePct >= th.thresholdPct;
  if (now.targetMB === null || now.targetMB < th.processThresholdMB) return false;
  // 대화형 터미널은 쏘는 순간에도 여전히 심각해야 한다
  return !interactive || interactiveSevere({ commitMB: now.targetMB }, now.usagePct ?? 0);
}

export function buildReviewPrompt(ctx: {
  path: Path; status: CommitStatus; thresholdPct: number; processThresholdMB: number;
  candidates: Candidate[]; pipelineRunning: boolean; delaySec: number;
}): string {
  const row = (c: Candidate) => `| ${c.pid} | ${c.name} | ${c.commitMB} | `
    + `${c.growthMB === null ? '?' : (c.growthMB >= 0 ? '+' : '') + c.growthMB} | `
    + `${c.role === 'interactive'
      ? `대화형 터미널 — 심각할 때만(커밋 ${INTERACTIVE_SEVERE_PCT}% 이상 또는 ${INTERACTIVE_SEVERE_MB / 1024}GB 이상)`
      : c.role ? `보호 — ${ROLE_LABEL[c.role]}` : '-'} | ${c.parent} | ${c.cmd.replace(/\|/g, '/').slice(0, 160)} |`;
  return [
    '이 PC 의 메모리 감시기가 자동 종료 대상을 정하려 한다. 도구 없이 아래 자료만으로 판정해 JSON 하나로 답한다.',
    '',
    '목적: 이 PC 에서 상시 도는 작업(세나 봇과 그 세션 · 자정 · 정오 동기화 파이프라인)이 메모리 고갈로 넘어지지 않게 지킨다. 감시기가 그 작업을 직접 죽이는 것도 같은 사고다.',
    '',
    `경로: ${ctx.path === 'runaway'
      ? `폭주 — 한 프로세스가 ${ctx.processThresholdMB} MB 이상`
      : `시스템 — 커밋 ${ctx.thresholdPct}% 이상 · 기준을 넘은 단일 프로세스는 없음`}`,
    `시스템 커밋: ${ctx.status.committedMB}/${ctx.status.limitMB} MB (${ctx.status.usagePct}%) · 페이지 파일이 고정이라 100% 에서 메모리 할당이 실패한다`,
    `동기화 파이프라인: ${ctx.pipelineRunning ? '지금 도는 중' : '안 돎'} · 판정이 kill 이면 ${Math.round(ctx.delaySec / 60)}분 뒤 다시 재서 여전히 넘으면 종료`,
    '',
    '| PID | 이름 | 메모리 MB | 최근 변화 MB | 역할 | 부모 | 명령줄 |',
    '|---|---|---|---|---|---|---|',
    ...ctx.candidates.map(row),
    '',
    '판정 규칙',
    '- 폭주: 한 프로세스가 기준 이상이거나 다른 것보다 몇 배 크고 계속 커지면 그것이 주범이다. 지난 1년 실제 고갈 22일 중 19일이 폭주 하나(8~65GB)였다.',
    '- 폭주 경로는 원칙적으로 kill. wait 는 시스템 커밋이 기준 미만이고 그 프로세스가 커지지 않을 때만(정상 작업의 큰 메모리).',
    '- 시스템 경로에서 「보호」 표시가 있는 것은 고르지 않는다(골라도 거절된다). 사용자가 쓰는 대화형 프로그램(터미널 안의 claude · 편집기)보다 백그라운드 부가 프로그램(브라우저 · 장치 에이전트 · 디스크 분석기 등)을 먼저 고른다.',
    '- 「대화형 터미널」 표시(터미널과 그 안의 세션 · 사용자가 일하는 곳)는 폭주여도 심각할 때만 고른다 — 심각이 아니면 골라도 거절된다.',
    '- 뚜렷한 주범 없이 여러 프로세스가 고르게 쓰면 wait — 동기화 봉우리는 대개 10~20분 안에 스스로 내려온다.',
    '- pid 는 위 표에 있는 것만.',
    '',
    '답(다른 글 없이 JSON 하나): {"action": "kill" 또는 "wait", "pid": 숫자 또는 null, "reason": "사람에게 보일 한 줄"}',
  ].join('\n');
}

/** 감시기 판정 기록 — 나중에 판정이 맞았는지 대조한다. 자동 종료도 여기 남는다(전에는 로그에 없었다). */
export function watchdogEventsFile(): string {
  return process.env.MEMORY_WATCHDOG_EVENTS_FILE
    || path.join(os.homedir(), '.claude', 'state', 'memory-watchdog-events.jsonl');
}

export interface WatchdogOptions {
  /** 판정 세션 — 프롬프트를 받아 답 글을 돌려준다(실패하면 null). 없으면 규칙만. */
  reviewer?: (prompt: string) => Promise<string | null>;
  /** 파이프라인 러너 잠금 파일(`{"pid": …}`) — 러너 계보를 잡는 근거 */
  pipelineLockFile?: string;
  /** 폭주 경로 자동 종료 유예(초). 시스템 경로는 생성자의 autoKillDelaySec. */
  runawayDelaySec?: number;
  /**
   * AI 판정대로 실제로 행동하나. **기본은 관찰** — 판정은 받아 기록 · DM 에 보이되 결정은 규칙만 한다
   * (폭주는 규칙대로 끊고 · 시스템 경로는 알림만). 며칠치 판정 기록으로 맞았는지 본 뒤 켠다
   * (2026-09-29 사용자 「안전하게 · 시험하다 사고 나면 안 됨」).
   */
  aiActs?: boolean;
  /**
   * 정기 측정마다 시스템 커밋 비율을 알린다(2026-10-01) — 미리 띄운 세션의 메모리 문이 받아
   * 85% 를 넘으면 들고 있던 것을 버린다. 여기서 터져도 감시는 그대로 돈다.
   */
  onCommit?: (pct: number) => void;
  /**
   * 경고에 분석과 상황별 대안 버튼을 붙이나(2026-10-27 · `memory-analysis.ts`). 끄면 지금까지의 경고 그대로.
   * 사람에게 보이는 변경이라 시안 확인 뒤에 켠다(`MEMORY_WATCHDOG_ANALYSIS=1`).
   */
  analysis?: boolean;
  /** 스냅샷 도구 경로(`memory-snapshot.py`). 없으면 분석과 오르는 길의 기록을 건너뛴다. */
  snapshotTool?: string;
}

/** 대안 버튼의 상태 — 하루 뒤에 눌러도 되도록 파일에 둔다(봇이 다시 떠도 남는다). */
export function watchdogOptionsFile(): string {
  return process.env.MEMORY_WATCHDOG_OPTIONS_FILE
    || path.join(os.homedir(), '.claude', 'state', 'memory-watchdog-options.json');
}

interface OptionGroup {
  created: string; head: string; prefix: string; analysis: Analysis; results: Record<number, string>;
  /** 대안 앞에 있던 블록(자동 종료 확인의 Kill · Ignore · Exclude) — 그 종료가 아직 기다리는 중이면 다시 그린다 */
  before?: any[]; pendingPid?: number;
  /** 그 메시지 — 자동 종료 쪽이 메시지를 고칠 때 이 묶음을 찾아 분석과 남은 버튼을 다시 붙인다 */
  ts?: string;
  /** 「그대로 둠」을 눌렀음 — 대안 버튼만 걷고 자동 종료 버튼은 남긴다 */
  dismissed?: boolean;
}

/** pid → 자손 pid 목록. 통째 종료가 상시 작업을 같이 끄지 않는지 볼 때 쓴다 */
function descendantsOf(rows: ProcRow[]): (pid: number) => number[] {
  const children = new Map<number, number[]>();
  for (const r of rows) {
    if (r.ppid === r.pid) continue;
    children.set(r.ppid, [...(children.get(r.ppid) || []), r.pid]);
  }
  return (pid: number) => {
    const out: number[] = [];
    const stack = [...(children.get(pid) || [])];
    while (stack.length && out.length < 2000) {
      const c = stack.pop()!;
      out.push(c);
      stack.push(...(children.get(c) || []));
    }
    return out;
  };
}

/** 이 커밋 % 를 넘으면 그 봉우리에서 한 번 스냅샷을 남긴다 — 판정(90%) 전의 모습과 맞대려고 */
export const RISE_SNAPSHOT_PCT = 85;

export class ProcessMemoryWatchdog {
  private checkTimer: Task | null = null;
  private pendingKills: Map<number, PendingKill> = new Map();
  private excludedPids: Set<number> = new Set();
  private cachedCommitLimitMB: number = 0;
  private logger = new Logger('MemoryWatchdog');
  private locale: Locale = 'ko';
  /** PID → 최근 메모리(MB) · 3분 간격 몇 회차. 시작 시각이 바뀌면(번호 재사용) 새로 시작. */
  private history: Map<number, { ticks: string; mb: number[] }> = new Map();
  /** 판정 세션이 도는 중 — 겹쳐 띄우지 않는다. */
  private reviewing = false;
  /** 시스템 경로는 한 번 오른 봉우리에 한 번만 판정한다(전에는 3분마다 다음 큰 것을 겨눴다). */
  private systemEpisodeOpen = false;
  /** 폭주 경로에서 「기다림」을 받은 PID → 그때 크기. 1GB 넘게 더 커지기 전엔 다시 안 묻는다. */
  private waitedAt: Map<number, { mb: number; at: number }> = new Map();
  /** 이번 봉우리에서 오르는 길의 스냅샷을 남겼나 — 80% 밑으로 내려오면 다시 남긴다 */
  private riseSnapped = false;
  /** 실행 중인 대안 버튼(`<그룹>:<번호>`) — 결과가 적히기 전에 다시 눌린 것을 막는다 */
  private optionBusy = new Set<string>();

  constructor(
    private thresholdPct: number,
    private checkIntervalSec: number,
    private autoKillDelaySec: number,
    private processThresholdMB: number,
    private sendMessage: SendMessageFn,
    private updateMessage: UpdateMessageFn,
    private onProcessKilled?: OnProcessKilledFn,
    private opts: WatchdogOptions = {},
  ) {}

  start(): void {
    if (process.platform !== 'win32') {
      this.logger.info('Memory watchdog is Windows-only, skipping');
      return;
    }
    this.logger.info(`Memory watchdog started (threshold: ${this.thresholdPct}%, processThreshold: ${this.processThresholdMB} MB, interval: ${this.checkIntervalSec}s, autoKill: ${this.autoKillDelaySec}s)`);
    // Run first check after a short delay
    setTimeout(() => this.checkMemory().catch(e => this.logger.error('Memory check failed', e)), 10_000);
    this.checkTimer = every({
      name: 'memory-watchdog',
      everyMs: this.checkIntervalSec * 1000,
      run: () => this.checkMemory().catch(caught((e) => this.logger.error('Memory check failed', e))),
    });
  }

  stop(): void {
    if (this.checkTimer) {
      this.checkTimer.stop('stop');
      this.checkTimer = null;
    }
    for (const [, pending] of this.pendingKills) {
      clearTimeout(pending.timer);
    }
    this.pendingKills.clear();
    this.logger.info('Memory watchdog stopped');
  }

  /**
   * 알림 버튼 처리. 실제 조치는 파이썬 쪽(`windows_health_fix`)이 한다 — 대상을
   * 고르는 규칙(주 탐색기 보존·나이 기준)이 점검 쪽과 한 벌이어야 하는데, 여기에
   * 옮겨 적으면 둘이 갈라진다.
   *
   * 결과는 원래 메시지를 **고쳐서** 보여 준다. 새 메시지를 붙이면 버튼이 남아 두 번
   * 눌리고, 이미 정리한 것을 또 정리하려 든다.
   */
  async handleHealthFixAction(actionId: string, messageTs: string): Promise<void> {
    const ACTIONS: Record<string, { arg: string; apply: boolean; label: string }> = {
      health_fix_explorer: { arg: 'explorer', apply: true, label: '유령 Explorer 정리' },
      health_fix_watchers: { arg: 'watchers', apply: true, label: '감시 프로세스 정리' },
      health_reboot_confirm: { arg: 'reboot', apply: true, label: '재시작 예약' },
      health_reboot_cancel: { arg: 'reboot-cancel', apply: true, label: '재시작 취소' },
    };
    const spec = ACTIONS[actionId];
    if (!spec) return;

    await this.updateMessage(messageTs, `⏳ ${spec.label} 중…`).catch(() => {});

    let line: string;
    try {
      line = await this.runHealthFix(spec.arg, spec.apply);
    } catch (e) {
      line = `⚠️ ${spec.label} 실패 — ${(e as Error).message}`;
    }

    // 재시작을 예약했으면 지연 시간 안에 되돌릴 길을 같은 메시지에 남긴다.
    const blocks: any[] = [{ type: 'section', text: { type: 'mrkdwn', text: line } }];
    if (actionId === 'health_reboot_confirm' && !line.startsWith('⚠️')) {
      blocks.push({ type: 'actions', elements: [{
        type: 'button', text: { type: 'plain_text', text: '↩️ 재시작 취소' },
        action_id: 'health_reboot_cancel', value: 'cancel',
      }] });
    }
    await this.updateMessage(messageTs, line, blocks).catch(e =>
      this.logger.error('Failed to update health fix message', e as Error));
    this.logger.info('Health fix action done', { actionId, result: line });

    // **정리한 뒤 다시 잰다.** 정리 스크립트는 `windows-health-latest.json` 을 안
    // 건드리고 다음 측정은 정오·자정이라, 자정 알림에서 버튼을 누른 날도 08:00
    // 브리핑은 이미 없어진 유령을 「잔존 🔴」로 냈다. 정오 재측정을 둔 이유(「해제」)
    // 와 같은 것을 버튼 뒤에도 둔다. 기다리지 않는다 — 카드 갱신이 먼저다.
    if ((actionId === 'health_fix_explorer' || actionId === 'health_fix_watchers')
        && !line.startsWith('⚠️')) {
      this.refreshHealthSnapshot().catch(e =>
        this.logger.warn('정리 뒤 재측정 실패 — 다음 정기 측정까지 옛 값이 남는다', e as Error));
    }
  }

  /** 읽기 전용 측정 한 번 — `windows-health-latest.json` 을 지금 상태로 바꾼다. */
  private refreshHealthSnapshot(): Promise<void> {
    const repo = process.env.MYCELIUM_REPO || 'P:/github/claude-workflow';
    const py = pythonCommand('python');
    const argv = ['-X', 'utf8', '-m', 'mycelium.batch.windows_health_check', '--brief', '--exit-zero'];
    return execFileAsync(py, argv, { cwd: repo, timeout: 180_000, windowsHide: true })
      .then(() => { this.logger.info('정리 뒤 재측정 완료'); });
  }

  /** 재시작은 두 단계. 첫 버튼은 묻기만 하고 아무것도 예약하지 않는다. */
  async handleRebootAsk(messageTs: string): Promise<void> {
    const text = [
      '🔄 *PC 재시작 예약*',
      '',
      '예약하면 60초 뒤 이 PC 재시작 · 저장 안 한 작업은 먼저 저장',
      '예약 뒤 60초 안에는 취소 버튼으로 되돌림 가능',
    ].join('\n');
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text } },
      { type: 'actions', elements: [
        { type: 'button', text: { type: 'plain_text', text: '🔄 60초 뒤 재시작' },
          style: 'danger', action_id: 'health_reboot_confirm', value: 'confirm' },
        { type: 'button', text: { type: 'plain_text', text: '취소' },
          action_id: 'health_dismiss', value: 'dismiss' },
      ] },
    ];
    await this.updateMessage(messageTs, text, blocks).catch(e =>
      this.logger.error('Failed to ask reboot', e as Error));
  }

  /** 버튼을 거둔다. 조치는 안 한다. */
  async handleHealthDismiss(messageTs: string): Promise<void> {
    await this.updateMessage(messageTs, '조치 안 함 — 아침 브리핑에 계속 표시')
      .catch(() => {});
  }

  private runHealthFix(action: string, apply: boolean): Promise<string> {
    const repo = process.env.MYCELIUM_REPO || 'P:/github/claude-workflow';
    const py = pythonCommand('python');
    const argv = ['-X', 'utf8', '-m', 'mycelium.batch.windows_health_fix', action];
    if (apply) argv.push('--apply');
    return new Promise((resolve, reject) => {
      execFileAsync(py, argv, { cwd: repo, timeout: 180_000, windowsHide: true })
        .then(({ stdout }) => resolve(stdout.trim() || '(출력 없음)'))
        .catch(err => reject(err));
    });
  }

  /** Called from Slack action handler when user clicks [Kill] */
  async handleKillAction(pid: number): Promise<void> {
    const pending = this.pendingKills.get(pid);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingKills.delete(pid);

    // 버튼은 그 메시지가 남아 있는 한 언제든 눌린다 — 잡아 둘 때와 같은 프로세스인지
    // 지금 다시 본다.
    const outcome = this.killIfSame(pid, pending.name, pending.startTicks);
    const text = outcome === 'killed'
      ? t('watchdog.killed', this.locale, { pid: String(pid), name: pending.name, commitMB: String(pending.commitMB) })
      : outcome === 'gone'
        ? t('watchdog.alreadyGone', this.locale, { pid: String(pid), name: pending.name })
        : outcome === 'recycled'
          ? `PID ${pid} 은 이제 다른 프로세스 — ${pending.name} 은 이미 끝났고 번호 재사용 · 종료 안 함`
          : `PID ${pid} (${pending.name}) 종료 실패 — 권한 부족 또는 확인 실패`;

    await this.updatePendingMessage(pending.messageTs, text).catch(e =>
      this.logger.error('Failed to update watchdog message', e),
    );

    if (outcome === 'killed') {
      this.onProcessKilled?.(pid, pending.name);
      this.logger.info(`Process killed by user: ${pending.name} (PID ${pid}, ${pending.commitMB} MB)`);
    }
  }

  /** Called from Slack action handler when user clicks [Ignore] */
  async handleIgnoreAction(pid: number): Promise<void> {
    const pending = this.pendingKills.get(pid);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingKills.delete(pid);

    const text = t('watchdog.ignored', this.locale, { pid: String(pid), name: pending.name });
    await this.updatePendingMessage(pending.messageTs, text).catch(e =>
      this.logger.error('Failed to update watchdog message', e),
    );
    this.logger.info(`Process kept by user: ${pending.name} (PID ${pid})`);
  }

  /** Called from Slack action handler when user clicks [Exclude] */
  async handleExcludeAction(pid: number): Promise<void> {
    const pending = this.pendingKills.get(pid);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingKills.delete(pid);

    this.excludedPids.add(pid);

    const text = t('watchdog.excluded', this.locale, { pid: String(pid), name: pending.name });
    await this.updatePendingMessage(pending.messageTs, text).catch(e =>
      this.logger.error('Failed to update watchdog message', e),
    );
    this.logger.info(`PID ${pid} (${pending.name}) excluded from watchdog`);
  }

  // --- Private methods ---

  /**
   * 데일리 시스템 점검(`mycelium.batch.windows_health_check`)이 남긴 큐를 읽어
   * **이미 메모리에 진단·절차가 적힌 문제**만 알린다.
   *
   * 왜 여기냐 — 이 감시기가 이미 「시스템 이상 → 스탠리」 경로를 갖고 있다. 두 번째
   * 발송 경로를 만들면 토큰과 채널 설정이 두 군데가 된다.
   *
   * 왜 나눠 보나 — 이 감시기가 보는 것은 **한 프로세스가 임계를 넘는 급성 상태**다.
   * 커밋 80%에 140MB짜리 프로세스가 55개인 상태는 여기 안 걸린다(2026-08-28 사건이
   * 그랬고, 이 감시기는 그때 `— OK`를 찍었다). 그 축은 파이썬 점검이 재고 결과만
   * 여기로 온다.
   *
   * 처음 보는 증상은 큐에 안 들어온다 — 절차가 없으면 즉시 알려도 할 수 있는 일이
   * 조사뿐이라, 그건 아침 브리핑 몫이다.
   */
  private async reportKnownIssues(): Promise<void> {
    const stateDir = path.join(
      process.env.USERPROFILE || process.env.HOME || '', '.claude', 'state');
    const queueFile = path.join(stateDir, 'windows-health-latest.json');
    const sentFile = path.join(stateDir, 'stanley-notified.json');

    let queue: any;
    try {
      queue = JSON.parse(fs.readFileSync(queueFile, 'utf-8'));
    } catch {
      return;   // 점검이 아직 안 돌았거나 파일이 깨졌다. 알림은 부수 신호라 조용히 넘긴다.
    }
    const items: any[] = Array.isArray(queue?.notify) ? queue.notify : [];
    if (items.length === 0) return;

    // 보낸 표시는 **봇만** 쓴다. 파이썬이 같은 파일을 고치면 어느 쪽 쓰기가 이기는지가
    // 타이밍에 달리고, 그러면 알림이 사라지거나 두 번 간다.
    let sent: string[] = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(sentFile, 'utf-8'));
      if (Array.isArray(parsed)) sent = parsed;
    } catch {
      sent = [];
    }
    const sentSet = new Set(sent);
    const fresh = items.filter(i => i?.key && !sentSet.has(i.key));
    if (fresh.length === 0) return;

    for (const item of fresh) {
      const mark = item.severity === 'action' ? '🔴' : '🟡';
      const refs: string[] = (item.refs || [])
        .map((r: any) => `• 진단·복구 절차: \`${r.path}\``);
      const text = [
        `${mark} *시스템 점검 — 전에 진단한 문제 재발*`,
        '',
        `*${item.title}*`,
        item.detail,
        '',
        `현재 상태: ${item.summary}`,
        ...refs,
      ].join('\n');

      // 커밋 압박은 정해 둔 버튼 대신 지금 상태를 재서 고른 대안을 낸다(2026-10-27 사용자) — 유령 Explorer
      // 정리 · 재시작도 그 대안의 한 갈래로 AI 가 고를 수 있다. 대안을 못 받으면 정해 둔 버튼 그대로.
      if (item.id === 'winhealth-commit' && this.opts.analysis) {
        const extra = await this.analyzeStandalone(`${item.title} — ${item.detail} (${item.summary})`).catch(() => null);
        if (extra?.analysis.options.length) {
          try {
            await this.sendWithOptions(text, extra, []);
            sentSet.add(item.key);
            this.record({ phase: 'health-analysis', key: item.key, analysis: extra.analysis.text,
              options: extra.analysis.options.map(o => ({ action: o.action, pid: o.pid ?? null, label: o.label })),
              dropped: extra.dropped });
          } catch (e) {
            this.logger.error('Failed to report known issue', e as Error);
          }
          continue;
        }
      }

      const blocks: any[] = [{ type: 'section', text: { type: 'mrkdwn', text } }];
      const buttons = HEALTH_FIX_BUTTONS[item.id];
      if (buttons?.length) {
        blocks.push({ type: 'actions', elements: buttons.map(b => ({
          type: 'button',
          text: { type: 'plain_text', text: b.label },
          ...(b.style ? { style: b.style } : {}),
          action_id: b.actionId,
          value: item.key,
        })) });
      }

      try {
        await this.sendMessage(text, blocks.length > 1 ? blocks : undefined);
        sentSet.add(item.key);
        this.logger.info('Known issue reported to Slack', { key: item.key });
      } catch (e) {
        // 못 보냈으면 보낸 표시를 하지 않는다 — 다음 회차에 다시 시도한다.
        this.logger.error('Failed to report known issue', e as Error);
      }
    }

    // 키에 날짜가 들어 있어 무한히 늘지 않지만, 지난 날짜가 쌓이면 파일만 커진다.
    const today = new Date();
    const cutoff = new Date(today.getTime() - 14 * 86_400_000)
      .toISOString().slice(0, 10);
    const kept = Array.from(sentSet).filter(k => (k.split(':')[1] || '') >= cutoff);
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(sentFile, JSON.stringify(kept, null, 2), 'utf-8');
    } catch {
      // 표시를 못 남기면 다음 회차에 한 번 더 간다. 안 가는 것보다 낫다.
    }
  }

  private async checkMemory(): Promise<void> {
    // 파이썬 점검 결과를 먼저 흘려보낸다. 아래 급성 판정과는 보는 축이 달라
    // 서로의 결과에 기대지 않는다 — 한쪽이 실패해도 다른 쪽은 그대로 돈다.
    await this.reportKnownIssues().catch(e =>
      this.logger.error('Known issue report failed', e as Error));

    // Clean up pendingKills for processes that have already exited
    for (const [pid, pending] of this.pendingKills) {
      const alive = await this.isProcessAlive(pid);
      if (!alive) {
        clearTimeout(pending.timer);
        this.pendingKills.delete(pid);
        await this.updatePendingMessage(pending.messageTs,
          t('watchdog.alreadyGone', this.locale, { pid: String(pid), name: pending.name }),
        ).catch(() => {});
      }
    }

    const status = await this.getSystemCommitStatus();
    if (!status) return;
    try { this.opts.onCommit?.(status.usagePct); } catch { /* 알림이 감시를 막지 않는다 */ }
    if (status.usagePct < RISE_SNAPSHOT_PCT - 5) this.riseSnapped = false;
    if (status.usagePct >= RISE_SNAPSHOT_PCT && !this.riseSnapped && this.opts.snapshotTool) {
      // 기록만 한다 — 판정 때 「직전 장」이 되어 그 사이 쉰 세션을 가른다. 기다리지 않는다
      this.riseSnapped = true;
      this.takeSnapshot('rise').catch(() => {});
    }

    const systemHigh = status.usagePct >= this.thresholdPct;

    const processes = await this.getTopProcesses(20);
    if (processes.length === 0) {
      if (!systemHigh) {
        this.logger.debug(`System commit: ${status.committedMB.toLocaleString()}/${status.limitMB.toLocaleString()} MB (${status.usagePct}%) — OK`);
      }
      return;
    }

    // Clean up excluded PIDs for processes that have exited
    for (const pid of this.excludedPids) {
      if (!processes.some(p => p.pid === pid)) {
        this.excludedPids.delete(pid);
      }
    }

    this.remember(processes);

    // Filter out protected processes, excluded PIDs, our own PID, and already-pending PIDs
    const myPid = process.pid;
    const base = processes.filter(p =>
      p.pid !== myPid &&
      !PROTECTED_PROCESSES.has(p.name.toLowerCase()) &&
      !this.excludedPids.has(p.pid) &&
      !this.pendingKills.has(p.pid),
    );
    // 커밋이 대화형 터미널의 「심각」 선을 넘으면 기다리기로 한 폭주도 다시 판정한다
    const severeNow = status.usagePct >= INTERACTIVE_SEVERE_PCT;
    const runaways = base.filter(p => p.commitMB >= this.processThresholdMB && (severeNow || !this.waitStillHolds(p)));

    // 봉우리가 내려오면(기준 −3%p) 다음 봉우리에 다시 판정한다
    if (!systemHigh && status.usagePct < this.thresholdPct - 3) this.systemEpisodeOpen = false;

    const route: Path | null = runaways.length ? 'runaway'
      : (systemHigh && !this.systemEpisodeOpen) ? 'system' : null;
    if (!route) {
      this.logger.debug(`System commit: ${status.committedMB.toLocaleString()}/${status.limitMB.toLocaleString()} MB (${status.usagePct}%) — ${systemHigh ? 'HIGH · 이미 판정한 봉우리' : 'OK'}`);
      return;
    }
    if (this.reviewing) return;

    if (systemHigh) {
      this.logger.warn(`System commit HIGH: ${status.committedMB.toLocaleString()}/${status.limitMB.toLocaleString()} MB (${status.usagePct}%) — threshold ${this.thresholdPct}%`);
    }
    if (route === 'runaway') {
      this.logger.warn(`Process commit HIGH: ${runaways[0].name} (PID ${runaways[0].pid}, ${runaways[0].commitMB} MB) — threshold ${this.processThresholdMB} MB`);
    }

    this.reviewing = true;
    try {
      // 커밋이 기준을 넘은 채 판정했으면 경로와 상관없이 그 고점은 판정한 것으로 친다 —
      // 폭주 판정이 이미 상시 작업 밖의 후보까지 봤으므로 시스템 경로가 3분 뒤 또 묻지 않게
      if (systemHigh) this.systemEpisodeOpen = true;
      await this.judge(route, status, base, systemHigh);
    } finally {
      this.reviewing = false;
    }
  }

  /** 상시 작업 계보를 붙이고 · AI 에게 묻고 · 규칙으로 최종 결정해 · 종료 예약이나 알림을 낸다. */
  private async judge(route: Path, status: CommitStatus, base: ProcessInfo[], systemHigh: boolean): Promise<void> {
    const rows = await this.getProcessTable();
    const pipelinePid = this.readPipelinePid();
    const roles = classifyRoles(rows, { botPid: process.pid, pipelinePid });
    const byPid = new Map(rows.map(r => [r.pid, r]));
    const candidates: Candidate[] = base.slice(0, 10).map(p => {
      const row = byPid.get(p.pid);
      return {
        pid: p.pid, name: p.name, commitMB: p.commitMB, startTicks: p.startTicks,
        role: roles.get(p.pid) ?? null, growthMB: this.growth(p.pid),
        parent: row ? (byPid.get(row.ppid)?.name ?? `PID ${row.ppid}`) : '?',
        cmd: row?.cmd ?? '',
      };
    }).filter(c => c.role !== 'host');   // 스탠리의 조상은 후보로도 안 보인다 — 죽이면 감시기도 죽는다

    const delaySec = route === 'runaway' ? (this.opts.runawayDelaySec ?? 180) : this.autoKillDelaySec;
    // 분석을 켰으면 판정 전에 한 장 잰다 — 같은 AI 호출이 판정과 대안을 함께 낸다
    const snap = this.opts.analysis ? await this.takeSnapshot('watchdog') : null;
    let verdict: Verdict | null = null;
    let answer: string | null = null;
    let reviewMs = 0;
    if (this.opts.reviewer && candidates.length && (route === 'runaway' || rows.length > 0)) {
      const t0 = Date.now();
      let prompt = buildReviewPrompt({
        path: route, status, thresholdPct: this.thresholdPct, processThresholdMB: this.processThresholdMB,
        candidates, pipelineRunning: !!pipelinePid && byPid.has(pipelinePid), delaySec,
      });
      if (snap) prompt += `\n\n${snapshotDigest(snap, roles)}\n\n${optionsInstructions(true)}`;
      answer = await this.opts.reviewer(prompt).catch(() => null);
      verdict = parseVerdict(answer);
      reviewMs = Date.now() - t0;
    }
    const extra = snap ? this.analysisFrom(snap, answer, rows, roles) : null;
    const args = {
      path: route, candidates, systemHigh, systemPct: status.usagePct,
      processThresholdMB: this.processThresholdMB,
      runawayDelaySec: this.opts.runawayDelaySec ?? 180, systemDelaySec: this.autoKillDelaySec,
      lineageKnown: rows.length > 0,
    };
    const acts = !!this.opts.aiActs;
    // 관찰 모드: 실제 결정은 규칙만(AI 답 없이) · AI 대로였다면의 결정도 계산해 기록한다
    const ruled = decide({ ...args, verdict: acts ? verdict : null, observe: !acts });
    const aiWould = decide({ ...args, verdict });
    const decision: Decision = acts ? ruled : {
      ...ruled,
      reason: `${ruled.reason} · AI 판정(관찰 · 실행 안 함): ${verdict
        ? `${verdict.action === 'kill' ? `PID ${verdict.pid} 종료` : '기다림'} — ${verdict.reason}` : '없음'}`,
    };
    const brief = (d: Decision) => ({
      kind: d.kind, source: d.source, reason: d.reason,
      target: d.target ? { pid: d.target.pid, name: d.target.name, mb: d.target.commitMB, role: d.target.role } : null,
    });
    this.record({
      phase: 'decide', route, pct: status.usagePct, verdict, reviewMs, aiActs: acts,
      decision: brief(decision), aiWould: brief(aiWould),
      candidates: candidates.slice(0, 6).map(c => ({ pid: c.pid, name: c.name, mb: c.commitMB, role: c.role, growth: c.growthMB })),
      ...(extra ? { snapshot: snap!.file, analysis: extra.analysis.text,
        options: extra.analysis.options.map(o => ({ action: o.action, pid: o.pid ?? null, label: o.label, gb: o.expectGB ?? null })),
        dropped: extra.dropped } : {}),
    });
    this.logger.info(`판정 ${route} → ${decision.kind}(${decision.source}) ${decision.target ? `${decision.target.name} PID ${decision.target.pid}` : ''} — ${decision.reason}`);

    if (route === 'runaway' && decision.kind !== 'kill') {
      // 기다리기로 한 폭주 — 1GB 넘게 더 커지기 전엔 다시 안 묻는다(3분마다 같은 DM 방지)
      for (const c of candidates.filter(x => x.commitMB >= this.processThresholdMB)) {
        this.waitedAt.set(c.pid, { mb: c.commitMB, at: Date.now() });
      }
    }
    if (route === 'runaway' && await this.easedBeforeSend(decision, systemHigh)) return;
    if (decision.kind === 'kill' && decision.target) {
      await this.sendKillConfirmation(decision.target, status, route, decision, extra);
      return;
    }
    await this.sendAlert(status, decision, candidates, extra);
  }

  /**
   * 폭주 알림을 보내기 직전에 다시 잰다 — 손대실 것이 없으면 보내지 않고 기록만(work-assistant TSK-141.161).
   * - 종료 대상: AI 검토 사이 기준 아래로 내려왔거나 끝났으면 — 12/22 19:14, 12/23 16:02 에 5.3GB, 5.4GB 로 내려온 뒤 알림이
   *   갔다. 다시 커지면 다음 회차(3분)가 다시 판정한다. **못 재면 보낸다**
   * - 두고 보는 대화형 터미널: 시스템 커밋이 판정 때도 지금도 기준 아래면 — 끄지도 여쭙지도 않는 소식(12/22 16:26). 1GB 더 커지거나
   *   30분이 지나면 다시 본다
   */
  private async easedBeforeSend(decision: Decision, systemHigh: boolean): Promise<boolean> {
    // 시스템 커밋이 기준을 넘은 고점이면 늘 보낸다 — 그 고점은 이미 판정한 것으로 쳐서, 여기서 빼면 내려올 때까지 아무도 안 알린다
    if (systemHigh) return false;
    if (decision.kind === 'kill' && decision.target) {
      const { pid, name } = decision.target;
      const mb = await this.getProcessMB(pid);
      if (mb === null ? await this.isProcessAlive(pid) : mb >= this.processThresholdMB) return false;
      this.record({ phase: 'eased', route: 'runaway', pid, name, mb });
      this.logger.info(`폭주 알림 안 보냄 — ${name} (PID ${pid}) ${mb === null ? '끝남' : `${mb} MB 로 내려옴`}`);
      return true;
    }
    if (decision.source !== 'rule') return false;
    const now = await this.getSystemCommitStatus();
    if (!now || now.usagePct >= this.thresholdPct) return false;
    this.record({ phase: 'watch-only', route: 'runaway', pct: now.usagePct });
    this.logger.info(`폭주 알림 안 보냄 — 대화형 터미널을 두고 봄 · 커밋 ${now.usagePct}%`);
    return true;
  }

  private async sendAlert(status: CommitStatus, decision: Decision, candidates: Candidate[],
                          extra: { head: string; analysis: Analysis } | null = null): Promise<void> {
    const top = candidates.slice(0, 3)
      .map(c => `\`${c.name}\` ${c.commitMB.toLocaleString()} MB${c.role ? `(${ROLE_LABEL[c.role]})` : ''}`).join(' · ');
    const text = t('watchdog.alertOnly', this.locale, {
      committedMB: status.committedMB.toLocaleString(),
      limitMB: status.limitMB.toLocaleString(),
      pct: String(status.usagePct),
      review: t('watchdog.review', this.locale, { source: decision.source, reason: decision.reason }),
      top: top || '-',
    });
    if (!extra) {
      await this.sendMessage(text).catch(e => this.logger.error('Failed to send watchdog alert', e));
      return;
    }
    await this.sendWithOptions(text, extra, []).catch(e => this.logger.error('Failed to send watchdog alert', e));
  }

  /**
   * 분석과 대안 버튼을 붙여 보낸다. `before` 는 대안 블록 앞에 둘 블록(자동 종료 확인의 Kill · Ignore 등).
   * 대안의 상태는 파일에 남겨 버튼이 봇 재시작 뒤에도 듣게 한다.
   */
  private async sendWithOptions(prefix: string, extra: { head: string; analysis: Analysis }, before: any[],
                                pendingPid?: number): Promise<string> {
    const groupId = `g${Date.now().toString(36)}`;
    const g: OptionGroup = { created: new Date().toISOString(), head: extra.head, prefix, analysis: extra.analysis,
      results: {}, before, pendingPid };
    const ts = await this.sendMessage(`${prefix}\n${analysisText(extra.head, extra.analysis)}`,
      this.groupBlocks(groupId, g, true));
    if (extra.analysis.options.length) this.saveGroup(groupId, { ...g, ts });
    return ts;
  }

  /** 대안 묶음의 메시지 블록 — 앞 글 · (자동 종료가 아직 기다리면) Kill · Ignore · 분석 · 남은 버튼 */
  private groupBlocks(gid: string, g: OptionGroup, pending: boolean): any[] {
    const body = analysisText(g.head, g.analysis, g.results) + (g.dismissed ? '\n\n그대로 둠' : '');
    const buttons = g.dismissed ? null : optionButtons(gid, g.analysis, new Set(Object.keys(g.results).map(Number)));
    return [
      { type: 'section', text: { type: 'mrkdwn', text: g.prefix.slice(0, 2900) } },
      ...(pending ? g.before || [] : []),
      { type: 'section', text: { type: 'mrkdwn', text: body.slice(0, 2900) } },
      ...(buttons ? [buttons] : []),
    ];
  }

  /**
   * 자동 종료 확인 메시지를 결과 글로 고친다. 그 메시지에 대안이 붙어 있으면 앞 글만 바꾸고 분석과 남은
   * 버튼은 그대로 둔다 — Slack 은 글만 주고 블록을 빼면 블록을 지운다(chat.update 문서). 그래서 전에는
   * Kill · Ignore 를 누르거나 타이머가 끝나는 순간 분석과 대안이 통째로 사라졌다.
   */
  private async updatePendingMessage(messageTs: string, text: string): Promise<void> {
    const all = this.loadGroups();
    const gid = Object.keys(all).find(k => all[k].ts === messageTs);
    if (!gid) {
      await this.updateMessage(messageTs, text);
      return;
    }
    const g = { ...all[gid], prefix: text, before: undefined, pendingPid: undefined };
    this.saveGroup(gid, g);
    await this.updateMessage(messageTs, `${text}\n${analysisText(g.head, g.analysis, g.results)}`,
      this.groupBlocks(gid, g, false));
  }

  /** 스냅샷 + AI 답 → 사람에게 보일 분석과 실행할 수 있는 대안. AI 가 없거나 실패하면 숫자 한 줄만. */
  private analysisFrom(snap: MemSnapshot, answer: string | null, rows: ProcRow[], roles: Map<number, Role>):
      { head: string; analysis: Analysis; dropped: string[] } {
    const v = vetOptions(answer, { snap, roles, botPid: process.pid, descendants: descendantsOf(rows) });
    const text = v.text || (answer === null ? '(AI 분석 못 받음 — 숫자만)' : '');
    return { head: snapshotHeadline(snap), analysis: { text, options: v.options }, dropped: v.dropped };
  }

  /** 판정 없이 분석과 대안만 — 시스템 점검 경고(커밋 압박)에 쓴다 */
  private async analyzeStandalone(situation: string):
      Promise<{ head: string; analysis: Analysis; dropped: string[] } | null> {
    const snap = await this.takeSnapshot('health');
    if (!snap) return null;
    const rows = await this.getProcessTable();
    const roles = classifyRoles(rows, { botPid: process.pid, pipelinePid: this.readPipelinePid() });
    const prompt = [
      '이 PC 의 시스템 점검이 메모리 압박을 알리려 한다. 도구 없이 아래 자료만으로 분석하고 사람이 고를 대안을 JSON 하나로 답한다.',
      '목적: 상시 작업(세나 봇과 그 세션 · 자정 · 정오 동기화)이 메모리 고갈로 넘어지지 않게 하면서, 사람이 일하는 것을 덜 잃는 쪽을 먼저 낸다.',
      `상황: ${situation}`,
      '',
      snapshotDigest(snap, roles),
      '',
      optionsInstructions(false),
    ].join('\n');
    const answer = this.opts.reviewer ? await this.opts.reviewer(prompt).catch(() => null) : null;
    return this.analysisFrom(snap, answer, rows, roles);
  }

  private async takeSnapshot(label: string): Promise<MemSnapshot | null> {
    const tool = this.opts.snapshotTool;
    if (!tool || !fs.existsSync(tool)) return null;
    try {
      const { stdout } = await execFileAsync(pythonCommand('python'), ['-X', 'utf8', tool, '--json', '--label', label],
        { timeout: 90_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      return JSON.parse(stdout) as MemSnapshot;
    } catch (e) {
      this.logger.warn('메모리 스냅샷 실패 — 분석 없이 경고', e as Error);
      return null;
    }
  }

  private loadGroups(): Record<string, OptionGroup> {
    try { return JSON.parse(fs.readFileSync(watchdogOptionsFile(), 'utf-8')) || {}; } catch { return {}; }
  }

  private saveGroup(id: string, g: OptionGroup | null): void {
    const all = this.loadGroups();
    if (g) all[id] = g; else delete all[id];
    const cut = Date.now() - 2 * 86_400_000;   // 이틀 지난 버튼은 버린다
    for (const [k, v] of Object.entries(all)) if (Date.parse(v.created) < cut) delete all[k];
    try {
      fs.mkdirSync(path.dirname(watchdogOptionsFile()), { recursive: true });
      fs.writeFileSync(watchdogOptionsFile(), JSON.stringify(all, null, 2), 'utf-8');
    } catch (e) {
      this.logger.warn('대안 버튼 상태 저장 실패 — 버튼이 「만료」로 답한다', e as Error);
    }
  }

  /**
   * 대안 버튼. 값은 `<그룹>:<번호>` 또는 `<그룹>:x`(그대로 둠). 실행 뒤 커밋을 다시 재서 그 줄에 붙이고
   * 남은 버튼만 다시 그린다 — 원래 메시지를 고친다(새 메시지면 버튼이 두 번 눌린다).
   */
  async handleOptionAction(value: string, messageTs: string): Promise<void> {
    const [gid, idxRaw] = value.split(':');
    const g = this.loadGroups()[gid];
    if (!g) {
      await this.updateMessage(messageTs, '이 대안은 만료(이틀 지남 또는 상태 파일을 못 읽음) — 실행 안 함').catch(() => {});
      return;
    }
    // 자동 종료가 아직 기다리면 Kill · Ignore · Exclude 를 지우지 않는다 — 지우면 타이머를 멈출 버튼이 없다
    const stillPending = () => g.pendingPid !== undefined && this.pendingKills.has(g.pendingPid);
    if (g.dismissed) return;
    if (idxRaw === 'x') {
      const g2 = { ...g, dismissed: true };
      this.saveGroup(gid, g2);
      await this.updateMessage(messageTs, `${g.prefix}\n${analysisText(g.head, g.analysis, g.results)}`,
        this.groupBlocks(gid, g2, stillPending())).catch(() => {});
      return;
    }
    const idx = Number(idxRaw);
    const o = g.analysis.options[idx];
    const busyKey = `${gid}:${idx}`;
    // 결과는 5초 뒤에 적히므로 그 사이 다시 누른 것은 여기서 막는다
    if (!o || g.results[idx] || this.optionBusy.has(busyKey)) return;
    this.optionBusy.add(busyKey);
    try {
      await this.runOption(gid, idx, o, messageTs, stillPending);
    } finally {
      this.optionBusy.delete(busyKey);
    }
  }

  private async runOption(gid: string, idx: number, o: MemOption, messageTs: string,
                          stillPending: () => boolean): Promise<void> {
    const before = (await this.getSystemCommitStatus())?.usagePct ?? null;
    let line: string;
    try {
      if (o.action === 'kill' || o.action === 'kill_tree') {
        // 통째 종료는 누르는 지금의 자손을 다시 본다 — 버튼은 이틀 살아 있고 그 사이 상시 작업이 그 밑에 뜰 수 있다
        const blocked = o.action === 'kill_tree' ? await this.protectedUnder(o.pid!) : '';
        const r = blocked ? null : this.killIfSameCreated(o.pid!, o.name!, o.ticks!, o.action === 'kill_tree');
        line = blocked ? `끄지 않음 — ${blocked}`
          : r === 'killed' ? `종료함 (${o.name} PID ${o.pid}${o.action === 'kill_tree' ? ', 자식 포함' : ''})`
            : r === 'gone' ? '이미 끝나 있었음'
              : r === 'recycled' ? `PID ${o.pid} 이 이제 다른 프로세스라 끄지 않음`
                : '종료 실패 — 권한이거나 확인이 안 됨';
        if (r === 'killed') this.onProcessKilled?.(o.pid!, o.name!);
      } else if (o.action === 'explorer' || o.action === 'watchers') {
        line = await this.runHealthFix(o.action, true);
      } else if (o.action === 'reboot') {
        // 재시작은 따로 두 단계 — 그 메시지로 바뀐다
        this.record({ phase: 'option', action: o.action, label: o.label });
        await this.handleRebootAsk(messageTs);
        return;
      } else {
        return;
      }
    } catch (e) {
      line = `실패 — ${(e as Error).message}`;
    }
    await new Promise(r => setTimeout(r, 5_000));   // 회수가 커밋에 반영될 시간
    const after = (await this.getSystemCommitStatus())?.usagePct ?? null;
    // 기다리는 5초 사이에 다른 대안이나 자동 종료가 묶음을 고쳤을 수 있다 — 다시 읽어 그 위에 적는다
    const g = this.loadGroups()[gid];
    if (!g) return;
    g.results[idx] = `${line} · 커밋 ${before ?? '?'}% → ${after ?? '?'}%`;
    this.saveGroup(gid, g);
    this.record({ phase: 'option', action: o.action, pid: o.pid ?? null, label: o.label, result: line, before, after });
    await this.updateMessage(messageTs, `${g.prefix}\n${analysisText(g.head, g.analysis, g.results)}`,
      this.groupBlocks(gid, g, stillPending()))
      .catch(e => this.logger.error('대안 결과로 메시지를 못 고침', e as Error));
  }

  /** 그 프로세스 밑에 지금 상시 작업(스탠리 · 동기화)이 있으면 그 사유. 프로세스 표를 못 읽으면 끄지 않는다 */
  private async protectedUnder(pid: number): Promise<string> {
    const rows = await this.getProcessTable();
    if (!rows.length) return '프로세스 표를 못 읽어 자식을 확인하지 못함';
    const roles = classifyRoles(rows, { botPid: process.pid, pipelinePid: this.readPipelinePid() });
    const hit = descendantsOf(rows)(pid).find(c => c === process.pid || ['host', 'stanley', 'pipeline'].includes(roles.get(c) || ''));
    return hit === undefined ? '' : `자식 PID ${hit} 이 상시 작업`;
  }

  private async sendKillConfirmation(target: Candidate, status: CommitStatus, route: Path,
                                     decision: Decision,
                                     extra: { head: string; analysis: Analysis } | null = null): Promise<void> {
    const delaySec = decision.delaySec;
    const text = t(route === 'runaway' ? 'watchdog.confirmProcess' : 'watchdog.confirm', this.locale, {
      committedMB: status.committedMB.toLocaleString(),
      limitMB: status.limitMB.toLocaleString(),
      pct: String(status.usagePct),
      pid: String(target.pid),
      name: target.name,
      commitMB: String(target.commitMB.toLocaleString()),
      processThresholdMB: this.processThresholdMB.toLocaleString(),
      minutes: String(Math.max(1, Math.round(delaySec / 60))),
    }) + '\n' + t('watchdog.review', this.locale, { source: decision.source, reason: decision.reason })
      + (target.role ? `\n역할: ${ROLE_LABEL[target.role]} — 폭주로 판정돼 예외적으로 종료 대상` : '');

    const blocks = [
      {
        type: 'section',
        text: { type: 'mrkdwn', text },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: '🔴 종료' },
            style: 'danger',
            action_id: 'watchdog_kill',
            value: String(target.pid),
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: '⏸️ 그대로 둠' },
            action_id: 'watchdog_ignore',
            value: String(target.pid),
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: '🚫 감시에서 빼기' },
            action_id: 'watchdog_exclude',
            value: String(target.pid),
          },
        ],
      },
    ];

    // 분석이 있으면 Kill · Ignore · Exclude 뒤에 분석과 대안을 붙인다 — 자동 종료 흐름은 그대로
    const messageTs = extra
      ? await this.sendWithOptions(text, extra, [blocks[1]], target.pid)
      : await this.sendMessage(text, blocks);

    // Auto-kill timer
    const timer = setTimeout(async () => {
      const pending = this.pendingKills.get(target.pid);
      if (!pending) return;
      this.pendingKills.delete(target.pid);

      // **쏘기 직전에 다시 잰다.** 그 사이 압박이 풀렸으면 쏘지 않는다 — 9/29 00:15 에는
      // 커밋이 이미 89.4% 로 기준 아래였는데 그대로 동기화 커밋 데몬을 죽였다.
      const interactive = target.role === 'interactive';
      const now = route === 'system'
        ? { usagePct: (await this.getSystemCommitStatus())?.usagePct ?? null, targetMB: null }
        : { usagePct: interactive ? (await this.getSystemCommitStatus())?.usagePct ?? null : null,
            targetMB: await this.getProcessMB(target.pid) };
      if (!stillWarranted(route, now, { thresholdPct: this.thresholdPct, processThresholdMB: this.processThresholdMB },
                          interactive)) {
        const shown = route === 'system' ? `커밋 ${now.usagePct ?? '측정 실패'}%` : `${now.targetMB ?? '측정 실패'} MB`;
        await this.updatePendingMessage(pending.messageTs,
          t('watchdog.cancelled', this.locale, { pid: String(target.pid), name: target.name, now: shown }),
        ).catch(() => {});
        this.record({ phase: 'cancel', route, pid: target.pid, name: target.name, now });
        this.logger.info(`자동 종료 취소 — ${target.name} (PID ${target.pid}) · ${shown}`);
        return;
      }

      // 그 사이 PID 가 재사용됐으면 쏘지 않는다.
      const outcome = this.killIfSame(target.pid, target.name, target.startTicks);
      const autoText = outcome === 'killed'
        ? t('watchdog.autoKill', this.locale, { pid: String(target.pid), name: target.name, commitMB: String(target.commitMB), minutes: String(Math.max(1, Math.round(delaySec / 60))) })
        : outcome === 'gone'
          ? t('watchdog.alreadyGone', this.locale, { pid: String(target.pid), name: target.name })
          : outcome === 'recycled'
            ? `PID ${target.pid} 은 이제 다른 프로세스 — ${target.name} 은 이미 끝남 · 종료 안 함`
            : `PID ${target.pid} (${target.name}) 자동 종료 실패.`;

      await this.updatePendingMessage(pending.messageTs, autoText).catch(e =>
        this.logger.error('Failed to update watchdog auto-kill message', e),
      );
      // 자동 종료 결과를 남긴다 — 전에는 로그에 없어 「죽였나 · 스스로 끝났나」를 가를 수 없었다
      this.record({ phase: 'auto-kill', route, pid: target.pid, name: target.name, mb: target.commitMB, outcome });
      this.logger.info(`자동 종료 ${outcome} — ${target.name} (PID ${target.pid}, ${target.commitMB} MB)`);

      if (outcome === 'killed') {
        this.onProcessKilled?.(target.pid, target.name);
        errorCollector.add('MemoryWatchdog', `Auto-killed ${target.name} (PID ${target.pid}, ${target.commitMB} MB) after ${delaySec}s timeout`);
      }
    }, delaySec * 1000);

    this.pendingKills.set(target.pid, {
      pid: target.pid,
      name: target.name,
      commitMB: target.commitMB,
      startTicks: target.startTicks,
      messageTs,
      timer,
    });

    this.logger.info(`Kill confirmation sent for ${target.name} (PID ${target.pid}, ${target.commitMB} MB)`);
  }

  /** 회차마다 상위 프로세스 크기를 적어 둔다 — 「계속 커지는가」가 폭주를 가르는 재료다. */
  private remember(processes: ProcessInfo[]): void {
    const seen = new Set<number>();
    for (const p of processes) {
      seen.add(p.pid);
      const h = this.history.get(p.pid);
      if (!h || h.ticks !== p.startTicks) {
        this.history.set(p.pid, { ticks: p.startTicks, mb: [p.commitMB] });
      } else {
        h.mb.push(p.commitMB);
        if (h.mb.length > 5) h.mb.shift();
      }
    }
    for (const pid of [...this.history.keys()]) if (!seen.has(pid)) this.history.delete(pid);
    for (const pid of [...this.waitedAt.keys()]) if (!seen.has(pid)) this.waitedAt.delete(pid);
  }

  private growth(pid: number): number | null {
    const h = this.history.get(pid);
    return h && h.mb.length > 1 ? h.mb[h.mb.length - 1] - h.mb[0] : null;
  }

  /** 기다리기로 한 폭주가 그 뒤 1GB 넘게 더 커지지 않았으면 다시 묻지 않는다(최대 30분). */
  private waitStillHolds(p: ProcessInfo): boolean {
    const w = this.waitedAt.get(p.pid);
    if (!w) return false;
    if (p.commitMB - w.mb >= 1024 || Date.now() - w.at > 30 * 60_000) {
      this.waitedAt.delete(p.pid);
      return false;
    }
    return true;
  }

  /** 전체 프로세스 표(부모 · 명령줄) — 판정할 때만 부른다(3분마다 부르기엔 무겁다). */
  private async getProcessTable(): Promise<ProcRow[]> {
    try {
      const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
      const { stdout } = await execAsync(`powershell -NoProfile -Command "${ps}"`,
        { timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
      const data = JSON.parse(stdout || '[]');
      return (Array.isArray(data) ? data : [data]).map((r: any) => ({
        pid: Number(r.ProcessId), ppid: Number(r.ParentProcessId),
        name: String(r.Name || '').replace(/\.exe$/i, ''), cmd: String(r.CommandLine || ''),
      }));
    } catch (e) {
      // 빈 표 = 계보를 모름. 부르는 쪽(`decide` 의 lineageKnown)이 시스템 경로 종료를 막는다 —
      // 모두 계보 밖으로 보이면 동기화 프로세스가 후보가 되기 때문이다.
      this.logger.warn('프로세스 표를 못 읽음', e as Error);
      return [];
    }
  }

  /** 자정 · 정오 파이프라인 러너 PID — 잠금 파일에서. 없거나 못 읽으면 null. */
  private readPipelinePid(): number | null {
    const f = this.opts.pipelineLockFile;
    if (!f) return null;
    try {
      const pid = Number(JSON.parse(fs.readFileSync(f, 'utf-8')).pid);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  private async getProcessMB(pid: number): Promise<number | null> {
    try {
      const { stdout } = await execAsync(
        `powershell -NoProfile -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.PM }"`,
        { timeout: 15_000, windowsHide: true },
      );
      const b = parseInt(stdout.trim(), 10);
      return Number.isFinite(b) ? Math.round(b / (1024 * 1024)) : null;
    } catch {
      return null;
    }
  }

  private record(ev: Record<string, unknown>): void {
    try {
      const f = watchdogEventsFile();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + '\n', 'utf-8');
    } catch (e) {
      this.logger.warn('감시기 판정 기록 실패', e as Error);
    }
  }

  /** 지금 시스템 커밋 비율 — 미리 띄우기 직전에 한 번 잰다(PowerShell 한 번). 못 재면 null. */
  async sampleCommitPct(): Promise<number | null> {
    return (await this.getSystemCommitStatus())?.usagePct ?? null;
  }

  private async getSystemCommitStatus(): Promise<CommitStatus | null> {
    // Cache commit limit (doesn't change without reboot/pagefile resize)
    if (this.cachedCommitLimitMB === 0) {
      const limit = await this.queryCommitLimit();
      if (limit === null) return null;
      this.cachedCommitLimitMB = limit;
    }

    const committed = await this.queryCommittedBytes();
    if (committed === null) return null;

    const usagePct = Math.round(committed / this.cachedCommitLimitMB * 1000) / 10;
    return { committedMB: Math.round(committed), limitMB: Math.round(this.cachedCommitLimitMB), usagePct };
  }

  private async queryCommitLimit(): Promise<number | null> {
    try {
      const { stdout } = await execAsync(
        'powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).TotalVirtualMemorySize"',
        { timeout: 10_000, windowsHide: true },
      );
      const kb = parseInt(stdout.trim(), 10);
      if (isNaN(kb)) return null;
      return kb / 1024; // KB → MB
    } catch (e) {
      this.logger.error('Failed to query commit limit', e);
      return null;
    }
  }

  private async queryCommittedBytes(): Promise<number | null> {
    try {
      // Use Get-CimInstance (faster than Get-Counter, no admin needed)
      const { stdout } = await execAsync(
        'powershell -NoProfile -Command "$os = Get-CimInstance Win32_OperatingSystem; $os.TotalVirtualMemorySize - $os.FreeVirtualMemory"',
        { timeout: 10_000, windowsHide: true },
      );
      const kb = parseInt(stdout.trim(), 10);
      if (isNaN(kb)) return null;
      return kb / 1024; // KB → MB
    } catch (e) {
      this.logger.error('Failed to query committed bytes', e);
      return null;
    }
  }

  private async getTopProcesses(count: number): Promise<ProcessInfo[]> {
    try {
      // StartTime 을 함께 걷는다 — 죽일 때 같은 프로세스인지 확인할 유일한 근거다.
      // 보호 프로세스는 StartTime 읽기가 거부되는데, 그건 0 으로 두고 죽이지 않는다.
      const ps = `Get-Process | Where-Object { $_.PM -gt 100MB } | Sort-Object PM -Descending | Select-Object -First ${count} | ForEach-Object { $tk = 0; try { $tk = $_.StartTime.Ticks } catch { }; '{0}|{1}|{2}|{3}' -f $_.Id, $_.Name, $_.PM, $tk }`;
      const { stdout } = await execAsync(
        `powershell -NoProfile -Command "${ps.replace(/"/g, '\\"')}"`,
        { timeout: 15_000, windowsHide: true },
      );
      const results: ProcessInfo[] = [];
      for (const raw of stdout.trim().split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const match = line.match(/^(\d+)\|(.+)\|(\d+)\|(\d+)$/);
        if (match) {
          results.push({
            pid: parseInt(match[1], 10),
            name: match[2],
            commitMB: Math.round(parseInt(match[3], 10) / (1024 * 1024)),
            startTicks: match[4],   // 문자열 그대로 — 숫자로 바꾸면 정밀도가 깨진다
          });
        }
      }
      return results;
    } catch (e) {
      this.logger.error('Failed to query top processes', e);
      return [];
    }
  }

  /**
   * **PID 만으로 쏘지 않는다.** 이 감시기는 후보를 잡아 두고 한참 뒤에 죽인다 —
   * 자동 종료는 기본 10분 뒤이고, 슬랙 버튼은 그 메시지가 남아 있는 한 언제든
   * 눌린다. 그 사이에 대상이 스스로 끝나고 Windows 가 같은 번호를 다른 프로세스에
   * 내주면, PID 로 쏜 `SIGKILL`/`taskkill /F` 가 그것을 맞힌다.
   *
   * 이름과 시작시각이 잡아 둘 때와 같을 때만 죽인다. 시작시각을 못 읽었으면(0)
   * 신원 확인이 안 된 것이라 죽이지 않는다.
   *
   * 반환값은 무슨 일이 있었는지 그대로 낸다 — 예전에는 `taskkill` 이 도는 데
   * 성공했는지만 봐서, 이미 사라진 것도 「죽였다」로 보고했다.
   */
  private killIfSame(pid: number, name: string, startTicks: string):
      'killed' | 'gone' | 'recycled' | 'failed' {
    if (!startTicks || startTicks === '0') return 'recycled';   // 확인 못 한 것은 건드리지 않는다
    try {
      const check = require('child_process').execSync(
        `powershell -NoProfile -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; `
        + `if (-not $p) { 'gone' } else { $tk = 0; try { $tk = $p.StartTime.Ticks } catch { }; `
        + `if ($p.Name -ne '${name.replace(/'/g, "''")}' -or $tk -ne ${startTicks}) { 'recycled' } else { 'same' } }"`,
        { timeout: 15_000, encoding: 'utf-8', windowsHide: true },
      ).toString().trim();
      if (check === 'gone') return 'gone';
      if (check !== 'same') return 'recycled';
    } catch {
      return 'failed';   // 확인 자체가 실패했으면 쏘지 않는다
    }
    return this.killProcess(pid) ? 'killed' : 'failed';
  }

  /**
   * 대안 버튼용 — 스냅샷의 생성 시각(CIM, 마이크로초 단위)과 지금 프로세스의 시작 시각(100ns)을 10ms 안에서
   * 맞대 같은 프로세스일 때만 끈다. `tree` 면 자식까지(`taskkill /T`).
   */
  private killIfSameCreated(pid: number, name: string, ticks: string, tree: boolean):
      'killed' | 'gone' | 'recycled' | 'failed' {
    if (!Number.isInteger(pid) || !/^\d{10,}$/.test(ticks || '')) return 'recycled';
    try {
      const check = require('child_process').execSync(
        `powershell -NoProfile -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; `
        + `if (-not $p) { 'gone' } else { $tk = 0; try { $tk = $p.StartTime.Ticks } catch { }; `
        + `if ($p.Name -ne '${name.replace(/\.exe$/i, '').replace(/'/g, "''")}' -or [math]::Abs($tk - ${ticks}) -gt 100000) `
        + `{ 'recycled' } else { 'same' } }"`,
        { timeout: 15_000, encoding: 'utf-8', windowsHide: true },
      ).toString().trim();
      if (check === 'gone') return 'gone';
      if (check !== 'same') return 'recycled';
    } catch {
      return 'failed';
    }
    if (!tree) return this.killProcess(pid) ? 'killed' : 'failed';
    try {
      require('child_process').execSync(`taskkill /PID ${pid} /T /F`, { timeout: 20_000, stdio: 'ignore', windowsHide: true });
      return 'killed';
    } catch {
      return 'failed';
    }
  }

  private killProcess(pid: number): boolean {
    try {
      process.kill(pid, 'SIGKILL');
      return true;
    } catch {
      // process.kill failed (might be elevated or already dead), try taskkill
      try {
        require('child_process').execSync(`taskkill /PID ${pid} /F`, {
          timeout: 10_000,
          stdio: 'ignore',
          windowsHide: true,
        });
        return true;
      } catch {
        this.logger.warn(`Failed to kill PID ${pid} — process may have already exited`);
        return false;
      }
    }
  }

  private async isProcessAlive(pid: number): Promise<boolean> {
    try {
      process.kill(pid, 0); // Signal 0 = check existence
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === 'EPERM';   // 권한이 없을 뿐 살아 있음
    }
  }

}
