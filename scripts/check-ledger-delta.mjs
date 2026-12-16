/**
 * **그 사이 장부에 들어온 것** — 이어 가는 DM 세션에 마지막 차례 뒤 답과 맡기신 일 결과를 붙이나 (`src/ledger-delta.ts`).
 *
 *   npm run build
 *   npm run check:ledgerdelta
 *
 * 실제로 틀렸던 모양을 그대로 재현한다(2026-12-14, work-assistant ic-20261214-3):
 *   - 09:40:14 본 세션이 메일 차례로 「Max 구독 취소를 직접 하셨나요」를 묻고 차례를 끝냄
 *   - 09:44:00 실장님 답이 다른 길(슬랙 댓글 세션)로 답 장부에 들어감
 *   - 09:44:33 본 세션의 다음 차례 — 그 답을 못 보고 「아직 답을 기다리고 있어요」
 * 그리고 막아야 할 것 — 마지막 차례 전 답, 세나가 스스로 돌린 결과, 개인 글, 새 세션에 붙이기.
 *
 * **외부 서비스를 안 부른다** — 장부는 임시 폴더에 쓴다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};

const { deltaBlock, readLedgerDelta, answerSec, MAX_ANSWERS, RESULTS_TAIL_BYTES } = await import('../dist/ledger-delta.js');

const sec = (iso) => Date.parse(`${iso}+09:00`) / 1000;
const since = sec('2026-12-14T09:40:14');
const now = sec('2026-12-14T09:44:33');
const base = { sinceSec: since, nowSec: now, isPrivate: () => false, clock: (s) => String(Math.round(s - since)) };
const asks = [{ id: 'q-1214-max-cancel', text: 'Claude Max(dynamic 계정) 구독 취소 메일 12/14 09:35 — 실장님이 직접 취소하신 것인지' }];

// ── 12/14 모양 — 다른 길로 들어온 답이 붙는다 ─────────────────────────────
{
  const answers = [{ id: 'q-1214-max-cancel', kind: '직접 처리함', choice: '직접 취소함', at: '2026-12-14T09:44:00', by: 'user-chat', where: 'slack' }];
  const b = deltaBlock({ ...base, answers, asks, results: [] });
  ok('다른 길로 들어온 답이 붙는다', /실장님 답\(슬랙\) 「Claude Max\(dynamic 계정\) 구독 취소/.test(b) && /직접 처리함 — 직접 취소함/.test(b));
  ok('다시 묻지 말라는 안내가 붙는다', /다시 묻거나 「답을 기다린다」고 하지 않고/.test(b));
  eq('시간대 없는 답 시각은 한국 시각', answerSec('2026-12-14T09:44:00'), sec('2026-12-14T09:44:00'));
}

// ── 고를 것과 거를 것 ───────────────────────────────────────────────────
{
  const answers = [
    { id: 'q-old', kind: '고름', choice: '앞', at: '2026-12-14T09:30:00', by: 'user', where: 'desk' },                // 마지막 차례 전
    { id: 'a-1', kind: '고름', choice: '처음 값', at: '2026-12-14T09:41:00', by: 'user', where: 'desk' },
    { id: 'a-1', kind: '고름', choice: '바꾼 값', at: '2026-12-14T09:42:00', by: 'user', where: 'desk' },              // 같은 물음 — 마지막 것만
    { id: 'fa59', kind: '저절로 닫음', choice: '업무로 이어짐', at: '2026-12-14T09:42:59', by: 'sena-delegated', where: 'terminal' },
    { id: 'q-late', kind: '고름', choice: '뒤', at: '2026-12-14T09:50:00', by: 'user', where: 'desk' },              // 지금보다 뒤
    { id: 'r-x#1', kind: '고름', choice: '지금 반영', at: '2026-12-14T09:43:00', by: 'user', where: 'terminal' },
  ];
  const results = [
    { rid: 'r-x', at: String(sec('2026-12-14T09:00:00')), status: '결정 대기', text: '봇 고침 반영 여쭘', by: 'session' },
    { rid: 'r-u', at: String(sec('2026-12-14T09:43:30')), status: '끝남', text: '이슈 21 조치', item: 'TSK-67.3', by: 'user' },
    { rid: 'r-s', at: String(sec('2026-12-14T09:43:40')), status: '끝남', text: '세나가 스스로 돌린 재검토', item: 'TSK-141.21', by: 'session' },
  ];
  const b = deltaBlock({ ...base, answers, asks, results });
  const ls = b.split('\n').filter((l) => l.startsWith('- '));
  ok('마지막 차례 전 답은 안 붙는다', !/「q-old」/.test(b));
  ok('지금보다 뒤 답은 안 붙는다', !/「q-late」/.test(b));
  ok('같은 물음은 마지막 답 하나', /바꾼 값/.test(b) && !/처음 값/.test(b));
  ok('세나가 닫은 것은 그렇게 적는다', /세나가 닫음\(터미널\) 「fa59」/.test(b));
  const kinds = deltaBlock({ ...base, asks, results: [], answers: [
    { id: 'fa59deb6', kind: '저절로 닫음', at: '2026-12-14T09:41:00', by: 'sena-delegated', where: 'terminal' },
    { id: 'a-20261129-01', kind: '고름', at: '2026-12-14T09:41:30', by: 'user', where: 'desk' }] });
  ok('메일 물음과 데스크 제안은 종류 이름을 붙인다', /「메일 물음 fa59deb6」/.test(kinds) && /「데스크 처리 제안 a-20261129-01」/.test(kinds));
  ok('세션 결정은 그 결과 요약으로 부른다', /「봇 고침 반영 여쭘」: 고름 — 지금 반영/.test(b));
  ok('실장님이 맡기신 일 결과는 붙는다', /맡기신 일 결과 TSK-67\.3: 끝남 — 이슈 21 조치/.test(b));
  ok('세나가 스스로 돌린 결과는 안 붙는다', !/스스로 돌린 재검토/.test(b));
  eq('줄 수(답 3 · 결과 1)', ls.length, 4);
  eq('붙일 것이 없으면 빈 글', deltaBlock({ ...base, answers: answers.slice(0, 1), asks, results: results.slice(0, 1) }), '');
}

// ── 상한 · 개인 글 ──────────────────────────────────────────────────────
{
  const many = Array.from({ length: MAX_ANSWERS + 3 }, (_, i) => ({ id: `q-${i}`, kind: '고름', choice: `값${i}`, at: `2026-12-14T09:41:${String(i).padStart(2, '0')}`, by: 'user', where: 'desk' }));
  const b = deltaBlock({ ...base, answers: many, asks, results: [] });
  eq(`답은 최근 ${MAX_ANSWERS}개`, b.split('\n').filter((l) => l.startsWith('- ')).length, MAX_ANSWERS);
  ok('넘친 건수를 적는다', /그 밖에 3건/.test(b) && /「q-10」/.test(b) && !/「q-0」/.test(b));
  const p = deltaBlock({ ...base, answers: many.slice(0, 2), asks, results: [], isPrivate: (s) => s.includes('값0') });
  ok('개인 글이 든 줄은 빼고 건수만', !/값0/.test(p) && /개인 글이 든 1건은 뺐다/.test(p));
}

// ── 파일에서 읽기 — 결과 장부는 끝만, 깨진 줄과 잘린 첫 줄은 건너뜀 ────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerdelta-'));
  const sena = path.join(dir, 'sena');
  const stanley = path.join(dir, 'stanley');
  fs.mkdirSync(sena); fs.mkdirSync(stanley);
  fs.writeFileSync(path.join(sena, 'asks.jsonl'), asks.map((a) => JSON.stringify(a)).join('\n') + '\n');
  fs.writeFileSync(path.join(sena, 'answers.jsonl'), '{깨진 줄\n'
    + JSON.stringify({ id: 'q-1214-max-cancel', kind: '직접 처리함', choice: '직접 취소함', at: '2026-12-14T09:44:00', by: 'user-chat', where: 'slack' }) + '\n');
  const filler = JSON.stringify({ rid: 'old', at: '1', status: '끝남', text: 'x'.repeat(200), by: 'user' });
  const lines = Array.from({ length: Math.ceil((RESULTS_TAIL_BYTES * 1.5) / filler.length) }, () => filler);
  lines.push(JSON.stringify({ rid: 'r-new', at: String(sec('2026-12-14T09:43:30')), status: '결정 대기', text: '끝에 있는 결과', item: 'TSK-67.3', by: 'user' }));
  fs.writeFileSync(path.join(stanley, 'results.jsonl'), lines.join('\n') + '\n');
  process.env.SENA_STATE = sena;
  process.env.STANLEY_STATE = stanley;
  const b = readLedgerDelta(since, () => false, now);
  ok('파일에서 답을 읽는다', /직접 취소함/.test(b));
  ok('결과 장부 끝의 줄을 읽는다', /끝에 있는 결과/.test(b));
  process.env.SENA_STATE = path.join(dir, '없음');
  process.env.STANLEY_STATE = path.join(dir, '없음');
  eq('장부가 없으면 빈 글', readLedgerDelta(since, () => false, now), '');
  delete process.env.SENA_STATE; delete process.env.STANLEY_STATE;
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 세션에 넘기는가 — 소스에서 센다 ─────────────────────────────────────
{
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf-8');
  ok('이어 가는 세션에만 붙인다(시작점이 있을 때)', /const ledgerFrom = unseenFrom \? \(session!\.ledgerSince \?\? unseenFrom\) : undefined;/.test(src)
    && /unseenRead && ledgerFrom \? readLedgerDelta\(ledgerFrom\.getTime\(\) \/ 1000, containsPrivate\)/.test(src));
  ok('붙인 차례가 끝나면 시작점을 그 차례 시작으로 민다', /session\.unseenSince = undefined;\s*session\.ledgerSince = turnBegun;/.test(src));
  ok('안 붙인 차례는 시작점을 그대로 둔다', /if \(!session\.ledgerSince\) session\.ledgerSince = session\.lastActivity;/.test(src));
  ok('세션에 넘기는 글에 들어간다', /const sessionPrompt = \[event\.replayNote, ledgerNote\(served\), controlHead, unseen, ledgerDelta,/.test(src));
}

if (fails.length) {
  console.error(`\n실패 ${fails.length}건\n\n  ✗ ${fails.join('\n\n  ✗ ')}\n`);
  process.exitCode = 1;
} else {
  console.log('통과 — 그 사이 장부에 들어온 것 (다른 길로 들어온 답 · 같은 물음은 마지막 답 · 실장님이 맡기신 일 결과만 · '
    + '마지막 차례 전과 지금 뒤는 빼고 · 상한과 개인 글 · 결과 장부는 끝만 · 이어 가는 세션에 전달)');
}
