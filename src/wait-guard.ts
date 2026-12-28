/**
 * 답 차례 안에서 오래 기다리는 셸 명령을 막는 훅 — 사고 ic-20261223-3 (TSK-141.153).
 *
 * 12/18 17:24 DM 답이 237초 걸렸고, 가장 큰 단일 원인은 작업을 띄운 뒤 `sleep 45` 로 기다린 것이었다(시작 기록은 2초 안에
 * 나와 있었음). 12월 세나 대화 세션의 셸 명령 804개를 보니 같은 일이 여덟 번 있었다 — `sleep 45`, `60`, `75` 와 10초씩 50번
 * 도는 반복문. 그동안 실장님은 답을 못 받으신다.
 *
 * - **막는 것** — 앞에서 도는(foreground) Bash, PowerShell 명령이 가장 오래 기다리면 `WAIT_LIMIT_S` 초 이상일 때.
 *   반복문은 횟수를 곱하고, 끝이 없는 반복(while, until)은 도구 제한 시간까지 기다리는 것으로 본다
 * - **안 막는 것** — 짧은 확인, `run_in_background`, `&` 로 뒤에 보낸 기다림, 따옴표와 히어독 안의 글(파일로 쓰는 코드,
 *   업무 기록 문장). 횟수를 모르는 목록 반복은 한 번으로 센다. 못 가르면 보내는 쪽이다
 * - **스위치** — `sena-switches.json` 의 `"wait_guard": true` 일 때만. 부를 때마다 읽으므로 끄면 바로 예전대로 돈다
 */
import { controlOn } from './control-switch';
import { LABEL_HOOKS } from './internal-labels';
import { outwardAskHook } from './outward-ask';
import { Logger } from './logger';

const logger = new Logger('WaitGuard');

export const WAIT_GUARD = 'wait_guard';
export const WAIT_LIMIT_S = 30;
/** Claude Code 의 Bash 기본 제한 시간(초) — `timeout` 을 안 적은 명령은 여기서 끊긴다. */
const DEFAULT_TIMEOUT_S = 120;

const UNIT: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, ms: 0.001 };

/** 뒤따르는 글이 이 명령을 뒤로 보내나 — 같은 줄 안에서 `;` 전에 `&` 로 끝남(`> a.log 2>&1 &`, `&& 다음 &`). */
const TO_BACKGROUND = /^(?:[^;&|\n]|&&|\|+|>&|&>)*&(?![&>])/;

/** `( … ) &` 묶음을 걷어 낸다 — 안에 `$( … )` 가 있어도 짝을 맞춘다. */
function dropBackgroundGroups(s: string): string {
  const open: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') open.push(i);
    if (s[i] !== ')' || !open.length) continue;
    const from = open.pop()!;
    if (s[from - 1] !== '$' && TO_BACKGROUND.test(s.slice(i + 1))) {
      s = `${s.slice(0, from)}:${s.slice(i + 1)}`;
      i = from;
    }
  }
  return s;
}

/** 히어독 본문, 따옴표 안, 뒤로 보낸 묶음을 걷어 낸 명령 — 실제로 앞에서 도는 것만 남긴다. */
function bare(command: string): string {
  const lines = command.split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1/g)) {
      while (++i < lines.length && lines[i].trim() !== m[2]);
    }
  }
  return dropBackgroundGroups(kept.join('\n').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""'));
}

/** `for` 머리에서 도는 횟수 — 모르면 1. */
function times(head: string): number {
  const seq = /\$\(\s*seq\s+(?:(\d+)\s+)?(\d+)\s*\)/.exec(head) || /\{(\d+)\.\.(\d+)\}/.exec(head);
  if (seq) return Math.max(0, Number(seq[2]) - Number(seq[1] ?? 1) + 1);
  const c = /^for\s*\(\([^)]*<(=?)\s*(\d+)/.exec(head);
  if (c) return Number(c[2]) + (c[1] ? 1 : 0);
  const list = /\bin\s+([^;\n]*)/.exec(head)?.[1] ?? '';
  return /[$*?`{]/.test(list) ? 1 : Math.max(1, list.trim().split(/\s+/).length);
}

const TOKEN = new RegExp(
  String.raw`(?<=(?:^|[;&|\n({])\s*|\b(?:do|then|else)\s+)`
  + String.raw`(?:(for)\b(?:\s*\(\([^\n]*?\)\)|[^;\n]*)|(while|until)\b(?:\s+IFS=\S*)?(\s+read\b)?|(done)\b`
  + String.raw`|sleep\s+(\d*\.?\d+)([smh]?)\b`
  + String.raw`|Start-Sleep\s+(?:-(Seconds|s|Milliseconds|m)\s+)?(\d*\.?\d+))`, 'g');

/** 이 도구 호출이 앞에서 가장 오래 기다릴 수 있는 시간(초). 기다림이 없으면 0. */
export function waitSeconds(input: any): number {
  if (typeof input?.command !== 'string' || input.run_in_background) return 0;
  const command = bare(input.command);
  const loops: { n: number; before: number }[] = [];   // 도는 횟수와, 그 반복 전까지의 합
  let total = 0;
  for (const m of command.matchAll(TOKEN)) {
    const [text, isFor, loop, reads, done, sleep, unit, psUnit, psSleep] = m;
    const background = () => TO_BACKGROUND.test(command.slice(m.index! + text.length));
    if (isFor) loops.push({ n: times(text), before: total });
    else if (loop) loops.push({ n: reads ? 1 : Infinity, before: total });   // `while read` 는 줄 수만큼 — 횟수를 모름
    else if (done) {
      const l = loops.pop();
      if (l && background()) total = l.before;
    } else {
      const s = sleep ? Number(sleep) * UNIT[unit] : Number(psSleep) * (/^m/i.test(psUnit ?? '') ? 0.001 : 1);
      if (s > 0 && !background()) total += loops.reduce((a, l) => a * l.n, s);
    }
  }
  const cap = Number(input.timeout) > 0 ? Number(input.timeout) / 1000 : DEFAULT_TIMEOUT_S;
  return Math.min(total, cap);
}

function reason(s: number): string {
  return [
    `[봇 점검] 이 명령은 답 차례 안에서 길게는 ${Math.round(s)}초를 기다려서 실행하지 않았어요. 그동안 실장님은 답을 못 받으세요.`,
    '- 명령에 다른 일이 섞여 있었으면 기다림만 빼고 다시 부르세요(아무것도 실행되지 않았어요)',
    '- 작업이 시작됐는지만 볼 것이면 10초 안에서 짧게 되풀이해 보세요 — for i in $(seq 20); do <확인> && break; sleep 0.5; done',
    '- 끝나야 알 수 있는 것이면 지금까지 확인한 것으로 먼저 답하고, 나중에 볼 일은 그 시각으로 예약하세요 — '
      + 'python -X utf8 P:/github/work-assistant/bin/stanley_send.py --at "YYYY-MM-DD HH:MM" --new claude --dir <폴더> --text "…"',
    '이 점검 얘기는 답에 쓰지 않아요.',
  ].join('\n');
}

/** SDK PreToolUse 훅 — 스위치가 꺼졌거나 짧은 기다림이면 그대로 보낸다. */
export async function waitGuardHook(input: any, on: () => boolean = () => controlOn(WAIT_GUARD)): Promise<Record<string, unknown>> {
  try {
    if (input?.hook_event_name !== 'PreToolUse' || !['Bash', 'PowerShell'].includes(input.tool_name)) return {};
    const s = waitSeconds(input.tool_input);
    if (s < WAIT_LIMIT_S || !on()) return {};
    logger.info('답 차례 안의 긴 기다림을 막았습니다', { seconds: Math.round(s) });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason(s) } };
  } catch (error) {
    logger.warn('기다림 점검 실패 — 그대로 보냅니다', { error: String(error) });
    return {};
  }
}

/** 세나 DM 세션에 얹는 훅 전부 — 늘 같은 객체라 미리 띄우기 지문이 안 흔들린다. SDK 가 넘기는 둘째 인자(도구 번호)는 버린다. */
export const DM_HOOKS = { ...LABEL_HOOKS, PreToolUse: [
  { matcher: 'Bash|PowerShell', hooks: [(input: any) => waitGuardHook(input)] },
  { matcher: 'mcp__.*', hooks: [(input: any) => outwardAskHook(input)] },
] };
