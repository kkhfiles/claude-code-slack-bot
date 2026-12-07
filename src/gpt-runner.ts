/**
 * GPT 크레딧 도구 실행기 — 예약 분석을 Claude 세션 대신 GPT API 크레딧으로 돌리는 칸(2026-12-07 실장님 결정 GPT사용처
 * 「도구실행기까지」).
 *
 * 실행기 본체는 llm-playbook 의 `openai_tools`(Responses API 위 작은 도구 루프)다. 봇은 명세를 파일로 넘기고 결과 JSON 만 받는다.
 * 키와 오늘 예산은 그쪽 크레딧 장부(물길 workdays, biz 키)가 정한다 — 여기서 다시 판단하지 않는다.
 *
 * - **켜는 문** — 분석 종류마다 `assistant/config.json` 의 `analysis.types.<종류>.gptRunner.enabled`(안 적으면 꺼짐)
 * - **도구 범위** — 같은 칸의 `commands`(셸 없이 실행할 인자 배열 접두사), `readRoots`(작업 폴더 밖 읽을 폴더). 쓰기는 그 종류의
 *   쓰기 허용 폴더(`writablePaths` + 회차 임시 파일 폴더)만
 * - **결과 규칙** — `ok` 면 그 결과. 아니고 쓰기가 0 번이면 `null`(원래 길 Claude 세션). 쓰기가 돌았거나 몇 번인지 모르면 실패
 *   결과(다시 안 돌림 — 그 쓰기가 두 번 된다, `spawnOrFallback` 과 같은 규칙)
 */
import { execSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { withoutApiKey } from './child-env';
import { pythonCommand } from './python-command';

/** `analysis.types.<종류>.gptRunner` 칸. */
export interface GptRunnerConfig {
  enabled?: boolean;
  commands?: { argv: string[]; writes?: boolean; dry?: boolean }[];
  readRoots?: string[];
  maxUsd?: number;
}

/** 실행기 명세 — 이름은 파이썬 쪽(`openai_tools` 머리말 「명세」)과 같다. */
export interface GptRunSpec {
  label: string;
  prompt: string;
  system?: string;
  model: string;
  cwd: string;
  read_roots?: string[];
  write_roots?: string[];
  commands?: GptRunnerConfig['commands'];
  env?: Record<string, string>;
  max_usd?: number;
  timeout_s?: number;
  trace?: string;
}

/** 실행기 결과. `write_calls` 가 없으면 몇 번 썼는지 모른다(결과 파일 없음). */
export interface GptRunResult {
  status: string;
  why?: string;
  text?: string;
  model?: string;
  cost_usd?: number;
  turns?: number;
  tool_calls?: number;
  write_calls?: number;
  billing?: string;
}

/** 띄울 명령 — **검사가 가짜 실행기를 끼우는 문**이 `GPT_RUNNER_CMD`(JSON 배열)다. */
function runnerCommand(): string[] {
  const raw = process.env.GPT_RUNNER_CMD;
  if (raw) {
    try {
      const a = JSON.parse(raw);
      if (Array.isArray(a) && a.length && a.every((x) => typeof x === 'string' && x)) return a;
    } catch { /* 깨진 값 — 기본으로 */ }
  }
  const py = pythonCommand(process.env.GPT_RUNNER_PYTHON || process.env.LADDER_PYTHON || 'python');
  return [py, '-X', 'utf8', '-m', 'llm_playbook.backends.openai_tools'];
}

function readResult(file: string): GptRunResult | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return v && typeof v.status === 'string' ? v : null;
  } catch {
    return null;
  }
}

/**
 * 실행기를 한 번 띄운다. 명세는 파일로(프롬프트가 길고 사람 말이 인자에 안 실리게), 셸 없이.
 * `timeoutMs` 를 넘기면 트리째 죽이고, 결과 파일에 남은 진행 기록(status running)을 돌려준다.
 */
export async function runGptTools(spec: GptRunSpec, timeoutMs: number): Promise<GptRunResult> {
  const id = Math.random().toString(16).slice(2, 10);
  const sf = path.join(os.tmpdir(), `gpt-runner-${id}.spec.json`);
  const of = path.join(os.tmpdir(), `gpt-runner-${id}.out.json`);
  fs.writeFileSync(sf, JSON.stringify(spec), 'utf-8');
  const [bin, ...pre] = runnerCommand();
  try {
    const run = await new Promise<{ code: number; stderr: string; timedOut: boolean }>((resolve) => {
      let proc: ReturnType<typeof spawn>;
      try {
        proc = spawn(bin, [...pre, '--spec', sf, '--out', of], {
          stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: true,
          env: withoutApiKey({ ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' }),
        });
      } catch (err) {
        resolve({ code: -1, stderr: String(err), timedOut: false });
        return;
      }
      let err = '';
      let timedOut = false;
      proc.stderr?.setEncoding('utf8');
      proc.stderr?.on('data', (c: string) => { err = (err + c).slice(-4000); });
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (process.platform === 'win32' && proc.pid) execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
          else proc.kill('SIGKILL');
        } catch { /* 이미 끝났다 */ }
      }, timeoutMs);
      proc.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stderr: err + String(e), timedOut }); });
      proc.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stderr: err, timedOut }); });
    });
    const r = readResult(of);
    if (!r) {
      // 결과 파일이 없음 = 첫 요청 전에 끝났다(실행기는 시작하자마자 진행 기록을 쓴다) — 도구가 안 돌았다
      return { status: 'failed', why: `실행기 결과 없음(rc ${run.code}) ${run.stderr.trim().slice(-300)}`, write_calls: 0 };
    }
    if (run.timedOut) return { ...r, status: 'timeout', why: `봇 시간 상한 ${Math.round(timeoutMs / 1000)}초` };
    return r;
  } finally {
    for (const f of [sf, of]) { try { fs.unlinkSync(f); } catch { /* 없음 */ } }
  }
}
