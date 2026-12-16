/**
 * 아침 브리핑과 구글 달력 — **구글이 잠깐 넘어진 날에도 일정이 빠진 채 끝나지 않나** (2026-12-16 사고 ic-20261216-5).
 *
 *   npm run build
 *   npm run check:briefcal
 *
 * 08:00 에 토큰 갱신이 HTTP 500 한 번으로 끝났고, 대신 쓰라던 달력 도구는 `skipMcp` 라 처음부터 없었다. 그래서
 * 모델이 「캘린더 데이터가 오지 않았고 캘린더 도구도 이 세션에 없어」를 실장 DM 에 적었고, 3분 뒤 달력이 돌아왔는데도
 * 일정은 다시 안 나갔다. 본다
 *   ① 잠깐 넘어진 답(5xx · 429 · 연결 실패)은 다시 부르고, 거절(4xx)은 다시 안 부른다
 *   ② 달력 목록이나 달력 하나를 못 읽은 것을 「일정 없음」으로 적지 않는다(가짜 취소 알림도 여기서 나온다)
 *   ③ 세 번 이어 실패해도 폴링이 영영 멈추지 않는다 · 안내는 까닭마다 한 번
 *   ④ 브리핑 — 없는 도구를 허락 목록에 안 적고, 모델이 안쪽 사정을 적어도 봇이 걷고 정한 한 줄을 넣는다
 *   ⑤ 달력이 돌아오면 일정만 한 번 보낸다 · 재시작과 설정 다시 읽기를 지나도 남는다
 *   ⑥ 늦게 보낼 때 이미 끝난 일정은 건수만 · 진행 중과 종일은 남긴다
 *
 * **외부를 안 부른다** — `fetch` 를 갈아 끼우고, 토큰 · 캐시 · 자국 파일은 임시 폴더에 둔다.
 */
import './lib/fresh-dist.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.CREDIT_ROUTE_PYTHON = 'python-없는-이름-2026';
process.env.LADDER_PYTHON = 'python-없는-이름-2026';
process.env.BOARD_NARROW_CODEX_BIN = 'codex-없는-이름-2026';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-cal-'));
const MARK = path.join(TMP, 'briefing-delivered.json');
process.env.BRIEFING_DELIVERED_FILE = MARK;
process.env.ENGINE_STATE_FILE = path.join(TMP, 'engine-state.json');
process.env.WORK_ASSISTANT_ROOT = path.join(TMP, 'wa-없음');
process.env.REPORT_LOG_STATE = path.join(TMP, 'report-log-state');
process.env.REPORT_LOG_REPO = path.join(TMP, 'report-log-없는-클론');
delete process.env.DM_FALLBACK_AGY;
delete process.env.ALERT_ROUTE_DESK;

const require = createRequire(import.meta.url);
const { CalendarPoller } = require('../dist/calendar-poller.js');
const { AssistantScheduler } = require('../dist/assistant-scheduler.js');
const { errorCollector } = require('../dist/error-collector.js');
const recurring = require('../dist/recurring.js');

const fails = [];
const eq = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fails.push(`${label}\n    받음 ${JSON.stringify(got)}\n    기대 ${JSON.stringify(want)}`);
  }
};
const ok = (label, cond) => { if (!cond) fails.push(label); };
/** 한 갈래가 던져도 나머지를 본다. */
const part = async (label, run) => {
  try { await run(); } catch (e) { fails.push(`${label} — 던짐: ${e?.message ?? e}`); }
};

// ── 가짜 구글 ─────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const DAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const raw = (id, hh, title) => ({
  id, summary: title, status: 'confirmed',
  start: { dateTime: `${DAY}T${hh}:00:00+09:00` }, end: { dateTime: `${DAY}T${hh}:50:00+09:00` },
});
/** 오늘 그 시각 — 늦은 일정 글이 실제 시각에 따라 달라지지 않게 넘긴다. */
const at = (hm) => new Date(`${DAY}T${hm}:00+09:00`);
const CALS = {
  work: { name: '업무', items: [raw('w1', '23', '주간 회의 <R&D>'), raw('w2', '22', '고객 대응 회의')] },
  team: { name: '팀', items: [raw('t1', '21', '데일리 미팅')] },
};
const reply = (status, body = {}) => ({ ok: status < 400, status, json: async () => body });
/** 갈래마다 앞으로 줄 실패들. 비면 정상. 숫자는 HTTP 상태, 'net' 은 연결 실패, 'always:500' 은 계속. */
let down = {};
let calls = [];
const route = (url) => (url.includes('oauth2') ? 'token' : url.includes('calendarList') ? 'list'
  : decodeURIComponent(/calendars\/([^/]+)\/events/.exec(url)?.[1] ?? '?'));
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const r = route(String(url));
  calls.push(r);
  const plan = down[r];
  const bad = typeof plan === 'string' && plan.startsWith('always:') ? Number(plan.slice(7)) : plan?.shift?.();
  if (bad === 'net') throw new TypeError('fetch failed');
  if (bad === 'cut') return { ok: true, status: 200, json: async () => { throw new TypeError('terminated'); } };
  if (bad) return reply(bad, { error: 'x' });
  if (r === 'token') return reply(200, { access_token: 'tok', expires_in: 3600 });
  if (r === 'list') return reply(200, { items: Object.entries(CALS).map(([id, c]) => ({ id, summary: c.name })) });
  return reply(200, { summary: CALS[r].name, items: CALS[r].items });
};
const count = (r) => calls.filter((c) => c === r).length;

const PROMPTS = path.join(TMP, 'prompts');
fs.mkdirSync(PROMPTS, { recursive: true });
fs.writeFileSync(path.join(PROMPTS, 'calendar-judgment.md'), '{addedEvents}{removedEvents}{modifiedEvents}{existingNotifications}', 'utf-8');
fs.writeFileSync(path.join(PROMPTS, 'morning-briefing.md'), '# 아침 브리핑 {excludeCalendars}\n', 'utf-8');
fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify({
  briefing: { time: '08:00', enabled: true, excludeCalendars: [] },
  reminders: { enabled: false, beforeMinutes: 10, pollingIntervalMinutes: 5, workingHoursStart: '08:00', workingHoursEnd: '20:00' },
  analysis: { schedule: 'saturday-00:00', defaults: {}, types: {} },
}), 'utf-8');
const CREDS = path.join(TMP, 'creds.json');
fs.writeFileSync(CREDS, JSON.stringify({ installed: { client_id: 'i', client_secret: 's' } }), 'utf-8');

let seq = 0;
function poller() {
  const alerts = [];
  const judged = [];
  const p = new CalendarPoller(async (t) => { alerts.push(t); },
    async (prompt) => { judged.push(prompt); return { text: '[]', costUsd: 0, sessionId: '', subtype: 'success', isError: false }; },
    PROMPTS, () => JSON.parse(fs.readFileSync(path.join(TMP, 'config.json'), 'utf-8')), () => {}, () => true);
  const n = ++seq;
  p.cacheFile = path.join(TMP, `cache-${n}.json`);
  p.notificationsFile = path.join(TMP, `notes-${n}.json`);
  p.mutedEventsFile = path.join(TMP, `muted-${n}.json`);
  p.tokensPath = path.join(TMP, `tokens-${n}.json`);
  p.credentialsPath = CREDS;
  p.retryWaitsMs = [0, 0, 0];
  // 08:00 의 모양 — 밤새 토큰이 만료돼 있다
  fs.writeFileSync(p.tokensPath, JSON.stringify({ normal: { access_token: 'old', refresh_token: 'r', expiry_date: 0 } }), 'utf-8');
  down = {};
  calls = [];
  return { p, alerts, judged };
}
const ids = (c) => (c ? c.events.map((e) => e.id) : null);
const ALL = ['t1', 'w2', 'w1'];

try {
  // ── ① 다시 부르기 ───────────────────────────────────────────────────────
  for (const bad of [500, 503, 429, 'net']) {
    await part(`토큰 ${bad}`, async () => {
      const { p } = poller();
      down = { token: [bad] };
      eq(`① 토큰 갱신이 한 번 ${bad} → 다시 불러 일정을 받는다`, ids(await p.refreshCache()), ALL);
      eq(`① ${bad} — 두 번 불렀다`, count('token'), 2);
    });
  }
  await part('계속 500', async () => {
    const { p } = poller();
    down = { token: 'always:500' };
    eq('① 계속 500 이면 null', await p.refreshCache(), null);
    eq('① 계속 500 — 네 번에서 그만', count('token'), 4);
    eq('① 까닭은 busy', p.downWhy, 'busy');
  });
  await part('거절', async () => {
    const { p } = poller();
    down = { token: 'always:400' };
    eq('① 로그인이 풀린 거절(400)은 null', await p.refreshCache(), null);
    eq('① 거절은 다시 안 부른다', count('token'), 1);
    eq('① 까닭은 auth', p.downWhy, 'auth');
  });

  // ── ② 못 읽음을 「일정 없음」으로 안 적는다 ──────────────────────────────
  await part('목록 500', async () => {
    const { p, judged } = poller();
    await p.refreshCache();
    down = { list: 'always:500' };
    eq('② 달력 목록을 못 읽으면 null(빈 일정이 아님)', await p.refreshCache(), null);
    eq('② 앞서 받은 캐시가 남는다', ids(p.getCache()), ALL);
    await p.poll();
    eq('② 폴링도 캐시를 안 비운다', ids(p.getCache()), ALL);
    eq('② 가짜 「삭제된 일정」 판단을 안 부른다', judged.length, 0);
  });
  await part('달력 하나 500', async () => {
    const { p, judged } = poller();
    down = { work: 'always:500' };
    const first = await p.today();
    eq('② 처음부터 하나를 못 읽으면 나머지는 싣고 빠진 이름을 적는다', [ids(first), first?.missing], [['t1'], ['업무']]);
    down = {};
    const again = await p.today();
    eq('② 빠진 달력이 있으면 오늘 캐시라도 새로 받는다', [ids(again), again?.missing], [ALL, undefined]);
    down = { work: 'always:500' };
    await p.poll();
    eq('② 오늘 읽은 적이 있으면 그 달력 일정을 그대로 둔다', [ids(p.getCache()), p.getCache().missing], [ALL, undefined]);
    down = { work: ['cut'] };
    await p.poll();
    eq('② 답을 받다 끊긴 달력도 일정을 안 잃는다', ids(p.getCache()), ALL);
    eq('② 그때도 「삭제된 일정」 판단이 없다', judged.length, 0);
  });

  // ── ③ 폴링이 영영 안 멈춘다 ─────────────────────────────────────────────
  for (const [status, re] of [[500, /응답하지 않아/], [400, /인증 갱신 필요/]]) {
    await part(`폴링 ${status}`, async () => {
      const { p, alerts } = poller();
      down = { token: `always:${status}` };
      for (let i = 0; i < 5; i++) await p.poll();
      eq(`③ ${status} 다섯 번 — 안내는 한 번`, alerts.length, 1);
      ok(`③ ${status} 안내가 까닭에 맞다 (받음 ${alerts[0]})`, re.test(alerts[0] ?? ''));
      down = {};
      await p.poll();
      eq(`③ ${status} 이 풀리면 재시작 없이 다시 읽는다`, ids(p.getCache()), ALL);
    });
  }
  await part('이슈 줄', async () => {
    errorCollector.getAndClear();
    const { p } = poller();
    down = { token: 'always:500' };
    for (let i = 0; i < 5; i++) await p.poll();
    eq('③ 이어지는 같은 실패는 「봇 쪽에서 있었던 일」에 한 줄', errorCollector.getAndClear().filter((e) => e.source === 'CalendarPoller').length, 1);
  });

  // ── ④ 브리핑 ───────────────────────────────────────────────────────────
  /** 12/16 08:00 에 실제로 나간 글(앞부분). */
  const INCIDENT = [
    '☀️ 실장님, 좋은 아침이에요. 12/16(수) 오늘 할 일 1건, 일정은 캘린더 도구가 없어 확인하지 못했어요.',
    '• 오늘 할 일',
    '    ◦ 12/11 정오 데이터 동기화 분석 해설 미완 1건 처리 · 5일 경과',
    '• 일정',
    '    ◦ 캘린더 데이터가 오지 않았고 캘린더 도구도 이 세션에 없어 일정을 확인하지 못했어요',
    '• PC 상태 — 가동 1.4일 · 커밋 50.1%',
    '• 날씨 — 7.7°C, 오전 흐림, 오후 비',
  ].join('\n');
  const INTERNAL = /캘린더|도구|세션|데이터가/;

  function brief(text, p) {
    const sent = [];
    const spawns = [];
    const s = new AssistantScheduler(async (t) => { sent.push(t); },
      async (prompt, opts) => {
        spawns.push({ prompt, opts });
        return { text, costUsd: 0, sessionId: 's', subtype: 'success', isError: false, toolCalls: 2, servedBy: 'claude' };
      }, TMP, undefined, { reportLog: async () => ({ error: '시험 — report-log 를 안 부른다' }) });
    s.loadConfig();
    s.saveCosts = () => {};
    s.recordSessionCost = () => {};
    s.isNonWorkingDay = () => ({ skip: false });
    s.briefingPrechecks = async () => [];
    s.mondayBriefingExtra = async () => '';
    s.calendarPoller = p;
    return { s, sent, spawns };
  }
  const mark = () => (fs.existsSync(MARK) ? JSON.parse(fs.readFileSync(MARK, 'utf-8')) : null);
  const followLive = () => recurring.snapshot()['scheduler:briefing-calendar']?.live ?? 0;

  await part('사고 재현', async () => {
    const { p } = poller();
    down = { token: 'always:500' };
    const { s, sent, spawns } = brief(INCIDENT, p);
    const r = await s.executeBriefing();
    ok(`④ 안쪽 사정이 안 나간다 (받음\n${r.text})`, !INTERNAL.test(r.text.replace('데이터 동기화', '')));
    const lines = r.text.split('\n');
    eq('④ 첫 줄은 할 일 건수까지만', lines[0], '☀️ 실장님, 좋은 아침이에요. 12/16(수) 오늘 할 일 1건이에요.');
    eq('④ 일정 자리에 정한 한 줄(할 일 다음)', lines[3], '• 일정 — 구글 달력이 잠시 응답하지 않음, 확인되는 대로 따로 보냄');
    ok('④ 나머지 불릿은 그대로', r.text.includes('12/11 정오 데이터 동기화') && r.text.includes('• PC 상태') && r.text.includes('• 날씨'));
    ok('④ 없는 달력 도구를 허락 목록에 안 적는다', !(spawns[0].opts.allowedTools ?? []).some((t) => t.startsWith('mcp__')));
    ok('④ 모델에게 일정 줄을 쓰지 말라고 한다', /봇이 넣습니다/.test(spawns[0].prompt));

    // ── ⑤ 돌아오면 일정만 한 번 ──
    await s.deliverBriefing(r, 'scheduled');
    eq('⑤ 자국에 일정을 빚졌다고 남는다', [mark()?.calendar, followLive()], ['owed', 1]);
    await s.sendOwedCalendar();
    eq('⑤ 아직 안 돌아왔으면 조용하다', sent.length, 1);

    // 설정 다시 읽기 → 다시 걸린다
    s.clearAllTimers();
    eq('⑤ 설정 다시 읽기가 지운다', followLive(), 0);
    s.armCalendarFollowUp();
    eq('⑤ 다시 걸린다', followLive(), 1);
    s.clearAllTimers('stop');

    // 재시작 → 새 스케줄러가 자국을 보고 이어 받는다
    const next = brief(INCIDENT, p);
    next.s.armCalendarFollowUp();
    eq('⑤ 재시작해도 이어 받는다', followLive(), 1);
    down = {};
    await next.s.sendOwedCalendar(at('09:00'));
    eq('⑤ 돌아오면 한 통', next.sent, ['🗓 실장님, 아침에 못 보낸 오늘 일정 3건이에요.\n'
      + '• 일정\n    ◦ 21:00 데일리 미팅\n    ◦ 22:00 고객 대응 회의\n    ◦ 23:00 주간 회의 &lt;R&amp;D&gt;']);
    eq('⑤ 자국과 타이머를 걷는다', [mark()?.calendar, mark()?.how, followLive()], [undefined, 'scheduled', 0]);
    await next.s.sendOwedCalendar();
    eq('⑤ 두 번은 안 보낸다', next.sent.length, 1);
  });

  await part('슬랙이 실패', async () => {
    fs.writeFileSync(MARK, JSON.stringify({ date: DAY, how: 'scheduled', calendar: 'owed' }));
    const { p } = poller();
    const { s, sent } = brief(INCIDENT, p);
    const send = s.sendMessage;
    s.sendMessage = async () => { throw new Error('슬랙 실패(시험)'); };
    await s.sendOwedCalendar().catch(() => {});
    eq('⑤ 못 보냈으면 빚이 남는다', mark()?.calendar, 'owed');
    s.sendMessage = send;
    await s.sendOwedCalendar();
    eq('⑤ 다음 차례에 보낸다', [sent.length, mark()?.calendar], [1, undefined]);
    fs.writeFileSync(MARK, JSON.stringify({ date: '2026-01-01', how: 'scheduled', calendar: 'owed' }));
    s.armCalendarFollowUp();
    eq('⑤ 어제 빚은 안 이어 받는다', followLive(), 0);
  });

  // ── ⑥ 늦게 보낼 때 이미 끝난 일정 ────────────────────────────────────────
  const HEAD = '🗓 실장님, 아침에 못 보낸 오늘 일정';
  const NONE = '🗓 실장님, 아침에 못 읽은 구글 달력을 확인했어요.';
  const DAYOFF = { id: 'd1', summary: '창립기념일', status: 'confirmed', start: { date: DAY }, end: { date: DAY } };
  /** 그 시각에 달력이 돌아왔을 때 나가는 글. `items` 를 주면 달력에 그것만 있다. */
  const late = async (hm, items) => {
    const saved = Object.values(CALS).map((c) => c.items);
    if (items) Object.values(CALS).forEach((c, i) => { c.items = i ? [] : items; });
    try {
      fs.writeFileSync(MARK, JSON.stringify({ date: DAY, how: 'scheduled', calendar: 'owed' }));
      const { s, sent } = brief(INCIDENT, poller().p);
      await s.sendOwedCalendar(at(hm));
      eq(`⑥ ${hm} — 한 통이고 빚을 지운다`, [sent.length, mark()?.calendar], [1, undefined]);
      return sent[0];
    } finally {
      Object.values(CALS).forEach((c, i) => { c.items = saved[i]; });
    }
  };
  await part('끝난 일정', async () => {
    const [t, g, w] = ['    ◦ 21:00 데일리 미팅', '    ◦ 22:00 고객 대응 회의', '    ◦ 23:00 주간 회의 &lt;R&amp;D&gt;'];
    const text = (...lines) => lines.join('\n');
    eq('⑥ 모두 남음 — 건수만, 끝났다는 말 없음', await late('20:59'), text(`${HEAD} 3건이에요.`, '• 일정', t, g, w));
    eq('⑥ 일부 지남 — 끝난 것은 건수만', await late('21:55'), text(`${HEAD} 중 남은 2건이에요. 1건은 이미 끝났어요.`, '• 일정', g, w));
    eq('⑥ 시작 시각 정각부터 진행 중', await late('21:00'), text(`${HEAD} 3건이에요.`, '• 일정', `${t} — 진행 중, 21:50까지`, g, w));
    eq('⑥ 끝 시각 정각이면 끝난 것', await late('21:50'), text(`${HEAD} 중 남은 2건이에요. 1건은 이미 끝났어요.`, '• 일정', g, w));
    eq('⑥ 진행 중과 지난 것이 함께', await late('22:10'),
      text(`${HEAD} 중 남은 2건이에요. 1건은 이미 끝났어요.`, '• 일정', `${g} — 진행 중, 22:50까지`, w));
    eq('⑥ 모두 지남', await late('23:55'), `${NONE} 오늘 남은 일정은 없어요. 3건은 이미 끝났어요.`);
    eq('⑥ 처음부터 없음', await late('13:00', []), `${NONE} 오늘 일정은 없어요.`);
    eq('⑥ 종일은 늦은 시각에도 남는다', await late('23:55', [DAYOFF, raw('m', '10', '오전 회의')]),
      text(`${HEAD} 중 남은 1건이에요. 1건은 이미 끝났어요.`, '• 일정', '    ◦ 종일 창립기념일'));
    const utc = { ...raw('u', '10', '해외 통화'), start: { dateTime: `${DAY}T05:00:00Z` }, end: { dateTime: `${DAY}T06:00:00Z` } };
    eq('⑥ 시간대 표기가 달라도 시각으로 견준다', await late('14:30', [utc]),
      text(`${HEAD} 1건이에요.`, '• 일정', '    ◦ 14:00 해외 통화 — 진행 중, 15:00까지'));
    // 날을 넘기는 일정 — 날짜 없이 「10:00까지」면 이미 지난 시각으로 읽힌다
    const near = (days, hm) => new Date(at(hm).getTime() + days * 86_400_000);
    const md = (d) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(5, 10).replace('-', '/');
    const span = (id, title, from, to) => ({ ...raw(id, '10', title), start: { dateTime: from.toISOString() }, end: { dateTime: to.toISOString() } });
    const [prev, next] = [near(-1, '22:00'), near(1, '10:00')];
    eq('⑥ 어제 시작했거나 내일 끝나면 그 시각에 날짜를 붙인다',
      await late('09:30', [span('a', '야간 시험', prev, at('10:00')), span('b', '이틀 시험', at('09:00'), next)]),
      text(`${HEAD} 2건이에요.`, '• 일정', `    ◦ ${md(prev)} 22:00 야간 시험 — 진행 중, 10:00까지`,
        `    ◦ 09:00 이틀 시험 — 진행 중, ${md(next)} 10:00까지`));
  });

  await part('일정 불릿이 마지막', async () => {
    const { p } = poller();
    down = { token: 'always:500' };
    const text = '☀️ 실장님, 좋은 아침이에요. 오늘 할 일 1건이에요. 일정은 못 봤어요.\n• 오늘 할 일\n    ◦ 가\n• 일정\n    ◦ 못 봄\n\n*지난주 요약*\n보고서 3건';
    const r = await brief(text, p).s.executeBriefing();
    eq('④ 일정 불릿 뒤에 이어진 주간 요약은 안 지운다', r.text,
      '☀️ 실장님, 좋은 아침이에요. 오늘 할 일 1건이에요.\n• 오늘 할 일\n    ◦ 가\n'
      + '• 일정 — 구글 달력이 잠시 응답하지 않음, 확인되는 대로 따로 보냄\n\n*지난주 요약*\n보고서 3건');
  });

  await part('할 일에 캘린더라는 말', async () => {
    const { p } = poller();
    down = { token: 'always:500' };
    const text = '☀️ 실장님, 좋은 아침이에요. 오늘 할 일 2건이에요.\n• 오늘 할 일\n    ◦ 캘린더 데이터 동기화 점검\n    ◦ 달력 도구 정리\n'
      + '• 일정\n    ◦ 캘린더 데이터가 오지 않아 확인 못 함\n• 날씨 — 7°C, 캘린더 도구가 이 세션에 없어 일정 못 봄';
    const r = await brief(text, p).s.executeBriefing();
    ok(`④ 할 일 줄은 「캘린더」라는 말이 있어도 남는다 (받음\n${r.text})`,
      r.text.includes('캘린더 데이터 동기화 점검') && r.text.includes('달력 도구 정리'));
    ok(`④ 사정을 설명한 줄은 걷힌다 (받음\n${r.text})`, !r.text.includes('오지 않아') && !r.text.includes('세션에 없어'));
    ok(`④ 사정이 붙은 날씨 줄은 그 구절만 걷고 남는다 (받음\n${r.text})`, r.text.split('\n').includes('• 날씨 — 7°C'));
  });

  await part('로그인이 풀림', async () => {
    const { p } = poller();
    down = { token: 'always:400' };
    const r = await brief(INCIDENT, p).s.executeBriefing();
    ok('④ 로그인이 풀린 날은 「잠시」라고 안 한다', r.text.includes('• 일정 — 구글 달력 로그인이 풀려 못 읽음, 다시 로그인하시면 따로 보냄'));
  });

  await part('달력 하나만 못 읽음', async () => {
    const { p } = poller();
    down = { work: 'always:500' };
    const text = '☀️ 실장님, 좋은 아침이에요. 12/16(수) 오늘 할 일 0건, 일정 1건이에요.\n• 오늘 새로 할 일 없음\n• 일정\n    ◦ 21:00 데일리 미팅\n• 날씨 — 7°C';
    const { s, spawns } = brief(text, p);
    const r = await s.executeBriefing();
    eq('④ 읽은 일정은 그대로 · 빠진 달력은 한 줄', r.text,
      text.replace('\n• 날씨', '\n• 일정 일부 — 「업무」 달력이 잠시 응답하지 않음, 확인되는 대로 남은 일정을 다시 보냄\n• 날씨'));
    ok('④ 읽은 일정이 모델에게 간다', spawns[0].prompt.includes('데일리 미팅'));
    eq('④ 빚으로 센다', r.calendarOwed, true);
  });

  await part('평일', async () => {
    const { p } = poller();
    const text = '☀️ 실장님, 좋은 아침이에요. 12/16(수) 오늘 할 일 0건, 일정 3건이에요.\n• 오늘 새로 할 일 없음\n• 일정\n    ◦ 21:00 데일리 미팅';
    const { s, sent } = brief(text, p);
    const r = await s.executeBriefing();
    eq('④ 달력이 멀쩡하면 글을 안 건드린다', [r.text, !!r.calendarOwed], [text, false]);
    await s.deliverBriefing(r, 'scheduled');
    eq('⑤ 빚이 없으면 타이머도 없다', [mark()?.calendar, followLive(), sent.length], [undefined, 0, 1]);
  });

  await part('실패한 회차', async () => {
    const { p } = poller();
    down = { token: 'always:500' };
    const { s } = brief('', p);
    const r = await s.executeBriefing();
    eq('④ 빈 답에 일정 줄을 붙여 성공처럼 만들지 않는다', r.text, '');
  });
} finally {
  globalThis.fetch = realFetch;
  recurring.resetForTest();
  fs.rmSync(TMP, { recursive: true, force: true });
}

if (fails.length) {
  console.log(`실패 ${fails.length}건\n`);
  for (const f of fails) console.log('  ✗ ' + f);
  process.exit(1);
}
console.log('통과 — 아침 브리핑과 구글 달력 (잠깐 넘어진 답은 다시 부름 · 못 읽음을 「일정 없음」으로 안 적음 · 폴링이 영영 안 멈춤 · '
  + '안쪽 사정 대신 정한 한 줄 · 돌아오면 일정만 한 번, 재시작을 지나도 · 늦게 보낼 때 끝난 일정은 건수만)');
process.exit(0);
