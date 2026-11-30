/**
 * **세나 DM 진행 표시는 세나 말투 한 줄** — 도구 이름(「💻 *Bash 사용 중... (3)*」) 대신 「업무 판 보고 있어요」
 * (`src/dm-progress.ts`, 2026-11-30 실장 결정 「진행표시안 — 세나말투」). 채널은 그대로다.
 *
 *   npm run build
 *   npm run check:dmprogress
 *
 * 네 가지를 본다.
 *   1. 문구 — 서랍 단계 줄(`stepLabel`)이 낼 수 있는 줄마다 해요체 한 줄이 있고, 도구 이름 · 이모지 · 횟수 · 굵게가 없다
 *   2. 고르는 기준은 서랍과 같다 — 같은 도구 호출이면 같은 갈래(업무 판 · 메일 · 하위 에이전트)
 *   3. 상태 줄로 알아본다 — 서랍 차례와 메일 차례가 첫 상태 줄을 답으로 착각하지 않게(`isStatusLine`)
 *   4. 소스 배선 — DM 차례는 첫 줄 · 도구 줄 · 작성 줄을 이 문구로 쓰고, 도구 이름 줄은 채널에서만 쓴다
 *
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

const { senaStep, senaStatus, isSenaStatus, SENA_START, SENA_PLAN, SENA_WRITING } = await import('../dist/dm-progress.js');
const { allStepLabels, stepLabel } = await import('../dist/drawer-progress.js');
const { isStatusLine } = await import('../dist/single-message.js');

// ── 1. 문구 ───────────────────────────────────────────────────────────────
const labels = allStepLabels();
ok('서랍 단계 줄 목록이 비어 있지 않음(0개면 이 검사가 헛돎)', labels.length >= 10);
const plain = (s) => s && !/[*`]|\.\.\.|\(\d+\)|[A-Z][a-z]+ 사용|\p{Extended_Pictographic}/u.test(s);
for (const l of labels) {
  const s = senaStatus(l);
  ok(`「${l}」에 세나 말투 줄이 있음`, typeof s === 'string' && s.length > 0);
  ok(`「${l}」 → 「${s}」 해요체로 끝남`, /요$/.test(s ?? ''));
  ok(`「${s}」에 도구 이름 · 이모지 · 횟수 · 굵게 없음`, plain(s));
}
for (const s of [SENA_START, SENA_PLAN, SENA_WRITING]) ok(`「${s}」 꼴`, /요$/.test(s) && plain(s));
ok('모르는 도구도 한 줄', /요$/.test(senaStep('SomethingNew', {})));

// ── 2. 고르는 기준은 서랍과 같다 ─────────────────────────────────────────
const bash = (command) => ['Bash', { command }];
const cases = [
  [bash('python -X utf8 bin/tasks.py brief'), '업무 판 보고 있어요'],
  [bash('python -X utf8 bin/mail.py list --since 2d'), '메일 찾아보고 있어요'],
  [['Agent', { prompt: 'x' }], '나눠서 알아보고 있어요'],
  [['Task', { prompt: 'x' }], '나눠서 알아보고 있어요'],
  [['Read', { file_path: 'a' }], '자료 읽고 있어요'],
  [bash('dir'), '확인하고 있어요'],
];
for (const [[name, input], want] of cases) {
  const got = senaStep(name, input);
  ok(`${name} ${JSON.stringify(input).slice(0, 40)} → 「${want}」(받음 「${got}」)`, got === want);
  ok(`${name} 은 서랍 줄 「${stepLabel(name, input)}」에서 옴`, got === senaStatus(stepLabel(name, input)));
}

// ── 3. 상태 줄로 알아봄 ──────────────────────────────────────────────────
for (const s of [SENA_START, SENA_PLAN, SENA_WRITING, ...labels.map(senaStatus)]) {
  ok(`「${s}」를 상태 줄로 알아봄`, isStatusLine(s) && isSenaStatus(s));
}
ok('옛 상태 줄도 그대로 알아봄(채널)', isStatusLine('🤔 *생각 중...*'));
ok('세나 답은 상태 줄 아님', !isStatusLine('업무 판 보고 있어요. 그런데 TSK-48 은 이미 끝났어요'));

// ── 4. 소스 배선 ─────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf8');
ok('DM 첫 상태 줄이 세나 말투', /isDM \? \(isPlanMode \? SENA_PLAN : SENA_START\)/.test(src));
ok('DM 작성 줄이 세나 말투', /isDM \? SENA_WRITING/.test(src));
ok('DM 도구 줄이 senaStep 으로 고쳐 씀', /if \(hasToolUse && isDM && statusMessageTs\)[\s\S]{0,400}senaStep\(/.test(src));
const toolLine = src.indexOf("t('status.usingTool'");
ok('도구 이름 줄은 채널에서만(!isDM)', toolLine > 0 && /if \(!isDM && statusMessageTs\)/.test(src.slice(toolLine - 400, toolLine)));

if (fails.length) {
  console.error(`✗ check:dmprogress — ${fails.length}건 실패`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`✓ check:dmprogress — DM 진행 표시 세나 말투 ${labels.length}갈래 · 상태 줄로 알아봄 · 채널은 그대로`);
}
