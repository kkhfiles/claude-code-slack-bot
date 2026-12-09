import * as fs from 'fs';
import * as path from 'path';
import SESSION_ENV from './session-env.json';

const SESSION_NAMES = new Set(SESSION_ENV.names.map((n) => n.toUpperCase()));

/**
 * 봇을 띄운 Claude Code · Codex · agy 세션이 남긴 변수인가 — 자식에게 넘기면 사람이 보는 세션의 자식으로 잡히고
 * 그 세션의 메시지 통로를 자기 것으로 안다. pm2 데몬과 앱이 세션에서 띄워져 이 변수를 들고 있었다(2026-11-02 확인).
 * **접두사로 통째 빼지 않는다** — `CLAUDE_CODE_USE_BEDROCK`(`config.ts`) · `CODEX_QUOTA_PYTHON`(`codex-quota.ts`)처럼
 * 봇이 읽는 같은 접두사 변수가 있다. 목록 정본은 `session-env.json`(재시작 스크립트도 같은 파일을 읽는다).
 * **과금 키(`ANTHROPIC_API_KEY` · `ANTHROPIC_AUTH_TOKEN`)도 이 목록에 있다**(2026-12-01) — 키가 든 셸에서 재시작하자 pm2 저장 환경에
 * 박혀, 봇이 부르는 세나 한 시간 점검(파이썬 공통 입구)이 「구독 길 거부」로 11/30 20시부터 하루 가까이 멈췄다. 크레딧 키는
 * 장부의 키 파일에서 `withApiKey` 가 따로 넣으므로 영향 없다. 구독 토큰(`CLAUDE_CODE_OAUTH_TOKEN`)은 봇이 써야 해서 안 뺀다.
 * **`CODEX_HOME` 도 있다**(2026-12-07 ic-20261207-4) — pm2 저장 환경에 크레딧 Codex 홈(`codex-credit\biz`)이 들어 있어(어디서
 * 들어왔는지는 확인 안 함) 세나 예약과 지시의 `codex queue` 가 실장님 대화가 없는 크레딧 데몬에 물어 하루 네 번 「들어갔는지 모름」으로
 * 끝났다. 크레딧 Codex 는
 * llm-playbook `codex_sdk` 가 자식 환경에 홈을 따로 넣으므로 영향 없다.
 */
export function isSessionEnv(name: string): boolean {
  const k = name.toUpperCase();
  return SESSION_NAMES.has(k) || SESSION_ENV.prefixes.some((p) => k.startsWith(p));
}

/**
 * 봇이 띄우는 Claude Code 세션(SDK · CLI 두 길)에 넘길 환경 변수 — **API 키는 늘 뺀다.** 세션이 남긴 변수(`isSessionEnv`)도 뺀다.
 *
 * 2026-10-14 사용자 결정으로 「API 키로 계속」을 걷었다 — 한도에 걸리면 엔진 폴백과
 * 보류 재실행이 대신한다. 그런데 PC 환경 변수에 키가 남아 있으면 세션이 구독 토큰 대신
 * 그 키로 **말없이 과금된다.** 키를 넣는 길을 지우는 것만으로는 안 막혀서 나가는 문에서 뺀다.
 *
 * 윈도우의 환경 변수 이름은 대소문자를 안 가리므로 대문자로 맞춰 견준다.
 * 두 길이 이 함수를 부르는지는 `npm run check:noaccounts` 가 본다.
 */
export function withoutApiKey(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.toUpperCase() === 'ANTHROPIC_API_KEY' || isSessionEnv(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * 세나(업무 비서 폴더에서 도는 세션)는 Claude 자동 메모리를 쓰지도 읽지도 않는다 — 2026-11-11 실장님 「쓸데없는 건 막도록 하고,
 * 명확한 것만 세나가 직접 관리하고 기억하도록」. 세나의 기억은 일지, 장부, 판단 기록이다(work-assistant `docs/sena-agency.md`).
 *
 * 까닭 — 그 메모리는 같은 폴더의 터미널 세션이 모두 읽는다. 운영과 같은 조건의 실험(E8)에서 실장님 한 문장을 받은 세션이 장부 대신
 * 메모리 파일을 만들며 하지 않은 규칙을 덧붙였다(3번 중 1번). 이 변수를 준 세션은 3번 다 메모리를 안 쓰고 장부에 적었고, 메모리
 * 색인도 읽지 않았다(`P:/d/autonomy-lab/e8/results.md`). 다른 폴더의 세션은 그대로 둔다.
 */
export function withoutAutoMemory(env: Record<string, string>, cwd: string | undefined, root: string | undefined): Record<string, string> {
  if (!cwd || !root) return env;
  const norm = (p: string) => {
    const r = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(cwd) === norm(root) ? { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : env;
}

/** 비서 규칙 파일의 자리 — 업무 비서 폴더 기준(2026-12-09 지시문분리). */
export const SECRETARY_REL = path.join('prompts', 'secretary');

/**
 * 업무 비서 폴더에서 도는 세션에 실을 비서 규칙 폴더 — 아니면 null(2026-12-09 실장님 결정 지시문분리 「시험후적용」).
 *
 * 비서 동작 절(트리거, 되묻기, 체크인, 열과 재촉 등)을 루트 `CLAUDE.md` 에서 `prompts/secretary/CLAUDE.md` 로 옮겼다 —
 * 개발 세션과 세나 실행기에는 안 실리고(세션마다 약 1.7만 토큰), 봇이 그 폴더에서 띄우는 세션에만 추가 폴더로 싣는다.
 * 추가 폴더의 CLAUDE.md 는 `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` 일 때만 실린다 — 새 세션, 이어 가는 세션, 압축 뒤
 * 모두 실리고 변수가 없으면 안 실림(12/09 이 SDK 0.3.300 과 시스템 claude.exe 로 실측, 하위 폴더도 같음). 파일이 없으면 null —
 * 나누기 전 저장소에서는 아무것도 안 바뀐다.
 */
export function secretaryDir(cwd: string | undefined, root: string | undefined): string | null {
  if (!cwd || !root) return null;
  if (withoutAutoMemory({}, cwd, root).CLAUDE_CODE_DISABLE_AUTO_MEMORY !== '1') return null;
  const dir = path.join(root, SECRETARY_REL);
  return fs.existsSync(path.join(dir, 'CLAUDE.md')) ? dir : null;
}

/** 비서 규칙 전문 — Codex 대체 차례처럼 추가 폴더를 못 읽는 엔진에 시스템 글로 붙인다. 없으면 빈 글. */
export function secretaryNote(root: string | undefined): string {
  if (!root) return '';
  try {
    return fs.readFileSync(path.join(root, SECRETARY_REL, 'CLAUDE.md'), 'utf8');
  } catch {
    return '';
  }
}

/** 키 파일을 못 읽었거나 모양이 틀림 — 오류 글에 키 값을 싣지 않는다. */
export class ApiKeyFileError extends Error {}

/** 키를 넣을 때 같이 빼는 인증 변수 — 남아 있으면 Claude Code 가 키보다 그것을 먼저 쓴다. */
const OTHER_AUTH = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);

/**
 * **API 크레딧 세션 전용** — 크레딧 장부가 고른 키 파일(`credit-route.ts`)을 읽어 그 키를 넣고 구독 토큰(`CLAUDE_CODE_OAUTH_TOKEN`)과
 * 다른 인증 변수는 뺀다. 크레딧은 Agent SDK 세션에 적용된다(2026-10-21 실측 · `apiKeySource` 가 키를 가리킴).
 * **이 함수를 부르는 곳은 `credit-route.ts` 의 `creditEnv` 하나** — 다른 곳에서 부르면 그 길이 장부를 안 거치고 과금된다
 * (`npm run check:noaccounts`).
 */
export function withApiKey(env: Record<string, string | undefined>, file: string): Record<string, string> {
  let key: string;
  try {
    key = fs.readFileSync(file, 'utf-8').trim();
  } catch (err: any) {
    throw new ApiKeyFileError(`API 키 파일을 못 읽음: ${file} (${err?.code ?? 'error'})`);
  }
  if (!key.startsWith('sk-ant-') || key.length < 40 || /\s/.test(key)) {
    throw new ApiKeyFileError(`API 키 파일 모양이 틀림: ${file}`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || OTHER_AUTH.has(k.toUpperCase()) || isSessionEnv(k)) continue;
    out[k] = v;
  }
  out.ANTHROPIC_API_KEY = key;
  return out;
}
