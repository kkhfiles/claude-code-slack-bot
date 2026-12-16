/**
 * **08·16시 한 통과 DM 소음 줄이기**(12/02 실장님 결정 아침한통 「한통」, 검토 P:/d/sena-surface-review-20261202.md).
 *
 *   npm run build
 *   npm run check:dmone
 *
 * 본다 — 권한 단추의 도구 이름이 하는 일로 바뀜, 처리 제안과 메일 몫이 하위 불릿(링크), 브리핑이 묶음 불릿을 붙이고 그날
 * 처리 제안 한 줄을 따로 안 보냄, 엔진 안내가 켜져 있으면 DM 답 꼬리 줄을 안 붙임(서랍은 그대로), 진행 줄에 엔진 이름 없음.
 * **외부 서비스를 안 부른다.**
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolPlain } from '../dist/slack-handler.js';
import { buildDeskBullets } from '../dist/alert-route.js';

const fails = [];
const ok = (label, cond) => { if (!cond) fails.push(label); };

ok('Bash → PC 명령', toolPlain('Bash') === 'PC 명령');
ok('Edit → 파일 고치기', toolPlain('Edit') === '파일 고치기');
ok('mcp → 연결된 서비스', toolPlain('mcp__x__y') === '연결된 서비스');
ok('모르는 도구', toolPlain('Agent') === '다른 도구');

const site = 'https://desk.example/';
ok('둘 다 0 이면 없음', buildDeskBullets(0, 0, site) === null);
const b = buildDeskBullets(2, 8, site);
ok('처리 제안과 메일 — 머리 불릿과 하위 불릿 링크',
  b === '• 데스크 처리 제안과 메일\n    ◦ <https://desk.example/actions/|처리 제안 2건>\n    ◦ <https://desk.example/actions/|조용히 처리한 메일 8건>');
ok('못 읽음은 글로', (buildDeskBullets(null, 0, site) ?? '').includes('처리 제안 못 읽음'));
const sq = buildDeskBullets(0, 0, site, { stuck: 1, queued: 3 }) ?? '';
ok('멈춤과 검토 대기도 하위 불릿(12/02 재검토)', sq.includes('멈춘 처리 제안 1건') && sq.includes('검토 대기 3건'));

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, '..', 'src', f), 'utf-8');
const sched = read('assistant-scheduler.ts');
const deliver = sched.slice(sched.indexOf('private async deliverBriefing('), sched.indexOf('private async postNasQueue('));
ok('브리핑이 묶음 불릿을 붙임', /const bullets = await digestMorning\(\);/.test(deliver) && /const full = result\.text \+ extra/.test(deliver));
ok('보낸 뒤에만 묶음 확정(12/02 재검토)',
  deliver.indexOf('await digestMorningAck()') > deliver.lastIndexOf('await this.sendMessage(full'));
ok('처리 제안 몫은 데스크 길일 때만(12/02 재검토)', /if \(alertRouteOn\(\)\) \{[\s\S]*buildDeskBullets/.test(deliver));
ok('붙인 날은 처리 제안 한 줄을 따로 안 보냄',
  /this\.deskLineDay = kstDate\(new Date\(\)\);/.test(deliver)
  && /if \(this\.deskLineDay === kstDate\(new Date\(\)\)\) return;/.test(sched));
const handler = read('slack-handler.ts');
ok('엔진 안내가 켜져 있으면 DM 꼬리 줄 안 붙임(세 곳, 서랍은 그대로)',
  (handler.match(/\(event as any\)\.drawer \|\| \(!engineNoticeOnly\(\) && shouldMark\(/g) || []).length === 3);
ok('진행 줄에 엔진 이름 없음', !/막혀서 GPT 가 이어서|앞 엔진이 막혀서 \$\{displayFamily/.test(handler));
const msg = read('messages.ts');
ok('권한 문구 세나 말투', msg.includes("ko: '이 일을 이어 하려면 {{tools}}을 허락해 주셔야 해요.") && !msg.includes('권한 거부:'));

if (fails.length) {
  console.error('check:dmone 실패\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('check:dmone 통과 — 도구 이름 4, 처리 제안 불릿 4, 배선 7');
