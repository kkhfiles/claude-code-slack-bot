/**
 * 약속잡기(2026-12-09 실장님 결정) — 세나 DM 차례가 성공으로 끝난 뒤 답 전문에서 미루는 말을 찾아, 걸리면 같은 세나 세션에
 * 한 차례를 더 넣는다. 그 차례에서 세나는 지금 할 수 있으면 하고, 아니면 약속으로 적거나 결정으로 올린다.
 *
 * 왜 — 세나가 그 차례에 할 수 있는 일을 「내일 지울게요」처럼 미루고 아무도 챙기지 않았다(진단
 * `P:/d/sena-turn-depth-20261208/diagnosis.md` 「차례 구조」). 차례가 끝나면 세나가 스스로 다음 차례를 걸 장치가 없다.
 *
 * **판정과 다시 넣을 말은 파이썬이 정한다**(work-assistant `bin/sena_defer.py check --file <답 파일>`). 봇은 나르기만 한다 —
 * 낱말 목록을 여기 두면 규칙이 두 곳으로 갈라져 한쪽이 낡는다. 계약: 표준 출력 JSON 한 줄
 * `{"hit": bool, "phrases": [..], "prompt": ".."}`, rc 0. rc 가 0이 아니거나 JSON 이 깨지면 「안 걸림」 — 실패가 답을 막지 않는다.
 *
 * **스위치** `~/.claude/state/stanley/sena-switches.json` 의 `"defer_catch": true` 일 때만(파이썬 `sena_results.switch` 와 같은 규칙 —
 * 파일이 없거나 못 읽거나 값이 true 가 아니면 꺼짐). 차례마다 새로 읽는다 — 켜고 끄는 데 봇 재시작이 필요 없다.
 *
 * 되풀이 금지 — 다시 넣은 차례(`deferFollow`)의 답은 다시 검사하지 않는다(`deferAnswer` 가 빈 글을 돌려줌). 그래서 사람 말
 * 하나에 다시 넣기는 많아야 한 번이다. 실장님의 새 말이 오면 새 말이 이긴다(`slack-handler.ts` 의 `deferSeq`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isQuietReply } from './dm-fallback';
import { runTasks } from './work-assistant';

export const DEFER_SWITCH = 'defer_catch';
const CHECK_TIMEOUT_MS = 20_000;
/** 활동 기록에 남기는 걸린 문장 하나의 상한 */
export const PHRASE_MAX = 120;

export function switchesFile(): string {
  const state = process.env.WORK_ASSISTANT_STATE || path.join(os.homedir(), '.claude', 'state');
  return path.join(state, 'stanley', 'sena-switches.json');
}

/** 스위치가 켜졌나 — 파일이 없거나 못 읽거나 값이 `true` 가 아니면 꺼짐. */
export function deferCatchOn(file = switchesFile()): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return !!v && typeof v === 'object' && v[DEFER_SWITCH] === true;
  } catch {
    return false;
  }
}

/** 차례가 어떻게 끝났나 — 검사할 차례인지 가르는 데 쓰는 것만. */
export interface DeferTurnFacts {
  isDM: boolean;
  /** 사람이 친 DM 이 아님(판, 메일, 서랍, 다시 돌리기 등 봇이 넣은 차례) */
  pushed: boolean;
  drawer: boolean;
  replay: boolean;
  /** 이 차례가 약속잡기로 다시 넣은 차례 — 다시 검사하지 않는다 */
  deferFollow: boolean;
  approvalResume: boolean;
  planMode: boolean;
  resumeCmd: boolean;
  /** 오류 결과, 던진 오류, 한도나 보류, 사람이 끊음, 대체 엔진이 받음, Claude 를 건너뜀, 허락 버튼을 기다림 */
  failed: boolean;
  /** 이 차례에 실장님께 보낸 답(보낸 순서) */
  answers: string[];
}

/**
 * 검사할 답 전문 — 검사할 차례가 아니면 빈 글. 사람이 슬랙 DM 에 친 말로 시작해 Claude 가 끝까지 답한 차례만 본다.
 * 서랍 차례는 안 본다 — 서랍 답은 차례가 끝난 뒤 `askFromDrawer` 가 그 서랍 차례에 한 번 쓰고 끝나서, 다시 넣은 차례의
 * 답을 실을 곳이 없다(이어 쓰는 길 `append-approval` 은 도구 허락 번호만 받음).
 */
export function deferAnswer(f: DeferTurnFacts): string {
  if (!f.isDM || f.pushed || f.drawer || f.replay || f.deferFollow || f.approvalResume || f.planMode || f.resumeCmd || f.failed) {
    return '';
  }
  const said = f.answers.map((a) => a.trim()).filter((a) => a && !isQuietReply(a));
  return said.join('\n\n');
}

export interface DeferVerdict {
  hit: boolean;
  phrases: string[];
  prompt: string;
}

const MISS: DeferVerdict = { hit: false, phrases: [], prompt: '' };

/** 파이썬 출력 한 줄을 읽는다 — 모양이 어긋나면 「안 걸림」. */
export function parseVerdict(code: number, stdout: string): DeferVerdict {
  if (code !== 0) return MISS;
  const line = stdout.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  try {
    const v = JSON.parse(line);
    if (!v || typeof v !== 'object' || v.hit !== true) return MISS;
    const prompt = typeof v.prompt === 'string' ? v.prompt.trim() : '';
    if (!prompt) return MISS;
    const phrases = Array.isArray(v.phrases) ? v.phrases.filter((p: unknown) => typeof p === 'string') : [];
    return { hit: true, phrases, prompt };
  } catch {
    return MISS;
  }
}

/**
 * 답 전문을 파이썬에 넘겨 판정을 받는다. 글은 임시 파일(UTF-8)로 넘긴다 — 인자로 주면 셸 길이와 기호에 걸린다.
 * 무엇이 터져도 「안 걸림」이다.
 */
export async function checkDefer(answer: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<DeferVerdict> {
  if (!answer.trim()) return MISS;
  let dir: string | undefined;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sena-defer-'));
    const file = path.join(dir, 'answer.txt');
    fs.writeFileSync(file, answer, 'utf-8');
    const { code, stdout } = await runTasks(['check', '--file', file], timeoutMs, 'bin/sena_defer.py');
    return parseVerdict(code, stdout);
  } catch {
    return MISS;
  } finally {
    if (dir) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 지우지 못해도 임시 폴더 */ }
    }
  }
}

/** 활동 기록용 — 걸린 문장마다 앞 120자. */
export function clipPhrases(phrases: string[], max = PHRASE_MAX): string[] {
  return phrases.map((p) => {
    const one = p.replace(/\s+/g, ' ').trim();
    return one.length > max ? one.slice(0, max) : one;
  });
}
