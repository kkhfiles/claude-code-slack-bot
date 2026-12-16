/**
 * 짧은 아침 DM(2026-12-16 실장님 「정말 중요하고 시급한 정보와 결정만 나에게 전달해야 함」) — 본문은 짧은 글, 긴 글은 그 댓글로.
 *
 *   npm run build
 *   npm run check:shortmorning
 *
 * 본다 — 스위치가 꺼졌거나 짧은 글을 못 만들면 예전 긴 글 한 통 그대로, 켜지면 짧은 글 다음 긴 글이 그 댓글로, 댓글이 실패해도
 * 브리핑을 다시 보내지 않고 자국이 남음, 본문이 실패하면 자국도 묶음 확정도 안 남음.
 * **외부를 안 부른다** — 파이썬 쪽은 임시 폴더의 가짜 스크립트.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'short-morning-'));
const ROOT = path.join(TMP, 'wa');
const BIN = path.join(ROOT, 'bin');
const MARK = path.join(TMP, 'briefing-delivered.json');
const ACK = path.join(TMP, 'ack.txt');
fs.mkdirSync(BIN, { recursive: true });
process.env.BRIEFING_DELIVERED_FILE = MARK;
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.WORK_ASSISTANT_ROOT = ROOT;
process.env.REPORT_LOG_STATE = path.join(TMP, 'report-log-state');
process.env.REPORT_LOG_REPO = path.join(TMP, 'report-log-없는-클론');
process.env.ACK_FILE = ACK;
process.env.ALERT_ROUTE_DESK = 'off';   // 지우면 운영 폴더의 .env 값(on)이 들어온다

fs.writeFileSync(path.join(BIN, 'tasks.py'), '', 'utf-8');
fs.writeFileSync(path.join(BIN, 'sena_digest.py'), [
  'import os, sys',
  'if sys.argv[1] == "morning": print("• 묶음 불릿")',
  'else:',
  '    open(os.environ["ACK_FILE"], "w").write("1")',
  '    print("ok")',
].join('\n'), 'utf-8');
const short = (body) => fs.writeFileSync(path.join(BIN, 'sena_short.py'), body, 'utf-8');

const require = createRequire(import.meta.url);
const { AssistantScheduler } = require('../dist/assistant-scheduler.js');
const { errorCollector } = require('../dist/error-collector.js');

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
};
const ok = (label, cond) => { if (!cond) fails.push(label); };

/** 한 번 보내 본다 — `break` 는 던질 차례(1 본문, 2 댓글). */
async function deliver(breakAt = 0) {
  for (const f of [MARK, ACK]) fs.rmSync(f, { force: true });
  errorCollector.getAndClear();
  const sent = [];
  const s = new AssistantScheduler(async (text, blocks, metadata, opts) => {
    if (sent.length + 1 === breakAt) { sent.push('던짐'); throw new Error('slack down'); }
    sent.push({ text, thread: opts?.threadTs ?? null });
    return '111.222';
  }, async () => ({}), TMP, undefined, { reportLog: async () => ({ error: '시험' }) });
  let out;
  try {
    out = await s.deliverBriefing({ text: '긴 브리핑', costUsd: 0, sessionId: 's', subtype: 'success', isError: false, servedBy: 'claude' }, 'scheduled');
  } catch (e) { out = `던짐 ${e.message}`; }
  return { out, sent, mark: fs.existsSync(MARK), ack: fs.existsSync(ACK) };
}
const FULL = '긴 브리핑\n\n• 묶음 불릿';

try {
  short('print("짧은 글")');
  eq('켜짐 — 짧은 글이 본문, 긴 글이 그 댓글',
    await deliver(), { out: 'posted', sent: [{ text: '짧은 글', thread: null }, { text: FULL, thread: '111.222' }], mark: true, ack: true });
  eq('댓글이 실패해도 다시 안 보내고 자국과 묶음 확정이 남음',
    await deliver(2), { out: 'posted', sent: [{ text: '짧은 글', thread: null }, '던짐'], mark: true, ack: true });
  ok('댓글 실패는 「봇 쪽에서 있었던 일」에 남음', errorCollector.getAndClear().some((e) => e.source === '아침 브리핑'));
  eq('본문이 실패하면 아무 자국도 안 남음', await deliver(1), { out: '던짐 slack down', sent: ['던짐'], mark: false, ack: false });

  const asBefore = { out: 'posted', sent: [{ text: FULL, thread: null }], mark: true, ack: true };
  short('pass');
  eq('꺼짐(빈 글) — 예전 긴 글 한 통', await deliver(), asBefore);
  short('raise SystemExit(3)');
  eq('짧은 글이 넘어짐 — 예전 긴 글 한 통', await deliver(), asBefore);
  fs.rmSync(path.join(BIN, 'sena_short.py'));
  eq('부품이 아직 없음 — 예전 긴 글 한 통', await deliver(), asBefore);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

if (fails.length) {
  console.error('check:shortmorning 실패\n- ' + fails.join('\n- '));
  process.exitCode = 1;
} else {
  console.log('check:shortmorning 통과 — 켜짐, 댓글 실패, 본문 실패, 꺼짐, 넘어짐, 부품 없음');
}
