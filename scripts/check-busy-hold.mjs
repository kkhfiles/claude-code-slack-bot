/**
 * 실장님 작업 중 hold(`busy-hold.ts`, 2026-12-10) — 켜는 문, 답 읽기, 기다리지 않음, 낡은 답, 못 물음.
 *
 *   npm run check:busyhold
 *
 * 파이썬 판정기(work-assistant `bin/sena_busy.py --hold`)는 부르지 않는다 — 손잡이(`runner.ask`)를 바꿔 끼운다. 예약 세션 자리에서
 * 1차를 쉬는지는 `check:sessionfb` ⑦-2 가 본다.
 *
 * **왜 기계로 세나** — 틀려도 조용하다. 켜는 문이 새면 실장님 창과 무관하게 예약이 GPT 로 가고, 낡은 답이 남으면 작업이 끝난 뒤에도
 * 예약이 Claude 를 안 쓴다. 둘 다 오류도 로그도 없다.
 */
import './lib/fresh-dist.mjs';

const bh = await import('../dist/busy-hold.js');
const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
};

let asked = 0;
let answer = '{"hold": true, "five_cap": 70}';
bh.runner.ask = async () => { asked += 1; return answer; };

eq('모양 — 참', bh.parseHold('경고 줄\n{"hold": true}'), true);
eq('모양 — 거짓', [bh.parseHold('{"hold": false}'), bh.parseHold('{"hold": "yes"}'), bh.parseHold('깨짐'), bh.parseHold(null)],
  [false, false, false, false]);

delete process.env.BUSY_HOLD;
bh.resetBusyHold();
eq('켜는 문 꺼짐 — 거짓이고 묻지도 않음', [bh.busyHold(), asked], [false, 0]);

process.env.BUSY_HOLD = 'on';
eq('처음은 기다리지 않고 거짓', bh.busyHold(), false);
await bh.settle();
eq('물은 뒤 참', [bh.busyHold(), asked], [true, 1]);
eq('60초 안에는 다시 안 물음', [bh.busyHold(), asked], [true, 1]);

bh.resetBusyHold(true, Date.now() - bh.STALE_MS - 1000);
eq('3분 넘은 답은 거짓', bh.busyHold(), false);
await bh.settle();
eq('낡으면 다시 물음', asked, 2);

answer = null;
bh.resetBusyHold(true, Date.now() - bh.REFRESH_MS - 1000);
bh.busyHold();
await bh.settle();
eq('못 물으면 거짓', bh.busyHold(), false);

bh.runner.ask = async () => { throw new Error('넘어짐'); };
bh.resetBusyHold(true, Date.now() - bh.REFRESH_MS - 1000);
bh.busyHold();
await bh.settle();
eq('넘어지면 거짓', bh.busyHold(), false);

delete process.env.BUSY_HOLD;
if (fails.length) {
  console.error(`✗ busy-hold ${fails.length}건\n  ` + fails.join('\n  '));
  process.exit(1);
}
console.log('✓ busy-hold — 켜는 문, 답 읽기, 기다리지 않음, 낡은 답, 못 물음');
