/**
 * 정상으로 끝난 DM 차례의 캡처를 봇이 닫는가 — 슬랙도 네트워크도 안 탄다.
 *
 *   npm run check:dmcapclose     (먼저 `npm run build`)
 *
 * **왜 있나.** 캡처는 `tasks.py` 쓰기나 `inbox resolve` 가 있어야 닫히는데, 세션 지시, 말씀 장부, 답 장부만 쓴
 * DM 차례는 둘 다 안 불러 캡처 큐에 열린 채 쌓였다(2026-12-03 조사 — 열린 56건 중 48건이 정상으로 끝난 차례).
 * 실장님 결정 「캡처줄 — 둘다」 중 봇 몫으로, 서랍 차례(`closeDrawerCapture`)와 같은 길로 닫는다.
 *
 * 보는 것 셋.
 * - 닫는 조건(`closesTurnCapture`) — 정상 끝만 닫고 오류, 한도, 과부하, 보류(실패 표시), 끊음, 서랍, 메일, DM 밖은 안 닫음
 * - 실제로 닫는 길(`closeDmCapture`) — 가짜 볼트의 캡처 큐에 진짜 `tasks.py` 로. 열린 것은 닫고, 등록으로 닫힌 것과
 *   이미 버린 것은 그대로
 * - 배선 — 대화 처리기의 차례 끝에서 부르고, 메일 차례에 표시가 붙고, 서랍의 닫기는 그대로
 *
 * **실제 캡처 큐와 작업 기록을 안 건드린다** — `WORK_ASSISTANT_HOME`, `WORK_ASSISTANT_STATE` 를 임시 폴더로 돌린다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

// 가짜 볼트 — 실제 캡처 큐와 `~/.claude/state` 를 안 건드린다. 모듈을 부르기 전에 환경을 세운다(설정을 읽을 때 굳는다).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dmcapclose-'));
const STATE = path.join(HOME, 'state');
fs.mkdirSync(STATE, { recursive: true });
const ASSIST = process.env.WORK_ASSISTANT_DIR
  || path.join(path.dirname(ROOT), 'work-assistant');
fs.writeFileSync(path.join(HOME, 'inbox.jsonl'), '', 'utf-8');
fs.copyFileSync(path.join(ASSIST, 'config.json'), path.join(HOME, 'config.json'));
process.env.WORK_ASSISTANT_ROOT = ASSIST;
process.env.WORK_ASSISTANT_HOME = HOME;
process.env.WORK_ASSISTANT_STATE = STATE;
// 이 차례의 캡처를 가리키는 값이 남아 있으면 `tasks.py` 가 그 캡처만 닫으려 든다 — 봇 프로세스에는 없는 값이다
delete process.env.WORK_ASSISTANT_CAPTURE;
delete process.env.WORK_ASSISTANT_CAPTURE_FILE;

const py = (...args) => execFileSync('python', ['-X', 'utf8', path.join(ASSIST, 'bin', 'tasks.py'), ...args],
  { cwd: ASSIST, encoding: 'utf-8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
const rows = () => fs.readFileSync(path.join(HOME, 'inbox.jsonl'), 'utf-8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
const row = (id) => rows().find((r) => r.id === id) ?? null;

try {
  const { closesTurnCapture } = await import(new URL('../dist/turn-outcome.js', import.meta.url).href);
  const { closeDmCapture } = await import(new URL('../dist/work-assistant.js', import.meta.url).href);

  // ---------- 닫는 조건 ----------
  const base = { captureId: 'c1', isDM: true, outcome: 'ok', stopped: false, failMarked: false };
  eq('정상으로 끝난 DM 차례는 닫는다', closesTurnCapture(base), true);
  for (const outcome of ['error', 'limited', 'overload']) {
    eq(`${outcome} 로 끝난 차례는 안 닫는다`, closesTurnCapture({ ...base, outcome }), false);
  }
  eq('사람이 끊은 차례는 안 닫는다', closesTurnCapture({ ...base, stopped: true }), false);
  eq('실패 표시(보류)를 남긴 차례는 안 닫는다', closesTurnCapture({ ...base, failMarked: true }), false);
  eq('허락 버튼이나 계획 실행 버튼을 기다리는 차례는 안 닫는다', closesTurnCapture({ ...base, awaitingUser: true }), false);
  eq('서랍 차례는 서랍 쪽이 닫는다', closesTurnCapture({ ...base, drawer: true }), false);
  eq('메일 차례는 파이썬 판정이 닫는다', closesTurnCapture({ ...base, mail: true }), false);
  eq('DM 이 아닌 방은 안 닫는다', closesTurnCapture({ ...base, isDM: false }), false);
  eq('캡처가 없으면 안 닫는다', closesTurnCapture({ ...base, captureId: '' }), false);

  // ---------- 실제로 닫는 길 ----------
  // 차례 끝과 같은 모양 — 조건이 참일 때만 부른다
  const endTurn = async (id, t) => {
    if (closesTurnCapture({ ...base, captureId: id, ...t })) await closeDmCapture(id);
  };

  const okId = py('inbox', 'add', '--text', '그 세션에 이어서 하라고 전해 줘', '--source', 'slack').trim();
  await endTurn(okId, {});
  eq('정상 끝 — 열린 캡처를 닫는다', row(okId)?.status, 'dropped');
  eq('정상 끝 — 사유가 서랍 것과 다르다', row(okId)?.note, 'DM 차례 정상 끝');

  const errId = py('inbox', 'add', '--text', '오류로 끝난 말', '--source', 'slack').trim();
  await endTurn(errId, { outcome: 'error' });
  eq('오류 — 열린 채 둔다', row(errId)?.status, 'open');

  const stopId = py('inbox', 'add', '--text', '끊은 말', '--source', 'slack').trim();
  await endTurn(stopId, { stopped: true });
  eq('끊음 — 열린 채 둔다', row(stopId)?.status, 'open');

  const holdId = py('inbox', 'add', '--text', '한도에 막혀 모아 둔 말', '--source', 'slack').trim();
  py('inbox', 'fail', '--id', holdId, '--why', 'limit');
  await endTurn(holdId, { outcome: 'limited', failMarked: true });
  eq('보류 — 열린 채 둔다', row(holdId)?.status, 'open');
  eq('보류 — 실패 표시가 그대로다(드레인이 다시 돌림)', Boolean(row(holdId)?.failed), true);

  const mailId = py('inbox', 'add', '--text', '[메일] 후보 1건', '--source', 'slack').trim();
  await endTurn(mailId, { mail: true });
  eq('메일 — 열린 채 둔다', row(mailId)?.status, 'open');

  // 이미 닫힌 것은 그대로 — `--if-open`
  const filedId = py('inbox', 'add', '--text', '업무로 등록된 말', '--source', 'slack').trim();
  py('inbox', 'resolve', '--id', filedId, '--task', 'TSK-9');
  await endTurn(filedId, {});
  eq('등록으로 닫힌 캡처는 그대로(상태)', row(filedId)?.status, 'filed');
  eq('등록으로 닫힌 캡처는 그대로(업무)', row(filedId)?.task, 'TSK-9');

  const droppedId = py('inbox', 'add', '--text', '세션이 버린 말', '--source', 'slack').trim();
  py('inbox', 'resolve', '--id', droppedId, '--drop', '조회만 함');
  await endTurn(droppedId, {});
  eq('세션이 버린 캡처는 사유를 안 덮는다', row(droppedId)?.note, '조회만 함');

  // 두 번 불러도 아무 일이 없다
  await closeDmCapture(okId);
  eq('다시 불러도 그대로', [row(okId)?.status, row(okId)?.note], ['dropped', 'DM 차례 정상 끝']);

  // ---------- 배선 ----------
  const h = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
  const wa = fs.readFileSync(path.join(ROOT, 'src', 'work-assistant.ts'), 'utf-8');
  const sch = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
  const call = h.match(/if \(closesTurnCapture\(\{[\s\S]{0,300}?\}\)\) \{\s*await closeDmCapture\(captureId\);/);
  eq('차례 끝에서 조건을 보고 닫는다', Boolean(call), true);
  if (call) {
    for (const k of ['isDM', 'drawer: event.drawer', 'mail: event.mail', 'outcome: outcomeFrom(turnBlock, cliError || turnThrew)',
      'stopped: turnStopped', 'failMarked: !!markDone']) {
      eq(`닫는 조건에 ${k} 를 넘긴다`, call[0].includes(k), true);
    }
    // 차례 끝(`finally`) 안이어야 터진 차례에도 판정이 돈다 — 터진 차례는 오류라 안 닫힌다
    const iFin = h.lastIndexOf('} finally {', h.indexOf(call[0]));
    const iCatch = h.lastIndexOf("this.logger.error('Error handling message'", h.indexOf(call[0]));
    eq('차례 끝의 finally 안에서 부른다', iFin > iCatch && iCatch > 0, true);
  }
  eq('메일 차례에 표시가 붙는다', /noWeb: opts\.noWeb, mail: true \}/.test(h), true);
  eq('닫기는 --if-open 이고 --force 가 없다',
     /'inbox', 'resolve', '--id', id, '--drop', 'DM 차례 정상 끝', '--if-open'\]/.test(wa), true);
  eq('서랍 차례의 닫기는 그대로다', /if \(capture\?\.id && ok\) await closeDrawerCapture\(capture\.id\);/.test(sch), true);
} finally {
  fs.rmSync(HOME, { recursive: true, force: true });
}

if (fails.length) {
  console.error('실패 ' + fails.length + '건\n');
  for (const f of fails) console.error('  ✗ ' + f);
  process.exitCode = 1;
} else {
  console.log('통과 — DM 차례 캡처 닫기 (정상 끝만 닫음 · 오류, 한도, 보류, 끊음, 서랍, 메일, DM 밖은 안 닫음 '
    + '· 등록과 버림으로 닫힌 것은 그대로 · 배선)');
}
