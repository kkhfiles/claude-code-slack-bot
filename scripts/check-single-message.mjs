/**
 * 메일 차례는 한 통으로(2026-11-09 실장 결정 V2 「답 한 통만」) — 전에는 머리 줄 + 명령어 안내 + 답 + 엔진 줄로
 * 차례마다 네 통이었다. 여기서 보는 것:
 * - `singleMessage` — 머리 줄 + 답 한 통, 엔진 줄은 작은 글로 같은 통에. `[조용히]` · 빈 답이면 머리 줄만
 * - `markStatus` · `isStatusMessage` — 봇이 단 표시로 진행 상태 줄을 가림. 세나 답이 상태 줄 문구와 글자가 같아도 답이다
 *   (work-assistant TSK-141.20 — 예전에는 글자로 가려 「살펴볼게요」 한 줄 답이 빈 답이 됐다)
 * - 배선 — 메일 폴러가 `single` 로 넘기고, 봇이 넘긴 차례(`pushed`)에는 명령어 안내 줄을 안 붙임
 */
import './lib/fresh-dist.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { singleMessage, markStatus, isStatusMessage } = require(path.join(ROOT, 'dist', 'single-message.js'));

const fails = [];
const ok = (name, cond) => { if (!cond) fails.push(name); };
const eq = (name, a, b) => ok(`${name} — ${JSON.stringify(a)}`, JSON.stringify(a) === JSON.stringify(b));

const HEAD = '📬 메일 후보 2건 — 「Remind: 웨비나 진행 안내」 외 1건';
{
  const m = singleMessage('D1', HEAD, '• 웨비나 — 11/10(화) 기한을 기존 업무에 기록했어요.', '');
  eq('답이 있으면 머리 줄 + 답 한 통', m.text, `${HEAD}\n• 웨비나 — 11/10(화) 기한을 기존 업무에 기록했어요.`);
  ok('엔진 줄이 없으면 블록 없이 글만', m.blocks === undefined);
}
{
  const marker = '↪ GPT(gpt-6.1-sol) 가 답함 · Claude 사용량 소진(풀림 11/09(월) 10:00)';
  const m = singleMessage('D1', HEAD, '답', marker);
  eq('엔진 줄은 같은 통의 작은 글(context)', m.blocks.map((b) => b.type), ['section', 'context']);
  ok('엔진 줄 글이 그대로', m.blocks[1].elements[0].text === marker);
  ok('알림 글에도 엔진 줄', m.text.endsWith(marker));
}
eq('[조용히] 답이면 머리 줄만', singleMessage('D1', HEAD, '[조용히]', '').text, HEAD);
eq('빈 답이면 머리 줄만', singleMessage('D1', HEAD, '  ', '').text, HEAD);
for (const t of ['살펴볼게요', '알겠어요, 살펴볼게요', '🤔 *생각 중...*']) {
  eq(`답이 상태 줄 문구와 같아도 답(「${t}」)`, singleMessage('D1', HEAD, t, '').text, `${HEAD}\n${t}`);
}
{
  const status = markStatus({ text: '살펴볼게요', thread_ts: '1.2' });
  ok('표시한 상태 줄은 상태 줄', isStatusMessage(status));
  ok('표시는 글과 스레드 칸을 안 바꿈', status.text === '살펴볼게요' && status.thread_ts === '1.2');
  ok('표시는 슬랙 API 로 안 나감(JSON 과 키 목록에 없음)',
    JSON.stringify(status) === '{"text":"살펴볼게요","thread_ts":"1.2"}' && Object.keys(status).join() === 'text,thread_ts');
  ok('펼쳐 옮겨도 표시가 따라감(say 감싸개)', isStatusMessage({ ...status, channel: 'D1' }));
  ok('같은 글의 세나 답은 상태 줄 아님', !isStatusMessage({ text: '살펴볼게요', thread_ts: '1.2' }));
  ok('글자열 답은 상태 줄 아님', !isStatusMessage('살펴볼게요'));
}

// 배선 — 소스에서 본다(슬랙 통로를 띄우지 않고)
const sched = fs.readFileSync(path.join(ROOT, 'src', 'assistant-scheduler.ts'), 'utf-8');
const handler = fs.readFileSync(path.join(ROOT, 'src', 'slack-handler.ts'), 'utf-8');
ok('메일 폴러가 한 통으로 넘김(single)', /📬 새 메일 \$\{r\.threads\.length\}건`, '', \{ single: true(, noWeb: true)?(, mailRoute: true)? \}\)/.test(sched));
// 명령어 안내 줄은 2026-11-30 에 어디서나 없앴다(check:threadhint 가 본다) — 넘긴 차례에도 당연히 안 붙는다
ok('봇이 넘긴 차례에는 명령어 안내를 안 붙임', !handler.includes('hint.threadStart'));
ok('한 통 길은 끝에 singleMessage 한 번', /chat\.postMessage\(singleMessage\(channel, head, lastText, lastMarker\)\)/.test(handler));
// 2026-11-19 — 메일 후보가 서랍 차례를 끊어 서랍 답이 「🤔 생각 중...」으로 굳었다
const drawerSay = handler.slice(handler.indexOf('private drawerSay'), handler.indexOf('private singleSay'));
ok('서랍 차례도 상태 줄을 답으로 안 셈', drawerSay.includes('if (!mk && isStatusMessage(msg)) return {};')
  && drawerSay.indexOf('isStatusMessage(msg)') < drawerSay.indexOf('seen(text, mk)'));
const singleSay = handler.slice(handler.indexOf('private singleSay'), handler.indexOf('private pushedSay'));
ok('메일 차례도 표시로 상태 줄을 거름', singleSay.includes('if (!mk && isStatusMessage(msg)) return {};')
  && singleSay.indexOf('isStatusMessage(msg)') < singleSay.indexOf('seen(text, mk)'));
ok('차례 첫 상태 줄에 표시를 닮', handler.includes('say(markStatus({ text: statusLine, thread_ts: replyTs }))'));
ok('글자로 상태 줄을 가리는 곳이 없음', !/isStatusLine|isSenaStatus/.test(handler));
// 기준점을 못 찾으면 -1 이라 아래 자르기가 파일 거의 전체가 되어 조건 없이 통과한다(12/14 로그 문구를 바꿨을 때 그랬다)
const cancelAt = handler.indexOf('새 DM 으로 앞 차례를 끊음');
ok('앞 차례를 끊는 자리를 찾음', cancelAt >= 0);
const beforeCancel = cancelAt >= 0 ? handler.slice(Math.max(0, cancelAt - 1500), cancelAt) : '';
ok('봇이 넣은 차례는 앞 차례를 끊기 전에 기다림', beforeCancel.includes('(event as any).pushed || event.replay')
  && beforeCancel.includes('while (this.activeProcesses.get(sessionKey) && Date.now() < until)'));

if (fails.length) {
  console.error(`실패 ${fails.length}건\n`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('통과 — 메일 차례 한 통(머리 줄 + 답 · 엔진 줄은 같은 통 · 조용히는 머리 줄만 · 상태 줄은 표시로 가림 · 메일 폴러 배선 · 봇이 넘긴 차례에 안내 줄 없음)');
