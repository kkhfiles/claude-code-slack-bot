/**
 * **세나 DM 진행 표시는 세나 말투 한 줄** — 도구 이름(「💻 *Bash 사용 중... (3)*」) 대신 「업무 판 보고 있어요」
 * (`src/dm-progress.ts`, 2026-11-30 실장 결정 「진행표시안 — 세나말투」). 채널은 그대로다.
 *
 *   npm run build
 *   npm run check:dmprogress
 *
 * 네 가지를 본다.
 *   1. 문구 — 서랍 단계 줄(`stepLabel`)이 낼 수 있는 줄마다 해요체 한 줄이 있고, 도구 이름 · 이모지 · 횟수 · 굵게가 없다.
 *      첫 줄 · 계획 줄 · 작성 줄은 Tension 다섯 구간마다 넷 이상이고(2026-12-02 실장 「반영」), 고른 말이 그 구간 것이며
 *      바로 앞 세 번과 안 겹친다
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

const { senaStep, senaStatus, isSenaStatus, isSenaWriting, senaLine, tensionBand, SENA_LINES } = await import('../dist/dm-progress.js');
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
const pooled = Object.values(SENA_LINES).flatMap((bands) => Object.values(bands).flat());
for (const s of pooled) {
  ok(`「${s}」 꼴`, /요$/.test(s) && plain(s));
  ok(`「${s}」에 실장님 없음(실원 DM 에도 나감)`, !s.includes('실장님'));
  ok(`「${s}」가 앞서 가지 않음`, !/거의 다|다 됐|다 찾았|직전/.test(s));
}
ok('모르는 도구도 한 줄', /요$/.test(senaStep('SomethingNew', {})));

// ── 1-2. Tension 구간과 고르기 ───────────────────────────────────────────
for (const [h, b] of [[0, 0], [12, 0], [13, 25], [37, 25], [38, 50], [64, 50], [65, 80], [89, 80], [90, 100], [100, 100]]) {
  ok(`Tension ${h} → 구간 ${b}(받음 ${tensionBand(h)})`, tensionBand(h) === b);
}
for (const [kind, bands] of Object.entries(SENA_LINES)) {
  const keys = Object.keys(bands).map(Number).sort((a, b) => a - b).join(',');
  ok(`${kind} 구간 다섯(받음 ${keys})`, keys === '0,25,50,80,100');
  for (const [band, lines] of Object.entries(bands)) {
    ok(`${kind} ${band} 말 넷 이상 · 겹침 없음`, lines.length >= 4 && new Set(lines).size === lines.length);
    // 고른 말이 그 구간 것이고, 바로 앞 세 번과 안 겹치고, 여러 말이 고루 나옴
    const picks = Array.from({ length: 60 }, () => senaLine(kind, Number(band)));
    ok(`${kind} ${band} 고른 말이 그 구간 것`, picks.every((s) => lines.includes(s)));
    const near = Math.min(3, lines.length - 1);
    ok(`${kind} ${band} 바로 앞 ${near}번과 안 겹침`, picks.every((s, i) => !picks.slice(Math.max(0, i - near), i).includes(s)));
    ok(`${kind} ${band} 말이 고루 나옴`, new Set(picks).size === lines.length);
  }
}
// 난수가 늘 0 이어도(가장 나쁜 쏠림) 바로 앞 말은 안 나옴
const fixed = Array.from({ length: 10 }, () => senaLine('start', 50, () => 0));
ok('난수가 쏠려도 이어서 같은 말 없음', fixed.every((s, i) => i === 0 || s !== fixed[i - 1]));
ok('작성 줄 알아봄', SENA_LINES.writing[80].every(isSenaWriting) && !isSenaWriting(SENA_LINES.start[80][0]));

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
for (const s of [...pooled, ...labels.map(senaStatus)]) {
  ok(`「${s}」를 상태 줄로 알아봄`, isStatusLine(s) && isSenaStatus(s));
}
ok('옛 상태 줄도 그대로 알아봄(채널)', isStatusLine('🤔 *생각 중...*'));
ok('세나 답은 상태 줄 아님', !isStatusLine('업무 판 보고 있어요. 그런데 TSK-48 은 이미 끝났어요'));

// ── 4. 소스 배선 ─────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'src', 'slack-handler.ts'), 'utf8');
ok('DM 첫 상태 줄이 세나 말투(Tension 구간에서 고름)', /isDM \? senaLine\(isPlanMode \? 'plan' : 'start'\)/.test(src));
ok('DM 작성 줄이 세나 말투 · 이미 작성 줄이면 그대로', /isDM \? \(isSenaWriting\(lastStatusText\) \? lastStatusText : senaLine\('writing'\)\)/.test(src));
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
