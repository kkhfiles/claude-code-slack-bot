/**
 * 스크립트가 먼저 끝내는 분석 종류 — 일은 모델 없이 끝까지 하고, 새로 이상이 생긴 회차만 모델을 부른다
 * (2026-12-26 실장님 「왜 하는지 목적에 따라 알아서 처리할것들은 알아서 해줘」, work-assistant TSK-141.199).
 *
 * 전에는 자료 갱신과 백업도 Claude 세션이 끝나기를 기다렸다. 최근 8주 가운데 여섯 번 한도에 걸려 네 번은 월요일로 밀렸다.
 * 스크립트의 약속은 `mycelium/batch/weekly_script.py` 머리말 — 마지막 줄이 JSON 하나다.
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pythonCommand } from './python-command';

export interface ScriptFirstConfig { enabled?: boolean; timeoutMinutes?: number }
export interface ScriptFirstResult { ok: boolean; needsModel: boolean; reasons: string[]; why?: string }

export function scriptFirstOn(cfg: { scriptFirst?: unknown } | undefined): ScriptFirstConfig | null {
  const s = cfg?.scriptFirst as ScriptFirstConfig | undefined;
  return s?.enabled === true ? s : null;
}

/** 마지막 JSON 줄을 읽는다. 못 읽으면 실패이고 모델이 본다 — 조용히 「이상 없음」으로 넘기지 않는다. */
export function parseScriptResult(stdout: string, code: number | null): ScriptFirstResult {
  for (const line of stdout.trim().split('\n').reverse()) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const r = JSON.parse(line);
      if (typeof r?.needsModel !== 'boolean' || typeof r?.ok !== 'boolean') continue;
      return { ok: r.ok, needsModel: r.needsModel || !r.ok || code !== 0, reasons: Array.isArray(r.new) ? r.new.map(String) : [] };
    } catch { /* 다음 줄 */ }
  }
  return { ok: false, needsModel: true, reasons: [], why: `결과 줄 없음(종료 코드 ${code})` };
}

/** 한도가 막힌 뒤 이 종류를 지금 할까 — 스크립트 종류는 모델이 필요 없으니 계속 가고, 나머지는 재시도로 미룬다. */
export function groupStepAfterLimit(cfg: { scriptFirst?: unknown } | undefined, stopped: boolean): 'run' | 'defer' {
  return stopped && !scriptFirstOn(cfg) ? 'defer' : 'run';
}

/** 그 회차의 기록 — 모델이 필요했나. 기록이 없거나 못 읽으면 null. */
export function scriptRecord(workingDir: string, slot: string, type: string): { needsModel: boolean } | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(workingDir, 'reports', 'pipeline-runs', `${slot}-weekly-${type}.json`), 'utf-8'));
    return { needsModel: r?.needs_model !== false };
  } catch { return null; }
}

export function runScriptFirst(
  o: { type: string; slot: string; out: string; workingDir: string; timeoutMinutes: number; killTree?: boolean; env?: Record<string, string>; argv?: string[] },
): Promise<ScriptFirstResult> {
  return new Promise((resolve) => {
    const argv = o.argv ?? ['-X', 'utf8', '-m', 'batch.weekly_script', '--type', o.type, '--date', o.slot, '--out', o.out];
    let out = ''; let done = false;
    const finish = (r: ScriptFirstResult) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const child = spawn(pythonCommand(), argv, {
      cwd: path.join(o.workingDir, 'mycelium'), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', ...(o.env ?? {}) },
    });
    const timer = setTimeout(() => {
      // 자식(조직도 반영, 상태 측정)까지 내린다. 떨어져 나간 러너가 있는 종류는 파이썬만 — 러너는 끝까지 가야 한다
      if (o.killTree && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else child.kill();
      finish({ ok: false, needsModel: true, reasons: [], why: `시간 초과 ${o.timeoutMinutes}분` });
    }, o.timeoutMinutes * 60_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { out = (out + d).slice(-200_000); });
    child.on('error', (e) => finish({ ok: false, needsModel: true, reasons: [], why: e.message }));
    child.on('close', (code) => finish(parseScriptResult(out, code)));
  });
}
