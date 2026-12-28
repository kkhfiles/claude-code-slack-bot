import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * 차례의 캡처 id 를 세션에 넘기는 가리킴 파일 — 업무 비서 `tasks.py` 의 `_capture_id` 가
 * `WORK_ASSISTANT_CAPTURE_FILE` 로 받은 경로에서 차례마다 읽는다.
 *
 * **대화 세션(`sessionKey` = 사람, 대화방, 스레드)마다 하나**(2026-12-03). 전에는 대화방마다 하나라, 같은 DM 방의
 * 다른 스레드 차례 둘이 겹치면 뒤 차례가 앞 차례의 id 를 덮고 앞 차례의 차례 끝이 그 파일을 지웠다 — 뒤 차례는
 * 가리킴 없이 돌아 자기 캡처를 못 닫았고(11/30 캡처 5c40c485), 겹친 동안 앞 차례의 쓰기는 뒤 차례의 캡처를 닫을 수
 * 있었다(11/20 이후 차례 336개 중 겹침 24쌍). 같은 대화 세션은 한 번에 한 차례만 돈다 — 새 차례는 앞 차례를 끊거나
 * 끝나기를 기다린다(`handleMessage`). 남는 겹침은 끊긴 앞 차례의 차례 끝이 늦게 오는 것뿐이라, 지우기는 자기가 쓴
 * 값일 때만 한다(`clearCapturePointer`).
 *
 * ⚠️ **경로는 차례마다 같아야 한다** — 세션 환경에 박혀 미리 띄운 세션의 지문(`warmKey`)에 들어간다. 미리 띄운
 * 세션은 이어 갈 세션 id(`resume`)도 지문에 들어 있어 원래 같은 대화 세션에서만 맞으므로, 대화방 단위에서 대화 세션
 * 단위로 좁혀도 맞던 것이 안 맞게 되지는 않는다.
 *
 * 폴더는 `WORK_CAPTURE_STATE_DIR`(재시작 검사 `scripts/restart.mjs` 가 같은 이름으로 `work-capture-*.json` 을 훑는다)
 * — 검사는 공통 모듈(`scripts/lib/fresh-dist.mjs`)이 임시 폴더로 돌린다.
 */
export function capturePointer(sessionKey: string): string {
  const dir = process.env.WORK_CAPTURE_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
  return path.join(dir, `work-capture-${sessionKey.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

/**
 * 이번 차례의 캡처 id 를 적는다. 빈 값이면 지운다(캡처가 없는 차례가 앞 차례의 값을 물려받지 않게).
 *
 * 여기서 터져도 차례는 그대로 간다 — 못 적으면 캡처가 안 닫힐 뿐이고, 그건 아침 브리핑 ⛔ 에 남아 사람이 본다.
 *
 * `mail` — 남이 쓴 글(메일 후보)을 처리하는 차례라는 표시. 이 차례는 다른 세션에 지시하지 않는다(11/02 결정, 비서 규칙) — 봇 세션이 보낸
 * 지시는 「실장님 말씀」으로 적혀, 메일에 적힌 부탁이 실장님 지시로 바뀔 수 있다(F3 12/28). `stanley_send.py` 가 이 표시를 보고 거절한다.
 * 번호가 없어도 표시는 적는다.
 */
export function writeCapturePointer(sessionKey: string, id: string, mail = false): void {
  const file = capturePointer(sessionKey);
  try {
    if (!id && !mail) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // ⚠️ **지역 시각으로 적는다** — 파이썬이 `datetime.now()` 와 견주므로
    // `toISOString()`(UTC)을 적으면 **늘 9시간 낡은 것으로 보여 통째로 버려진다.**
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const at = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
      + `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    fs.writeFileSync(file, JSON.stringify({ id, at, ...(mail ? { mail: true } : {}) }));
  } catch { /* 캡처가 안 닫힐 뿐 — 차례를 막지 않는다 */ }
}

/**
 * **차례가 끝나면 비운다 — 단, 지금 적힌 값이 이 차례의 것일 때만.** 안 비우면 다음 쓰기가 앞 차례의 캡처를 닫는다
 * (파이썬의 30분 시한 `CAPTURE_FILE_TTL_MIN` 은 봇이 죽었을 때의 안전망이다). 다른 값이 적혀 있으면 이 차례를 끊고
 * 들어온 뒤 차례의 것이라 그대로 둔다 — 지우면 뒤 차례가 자기 캡처를 못 닫는다. 못 읽는 파일은 누구의 것도 아니라 지운다.
 */
export function clearCapturePointer(sessionKey: string, id: string): void {
  const file = capturePointer(sessionKey);
  try {
    let held = '';
    try { held = String(JSON.parse(fs.readFileSync(file, 'utf-8'))?.id ?? ''); } catch (e: any) {
      if (e?.code === 'ENOENT') return;
    }
    if (held && held !== id) return;
    fs.rmSync(file, { force: true });
  } catch { /* 못 지우면 파이썬의 30분 시한이 받는다 */ }
}
