/**
 * 실장님 작업 중 hold(`busy-hold.ts`, 2026-12-10) — 켜는 문, 답 읽기, 띄우기 전에 기다림, 낡은 답, 늦은 답, 못 물음.
 *
 *   npm run check:busyhold
 *
 * 파이썬 판정기(work-assistant `bin/sena_busy.py --hold`)는 부르지 않는다 — 손잡이(`runner.ask`)를 바꿔 끼운다. 예약 세션 자리에서
 * 1차를 쉬는지는 `check:sessionfb` ⑦-2 가 본다.
 *
 * **왜 기계로 세나** — 틀려도 조용하다. 켜는 문이 새면 실장님 창과 무관하게 예약이 GPT 로 가고, 낡은 답이 남으면 작업이 끝난 뒤에도
 * 예약이 Claude 를 안 쓴다. 둘 다 오류도 로그도 없다. 답을 안 기다리던 동안에는 켠 뒤 한 번도 안 쉬었다(12/16 19:30 카드 요약).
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
eq('켜는 문 꺼짐 — 거짓이고 묻지도 않음', [await bh.busyHold(), asked], [false, 0]);

process.env.BUSY_HOLD = 'on';
// 사고 모양(12/16 19:30) — 들고 있는 답이 없고, 판정은 묻고 나서 조금 뒤에 온다
bh.runner.ask = async () => { asked += 1; await new Promise((r) => setTimeout(r, 60)); return answer; };
eq('처음 묻는 자리에서 답을 기다려 참', [await bh.busyHold(), asked], [true, 1]);
eq('60초 안에는 다시 안 물음', [await bh.busyHold(), asked], [true, 1]);

answer = '{"hold": false}';
bh.resetBusyHold(true, Date.now() - bh.REFRESH_MS - 1000);
eq('60초 넘은 답은 안 쓰고 새로 물음', [await bh.busyHold(), asked], [false, 2]);

answer = '{"hold": true}';
bh.resetBusyHold();
const both = await Promise.all([bh.busyHold(), bh.busyHold()]);
eq('겹쳐 물으면 한 번만 묻고 같은 답', [both, asked], [[true, true], 3]);

// 늦은 답 — 상한에서 거짓으로 이어 가고, 뒤늦게 온 답은 다음 세션이 쓴다
bh.runner.ask = async () => { await new Promise((r) => setTimeout(r, 400)); return answer; };
bh.resetBusyHold();
const t0 = Date.now();
eq('상한 안에 안 오면 거짓', await bh.busyHold(50), false);
const waited = Date.now() - t0;
if (waited > 300) fails.push(`상한을 넘겨 기다림: ${waited}ms`);
await bh.settle();
eq('늦게 온 답은 다음 세션이 씀', await bh.busyHold(50), true);
if (bh.WAIT_MS > 15_000) fails.push(`기다리는 상한이 김: ${bh.WAIT_MS}ms`);

bh.runner.ask = async () => null;
bh.resetBusyHold(true, Date.now() - bh.REFRESH_MS - 1000);
eq('못 물으면 거짓', await bh.busyHold(), false);

bh.runner.ask = async () => { throw new Error('넘어짐'); };
bh.resetBusyHold(true, Date.now() - bh.REFRESH_MS - 1000);
eq('넘어지면 거짓', await bh.busyHold(), false);

delete process.env.BUSY_HOLD;
if (fails.length) {
  console.error(`✗ busy-hold ${fails.length}건\n  ` + fails.join('\n  '));
  process.exit(1);
}
console.log('✓ busy-hold — 켜는 문, 답 읽기, 띄우기 전에 기다림, 낡은 답, 늦은 답, 못 물음');
