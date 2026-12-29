import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn, execSync } from 'child_process';
import { pythonCommand } from './python-command';
import { groupStepAfterLimit, runScriptFirst, scriptFirstOn, scriptRecord, type ScriptFirstConfig } from './script-first';
import { discoveryRunnerArgs, gateDiscoveryReport, publishDiscoveryRound } from './discovery-report-gate';
import Holidays from 'date-holidays';
import { Logger } from './logger';
import { CalendarPoller, type CalendarCache } from './calendar-poller';
import { CALENDAR_BY_BOT, owedCalendarText, withCalendarGap, type CalendarGap } from './briefing-calendar';
import { errorCollector } from './error-collector';
import { isRateLimitText, isSessionRateLimited, isSubscriptionOffText } from './rate-limit-utils';
import { listNasQueue, buildNasQueueBlocks } from './nas-confirm';
import { isWorkAssistantEnabled, briefNudge, quickUpdate,
  noteUpdate, stageUpdate, summaryCandidates, summaryApply,
  refreshBoardIfChanged, isQuietPeriod, sessionFocusWithin, currentStore,
  offsitePush, commitHarvest, remindDue, remindDone, deliverHeld, finishDrawerTurn, closeDrawerCapture, captureToInbox,
  workAssistantRoot, mailCandidates, mailMark, mailQuiet, mailQuietMark, digestMorning, digestMorningAck, shortMorning, boardOutputToTell, dropCapture,
  offDays, ymd, narrowTask, narrowCard, narrowApply, narrowCodex, codexTurn, codexWritableDirs, commitVaultLeftovers,
  improveGather, improveAccept, improveShow, improvePosted, improveDecide, runTasks, sessionDmClosed,
  morningHold, morningOpen } from './work-assistant';
import * as sessionDm from './session-dm';
import { agyRungsOn, agyText } from './agy-turn';
import { AGY_BRIEF_NOTE, AGY_FOCUS_NOTE, parseTaskList, parseFocusReply, runActions, validateActions } from './agy-actions';
import type { QuickOutcome } from './work-assistant';
import { alertRouteOn, buildDeskLine, buildDeskBullets, holdNotice, DESK_SITE } from './alert-route';
import { personaNote } from './persona';
import { alertRefMetadata } from './dm-context';
import { awayMarks, awayRule } from './away-mark';

/** 세나 정체성을 앞에 붙인 지시(2026-11-02 결정 F) — 정체성 파일을 못 읽으면 지시만 그대로. */
export function withSena(rules: string): string {
  return [personaNote(workAssistantRoot(), undefined, 'output'), rules].filter(Boolean).join('\n\n');
}
import { engineState } from './engine-state';
import { codexQuota } from './codex-quota';
import { caught, every, noteConfig, once, type RunFailure, type Task } from './recurring';
import { claudeSubscriptionStop, dmFallbackOn, dmLadder } from './dm-fallback';
import { currentPick, routeCreditOpen } from './credit-route';
import { busyHold } from './busy-hold';
import { thrownClaudeBlock } from './engine-tap';
import { runGptTools, type GptRunnerConfig } from './gpt-runner';
import { mailReadsAgain, READ_ONLY_TOOLS, type TurnOutcome } from './turn-outcome';
import { buildImproveBlocks, improveEnabled, improvePreviewText,
  IMPROVE_DECISIONS, IMPROVE_ID_RE } from './improve-message';
import { boardLabel, boardPushAuthBroken, boardPushTarget, boardQueueEnabled, deskOrigin, drain, event as recordEvent } from './board-queue';
import { BoardPush } from './board-push';
import type { ContactItem, QueueItem } from './board-queue';
import { config } from './config';
import { ladderEventLines, ladderTable, ladderText, sameTier, serviceAgy, serviceCodex } from './model-ladder';
import { ISSUE_HEAD, issueSourceLabel, summarizeIssues } from './issue-summary';
import { ActionPipeline, parseWindow, reportLogAvailable, reportLogState, runReportLog } from './action-pipeline';
import type { ThreadApi } from './action-pipeline';

/**
 * 처리 제안 타이머 간격. **이 값이 곧 멈춘 제안이 다시 움직이기까지의 최대 시간이다** —
 * 사용량 한도가 풀린 뒤 · 병합 대기 한 시간 뒤. 밤 검토도 이 타이머가 시간대 안에서 시작한다.
 */
const ACTIONS_TICK_MS = 3_600_000;

/**
 * 열린 채 남은 분석 회차를 report-log 정리 작업(`sweep`)에 넘기는 간격과 기준.
 *
 * **6시간인 까닭** — 세션 한 번(최대 60~90분)에 러너 기다림(~2시간)을 더한 것보다 길어, 돌고 있는
 * 회차를 닫지 않는다. 한도로 멈춘 회차가 그 사이 `partial` 로 저장돼도 손해가 없다 — 이어받은 세션이
 * 임시 파일을 다시 쓰면 report-log 가 그 회차를 정상 저장한다(빈 임시 파일일 때만 「이미 저장」 으로
 * 돌려준다 · partial → complete 는 허용). 처리 제안 타이머와 따로 둔다 — 처리 제안을 꺼도 정리는 돌아야 한다.
 */
const RUN_SWEEP_MS = 3_600_000;
const RUN_SWEEP_OLDER_THAN_HOURS = 6;

/**
 * 업무 넛지 시각. 09:00 데일리 미팅 직전이라는 것이 이 값의 전부다 —
 * 설정으로 뺄 이유가 생기면 그때 뺀다.
 */
const WORK_NUDGE_TIME = '08:55';
/**
 * PC 밖으로 사본을 내보내는 시각. **그날 일이 끝난 뒤 한 번**이라 20:00 이다
 * (자정·정오는 이 PC 의 데이터 동기화 일정이지 백업에 맞는 시각이 아니다).
 *
 * **쉬는 날도 돈다** — 주말에도 판을 누르므로 일하는 날만 하면 그 사이가
 * 통째로 밖에 없다.
 */
const OFFSITE_PUSH_TIME = '20:00';
/**
 * 오후 체크인 넛지 시각. **진행이 들어오는 유일한 입구가 체크인인데**, 그것이
 * 「그날 첫 접촉」에만 걸려 있어 슬랙을 안 여는 날은 아무것도 안 들어왔다.
 *
 * 아침(08:55)은 어제 것을, 오후는 오늘 것을 묻는다 — **같은 질문을 두 번 밀지
 * 않는다.** 재촉은 무시를 부르고, 무시되기 시작한 장치는 죽는다.
 *
 * 17:00 인 이유: 하루가 끝나기 전이되 아직 자리에 있을 시각. 무시되기 시작하면
 * 시각을 옮기지 말고 **오후 것부터 끈다**(그게 이 값의 유일한 조정 방향이다).
 */
// 17:00 오후 체크인은 2026-08-26 에 걷었다 — 「칸반에서 항목 보고 업데이트
// 요청하는 것이 훨씬 자연스럽고 편해졌다 · 복잡한 건만 스탠리와 이야기」(사용자).
// 넛지할 것이 있으면 판이 깜빡인다(`alarm_tasks`). 되살리려면 그 판단부터 뒤집는다.
/**
 * 판 큐를 가져오는 간격. **이 값이 곧 무를 수 있는 시간이다** — 빠르게 만드는
 * 것과 무를 수 있는 것은 같은 손잡이의 양끝이라, 30초에서 5초로 내리며 무르기를
 * 내주었다(2026-08-13).
 *
 * 무르기를 내줘도 되는 이유: 상태는 **반대 버튼이 이미 있다**(완료를 잘못 눌렀으면
 * 대기를 누른다). 잃는 것은 「노션에 아예 안 쓰이게」뿐이고 실제 손해는 진행 로그
 * 한 줄이다. **연기만 예외** — 연기 횟수는 안 내려간다.
 *
 * 값이 싼 이유: 큐 객체는 요청을 처리하는 동안만 과금되고 놀 때는 재워 두므로,
 * 자주 물어도 실행 시간 기준 무료분의 1% 안쪽이다.
 *
 * **5초에서 2초로 내렸다** (2026-08-29). 칸반 기준으로 끝에서 끝까지 재 보니
 * 판에서 누른 뒤 카드가 바뀌기까지 버튼은 7.0초 · 프롬프트는 21.9초인데, 그중
 * **평균 2.5초를 여기서 그냥 기다리고 있었다**(주기의 절반). 2초면 평균 1.0초다.
 *
 * ⚠️ **1초로는 안 내린다** — 24시간 도는 타이머라 하루 86,400회가 되어 워커 무료
 * 한도 100,000회에 닿는다. 판을 여는 요청·지문 확인이 같은 한도를 쓴다.
 * 2초면 43,200회로 절반 아래에 머문다.
 *
 * ⛔ **그 절반 아래가 76%까지 찼다** (2026-09-01 Cloudflare 알림 · 재는 기간은
 * 08/30 UTC 로 **새 주기의 첫 온전한 하루**였다). 위 계산이 틀린 것이 아니라
 * **43,200 을 혼자 쓰는 것이 이미 컸다** — 하루의 43%를 아무도 판을 안 눌러도
 * 쓴다. 한도에 닿으면 워커가 실패하고 **판이 죽는다.**
 */
const BOARD_QUEUE_POLL_MS = 2_000;
/**
 * 자는 동안에는 이만큼 벌린다. **낮은 한 글자도 안 느려진다** — 잃는 것은
 * 새벽에 누른 것이 최대 30초 뒤에 반영되는 것뿐이고, 그 시간대에 판을 누르는
 * 일이 드물다.
 *
 * 07~23 을 2초로 두면 하루 **43,200 → 29,760회**(−31%). 더 줄여야 하면 다음
 * 손잡이는 **낮 주기**다(3초면 20,160회 · −53% · 누른 뒤 평균 0.5초 손해).
 * 밤을 아예 끄지 않는 이유는 폰으로 늦게 누른 것이 아침까지 안 가기 때문이다.
 */
const BOARD_QUEUE_NIGHT_MS = 30_000;
const BOARD_QUEUE_AWAKE_FROM = 7;
const BOARD_QUEUE_AWAKE_TO = 23;
/**
 * 알림 연결(`board-push.ts`)이 정상일 때의 안전망 주기 (2026-10-01). 판에서 누르면
 * 워커가 알림을 보내 바로 가져가므로, 묻는 것은 알림을 놓쳤을 때를 위한 것뿐이다.
 * 하루 29,760회 → 1,440회. **연결이 이상하면 위 2초·30초로 저절로 돌아간다.**
 */
const BOARD_QUEUE_PUSH_SAFETY_MS = 60_000;

/**
 * 지금 몇 초마다 봐야 하나. **타이머는 그대로 2초로 두고 이 값으로 건너뛴다** —
 * 주기를 갈아 끼우면 시각이 바뀌는 순간 타이머를 다시 걸어야 하고, 다시 거는
 * 자리는 `clearAllTimers()` 와 짝이 안 맞으면 조용히 사라진다(`check:timers` 가
 * 세는 그 구멍이다). 건너뛰기는 짝이 하나뿐이라 그 위험이 없다.
 */
export function boardQueueGapMs(now: Date = new Date(), pushHealthy = false): number {
  // **알림 연결이 정상이면 안전망만 남긴다** — 새것은 알림이 바로 깨워 가져가고, 이
  // 주기는 알림을 놓쳤을 때 늦어도 이만큼 뒤에 줍는 몫이다(GPT 6.1 sol 검토 · 2026-10-01).
  if (pushHealthy) return BOARD_QUEUE_PUSH_SAFETY_MS;
  const h = now.getHours();
  const awake = h >= BOARD_QUEUE_AWAKE_FROM && h < BOARD_QUEUE_AWAKE_TO;
  return awake ? BOARD_QUEUE_POLL_MS : BOARD_QUEUE_NIGHT_MS;
}

/** 이 주기로 하루를 돌면 워커 요청이 몇 번인가. 검사가 천장을 이 값으로 본다.
 *  **알림 연결이 끊긴 날이 기준**이다 — 그날도 한도 안에 있어야 한다. */
export function boardQueueDailyCalls(): number {
  const awakeH = BOARD_QUEUE_AWAKE_TO - BOARD_QUEUE_AWAKE_FROM;
  return Math.round(awakeH * 3600_000 / BOARD_QUEUE_POLL_MS
    + (24 - awakeH) * 3600_000 / BOARD_QUEUE_NIGHT_MS);
}
/**
 * 메일을 얼마마다 보나 · 몇 시부터 몇 시까지 (2026-08-18 사용자 결정).
 *
 * **한 번 보는 데 1.3초**라 이 간격이 싼 것은 아니다 — Outlook 을 그냥 읽고
 * 망을 안 탄다. 비싼 것은 **후보가 나왔을 때 띄우는 세션**이고, 그것은
 * 하루 여섯 번쯤이다(거르개 통과가 하루 대여섯 통).
 *
 * 창 밖에는 숨만 돌고 아무것도 안 한다. 「조용히」 기간은 파이썬이 막는다.
 *
 * **쉬는 날에는 말을 안 건다** (2026-08-21 사용자 결정). 전에는 임원 메일이
 * 주말에도 온다는 이유로 가리지 않았는데, 그것 때문에 **건강검진일에 후보가
 * 세 번 나갔다.** 메일은 쌓아 두는 것이 안전하다 — 넘기기가 성공해야 표시가
 * 옮겨지므로 **안 넘기면 그대로 남아 있다가 다음 업무일에 한꺼번에 나온다.**
 * 거슬러 읽는 상한이 7일이라 나흘짜리 연휴까지는 통째로 들고 온다.
 *
 * 그래서 첫 회차를 **8시**로 내렸다 — 브리핑과 같은 시각이라 쉬는 날에 쌓인
 * 것이 아침 한자리에서 같이 읽힌다. 7시는 사람이 아직 화면 앞에 없는 시각이라
 * 한 시간 일찍 나가는 값이 없었다.
 */
const MAIL_POLL_MS = 600_000;
/**
 * 볼트에 남은 변경을 모아 커밋하는 간격 (2026-10-19 · `commitVaultLeftovers`). 쉬는 날에도 돈다 —
 * 밖으로 나가는 것이 아니라 볼트 안에 되돌릴 지점을 남기는 일이다. 바뀐 것이 없으면 git 상태만 묻고 끝난다.
 */
const VAULT_SWEEP_MS = 600_000;
const MAIL_POLL_FROM_HOUR = 8;
const MAIL_POLL_TO_HOUR = 20;
/** 보고서 파일 시각을 세션 시작과 견줄 때의 여유 — `reportProduced` 참조. */
const MTIME_SLACK_MS = 50;
/**
 * 시각 알림을 보는 간격. **이 값이 곧 늦게 울릴 수 있는 최대 시간이다** —
 * 「11시에」 부탁한 것이 11:02 에 오는 것은 괜찮지만 11:10 은 늦다.
 *
 * 다음 울릴 시각을 계산해 한 번만 예약하는 편이 싸 보이지만, 그러면 **그 사이에
 * 새로 걸린 알림을 못 본다** — 예약을 다시 잡을 자리가 어디에도 없다(판에서도
 * 세션에서도 걸 수 있다). 되풀이해 보는 값이 그 구멍보다 싸다.
 *
 * ⚠️ **2분은 늦었다** (2026-09-22 사용자 「정시에 오지 않는다」). 실측 — 알림이
 * `08:38` 인데 울림 자국이 `08:39:10` 이었다(70초). 임의 시각에 시작하는
 * 되풀이라 **0~2분 늦고 평균 1분**이다.
 *
 * **값은 재 보고 정했다** — 한 번 도는 데 **0.17초**다(세션을 안 띄우고 볼트만
 * 읽어 돈이 안 든다). 30초면 12시간에 1,440번 · 합쳐 4분 남짓이라 1% 아래고,
 * 늦는 폭은 ≤30초가 된다. 「그 시각에 울린다」는 이름값은 그 정도면 한다.
 */
const REMIND_POLL_MS = 30_000;
const REMIND_FROM_HOUR = 8;
const REMIND_TO_HOUR = 20;
/**
 * 보류한 세션 지시를 볼 간격(2026-11-03). **시각과 쉬는 날을 안 가린다** — 막힌 엔진은 밤에도 풀리고, 풀리면 바로
 * 보내야 맡긴 일이 이어진다. 보낸 것을 알리는 DM 만 「조용히」 기간에 멈춘다(보내기는 그대로).
 */
const HELD_POLL_MS = 120_000;
/**
 * 노션이 직접 고쳐졌는지 보는 간격. **이 값이 곧 화면이 낡아 있을 수 있는
 * 최대 시간이다.** 안 바뀌었으면 1행 질의(0.5초)로 끝나므로 짧게 잡아도
 * 싸다 — 3분이면 하루 160회, 노션 한도(초당 3회 평균) 근처에도 못 간다.
 */
const NOTION_WATCH_MS = 180_000;
/**
 * 판 맨 위 한 줄을 갱신하는 창. 업무일 **07·09·11·13·15·17·19시** 일곱 번.
 *
 * **여기만 돈이 든다.** 앞의 폴러들은 파일·HTTP 한 번이지만 이쪽은 세션 하나다.
 * 실제로 얼마 나갔는지는 `.assistant-costs.json` 의 `focus` 항목으로 센다.
 * **추정하지 말고 거기서 본다** — 첫 두 회 실측 **$0.93/회**로 추정($0.10~0.15)의
 * 여섯 배였다. 한 줄 쓰는 데 든 것이 아니라 **들고 시작한 문맥**이 컸다(캐시 쓰기
 * 7.7만 토큰). 그래서 이 세션은 보이는 도구를 두 개로 줄인다.
 *
 * **두 시간 간격인 이유는 시간이 흐르면 답이 바뀌기 때문이다.** 업무가 그대로여도
 * 오전 9시의 「오늘 안에 되는 것」과 오후 5시의 그것이 다르다. 매시간까지는 필요
 * 없다고 봤다 — 한 시간 만에 뒤집히는 판단이면 그건 판단이 아니라 소음이다.
 */
const FOCUS_FROM_HOUR = 7;
const FOCUS_TO_HOUR = 19;
const FOCUS_EVERY_HOURS = 2;
/**
 * 짧은 판단이지만 **틀리면 하루의 첫 결정이 틀어진다.** 모델 실험(2026-08-13)에서
 * 이 방의 판단은 `opus` + `low` 가 정확도·시간 모두 앞섰고, 같은 성격이라 그대로
 * 쓴다 — 「깊게 생각할 것은 적고 무엇을 고를지는 정확해야 하는」 자리다.
 */
const FOCUS_MODEL = 'opus';
const FOCUS_EFFORT = 'low' as const;

/**
 * 카드 요약 — **업무일 하루 한 번, 묶어서 한 호출.**
 *
 * ⚠️ **값을 정하는 것은 업무 수가 아니라 호출 수다**(2026-08-25 실측). 도구를
 * 다 끄고 설정도 안 읽는데 호출마다 밑바탕 6만 토큰이 실린다 — 재료는 2~5천
 * 토큰뿐이라, 건마다 부르면 그 밑바탕 값을 건 수만큼 낸다.
 *
 *   한 건씩 sonnet $0.238/건 · 5건 묶음 sonnet $0.250(건당 $0.050)
 *   → 하루 한 번 몰아서 약 $5/월 · 로그 붙을 때마다면 $16~26/월
 *
 * **벌은 sonnet**(2026-08-25 사용자). haiku 는 절반값인데 두 줄이 15~20자로
 * 짧아 카드가 이미 아는 것만 말했다.
 */
const SUMMARY_TIME = '19:30';
/**
 * 좁은 길 — 판의 「프롬프트」를 세션 없이 한 호출로 처리한다.
 *
 * **판 번호가 여기 한 줄이다.** 사본을 안 만든다 — 만들면 실험 기록과 갈라지고
 * 둘 중 하나는 반드시 낡는다. 다음 판을 올리는 일 = 이 줄을 고치는 일.
 *
 * `BOARD_NARROW=off` 로 끈다. 끄면 오늘까지와 완전히 같은 길(세션)로 돈다.
 *
 * **narrow12** (2026-10-01) — narrow10 에 「짧게 쓴다」 절 하나를 더했다. 99건 짝 비교에서
 * 정확도 같고 출력 −30% · 끝까지 −0.6초. 되돌리는 기준(work-assistant `docs/design.md`
 * 「확정 전 마지막 시험」): 틀린 반영이 한 건이라도 확인되거나 최근 50건에서 다음 행동·제목
 * 놓침이 5%p 넘게 늘면 이 줄을 narrow10 으로 되돌린다.
 */
const NARROW_RULES = 'prompts/board-narrow12.md';
const NARROW_MODEL = 'opus';
const NARROW_EFFORT = 'low' as const;

const SUMMARY_MODEL = 'sonnet';
const SUMMARY_EFFORT = 'low' as const;
/**
 * 한 호출에 넣는 업무 수 상한. 넘치면 **남은 것은 내일 나온다** — 밀린 첫
 * 회차(23건)가 프롬프트를 통째로 부풀리지 않게 하는 문이다. 잘랐으면 로그에
 * 남긴다(조용히 자르면 「다 했다」로 읽힌다).
 *
 * ⚠️ **값보다 시간이 먼저 걸린다** — 12건이 161초였다(실측). 평소는 3~5건이라
 * 30~60초지만 밀린 회차는 상한에 닿으므로 아래 `maxDurationMs` 에 여유를 둔다.
 */
const SUMMARY_MAX = 10;

/**
 * 매일 개선 제안 — 업무일 06:30 에 만들고 08:00 브리핑 뒤에 올린다(2026-10-02 사용자).
 * 구독 세션 하루 한 번 · sonnet · 사고 낮음 · 도구 없음(재료는 본문 · 답은 JSON 글).
 * 켜는 문 `DAILY_IMPROVE=on`(기본 꺼짐 · `improve-message.ts`).
 */
const IMPROVE_TIME = '06:30';
const IMPROVE_MODEL = 'sonnet';
const IMPROVE_EFFORT = 'low' as const;

/**
 * 요약 세션이 돌려준 글 → `{업무 번호: 요약}`.
 *
 * **울타리를 관대하게 벗긴다** — 프롬프트가 코드 울타리를 붙이지 말라고 하지만
 * 붙여 오는 회차가 반드시 생기고, 그때 통째로 버리면 그날 요약이 하나도 안
 * 들어온다. 첫 `{` 와 마지막 `}` 사이만 본다.
 *
 * **모양이 아니면 `null`** — 빈 객체와 갈라야 부르는 쪽이 「형식이 어긋났다」와
 * 「쓸 것이 없다」를 다르게 말할 수 있다.
 */
/** 업무 하나에 대한 답. **요약뿐이다.**
 *
 * 제목은 2026-08-26 에 뺐다 — 「기존 항목에 모두 자동 적용할 필요는 없고,
 * 프롬프트로 업데이트 요청 시 자체 판단」(사용자). 이름을 바꾸는 자리는
 * 프롬프트를 받은 세션 하나이고, `tasks.py summary --apply` 는 `title` 이
 * 실려 와도 버린다. 여기서도 안 나른다 — 안 닿는 값을 나르면 다음에 읽는
 * 사람이 제목이 이 길로 흐른다고 읽는다.
 */
export interface SummaryReply {
  summary: string;
}

export function parseSummaryReply(text: string): Record<string, SummaryReply> | null {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    // 잘라 낸 것은 **늘 `{` 로 시작해 `}` 로 끝난다** — 그러면 `JSON.parse` 는
    // 객체를 주거나 던지거나 둘 중 하나다. 배열·기본값을 거르는 문을 뒀었는데
    // 변이 시험에서 **한 번도 안 걸리는 줄**로 드러나 걷었다(2026-08-25).
    const d = JSON.parse(text.slice(s, e + 1)) as Record<string, unknown>;
    // 모양이 어긋난 값은 **그 칸만 버린다** — 한 칸이 이상하다고 나머지 열한
    // 건을 같이 버리면 그날 요약이 통째로 없어진다.
    //
    // **글자 하나로 온 것도 받는다** — 덩이가 아니라 요약 문자열만 온 모양이다.
    // 안 받으면 모델이 그 모양으로 답한 날은 그날치가 통째로 사라지는데,
    // 뜻이 어긋나지 않으므로 받아 주는 편이 싸다.
    const out: Record<string, SummaryReply> = {};
    for (const [k, v] of Object.entries(d)) {
      if (typeof v === 'string') { out[k] = { summary: v }; continue; }
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const o = v as Record<string, unknown>;
      if (typeof o.summary !== 'string') continue;
      // `title` 이 실려 와도 버린다 — 위 주석 참고.
      out[k] = { summary: o.summary };
    }
    return out;
  } catch {
    return null;
  }
}

export interface AssistantConfig {
  briefing: {
    time: string;        // "HH:MM"
    enabled: boolean;
    calendars?: string[];  // Deprecated: ignored, all calendars are fetched
    excludeCalendars?: string[];
    maxBudgetUsd?: number;
  };
  reminders: {
    beforeMinutes: number;
    pollingIntervalMinutes: number;
    enabled: boolean;
    workingHoursStart: string;  // "HH:00"
    workingHoursEnd: string;    // "HH:00"
    maxBudgetUsd?: number;
  };
  analysis: {
    schedule: string;    // "saturday-03:00"
    deliveryTime: string;
    budgetUsd?: number;
    defaults: {
      sessionBudgetUsd: number;
      allowedTools: string[];
      writablePaths: string[];
      maxDurationMinutes?: number;
      maxRetries?: number;
    };
    types: Record<string, {
      enabled: boolean;
      schedule?: string;           // per-type schedule override (e.g. "daily-02:00")
      cadence?: 'weekly' | 'biweekly' | 'monthly';  // default 'weekly'
      cadenceFrom?: string;        // biweekly anchor date (ISO YYYY-MM-DD)
      monthlyWeek?: 'first' | 'last';  // monthly: which week's Saturday
      mode?: 'change-detection';   // reports optional (no-file-generated is OK)
      /** 산출물 없음이 정상인 종류 — 조용한 날 · 변경 없는 달(`noOutputOkType` 참조). */
      noOutputOk?: boolean;
      /** 그 주 보고서를 모으는 종류(weekly-digest) — 앞 종류가 재시도로 밀리면 같이 밀려 그 뒤에 돈다. */
      afterGroup?: boolean;
      /** 일은 스크립트가 끝내고 새로 이상이 생긴 회차만 모델을 부른다(`script-first.ts`, 2026-12-26). */
      scriptFirst?: ScriptFirstConfig;
      tools?: string[];            // type-specific data (e.g. competitors.tools)
      allowedTools?: string[];
      writablePaths?: string[];
      sessionBudgetUsd?: number;
      maxDurationMinutes?: number;
      maxRetries?: number;
      [key: string]: unknown;
    }>;
  };
  /**
   * 처리 제안(report-log). **분석 종류로 두지 않는다** — 완주 검사가 분석 종류마다 보고서
   * 파일을 찾아 매일 「산출물 없음」을 낸다. 절이 없으면 타이머가 꺼지고 버튼 · 요약은 그대로 돈다.
   */
  actions?: {
    enabled?: boolean;        // 한 시간 타이머(이어 가기)
    nightlyReview?: boolean;  // 같은 타이머가 밤 검토도
    reviewWindow?: string;    // "02:00-07:00" — 이 안에서만 새 검토를 시작
  };
}

/** 분석 한 종을 돌린 결과. `resetsAt` 은 리미트가 풀리는 시각(epoch sec)으로,
 *  있으면 재시도를 그 시각 기준으로 잡는다(없으면 종전대로 다음 정시+5분). */
export interface AnalysisRunResult {
  rateLimited: boolean;
  timedOut: boolean;
  /** 세션이 도구 0회로 두 번 다 되묻고 끝남 — 산출물 없음. `completed` 로 적지 않는다. */
  noOutput?: boolean;
  /** 오류로 끝났고 이번 세션이 낸 것이 없음 — 그 까닭(세션 결말 `subtype` · 프롬프트 없음).
   *  `completed` 로 적지 않는다(빈 임시 파일이 정상 「변경 없음」과 같은 `no-output` 으로 저장된다). */
  failed?: string;
  sessionId?: string;
  costUsd: number;
  resetsAt?: number;
  /** 이 회차를 처리한 백엔드(`SessionResult.servedBy`). 세션을 안 띄웠으면 없다. */
  servedBy?: Backend;
  /** 모델 없이 스크립트가 끝낸 회차 — 저장할 때 쓴 쪽을 `runner` 로 남긴다. */
  byScript?: boolean;
  /** 이번 세션이 보고서를 냈나(`reportProduced`) — 저장 때 `--partial` 을 가른다. */
  produced?: boolean;
}

// ── report-log 회차 (5단계 — 쓰는 쪽) ────────────────────────────────
//
// 저장 주체는 스탠리 하나다(report-log `docs/stage5-plan.md` 「쓰는 흐름」). 스탠리가 회차를
// 열어 임시 파일 경로를 받고 → 세션 · 러너는 그 파일에 쓰기만 하고 → 스탠리가 결과에 따라
// 저장한다. 예정일 · 파일 이름은 스케줄이 정한다(모델이 정하지 않는다).

/** 로컬 서버 `POST /trigger?type=@group` — 종류 하나가 아니라 기본 스케줄 그룹을 수동으로. */
export const TRIGGER_GROUP = '@group';

/** 회차의 시작 방식. `retry` 는 원래 회차를 못 연 채 재시도 큐에서 처음 돌 때만 쓴다. */
export type RunTrigger = 'scheduled' | 'retry' | 'manual';

/**
 * 예약 일 마지막 칸(크레딧)을 쓰는 1차 실패 갈래 — 한도·과부하·구독 멈춤·띄우기 전에 터짐(구독 만료·인증)뿐. 입력 문제·시간 초과·
 * 빈 답 같은 실패에는 안 쓴다(파이썬 공통 입구와 같은 규칙 · 12/07 독립 검토).
 */
export const CREDIT_WHY: ReadonlySet<string> = new Set(['rate-limited', 'claude-blocked', 'claude-subscription-stopped', 'threw']);

/** 예약 일 마지막 칸(Claude API 크레딧) 한 회차 상한 — 분석 한 종이 Sonnet 으로 도는 값 안팎(12/07). 1차가 더 낮으면 그 값. */
export const SCHEDULED_CREDIT_BUDGET_USD = 3;

/** 아침 브리핑 지시문(`assistant/prompts/morning-briefing.md`)의 결정론 점검 — 단계 이름과 `python -X utf8` 뒤 인자. */
export const BRIEFING_PRECHECKS: ReadonlyArray<readonly [string, string[]]> = [
  ['3y', ['-m', 'mycelium.batch.daily_pipeline_check']],
  ['3y2', ['-m', 'mycelium.batch.project_rules_check']],
  ['3y3', ['-m', 'mycelium.batch.nas_backup_check']],
  ['3b', ['-m', 'mycelium.auto_classify.confirm_nas', '--list']],
];

export interface BriefingPrecheck { step: string; cmd: string; code: number | null; out: string; }

/** 미리 돌린 점검을 지시문 끝에 붙일 절로 — 지시문이 이 절의 제목을 보고 명령을 다시 안 돌린다. */
export function formatBriefingPrechecks(rows: readonly BriefingPrecheck[]): string {
  const parts = ['## 미리 돌린 점검 결과', '봇이 이 브리핑 직전에 돌렸습니다. 아래 단계의 명령은 다시 실행하지 말고 이 출력으로 판단하세요.'];
  for (const r of rows) {
    const status = r.code === 0 ? '끝남(rc 0)' : r.code === null ? '못 끝냄' : `rc ${r.code}`;
    // 출력 안의 ``` 는 절을 깨므로 바꾸고, 길면 앞뒤를 남긴다(판정 줄이 끝에 올 수 있음)
    const body = (r.out || '(출력 없음)').replace(/```/g, "'''");
    const clipped = body.length > 4000 ? `${body.slice(0, 2000)}\n…(가운데 줄임)…\n${body.slice(-2000)}` : body;
    parts.push(`### ${r.step} — python -X utf8 ${r.cmd} · ${status}`, '```', clipped, '```');
  }
  return parts.join('\n');
}

/** 열린 회차 하나 — `report_log.py open` 의 답. */
export interface ReportRun {
  runId: string;
  /** 임시 파일 — 세션 · 러너가 여기에 쓴다. */
  out: string;
  type: string;
  slot: string;
}

/** 분석 한 종을 돌릴 때의 회차 문맥. 회차를 못 열었으면 `run` 이 없다(예정일은 남는다). */
export interface AnalysisCtx {
  slot: string;
  run: ReportRun | null;
  /** 앞 종류가 한도로 막힌 그룹 — 스크립트가 먼저인 종류는 일만 끝내고, 모델이 필요하면 재시도로 넘긴다. */
  modelBlocked?: boolean;
}

/** 시각의 한국 날짜(YYYY-MM-DD). 봇이 도는 PC 의 시간대와 무관하게 +9시간으로 센다. */
export function kstDate(d: Date): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 날짜(YYYY-MM-DD)를 며칠 옮긴다. */
export function shiftDate(ymdText: string, days: number): string {
  const t = Date.parse(`${ymdText}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 저녁에 발화하는 데일리 스케줄(`daily-18:00` ~ `daily-23:59`, 예: `daily-22:00`)은
 * **다음 날(대상 업무일) 자정 회차를 앞당겨 도는 것**이므로, 업무일 판정과 예정일(slot)을
 * 다음 달력 날짜(`+1일`)로 잡는다.
 */
export function targetDateForSchedule(schedule: string, fire: Date): Date {
  const m = /^daily-(\d{1,2}):(\d{2})$/i.exec(schedule);
  if (m && Number(m[1]) >= 18) {
    const nextDay = new Date(fire);
    nextDay.setDate(nextDay.getDate() + 1);
    return nextDay;
  }
  return fire;
}

/**
 * 데일리 스케줄의 한도 재시도가 새벽 쿼터 보호 구간에 떨어지면 06:01 쿼터 웜업 뒤인
 * 06:05 로 미룬다(토요일 주간 분석은 제외). 저녁 데일리(`daily-22:00` 등)는 실행에 60~110분이
 * 걸리므로 자정 이후(`00:00~06:05`) 시작을 모두 막아 `00:50` 침범을 차단한다.
 */
export function clampDailyRetryTime(schedule: string, retryTime: Date): Date {
  const m = /^daily-(\d{1,2}):(\d{2})$/i.exec(schedule);
  if (!m) return retryTime;
  const isEveningDaily = Number(m[1]) >= 18;
  const startProtectMins = isEveningDaily ? 0 : 50;
  const mins = retryTime.getHours() * 60 + retryTime.getMinutes();
  if (mins >= startProtectMins && mins < 6 * 60 + 5) {
    const clamped = new Date(retryTime);
    clamped.setHours(6, 5, 0, 0);
    return clamped;
  }
  return retryTime;
}

/** 러너가 쓴 기계본 표식 — 판정 세션이 지운다. report-log `PENDING_MARK` 와 같은 글자. */
export const PENDING_MARK = '<!-- judgment: pending -->';
/** 판정 세션이 채워야 하는 자리표시자가 남았다는 표식 — report-log `INCOMPLETE_MARKERS` 와 같다. */
const INCOMPLETE_MARKERS = ['_(filled in by'];
const FRONT_MATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * **이번 세션이 보고서를 냈나** — 「썼나」 판정. 셋 다 맞아야 한다.
 *
 *   - 임시 파일 수정 시각 ≥ 세션 시작 — 존재만 보면 앞 시도 · 앞 세션이 남긴 것을 이번 성과로 센다
 *   - 머리말을 뺀 본문이 있음
 *   - 대기 표식 · 자리표시자가 없음 — 러너가 쓴 기계본(대기 표식)이나 audit 의 빈 해설
 *     (자리표시자)은 세션이 판정을 얹기 **전** 모양이다. report-log 가 `complete` 로 저장할
 *     본문만 「냈다」로 친다(그쪽 `status_of` 와 같은 규칙 — 두 곳의 판정이 갈리지 않게).
 *
 * 감시가 감시 대상을 죽이면 안 되므로 어떤 예외도 밖으로 내보내지 않는다(못 읽으면 「안 냄」).
 */
export function reportProduced(out: string, sinceMs: number): boolean {
  try {
    // 여유 50ms — 파일 시각이 시계보다 이르게 찍힌다(실측 2026-09-29: 시계를 읽고 바로 쓴 파일
    // 2,000번 중 481번이 최대 1.52ms 앞섬). 없으면 세션 직후 쓴 보고서를 「전 것」으로 읽는다.
    if (fs.statSync(out).mtimeMs < sinceMs - MTIME_SLACK_MS) return false;
    const body = fs.readFileSync(out, 'utf-8').replace(FRONT_MATTER_RE, '');
    if (!body.trim()) return false;
    if (body.includes(PENDING_MARK)) return false;
    return !INCOMPLETE_MARKERS.some((k) => body.includes(k));
  } catch {
    return false;
  }
}

/** 임시 파일에 머리말을 뺀 본문이 없나(없는 파일 포함). */
export function outIsEmpty(out: string): boolean {
  try {
    return !fs.readFileSync(out, 'utf-8').replace(FRONT_MATTER_RE, '').trim();
  } catch {
    return true;
  }
}

/** 회차가 끝난 모양 — 저장 여부를 가른다(「쓰는 흐름」 5번). */
export type RunEnd =
  | 'completed'   // 세션이 정상으로 끝남(한도 백스톱으로 완료가 된 것 포함)
  | 'resume'      // 한도로 멈췄고 재시도가 이어받을 예정
  | 'failed'      // 마지막 시도까지 실패 · 타임아웃 · 더 이어받지 않는 한도 · 세션을 못 띄움
  | 'no-output'   // 두 번 다 되묻고 끝남
  | 'not-tried';  // 재시도 큐에서 한도가 안 풀려 손도 안 댐

/**
 * 저장할지 · `--partial` 을 붙일지. `null` 이면 **저장하지 않는다** — 정리 작업(`sweep`)의 몫.
 *
 *   - 이어받을 예정 · 손도 안 댐 → 저장 안 함(저장하면 회차가 닫히고 임시 파일이 지워져,
 *     이어받은 세션이 마저 쓴 것을 저장할 회차가 없다)
 *   - 러너 종류인데 임시 파일이 비었음 → 저장 안 함. 러너가 아직 기계본을 쓰는 중일 수 있고,
 *     지금 저장하면 `no-output` 으로 닫혀 뒤에 온 기계본이 버려진다(sweep 이 `machine` 으로 받는다)
 *   - 임시 파일이 비었음 → `--partial` 없이 저장 — report-log 가 `no-output` 으로 닫는다. 변경이
 *     없으면 안 쓰는 것이 정상인 종류(`noOutputOkType`)의 조용한 회차가 이 길이다
 *   - 완료이고 이번 세션이 냈음 → 그대로 저장(상태는 report-log 가 본문으로 가름)
 *   - 그 밖(실패 · 되물음 · 완료인데 이번 세션이 안 냄 — 내용은 있음) → `--partial`. 앞 시도가 남긴
 *     반쪽은 `partial` 로, 대기 표식이면 report-log 가 `machine` 으로 닫는다
 */
export function commitPlan(
  end: RunEnd, s: { runner: boolean; empty: boolean; produced: boolean },
): { partial: boolean } | null {
  if (end === 'resume' || end === 'not-tried') return null;
  if (s.runner && s.empty) return null;
  if (s.empty) return { partial: false };
  return { partial: !(end === 'completed' && s.produced) };
}

// 로그인 거절 글 — 설치된 Claude Code 실행 파일의 문구(「Login expired · Please run /login」, 「OAuth token revoked · …」,
// 「Not logged in · …」). 오류로 끝난 세션의 글에만 쓴다. 대화 차례의 로그인 판정이 공용으로 생기면 그것으로 바꾼다.
const LOGIN_REFUSED_PATTERN = /Please run \/login|OAuth token (?:has (?:expired|been revoked)|revoked|expired)|Not logged in/i;

/**
 * 오류로 끝난 Claude 세션이 **Claude 막힘**(구독 접근 막힘, 로그인 거절) 때문인가 — 러너 종의 해설 세션을 보통 실패(코드 오류)와
 * 가른다(2026-12-29). `blockedNow` 는 그 세션 뒤 Claude 가 막힘으로 적혔나(전송 탭이 적는다 — 글을 몰라도 잡는다).
 * 정상으로 끝난 답의 본문은 안 본다(보고서가 그 글을 인용한다). 크레딧 키 회차와 다른 엔진이 낸 실패는 Claude 구독 막힘이 아니다.
 */
export function claudeBlockedFailure(
  r: { isError?: boolean; text?: string; servedBy?: Backend; fellBackTo?: string }, blockedNow: boolean,
): boolean {
  if (r.isError !== true || r.fellBackTo === 'claude-api') return false;
  if (r.servedBy !== undefined && r.servedBy !== 'claude') return false;
  const text = r.text ?? '';
  return blockedNow || isSubscriptionOffText(text) || LOGIN_REFUSED_PATTERN.test(text);
}

/**
 * 산출물 없음이 정상인 종류인가 — 설정의 `noOutputOk: true`(5단계 · 조용한 날 · 변경 없는 달) 또는
 * 옛 표기 `mode: 'change-detection'`. 이 종류는 빈 임시 파일이 실패가 아니라 `no-output` 이다.
 */
export function noOutputOkType(cfg: { noOutputOk?: unknown; mode?: unknown } | undefined): boolean {
  return cfg?.noOutputOk === true || cfg?.mode === 'change-detection';
}

/**
 * 저장 결과 한 마디 — 완료 메시지의 종류 옆 · 수동 결과 꼬리. 사람이 「돌았나」 와 「저장됐나」 를
 * 한 줄에서 갈라 읽게 한다(X1 #5 — 저장이 거부돼도 ✅ 로 끝나던 것).
 */
/**
 * 데일리 동기화 그룹이 다 잘 됐나 — 그러면 DM 을 안 보낸다(2026-11-30 실장 결정 「문구반영 — 매일까지」).
 * 실패 · 타임아웃 · 산출물 없음 · 중단 · 대기가 하나도 없고, 끝난 것의 저장이 전부 complete 나 no-output 일 때만.
 * 주기라서 건너뛴 것은 문제가 아니다.
 */
export function syncAllGood(o: { failed: number; timedOut: number; noOutput: number; deferred: number; waiting: number;
  saves: Array<string | undefined> }): boolean {
  if (o.failed || o.timedOut || o.noOutput || o.deferred || o.waiting) return false;
  return o.saves.every((s) => s === '저장 complete' || s === '저장 no-output');
}

export function saveTag(run: ReportRun | null, saved: any | null, end?: RunEnd): string {
  if (!run) return '회차 없음';
  if (!saved) return end === 'resume' ? '저장 보류 → 재시도' : '저장 안 함 → sweep';
  if (saved.error) return `저장 실패${saved.code ? `(${saved.code})` : ''}`;
  return `저장 ${saved.status ?? '?'}`;
}

/** report-log 쓰기 잠금 실패인가 — 그때만 저장을 한 번 더 부른다. */
function isLockError(r: any): boolean {
  return r?.code === 'lock' || /잠금|\block\b/i.test(String(r?.error ?? ''));
}

/**
 * 분석 세션의 쓰기 허용 목록 — 설정의 `writablePaths` 에서 옛 보고서 폴더(`reports/`)를 빼고
 * 임시 파일 폴더를 더한다. 세션이 옛 경로에 쓰면 아무도 안 읽어 조용히 유실된다(5단계).
 * `reports/eval/` 같은 하위 폴더는 설정에 적혀 있으면 그대로 둔다.
 */
export function analysisWritable(writablePaths: string[], tmpDir: string): string[] {
  const old = (p: string) => slashPath(p).replace(/\/+$/, '') === 'reports';
  return [...writablePaths.filter((p) => !old(p)), slashPath(tmpDir)];
}

/** 회차를 세션 · 러너에 알리는 환경 변수(약속: `REPORT_RUN` · `REPORT_OUT` · `REPORT_SLOT` · `REPORT_TYPE`). */
export function reportRunEnv(run: ReportRun): Record<string, string> {
  // 경로는 `/` 로 — 프롬프트의 `{{REPORT_OUT}}` 과 같은 글자(셸 명령에 그대로 넣어도 역슬래시가 안 먹힌다).
  return { REPORT_RUN: run.runId, REPORT_OUT: slashPath(run.out), REPORT_SLOT: run.slot, REPORT_TYPE: run.type };
}

/**
 * 러너를 띄울 인자 · 폴더 · 환경. `--date <예정일>` 은 늘 붙인다 — 러너의 중복 기동 가드가 그
 * 날짜로 판단한다(다른 날 재시도가 그날 것을 새로 띄우지 않게). 회차가 있으면 `REPORT_*` 로
 * 알리고(러너는 기계본을 그 임시 파일에 쓰고 저장하지 않는다), 없으면 지운다 — 러너의 명령줄
 * 진입점이 스스로 회차를 연다.
 */
export function runnerLaunch(
  spec: { argv: string[]; cwdSub?: string }, workingDir: string, ctx: AnalysisCtx,
): { args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
  for (const k of ['REPORT_RUN', 'REPORT_OUT', 'REPORT_SLOT', 'REPORT_TYPE']) delete env[k];
  if (ctx.run) Object.assign(env, reportRunEnv(ctx.run));
  return {
    args: ['-X', 'utf8', ...spec.argv, '--date', ctx.slot],
    cwd: spec.cwdSub ? path.join(workingDir, spec.cwdSub) : workingDir,
    env,
  };
}

/**
 * 데일리 러너(`daily_pipeline_run`)가 그 예정일 회차를 언제 시작하고 끝냈나 — 분석 완료 로그에 「세션이 러너보다
 * 얼마나 늦게 끝났나」를 싣는 데만 쓴다(12/08, 12/03 은 러너가 23:03 KST 에 끝났는데 세션은 46분 뒤에 끝났다).
 * 결과 파일 `reports/pipeline-runs/<예정일>-<cycle>.json` 의 시각은 이 PC 의 현지 시각(시간대 없음)이라 `Date` 가
 * 현지로 읽는다. 데일리 러너가 아니거나 파일이 없거나 깨졌으면 `null`(안 던진다 — 로그 재료일 뿐).
 */
export function dailyRunnerSpan(
  spec: { argv: string[] } | undefined, workingDir: string, slot: string,
): { status?: string; startedAt?: string; finishedAt?: string } | null {
  if (!spec || !spec.argv.includes('mycelium.batch.daily_pipeline_run')) return null;
  const cycle = spec.argv[spec.argv.indexOf('--cycle') + 1];
  if (!cycle || cycle.startsWith('-')) return null;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(workingDir, 'reports', 'pipeline-runs', `${slot}-${cycle}.json`), 'utf-8'));
    const iso = (v: unknown): string | undefined => {
      if (typeof v !== 'string' || !v) return undefined;
      const t = new Date(v).getTime();
      return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
    };
    return { status: typeof d?.status === 'string' ? d.status : undefined, startedAt: iso(d?.started_at), finishedAt: iso(d?.finished_at) };
  } catch {
    return null;
  }
}

/** 경로를 `/` 로 — 세션이 Bash 로 넘길 때 역슬래시가 이스케이프로 먹히지 않게(윈도에서도 파이썬 · Write 는 `/` 를 받는다). */
export function slashPath(p: string): string {
  return p.replace(/\\/g, '/');
}

// ── 프롬프트 자리 ────────────────────────────────────────────────────
//
// 값은 **프롬프트 본문에 직접** 넣는다 — 처음엔 Codex 폴백이 환경 변수를 못 받아서였다(2026-10-14 부터
// 받는다 · `codexTurn`). 본문이 정본인 것은 그대로다. 직전 보고서 ·
// 피할 권고를 세션이 읽게 두지 않고 여기서 넣는 까닭은 Bash 가 없는 종류(6종)도 받게 하려는 것이다.

/**
 * 이름 모양의 자리 — `{{REPORT_OUT}}` · `{{SLOT}}` · `{{PREV_REPORT}}` · `{{AVOID_LIST}}` · `{{WEEK_INPUT}}`,
 * 그리고 다른 종류의 직전 보고서 `{{PREV_REPORT:<종류>}}`(예: skill-review 가 session-efficiency 것을 본다).
 */
const PLACEHOLDER_RE = /\{\{([A-Z_]+(?::[a-z0-9]+(?:-[a-z0-9]+)*)?)\}\}/g;
/** 틀에 있는 `{{PREV_REPORT:<종류>}}` 의 종류들. */
const NAMED_PREV_RE = /\{\{PREV_REPORT:([a-z0-9]+(?:-[a-z0-9]+)*)\}\}/g;
/** 직전 보고서 본문을 프롬프트에 넣는 상한(글자) — report-log `prompt-context --max-chars` 기본값과 같다. */
const PREV_REPORT_MAX = 12_000;

/**
 * 틀의 자리를 값으로 채운다. `left` 는 **못 채운 자리** — 값이 없는 이름과 이름 모양이 아닌 `{{`.
 *
 * 판정은 틀에서 한다 — 넣은 값(직전 보고서 본문 등) 안에 `{{` 가 있어도 세지 않는다. 한 번에
 * 바꾸므로 넣은 값 안의 자리 이름이 다시 바뀌지도 않는다.
 */
export function fillPrompt(template: string, values: Record<string, string | undefined>): { text: string; left: string[] } {
  const text = template.replace(PLACEHOLDER_RE, (whole, name: string) => values[name] ?? whole);
  const residue = template.replace(PLACEHOLDER_RE, (whole, name: string) => (values[name] === undefined ? whole : ''));
  const left = [...new Set(residue.match(/\{\{[^}\n]{0,40}\}{0,2}/g) ?? [])];
  return { text, left };
}

/** `prompt-context` 의 `prev` → 읽을 수 있는 마크다운. 없으면 첫 회차라고 적는다. */
export function renderPrevReport(prev: any): string {
  if (!prev) return '(직전 보고서 없음 — 이 종류의 첫 회차입니다)';
  let body = String(prev.body ?? '').trim();
  if (body.length > PREV_REPORT_MAX) {
    body = `${body.slice(0, PREV_REPORT_MAX)}\n\n…(뒤 ${body.length - PREV_REPORT_MAX}자 생략)`;
  }
  const head = [`- 판: ${prev.id ?? '?'} · 예정일 ${prev.slot ?? '?'} · 상태 ${prev.status ?? '?'}`];
  if (prev.title) head.push(`- 제목: ${prev.title}`);
  return `${head.join('\n')}\n\n${body || '(본문 없음)'}`;
}

const AVOID_STATE_LABEL: Record<string, string> = {
  rejected: '거절', held: '보류', achieved: '이미 끝남', approved: '승인됨, 처리 대기', preparing: '승인됨, 준비 중', executing: '승인됨, 고치는 중',
  'awaiting-second-approval': '고쳐 두고 마지막 승인 대기', 'needs-decision': '이미 여쭘, 답 대기', proposed: '이미 여쭘, 답 대기', queued: '이미 올라감, 검토 대기',
  'cross-review': '검토 중', 'reject-proposed': '폐기 제안됨, 답 대기', 'final-review': '승인됨, 최종 검토 중', 'merge-waiting': '고쳐 두고 병합 대기',
  verifying: '고친 뒤 확인 중', 'not-achieved': '고쳤으나 미달',
};

/** `prompt-context` 의 `avoid` → 목록. 비었으면 없다고 적는다. */
export function renderAvoidList(avoid: any): string {
  if (!Array.isArray(avoid) || avoid.length === 0) return '(피할 권고 없음)';
  return avoid.map((a: any) => {
    const state = AVOID_STATE_LABEL[a?.state] ?? a?.state ?? '?';
    return `- ${a?.id ?? '?'} · ${state} · ${a?.title ?? ''}${a?.why ? ` — ${a.why}` : ''}`.trimEnd();
  }).join('\n');
}

/**
 * 마크다운 제목을 `by` 단계 내린다(최대 6단계) — 끼워 넣은 글의 제목이 바깥 목록의 머리와 같은
 * 단계로 읽히지 않게. 코드 울타리(```) 안은 건드리지 않는다.
 */
export function demoteHeadings(text: string, by = 2): string {
  let fenced = false;
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    if (fenced) return line;
    return line.replace(/^(#{1,6})(?=\s)/, (h) => '#'.repeat(Math.min(6, h.length + by)));
  }).join('\n');
}

/**
 * `week-input` → 그 주 판 목록. 판마다 `## ` 머리 한 줄(종류 · 예정일 · 상태 · 제목)과 「권장 액션」 절
 * 원문 — 원문 안의 제목(`### 즉시` 등)은 두 단계 내려(`#####`) 판 머리 아래로 들어가게 한다.
 * 모양을 못 알아보면 JSON 그대로 싣는다 — 버리면 다이제스트가 빈 주로 읽는다.
 */
export function renderWeekInput(w: any): string {
  const list = Array.isArray(w) ? w
    : ['versions', 'items', 'reports'].map((k) => w?.[k]).find(Array.isArray);
  if (!list) return '```json\n' + JSON.stringify(w, null, 1) + '\n```';
  if (list.length === 0) return '(이 기간에 저장된 판 없음)';
  return list.map((v: any) => {
    const head = `## ${v?.type ?? '?'} · ${v?.slot ?? '?'} · ${v?.status ?? '?'}${v?.title ? ` — ${v.title}` : ''}`;
    const section = [v?.actions, v?.section, v?.recommended_actions].find((x) => typeof x === 'string') as string | undefined;
    return `${head}\n\n${section?.trim() ? demoteHeadings(section.trim()) : '(「권장 액션」 절 없음)'}`;
  }).join('\n\n');
}

/** 재시도 큐 한 칸. **회차를 같이 들고 간다** — 재시도 · 이어받기 · 다른 날 재시도가 같은 회차를 쓴다. */
interface RetryEntry {
  type: string;
  /** 있으면 그 세션을 이어받는다(한도에 걸린 당사자). 없으면 새로 돌린다. */
  sessionId?: string;
  run?: ReportRun | null;
}

/**
 * 결정론 러너를 세션보다 **먼저** 띄우는 분석 종 — 무엇을 어디서 띄우나.
 *
 * 데일리 둘은 `daily_pipeline_run`(레포 루트에서 `-m mycelium.batch…`), 주간 셋은
 * `_detached_runner` 공통부를 쓰는 러너(`mycelium/` 에서 `-m batch.…`)라 cwd 가 다르다.
 *
 * 주간 셋은 2026-09-09 에 「아직 이 실패를 안 냈으므로」 빼 두었는데, 09-12 토요일에
 * archive-sync·product-docs 가 같은 모양으로 갔다(7초 · 도구 0회 · 되묻고 종료 ·
 * `completed` 기록). 이중 기동 가드는 `_detached_runner.Runner.already_launched` 로
 * 먼저 넣었다(2026-09-14) — 가드 없이 이 표에 넣으면 프롬프트의 두 번째 호출이
 * 「완주한다」는 거짓 성공 메시지를 세션에 주고 그 회차의 부팅 로그를 지운다.
 *
 * 여기 없는 종은 러너가 없는 종이다(세션이 직접 돌린다). 세션은 러너 완주(정오 약 1시간)를 기다려 해설을 쓴다.
 */
export const RUNNER_PRELAUNCH_BY_TYPE: Record<string, { argv: string[]; cwdSub?: string }> = {
  'data-sync': { argv: ['-m', 'mycelium.batch.daily_pipeline_run', '--cycle', 'midnight', '--detach'] },
  'data-sync-noon': { argv: ['-m', 'mycelium.batch.daily_pipeline_run', '--cycle', 'noon', '--detach'] },
  'product-docs-sync': { argv: ['-m', 'batch.product_docs_weekly_sync', '--detach'], cwdSub: 'mycelium' },
  'archive-sync': { argv: ['-m', 'batch.archive_weekly_sync', '--detach'], cwdSub: 'mycelium' },
  'kg-regression': { argv: ['-m', 'batch.kg_regression_weekly', '--detach'], cwdSub: 'mycelium' },
  'discovery-improvement': { argv: ['-m', 'batch.discovery_weekly', '--detach'], cwdSub: 'mycelium' },
};

/**
 * 러너 종의 해설을 Claude 가 막혔을 때 GPT 가 받나 — 2026-12-21 실장님 결정 러너폴백 「해설만넘김」(12/12 정오해설고침 「둘다」를
 * 뒤집음). 러너는 그대로 돌리고, **러너가 끝난 표시가 생긴 뒤에만** GPT 가 해설을 쓴다. 끄는 문 `.env` 의 `RUNNER_FALLBACK=off`
 * — 끄면 예전처럼 러너 종은 Claude 회복을 기다린다.
 */
export function runnerFallbackOn(): boolean {
  return process.env.RUNNER_FALLBACK !== 'off';
}

/** 주간 러너(`_detached_runner`)의 기록 이름(`kind`) — `reports/pipeline-runs/<예정일>-<kind>(.running).json`. 데일리 둘은 `--cycle` 로 찾는다. */
const DETACHED_RUNNER_KIND: Record<string, string> = {
  'product-docs-sync': 'product-docs',
  'archive-sync': 'archive-sync',
  'kg-regression': 'kg-regression',
  'discovery-improvement': 'discovery-improvement',
};

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
}

/**
 * 러너 종의 그 예정일 러너가 끝났나 — `done` 끝남, `running` 아직 도는 중, `absent` 기록 없음(안 떴거나 못 읽음).
 * 판정은 러너가 스스로 쓰는 파일로 한다(러너의 `--status` 와 같은 규칙).
 * - 데일리(`daily_pipeline_run`) — `<예정일>-<cycle>.json` 의 `status` 가 `complete` 면 끝남(러너는 기계본을 먼저 쓰고 `complete` 를 나중에 적는다)
 * - 주간(`_detached_runner`) — 살아 있는 시작 표식(`.running.json`, pid 가 살아 있음)이 먼저, 없으면 완주 기록이 있으면 끝남
 */
export function runnerState(
  type: string, workingDir: string, slot: string, alive: (pid: number) => boolean = pidAlive,
): 'done' | 'running' | 'absent' {
  const spec = RUNNER_PRELAUNCH_BY_TYPE[type];
  if (!spec) return 'absent';
  const dir = path.join(workingDir, 'reports', 'pipeline-runs');
  const readJson = (p: string): any => {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return undefined; }
  };
  if (spec.argv.includes('mycelium.batch.daily_pipeline_run')) {
    const cycle = spec.argv[spec.argv.indexOf('--cycle') + 1];
    const d = readJson(path.join(dir, `${slot}-${cycle}.json`));
    if (d === undefined) return 'absent';
    return d?.status === 'complete' ? 'done' : 'running';
  }
  const kind = DETACHED_RUNNER_KIND[type];
  if (!kind) return 'absent';
  const run = readJson(path.join(dir, `${slot}-${kind}.running.json`));
  const pid = Number(run?.pid);
  if (Number.isInteger(pid) && pid > 0 && alive(pid)) return 'running';
  return fs.existsSync(path.join(dir, `${slot}-${kind}.json`)) ? 'done' : 'absent';
}

/**
 * 러너가 끝날 때까지 기다린다 — 끝나면 `true`, 기한을 넘기거나 기록이 없으면 `false`. GPT 해설은 이 값이 `true` 일 때만 받는다
 * (12/11 GPT 가 러너를 안 기다리고 6분 만에 끝낸 일을 막는 자리). 기다리는 것은 봇이 한다 — 세션에 맡기면 그 세션이 안 기다린다.
 */
export async function waitRunnerDone(
  type: string, workingDir: string, slot: string, timeoutMs: number,
  opts: { pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; alive?: (pid: number) => boolean } = {},
): Promise<boolean> {
  const pollMs = opts.pollMs ?? 30_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const end = now() + Math.max(0, timeoutMs);
  // 막 띄운 러너는 기록을 쓰기 전일 수 있다 — 처음 2분은 「기록 없음」도 기다린다
  const graceEnd = now() + 2 * 60_000;
  for (;;) {
    const s = runnerState(type, workingDir, slot, opts.alive);
    if (s === 'done') return true;
    if (s === 'absent' && now() >= graceEnd) return false;
    if (now() >= end) return false;
    await sleep(Math.min(pollMs, Math.max(1, end - now())));
  }
}

/**
 * 분석 세션의 폴백 범위. 러너 종은 **러너가 끝난 것을 확인했을 때만**(`runnerDone`) 다른 엔진으로 넘긴다(12/21 러너폴백
 * 「해설만넘김」). 그전에는 넘기지 않았다(2026-12-12 정오해설고침 「둘다」) — 12/11 정오 동기화를 받은 Codex 가 러너 완주를
 * 기다리지 않고 6분 만에 「진행 중이라 확인 못 함」으로 끝나 해설이 빠졌다(전날 Claude 는 1시간 기다려 마침). 넘기지 않으면 한도
 * 결과가 그대로 돌아와 재시도 대기열이 잇는다.
 */
export function analysisFallbackScope(
  type: string, cwd: string, writable: string[], runnerDone = false,
): { cwd: string; writable: string[] } | null {
  if (!RUNNER_PRELAUNCH_BY_TYPE[type]) return { cwd, writable };
  return runnerFallbackOn() && runnerDone ? { cwd, writable } : null;
}

/**
 * 정기 분석이 GPT 로 넘어갈 때 모래상자 네트워크를 여나 — 켜는 문 `.env` 의 `ANALYSIS_FALLBACK_NETWORK=on`(2026-12-14 실장님 결정
 * 분석네트워크 「열기」, work-assistant TSK-141.20). codex 기본은 막힘이라 mycelium 이슈 분석의 gh(이슈 읽기와 닫기)와 경쟁사 분석의
 * 노션 쓰기가 GPT 회차에서 실패한다(`codex sandbox` 실측 — 막힘이면 프록시 연결 실패, 열면 gh 와 파이썬이 됨. 실제 분석 회차의 실패는 못 봄).
 */
export function analysisFallbackNetwork(): boolean {
  return process.env.ANALYSIS_FALLBACK_NETWORK === 'on';
}

/** 러너 종 재시도를 미룬 뒤 다시 보는 간격. */
export const RUNNER_RETRY_RECHECK_MS = 30 * 60_000;

/**
 * 재시도 계획이 Claude 회복을 기다려야 하나 — 러너 종이 들었고 Claude 를 못 쓸 때. 러너 종을 다른 엔진으로 안 넘기면(`RUNNER_FALLBACK=off`)
 * 지금 돌릴 때 곧장 한도로 끝나 한 번뿐인 재시도를 버린다(`retryHeld` 는 GPT 가 받을 수 있으면 돌리게 되어 있다). 켜져 있으면(12/21
 * 러너폴백 「해설만넘김」) 러너 종도 러너가 끝난 뒤 GPT 가 받으므로 기다리지 않는다.
 */
export function retryWaitsForClaude(
  queue: { type: string }[], claudeUnavailable: boolean, runnerFallback: boolean = runnerFallbackOn(),
): boolean {
  return !runnerFallback && claudeUnavailable && queue.some((e) => !!RUNNER_PRELAUNCH_BY_TYPE[e.type]);
}

/**
 * 재시도 큐를 러너 종(Claude 만)과 나머지(GPT, 크레딧이 받음)로 나눈다 — 순서는 그대로. 러너 종 하나 때문에 나머지까지 Claude 를
 * 기다리지 않게(12/21 실장님 「claude에 너무 의존적인 것들 고쳐놓기」 — 12/19 러너 아닌 8종이 러너 종과 한 계획에 묶여 약 58시간 기다림).
 */
export function splitRunnerQueue<T extends { type: string }>(queue: T[]): { runners: T[]; rest: T[] } {
  return {
    runners: queue.filter((e) => !!RUNNER_PRELAUNCH_BY_TYPE[e.type]),
    rest: queue.filter((e) => !RUNNER_PRELAUNCH_BY_TYPE[e.type]),
  };
}

/**
 * 재시도 도중 한도에 걸린 뒤 다음 칸을 어떻게 하나 — `run` 지금 돌림, `carry` 다음 재시도 계획으로 넘김. 러너 종이 한도면 Claude 만
 * 막힌 것이라 다른 엔진이 받는 종은 계속 돌리고 러너 종만 넘긴다. 러너가 아닌 종까지 한도면 폴백도 막힌 것이라 남은 칸을 모두 넘긴다.
 * 예전에는 어느 쪽이든 남은 칸을 시도 없이 열린 채 두어 6시간 뒤 정리 작업이 버렸다(12/21 11:40 kg-regression 한도 뒤 4종).
 */
export function retryStepAfterLimit(type: string, limited: 'none' | 'claude' | 'all'): 'run' | 'carry' {
  if (limited === 'all') return 'carry';
  return limited === 'claude' && RUNNER_PRELAUNCH_BY_TYPE[type] ? 'carry' : 'run';
}

/** 봇 재시작으로 끊긴 분석 회차 하나. */
export interface InterruptedRun {
  type: string;
  slot: string;
  runId: string;
  schedule: string;
  trigger: RunTrigger;
}

/**
 * 봇 재시작으로 끊긴 러너 분석 회차를 고른다(2026-12-12 실장님 결정 정오해설고침 「둘다」) — 11/30 정오 동기화가 세션이 러너를
 * 기다리던 12:47 재시작으로 끊겨 결과 줄 없이 남았고, 저녁 정리 작업이 해설 없는 기계본으로 저장했다.
 *
 * 고르는 것: report-log 에 열린 채(`open`) 있는 러너 종 회차 중 `maxAgeMs` 안에 열린 것(정리 작업이 닫기 전), 기록 파일에 그 예정일과
 * 종의 계획 줄이 있고, 그 회차의 결과 줄과 다시 넣은 줄(`requeue`)이 없고, 이미 재시도 계획에 든 회차가 아닌 것. 한 회차는 한 번만
 * 다시 넣는다 — 재시작이 거듭돼도 무한히 돌지 않게.
 */
export function interruptedRuns(
  runs: { run_id?: string; type?: string; slot?: string; trigger?: string; status?: string; opened_at?: string }[],
  journal: Record<string, unknown>[],
  queued: Set<string>,
  nowMs: number,
  maxAgeMs: number,
): InterruptedRun[] {
  const closed = new Set<string>();
  const planOf = new Map<string, string>();     // `${slot}|${type}` → schedule
  for (const r of journal) {
    if ((r.kind === 'outcome' || r.kind === 'requeue') && typeof r.runId === 'string') closed.add(r.runId);
    if (r.kind === 'plan' && typeof r.slot === 'string' && typeof r.schedule === 'string' && Array.isArray(r.planned)) {
      for (const t of r.planned) if (typeof t === 'string') planOf.set(`${r.slot}|${t}`, r.schedule);
    }
  }
  const out: InterruptedRun[] = [];
  for (const r of runs) {
    if (r.status !== 'open' || !r.run_id || !r.type || !r.slot || !RUNNER_PRELAUNCH_BY_TYPE[r.type]) continue;
    const opened = Date.parse(r.opened_at ?? '');
    if (!Number.isFinite(opened) || nowMs - opened > maxAgeMs || opened > nowMs) continue;
    if (closed.has(r.run_id) || queued.has(r.run_id)) continue;
    const schedule = planOf.get(`${r.slot}|${r.type}`);
    if (!schedule) continue;
    const trigger: RunTrigger = r.trigger === 'manual' || r.trigger === 'retry' ? r.trigger : 'scheduled';
    out.push({ type: r.type, slot: r.slot, runId: r.run_id, schedule, trigger });
  }
  return out;
}

/** 스케줄러가 밖에서 받는 것 — 시험이 가짜로 바꾼다. */
export interface SchedulerDeps {
  /** report-log 명령(`runReportLog` 와 같은 모양). 실패도 `{ error }` 로 — 던지지 않는다. */
  reportLog?: (script: 'flow' | 'report_log', args: string[]) => Promise<any>;
  /** 처리 제안 스레드 통로(DM 채널) — 없으면 처리 제안 알림이 예전처럼 한 통씩 나간다. */
  actionThreads?: ThreadApi;
  /** DM 한 통의 글을 고침(메시지 번호, 새 글) — 세션 결정 DM 을 터미널에서 풀면 닫음(`session-dm.ts`). 없으면 안 고침 */
  updateMessage?: (ts: string, text: string) => Promise<void>;
}

export interface SpawnOpts {
  workingDirectory: string;
  model?: string;
  permissionMode?: 'default' | 'plan' | 'trust';
  allowedTools?: string[];
  appendSystemPrompt?: string;
  systemPrompt?: string;
  env?: Record<string, string>;
  maxBudgetUsd?: number;
  resumeSessionId?: string;
  /** `api` 면 Claude API 크레딧 키로 띄운다 — 예약 일의 마지막 칸(`creditScheduled`, 2026-12-07)만 쓴다. */
  billing?: 'api';
  skipMcp?: boolean;
  noSessionPersistence?: boolean;
  tools?: string[];
  settings?: Record<string, unknown>;
  settingSources?: ('user' | 'project' | 'local')[];
  maxDurationMs?: number;
  /**
   * 끝나면 **같은 옵션으로 하나 미리 띄워 둔다**(SDK 길만 · 2026-10-01). 좁은 길이 켠다 —
   * 판 프롬프트는 다음까지 간격 중앙 20분이라 30분 유지면 절반 남짓이 맞는다(실측 −1.1초).
   */
  prewarmAfter?: boolean;
  /** 사고 깊이 — 유일한 사고 손잡이. 생략하면 SDK 기본값 `'high'`(sdk-handler 주석). */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** 작업 폴더 밖에 읽고 쓸 폴더. **Claude Code 는 작업 폴더 밖 편집을 허용 없이 못 한다** —
   *  결과 파일을 다른 폴더에 쓰는 세션(처리 흐름)은 여기에 그 폴더를 준다. */
  additionalDirectories?: string[];
  /** Codex 폴백이 쓸 수 있는 곳. 주면 **기본 폴더 목록(비서 · 볼트 · 판) 대신 이것만** 연다 —
   *  폴백이 1차보다 넓게 쓰지 않게(2026-09-29 사용자 결정). `null` 이면 폴백을 안 한다. */
  fallbackScope?: { cwd: string; writable: string[] } | null;
  /** Codex 폴백의 쓰기 모래상자에 네트워크를 연다 — 정기 분석만(`analysisFallbackNetwork`). 1차 Claude 는 네트워크 제한이 없다. */
  fallbackNetwork?: boolean;
  /**
   * codex 뒤에 agy 두 칸(Gemini → agy Claude Sonnet · 막힘만 건너뜀)을 받는 일인가 — 6단계 · 켜는 문
   * `DM_FALLBACK_AGY=on`. `text` 글만 주고받는 일(카드 요약) · `focus` 지금 집중할 것(한 줄을 받아 봇이
   * `tasks.py focus` 를 돌림) · `briefing` 아침 브리핑(`tasks.py brief` 출력을 재료로 · 읽기만).
   * 무거운 분석은 안 받는다(제 재시도 · 미룸이 따로 있다).
   */
  agyRung?: 'text' | 'focus' | 'briefing';
}

export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreateTokens: number;
  cacheReadTokens: number;
}

export interface SessionResult {
  text: string;
  /** 아침 브리핑 — 달력을 (다) 못 읽어 나중에 일정만 따로 보내야 한다(`markBriefingDelivered` 가 자국에 남긴다). */
  calendarOwed?: boolean;
  costUsd: number;
  sessionId: string;
  subtype: string;  // 'success' | 'error_max_budget_usd' | ...
  usage?: SessionUsage;
  /** 몇 번 말했나 · 도구를 몇 번 불렀나. **폭주는 값이 아니라 횟수로 보인다** —
   *  회당 $45 회차의 원인(같은 명령 900회)을 원장만으로는 볼 수 없었다. */
  turns?: number;
  toolCalls?: number;
  /** 그중 쓰기를 할 수 있는 도구(`isWriteTool`) — 못 세면 없음. 폴백이 「읽기만 돌았나」를 가른다. */
  writeToolCalls?: number;
  /** 예약 일 마지막 칸(Claude API 크레딧)이 받았으면 `claude-api` — `servedBy` 는 그대로 `claude`(같은 Claude 세션 꼴, 비용은 실제 달러) */
  fellBackTo?: 'claude-api';
  /** `rate_limit_event.status === 'rejected'` — **실제로 막혔다는 구조화 신호**.
   *  이 값이 없던 동안 스케줄러는 모델이 쓴 본문을 정규식으로 훑어 리미트를
   *  추정했고, 2026-05~08 사이 13번을 오탐했다(전부 `subtype: success`, 보고서도
   *  이미 나온 뒤였다). 분석 주제가 「사용량·한도·실패」라 보고서가 잘 나올수록
   *  `429`·`usage limit` 같은 낱말이 본문에 들어간다 — 감지 어휘와 분석 주제가
   *  같은 공간을 쓰는 한 정규식을 다듬어도 안 갈린다. 판정은 이 필드로 한다. */
  rateLimited?: boolean;
  /** 리미트 해제 시각(epoch sec). 재시도를 「다음 정시+5분」이 아니라 근거 있는
   *  시각에 잡으려고 같이 싣는다. */
  rateLimitResetsAt?: number;
  /** result 이벤트의 `is_error`. 본문 정규식 검사를 **에러일 때만** 열어 주는
   *  열쇠다(사용자 세션 경로가 이미 쓰는 형태 — slack-handler.ts의 NOTE 참조). */
  isError?: boolean;
  /**
   * 띄우기 시작부터 잰 구간(ms) — 원장(`CostEntry`)에 그대로 옮긴다. `waitMs` 는 띄우기 **전** 토큰 대기라
   * 원장에는 안 옮기고 분석 완료 로그에만 싣는다.
   */
  timing?: { initMs?: number; firstMs?: number; resultMs?: number; waitMs?: number };
  /**
   * 이 결과를 낸 백엔드 — `spawnOrFallback` 이 붙인다. **폴백이 받은 회차를 Claude 가 한
   * 것으로 읽지 않게** 둔다(5단계 확인에서 Codex 가 처리한 회차를 Claude 경로 확인으로 치면
   * 안 된다). report-log 회차 기록의 `--backend` 와 수동 실행 결과 메시지로 간다.
   */
  servedBy?: Backend;
}

/** 세션을 처리한 백엔드. */
export type Backend = 'claude' | 'codex' | 'agy';

// Google Calendar MCP tools via local @cocal/google-calendar-mcp server
const GCAL_READ_TOOLS = [
  'mcp__google-calendar__list-events',
  'mcp__google-calendar__list-calendars',
  'mcp__google-calendar__get-event',
  'mcp__google-calendar__search-events',
  'mcp__google-calendar__get-freebusy',
  'mcp__google-calendar__get-current-time',
];

const GCAL_WRITE_TOOLS = [
  'mcp__google-calendar__create-event',
  'mcp__google-calendar__create-events',
  'mcp__google-calendar__update-event',
  'mcp__google-calendar__delete-event',
  'mcp__google-calendar__respond-to-event',
];

const GCAL_ALL_TOOLS = [...GCAL_READ_TOOLS, ...GCAL_WRITE_TOOLS];

/**
 * 1차가 읽기만 할 수 있나 — 그러면 codex 폴백도 읽기 전용 모래상자로 간다(**폴백은 1차보다 넓게 쓰지
 * 않는다** · 2026-10-14). 볼 목록은 `tools`(쓸 수 있는 도구)가 있으면 그것이고, 없으면 `allowedTools`
 * (묻지 않고 쓰는 도구 · `trust` 면 막는 것이 없어 안 본다). 목록이 없으면 쓸 수 있다고 본다.
 * 아침 브리핑(Read · Glob · Grep · 달력 읽기)이 읽기 전용이다.
 */
export function primaryReadOnly(opts: Pick<SpawnOpts, 'tools' | 'allowedTools' | 'permissionMode'>): boolean {
  const ro = (t: string) => READ_ONLY_TOOLS.has(t) || GCAL_READ_TOOLS.includes(t);
  if (Array.isArray(opts.tools) && opts.tools.length > 0) return opts.tools.every(ro);
  if (opts.permissionMode === 'trust') return false;
  return Array.isArray(opts.allowedTools) && opts.allowedTools.length > 0 && opts.allowedTools.every(ro);
}

/**
 * 아침 브리핑을 올린 날 — **올린 뒤에만** 찍는다(`deliverBriefing`). 놓친 브리핑 · 한도 회복 뒤 다시
 * 돌리기가 이것을 본다. 시험은 `BRIEFING_DELIVERED_FILE` 로 옮긴다(부를 때마다 읽는다).
 */
function briefingMarkFile(): string {
  return process.env.BRIEFING_DELIVERED_FILE || path.join(__dirname, '..', '.briefing-delivered.json');
}

/**
 * 한도 재시도 계획 — 재시작해도 남게 파일에 둔다(`scheduleAnalysisRetry`). 시험은 `ANALYSIS_RETRY_FILE`.
 */
function analysisRetryFile(): string {
  return process.env.ANALYSIS_RETRY_FILE || path.join(__dirname, '..', '.analysis-retry.json');
}

/**
 * 한도 재시도의 공통 장치 이름 — 그 스케줄의 분석 그룹 이름 뒤에 `:retry`. PC 점검기(`pc-jobs.py` 의
 * `ANALYSIS_LONG_S`)와 재시작 도구(`scripts/restart.mjs` 의 `ANALYSIS_STALE_MS`)가 이름 앞부분으로 기준을 고르므로
 * 정규 회차와 같은 「오래 돎」 기준(토요 4시간, 그 밖 90분)을 받고, 재시도 중에는 재시작이 미뤄진다.
 * 전에는 일반 `setTimeout` 이라 한도에 걸린 주에는 그 주 분석의 실제 작업을 점검기가 못 봤다(2026-11-21 실장 「넣기」).
 */
export function retryTaskName(schedule: string): string {
  return `scheduler:analysis:${schedule}:retry`;
}

/** 한도가 풀려 브리핑을 다시 돌리는 마지막 시각(한국 시각) — 넘으면 그날 브리핑은 없다. */
const BRIEFING_RECOVER_UNTIL = '12:00';
/** 브리핑이 한도로 못 나갔을 때의 한 줄 — 회복 타이머가 정오 전에 다시 돌린다(`recoverBriefingIfNeeded`). */
const BRIEFING_LIMIT_NOTICE = '⏳ 브리핑 중 사용량 한도 — 정오 전에 풀리면 그때 다시 돌림';
/** 못 보낸 일정을 다시 보려는 간격 — 그날 안에만(`sendOwedCalendar`). */
const OWED_CALENDAR_MS = 2 * 60_000;
const BRIEFING_CATCHUP_LIMIT_NOTICE = '⏳ 늦게 만들던 브리핑이 Claude 한도에 걸려 멈췄어요.';

/**
 * 브리핑 결과를 올려도 되나 — 한도면 `limited`, 오류 · 빈 글이면 `failed`. **오류 글을 브리핑으로
 * 올리지 않는다.** 자기 예산 상한(`error_max_budget_usd`)만 있는 만큼 올린다(「브리핑은 있는 만큼 전달」).
 */
export function briefingOutcome(r: SessionResult): 'ok' | 'limited' | 'failed' {
  if (isSessionRateLimited(r)) return 'limited';
  if (!(r.text || '').trim() || (r.isError && r.subtype !== 'error_max_budget_usd')) return 'failed';
  return 'ok';
}

/** 파일에 남긴 한도 재시도 한 건. */
interface RetryPlan {
  id: string;
  schedule: string;
  origin: { slot: string; trigger: RunTrigger };
  queue: RetryEntry[];
  /** 돌릴 시각(epoch 밀리초). */
  due: number;
}

// --- Cost tracking ---

interface CostEntry {
  timestamp: string;
  type: string;
  costUsd: number;
  sessionId: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheCreateTokens?: number;
  cacheReadTokens?: number;
  /** 어느 길로 돌았나 — 폴백(`codex` · `agy`)이 받은 회차는 값이 0 이다(구독). */
  via?: string;
  /** 폴백 회차가 답을 냈나 — 값이 0 이라 값으로는 성패를 못 가른다. */
  ok?: boolean;
  /** **폭주는 값이 아니라 횟수로 보인다.** 회당 $45 회차가 같은 명령을 900번
   *  되불러서였는데, 원장에 값만 있어 그것을 세는 길이 금지된 자료뿐이었다. */
  turns?: number;
  toolCalls?: number;
  /** 띄우기 시작부터 잰 구간(ms) — 뜸(init) · 첫 글자 · 끝. **어디가 느린지는 합계로
   *  안 보인다** (2026-10-01) — 좁은 길 7.2초가 띄우기·첫 글자·써 내려가기 중 어디인지를
   *  운영에서 가를 길이 없어 따로 하네스를 짰다. 그 하네스는 운영과 입력 크기가 달랐다. */
  initMs?: number;
  firstMs?: number;
  resultMs?: number;
  /** 모델이 낸 글 길이 — 써 내려가는 시간이 이것에 비례한다(한글은 거의 글자당 1토큰). */
  textChars?: number;
}

/** 아침 브리핑 세션의 시간 제한. */
const BRIEFING_MAX_MS = 10 * 60_000;

/** 비용 원장. 시험은 `ASSISTANT_COSTS_FILE` 로 바꿔 끼운다 — 실제 원장을 건드리면 안 된다(2026-10-02 사고). */
const COST_FILE = process.env.ASSISTANT_COSTS_FILE || path.join(__dirname, '..', '.assistant-costs.json');
const COST_RETENTION_DAYS = 30;

export class AssistantScheduler {
  private config: AssistantConfig | null = null;
  private readonly configPath: string;
  private readonly promptsDir: string;
  private readonly workingDir: string;

  // Timers
  private briefingTimer: Task | null = null;
  private analysisTimers: Map<string, Task> = new Map();
  /** 한도 재시도 — `clearAllTimers` 밖에 둔다. 설정을 다시 읽어도 살아남아야 하고(다시 걸어 줄
   *  곳이 없다) 같은 스케줄의 재시도가 둘이어도 둘 다 쥔다. 봇을 끌 때(`stop`)만 푼다.
   *  열쇠는 계획 id — 계획은 파일에 있어 재시작해도 다시 건다(`rearmAnalysisRetries`).
   *  공통 장치의 한 번 예약이라 시작, 끝, 걸린 시간이 상태 파일에 남는다(`retryTaskName`). */
  private analysisRetryTimers = new Map<string, Task>();
  private workNudgeTimer: Task | null = null;
  private offsitePushTimer: Task | null = null;
  private notionWatchTimer: Task | null = null;
  private notionWatchBusy = false;
  private notionWatchFailures = 0;
  private daouKeepAliveTimer: Task | null = null;
  private focusTimer: Task | null = null;
  private focusBusy = false;
  /** 브리핑이 도는 중 — 예약 · 놓친 것 · 회복 뒤 다시가 겹쳐 두 번 올리지 않게. */
  private briefingBusy = false;
  /** 08시 한 통이 처리 제안 줄을 실은 날(한국 날짜) — 그날 postDeskLine 은 따로 안 보냄 */
  private deskLineDay = '';
  /** 한도 재시도 계획을 지금 돌리는 중 — 기동 · 회복이 겹쳐 같은 계획을 두 번 돌리지 않게. */
  private retryBusy = false;
  private summaryTimer: Task | null = null;
  private improveTimer: Task | null = null;
  private boardQueueTimer: Task | null = null;
  private mailPollTimer: Task | null = null;
  private mailPollBusy = false;
  /** 막혀서 건너뛴다는 로그를 이 막힘(시작 시각)에 이미 남겼나 — 10분마다 같은 줄이 안 쌓이게. */
  private mailBlockedLogged: number | null = null;
  private remindTimer: Task | null = null;
  private heldTimer: Task | null = null;
  private heldBusy = false;
  private vaultSweepTimer: Task | null = null;
  private remindBusy = false;
  private actionsTimer: Task | null = null;
  private runSweepTimer: Task | null = null;
  /** 한 차례가 끝나기 전에 다음 차례가 겹치지 않게 — 저장 · push 가 한 시간을 넘길 일은 드물지만 막아 둔다. */
  private runSweepBusy = false;
  private readonly actionPipeline: ActionPipeline;
  /** 이 프로세스에서 이미 보낸 알림. **자국을 못 찍었을 때의 퓨즈다** — 파일
   *  자국이 정본이고 이것은 그 자국이 실패했을 때 2분마다 같은 DM 이 무한히
   *  나가는 것을 막는다(하루 08~20시면 360통). 재시작하면 비므로 한 번은 다시
   *  울릴 수 있는데, 그것이 「영영 안 울림」보다 싸다. */
  private remindSent = new Set<string>();
  /** 한 판이 끝나기 전에 다음 판이 겹치지 않게. 노션 왕복이 폴링 간격보다 길 수 있다. */
  private boardQueueBusy = false;
  private boardQueueFailures = 0;
  /** 마지막으로 큐를 본 때. 밤에 건너뛰는 판정이 이 값 하나를 본다. */
  private boardQueueLast = 0;
  /** 판 알림 연결 — 타이머가 아니라 상시 연결이지만 짝은 같다(`clearAllTimers` 가 멈추고
   *  `startBoardQueuePoller` 가 다시 연다 · `check:timers` 가 센다). */
  private boardPush: BoardPush | null = null;
  /** 한 판이 도는 동안 알림이 오면 끝난 뒤 한 번 더 돈다 — 그 사이에 담긴 것을 안 놓친다. */
  private boardQueueAgain = false;

  // File watcher debounce (account-manager.ts:59-62 pattern)
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Calendar poller (replaces MCP-based reminder polling)
  private calendarPoller: CalendarPoller | null = null;
  /** 브리핑에 못 실은 일정을 달력이 돌아오면 보내는 타이머 — 빚이 있는 날만 산다. */
  private owedCalendarTimer: Task | null = null;
  private owedCalendarBusy = false;

  // Cost tracking
  private costEntries: CostEntry[] = [];
  /** 원장을 읽었나 — 안 읽었으면 저장하지 않는다(`saveCosts` 주석). */
  private costsLoaded = false;

  /** report-log 명령 — 분석 회차를 열고 저장하는 길. 시험은 `deps.reportLog` 로 바꾼다. */
  private readonly reportLog: NonNullable<SchedulerDeps['reportLog']>;
  private readonly updateMessage: SchedulerDeps['updateMessage'];

  private logger = new Logger('AssistantScheduler');
  private holidays = new Holidays('KR');

  constructor(
    // metadata — 글에 안 보이게 싣는 번호표(결과 DM 의 알림 번호 · `dm-context.ts` `alertRefMetadata`, 2026-11-24)
    // 돌려주는 값 — 보낸 메시지 번호(ts). 세션 결정 DM 을 나중에 고쳐 닫는 데 씀(`session-dm.ts`, 2026-11-30). 없으면 안 따라감
    private sendMessage: (text: string, blocks?: unknown[],
      metadata?: { event_type: string; event_payload: Record<string, string> },
      // threadTs — 그 메시지의 댓글로(짧은 아침 글 밑에 긴 글, 2026-12-16)
      opts?: { threadTs?: string }) => Promise<string | void>,
    private spawnSession: (prompt: string, opts: SpawnOpts) => Promise<SessionResult>,
    configDir: string,
    /**
     * 판에서 온 **사람 말**을 이 방의 대화로 들여보내는 길. 없으면 그런 항목은
     * 큐에 남는다 — 짧은 문법과 달리 다시 만들 수 없는 글이라 버리지 않는다.
     */
    private askFromBoard?: (text: string, lead?: string, shown?: string,
                            opts?: { drawer?: boolean; single?: boolean; noWeb?: boolean; mailRoute?: boolean; captureId?: string }) => Promise<(TurnOutcome & { lastText?: string }) | void>,
    deps: SchedulerDeps = {},
  ) {
    this.reportLog = deps.reportLog ?? runReportLog;
    this.updateMessage = deps.updateMessage;
    this.configPath = path.join(configDir, 'config.json');
    this.promptsDir = path.join(configDir, 'prompts');
    this.workingDir = path.resolve(configDir, '..');
    this.actionPipeline = new ActionPipeline({
      run: runReportLog,
      // 분석 세션과 같은 1차 · 폴백 경로 — 폴백 범위는 `next` 가 준 것만(`SpawnOpts.fallbackScope`).
      session: async (label, prompt, opts) => {
        const result = await this.spawnOrFallback(label, prompt, opts);
        this.recordSessionCost('actions', result);
        return result;
      },
      post: async (text, blocks) => { await this.sendMessage(text, blocks); },
      thread: deps.actionThreads,
      afterResume: () => this.postActionDigest(),
      // 새로 생긴 제안의 즉시 알림은 `ALERT_ROUTE_DESK=on` 이면 안 보낸다 — desk 와 아침 한 줄로(2026-11-26 「세나정리」)
      hold: (kind) => holdNotice(kind),
      // 밤(20~08시)과 쉬는 날에 처리 흐름이 낸 알림은 다음 업무일 08시 뒤 첫 2분 점검으로(2026-12-02 「아침으로」, 결정 G25).
      // 끄는 문은 ACTION_NIGHT_HOLD=off
      night: () => {
        if (process.env.ACTION_NIGHT_HOLD === 'off') return false;
        const d = new Date();
        return d.getHours() < 8 || d.getHours() >= 20 || this.isNonWorkingDay(d).skip;
      },
      nightQueue: process.env.ACTION_NIGHT_QUEUE || path.join(os.homedir(), '.claude', 'state', 'stanley', 'action-night.jsonl'),
      // 업무일 08:00~08:55 의 단추 없는 소식(밤 몫 포함)은 08:55 아침 묶음 한 통에(2026-12-21 아침더줄이기 「소식만묶기」).
      // 창 판정과 켜는 문은 파이썬(세나 스위치 morning_fold, morning_news) — 8시대에만 묻는다
      morningHold: (line) => (new Date().getHours() === 8
        ? morningHold(line, 'action-pipeline.ts:tell') : Promise.resolve(false)),
    });
  }

  // --- Public API ---

  start(): void {
    this.loadConfig();
    this.loadCosts();
    this.scheduleAll();
    this.startConfigWatcher();
    this.logger.info('AssistantScheduler started', {
      configPath: this.configPath,
      workingDir: this.workingDir,
    });
    // 등급 사다리 표를 미리 읽어 둔다 — 첫 폴백이 표를 기다리지 않게, 브리핑이 기록 파일 경로를 알게.
    void ladderTable();

    // Catch-up briefing if missed today (e.g. bot restarted after briefing time)
    setTimeout(() => this.catchUpBriefingIfNeeded().catch(e =>
      this.logger.error('Catch-up briefing failed', e)), 15_000);

    // 한도 재시도 계획을 파일에서 다시 건다 — 전에는 메모리 타이머라 재시작하면 그 주 분석이 사라졌다.
    setTimeout(() => this.rearmAnalysisRetries().catch(e =>
      this.logger.error('한도 재시도 다시 걸기 실패', e)), 35_000);

    // Catch-up spinner fresh batch if missing (e.g. PC off at 00:00 data-sync → no novelty).
    // Lightweight: only fresh_pool_generator + build_daily_pool, not the full data-sync.
    setTimeout(() => this.catchUpSpinnerFreshIfNeeded().catch(e =>
      this.logger.error('Catch-up spinner fresh failed', e)), 20_000);

    // Daou session keep-alive — runs EVERY calendar day (incl. weekends/holidays), unlike the
    // working-day-gated data-sync. The Daou session dies from server-side idle timeout (~2-3d);
    // the weekday data-sync's /app/asset ping resets it Mon-Fri, but weekends have no ping →
    // session dies over the weekend → manual re-login every Monday (auto-relogin is CAPTCHA-blocked).
    // A daily ping on the always-on PC keeps one manual login alive indefinitely. Best-effort ping
    // on startup (covers a bot restart) + a recurring daily timer.
    // (the recurring daily timer itself is registered by scheduleAll() above)
    setTimeout(() => this.runDaouKeepAlive().catch(e =>
      this.logger.error('Daou keep-alive (startup) failed', e)), 25_000);

    // 사본이 밖에 나갔는지 뜰 때 한 번 본다. **OS 예약에서 잃은 성질을 메우는
    // 자리다** — 20:00 에 봇이 꺼져 있었으면 그 회차는 통째로 없어지므로, 다시
    // 켤 때 따라잡는다. 나갈 것이 없으면 원격에 닿지도 않고 끝난다.
    // (매일 도는 타이머 자체는 위 scheduleAll() 이 건다)
    if (isWorkAssistantEnabled()) {
      setTimeout(() => void this.runOffsitePush('startup'), 30_000);
    }
  }

  stop(): void {
    this.clearAllTimers('stop');
    // 타이머만 푼다 — 계획은 파일에 남아 다음 기동이 다시 건다.
    for (const timer of this.analysisRetryTimers.values()) timer.stop('stop');
    this.analysisRetryTimers.clear();
    this.stopConfigWatcher();
    this.logger.info('AssistantScheduler stopped');
  }

  /** Expose working hours check for CalendarPoller callback. */
  isWorkingHoursCheck(): boolean {
    return this.isWorkingHours();
  }

  /**
   * Manual trigger for -briefing command. 올리는 것은 대화 처리기다 — `ok` 면 올린 뒤
   * `markBriefingDelivered('manual')` 를 부른다. **한도 · 실패 글은 브리핑으로 안 돌려준다.**
   */
  async runBriefing(): Promise<{ text: string; ok: boolean; servedBy?: Backend; calendarOwed?: boolean }> {
    if (!this.config?.briefing.enabled) {
      return { text: '브리핑이 설정에서 꺼져 있어요.', ok: false };
    }
    const result = await this.executeBriefing();
    this.recordSessionCost('briefing', result);
    const got = briefingOutcome(result);
    if (got === 'limited') {
      return { text: '⏳ 브리핑 못 만듦 — 사용량 한도(대신 받을 엔진도 못 함)', ok: false };
    }
    if (got === 'failed') {
      this.logger.error('Manual briefing failed', { subtype: result.subtype, servedBy: result.servedBy });
      return { text: '❌ 브리핑 못 만듦 — 봇 로그 확인', ok: false };
    }
    return { text: result.text + this.formatErrorReport(), ok: true, servedBy: result.servedBy, calendarOwed: result.calendarOwed };
  }

  /** Manual trigger for -analyze command. Run single type or all default-schedule types. */
  async runAnalysisManual(type?: string): Promise<string> {
    if (!this.config) return '⚠️ 설정을 아직 못 읽었어요.';
    const enabledTypes = this.getEnabledAnalysisTypes();
    if (enabledTypes.length === 0) return '⚠️ 켜진 분석 종류가 없어요.';

    if (type) {
      // Single type
      if (!this.config.analysis.types[type]) {
        return `⚠️ 「${type}」이라는 분석은 없어요.\n있는 것: ${enabledTypes.join(', ')}`;
      }
      if (!this.config.analysis.types[type].enabled) {
        return `⚠️ 「${type}」 분석은 꺼져 있어요.`;
      }
      // 수동 실행은 `manual` 회차 · 예정일은 오늘(한국 날짜) — `-analyze <종류>` 와 로컬 `POST /trigger` 가 이 길이다.
      const slot = kstDate(new Date());
      let run: ReportRun | null = null;
      try {
        run = await this.openReportRun(type, slot, 'manual');
        const result = await this.runSingleAnalysis(type, undefined, false, { slot, run });
        // 수동 실행은 재시도를 안 잡는다 — 한도 · 타임아웃도 마지막 시도다.
        const end: RunEnd = result.timedOut || result.rateLimited || result.failed ? 'failed'
          : result.noOutput ? 'no-output' : 'completed';
        const saved = await this.finishReportRun(run, end, result);
        // **처리한 백엔드 · 저장 상태를 같이 적는다** — Codex 가 받은 회차를 Claude 경로 확인으로 읽지 않게.
        const tail = ` · 처리 ${result.servedBy ?? '(세션 없음)'}${this.savedNote(run, saved)}`;
        if (result.timedOut) return `⏱️ 분석 타임아웃: ${type}${tail}`;
        if (result.rateLimited) return `⚠️ 세션 리미트 초과: ${type}${tail}`;
        if (result.failed) return `❌ 분석 실패 (${type}): 세션 ${result.failed}${tail}`;
        if (result.noOutput) return `🫥 분석 산출물 없음(세션이 되묻고 끝남): ${type}${tail}`;
        // **✅ 는 저장까지 된 것만** — 저장이 거부 · 실패했으면 세션이 끝났어도 그 판은 없다.
        if (saved?.error) return `❗ 분석은 끝났지만 저장 실패: ${type} ($${result.costUsd.toFixed(4)})${tail}`;
        if (!saved) return `⏳ 분석은 끝났고 저장은 정리 작업 몫: ${type} ($${result.costUsd.toFixed(4)})${tail}`;
        return `✅ 분석 완료: ${type} ($${result.costUsd.toFixed(4)})${tail}`;
      } catch (error) {
        const saved = await this.finishReportRun(run, 'failed', null);
        return `❌ 분석 실패 (${type}): ${(error as Error).message}${this.savedNote(run, saved)}`;
      }
    }

    // All types — run the default schedule group
    const defaultSchedule = this.config.analysis.schedule;
    const groups = this.groupTypesBySchedule();
    const defaultTypes = groups.get(defaultSchedule) || [];
    if (defaultTypes.length === 0) return '⚠️ 기본 일정에 든 분석이 없어요.';

    // 그룹 수동 실행도 `manual` 회차 · 예정일은 오늘 — 예약 회차와 섞이지 않게.
    await this.runAnalysisGroup(defaultSchedule, defaultTypes, { slot: kstDate(new Date()), trigger: 'manual' });
    return '✅ 분석 실행 완료 — 결과는 위 메시지 참고';
  }

  /**
   * 로컬 서버 `POST /trigger?type=<종류>` 의 입구. `@group` 이면 기본 스케줄 그룹을 수동으로 돌린다
   * (`-analyze` 와 같은 길 · `manual` 회차) — 그룹 경로(회차 재사용 · 시도 기록)를 이 세션 밖에서
   * 확인할 때 쓴다. 그 밖은 그 종류 하나.
   */
  async runAnalysisTrigger(type: string): Promise<string> {
    return this.runAnalysisManual(type === TRIGGER_GROUP ? undefined : type);
  }

  /** 수동 결과 메시지 꼬리 — 회차를 어떻게 저장했나(`saveTag` · 실패면 사유 · 저장됐으면 판 번호). */
  private savedNote(run: ReportRun | null, saved: any | null): string {
    if (!run) return ' · 회차 없음(못 엶)';
    if (saved?.error) return ` · ${saveTag(run, saved)}: ${String(saved.error).slice(0, 120)}`;
    return ` · ${saveTag(run, saved)}${saved?.id ? ` (${saved.id})` : ''}`;
  }

  /** Access CalendarPoller instance (for mute actions, etc.). */
  getCalendarPoller(): CalendarPoller | null {
    return this.calendarPoller;
  }

  /** Return current config for -assistant config command. */
  getConfig(): AssistantConfig | null {
    return this.config;
  }

  /** Update config fields and save. Triggers fs.watchFile → auto-reload. */
  updateConfig(patch: Partial<{ briefingTime: string; reminderMinutes: number }>): void {
    if (!this.config) return;
    if (patch.briefingTime) {
      this.config.briefing.time = patch.briefingTime;
    }
    if (patch.reminderMinutes !== undefined) {
      this.config.reminders.beforeMinutes = patch.reminderMinutes;
    }
    this.saveConfig();
  }

  /** Return cost statistics for display. */
  getCostStats(): { daily: number; weekly: number; monthly: number; analysisWeekly: number; analysisMonthly: number } {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    let daily = 0, weekly = 0, monthly = 0;
    let analysisWeekly = 0, analysisMonthly = 0;

    for (const entry of this.costEntries) {
      const age = now - new Date(entry.timestamp).getTime();
      const isAnalysis = entry.type.startsWith('analysis-');
      if (age <= dayMs) daily += entry.costUsd;
      if (age <= 7 * dayMs) {
        weekly += entry.costUsd;
        if (isAnalysis) analysisWeekly += entry.costUsd;
      }
      if (age <= 30 * dayMs) {
        monthly += entry.costUsd;
        if (isAnalysis) analysisMonthly += entry.costUsd;
      }
    }

    return { daily, weekly, monthly, analysisWeekly, analysisMonthly };
  }

  // --- Config management ---

  private loadConfig(): void {
    if (!fs.existsSync(this.configPath)) {
      this.logger.warn('Assistant config not found', { path: this.configPath });
      return;
    }
    const next = this.readConfig();
    if ('code' in next) return;
    this.config = next.config;
    noteConfig(true);
    this.logger.info('Loaded assistant config', {
      briefingTime: next.config.briefing.time,
      reminderEnabled: next.config.reminders.enabled,
      analysisSchedule: next.config.analysis.schedule,
    });
  }

  /**
   * 설정 파일을 읽어 검사한다 — **받아들이지는 않는다.** 실패하면 알리고 상태 파일에 남긴다.
   * 검사는 `scheduleAll` 이 바로 읽는 묶음만 본다 — 형식은 맞고 묶음이 빠진 설정(2026-03-25 모양)이
   * `scheduleAll` 에서 던져 봇이 끝나던 것.
   */
  private readConfig(): { config: AssistantConfig } | { code: string } {
    let code: string;
    let why: string;
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
      const bad = AssistantScheduler.configProblem(raw);
      if (!bad) return { config: raw as AssistantConfig };
      [code, why] = bad;
    } catch (error) {
      code = error instanceof SyntaxError ? 'bad-json' : 'read-failed';
      why = (error as Error).message;
    }
    noteConfig(false, code);
    errorCollector.add('AssistantScheduler', `설정 파일 로드 실패: ${why}`);
    this.logger.error('Failed to load assistant config', { code, why });
    return { code };
  }

  private static configProblem(c: any): [string, string] | null {
    const isObj = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (!isObj(c)) return ['not-object', '설정이 객체가 아님'];
    for (const k of ['briefing', 'reminders', 'analysis'] as const) {
      if (!isObj(c[k])) return [`missing-${k}`, `「${k}」 묶음이 없음`];
    }
    if (typeof c.briefing.time !== 'string' || !/^\d{1,2}:\d{2}$/.test(c.briefing.time)) {
      return ['bad-briefing-time', `briefing.time 이 HH:MM 이 아님(${String(c.briefing.time)})`];
    }
    if (!isObj(c.analysis.types)) return ['missing-analysis-types', '「analysis.types」 묶음이 없음'];
    return null;
  }

  /**
   * 설정 파일이 바뀌었을 때 — **새 설정이 검사를 통과할 때만** 지우고 다시 건다. 검사에서 떨어지면
   * 지금 설정과 예약을 그대로 둔다(예전에는 먼저 다 지우고 읽다 던져 봇이 끝났다). 검사를 통과했는데
   * 거는 중에 던지면 앞 설정으로 되돌려 다시 건다.
   */
  private reloadConfig(): void {
    if (!fs.existsSync(this.configPath)) {
      this.logger.warn('Assistant config not found — 지금 설정 유지', { path: this.configPath });
      return;
    }
    const next = this.readConfig();
    if ('code' in next) {
      this.logger.warn('새 설정이 검사에서 떨어져 지금 설정과 예약을 유지합니다', { code: next.code });
      return;
    }
    const prev = this.config;
    this.clearAllTimers();
    this.config = next.config;
    try {
      this.scheduleAll();
      noteConfig(true);
      this.logger.info('Loaded assistant config', {
        briefingTime: next.config.briefing.time,
        reminderEnabled: next.config.reminders.enabled,
        analysisSchedule: next.config.analysis.schedule,
      });
    } catch (error) {
      noteConfig(false, 'schedule-threw');
      errorCollector.add('AssistantScheduler', `새 설정으로 예약을 걸다 실패해 앞 설정으로 되돌림: ${(error as Error).message}`);
      this.logger.error('새 설정으로 예약을 걸다 실패해 앞 설정으로 되돌립니다', error);
      this.clearAllTimers();
      this.config = prev;
      this.scheduleAll();
    }
  }

  private saveConfig(): void {
    if (!this.config) return;
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (error) {
      errorCollector.add('AssistantScheduler', `설정 파일 저장 실패: ${(error as Error).message}`);
      this.logger.error('Failed to save assistant config', error);
    }
  }

  /** fs.watchFile + debounce pattern (account-manager.ts:56-68). */
  private startConfigWatcher(): void {
    try {
      fs.watchFile(this.configPath, { interval: 10_000 }, () => {
        if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
        this.watchDebounceTimer = setTimeout(() => {
          this.logger.info('Config file changed, reloading');
          this.reloadConfig();
        }, 1000);
      });
      this.logger.info('Started config file watcher');
    } catch (error) {
      errorCollector.add('AssistantScheduler', `설정 파일 감시 실패: ${(error as Error).message}`);
      this.logger.warn('Failed to start config watcher', error);
    }
  }

  private stopConfigWatcher(): void {
    try {
      fs.unwatchFile(this.configPath);
    } catch {
      // Ignore
    }
  }

  // --- Cost tracking ---

  private loadCosts(): void {
    try {
      if (fs.existsSync(COST_FILE)) {
        const raw = fs.readFileSync(COST_FILE, 'utf-8');
        const data = JSON.parse(raw);
        const cutoff = Date.now() - COST_RETENTION_DAYS * 24 * 60 * 60 * 1000;
        this.costEntries = (data.entries || []).filter(
          (e: CostEntry) => new Date(e.timestamp).getTime() > cutoff,
        );
      }
      this.costsLoaded = true;
    } catch (error) {
      errorCollector.add('AssistantScheduler', `비용 데이터 로드 실패: ${(error as Error).message}`);
      this.logger.error('Failed to load cost data', error);
    }
  }

  /**
   * ⛔ **원장을 읽지 않은 스케줄러는 원장에 쓰지 않는다** (2026-10-02 사고). 원장은 통째로 다시 쓰는
   * 파일이라, 읽기 전의 빈 목록으로 쓰면 남은 기록이 다 지워진다. 시험이 `start()` 없이 만든 스케줄러가
   * 폴백 회차를 원장에 남기다 운영 원장(382건)을 1건으로 덮었다. 읽다 실패한 원장도 덮지 않는다(사람이 본다).
   */
  private saveCosts(): void {
    if (!this.costsLoaded) {
      this.logger.warn('비용 원장을 읽기 전이라 저장하지 않습니다(덮어쓰기 막음)');
      return;
    }
    try {
      fs.writeFileSync(COST_FILE, JSON.stringify({ entries: this.costEntries }, null, 2), 'utf-8');
    } catch (error) {
      errorCollector.add('AssistantScheduler', `비용 데이터 저장 실패: ${(error as Error).message}`);
      this.logger.error('Failed to save cost data', error);
    }
  }

  private recordSessionCost(type: string, result: SessionResult): void {
    // 폴백이 받은 회차는 값이 0 이라 아래에서 걸러진다 — 따로 남긴다.
    if (result.servedBy && result.servedBy !== 'claude') {
      this.recordFallbackRun(type, result.servedBy, result.timing?.resultMs, !result.isError);
      return;
    }
    this.recordCost(type, result.costUsd, result.sessionId, {
      usage: result.usage,
      via: result.usage ? 'sdk' : 'cli',
      turns: result.turns,
      toolCalls: result.toolCalls,
      timing: result.timing,
      textChars: result.text ? result.text.length : undefined,
    });
  }

  /**
   * **폴백(codex · agy)이 돈 회차를 원장에 남긴다** (2026-10-02). 구독이라 값이 0 이어서
   * `recordCost` 가 통째로 걸렀고, 그래서 원장만 보면 폴백이 한 번도 안 돈 것처럼 보였다.
   * 값 0 · 백엔드 · 걸린 시간 · 됐는지만 적는다(토큰 수는 그쪽이 안 준다).
   */
  recordFallbackRun(type: string, via: string, ms: number | undefined, ok: boolean): void {
    const entry: CostEntry = {
      timestamp: new Date().toISOString(), type, costUsd: 0, sessionId: '', via, ok,
    };
    if (ms !== undefined) entry.resultMs = ms;
    this.costEntries.push(entry);
    this.saveCosts();
    this.logger.info('Recorded fallback run', { type, via, ok, resultMs: ms });
  }

  private recordCost(
    type: string,
    costUsd: number,
    sessionId: string,
    extras?: { usage?: SessionUsage; via?: 'cli' | 'sdk'; turns?: number; toolCalls?: number;
               timing?: SessionResult['timing']; textChars?: number },
  ): void {
    if (costUsd <= 0) return;
    const entry: CostEntry = {
      timestamp: new Date().toISOString(),
      type,
      costUsd,
      sessionId,
    };
    if (extras?.usage) {
      entry.inputTokens = extras.usage.inputTokens;
      entry.outputTokens = extras.usage.outputTokens;
      entry.cacheCreateTokens = extras.usage.cacheCreateTokens;
      entry.cacheReadTokens = extras.usage.cacheReadTokens;
    }
    if (extras?.via) entry.via = extras.via;
    if (extras?.turns) entry.turns = extras.turns;
    if (extras?.toolCalls) entry.toolCalls = extras.toolCalls;
    if (extras?.timing?.initMs !== undefined) entry.initMs = extras.timing.initMs;
    if (extras?.timing?.firstMs !== undefined) entry.firstMs = extras.timing.firstMs;
    if (extras?.timing?.resultMs !== undefined) entry.resultMs = extras.timing.resultMs;
    if (extras?.textChars !== undefined) entry.textChars = extras.textChars;
    this.costEntries.push(entry);
    this.saveCosts();
    this.logger.info('Recorded cost', {
      type,
      costUsd: costUsd.toFixed(4),
      sessionId,
      via: extras?.via,
      cacheRead: extras?.usage?.cacheReadTokens,
      turns: extras?.turns,
      toolCalls: extras?.toolCalls,
      initMs: extras?.timing?.initMs,
      firstMs: extras?.timing?.firstMs,
      resultMs: extras?.timing?.resultMs,
      outputTokens: extras?.usage?.outputTokens,
      textChars: extras?.textChars,
    });
  }

  // --- Timer orchestration ---

  private scheduleAll(): void {
    if (!this.config) return;

    if (this.config.briefing.enabled) {
      this.scheduleBriefing();
    }
    if (this.config.reminders.enabled) {
      this.startCalendarPoller();
    }
    this.armCalendarFollowUp();
    // Unconditional — not gated by any config section. Must live here (not only in start())
    // because clearAllTimers() kills daouKeepAliveTimer on every config reload; scheduleAll()
    // is its re-registration counterpart. Omitting it silently ended the keep-alive chain on
    // the first config write after startup (2026-07-15 → session died 5 days later).
    this.scheduleDaouKeepAlive();
    // 위 keep-alive 와 같은 이유로 여기 있어야 한다 — clearAllTimers() 가 설정 저장마다
    // 이 타이머를 지우므로, 재등록 지점이 scheduleAll() 이다.
    if (isWorkAssistantEnabled()) {
      this.scheduleWorkNudge();
      this.startBoardQueuePoller();
      void this.startNotionWatch();
      // 「지금 집중할 것」 자동 갱신은 기본 꺼짐(2026-11-05 실장 결정 「지금 끔」) — 판 맨 위 줄은
      // 11/04 에 걷혔는데 2시간마다 Opus 판단만 돌고 있었다. 다시 켜려면 `BOARD_FOCUS=on`.
      if (process.env.BOARD_FOCUS === 'on') this.scheduleFocus();
      this.scheduleSummary();
      this.scheduleOffsitePush();
      this.startMailPoller();
      this.startRemindPoller();
      this.startHeldPoller();
      this.startVaultSweep();
      // 켜는 문이 꺼져 있으면 안 건다 — 06:30 에 아무것도 안 만든다(시안 확인 전).
      if (improveEnabled()) this.scheduleImprove();
    }
    if (this.config.actions?.enabled) {
      this.startActionsTicker();
    }

    if (this.getEnabledAnalysisTypes().length > 0) {
      this.scheduleAnalysis();
      // 분석 회차를 여는 쪽이 정리도 건다 — clearAllTimers() 가 지우므로 다시 거는 자리가 여기다.
      this.startRunSweeper();
    }
  }

  private clearAllTimers(reason: 'reload' | 'stop' = 'reload'): void {
    if (this.briefingTimer) {
      this.briefingTimer.stop(reason);
      this.briefingTimer = null;
    }
    if (this.calendarPoller) {
      this.calendarPoller.stop();
      this.calendarPoller = null;
    }
    if (this.owedCalendarTimer) {
      this.owedCalendarTimer.stop(reason);
      this.owedCalendarTimer = null;
    }
    for (const timer of this.analysisTimers.values()) {
      timer.stop(reason);
    }
    this.analysisTimers.clear();
    if (this.daouKeepAliveTimer) {
      this.daouKeepAliveTimer.stop(reason);
      this.daouKeepAliveTimer = null;
    }
    if (this.workNudgeTimer) {
      this.workNudgeTimer.stop(reason);
      this.workNudgeTimer = null;
    }
    if (this.notionWatchTimer) {
      this.notionWatchTimer.stop(reason);
      this.notionWatchTimer = null;
    }
    if (this.boardQueueTimer) {
      this.boardQueueTimer.stop(reason);
      this.boardQueueTimer = null;
    }
    if (this.boardPush) {
      this.boardPush.stop();
      this.boardPush = null;
    }
    if (this.mailPollTimer) {
      this.mailPollTimer.stop(reason);
      this.mailPollTimer = null;
    }
    if (this.remindTimer) {
      this.remindTimer.stop(reason);
      this.remindTimer = null;
    }
    if (this.heldTimer) {
      this.heldTimer.stop(reason);
      this.heldTimer = null;
    }
    if (this.vaultSweepTimer) {
      this.vaultSweepTimer.stop(reason);
      this.vaultSweepTimer = null;
    }
    if (this.actionsTimer) {
      this.actionsTimer.stop(reason);
      this.actionsTimer = null;
    }
    this.actionPipeline.stopResume();
    if (this.runSweepTimer) {
      this.runSweepTimer.stop(reason);
      this.runSweepTimer = null;
    }
    if (this.focusTimer) {
      this.focusTimer.stop(reason);
      this.focusTimer = null;
    }
    if (this.summaryTimer) {
      this.summaryTimer.stop(reason);
      this.summaryTimer = null;
    }
    if (this.improveTimer) {
      this.improveTimer.stop(reason);
      this.improveTimer = null;
    }
    if (this.offsitePushTimer) {
      this.offsitePushTimer.stop(reason);
      this.offsitePushTimer = null;
    }
  }

  // --- 처리 제안 (report-log) ---

  /**
   * 처리 제안 타이머 — 한 시간마다. 이어 가기(사용량 한도 · 병합 대기로 멈춘 제안)는 늘,
   * 밤 검토는 업무일의 시간대 안에서만. 켜기 · 시간대는 `config.json` 의 `actions` 절.
   */
  private startActionsTicker(): void {
    if (!reportLogAvailable()) {
      this.logger.info('처리 제안 타이머 꺼짐 (report-log 자동 기록 클론 없음)');
      return;
    }
    const a = this.config?.actions;
    const window = parseWindow(a?.reviewWindow ?? '23:00-00:50');
    this.logger.info('처리 제안 타이머 시작', { nightlyReview: !!a?.nightlyReview, window: a?.reviewWindow });
    this.actionsTimer = every({
      name: 'scheduler:actions',
      everyMs: ACTIONS_TICK_MS,
      run: () => {
        const now = new Date();
        return this.actionPipeline.tick({
          review: !!a?.nightlyReview, window, workingDay: this.isActionsWorkingDay(window, now),
        }, now);
      },
    });
    // 한도로 미뤄 둔 사람이 시킨 검토 — 재시작 · 설정 저장(clearAllTimers 가 지움) 뒤에 다시 건다.
    this.actionPipeline.restoreResume();
  }

  /** 밤 검토의 기준 업무일 — 자정 넘김 시간대(예: 23:00-00:50)의 자정 전(18시 이후)에는 다음 날 아침이 업무일인지 본다. */
  private isActionsWorkingDay(window: [number, number] | null, now: Date = new Date()): boolean {
    if (window && window[0] > window[1] && now.getHours() >= 18) {
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      return !this.isNonWorkingDay(tomorrow).skip;
    }
    return !this.isNonWorkingDay(now).skip;
  }

  /**
   * 열린 채 남은 분석 회차 정리 — 한 시간마다 `report_log.py sweep --older-than 6`(「쓰는 흐름」 6번).
   * 세션이 저장 전에 죽었거나 · 재시작으로 재시도 예약이 사라졌거나 · 세션이 러너보다
   * 먼저 끝난 회차를 report-log 가 저장(`partial` · `machine`)하거나 `abandoned` 로 닫는다.
   */
  private startRunSweeper(): void {
    if (!reportLogAvailable()) {
      this.logger.info('분석 회차 정리 타이머 꺼짐 (report-log 자동 기록 클론 없음)');
      return;
    }
    this.runSweepTimer = every({
      name: 'scheduler:run-sweep',
      everyMs: RUN_SWEEP_MS,
      run: () => this.sweepReportRuns().then((r): RunFailure | undefined => (r?.error ? { ok: false, code: 'sweep' } : undefined)),
    });
  }

  /** 정리 한 차례. **던지지 않는다** — 실패는 로그와 브리핑 「시스템 이슈」로만 남긴다. */
  async sweepReportRuns(): Promise<any | null> {
    if (this.runSweepBusy) return null;
    this.runSweepBusy = true;
    try {
      const r = await this.reportLog('report_log', ['sweep', '--older-than', String(RUN_SWEEP_OLDER_THAN_HOURS)]);
      if (!r || r.error) {
        const why = String(r?.error ?? '답 없음');
        this.logger.error('분석 회차 정리(sweep) 실패', { why });
        errorCollector.add('AssistantScheduler', `회차 정리(sweep) 실패: ${why.slice(0, 200)}`);
        return r ?? null;
      }
      const swept: any[] = Array.isArray(r.swept) ? r.swept : [];
      const of = (action: string) => swept.filter((x) => x?.action === action);
      const committed = of('committed').map((x) => `${x.id}(${x.status})`);
      const abandoned = of('abandoned').map((x) => x.id);
      const refused = of('refused').map((x) => x.id);
      const failed = of('error').map((x) => `${x.id}: ${String(x.error ?? '').slice(0, 120)}`);
      if (swept.length > 0) {
        this.logger.info('분석 회차 정리(sweep)', {
          committed, abandoned, refused, failed, recent: r.recent, pushed: r.pushed,
        });
      }
      if (failed.length > 0) {
        errorCollector.add('AssistantScheduler', `회차 정리(sweep) 일부 실패: ${failed.join(' · ').slice(0, 300)}`);
      }
      // 저장과 같은 키 — 지금 정리 작업은 complete 로 안 저장해 등록할 일이 없지만, 실려 오면 남긴다(W3).
      const unregistered = swept.filter((x) => x?.register_error)
        .map((x) => `${x.id}: ${String(x.register_error).slice(0, 120)}`);
      if (unregistered.length > 0) {
        errorCollector.add('AssistantScheduler', `회차 정리(sweep) 권고 등록 실패: ${unregistered.join(' · ').slice(0, 300)}`);
      }
      return r;
    } catch (err) {
      this.logger.error('분석 회차 정리(sweep) 예외', err);
      errorCollector.add('AssistantScheduler', `회차 정리(sweep) 예외: ${(err as Error).message}`);
      return null;
    } finally {
      this.runSweepBusy = false;
    }
  }

  /** `-report` 답 — 처리 제안 요약 + desk 보고서 링크. report-log 가 없거나 못 읽으면 null. */
  async reportReplyBlocks(type?: string): Promise<unknown[] | null> {
    if (!reportLogAvailable()) return null;
    return this.actionPipeline.reportReplyBlocks(type);
  }

  /** 처리 제안 아침 요약 블록 — 결정이 필요한 것 · 멈춘 것. 없거나 못 읽으면 null. */
  async actionDigestBlocks(): Promise<unknown[] | null> {
    if (!reportLogAvailable()) return null;
    return this.actionPipeline.digestBlocks();
  }

  /**
   * 브리핑 셋(예약 · 놓친 것 · 수동 `-briefing`)이 같이 붙이는 요약. 실패해도 브리핑은 그대로.
   * **실패는 「시스템 이슈」로 남긴다** — 요약이 안 온 날이 「결정할 것 없음」과 똑같아 보이지 않게.
   */
  private async postActionDigest(): Promise<void> {
    // **켜져 있으면 요약 · 카드 · 결정 요청 대신 한 줄**(2026-11-26 실장님 「세나정리」 · `ALERT_ROUTE_DESK=on`) — 결정은
    // desk 에서. 11/11 뒤 처리 제안 결정 0건인데 요약이 아침마다 카드 서너 통을 달았다
    if (alertRouteOn()) {
      await this.postDeskLine();
      return;
    }
    try {
      // 요약 한 통 + 카드는 그 스레드(2026-11-09 실장 결정 V1). 통로가 없거나 요약을 못 올리면 예전 길로.
      if (reportLogAvailable() && (await this.actionPipeline.postDigest()) !== 'fallback') return;
      const blocks = await this.actionDigestBlocks();
      if (blocks) await this.sendMessage('🗂 처리 제안', blocks);
    } catch (err) {
      this.logger.warn('처리 제안 요약 실패', err);
      errorCollector.add('처리 제안', `아침 요약을 못 보냄 — ${(err as Error).message}`);
    }
  }

  /**
   * 아침 한 줄 — 「🗂 처리 제안 N건 · 메일 처리 M건 — desk 에서 보기」. 둘 다 0 이면 안 보낸다.
   * 메일 몫은 조용히 넘긴 메일 차례들이 실은 메일 스레드 수(`mail.py quiet` 의 `threads` — 차례 하나에 메일이 여럿일 수 있음)이고
   * **올린 뒤에** 표시를 옮긴다 — 못 올린 날은 다음 한 줄이 같이 센다.
   */
  private async postDeskLine(): Promise<void> {
    // 08시 한 통이 오늘 이미 실었으면 따로 안 보냄(`deliverBriefing`)
    if (this.deskLineDay === kstDate(new Date())) return;
    try {
      const d = reportLogAvailable() ? await this.actionPipeline.digestCount() : null;
      const m = await mailQuiet();
      const line = buildDeskLine(d ? d.need : null, m ? m.threads : null, d?.site || deskOrigin() || DESK_SITE,
        { stuck: d?.stuck, queued: d?.queued });
      if (!line) return;
      await this.sendMessage(line);
      if (m?.newest && !(await mailQuietMark(m.newest))) {
        this.logger.warn(`아침 한 줄 — 메일 처리 표시를 못 옮김 · 다음 한 줄이 또 셈 (${m.newest})`);
      }
    } catch (err) {
      this.logger.warn('아침 한 줄 실패', err);
      errorCollector.add('처리 제안', `아침 한 줄을 못 보냄 — ${(err as Error).message}`);
    }
  }

  /** 버튼 결정 — 진행이면 곧바로 실행을 시작한다. */
  async decideAction(id: string, decision: string): Promise<{ ok: boolean; note: string; stale?: boolean }> {
    if (!reportLogAvailable()) return { ok: false, note: '⚠️ report-log 자동 기록 클론 없음' };
    return this.actionPipeline.decide(id, decision);
  }

  /**
   * `-actions review|run` — 시간대와 무관하게 지금 한 차례. 끝나면 요약을 DM 으로.
   * 이미 도는 중이면 그 차례 뒤에 이어 돈다.
   */
  runActionsNow(kind: 'review' | 'run'): 'started' | 'queued' | 'unavailable' {
    if (!reportLogAvailable()) return 'unavailable';
    const busy = this.actionPipeline.isBusy();
    void this.actionPipeline.request(kind).then(() => this.postActionDigest());
    return busy ? 'queued' : 'started';
  }

  // --- 업무 (work-assistant) ---

  /*
   * 브리핑 꼬리의 업무 조망은 2026-09-02 에 뺐다(사용자 결정).
   *
   * 아침 브리핑이 길어 읽히지 않는 것이 원인이고, 그중 업무 블록이 8 줄로 가장
   * 컸다. 조망은 Dispatch 판이 늘 최신으로 들고 있고(refreshBoardIfChanged),
   * 급한 것은 08:55 넛지가 따로 민다 — 슬랙 아침 메시지가 그것을 또 나를 이유가
   * 없다. `briefShort()` 도 함께 지웠다(이 호출이 유일한 소비처였다).
   *
   * 되살릴 일이 생기면 브리핑 본문에 붙이지 말고 별도 메시지로 보낼 것. 붙이면
   * 브리핑이 다시 그만큼 길어진다.
   */

  /**
   * 08:55 업무 넛지 — 09:00 데일리 미팅 직전 1회.
   *
   * **브리핑과 별개 장치다.** 브리핑(08:00)은 내용을 보여주고, 넛지는 세션을 열게 한다.
   * 그래서 목록을 다시 보내지 않고 급한 1~2건만 근거로 싣는다.
   *
   * 침묵 조건은 **하나뿐이다 — 댈 근거가 없을 때.** 아침 인사를 했는지는 안 본다
   * (2026-08-05 사용자 확정): 넛지의 목적이 데일리 직전에 한 번 보는 것이라,
   * 이미 세션을 열었더라도 08:55 의 목록은 따로 값이 있다. 판정은 `tasks.py` 가
   * 한다(봇에 로직을 복제하지 않는다).
   *
   * **catch-up 은 일부러 없다.** 봇이 09:30 에 뜨면 이 넛지는 이미 의미가 없다 —
   * 데일리가 지난 뒤의 "곧 데일리입니다" 는 소음이다.
   */
  private scheduleWorkNudge(): void {
    const nextFire = this.getNextWorkingDay(WORK_NUDGE_TIME);
    this.logger.info('Scheduled work nudge', { time: WORK_NUDGE_TIME, nextFire: nextFire.toISOString() });

    const timer: Task = once({ name: 'scheduler:work-nudge', run: async () => {
      try {
        const nonWorking = this.isNonWorkingDay();
        if (nonWorking.skip) {
          this.logger.info(`Skipping work nudge (${nonWorking.reason})`);
        } else {
          const text = await briefNudge();
          if (text) {
            await this.sendMessage(text);
          } else {
            this.logger.info('Skipping work nudge (nothing urgent)');
          }
          // ⛔ **아침 체크인을 여기서 걷었다** (2026-09-02 사용자) — 넛지와
          // 합쳐 두 메시지 30줄이었고 「결국 안 읽게 된다」가 그 근거다.
          // 체크인 본문만 16줄이었다(어제 손댄 것 17건 + 접힌 11건).
          //
          // **판이 그 일을 이미 하고 있다** — 판 「프롬프트」로 온 갱신 42건
          // 대 체크인 물음 7건(관찰 기록 2026-09-02). 같은 근거로 오후
          // 체크인과 슬랙 첫 대화 체크인을 2026-08-26 에 이미 걷었고,
          // 이것이 마지막이다.
          //
          // **되살리려면** `tasks.py checkin --nudge --once --surface slack
          // --slack` 을 불러 빈 출력이 아니면 보낸다(이 커밋에서 지운
          // `checkinNudge` 가 그것이었다). 터미널 쪽 훅은 그대로 살아
          // 있다 — 사람이 세션을 연 것이라 밀려오는 알림이 아니다.
        }
      } catch (error) {
        // **실패는 알린다.** 넛지는 "급한 게 없으면 침묵" 이라, 조회가 깨져서 못 온
        // 것과 보낼 게 없어서 안 온 것이 받는 쪽에서 똑같아 보인다. 그러면 안전망이
        // 죽은 날에도 정상으로 읽힌다(2026-08-06: 노션 연결이 사내망에서 끊기는
        // 것을 확인 — 실패율 50% 이상). 하루 한 번뿐이라 소음이 되지 않는다.
        this.logger.error('Work nudge failed', error);
        await this.sendMessage(
          '⚠️ 넛지 못 만듦 — 업무 조회 실패, 봇 로그 확인',
        ).catch(() => { });
      }
      if (this.workNudgeTimer === timer) this.scheduleWorkNudge();
    }, ms: nextFire.getTime() - Date.now() });
    this.workNudgeTimer = timer;
  }

  /**
   * 오후 체크인 넛지 — 오늘까지의 진행을 걷는다.
   *
   * **아침 것과 묻는 대상이 다르다**(어제 vs 오늘). 오늘 이미 답을 받았거나
   * 물을 게 없거나 「조용히」 기간이면 `tasks.py` 가 빈 출력을 주고, 그러면
   * 아무것도 보내지 않는다 — 판정을 봇에 복제하지 않는다.
   *
   * **catch-up 은 없다.** 봇이 밤에 뜨면 "지금까지 뭐 됐나요"는 이미 늦다.
   */
  /**
   * 매일 그 시각. **쉬는 날을 안 건너뛴다** — `getNextWorkingDay` 와 그것이
   * 다르다. 알림은 일하는 날에만 밀지만 백업은 달력을 안 가린다.
   */
  private getNextEveryDay(time: string): Date {
    const [h, m] = time.split(':').map(Number);
    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next;
  }

  /**
   * PC 밖으로 사본을 — 매일 20:00. 대상은 업무 볼트와 비서 레포 둘이고,
   * **목록은 파이썬 쪽 `config.json` 이 정본**이다(봇에 복제하지 않는다).
   *
   * **작업 스케줄러가 아니라 여기 있는 이유**(2026-08-18 사용자 결정): 예약을
   * OS 쪽에 두면 관리할 자리가 하나 더 는다. 봇이 죽으면 백업도 멈추지만,
   * **봇이 죽으면 어차피 여러 가지가 같이 멈추므로 조용한 실패가 아니다.**
   * 그리고 밀렸다는 판정(`brief` 맨 위 ⛔)은 봇 밖에 있어 봇이 죽어도 살아 있다.
   *
   * 대신 **놓친 회차를 다음에 켤 때 미는 성질**을 OS 예약에서 잃었다 — 봇이
   * 뜰 때 한 번 부르는 것(`start()`)이 그 자리를 메운다.
   *
   * **말을 걸지 않는다.** 성공도 실패도 로그까지다.
   */
  /**
   * 카드 요약 — **업무일 하루 한 번, 한 호출로 몰아서.**
   *
   * 「지금 집중할 것」과 갈리는 자리 둘 — ①두 시간마다가 아니라 하루 한 번이고
   * ②판단이 아니라 **글짓기**라 도구를 아예 안 쓴다. 값이 왜 이렇게 나뉘는지는
   * `SUMMARY_TIME` 위 주석에 실측으로 적어 뒀다.
   *
   * **말을 걸지 않는다.** 성공도 실패도 로그까지다 — 요약은 카드를 열면 보이는
   * 것이라 슬랙에 또 적을 이유가 없다.
   */
  private scheduleSummary(): void {
    const nextFire = this.getNextWorkingDay(SUMMARY_TIME);
    this.logger.info('Scheduled card summaries', {
      time: SUMMARY_TIME, nextFire: nextFire.toISOString(),
    });
    const timer: Task = once({ name: 'scheduler:summary', run: async () => {
      try {
        const nonWorking = this.isNonWorkingDay();
        if (nonWorking.skip) {
          this.logger.info(`Skipping summaries (${nonWorking.reason})`);
        } else if (await isQuietPeriod()) {
          // 「조용히」는 **미는 것**을 멈추는 장치다. 요약은 밀지 않지만 돈이
          // 나가는 자리라, 사람이 자리에 없는 동안 매일 청구되게 두지 않는다.
          this.logger.info('Skipping summaries (조용히 기간)');
        } else {
          await this.runSummaries();
        }
      } catch (error) {
        this.logger.warn('Card summaries failed', {
          why: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (this.summaryTimer === timer) this.scheduleSummary();
      }
    }, ms: nextFire.getTime() - Date.now() });
    this.summaryTimer = timer;
  }

  /** 한 판 돈다. **절대 던지지 않는다** — 부르는 쪽의 `finally` 가 재예약한다. */
  private async runSummaries(): Promise<void> {
    // **나가는 길마다 한 줄 남긴다.** 조용히 돌아 나가면 「안 돌았다」와
    // 「돌았는데 쓸 것이 없었다」를 못 가른다 — 하루 한 번짜리라 그 차이를
    // 다음 날에야 눈치채고, 그때는 왜인지가 어디에도 안 남아 있다.
    const root = workAssistantRoot();
    if (!root) { this.logger.warn('Summaries: work-assistant 를 못 찾음'); return; }
    const all = await summaryCandidates();
    this.logger.info(`Summaries: 후보 ${all.length}건`);
    if (!all.length) return;
    const items = all.slice(0, SUMMARY_MAX);
    if (all.length > items.length) {
      // **자른 것을 말한다.** 조용히 자르면 「다 했다」로 읽힌다.
      this.logger.info(`Summaries: ${all.length}건 중 ${items.length}건만 이번 회차`
        + ` — 남은 ${all.length - items.length}건은 내일`);
    }
    // **`focus.md` 와 사는 곳이 다르다** — 이 글은 판의 요약 칸이 무엇인지를
    // 적은 것이라 그 칸을 만든 레포(`work-assistant`)에 둔다. 거기는 매일 밤
    // 밖으로 나가고, 카드·메모 규칙이 이미 그 옆에 있다.
    const promptPath = path.join(root, 'prompts', 'summary.md');
    if (!fs.existsSync(promptPath)) {
      this.logger.warn(`Summary prompt not found: ${promptPath}`);
      return;
    }
    const body = items
      .map((i) => `=== ${i.id} ===\n${i.material}`)
      .join('\n\n');
    const result = await this.spawnOrFallback('카드 요약',body, {
      workingDirectory: root,
      model: SUMMARY_MODEL,
      effort: SUMMARY_EFFORT,
      permissionMode: 'default',
      // **도구가 하나도 없다.** 이 세션은 받은 글을 읽고 글을 지을 뿐이고,
      // 볼트에 앉히는 것은 아래 파이썬이 한다 — 규칙이 그쪽 한 곳에 있다.
      tools: [],
      allowedTools: [],
      // 규칙 파일을 안 읽는다 — 두 CLAUDE.md 가 따라 들어오면 그것만으로
      // 건당 값이 몇 배가 된다(focus 에서 겪은 것).
      settingSources: [],
      appendSystemPrompt: withSena(fs.readFileSync(promptPath, 'utf-8')),
      env: { ASSISTANT_MODE: 'summary', CLAUDE_SCHEDULED: '1' },
      skipMcp: true,
      noSessionPersistence: true,
      // 12건이 161초였다 — 상한(10건)에 닿아도 두 배 넘게 남는다.
      maxDurationMs: 6 * 60_000,
      // codex 뒤에 agy 두 칸(6단계 · `DM_FALLBACK_AGY=on`) — 글만 주고받는 일이다.
      agyRung: 'text',
    });
    this.recordSessionCost('summary', result);

    const got = parseSummaryReply(result.text || '');
    if (!got) {
      // **원문 꼬리를 남긴다** — 형식이 어긋난 것이 그날의 유일한 단서다.
      this.logger.warn('Summaries: JSON 이 아니라 아무것도 못 썼습니다 · 꼬리 = '
        + (result.text || '').slice(-300));
      return;
    }
    // **보낸 번호만 받는다** — 세션이 없는 번호를 지어내면 그 글은 어느 업무의
    // 것도 아니다. 안 온 것은 세어서 로그에 남긴다.
    const use: Record<string, SummaryReply> = {};
    const missing: string[] = [];
    for (const it of items) {
      const one = got[it.id];
      if (one && one.summary.trim()) use[it.id] = one; else missing.push(it.id);
    }
    const detail = Object.keys(use).length
      ? await summaryApply(use)
      : '쓸 것 없음';
    this.logger.info(`Summaries: ${detail} · $${result.costUsd?.toFixed(4) ?? '?'}`
      + (missing.length ? ` · 안 온 것 ${missing.join(',')}` : ''));
  }

  // --- 매일 개선 제안 ---

  private scheduleImprove(): void {
    const nextFire = this.getNextWorkingDay(IMPROVE_TIME);
    this.logger.info('Scheduled improvement proposals', { time: IMPROVE_TIME, nextFire: nextFire.toISOString() });
    const timer: Task = once({ name: 'scheduler:improve', run: async () => {
      try {
        const nonWorking = this.isNonWorkingDay();
        if (nonWorking.skip) {
          this.logger.info(`개선 제안 건너뜀 (${nonWorking.reason})`);
        } else if (await isQuietPeriod()) {
          // 「조용히」는 미는 것을 멈추는 장치다 — 아무도 안 볼 제안에 구독 한도를 쓰지 않는다.
          this.logger.info('개선 제안 건너뜀 (조용히 기간)');
        } else {
          this.logger.info(`개선 제안 — ${await this.runImprove()}`);
        }
      } catch (error) {
        this.logger.warn('개선 제안 실패', { why: error instanceof Error ? error.message : String(error) });
      } finally {
        if (this.improveTimer === timer) this.scheduleImprove();
      }
    }, ms: nextFire.getTime() - Date.now() });
    this.improveTimer = timer;
  }

  /**
   * 한 번 만든다 — 재료(파이썬) → 세션 한 번(도구 없음) → 검사 · 장부(파이썬). 결과 한 줄을 돌려준다.
   * **절대 던지지 않는다.** 올리는 것은 여기서 안 한다 — 08:00 브리핑이 올린다.
   */
  private async runImprove(): Promise<string> {
    const root = workAssistantRoot();
    if (!root) return 'work-assistant 를 못 찾음';
    const promptPath = path.join(root, 'prompts', 'improve.md');
    if (!fs.existsSync(promptPath)) return `규칙 파일 없음 — ${promptPath}`;
    const pack = await improveGather();
    if (!pack) return '재료를 못 모음';
    const result = await this.spawnOrFallback('개선 제안', pack, {
      workingDirectory: root,
      model: IMPROVE_MODEL,
      effort: IMPROVE_EFFORT,
      permissionMode: 'default',
      // **도구가 하나도 없다** — 재료는 본문에 있고 장부에 올리는 것은 파이썬이 한다(카드 요약과 같은 모양).
      tools: [],
      allowedTools: [],
      settingSources: [],
      appendSystemPrompt: withSena(fs.readFileSync(promptPath, 'utf-8')),
      env: { ASSISTANT_MODE: 'improve', CLAUDE_SCHEDULED: '1' },
      skipMcp: true,
      noSessionPersistence: true,
      maxDurationMs: 5 * 60_000,
    });
    this.recordSessionCost('improve', result);
    const said = (result.text || '').trim();
    if (!said) return `세션이 빈손 (${result.subtype})`;
    const got = await improveAccept(said);
    if (!got) return '결과를 장부에 못 올림';
    if (!got.ok) return `받지 않음 — ${got.why}`;
    const skipped = (got.skipped || []) as { why: string }[];
    return `${(got.items || []).length}건 · 거름 ${skipped.length}건`
      + (skipped.length ? ` (${skipped.map((s) => s.why).join(' / ')})` : '')
      + ` · $${result.costUsd?.toFixed(4) ?? '?'}`;
  }

  /** 로컬 트리거 `@improve` — 켜는 문과 무관하게 한 번 만든다. 올리지는 않는다(시안 확인용). */
  async runImproveNow(): Promise<string> {
    return this.runImprove();
  }

  /** 오늘 제안 블록 — 아직 안 올렸고 결정 전 제안이 있을 때만. 미리 보기용 글도 같이. */
  async improveDigest(): Promise<{ blocks: unknown[] | null; text: string; posted: boolean }> {
    const day = await improveShow();
    const blocks = buildImproveBlocks(day);
    return { blocks, text: improvePreviewText(blocks), posted: !!day?.posted };
  }

  /** 브리핑에 붙일 블록 — 켜는 문이 꺼져 있거나 이미 올렸거나 제안이 없으면 null. */
  async improveForBriefing(): Promise<unknown[] | null> {
    if (!improveEnabled()) return null;
    const d = await this.improveDigest();
    return d.blocks && !d.posted ? d.blocks : null;
  }

  /** 올렸다고 적는다 — **보낸 뒤에** 부른다(먼저 적으면 보내다 실패한 날 영영 안 올라간다). */
  async markImprovePosted(): Promise<void> {
    await improvePosted();
  }

  /** 브리핑 셋이 처리 제안 다음에 붙인다. 켜는 문이 꺼져 있거나 이미 올렸으면 아무것도 안 한다. */
  private async postImproveDigest(): Promise<void> {
    try {
      const blocks = await this.improveForBriefing();
      if (!blocks) return;
      await this.sendMessage('💡 개선 제안', blocks);
      await this.markImprovePosted();
    } catch (err) {
      this.logger.warn('개선 제안 올리기 실패', err);
    }
  }

  /** 아침 브리핑 뒤에 붙는 것 둘 — 처리 제안 · 개선 제안. 세 곳(예약 · 놓친 것 · 수동)이 같이 부른다. */
  async postMorningProposals(): Promise<void> {
    await this.postActionDigest();
    await this.postImproveDigest();
  }

  /** 버튼 결정 — 등록이면 업무가 하나 생긴다. 번호 · 결정 이름은 여기서도 다시 본다(버튼 값은 믿지 않는다). */
  async decideImprove(id: string, decision: string): Promise<{ ok: boolean; note: string }> {
    if (!IMPROVE_ID_RE.test(id) || !(IMPROVE_DECISIONS as readonly string[]).includes(decision)) {
      return { ok: false, note: '⚠️ 버튼 값 오류' };
    }
    const r = await improveDecide(id, decision);
    const at = new Date().toTimeString().slice(0, 5);
    return { ok: r.ok, note: r.ok ? `*${r.note}* · ${at}` : r.note };
  }

  private scheduleOffsitePush(): void {
    const nextFire = this.getNextEveryDay(OFFSITE_PUSH_TIME);
    this.logger.info('Scheduled vault push', {
      time: OFFSITE_PUSH_TIME, nextFire: nextFire.toISOString(),
    });

    const timer: Task = once({ name: 'scheduler:offsite-push', run: async () => {
      // **걷기가 내보내기보다 먼저다** — 순서를 뒤집으면 그날 걷은 커밋이
      // 하루를 꼬박 PC 안에만 머문다. 걷기가 실패해도 내보내기는 그대로 돈다
      // (백업이 다른 일 때문에 멈추면 방향이 거꾸로다).
      await this.runCommitHarvest();
      await this.runOffsitePush('daily');
      if (this.offsitePushTimer === timer) this.scheduleOffsitePush();
    }, ms: nextFire.getTime() - Date.now() });
    this.offsitePushTimer = timer;
  }

  /**
   * 커밋을 진행 로그로 한 번 걷는다. **절대 던지지 않는다** — 여기서 터지면
   * 뒤따르는 내보내기와 재예약이 같이 끊긴다.
   */
  private async runCommitHarvest(): Promise<void> {
    try {
      const r = await commitHarvest();
      // **나가는 길마다 한 줄 남긴다** — 조용히 돌아 나가면 「안 돌았다」와
      // 「돌았는데 걷을 것이 없었다」를 못 가른다.
      if (r.ok) this.logger.info(`Commit harvest — ${r.detail || '걷을 것 없음'}`);
      else this.logger.warn(`Commit harvest failed — ${r.detail}`);
    } catch (error) {
      this.logger.error('Commit harvest threw', error);
    }
  }

  /** 한 번 내보낸다. **절대 던지지 않는다** — 여기서 터지면 재예약이 끊긴다. */
  private async runOffsitePush(why: string): Promise<void> {
    try {
      const r = await offsitePush();
      if (r.ok) {
        this.logger.info(`Offsite push (${why}) — ${r.detail || '나갈 것 없음'}`);
      } else {
        this.logger.warn(`Offsite push (${why}) failed — ${r.detail}`);
      }
    } catch (error) {
      this.logger.error(`Offsite push (${why}) threw`, error);
    }
  }

  /**
   * 메일에서 업무 후보를 뽑아 **비서에게 넘긴다** (2026-08-18 사용자 결정).
   *
   * **여기서 판단하지 않는다.** 등록할지·어느 업무에 붙일지·버릴지는 비서 세션이
   * 정하고 사람이 슬랙에서 컨펌한다 — 판이 보내는 「메모」와 같은 입구로 넣어
   * 규칙(임의 등록 금지 · 원문 캡처 · 되묻기)이 그대로 걸리게 한다.
   *
   * **넘긴 뒤에 표시한다.** 넘기기 전에 찍으면 세션이 넘어졌을 때 후보가 사라진다
   * — 넘기기가 실패하면 표시를 안 찍어 다음 차례에 다시 나온다.
   *
   * ⚠️ **표시는 Outlook 을 다시 읽지 않고 찍는다**(`mailMark`). 다시 읽으면 그
   * 사이 도착한 메일까지 본 것으로 찍혀 조용히 건너뛴다.
   */
  /**
   * 시각 알림. **세션을 안 띄운다** — 판단할 것이 없고 사람이 정한 시각에 정한
   * 말을 그대로 내는 자리라, 돈이 드는 길로 보낼 이유가 없다.
   */
  private startRemindPoller(): void {
    this.logger.info('Started remind poller', {
      everyMs: REMIND_POLL_MS, window: `${REMIND_FROM_HOUR}~${REMIND_TO_HOUR}시`,
    });
    this.remindTimer = every({ name: 'scheduler:remind', everyMs: REMIND_POLL_MS, run: () => this.runRemindPoll() });
  }

  /**
   * 엔진이 막혀 보류한 세션 지시(`stanley_send.py` 의 held) — 풀린 것을 보내고 한 줄씩 알린다.
   * 세션을 안 띄운다 — 정한 지시를 정한 세션에 넣기만 한다.
   */
  private startHeldPoller(): void {
    this.heldTimer = every({ name: 'scheduler:held', everyMs: HELD_POLL_MS, run: () => this.runHeldPoll() });
  }

  /** 한 차례 — 타이머와 시험이 부른다. **절대 던지지 않는다.** */
  async runHeldPoll(): Promise<number | RunFailure> {
    if (this.heldBusy) return 0;
    this.heldBusy = true;
    try {
      // 밤에 쌓은 처리 제안 알림 — 업무일 낮이면 보냄(밤과 쉬는 날에는 flushNight 가 아무것도 안 함). 넘어져도 보류 점검은 그대로
      try {
        await this.actionPipeline.flushNight();
      } catch (err) {
        this.logger.warn('밤에 쌓은 처리 제안 알림을 못 보냄', err);
      }
      const { items: done, fail, errors } = await deliverHeld();
      if (done.length && !(await isQuietPeriod())) {
        await this.sendMessage(done.map((d) => `📨 ${d.line}`).join('\n'));
      }
      if (done.length) this.logger.info(`Held — ${done.length}건 처리`);
      // 점검이 실패했거나 안쪽 일이 터졌으면 그 회차를 실패로 적는다(11/26 구조 검토 2-1 — 전에는 성공으로 남았다)
      if (fail) {
        this.logger.warn(`Held poll 실패 — ${fail}${errors?.length ? ` (${errors.join(', ')})` : ''}`);
        return { ok: false, code: fail };
      }
      return done.length;
    } catch (error) {
      this.logger.error('Held poll threw', error);
      return { ok: false, code: 'threw' };
    } finally {
      this.heldBusy = false;
    }
  }

  /**
   * 볼트 남은 변경 커밋 — 안전망. 대신 커밋이 실패했거나 차례가 중간에 죽어 커밋 없이 남은 변경을
   * `[남은 변경] 봇이 모아 커밋` 으로 담는다. codex 쓰기 차례가 도는 중 · `index.lock` 이 있으면 건너뛴다
   * (`commitVaultLeftovers` · 안 던진다).
   */
  private startVaultSweep(): void {
    this.vaultSweepTimer = every({ name: 'scheduler:vault-sweep', everyMs: VAULT_SWEEP_MS, run: () => this.runVaultSweep() });
  }

  /** 한 차례 — 타이머와 시험이 부른다. 안 던진다. */
  async runVaultSweep(): Promise<string> {
    return commitVaultLeftovers();
  }

  // 2분 점검이 보내는 네 갈래 — 함수 이름이 곧 활동 기록의 갈래 표지다. 이름을 바꾸면 `sena_notify_census.py` KINDS 도 같이
  private async remindTimed(text: string): Promise<void> { await this.sendMessage(text); }
  // 결과 DM 에는 그 알림 번호를 안 보이게 싣는다 — 스레드 답과 반응 이모지가 그 번호로 대상을 정함(2026-11-24 실장님 슬랙답)
  private async remindResultAsk(text: string, alert = ''): Promise<string | void> { return this.sendMessage(text, undefined, alertRefMetadata(alert)); }
  private async remindResultNote(text: string, alert = ''): Promise<void> { await this.sendMessage(text, undefined, alertRefMetadata(alert)); }
  // 맡기신 일 소식 한 통 — 일마다 다음 행동 단추(스위치 item_notify, 2026-12-08 실장님 결정 결과알림 「바로」). 블록이 없으면 글만
  private async remindItems(text: string, blocks?: unknown[]): Promise<void> { await this.sendMessage(text, blocks?.length ? blocks : undefined); }
  // 아침 묶음 한 통 — 08:00~08:55 에 잡아 둔 소식과 데일리 전 줄, 맡기신 일 단추(work-assistant 스위치 morning_fold, TSK-186.1)
  private async remindMorning(text: string, blocks?: unknown[]): Promise<void> { await this.sendMessage(text, blocks?.length ? blocks : undefined); }
  private async remindCredit(text: string): Promise<void> { await this.sendMessage(text); }
  private async remindRelief(text: string): Promise<void> { await this.sendMessage(text); }

  /** 한 판 돈다. **절대 던지지 않는다** — 여기서 터지면 조용히 안 울린다. */
  private async runRemindPoll(): Promise<void | RunFailure> {
    const h = new Date().getHours();
    if (h < REMIND_FROM_HOUR || h >= REMIND_TO_HOUR) return;
    // **쉬는 날과 「조용히」 기간에는 안 울린다** — 미는 것은 전부 멈춘다는 규칙을
    // 여기만 예외로 두지 않는다. 지난 알림은 **버려지지 않고** 자국이 없는 채로
    // 남아, 다음 업무일 첫 회차에 그대로 나온다.
    if (this.isNonWorkingDay().skip) return;
    if (await isQuietPeriod()) return;
    if (this.remindBusy) return;
    this.remindBusy = true;
    try {
      const { items: due, fail, errors } = await remindDue();
      // 점검이 실패했거나 안쪽 일(지시 결과, 저절로 닫기, 메모리 정리 알림)이 터졌으면 그 회차를 실패로 적는다 —
      // 받은 알림은 그대로 울린다(11/26 구조 검토 2-1 — 전에는 빈 목록으로 성공이 남았다). 모아 둔 결정 답 보내기와 메모리 정리
      // 한 회차는 2분 보류 점검(`runHeldPoll`)으로 옮겼다 — 시간 조건은 파이썬이 이 점검과 같게 지킨다(12/07 · check:polljobs)
      const failure: RunFailure | undefined = fail ? { ok: false, code: fail } : undefined;
      if (fail) this.logger.warn(`Remind poll 실패 — ${fail}${errors?.length ? ` (${errors.join(', ')})` : ''}`);
      // 세션 결정 DM 중 터미널에서 풀린 것을 닫는다(2026-11-30 열린세션DM) — 울릴 것이 없는 회차에도. 터져도 알림은 울린다
      const update = this.updateMessage;
      if (update) {
        try {
          const n = await sessionDm.sweep(sessionDmClosed, update);
          if (n) this.logger.info(`세션 결정 DM ${n}통 닫음`);
        } catch (e) {
          this.logger.warn(`세션 결정 DM 닫기 실패 — ${String(e)}`);
        }
      }
      if (!due.length) return failure;
      // **알림 하나가 거절돼도 나머지는 보낸다** (2026-12-10) — 일 소식 한 통이 슬랙에 거절(invalid_blocks)되자 그 회차가 통째로
      // 던져졌다 — 목록에서 그 뒤에 오는 알림(`tasks.py remind` 순서로 메모리 정리 알림)은 같은 회차에 못 나간다(그날은 낼 것이 없었음).
      // 실패한 것은 자국을 안 찍어 다음 회차에 다시 온다
      const sendFailed: string[] = [];
      let sent = 0;
      for (const it of due) {
        // 자국이 「그 값」이라 시각을 고치면 다시 울려야 한다 — 열쇠에 시각을 넣는다.
        const key = `${it.id}@${it.at}`;
        if (this.remindSent.has(key)) continue;
        const when = it.at.slice(11);
        // 결과 알림은 줄 그대로 — ⏰ 는 실장님이 정한 시각에 울리는 업무 알림 표지이고, 보낸 시각은 슬랙이 이미 보인다(11/10)
        const text = (it.plain ? it.title : `⏰ ${when} — ${it.title}`) + (it.next ? `\n다음 행동: ${it.next}` : '');
        try {
          // 갈래마다 다른 함수로 보낸다 — 활동 기록의 「부른곳」이 그 함수 이름이 되어 알림 계기판(`sena_notify_census.py`)이
          // 「섞임」 없이 센다(2026-11-23 실장님 결정 「알림줄이기 → 세기만」, 안 B). 보내는 글은 그대로
          if (it.id.startsWith('items:')) await this.remindItems(text, it.blocks);
          else if (it.id.startsWith('morning:')) await this.remindMorning(text, it.blocks);
          else if (it.id.startsWith('result:') && it.ask) {
            const ts = await this.remindResultAsk(text, it.alert);
            // 세션 결정 DM — 번호를 적어 두면 터미널에서 풀릴 때 닫는다. 못 적어도 DM 은 이미 나갔다
            if (ts && it.track?.length) {
              try { sessionDm.track({ rids: it.track, ts, text, at: Date.now() }); }
              catch (e) { this.logger.warn(`세션 결정 DM 번호를 못 적음 — ${String(e)}`); }
            }
          }
          else if (it.id.startsWith('result:')) await this.remindResultNote(text, it.alert);
          else if (it.id.startsWith('credit:')) await this.remindCredit(text);
          else if (it.id.startsWith('relief:')) await this.remindRelief(text);
          else await this.remindTimed(text);
        } catch (e) {
          this.logger.error(`Remind: 한 건을 못 보냄 — 다음 회차에 다시 (${it.id})`, e);
          sendFailed.push(it.id);
          continue;
        }
        sent++;
        // **보낸 뒤에 찍는다** — 먼저 찍고 보내다 실패하면 영영 안 울린다.
        this.remindSent.add(key);
        if (!await remindDone(it.id, it.at)) {
          this.logger.warn(
            `Remind: 표시를 못 찍었습니다 — 이 프로세스에서는 안 울립니다 (${it.id})`);
        }
      }
      this.logger.info(`Remind — ${sent}건 울림${sendFailed.length ? ` · ${sendFailed.length}건 못 보냄` : ''}`);
      return failure ?? (sendFailed.length ? { ok: false, code: 'threw' } : undefined);
    } catch (error) {
      this.logger.error('Remind poll threw', error);
      return { ok: false, code: 'threw' };
    } finally {
      this.remindBusy = false;
    }
  }

  private startMailPoller(): void {
    this.logger.info('Started mail poller', {
      everyMs: MAIL_POLL_MS, window: `${MAIL_POLL_FROM_HOUR}~${MAIL_POLL_TO_HOUR}시`,
    });
    this.mailPollTimer = every({ name: 'scheduler:mail', everyMs: MAIL_POLL_MS, run: () => this.runMailPoll() });
  }

  /** 한 판 돈다. **절대 던지지 않는다** — 여기서 터지면 로그가 빈 채로 조용해진다. */
  private async runMailPoll(): Promise<void | RunFailure> {
    const h = new Date().getHours();
    if (h < MAIL_POLL_FROM_HOUR || h >= MAIL_POLL_TO_HOUR) return;
    // 쉬는 날에는 읽지도 않는다 — **읽고 안 넘기면 표시가 옮겨질 위험만 남는다.**
    const nonWorking = this.isNonWorkingDay();
    if (nonWorking.skip) return;
    if (this.mailPollBusy) return;
    // **아침 묶기 창(업무일 08:00~08:55)에는 읽지 않는다**(2026-12-21 아침더줄이기 「소식만묶기」, TSK-186.1) — 메일 후보는
    // 단추가 있어 08:55 한 통에 못 싣는다. 표시를 안 옮기므로 08:55 뒤 첫 회차가 그사이 온 메일을 한 번에 읽는다
    if (h === 8 && (await morningOpen())) return;
    // **맡을 엔진이 하나도 없으면 읽지도 않는다**(2026-10-14) — 넘겨 봐야 막힐 차례를 10분마다 띄운다. 표시를 안
    // 옮기므로 풀린 뒤 첫 회차가 다시 읽는다 — 단 **거슬러 읽는 것은 이레까지**다(`mail.py` 의 `LOOKBACK_MAX`).
    // 쉬는 날까지 합쳐 이레 넘게 막히면 그 앞 메일은 후보로 안 나온다(메일함에는 남는다). 로그는 막힘마다 한 줄.
    // DM 폴백이 켜져 있으면 사다리로 본다(2026-10-15 검토) — Claude 하나가 막혀도 GPT · agy 가 넘긴 차례를 받는다.
    if (dmFallbackOn()) await codexQuota.refresh();
    // 구독 멈춤은 엔진 상태에 안 적히므로 따로 본다 — 드레인(`drainBlocked`)과 같은 기준. 안 보면 구독이 끊기고 나머지 칸도 막힌
    // 동안 10분마다 후보를 넘겼다가 막혀 버리기를 되풀이한다(2026-12-22)
    const claudeBlocked = engineState.isBlocked('claude') || !!claudeSubscriptionStop();
    const blocked = dmFallbackOn()
      ? dmLadder().every((e) => (e === 'claude' ? claudeBlocked : engineState.isBlocked(e)))
      : claudeBlocked;
    if (blocked) {
      const since = engineState.blocked('claude')?.since ?? 0;
      if (this.mailBlockedLogged !== since) {
        this.mailBlockedLogged = since;
        this.logger.info('Mail poll: 맡을 엔진이 막혀 있어 건너뜁니다 — 표시는 그대로 둡니다');
      }
      return;
    }
    this.mailPollBusy = true;
    try {
      const r = await mailCandidates(1);
      if (!r.ok) {
        // **실패를 삼키지 않는다.** 후보가 없어서 조용한 것과 못 읽어서 조용한
        // 것이 받는 쪽에서 똑같아 보인다 — 사람에게는 안 알리되(10분마다라
        // 소음이 된다) 로그에는 남긴다.
        this.logger.warn(`Mail poll failed — ${r.detail}`);
        return { ok: false, code: 'mail-read' };
      }
      if (!r.threads.length) return;
      if (!this.askFromBoard) {
        this.logger.warn('Mail poll: 비서에게 넘길 길이 없습니다 — 표시를 안 찍고 둡니다');
        return;
      }
      // `[메일]` 은 판이 쓰는 `[진행판]` 과 같은 자리의 표식이다 — 비서 쪽 트리거
      // 표가 이 글자를 보고 무슨 절차를 밟을지 고른다. 이름이 아니라 행선지다.
      // **사람에게는 한 줄만 보인다.** 본문은 세션이 읽을 것이라 통계·머리표·지시가
      // 들어 있고, 그것을 그대로 채널에 붙이면 같은 내용이 두 번 뜬다(2026-08-19
      // 사용자 지적). 세 번째 인자가 빈 문자열이면 머리 줄만 남는다.
      // **한 통으로**(2026-11-09 실장 결정 V2) — 머리 줄과 답을 끝에 한 메시지로(`single`).
      const out = await this.askFromBoard(
        `[메일] 후보 ${r.threads.length}건\n${r.text}`,
        r.lead || `📬 새 메일 ${r.threads.length}건`, '', { single: true, noWeb: true, mailRoute: true });
      // **막혀 끝났으면 표시를 안 옮긴다**(2026-10-14) — 풀린 뒤 첫 회차가 같은 메일을 그때의 목록으로
      // 다시 읽는다. 그러면 이번 차례의 캡처는 **버린다** — 남겨 두면 회복 때 드레인이 옛 목록을 한 번
      // 더 넘겨 같은 후보가 두 번 나간다. 쓰기가 돈 뒤 막힌 것(일하다 끊김)은 표시를 옮기고 캡처가
      // 이어 가게 둔다 — 다시 읽으면 이미 한 쓰기를 또 한다.
      // **다른 엔진이 답하고 「Claude·GPT 몫」을 남긴 것도 표시를 옮긴다**(agy 칸 · 2026-10-15) — 그 캡처가 남은 몫을
      // 들고 회복 때 다시 돈다. 안 옮기면 10분 뒤 같은 후보를 또 넘겨 같은 답이 거듭 나간다.
      if (out && mailReadsAgain(out)) {
        if (out.captureId) await dropCapture(out.captureId, '메일 후보 — 회복 뒤 다음 회차가 다시 읽음');
        this.logger.warn('Mail poll: 막혀 끝나 표시를 안 옮깁니다 — 회복 뒤 다시 읽습니다');
        return;
      }
      // **표시가 안 찍히면 큰 소리로 남긴다.** 결과를 버리면 넘기기는 되는데
      // 표시만 안 되는 상태가 조용히 이어져 **같은 후보가 10분마다 다시 나간다**
      // (2026-08-18 실측: 같은 스레드 셋 · 다음 날 아침 둘 · 세션 다섯 번).
      // 사람에게는 안 알린다 — 10분마다라 알림 자체가 소음이 된다.
      if (r.newest && !(await mailMark(r.newest))) {
        this.logger.warn(`Mail poll: 표시를 못 찍었습니다 — 같은 후보가 또 나옵니다 (${r.newest})`);
      }
      this.logger.info(`Mail poll — ${r.threads.length}건 비서에게 넘김`);
    } catch (error) {
      this.logger.error('Mail poll threw', error);
    } finally {
      this.mailPollBusy = false;
    }
  }


  /**
   * 노션에서 **직접** 고친 것을 따라잡는다 — 3분마다.
   *
   * 수정은 판과 스탠리에서 한다는 것이 규율이지만 노션은 막을 수 없다.
   * 막는 대신 따라잡는다: 안 따라잡으면 화면이 최대 8시간 낡고, **낡은 화면은
   * 조용히 틀린다**(사람은 최신인 줄 알고 본다).
   *
   * 바뀐 게 없으면 `tasks.py` 가 1행 질의만 하고 끝낸다 — 그래서 3분이 싸다.
   * 판정·갱신·배포 순서는 전부 파이썬에 있다(봇에 복제하지 않는다).
   *
   * **「조용히」와 무관하다.** 화면을 최신으로 두는 것은 미는 알림이 아니라서,
   * 출장 중에도 열어 보면 최신이어야 한다.
   */
  private async startNotionWatch(): Promise<void> {
    // **정본이 볼트면 감시할 것이 없다.** 이 장치는 「노션은 막을 수 없다」 하나
    // 때문에 있었고, 쓰는 주체가 하나가 된 뒤로는 하루 480회를 헛돈다.
    const store = await currentStore();
    if (store === 'vault') {
      this.logger.info('Notion watch skipped — 정본이 볼트라 밖에서 고칠 곳이 없다');
      return;
    }
    this.logger.info('Started Notion watch', { everyMs: NOTION_WATCH_MS });
    this.notionWatchTimer = every({ name: 'scheduler:notion-watch', everyMs: NOTION_WATCH_MS, run: async (): Promise<void | RunFailure> => {
      // 앞판이 아직 도는 중이면 건너뛴다 — 다시 그리는 데 몇 초 걸린다.
      if (this.notionWatchBusy) return;
      this.notionWatchBusy = true;
      try {
        const redrew = await refreshBoardIfChanged();
        if (redrew) {
          this.logger.info('Notion changed outside the board — 판을 다시 올렸습니다');
        }
        if (this.notionWatchFailures) {
          this.logger.info(`Notion watch recovered (${this.notionWatchFailures}회 실패 뒤)`);
          this.notionWatchFailures = 0;
        }
      } catch (error) {
        // **이유를 메시지에 넣는다.** 로거가 Error 를 `{}` 로 찍어서, 따로 넣지
        // 않으면 이유 없는 경고만 쌓인다(2026-08-07 에 그렇게 9분을 날렸다).
        this.notionWatchFailures += 1;
        if (this.notionWatchFailures === 1 || this.notionWatchFailures % 20 === 0) {
          const why = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Notion watch failed (${this.notionWatchFailures}회째): ${why}`);
        }
        return { ok: false, code: 'notion-watch' };
      } finally {
        this.notionWatchBusy = false;
      }
    } });
  }

  /**
   * 판에서 누른 것을 가져와 반영한다 — `BOARD_QUEUE_POLL_MS` 마다.
   *
   * **폴링 간격이 곧 무르는 창이다.** 가져가기 전이면 화면에서 뺄 수 있고, 가져간
   * 뒤에는 못 무른다(그때는 이미 노션에 쓰고 있을 수 있다). 확인 대화상자를 안
   * 두는 이유가 이것이다 — 폰에서 한 번 더 누르게 만들면 안 쓰게 된다.
   *
   * **반영한 것은 DM 한 줄로 알린다.** 큐는 눈에 안 보여서, 알리지 않으면 눌렀는데
   * 됐는지를 판이 다시 그려질 때까지 알 수 없다. 알리는 것이라 봇의 수신 관문은
   * 건드리지 않는다.
   *
   * 실패는 여기서 시끄럽게 하지 않는다 — 30초마다 도는 자리라 네트워크가 한 번
   * 튈 때마다 DM 이 오면 무시하는 습관이 든다. 반영이 밀리는 것은 `brief` 의 ⛔ 가
   * 잡는다(폴러 밖에 있어야 폴러가 죽어도 보인다).
   */
  /**
   * 판 맨 위 한 줄 — 업무일 07~19시 **정각마다**.
   *
   * **돈이 드는 유일한 폴러다.** 그래서 안 돌아도 되는 경우를 전부 앞에서 끊는다:
   * 창 밖 · 주말·공휴일 · 「조용히」 기간 · 앞판이 아직 도는 중. 판단이 안 서면
   * (`isQuietPeriod` 가 못 읽으면) **도는 쪽**으로 답한다 — 조용해지는 쪽으로
   * 틀리면 무언가 깨졌을 때 그게 정상으로 보인다.
   *
   * 실패는 조용히 넘긴다. 판에 안 뜨는 것이 곧 신호이고(낡으면 흐려진다),
   * 시각마다 오는 실패 쪽지는 곧 무시된다.
   */
  private scheduleFocus(): void {
    const next = new Date();
    next.setHours(next.getHours() + 1, 0, 5, 0);   // 정각 + 5초
    const waitMs = next.getTime() - Date.now();
    this.logger.info('Scheduled board focus', { nextFire: next.toISOString() });

    const timer: Task = once({ name: 'scheduler:focus', run: async () => {
      const hour = new Date().getHours();
      const nonWorking = this.isNonWorkingDay();
      try {
        if (this.focusBusy) {
          this.logger.info('Skipping board focus (앞판이 아직 돕니다)');
        } else if (hour < FOCUS_FROM_HOUR || hour > FOCUS_TO_HOUR
                   || (hour - FOCUS_FROM_HOUR) % FOCUS_EVERY_HOURS !== 0) {
          // 로그도 안 남긴다 — 하루 열일곱 번 「이 시각 아님」이 쌓이면 로그만 흐려진다
        } else if (nonWorking.skip) {
          this.logger.info(`Skipping board focus (${nonWorking.reason})`);
        } else if (await isQuietPeriod()) {
          this.logger.info('Skipping board focus (조용히 기간)');
        } else if (await sessionFocusWithin(FOCUS_EVERY_HOURS)) {
          // 아침 브리핑에서 사람과 같이 정한 줄이 아직 이 차례 안에 있다. 데이터만
          // 보는 이쪽이 그것을 덮으면 대화에서 정한 순서가 사라진다.
          this.logger.info('Skipping board focus (사람이 적은 줄이 아직 이 차례 안)');
        } else {
          this.focusBusy = true;
          await this.runFocus();
        }
      } catch (error) {
        this.logger.warn('Board focus failed', {
          why: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.focusBusy = false;
        if (this.focusTimer === timer) this.scheduleFocus();
      }
    }, ms: waitMs });
    this.focusTimer = timer;
  }

  private async runFocus(): Promise<void> {
    const promptPath = path.join(this.promptsDir, 'focus.md');
    if (!fs.existsSync(promptPath)) {
      this.logger.warn(`Focus prompt not found: ${promptPath}`);
      return;
    }
    // ⚠️ **업무 비서 쪽에서 돈다.** 스케줄러의 기본 작업 디렉터리는 프롬프트가
    // 사는 곳이라, 그대로 두면 `bin/tasks.py` 가 없어 매시간 조용히 실패한다.
    const root = workAssistantRoot();
    if (!root) return;
    const result = await this.spawnOrFallback('지금 집중할 것',fs.readFileSync(promptPath, 'utf-8'), {
      workingDirectory: root,
      model: FOCUS_MODEL,
      effort: FOCUS_EFFORT,
      permissionMode: 'default',
      // 이 세션이 하는 일은 **읽고 한 줄 쓰기**뿐이다. 도구를 넓히면 매시간 도는
      // 자리에서 무엇이든 할 수 있게 된다.
      //
      // `tools` 와 `allowedTools` 는 다른 것이다 — 앞은 **모델에게 보이는 목록**,
      // 뒤는 물어보지 않고 허용하는 목록. 뒤만 좁히면 나머지 도구의 설명이 그대로
      // 문맥에 실려 매번 돈이 된다(첫 실측 $0.93/회 · 캐시 쓰기 7.7만 토큰).
      tools: ['Bash', 'Read'],
      allowedTools: ['Bash', 'Read'],
      // **규칙 파일을 안 읽는다.** 이 세션은 프롬프트 하나로 끝나고 그 프롬프트가
      // 곧 규칙인데, 설정을 읽는 순간 두 CLAUDE.md(6.8만 자)가 따라 들어온다 —
      // 첫 실측 $0.93/회의 대부분이 그것이었다. 대신 허용 규칙이 없어지므로
      // 파이썬 호출만 여기서 직접 열어 준다(그 밖은 조용히 거부된다).
      settingSources: [],
      settings: { permissions: { allow: ['Bash(python:*)', 'Read'] } },
      appendSystemPrompt: withSena(
        'tasks.py 의 json·focus 두 서브커맨드만 쓴다. 그 외 쓰기·발신 금지.'),
      env: { ASSISTANT_MODE: 'focus', CLAUDE_SCHEDULED: '1' },
      skipMcp: true,
      noSessionPersistence: true,
      maxDurationMs: 3 * 60_000,
      // codex 뒤에 agy 두 칸(6단계) — 한 줄만 받고 `tasks.py focus` 는 봇이 돌린다.
      agyRung: 'focus',
    });
    this.recordSessionCost('focus', result);
    this.logger.info('Board focus updated', {
      costUsd: result.costUsd?.toFixed(4),
      text: result.text?.substring(0, 200),
    });
  }

  /**
   * **밖에서 온 문의를 DM 한 줄로 보여 준다.**
   *
   * 여기서 하는 일은 보여 주는 것 하나다. 이 글은 밖에서 온 사람이 썼다 —
   * `quick`·`ask` 로 넘기면 남이 내 업무를 고치고 내 돈으로 모델을 부른다.
   * 담기는 칸부터 판 큐와 다르고, 여기서도 해석하지 않는다.
   *
   * 글자를 그대로 붙이지 않는다. 밖에서 온 글이라 슬랙 문법이 섞여 있으면 화면이
   * 엉킨다 — 코드 블록에 넣어 글자 그대로 보인다. 코드 블록을 닫는 글자가 본문에
   * 들어 있으면 그것만 비슷한 모양으로 바꾼다.
   *
   * **참을 내야 큐에서 지워진다** — 슬랙이 한 번 튀면 다음 판에 다시 온다.
   */
  private tellContact = async (c: ContactItem): Promise<boolean> => {
    const who = [c.name, c.org].filter(Boolean).join(' · ') || '이름 안 적음';
    // 워커가 메일 모양을 이미 봤으므로 빈 값은 여기 못 온다. 그래도 옛 문의가
    // 큐에 남아 있을 수 있어 없는 경우를 지운 값으로 두지 않는다.
    const how = c.reply || '메일 안 적음 (옛 문의)';
    const body = c.text.split('```').join('ˋˋˋ');
    try {
      await this.sendMessage(
        `✉️ 문의 온 것 — ${who}` + '\n' + `메일: ${how}` + '\n' + '\n'
        + '```' + '\n' + body + '\n' + '```',
      );
      return true;
    } catch (error) {
      this.logger.warn('문의를 슬랙에 못 적었습니다', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  private startBoardQueuePoller(): void {
    if (!boardQueueEnabled()) {
      this.logger.info('Board queue poller off (주소나 열쇠 없음)');
      return;
    }
    this.logger.info('Started board queue poller', {
      everyMs: BOARD_QUEUE_POLL_MS,
      nightMs: BOARD_QUEUE_NIGHT_MS,
      awake: `${BOARD_QUEUE_AWAKE_FROM}~${BOARD_QUEUE_AWAKE_TO}시`,
      dailyCalls: boardQueueDailyCalls(),
      push: process.env.BOARD_PUSH === 'off' ? 'off' : 'on',
    });
    this.boardQueueTimer = every({ name: 'scheduler:board-queue', everyMs: BOARD_QUEUE_POLL_MS, run: () => this.tickBoardQueue(false) });
    // **알림이 오면 주기를 안 기다리고 바로 돈다** (2026-10-01). 끄는 문은 `BOARD_PUSH=off`
    // 하나 — 끄면 위 타이머가 예전 주기(낮 2초 · 밤 30초)로 그대로 돈다.
    if (process.env.BOARD_PUSH !== 'off') {
      this.boardPush?.stop();
      this.boardPush = new BoardPush({
        target: () => boardPushTarget(),
        authBroken: () => boardPushAuthBroken(),
        onNew: () => { void this.tickBoardQueue(true); },
        // 끊김마다 한 줄 — 하루 활동 요약이 세고, 「경고 없이 끊김」 관찰(10/09)의 재료가 된다.
        onDrop: (d) => recordEvent('push-drop', { ...d }),
      });
      this.boardPush.start();
    }
  }

  /**
   * 서랍(세나 대화)에서 온 말 하나(2026-11-03 A1) — 세나 세션에 넘기고 마지막 글을 그 서랍 차례에 쓴다.
   * **슬랙에는 아무것도 안 남긴다**(2026-11-04 실장님 「필요한 경우에만」 · `askFromBoard` 의 `drawer`). 못 넘기면 서랍
   * 차례에 오류를 쓰고 던진다 — 드레인이 원문을 DM 으로 돌려준다. 서랍 차례가 끊겨(서버 재시작) 답을 쓸 곳이 없으면
   * 그때만 답을 DM 에 남긴다 — 안 남기면 그 답은 어디에도 없다.
   */
  private async askFromDrawer(item: QueueItem): Promise<void> {
    if (!this.askFromBoard || !item.reply) throw new Error('세나 세션에 넘길 길이 없습니다');
    const preview = item.text.replace(/\s+/g, ' ').slice(0, 60);
    // 차례 번호를 앞에 붙인다(2026-11-03) — 세나 세션이 표, 막대, 업무 카드가 든 답을 그 차례에 직접 쓴다
    // (`sena_drawer.py reply`, work-assistant `prompts/drawer-answer.md`). 세션이 썼으면 아래 `finishDrawerTurn` 은
    // 차례가 이미 끝나 비켜 가고, 못 썼으면 세션의 마지막 글을 옮긴다.
    const marked = /^[0-9a-f]{32}$/.test(item.reply.tid) ? `[서랍 차례 ${item.reply.tid}]\n${item.text}` : item.text;
    // 캡처를 여기서 남긴다(2026-11-04) — 차례가 끝난 뒤 열려 있으면 닫으려면 id 를 알아야 한다(`closeDrawerCapture`)
    const capture = captureToInbox(marked, 'slack');
    let last = '', ok = true, cut = false;
    try {
      const out = await this.askFromBoard(marked, `🗂 서랍에서 · ${preview}`, '', { drawer: true, captureId: capture?.id });
      last = (out && out.lastText) || '';
      ok = !out || out.outcome === 'ok';
      cut = out?.outcome === 'cut';
    } catch (err) {
      await finishDrawerTurn(item.reply.tid, { error: '세나 세션 넘기기 실패 — 잠시 뒤 다시 보냄' });
      throw err;
    }
    // **빈 답은 오류로 쓴다**(2026-11-19) — 빈 답을 쓰면 서랍은 빈 말풍선을 그린다(오류 칸이 아니라). 세나 세션이 오류로
    // 끝나 글이 없을 때다. 세나가 `sena_drawer.py reply` 로 이미 썼으면 이 쓰기는 비켜 간다(차례가 이미 끝남). 문구는
    // 서랍이 오류 칸에 쓰는 기본 문구 그대로
    // 슬랙에 새로 하신 말씀이 끊은 차례는 오류가 아니다 — 그 말씀의 답이 슬랙 DM 에서 함께 나간다(2026-12-23)
    if (cut) last = '슬랙에 새 말씀을 주셔서, 이 답은 슬랙 DM에서 함께 드려요';
    const r = last.trim()
      ? await finishDrawerTurn(item.reply.tid, { answer: last })
      : await finishDrawerTurn(item.reply.tid, { error: '답을 받지 못했어요' });
    if (r !== 'gone') {
      // **Claude 가 막힌 차례는 캡처를 닫지 않는다**(2026-11-06) — 대체 엔진이 다 했으면 그쪽이 이미 닫았고, 못 해 「Claude·GPT
      // 몫」으로 모아 둔 차례(보류 v2)를 여기서 닫으면 풀린 뒤 다시 돌 것이 사라진다(11/06 10:32 「agy 세션작업 현황」이 그랬다)
      if (capture?.id && ok) await closeDrawerCapture(capture.id);
      return;
    }
    this.logger.info(`서랍 차례가 끊겨 있음 — 답을 DM 에 남김 (${item.id})`);
    const body = last.replace(/^\s*\[(조용히|슬랙)\]\s*/, '').trim();
    await this.sendMessage(`🗂 서랍 차례가 끊겨 답을 여기 남겨요 · ${preview}${body ? `\n${body}` : ''}`).catch(() => {});
  }

  /**
   * 큐를 한 번 비운다. `force` 는 알림이 깨운 것 — 주기 판정을 건너뛴다.
   *
   * **한 판이 도는 동안 온 알림은 버리지 않는다** — 끝난 뒤 한 번 더 돈다. 안 그러면
   * 세션 하나(20초)가 도는 사이에 누른 버튼이 안전망 주기(60초)까지 기다린다.
   */
  private async tickBoardQueue(force: boolean): Promise<void | RunFailure> {
    if (this.boardQueueBusy) {
      if (force) this.boardQueueAgain = true;
      return;
    }
    // 밤에는 건너뛴다 — 워커 무료 한도가 이 폴러 하나로 43%를 쓰고 있었다.
    // 알림 연결이 정상이면 낮에도 60초 — 그때 이 주기는 안전망일 뿐이다.
    const now = Date.now();
    if (!force && now - this.boardQueueLast
        < boardQueueGapMs(new Date(now), this.boardPush?.healthy(now) ?? false)) return;
    this.boardQueueLast = now;
    this.boardQueueBusy = true;
    let failed = false;
    try {
      // 판 큐는 차례 결과를 안 본다(막힌 것은 캡처가 들고 드레인이 다시 돌린다) — 결과는 버리고 넘긴다.
      const ask = this.askFromBoard;
      const r = await drain(quickUpdate, ask ? async (text: string) => { await ask(text); } : null, undefined,
        noteUpdate, stageUpdate, this.narrowFromBoard, this.tellContact,
        ask ? (item) => this.askFromDrawer(item) : null);
      if (this.boardQueueFailures) {
        this.logger.info(`Board queue recovered (${this.boardQueueFailures}회 실패 뒤)`);
        this.boardQueueFailures = 0;
      }
      if (r.duplicates) {
        this.logger.info(`이미 반영한 것 ${r.duplicates}건을 지웠습니다`);
      }
      // **버튼으로 누른 것은 조용히 반영한다** (2026-08-19 사용자 결정).
      // 판에서 누른 사람은 판을 보고 있고 그 화면이 몇 초 뒤에 바뀐다 — 같은
      // 사실을 슬랙에 한 번 더 적으면 알림만 늘고 새로 아는 것이 없다. 버튼이
      // 만든 문자열은 화면이 지은 것이라 **해석이 끼어들 자리도 없다.**
      //
      // ⚠️ **말은 실패할 때만 한다** — 아래 `dropped`·`lost` 알림은 그대로다.
      // 조용한 것이 「됐다」는 뜻이 되려면 안 된 것은 반드시 말해야 한다.
      //
      // **경고만 골라 남긴다** — ✅ 줄은 판이 보여 주지만 「3회 연기」 같은 경고는
      // 판 어디에도 안 뜬다. 통째로 삼키면 일부러 만든 신호가 조용히 사라진다.
      for (const { output } of r.applied) {
        const tell = boardOutputToTell(output);
        if (tell) await this.sendMessage(tell).catch(() => { });
      }
      if (r.applied.length) {
        this.logger.info(`판에서 누른 것 ${r.applied.length}건 반영`);
      }
      if (r.contacts.length) {
        this.logger.info(`문의 ${r.contacts.length}건 전달`);
      }
      for (const item of r.dropped) {
        // **원인을 좁혀 말하지 않는다.** rc 2 는 「업무를 못 찾음」과 「형식이
        // 안 맞음」을 함께 뜻하는데, 봇이 둘을 가르려면 판정을 복제해야 한다.
        // 대신 **다음에 무엇을 할지**를 준다 — 받는 쪽에 필요한 것은 그것이다.
        // 로직 알림이라 말투 없이 개조식(11/10 실장님) — 무엇, 까닭, 할 일
        await this.sendMessage(
          `⚠️ 판 누름 반영 못 함 — ${item.label || item.text}\n` +
          '· 까닭: 업무를 못 찾았거나 형식이 안 맞음\n' +
          `· 누른 것: 취소됨 — ${boardLabel()} 새로고침 뒤 다시 누르거나 카드 편집창에서 고침`,
        ).catch(() => { });
      }
      for (const item of r.lost) {
        // **원문을 그대로 돌려준다.** 한 번만 시도하는 대가라, 여기서 안 돌려주면
        // 사람이 쓴 글이 조용히 사라진다. 붙여넣기만 하면 다시 갈 수 있게 둔다.
        await this.sendMessage(
          `⚠️ ${boardLabel()} 에서 보낸 말 못 넘김 — 원문은 아래, 다시 보내려면 이 방에 붙여넣기\n\n` + item.text,
        ).catch(() => { });
      }
    } catch (error) {
      // **이유를 본문에 넣는다.** Error 객체를 그대로 넘기면 로거가
      // `JSON.stringify` 로 `{}` 를 찍어, 실패는 보이는데 왜인지가 안 남는다 —
      // 2026-08-07 에 워커를 올리기 전 9분 동안 이유 없는 경고만 쌓였다.
      //
      // **매번 찍지 않는다.** 30초마다 도는 자리라 하루 못 고치면 로그가 같은
      // 줄로 덮인다. 처음과 10분마다만 남긴다.
      this.boardQueueFailures += 1;
      failed = true;
      if (this.boardQueueFailures === 1 || this.boardQueueFailures % 20 === 0) {
        const why = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Board queue drain failed (${this.boardQueueFailures}회째): ${why}`);
      }
    } finally {
      this.boardQueueBusy = false;
    }
    if (this.boardQueueAgain) {
      this.boardQueueAgain = false;
      void this.tickBoardQueue(true);
    }
    return failed ? { ok: false, code: 'board-queue' } : undefined;
  }

  // --- Briefing ---

  /** Schedule next briefing on next working day. */
  private scheduleBriefing(): void {
    if (!this.config) return;
    const nextFire = this.getNextWorkingDay(this.config.briefing.time);
    const msUntil = nextFire.getTime() - Date.now();

    this.logger.info('Scheduled briefing', {
      time: this.config.briefing.time,
      nextFire: nextFire.toISOString(),
    });

    const timer: Task = once({ name: 'scheduler:briefing', run: async () => {
      // Double-check working day at fire time
      const nonWorking = this.isNonWorkingDay();
      if (nonWorking.skip) {
        this.logger.info(`Skipping briefing (${nonWorking.reason})`);
        if (this.briefingTimer === timer) this.scheduleBriefing();
        return;
      }

      this.briefingBusy = true;
      try {
        const result = await this.executeBriefing();
        this.recordSessionCost('briefing', result);

        // **브리핑 본문을 정규식으로 훑지 않는다.** 브리핑은 그날의 보고서를 읽어
        // 요약하는데, 그 보고서 주제가 「사용량·한도·실패」다. 본문만 보고 판정하면
        // 「429가 적힌 보고서를 요약한 브리핑」이 통째로 삼켜지고 사용자는 그날
        // 브리핑 대신 「rate limit 도달」 한 줄만 받는다. 판정은 구조화 신호로 한다.
        const sent = await this.deliverBriefing(result, 'scheduled');
        if (sent === 'limited') {
          this.logger.warn('Briefing hit rate limit');
          await this.sendMessage(BRIEFING_LIMIT_NOTICE).catch(() => {});
        } else if (sent === 'failed') {
          this.logger.error('Briefing failed', { subtype: result.subtype, servedBy: result.servedBy });
          await this.sendMessage('❌ 아침 브리핑을 못 만들었어요. 봇 로그를 볼게요.').catch(() => {});
        } else {
          await this.postNasQueue();
        }
      } catch (error) {
        const msg = (error as Error).message || '';
        if (isRateLimitText(msg)) {
          this.logger.warn('Briefing hit rate limit');
          await this.sendMessage(BRIEFING_LIMIT_NOTICE).catch(() => {});
        } else {
          this.logger.error('Briefing failed', error);
          await this.sendMessage('❌ 아침 브리핑을 못 만들었어요. 봇 로그를 볼게요.').catch(() => {});
        }
      } finally {
        this.briefingBusy = false;
      }

      // **처리 제안 요약은 브리핑 결과와 무관하게 붙인다** — 요약은 세션이 아니라 report-log 를 읽어
      // 만든다. 성공 갈래 안에 있던 동안 브리핑 세션이 한도 · 실패로 끝난 날은 🗂 도 안 나갔다
      // (2026-10-07 검토 K7 · `check:actions` ⑥).
      await this.postMorningProposals();

      // Reschedule for next working day
      if (this.briefingTimer === timer) this.scheduleBriefing();
    }, ms: msUntil });
    this.briefingTimer = timer;
  }

  /** If briefing was missed today (e.g. bot restarted after briefing time), run it now. */
  private async catchUpBriefingIfNeeded(): Promise<void> {
    if (!this.config?.briefing.enabled) return;
    if (this.isNonWorkingDay().skip) return;

    // 오늘 올렸나 — 「돌았나」(비용 원장)가 아니라 「올렸나」(자국)로 본다. 원장으로 보면 돌다 한도에
    // 막힌 회차도 「돌았다」라 그날 브리핑이 영영 안 나갔다.
    if (this.briefingDeliveredToday()) return;

    // Check if briefing time has passed
    if (!this.pastBriefingTime()) return;
    if (this.briefingBusy) return;

    this.logger.info('Catch-up briefing: missed today, running now');
    this.briefingBusy = true;
    try {
      const result = await this.executeBriefing();
      this.recordSessionCost('briefing', result);
      // 한도 · 실패 글을 브리핑인 양 올리지 않는다 — 전에는 막힌 회차의 오류 글이 그대로 나갔다.
      const sent = await this.deliverBriefing(result, 'catch-up');
      if (sent === 'limited') {
        await this.sendMessage(BRIEFING_CATCHUP_LIMIT_NOTICE).catch(() => {});
      } else if (sent === 'failed') {
        this.logger.error('Catch-up briefing failed', { subtype: result.subtype, servedBy: result.servedBy });
      }
    } catch (error) {
      const msg = (error as Error).message || '';
      if (isRateLimitText(msg)) {
        await this.sendMessage(BRIEFING_CATCHUP_LIMIT_NOTICE).catch(() => {});
      } else {
        this.logger.error('Catch-up briefing failed', error);
      }
    } finally {
      this.briefingBusy = false;
    }
    // 예약 브리핑과 같은 까닭으로 브리핑 결과와 무관하게 붙인다.
    await this.postMorningProposals();
  }

  /** 오늘(한국 날짜) 브리핑 시각이 지났나. */
  private pastBriefingTime(now: Date = new Date()): boolean {
    if (!this.config) return false;
    const [h, m] = this.config.briefing.time.split(':').map(Number);
    const nowKST = new Date(now.getTime() + 9 * 3600_000);
    return nowKST.getUTCHours() > h || (nowKST.getUTCHours() === h && nowKST.getUTCMinutes() >= m);
  }

  /**
   * 브리핑 결과를 올린다 — **올렸을 때만** 그날 자국을 찍는다. 한도 · 실패로 끝난 결과는 안 올리고
   * 갈래만 돌려준다(부르는 쪽이 한 줄 안내를 정한다). 자기 예산 상한(`error_max_budget_usd`)은 있는
   * 만큼 올린다(`rate-limit-utils.ts` 「브리핑은 있는 만큼 전달」).
   */
  private async deliverBriefing(
    result: SessionResult, how: 'scheduled' | 'catch-up' | 'recovery',
  ): Promise<'posted' | 'limited' | 'failed'> {
    const got = briefingOutcome(result);
    if (got !== 'ok') return got;
    // 추정 비용 줄(24시간 · 7일 · 30일 달러)은 브리핑에서 뺐다 — 구독이라 청구액이 아닌 추정 달러였다
    // (2026-11-30 실장 결정 「문구반영 — 매일까지」). 숫자는 `-cost` 로 본다
    // 08시 한 통(12/02 실장님 결정 아침한통 「한통」, 스위치 dm_one) — 묶음 불릿과 처리 제안 줄을 브리핑에 붙여 한 통으로. 꺼져
    // 있으면 묶음 불릿이 빈 글이고 예전처럼 브리핑만
    const bullets = await digestMorning();
    let extra = '';
    let mailNewest = '';
    let deskCarried = false;
    if (bullets) {
      extra = `\n\n${bullets}`;
      // 처리 제안과 메일 몫은 데스크로 보내는 길(ALERT_ROUTE_DESK)일 때만 — 꺼져 있으면 예전 요약과 카드가 따로 가므로 두 번 셈
      if (alertRouteOn()) {
        const d = reportLogAvailable() ? await this.actionPipeline.digestCount().catch(() => null) : null;
        const m = await mailQuiet();
        mailNewest = m?.newest ?? '';
        const desk = buildDeskBullets(d ? d.need : null, m ? m.threads : null, d?.site || deskOrigin() || DESK_SITE,
          { stuck: d?.stuck, queued: d?.queued });
        if (desk) extra += `\n${desk}`;
        deskCarried = true;
      }
    }
    const full = result.text + extra + this.formatErrorReport();
    // 짧은 판(스위치 short_morning) — 본문은 시급한 것만, 긴 글은 그 댓글로. 빈 글이면 예전처럼 긴 글이 본문
    const short = await shortMorning();
    if (short) {
      const ts = await this.sendMessage(short);
      try {
        await this.sendMessage(full, undefined, undefined, ts ? { threadTs: ts } : undefined);
      } catch (err) {
        // 본문은 이미 나갔다 — 던지면 실패로 쳐서 브리핑을 통째로 다시 보낸다
        this.logger.warn('짧은 아침 글의 댓글(긴 글)을 못 보냄', err);
        errorCollector.add('아침 브리핑', `자세한 아침 보고를 댓글로 못 보냄 — ${(err as Error).message}`);
      }
    } else {
      await this.sendMessage(full);
    }
    // 보낸 뒤에만 확정한다 — 못 보내면 묶음이 그날 다시 낸다
    if (bullets && !(await digestMorningAck())) {
      this.logger.warn('08시 한 통 — 묶음 확정을 못 적음 · 브리핑 자국이 찍히면 묶음은 다시 안 보냄');
    }
    if (deskCarried) this.deskLineDay = kstDate(new Date());
    if (mailNewest && !(await mailQuietMark(mailNewest))) {
      this.logger.warn(`08시 한 통 — 메일 처리 표시를 못 옮김 · 다음 한 줄이 또 셈 (${mailNewest})`);
    }
    this.markBriefingDelivered(how, result.servedBy, result.calendarOwed);
    return 'posted';
  }

  /** NAS 이동 컨펌 큐 — 항목별 결정 버튼 (inbox auto-classify company 분류분). 브리핑을 올린 뒤에. */
  private async postNasQueue(): Promise<void> {
    try {
      const nasBlocks = await buildNasQueueBlocks(await listNasQueue());
      if (nasBlocks) {
        await this.sendMessage('📦 NAS 로 옮길 파일 확인', nasBlocks).catch(() => {});
      }
    } catch (err) {
      this.logger.warn('NAS confirm queue check failed', err);
    }
  }

  /**
   * 오늘 브리핑을 올렸다고 적는다 — 수동 `-briefing` 은 대화 처리기가 올린 뒤 부른다.
   * 실패해도 던지지 않는다(못 적으면 놓친 브리핑이 한 번 더 돌 뿐이다). `calendarOwed` 면 못 실은 일정을 빚으로
   * 적고 달력이 돌아오기를 기다린다.
   */
  markBriefingDelivered(how: string, via?: string, calendarOwed?: boolean): void {
    const body = JSON.stringify({ date: kstDate(new Date()), at: new Date().toISOString(), how, via: via ?? null,
      ...(calendarOwed ? { calendar: 'owed' } : {}) });
    try {
      fs.writeFileSync(briefingMarkFile(), body, 'utf-8');
    } catch (err) {
      this.logger.warn('브리핑 자국을 못 적었습니다', err);
    }
    this.armCalendarFollowUp();
  }

  /** 오늘 브리핑에 못 실은 일정이 있으면 그 자국, 없으면 null. */
  private owedCalendarMark(): Record<string, unknown> | null {
    try {
      const mark = JSON.parse(fs.readFileSync(briefingMarkFile(), 'utf-8'));
      return mark?.calendar === 'owed' && mark.date === kstDate(new Date()) ? mark : null;
    } catch {
      return null;
    }
  }

  /** 빚이 있으면 타이머를 걸고 없으면 걷는다 — 브리핑을 올린 뒤, 기동과 설정 다시 읽기(`scheduleAll`) 때 부른다. */
  private armCalendarFollowUp(): void {
    if (!this.owedCalendarMark()) {
      this.owedCalendarTimer?.stop('stop');
      this.owedCalendarTimer = null;
    } else if (!this.owedCalendarTimer) {
      this.owedCalendarTimer = every({
        name: 'scheduler:briefing-calendar',
        everyMs: OWED_CALENDAR_MS,
        run: () => this.sendOwedCalendar().catch(caught((err) => this.logger.error('못 보낸 일정 보내기 실패', err))),
      });
    }
  }

  /**
   * 달력이 돌아왔으면 오늘 일정만 한 통 보내고 빚을 지운다. 아직이면 조용히 다음 차례로, 날이 바뀌면 그만둔다.
   * 빚을 **먼저** 지우고 보내다 실패하면 되돌린다 — 보낸 뒤에 지우면, 지우기가 실패한 날 2분마다 같은 글이 나간다.
   */
  async sendOwedCalendar(now: Date = new Date()): Promise<void> {
    if (this.owedCalendarBusy) return;
    this.owedCalendarBusy = true;
    try {
      const mark = this.owedCalendarMark();
      if (mark) {
        const cache = await this.calendarPoller?.today();
        if (!cache || cache.missing?.length) return;
        const { items, ended } = this.owedItems(cache, now);
        const { calendar: _owed, ...paid } = mark;
        fs.writeFileSync(briefingMarkFile(), JSON.stringify(paid), 'utf-8');
        try {
          await this.sendMessage(owedCalendarText(items, ended));
        } catch (err) {
          fs.writeFileSync(briefingMarkFile(), JSON.stringify(mark), 'utf-8');
          throw err;
        }
        this.logger.info('브리핑에 못 실은 일정을 보냈습니다', { count: items.length, ended });
      }
      this.armCalendarFollowUp();
    } finally {
      this.owedCalendarBusy = false;
    }
  }

  /**
   * 늦게 보낼 일정 — 「HH:MM 제목」, 종일은 「종일 제목」, 하는 중이면 끝나는 시각을 붙인다. 이미 끝난 것은 빼고 센다.
   * 어제 시작했거나 내일 끝나는 시각에는 날짜를 붙인다 — 16시에 「10:00까지」는 지난 시각으로 읽힌다.
   * 내 종일 출장이나 휴가와 겹치면 「(출장과 겹침)」이 붙는다(12/09 ic-20261209-1).
   */
  private owedItems(cache: CalendarCache, now: Date): { items: string[]; ended: number } {
    const marks = awayMarks(cache.events, awayRule(workAssistantRoot()));
    const today = kstDate(now);
    const clock = (iso: string): string => {
      const at = new Date(iso);
      const day = Number.isNaN(at.getTime()) ? today : kstDate(at);
      return `${day === today ? '' : `${day.slice(5).replace('-', '/')} `}${this.formatTimeFromISO(iso)}`;
    };
    const items: string[] = [];
    let ended = 0;
    cache.events.forEach((e, i) => {
      if (e.isAllDay) {
        items.push(`종일 ${e.title}${marks[i]}`);
      } else if (Date.parse(e.endTime) <= now.getTime()) {
        ended++;
      } else {
        const live = Date.parse(e.startTime) <= now.getTime() ? ` — 진행 중, ${clock(e.endTime)}까지` : '';
        items.push(`${clock(e.startTime)} ${e.title}${marks[i]}${live}`);
      }
    });
    return { items, ended };
  }

  /**
   * 오늘(한국 날짜) 브리핑을 올렸나.
   *
   * **자국 파일이 아직 한 번도 없으면 옛 기준(비용 원장)을 한 번 쓴다** — 이 판을 처음 띄우는 날, 이미
   * 08시 브리핑이 나간 뒤 재시작하면 자국이 없어 같은 브리핑이 또 나간다. 자국이 한 번 생기면 원장은 안 본다.
   */
  private briefingDeliveredToday(now: Date = new Date()): boolean {
    const today = kstDate(now);
    const file = briefingMarkFile();
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf-8'))?.date === today;
      } catch {
        return false;
      }
    }
    return this.costEntries.some((e) => e.type === 'briefing' && e.ok !== false
      && kstDate(new Date(e.timestamp)) === today);
  }

  /**
   * 엔진이 풀렸다 — 회복 타이머(대화 처리기의 `engineRecovery`)가 부른다. **던지지 않고 기다리지 않는다**
   * (밀린 대화 드레인을 막지 않게). 막혀서 못 한 예약 일 둘을 다시 본다.
   *   - 오늘 브리핑을 못 올렸고 업무일 · 브리핑 시각 뒤 · 정오 전이면 지금 돌린다
   *   - 때가 지난 한도 재시도 계획이 있고 Claude 가 풀렸으면 지금 돌린다
   */
  onEngineRecover(why: string): void {
    void this.recoverBriefingIfNeeded(why)
      .catch((err) => this.logger.error('회복 뒤 브리핑이 터졌습니다', err));
    void this.runDueAnalysisRetries(why)
      .catch((err) => this.logger.error('회복 뒤 한도 재시도가 터졌습니다', err));
  }

  /** 한도가 풀린 뒤 그날 못 올린 브리핑 — 실패해도 안내를 또 올리지 않는다(08시에 이미 알렸다). */
  async recoverBriefingIfNeeded(why: string, now: Date = new Date()): Promise<boolean> {
    if (!this.config?.briefing.enabled) return false;
    if (this.isNonWorkingDay(now).skip) return false;
    if (this.briefingDeliveredToday(now)) return false;
    // 브리핑 시각 전이면 예약이 한다 · 정오가 지났으면 그날 브리핑은 늦었다.
    if (!this.pastBriefingTime(now)) return false;
    const [uh, um] = BRIEFING_RECOVER_UNTIL.split(':').map(Number);
    const nowKST = new Date(now.getTime() + 9 * 3600_000);
    if (nowKST.getUTCHours() * 60 + nowKST.getUTCMinutes() >= uh * 60 + um) return false;
    if (this.briefingBusy) return false;
    this.briefingBusy = true;
    this.logger.info(`한도가 풀려 오늘 못 올린 브리핑을 돌립니다 (${why})`);
    try {
      const result = await this.executeBriefing();
      this.recordSessionCost('briefing', result);
      const sent = await this.deliverBriefing(result, 'recovery');
      if (sent !== 'posted') {
        this.logger.warn(`회복 뒤 브리핑도 못 올렸습니다 (${sent})`);
        return false;
      }
      await this.postNasQueue();
      return true;
    } finally {
      this.briefingBusy = false;
    }
  }

  /**
   * If today's spinner fresh batch is missing, generate it now.
   *
   * The daily-00:00 data-sync (which runs fresh_pool_generator) has no catch-up: if the
   * PC/bot is down at 00:00 the run is silently skipped, leaving morning sessions on the
   * baseline+categorical pool with no novelty until the noon data-sync (12:00) fills it.
   * This closes that 00:00→12:00 morning gap on bot startup. Best-effort — any failure
   * leaves the pool on its graceful baseline fallback.
   */
  private async catchUpSpinnerFreshIfNeeded(): Promise<void> {
    if (this.isNonWorkingDay().skip) return; // fresh not generated on holidays/weekends

    const spinnerDir = path.join(os.homedir(), '.claude', 'spinner-verbs');
    const todayKST = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const freshPath = path.join(spinnerDir, `daily-fresh-${todayKST}.yaml`);
    if (fs.existsSync(freshPath)) return; // 00:00 ran, or an earlier catch-up already did it

    this.logger.info('Catch-up spinner fresh: today batch missing, generating now', { freshPath });
    try {
      const gen = await this.runSpinnerScript('fresh_pool_generator.py', spinnerDir, 240_000);
      if (gen.code !== 0 || !fs.existsSync(freshPath)) {
        // fresh_pool_generator is graceful (exit 0 + no file on agy/parse failure) — leave baseline.
        this.logger.warn('Catch-up spinner fresh: generator produced no batch (graceful skip)', {
          code: gen.code,
          stderrTail: gen.stderr.trim().split('\n').slice(-3).join(' | '),
        });
        return;
      }
      await this.runSpinnerScript('build_daily_pool.py', spinnerDir, 60_000);
      this.logger.info('Catch-up spinner fresh: done');
    } catch (error) {
      this.logger.error('Catch-up spinner fresh failed', error);
    }
  }

  /** Run a spinner-verbs python script in its own dir. Mirrors nas-confirm.ts spawn pattern. */
  private runSpinnerScript(
    script: string,
    cwd: string,
    timeoutMs: number,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const py = pythonCommand('python');
      const proc = spawn(py, ['-X', 'utf8', script], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
        // 콘솔 창이 화면에 깜빡이지 않게 한다. 이 프로세스에는 콘솔이 없어서
        // 윈도우가 자식마다 새 콘솔을 만들어 준다(`check:windowshide`). 출력은 이미
        // 파이프로 받고 있어 잃는 것이 없다.
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf-8'); });
      proc.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf-8'); });
      const killTimer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && proc.pid) {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
          } else {
            proc.kill('SIGKILL');
          }
        } catch {}
      }, timeoutMs);
      proc.on('error', (err) => { clearTimeout(killTimer); reject(err); });
      proc.on('close', (code) => { clearTimeout(killTimer); resolve({ code: code ?? -1, stdout, stderr }); });
    });
  }

  /**
   * 결정론 러너를 세션보다 **먼저** 띄우는 분석 종 — 무엇을 어디서 띄우나.
   *
   * 데일리 둘은 `daily_pipeline_run`(레포 루트에서 `-m mycelium.batch…`), 주간 셋은
   * `_detached_runner` 공통부를 쓰는 러너(`mycelium/` 에서 `-m batch.…`)라 cwd 가 다르다.
   *
   * 주간 셋은 2026-09-09 에 「아직 이 실패를 안 냈으므로」 빼 두었는데, 09-12 토요일에
   * archive-sync·product-docs 가 같은 모양으로 갔다(7초 · 도구 0회 · 되묻고 종료 ·
   * `completed` 기록). 이중 기동 가드는 `_detached_runner.Runner.already_launched` 로
   * 먼저 넣었다(2026-09-14) — 가드 없이 이 표에 넣으면 프롬프트의 두 번째 호출이
   * 「완주한다」는 거짓 성공 메시지를 세션에 주고 그 회차의 부팅 로그를 지운다.
   *
   * 여기 없는 종은 러너가 없는 종이다(세션이 직접 돌린다).
   */
  private static readonly RUNNER_PRELAUNCH_BY_TYPE = RUNNER_PRELAUNCH_BY_TYPE;

  /**
   * 결정론 러너를 detach 로 띄운다 — **세션이 뜨기 전에**.
   *
   * 프롬프트가 §3 에서 러너를 띄우도록 시키는 구조였고, 그것이 두 번 깨졌다.
   * 09-03 은 세션이 §3 을 건너뛰고 전날 기록으로 가짜 보고서를 냈고, 09-09 는 세션이
   * 9초 만에 도구 호출 0회로 되물으며 끝났다. **두 번 다 `subtype: success` 로
   * 기록됐다.** 그때마다 promote·발행 두 벌이 통째로 빠졌다.
   *
   * 09-03 처방은 프롬프트 문구였다. 같은 함정에 두 번 걸렸으므로 글이 아니라 기계로
   * 옮긴다 — 기동은 스케줄러가 하고, 세션은 폴링·판단·보고서만 맡는다. 세션이 무슨
   * 짓을 하든 데이터 작업은 이미 트리 밖에서 돌고 있다.
   *
   * 이중 기동은 러너 쪽 `--detach` 가드가 막는다(`daily_pipeline_run._already_launched` ·
   * `_detached_runner.Runner.already_launched`). 그래서 프롬프트의 `--detach` 호출을
   * 지우지 않아도 안전하고, 재시도 회차에서 다시 불러도 무해하다. Best-effort —
   * 던지지 않는다(기동 실패도 세션은 돌아야 한다).
   */
  private launchPipelineRunner(
    type: string, spec: { argv: string[]; cwdSub?: string }, ctx: AnalysisCtx,
  ): Promise<void> {
    // 회차(`REPORT_*`)와 예정일(`--date`)을 넘긴다 — `runnerLaunch` 주석.
    const launch = runnerLaunch(spec, this.workingDir, ctx);
    return new Promise((resolve) => {
      const py = pythonCommand('python');
      const proc = spawn(
        py,
        launch.args,
        {
          cwd: launch.cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          env: launch.env,
          windowsHide: true,
        },
      );
      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf-8'); });
      proc.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf-8'); });
      // 이 명령은 자식을 띄우고 바로 돌아온다 — 오래 걸릴 일이 없다.
      const killTimer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && proc.pid) {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
          } else {
            proc.kill('SIGKILL');
          }
        } catch {}
      }, 60_000);
      proc.on('error', (err) => {
        clearTimeout(killTimer);
        this.logger.error('Pipeline runner spawn error', err);
        resolve();
      });
      proc.on('close', (code) => {
        clearTimeout(killTimer);
        const out = (stdout.trim() || stderr.trim());
        this.logger.info('Pipeline runner pre-launched', {
          type,
          argv: launch.args.slice(2).join(' '),
          runId: ctx.run?.runId ?? null,
          code: code ?? -1,
          // 「detach 실행 pid=」면 이번에 띄운 것이고 「띄우지 않는다」면 이미 떠 있던 것이다.
          out: out.slice(0, 300),
        });
        resolve();
      });
    });
  }

  /**
   * Ping Daou to reset its server-side idle timer, keeping the operator's session alive.
   * Reuses groupware_daily's --keepalive mode (session_alive() + alert upsert, no fetch/worker),
   * run from the claude-workflow repo root (this.workingDir). Best-effort — never throws.
   */
  private runDaouKeepAlive(): Promise<void> {
    return new Promise((resolve) => {
      const py = pythonCommand('python');
      const proc = spawn(
        py,
        ['-X', 'utf8', '-m', 'mycelium.sync.groupware_daily', '--keepalive', '--json'],
        {
          cwd: this.workingDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
          // 콘솔 창이 화면에 깜빡이지 않게 한다. 이 프로세스에는 콘솔이 없어서
          // 윈도우가 자식마다 새 콘솔을 만들어 준다(`check:windowshide`). 출력은 이미
          // 파이프로 받고 있어 잃는 것이 없다.
          windowsHide: true,
        },
      );
      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf-8'); });
      proc.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf-8'); });
      const killTimer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && proc.pid) {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
          } else {
            proc.kill('SIGKILL');
          }
        } catch {}
      }, 60_000);
      proc.on('error', (err) => {
        clearTimeout(killTimer);
        this.logger.error('Daou keep-alive spawn error', err);
        resolve();
      });
      proc.on('close', () => {
        clearTimeout(killTimer);
        const alive = /"session_alive":\s*true/.test(stdout);
        this.logger.info('Daou keep-alive ping', {
          alive,
          out: (stdout.trim() || stderr.trim()).slice(0, 200),
        });
        resolve();
      });
    });
  }

  /** Schedule the Daou keep-alive at 13:00 EVERY calendar day (no working-day skip). */
  private scheduleDaouKeepAlive(): void {
    // Idempotent: drop any existing timer so a double-call can't fork the self-rescheduling chain.
    if (this.daouKeepAliveTimer) this.daouKeepAliveTimer.stop('rearm');
    const nextFire = this.getNextEveryDayTime('13:00');
    const msUntil = Math.max(0, nextFire.getTime() - Date.now());
    this.logger.info('Scheduled Daou keep-alive', { nextFire: nextFire.toISOString() });
    this.daouKeepAliveTimer = once({ name: 'scheduler:daou-keepalive', run: async () => {
      await this.runDaouKeepAlive().catch(e => this.logger.error('Daou keep-alive failed', e));
      this.scheduleDaouKeepAlive();
    }, ms: msUntil });
  }

  /** Next occurrence of HH:MM on ANY day — unlike getNextWorkingDay, does not skip weekends/holidays. */
  private getNextEveryDayTime(time: string): Date {
    const [h, m] = time.split(':').map(Number);
    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);
    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }
    return next;
  }

  /**
   * 좁은 길 한 바퀴 — 재료(파이썬) → 모델 한 번 → 앉히기(파이썬).
   *
   * **업무 로직이 여기 없다.** 카드 값을 만드는 것도 앉히는 것도 `tasks.py` 가
   * 하고, 여기서는 그 둘 사이에 모델을 한 번 끼워 넣는다 — 규칙이 한 곳에 있다.
   *
   * 못 받으면 `not-quick` 으로 물러난다. 부르는 쪽이 평소 경로(세션)로 떨어뜨린다.
   */
  private narrowFromBoard = async (text: string, press?: string): Promise<QuickOutcome> => {
    if (process.env.BOARD_NARROW === 'off') return { kind: 'not-quick', code: 'off' };
    const root = workAssistantRoot();
    if (!root) return { kind: 'not-quick', code: 'no-root' };
    // 업무를 안 짚은 말(실측 10%)은 대상을 스스로 찾아야 해서 세션 몫이다.
    const task = narrowTask(text);
    if (!task) return { kind: 'not-quick', detail: '업무를 안 짚었다', code: 'no-task' };
    const rules = path.join(root, NARROW_RULES);
    if (!fs.existsSync(rules)) {
      this.logger.error(`좁은 길 규칙이 없습니다 — ${rules}`);
      return { kind: 'not-quick', detail: '규칙 파일 없음', code: 'no-rules' };
    }
    const card = await narrowCard(task);
    if (!card) return { kind: 'not-quick', detail: `${task} 재료를 못 만듦`, code: 'no-card' };
    // 두 엔진이 **같은 규칙**을 받아야 한다 — 한쪽만 고치면 폴백이 다른 일을 한다.
    // 세나 정체성은 여기서 한 번 붙인다 — 1차와 폴백(codex)이 같은 글을 받아야 같은 일을 한다(2026-11-02 결정 F)
    const rulesText = withSena(fs.readFileSync(rules, 'utf-8'));

    const today = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const day = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
    // 첫 줄은 말머리(`[진행판] TSK-5 「…」`)라 뺀다 — 규칙이 배운 모양이 본문뿐이다.
    const body = text.split('\n').slice(1).join('\n').trim() || text.trim();
    const user = [
      `오늘은 ${day}`, '',
      `업무: 「${card.title}」`,
      `지금 카드 값: ${card.card}`, '',
      '판 「프롬프트」 칸에 온 말:', body,
    ].join('\n');

    let said = '';
    // 왜 1차가 못 했나 — 관찰 기록에 그대로 실어 보낸다.
    let why = '';
    const subscriptionStop = claudeSubscriptionStop();
    // **Claude 가 막혔다고 엔진 상태가 말하면 1차를 안 띄운다**(2026-10-19) — 띄워도 한도 글만 받고 끝난다.
    // 곧장 아래 codex 칸으로 간다(예약 세션의 `spawnOrFallback` 과 같은 규칙). 크레딧 키로 뜨면 막힘과 무관해 띄운다(12/07)
    if ((subscriptionStop || engineState.isBlocked('claude')) && !routeCreditOpen()) {
      why = subscriptionStop ? 'claude-subscription-stopped' : 'claude-blocked';
      this.logger.warn(`좁은 길 — Claude 가 막혀 있어(${why}) 1차를 안 띄우고 codex 로 갑니다`);
    } else {
      try {
        const result = await this.spawnSession(user, {
          workingDirectory: root,
          model: NARROW_MODEL,
          effort: NARROW_EFFORT,
          permissionMode: 'default',
          // **도구가 하나도 없다.** 읽기도 쓰기도 파이썬이 한다.
          tools: [],
          allowedTools: [],
          // 규칙 파일을 안 읽는다 — CLAUDE.md 가 따라 들어오면 좁은 길이 아니게 된다.
          settingSources: [],
          appendSystemPrompt: rulesText,
          env: { ASSISTANT_MODE: 'narrow', CLAUDE_SCHEDULED: '1' },
          skipMcp: true,
          noSessionPersistence: true,
          // 실측 중간값 3~4초 — 상한에 닿으면 세션으로 떨어지는 편이 낫다.
          maxDurationMs: 90_000,
          // 다음 판 프롬프트를 위해 같은 옵션으로 하나 띄워 둔다(띄우기 약 1.5초를 앞당김).
          prewarmAfter: true,
        });
        this.recordSessionCost('narrow', result);
        said = (result.text || '').trim();
        // **답이 있어도 오류 표시가 붙었으면 안 믿는다** — 한도에 걸리거나 중간에
        // 끊긴 회차가 **부분 응답**을 들고 올 수 있고, 그것을 성공으로 읽으면
        // 반쪽짜리 판단이 카드에 앉는다. 폴백 한 번이 그보다 싸다.
        if (result.isError || result.rateLimited) {
          why = result.rateLimited ? 'rate-limited' : (result.subtype || 'error');
          said = '';
        } else if (!said) {
          why = 'empty';
        }
      } catch (err) {
        // ★ **여기가 이 폴백의 진짜 방아쇠다.** 구독 만료·인증 실패는 스트림에
        // 오류를 실어 보내는 것이 아니라 **토큰을 가져오다 던진다**
        // (`runAssistantSession` 이 `getAccessToken()` 을 먼저 부른다).
        // 감싸지 않으면 그 길로 새어 폴백을 통째로 건너뛴다 — 정작 필요한
        // 그날에만 안 도는 장치가 된다.
        why = 'threw';
        this.logger.warn('좁은 길 1차(Agent SDK)가 터졌습니다 — codex 로 갑니다', err);
      }
    }

    // ★ **폴백 한 칸** (2026-09-03) — 1차가 빈손이면 codex 가 같은 일을 한다.
    //
    // **빈손일 때만 간다.** 말은 나왔는데 그 JSON 을 파이썬이 거절한 것이면
    // 내용 문제라 엔진을 갈아 끼워도 같은 답이 온다 — 그때는 오늘까지와 같이
    // 세션으로 떨어지는 편이 맞다. 여기서 또 부르면 돈과 시간만 두 배가 된다.
    //
    // **두 번 하기 위험이 없다** — 좁은 길은 「글 → JSON → 파이썬이 반영」이라
    // 반영은 아래 `narrowApply` 한 번뿐이다. 세션 경로에 같은 사다리를 놓으려면
    // 되돌리기 문이 따로 필요하다(도구를 여러 번 돌려 중간에 죽을 수 있다).
    if (!said) {
      const fb0 = Date.now();
      // GPT 칸의 과금은 정지 중에도 장부의 물길대로(12/01 결정 정지중GPT과금 — 임박한 GPT 크레딧 먼저, 아니면 구독)
      said = await narrowCodex(rulesText, user, undefined, NARROW_MODEL);
      // **센다.** 얼마나 도는지를 로그로만 알 수 있으면 아무도 안 센다 —
      // 이 레포에서 무시되는지·도는지를 세는 것은 `tasks.py events` 다.
      recordEvent('narrow-fallback', { why, ok: !!said, ms: Date.now() - fb0 });
      // **원장에도 남긴다** — 구독이라 값은 0 이지만 빈칸이면 폴백이 몇 번 돌았는지가 원장에서 안 보인다.
      this.recordFallbackRun('narrow', 'codex', Date.now() - fb0, !!said);
      if (said) this.logger.warn(`좁은 길 1차가 못 해서(${why}) codex 로 처리했습니다`);
      else this.logger.warn(`좁은 길 1차·폴백 둘 다 빈손(${why}) — 세션으로 갑니다`);
    }

    if (!said) return { kind: 'not-quick', detail: '좁은 길이 아무 말도 안 했다', code: 'empty' };
    return narrowApply(said, task, press);
  };

  /**
   * **예약 세션 한 번 — 1차 Agent SDK · 못 하면 codex** (2026-09-03).
   *
   * 좁은 길과 달리 여기는 **두 번 하기 위험이 있다.** 세션이 도구를 여러 번
   * 돌리므로 중간에 죽으면 이미 쓴 것이 있을 수 있고, 같은 프롬프트를 다시
   * 돌리면 그 일이 두 번 일어난다.
   *
   * **문은 `toolCalls` · `writeToolCalls` 다** — 쓰기를 할 수 있는 도구를 하나라도 돌렸으면 폴백을 안 한다.
   *   - 던졌다 → 스트림을 열기 전이라 아무것도 안 돌았다 · 안전
   *   - 도구 0회로 실패 → 부작용이 없다 · 안전
   *   - 읽기 도구만 돈 뒤 실패 → 다시 읽을 뿐이다 · 안전(2026-10-15 검토)
   *   - 쓰기 도구 1회 이상 뒤 실패 → **안 한다.** 무엇이 얼마나 됐는지 모른다
   *
   * ⚠️ **`toolCalls` · `writeToolCalls` 를 못 읽는 회차는 안 한 것으로 치지 않는다** — 값이 없으면
   * (`undefined`) 마지막 갈래로 본다. 모르는 것을 0 으로 읽으면 그 회차가 두 번 돈다.
   *
   * **Claude 가 막혀 있다고 엔진 상태가 말하면 1차를 안 띄운다**(2026-10-14) — 띄워도 한도 글만 받고
   * 끝난다. 「한도로 끝난 1차(도구 0회)」로 치고 곧장 폴백으로 간다 · 폴백도 못 하면 그 결과가
   * 한도 갈래로 돌아가 부르는 쪽이 예전처럼 처리한다(분석은 재시도 · 브리핑은 회복 뒤 다시).
   */
  /**
   * 분석 그룹의 뒤쪽 타입을 codex 폴백이 받을 수 있나 — `spawnOrFallback` 의 도구 쓰는 회차가 건너뛰는
   * 조건(`SESSION_FALLBACK=off` · 엔진 상태의 codex 막힘)을 그대로 본다. 시험이 갈아 끼운다.
   */
  private async analysisFallbackOpen(): Promise<boolean> {
    if (process.env.SESSION_FALLBACK === 'off') return false;
    await codexQuota.refresh();
    return !engineState.isBlocked('codex');
  }

  private async spawnOrFallback(
    label: string, prompt: string, opts: SpawnOpts, noHold = false,
  ): Promise<SessionResult> {
    let result: SessionResult | null = null;
    let why = '';
    const subscriptionStop = claudeSubscriptionStop();
    // 실장님 작업 중이고 Claude 5시간이 실장님 몫 문턱 넘게 찼으면 막힘과 같게 다음 엔진으로(2026-12-10, `busy-hold.ts` · 켜는 문
    // BUSY_HOLD). 판정이 이미 오늘 예산 안 크레딧 키를 보지만 아래 크레딧 조건도 그대로 둔다.
    // **넘길 곳이 있을 때만 쉰다**(2026-12-17) — 이어받는 회차와 폴백을 안 하는 일(정오와 밤 동기화 같은 러너 종)은 쉬면 돌지도 않고
    // 「한도」로 끝나 보고서가 밀린다. GPT 가 막혔을 때도 Claude 는 멀쩡하니 그대로 띄운다
    const blocked = !!subscriptionStop || engineState.isBlocked('claude');
    const held = !blocked && !noHold && !opts.resumeSessionId && opts.fallbackScope !== null
      && await busyHold() && await this.analysisFallbackOpen();
    // 이 세션이 크레딧 키로 뜨면(물길이 오늘 예산 안) 구독 막힘과 무관하니 1차를 띄운다(2026-12-07)
    if ((blocked || held) && !routeCreditOpen()) {
      why = subscriptionStop ? 'claude-subscription-stopped' : held ? 'busy-hold' : 'claude-blocked';
      this.logger.warn(`${label} — Claude 가 막혀 있어 1차를 안 띄웁니다(${why})`);
      result = {
        text: '', costUsd: 0, sessionId: '', subtype: 'rate-limited', isError: true, rateLimited: true,
        toolCalls: 0, servedBy: 'claude', rateLimitResetsAt: subscriptionStop?.until ?? engineState.blockedUntil('claude') ?? undefined,
      };
    } else {
      try {
        result = await this.spawnSession(prompt, opts);
        // 1차가 낸 결과는 실패든 성공이든 Claude 몫이다 — 폴백이 받을 때만 아래에서 바꾼다.
        result.servedBy = 'claude';
        const said = (result.text || '').trim();
        if (result.isError || result.rateLimited) {
          why = result.rateLimited ? 'rate-limited' : (result.subtype || 'error');
        } else if (!said) {
          why = 'empty';
        } else {
          return result;
        }
      } catch (err) {
        // 구독 만료·인증 실패는 여기로 온다 — 스트림을 열기 전이라 아무것도 안 돌았다.
        why = 'threw';
        this.logger.warn(`${label} 1차(Agent SDK)가 터졌습니다`, err);
        // 구독 접근 막힘이면 구독 멈춤 파일에 적어 다음 예약 일부터 Claude 를 안 띄움(2026-12-04 · `thrownClaudeBlock`)
        if (isSubscriptionOffText(String((err as any)?.message ?? err ?? ''))) thrownClaudeBlock(err);
      }
    }

    // ⚠️ **이어받는 회차는 폴백을 안 한다** — 그때 프롬프트는 `'continue'` 한
    // 낱말이고 앞선 대화는 Claude 쪽 세션에만 있다. codex 에게 넘기면 문맥 없이
    // 「계속하라」는 말만 받는다.
    if (opts.resumeSessionId) {
      this.logger.warn(`${label} 폴백 안 함 — 이어받는 회차라 문맥이 저쪽에만 있음`);
      recordEvent('session-fallback', { label, why, skipped: 'resume' });
      return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
    }
    if (opts.fallbackScope === null) {
      recordEvent('session-fallback', { label, why, skipped: 'off' });
      return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
    }

    // **읽기 도구만 돌았으면 넘긴다**(2026-10-15 검토) — 다시 읽을 뿐이라 두 번 해도 생기는 일이 없다. 사용자 결정은
    // 「예약 일도 다음 엔진으로」인데 전에는 도구가 한 번이라도 돌면(읽기만이어도) 안 넘겨, 파일을 읽다 한도에 걸린
    // 회차는 다음 재시도까지 멈췄다. 쓰기를 할 수 있는 도구가 하나라도 돌았거나 몇 번인지 모르면 예전 그대로 —
    // 무엇이 얼마나 됐는지 모르는 채로 다시 돌리면 그 쓰기가 두 번 된다(제 재시도 · 미룸이 받는다).
    const ran = result ? result.toolCalls : 0;
    const wrote = result ? result.writeToolCalls : 0;
    if (ran !== 0 && wrote !== 0) {
      // 모르는 것(`undefined`)도 여기로 온다 — 0 으로 읽으면 두 번 돈다.
      this.logger.warn(`${label} 폴백 안 함 — 도구를 ${ran ?? '몇 번인지 모르게'} 돌린 뒤 실패`
        + `(쓰기 도구 ${wrote ?? '모름'})`);
      recordEvent('session-fallback', { label, why, skipped: 'tools-ran', toolCalls: ran ?? null, writeToolCalls: wrote ?? null });
      return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
    }
    if (ran) this.logger.warn(`${label} 읽기 도구만 ${ran}번 돈 뒤 실패 — 폴백으로 넘깁니다`);

    // **같은 등급으로 넘긴다**(2026-09-23) — 모델은 llm-playbook 의 등급 표에서(Opus → Astra ·
    // Sonnet → Sol · Haiku → Luna). 예전에는 1차 등급과 무관하게 늘 같은 codex 모델로 갔다.
    const primary = opts.model || config.defaultModel;
    const toolFree = Array.isArray(opts.tools) && opts.tools.length === 0;
    // 6단계 — codex 뒤에 agy 두 칸을 받는 일(켜는 문 `DM_FALLBACK_AGY=on` · `SpawnOpts.agyRung`).
    const agyProfile = serviceAgy(primary, opts.effort);
    const agyKind = agyRungsOn() ? opts.agyRung ?? (toolFree && agyProfile ? 'text' : undefined) : undefined;
    let said = '';
    let via = '';
    let servedBy: Backend = 'codex';
    const fb0 = Date.now();
    const done = (text: string, by: Backend, how: string): SessionResult => {
      recordEvent('session-fallback', { label, why, ok: true, via: how });
      this.logger.warn(`${label} 1차가 못 해서(${why}) ${how} 로 처리했습니다`);
      // agy 칸은 사다리 기록 파일을 안 거친다 — 브리핑 「시스템 이슈」로 직접 알린다.
      errorCollector.add('폴백', `${label} — Claude ${why} → ${how} 가 받음`);
      return { text, costUsd: 0, sessionId: '', subtype: 'success', isError: false, toolCalls: 0, servedBy: by,
               timing: { resultMs: Date.now() - fb0 } };
    };
    /** 크레딧 칸이 받은 결과 — 그 세션의 비용 · 도구 수를 그대로(쓰기 수를 버리면 재시도가 두 번 쓴다 · 12/07 독립 검토). */
    const credited = (r: SessionResult): SessionResult => {
      const how = 'Claude API 크레딧(Sonnet)';
      recordEvent('session-fallback', { label, why, ok: true, via: how });
      this.logger.warn(`${label} 구독 칸이 다 못 해서(${why}) ${how} 로 처리했습니다`);
      errorCollector.add('폴백', `${label} — Claude ${why} → ${how} 가 받음`);
      return { ...r, sessionId: '', servedBy: 'claude', fellBackTo: 'claude-api', timing: { resultMs: Date.now() - fb0 } };
    };
    if (toolFree) {
      // **도구 없는 회차는 사다리로**(읽기 전용 codex → agy) — 글만 주고받는 일이다. codex 세션으로
      // 넘기면 작업 폴더 쓰기 권한까지 붙어 1차보다 권한이 넓어진다(2026-09-23 점검).
      // agy 칸을 받는 일은 사다리에서 agy 를 빼고 아래 두 칸으로 간다 — 엔진 상태 · Gemini 상한을 거치게.
      const got = await ladderText(label, prompt, {
        model: primary,
        system: opts.systemPrompt ?? opts.appendSystemPrompt,
        timeoutMs: opts.maxDurationMs,
        // codex 칸의 깊이는 1차의 것(서비스 폴백 대응표 · 표의 깊이가 아니다).
        effort: opts.effort,
        ...(agyKind || agyProfile ? { vendors: ['codex'] } : {}),
      });
      if (got) {
        said = got.text;
        via = `${got.backend} ${got.model}`;
        servedBy = got.backend === 'agy' ? 'agy' : 'codex';
      } else if (agyKind) {
        const a = await this.agyScheduled(agyKind, label, prompt, opts);
        if (a) return done(a.text, 'agy', a.via);
      }
      if (!said && CREDIT_WHY.has(why)) {
        const c = await this.creditScheduled(label, prompt, opts);
        if (c?.ok) return credited(c.result);
        if (c?.result.writeToolCalls) return c.result;
      }
    } else {
      // **codex 가 막혔으면 안 부른다** — 한도 조회(5분에 한 번 · 못 읽으면 모름)를 엔진 상태에 옮긴 뒤
      // 엔진 상태로 가린다. 차례에서 한도 글을 받아 적은 막힘도 같은 곳에 있다. `SESSION_FALLBACK=off` 도 여기서.
      const off = process.env.SESSION_FALLBACK === 'off';
      if (!off) await codexQuota.refresh();
      if (off || engineState.isBlocked('codex')) {
        const skipped = off ? 'env-off' : 'codex-blocked';
        this.logger.warn(`${label} 폴백 안 함 — ${off ? 'SESSION_FALLBACK=off' : 'codex 도 막혀 있음(엔진 상태)'}`);
        // 6단계 — codex 가 막혔어도 agy 칸을 받는 일이면 거기로(끄는 문 `SESSION_FALLBACK=off` 는 그대로 존중).
        if (!off && agyKind) {
          const a = await this.agyScheduled(agyKind, label, prompt, opts);
          if (a) return done(a.text, 'agy', a.via);
        }
        if (!off && CREDIT_WHY.has(why)) {
          const c = await this.creditScheduled(label, prompt, opts);
          if (c?.ok) return credited(c.result);
          if (c?.result.writeToolCalls) return c.result;
        }
        recordEvent('session-fallback', { label, why, skipped });
        if (!off) errorCollector.add('폴백', `${label} — Claude ${why} · codex 도 한도라 폴백 안 함`);
        return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
      }
      // 모델은 서비스 폴백 대응표(`service_fallback` · 한 급 낮게) — 표가 없으면 예전처럼 같은 등급.
      const svc = serviceCodex(primary, opts.effort);
      const cell = svc ? { model: svc.model } : await sameTier(primary, 'codex');
      const scope = opts.fallbackScope;
      // **1차보다 넓게 쓰지 않는다** — 1차가 읽기 도구뿐이면 읽기 전용 모래상자(쓰기 폴더도 안 엶).
      const sandbox = primaryReadOnly(opts) ? 'read-only' : 'workspace-write';
      const turn = await codexTurn(prompt, {
        sandbox,
        workingDirectory: scope ? scope.cwd : opts.workingDirectory,
        // 범위를 받은 회차는 그 범위만 연다 — 작업 폴더(`-C`)는 이미 쓰기가 열려 있어 빼고 넘긴다.
        writableDirs: scope ? scope.writable.filter((d) => d !== scope.cwd) : undefined,
        appendSystemPrompt: opts.appendSystemPrompt,
        timeoutMs: opts.maxDurationMs,
        // **1차와 같은 깊이로 돈다** — 폴백이 얕게 돌면 「돌긴 돌았는데 쓸 게 없는」
        // 산출물이 나오고, 그건 실패보다 알아채기 어렵다(2026-09-08). 대응표가 luna 면 한 단계 위(`effort_up`).
        effort: svc?.effort ?? opts.effort,
        model: cell?.model,
        // 1차에 주던 환경 변수 그대로 — 전에는 codex 쪽에서 `CLAUDE_SCHEDULED` 등이 사라졌다.
        env: opts.env,
        label,
        // 정기 분석만 네트워크를 연다(분석네트워크 · 쓰기 모래상자일 때만 codexTurnArgs 가 넘김)
        network: opts.fallbackNetwork,
      });
      said = turn.kind === 'ok' ? turn.text.trim() : '';
      via = `codex ${cell?.model ?? '(기본 모델)'} ${sandbox}`;
      // 사다리를 안 거친 폴백은 기록 파일에 안 남으므로 브리핑 「시스템 이슈」로 직접 알린다.
      errorCollector.add('폴백', `${label} — Claude ${why} → ${said ? `${via} 가 받음`
        : turn.kind === 'usage' ? 'codex 도 한도(엔진 상태에 적음)' : '폴백도 실패'}`);
      // 6단계 — codex 도 못 했으면 agy 두 칸. 받는 일 셋(글 · 집중 한 줄 · 브리핑)은 읽기만 하거나 한 줄을
      // 덮어써서 codex 가 쓰다 끊겼어도 두 번 해 생기는 일이 없다.
      if (!said && agyKind) {
        const a = await this.agyScheduled(agyKind, label, prompt, opts);
        if (a) return done(a.text, 'agy', a.via);
      }
      // codex 가 쓰기를 돌린 뒤 끊겼으면 크레딧으로 다시 돌리지 않는다 — 그 쓰기가 두 번 된다(제 재시도가 받음)
      if (!said && !turn.writeRan && CREDIT_WHY.has(why) && turn.kind === 'usage') {
        const c = await this.creditScheduled(label, prompt, opts);
        if (c?.ok) return credited(c.result);
        if (c?.result.writeToolCalls) return c.result;
      }
      if (!said) {
        recordEvent('session-fallback', { label, why, ok: false, via, codex: turn.kind,
          steps: turn.steps.length, writeRan: turn.writeRan });
        this.logger.warn(`${label} 1차·폴백 둘 다 못 했습니다(${why} · codex ${turn.kind}${turn.detail ? ` ${turn.detail}` : ''})`);
        // 쉬려고 넘긴 것뿐이라 Claude 는 쓸 수 있다 — 쓰기 전에 못 했으면 1차를 띄워 예약 일을 잃지 않는다(2026-12-17)
        if (why === 'busy-hold' && !turn.writeRan) return this.spawnOrFallback(label, prompt, opts, true);
        return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
      }
    }
    recordEvent('session-fallback', { label, why, ok: !!said, via });
    if (said) {
      this.logger.warn(`${label} 1차가 못 해서(${why}) ${via} 로 처리했습니다`);
      // 걸린 시간을 싣는다 — 원장(`recordFallbackRun`)이 폴백 회차의 길이를 이것으로 남긴다.
      return { text: said, costUsd: 0, sessionId: '', subtype: 'success', isError: false, toolCalls: 0, servedBy,
               timing: { resultMs: Date.now() - fb0 } };
    }
    this.logger.warn(`${label} 1차·폴백 둘 다 못 했습니다(${why})`);
    if (why === 'busy-hold') return this.spawnOrFallback(label, prompt, opts, true);
    return result ?? { text: '', costUsd: 0, sessionId: '', subtype: why, isError: true };
  }

  /**
   * 예약 일의 마지막 칸 — **Claude API 크레딧(Sonnet)**. 구독 칸(Claude · GPT · agy)이 다 못 했을 때만 부른다
   * (2026-12-07 실장님 「claude, gpt, gemini 어느 하나라도 사용량이 남아있다면(크레딧 포함), 적절히 폴백」). 순서는 12/01 결정
   * 정지중순서(구독 먼저)를 지켜 맨 끝. 키는 크레딧 명시로 물어(`pick --credits true`) 만료 임박과 무관하게 쓴다. 이어받기는 버리고
   * 새 세션(앞 대화는 구독 Claude 쪽에만 있음). 키가 없거나 `claude-api` 가 막혔거나 못 하면 `null`(부르는 쪽이 예전처럼 처리).
   */
  private async creditScheduled(label: string, prompt: string,
                                opts: SpawnOpts): Promise<{ ok: boolean; result: SessionResult } | null> {
    if (!this.creditOpen()) return null;
    try {
      const r = await this.spawnSession(prompt, {
        ...opts, resumeSessionId: undefined, model: 'sonnet', billing: 'api',
        maxBudgetUsd: Math.min(opts.maxBudgetUsd ?? SCHEDULED_CREDIT_BUDGET_USD, SCHEDULED_CREDIT_BUDGET_USD),
      });
      if (!r.isError && (r.text || '').trim()) return { ok: true, result: r };
      this.logger.warn(`${label} 마지막 칸(Claude API 크레딧)도 못 했습니다 — ${r.subtype || '빈 답'}`
        + (r.writeToolCalls ? ` · 쓰기 ${r.writeToolCalls}번 뒤라 그 결과를 그대로 넘김(다시 안 돌림)` : ''));
      return { ok: false, result: r };
    } catch (err) {
      this.logger.warn(`${label} 마지막 칸(Claude API 크레딧)이 터졌습니다`, err);
    }
    return null;
  }

  /** 예약 일 마지막 칸(크레딧)을 쓸 수 있나 — 끄는 문, `claude-api` 막힘, 쓸 키(크레딧 명시로 물음)를 본다. */
  private creditOpen(): boolean {
    if (process.env.SESSION_FALLBACK === 'off' || engineState.isBlocked('claude-api')) return false;
    try { return !!currentPick('forced'); } catch { return false; }
  }

  /**
   * 예약 일의 agy 칸(6단계) — Gemini → agy Claude Sonnet(`agyRungOrder` · `ladders.scheduled` · 막혔으면 건너뜀). agy 는 도구가 없어 재료를 봇이 대신
   * 읽어 넘긴다. 못 하면 `null` — 부르는 쪽이 예전처럼 실패로 처리한다(브리핑은 회복 뒤 다시 · 한도 글 안 올림).
   *
   * - `text` 받은 글 그대로(카드 요약 · 회의 알림 판단과 같은 길)
   * - `focus` `tasks.py json --slim` 을 재료로 한 줄(JSON)을 받아 허용 목록 문을 거쳐 봇이 `tasks.py focus` 를 돌린다
   * - `briefing` `tasks.py brief` 출력을 재료로 브리핑 본문만 받는다(읽기만)
   */
  private async agyScheduled(kind: NonNullable<SpawnOpts['agyRung']>, label: string, prompt: string,
                             opts: SpawnOpts): Promise<{ text: string; via: string } | null> {
    try {
      const system = opts.systemPrompt ?? opts.appendSystemPrompt;
      const model = serviceAgy(opts.model || config.defaultModel, opts.effort);
      if (kind === 'text') {
        const a = await agyText(label, prompt, { system, model });
        return a ? { text: a.text, via: `agy ${a.model.label || a.model.alias}` } : null;
      }
      const root = workAssistantRoot();
      if (!root) return null;
      if (kind === 'briefing') {
        const brief = await runTasks(['brief'], 60_000);
        if (brief.code !== 0 || !brief.stdout.trim()) {
          this.logger.warn(`${label} — agy 칸 재료(tasks.py brief)를 못 읽어 건너뜀`);
          return null;
        }
        const a = await agyText(label, `${AGY_BRIEF_NOTE}\n\n${prompt}\n\n[재료 — tasks.py brief 출력]\n${brief.stdout.trim()}`, { system, model });
        return a ? { text: a.text, via: `agy ${a.model.label || a.model.alias}` } : null;
      }
      // focus — 한 줄을 받아 봇이 쓴다. 쓰는 길은 DM 칸과 같은 허용 목록 문 · 셸 없이.
      const slim = await runTasks(['json', '--slim'], 30_000);
      const list = slim.code === 0 ? parseTaskList(slim.stdout) : null;
      if (!list) {
        this.logger.warn(`${label} — agy 칸 재료(tasks.py json --slim)를 못 읽어 건너뜀`);
        return null;
      }
      const a = await agyText(label, `${prompt}\n\n${AGY_FOCUS_NOTE}\n\n[재료 — tasks.py json --slim 출력]\n${slim.stdout.trim()}`, { system, model });
      const got = a ? parseFocusReply(a.text) : null;
      if (!a || !got) {
        if (a) this.logger.warn(`${label} — agy 답이 한 줄(JSON)이 아님`);
        return null;
      }
      const { ok, rejected } = validateActions([{ op: 'focus', ...got }], { tasks: list.tasks });
      if (!ok.length) {
        this.logger.warn(`${label} — agy 한 줄이 문을 못 지남(${rejected.map((r) => r.why).join(' · ')})`);
        return null;
      }
      // 자동이 쓴 줄로 남긴다(`by: auto`) — 아침에 사람과 정한 줄을 덮지 않는 규칙이 이것을 본다.
      ok[0].env = { ...(opts.env ?? {}), ASSISTANT_MODE: 'focus', CLAUDE_SCHEDULED: '1' };
      const ran = await runActions(ok, { root, captureId: '' });
      if (!ran.runs[0]?.ok) {
        this.logger.warn(`${label} — tasks.py focus 실패(${ran.runs[0]?.error ?? '모름'})`);
        return null;
      }
      return { text: `집중 표시: ${got.note}`, via: `agy ${a.model.label || a.model.alias}` };
    } catch (err) {
      this.logger.warn(`${label} — agy 칸이 터졌습니다`, err);
      return null;
    }
  }

  private async executeBriefing(): Promise<SessionResult> {
    const promptPath = path.join(this.promptsDir, 'morning-briefing.md');
    let prompt = fs.readFileSync(promptPath, 'utf-8');

    // Inject exclude calendars list
    const excludeList = this.config?.briefing.excludeCalendars;
    if (excludeList && excludeList.length > 0) {
      prompt = prompt.replace(/\{excludeCalendars\}/g, excludeList.map(c => `\`${c}\``).join(', '));
    } else {
      prompt = prompt.replace(/\{excludeCalendars\}/g, '(없음)');
    }

    // 그 주 첫 업무일(보통 월요일): 주간 보고를 덧붙인다
    const mondayExtra = await this.mondayBriefingExtra();
    if (mondayExtra) prompt += '\n\n' + mondayExtra;

    // 결정론 점검 넷은 봇이 먼저 돌려 붙인다 — 어느 엔진이 브리핑을 쓰든 같은 재료(12/07 실측: GPT 폴백이 읽기 전용이라 명령을
    // 못 돌려 「오늘 할 일」이 「확인 실패」 두 줄이 됨). 못 돌린 칸은 그 사실을 적어 넘긴다 — 지시문이 「다시 돌리지 말 것」
    prompt += '\n\n' + formatBriefingPrechecks(await this.briefingPrechecks());

    // 오늘 일정은 봇이 직접 읽어 싣는다(`CalendarPoller.today` 가 다시 부르기까지 맡는다). 세션에는 달력 도구가 없다 —
    // 못 읽은 날은 모델에게 일정을 안 맡기고 정한 한 줄을 봇이 넣는다(`briefing-calendar.ts`)
    const poller = this.calendarPoller;
    const cache = await poller?.today() ?? null;
    let gap: CalendarGap | null = null;
    if (cache) {
      // 내 종일 출장이나 휴가와 겹치는 시각 일정에 「(출장과 겹침)」 — 제목 뒤에 붙여 넘겨 모델이 그대로 옮김(12/09 ic-20261209-1)
      const marks = awayMarks(cache.events, awayRule(workAssistantRoot()));
      const eventList = cache.events.map((e, i) => {
        const time = e.isAllDay ? '종일' : `${this.formatTimeFromISO(e.startTime)} ~ ${this.formatTimeFromISO(e.endTime)}`;
        const loc = e.location ? ` — ${e.location}` : '';
        return `- ${time} ${e.title}${marks[i]}${loc} _${e.calendarName}_`;
      }).join('\n') || '(일정 없음)';

      prompt += `\n\n## 오늘의 캘린더 데이터 (캐시)\n${eventList}\n\n위 데이터를 사용하세요. 캘린더 도구를 호출하지 마세요.`;
      if (cache.missing?.length) gap = { why: 'busy', missing: cache.missing };
    } else {
      prompt += `\n\n${CALENDAR_BY_BOT}`;
      gap = { why: poller ? poller.downWhy ?? 'busy' : 'off' };
    }

    // **haiku 를 걷어냈다**(2026-09-08 사용자). 정기 작업의 바닥은 sonnet+low 다.
    // haiku 4.5 는 `effort` 자체를 안 받아 깊이 손잡이가 없었고, 브리핑은 하루
    // 한 번이라 등급을 올려도 값 차이가 거의 없다.
    const result = await this.spawnOrFallback('아침 브리핑',prompt, {
      workingDirectory: this.workingDir,
      model: 'sonnet',
      effort: 'low',
      permissionMode: 'default',
      allowedTools: ['Read', 'Glob', 'Grep'],
      noSessionPersistence: true,
      skipMcp: true,
      appendSystemPrompt: withSena(''),
      env: { CLAUDE_SCHEDULED: '1' },
      // 응답 없는 Claude 를 끝없이 기다리지 않는다 — 넘으면 세션을 끊고(`error_timeout`) 읽기만 한 회차라 폴백이 받는다.
      // 원장의 Claude 브리핑 17회(11/29~12/23)는 중앙 13초, 최대 28초(2026-12-29)
      maxDurationMs: BRIEFING_MAX_MS,
      // codex 뒤에 agy 두 칸(6단계) — `tasks.py brief` 출력을 재료로 본문만(읽기만).
      agyRung: 'briefing',
    });

    // Extract only the final briefing output (starts with ☀️), dropping intermediate explanation text
    const briefingStart = result.text.lastIndexOf('☀️');
    if (briefingStart > 0) {
      result.text = result.text.substring(briefingStart);
    }
    // 한도나 오류로 끝난 글에는 안 붙인다 — 빈 답이 브리핑처럼 보이면 안 된다
    if (gap && briefingOutcome(result) === 'ok') {
      result.text = withCalendarGap(result.text, gap);
      result.calendarOwed = gap.why !== 'off';
    }

    return result;
  }

  /** 아침 브리핑 지시문의 결정론 점검 — 봇이 레포 뿌리에서 차례로 돌린다(하나 60초 상한, 던지지 않음). */
  private async briefingPrechecks(): Promise<BriefingPrecheck[]> {
    const run = (step: string, argv: string[]): Promise<BriefingPrecheck> => new Promise((resolve) => {
      let out = '';
      let done = false;
      const finish = (code: number | null, extra = '') => {
        if (done) return;
        done = true;
        resolve({ step, cmd: argv.join(' '), code, out: (out + extra).trim() });
      };
      try {
        const proc = spawn(pythonCommand('python'), ['-X', 'utf8', ...argv], {
          cwd: this.workingDir, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true,
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', CLAUDE_SCHEDULED: '1' },
        });
        proc.stdout?.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
        proc.stderr?.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
        const timer = setTimeout(() => {
          try {
            if (process.platform === 'win32' && proc.pid) {
              execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
            } else {
              proc.kill('SIGKILL');
            }
          } catch { /* 이미 끝남 */ }
          finish(null, '\n(60초 안에 안 끝나 멈춤)');
        }, 60_000);
        proc.on('error', (err) => { clearTimeout(timer); finish(null, `\n(실행 못 함: ${err.message})`); });
        proc.on('close', (code) => { clearTimeout(timer); finish(code); });
      } catch (err: any) {
        finish(null, `(실행 못 함: ${err?.message ?? err})`);
      }
    });
    // 서로 무관한 읽기 점검이라 함께 돌린다 — 최악 4분이던 것이 1분(12/07 독립 검토)
    return Promise.all(BRIEFING_PRECHECKS.map(([step, argv]) => run(step, argv)));
  }

  /**
   * 주간 보고를 붙이는 날이면 그 주 보고서 목록의 시작 날짜(그 주 월요일 7일 전), 아니면 null.
   *
   * **월요일이 아니라 그 주 첫 업무일이다** — 브리핑은 휴일 · 휴가를 건너뛰므로, 월요일만 보면
   * 월요일이 쉬는 주는 주간 보고가 아예 없었다(2026-10-05 대체공휴일). 월요일부터 어제까지가 모두
   * 쉬는 날이면 오늘이 그 주 첫 업무일이다. 월요일은 늘 붙는다(쉬는 월요일에 손으로 부른 브리핑 포함).
   * 기간은 월요일에 붙일 때와 같게 맞춘다.
   */
  private weekReportSince(now: Date): string | null {
    const day = now.getDay();
    if (day < 1 || day > 5) return null;
    for (let back = 1; back < day; back++) {
      const d = new Date(now);
      d.setDate(now.getDate() - back);
      if (!this.isNonWorkingDay(d).skip) return null;
    }
    return shiftDate(kstDate(now), -(7 + day - 1));
  }

  /**
   * 주간 보고 — 그 주 첫 업무일 브리핑에 덧붙이는 글(`monday-briefing-extra.md` · `weekReportSince`).
   * 붙이는 날이 아니면 빈 글자.
   *
   * `{{WEEK_INPUT}}` 를 그 주 판 목록(`week-input --since <그 주 월요일 7일 전>`)으로 채운다 — 세션이 옛
   * 보고서 폴더를 훑지 않게. **못 채우면(목록을 못 읽음 · 다른 자리가 남음) 덧붙임 없이** 빈
   * 글자를 돌려주고 오류를 남긴다 — 브리핑 본문은 그대로 나가고, 빈 자리를 받은 세션이 옛
   * 폴더를 훑거나 지어내지 않게 한다(브리핑 「시스템 이슈」로 보인다).
   *
   * `{{COST_FILE}}` 는 비용 원장의 절대 경로(`/` 로) — 프롬프트가 상대 경로로 적으면 다른 폴더에서 도는 세션
   * (GPT 폴백)이 못 찾고 「총 비용: 집계 불가」를 냈다(2026-10-19).
   */
  private async mondayBriefingExtra(now: Date = new Date()): Promise<string> {
    const since = this.weekReportSince(now);
    if (!since) return '';
    const file = path.join(this.promptsDir, 'monday-briefing-extra.md');
    if (!fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf-8');
    const values: Record<string, string> = {};
    if (text.includes('{{COST_FILE}}')) values.COST_FILE = slashPath(path.resolve(COST_FILE));
    if (text.includes('{{WEEK_INPUT}}')) {
      const w = await this.reportLog('report_log', ['week-input', '--since', since]);
      if (w && !w.error) values.WEEK_INPUT = renderWeekInput(w);
    }
    const filled = fillPrompt(text, values);
    if (filled.left.length > 0) {
      const why = `주간 보고를 못 채워 덧붙임 없이 보냄: ${filled.left.join(', ')}`;
      this.logger.error(why);
      errorCollector.add('AssistantScheduler', why);
      return '';
    }
    return filled.text;
  }

  /** Format HH:MM from ISO datetime string. */
  private formatTimeFromISO(iso: string): string {
    try {
      const d = new Date(iso);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch {
      return iso;
    }
  }

  // --- Calendar poller (direct HTTP, replaces MCP-based polling) ---

  private startCalendarPoller(): void {
    if (this.calendarPoller) {
      this.calendarPoller.stop();
    }

    this.calendarPoller = new CalendarPoller(
      async (text, blocks) => { await this.sendMessage(text, blocks); },
      this.spawnSession,
      this.promptsDir,
      () => this.config,
      (type, result) => this.recordSessionCost(type, result),
      () => this.isWorkingHours(),
    );

    this.calendarPoller.start();
  }

  // --- Error reporting ---

  /** Format collected bot errors for briefing output. */
  private formatErrorReport(): string {
    // 사다리를 거친 폴백(파이썬 배치 · 도구 없는 회차)은 llm-playbook 기록 파일에 남는다 — 지난 24시간을 싣는다.
    for (const line of ladderEventLines(24)) errorCollector.add('폴백', line);
    const errors = errorCollector.getAndClear();
    if (errors.length === 0) return '';

    // Group by source
    const grouped = new Map<string, string[]>();
    for (const err of errors) {
      const list = grouped.get(err.source) || [];
      list.push(err.message);
      grouped.set(err.source, list);
    }

    // 한도 오류 원문과 폴백 기록은 한 줄씩으로 줄인다(2026-11-09 실장 결정 V4 · `issue-summary.ts`)
    const groups = summarizeIssues([...grouped].map(([source, messages]) => ({ source, messages: [...new Set(messages)] })));
    if (!groups.length) return '';
    let report = `\n\n${ISSUE_HEAD}`;
    for (const g of groups) report += `\n• ${issueSourceLabel(g.source)} — ${g.messages.join(', ')}`;
    return report;
  }

  private isWorkingHours(): boolean {
    if (!this.config) return false;
    const nonWorking = this.isNonWorkingDay();
    if (nonWorking.skip) return false;

    const now = new Date();
    const hour = now.getHours();
    const startHour = parseInt(this.config.reminders.workingHoursStart, 10);
    const endHour = parseInt(this.config.reminders.workingHoursEnd, 10);
    return hour >= startHour && hour < endHour;
  }

  // --- Analysis ---

  /** Schedule analysis runs, grouping types by their schedule. */
  private scheduleAnalysis(): void {
    if (!this.config) return;

    // Group enabled types by schedule
    const groups = this.groupTypesBySchedule();

    for (const [schedule, types] of groups) {
      this.scheduleAnalysisGroup(schedule, types);
    }
  }

  /** Schedule a single analysis group (used for initial scheduling and rescheduling). */
  private scheduleAnalysisGroup(schedule: string, types: string[]): void {
    const nextFire = this.getNextAnalysisTime(schedule);
    const msUntil = nextFire.getTime() - Date.now();

    this.logger.info('Scheduled analysis group', {
      schedule,
      types,
      nextFire: nextFire.toISOString(),
    });

    // **예정일은 예약 발화 시각의 대상 한국 날짜다** — 실제로 돈 시각이 아니다. 저녁 데일리 회차
    // (`daily-22:00` 등)는 다음 날 아침 업무일을 앞당겨 도는 것이므로 다음 달력 날짜를 잡는다.
    const slot = kstDate(targetDateForSchedule(schedule, nextFire));
    const timer: Task = once({ name: `scheduler:analysis:${schedule}`, run: async () => {
      try {
        await this.runAnalysisGroup(schedule, types, { slot, trigger: 'scheduled' });
      } catch (error) {
        this.logger.error('Analysis run failed', { schedule, error });
      }
      // **아직 이 타이머가 맵의 주인일 때만 다시 건다.** 그룹이 도는 사이 설정을 다시 읽으면
      // (`clearAllTimers` → `scheduleAll`) 다음 회차는 이미 새 타이머가 쥐고 있다 — 여기서 또 걸면
      // 맵에서 빠진 타이머가 살아 남아 다음 예정 시각에 같은 그룹이 두 번 돈다. 그 그룹을 껐거나
      // 봇을 끄는 중(`stop`)이면 맵에 없으니 걸지 않는다(2026-10-07 검토 K1 · `check:timers` ⑥).
      if (this.analysisTimers.get(schedule) !== timer) return;
      this.analysisTimers.delete(schedule);
      this.scheduleAnalysisGroup(schedule, types);
    }, ms: msUntil });

    this.analysisTimers.set(schedule, timer);
  }

  /** Group enabled analysis types by their schedule string. */
  private groupTypesBySchedule(): Map<string, string[]> {
    if (!this.config) return new Map();
    const defaultSchedule = this.config.analysis.schedule;
    const groups = new Map<string, string[]>();

    for (const [type, cfg] of Object.entries(this.config.analysis.types)) {
      if (!cfg.enabled) continue;
      const schedule = cfg.schedule || defaultSchedule;
      const list = groups.get(schedule) || [];
      list.push(type);
      groups.set(schedule, list);
    }
    return groups;
  }

  /** Get enabled analysis types from either new (types) or legacy (enabled) config format. */
  private getEnabledAnalysisTypes(): string[] {
    if (!this.config) return [];
    return Object.entries(this.config.analysis.types)
      .filter(([, cfg]) => cfg.enabled)
      .map(([type]) => type);
  }

  /**
   * 분석 그룹의 «시도 기록» 을 파일로 남긴다 — 「오늘 나왔어야 할 목록」의 신호원.
   *
   * cadence(weekly/biweekly/monthly)를 계산하는 곳은 여기뿐이라, 이 기록이 없으면
   * 소비자는 「보고서가 안 나왔다」와 「원래 오늘 안 도는 타입이다」를 구분할 수 없다.
   * 비용 원장은 대안이 못 된다 — 폴백(codex)이 받은 회차는 Claude 세션 비용이 0이라
   * 원장에 흔적이 없다(2026-08-18 실측: 그때 agy 로 돌던 competitors 는 단 한 번도 없었다).
   * agy 위임 경로는 5단계(2026-10)에 걷었다 — agy 는 폴백으로만 쓴다.
   *
   * plan 1줄 + 타입별 outcome 1줄 append. 그룹 도중 죽어도 「계획 N vs 기록 M」으로
   * 중단이 드러난다 — rate limit이 그룹 전체를 break하는 경로가 정확히 그 모양이라,
   * 그때 뒤쪽 타입은 completed도 skipped도 아닌 무기록으로 사라진다.
   *
   * **결과 줄에도 계획 줄과 같은 `slot` · `trigger` 를 싣는다** — 파일 이름은 쓰는 날의 날짜라 날을 넘긴
   * 재시도의 결과 줄은 다음 날 파일에 들어간다. 예정일이 없으면 읽는 쪽(M12)이 파일 날짜로 대신 읽어
   * 원래 회차를 「기록 없음」으로 본다(2026-10-07 검토 K8).
   *
   * best-effort — 절대 throw하지 않는다(감시 장치가 감시 대상을 죽이면 안 된다).
   */
  private appendAnalysisJournal(schedule: string, record: Record<string, unknown>): void {
    try {
      const dir = path.join(this.workingDir, 'reports', 'pipeline-runs');
      fs.mkdirSync(dir, { recursive: true });
      const slug = schedule.replace(/[^A-Za-z0-9]+/g, '-');
      const todayKST = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      const file = path.join(dir, `${todayKST}-analysis-${slug}.jsonl`);
      const line = JSON.stringify({ ...record, ts: new Date().toISOString() });
      fs.appendFileSync(file, line + '\n', 'utf-8');
    } catch (error) {
      this.logger.warn('analysis journal append 실패(무시)', {
        error: (error as Error).message,
      });
    }
  }

  /**
   * report-log 회차를 연다 — 「쓰는 흐름」 1번. 못 열면 `null` 이고 사유를 남긴다.
   *
   * 못 열었다고 여기서 멈추지 않는다 — 러너 종류는 데이터 작업이 보고서보다 먼저라 러너는
   * 그대로 띄우고, 세션은 프롬프트의 `{{REPORT_OUT}}` 을 못 채워 안 띄운다(남은 `{{` 거부).
   */
  private async openReportRun(type: string, slot: string, trigger: RunTrigger): Promise<ReportRun | null> {
    const t0 = Date.now();
    const r = await this.reportLog('report_log', ['open', '--type', type, '--slot', slot, '--trigger', trigger]);
    const ms = Date.now() - t0;
    if (!r || r.error || typeof r.run_id !== 'string' || typeof r.out !== 'string') {
      const why = String(r?.error ?? '답 없음');
      this.logger.error('report-log 회차를 못 열었습니다', { type, slot, trigger, why, ms });
      errorCollector.add('AssistantScheduler', `회차 열기 실패 (${type} ${slot}): ${why.slice(0, 200)}`);
      return null;
    }
    this.logger.info('report-log 회차 열림', { type, slot, trigger, runId: r.run_id, ms });
    return { runId: r.run_id, out: r.out, type, slot };
  }

  /**
   * 회차가 끝난 모양대로 저장한다 — 「쓰는 흐름」 5번(`commitPlan`). 저장하지 않으면 `null`.
   * 처리한 백엔드를 `--backend` 로 남긴다(세션을 못 띄웠으면 `claude` — 열려던 백엔드).
   */
  private async finishReportRun(
    run: ReportRun | null, end: RunEnd, result: AnalysisRunResult | null,
  ): Promise<any | null> {
    if (!run) return null;
    const runner = !!AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[run.type];
    const plan = commitPlan(end, { runner, empty: outIsEmpty(run.out), produced: result?.produced === true });
    if (!plan) {
      this.logger.info('회차를 지금 저장하지 않음 — 이어받을 예정이거나 러너가 아직 쓰는 중(정리 작업 몫)', {
        type: run.type, slot: run.slot, runId: run.runId, end,
      });
      return null;
    }
    return this.commitReportRun(run, plan.partial, result?.byScript ? 'runner' : result?.servedBy ?? 'claude');
  }

  /**
   * `report_log.py commit` — 쓰기 잠금에 막히면 **한 번 더**, 그래도 실패면 그대로 둔다.
   * 회차가 열린 채 남으므로 정리 작업(`sweep`)이 임시 파일을 받아 저장한다.
   */
  private async commitReportRun(run: ReportRun, partial: boolean, backend: Backend | 'runner'): Promise<any> {
    const discovery = this.config?.analysis.types[run.type]?.discovery;
    if (run.type === 'discovery-improvement') {
      const gate = await gateDiscoveryReport(this.workingDir, run, discovery);
      if (!gate.ok) {
        partial = true;
        this.logger.warn('Discovery acceptance incomplete', { slot: run.slot, errors: gate.errors, unknown: gate.unknown });
      }
    }
    const args = ['commit', '--run', run.runId, '--backend', backend];
    if (partial) args.push('--partial');
    const t0 = Date.now();
    let r = await this.reportLog('report_log', args);
    if (r?.error && isLockError(r)) {
      this.logger.warn('회차 저장이 잠금에 막힘 — 한 번 더', { runId: run.runId, error: r.error });
      r = await this.reportLog('report_log', args);
    }
    if (!r || r.error) {
      const why = String(r?.error ?? '답 없음');
      this.logger.error('회차 저장 실패 — 정리 작업(sweep)이 받는다', { runId: run.runId, why });
      errorCollector.add('AssistantScheduler', `회차 저장 실패 (${run.type} ${run.slot}): ${why.slice(0, 200)}`);
      return r ?? { error: why };
    }
    this.logger.info('회차 저장', { runId: run.runId, status: r.status, partial, backend, commit: r.commit, ms: Date.now() - t0 });
    // 권고 등록은 저장 뒤 따로 돈다 — 실패해도 저장은 그대로라 결과에 키로만 온다. 남기지 않으면 처리
    // 제안이 조용히 안 생긴다(2026-10-07 검토 W3).
    if (r.register_error) {
      errorCollector.add('AssistantScheduler',
        `권고 등록 실패 (${run.type} ${run.slot}): ${String(r.register_error).slice(0, 200)} — 처리 제안이 안 생김`);
    }
    if (run.type === 'discovery-improvement' && !partial && r.status === 'complete') {
      const publication = await publishDiscoveryRound(run.slot, discovery);
      if (publication !== 'disabled') {
        this.appendAnalysisJournal('saturday-00:00', { kind: 'discovery-publication', slot: run.slot, status: publication });
      }
      if (publication === 'failed') {
        this.logger.error('Discovery publication failed', { slot: run.slot });
        errorCollector.add('AssistantScheduler', `주간 시험 페이지 갱신 실패 (${run.slot})`);
      } else if (publication === 'lab-failed') {
        this.logger.error('Lab discovery evidence refresh failed', { slot: run.slot });
        errorCollector.add('AssistantScheduler',
          `Lab B2A 증빙 갱신 실패 (${run.slot}). 공개 등재 조회와 설치 파일 대조 기록을 확인해 주세요. 이전 증빙은 유지됩니다.`);
      }
    }
    return r;
  }

  /**
   * 분석 그룹 한 번. `origin` 이 예정일과 시작 방식이다 — 예약이면 그 그룹의 예약 발화
   * 시각(`nextFire`)의 한국 날짜와 `scheduled`, 수동이면 오늘과 `manual`.
   */
  private async runAnalysisGroup(
    schedule: string, types: string[], origin: { slot: string; trigger: RunTrigger },
  ): Promise<void> {
    if (!this.config) return;

    const isDaily = schedule.startsWith('daily');
    const defaults = this.config.analysis.defaults;
    const completedTypes: string[] = [];
    const skippedTypes: { type: string; reason: string }[] = [];
    const timedOutTypes: string[] = [];
    /** 세션이 두 번 다 되묻고 끝나 산출물이 없는 타입 — 종료 메시지에 그대로 적는다. */
    const noOutputTypes: string[] = [];
    /**
     * 실패로 끝난 종류와 그 까닭 — 재시도 없는 한도 · 던진 한도 · 세션 오류 · 오류. 임시 파일이 비면
     * report-log 는 정상 「변경 없음」과 같은 `no-output` 으로 닫으므로, 실패는 여기서 따로 적는다
     * (완료 메시지 「❌ 실패」 줄 · 「시스템 이슈」 · 2026-10-07 검토 W4). 타임아웃은 제 줄이 있다.
     */
    const failedOf = new Map<string, string>();
    /** 종류마다 처리 백엔드 · 저장 결과 — 완료 메시지에서 이름 옆에 붙인다(`saveTag`). */
    const servedOf = new Map<string, Backend | undefined>();
    const saveOf = new Map<string, string>();
    // `sessionId` 가 있으면 그 세션을 이어받고(리미트에 걸린 당사자), 없으면 새로
    // 돌린다(중단 때문에 **아예 못 돈** 뒤쪽 타입). 둘을 한 큐에 담아야 중단과
    // 재개가 대칭이 된다 — 예전에는 당사자만 큐에 들어가서, 뒤쪽 타입은 재시도
    // 대상에도 안 들고 저널에도 안 남아 그 주 산출물이 통째로 사라졌다.
    // 칸마다 회차를 들고 간다 — 재시도 · 이어받기 · 다른 날 재시도가 같은 회차를 쓴다.
    const failedRetryTypes: RetryEntry[] = [];
    /** 중단 때문에 못 돈 타입 — 종료 메시지에 그대로 적는다. */
    const deferredTypes: string[] = [];
    /** 앞 종류의 재시도를 기다리는 `afterGroup` 종류 — 재시도 큐 맨 뒤에 붙인다. */
    const waitingTypes: RetryEntry[] = [];
    /** 뒤쪽 타입까지 미루고 그룹을 끊었나 — 폴백도 못 받을 때만 참이다. */
    let stopGroup = false;
    /** 리미트 해제 시각(epoch sec) — 있으면 재시도를 그 시각 기준으로 잡는다. */
    let limitResetsAt: number | undefined;

    // Filter by cadence (weekly / biweekly / monthly)
    const today = new Date();
    const runnableTypes = types.filter(type => {
      const decision = this.shouldRunToday(type, today);
      if (!decision.run) {
        skippedTypes.push({ type, reason: decision.reason || 'cadence' });
        this.logger.info(`Cadence skip: ${type}`, { reason: decision.reason });
        return false;
      }
      return true;
    });

    if (skippedTypes.length > 0) {
      this.logger.info(`Cadence filter: ${runnableTypes.length}/${types.length} types will run`, {
        skipped: skippedTypes.map(s => `${s.type} (${s.reason})`).join('; '),
      });
    }

    // 계획을 먼저 박는다 — 그룹 도중 죽어도 「몇 종 하려 했나」가 남아야
    // 「스케줄러가 안 돌았다」와 「돌다 끊겼다」를 구분할 수 있다.
    this.appendAnalysisJournal(schedule, {
      kind: 'plan',
      schedule,
      slot: origin.slot,
      trigger: origin.trigger,
      planned: runnableTypes,
      skipped: skippedTypes,
    });

    // **종류마다 시작 · 끝 · 앞 종류와의 틈을 out 로그에 남긴다**(12/08) — 그룹이 기준 시간을 넘겼을 때 넘친 시간이
    // 어느 종류의 어느 단계(회차 열기 · 러너 · 토큰 대기 · 세션 · 저장)에 있었는지 로그만으로 가르려고.
    const group0 = Date.now();
    let prevEnd = group0;
    const typeMs: Record<string, number> = {};
    this.logger.info('분석 그룹 시작', { schedule, slot: origin.slot, trigger: origin.trigger, planned: runnableTypes });

    for (const type of runnableTypes) {
      const typeConfig = this.config.analysis.types[type];
      const maxRetries = (typeConfig?.maxRetries as number | undefined)
        ?? defaults.maxRetries ?? 2;

      // **막혀도 나머지는 간다**(2026-12-26) — 한도가 그룹을 통째로 끊던 동안 모델이 필요 없는 자료 갱신과 백업까지
      // 월요일로 밀렸다. 스크립트 종류는 계속 돌리고 나머지만 여기서 재시도 큐에 넣는다. 다이제스트는 아래 줄이 맡는다.
      if (typeConfig?.afterGroup !== true && groupStepAfterLimit(typeConfig, stopGroup) === 'defer') {
        deferredTypes.push(type);
        failedRetryTypes.push({ type, run: await this.openReportRun(type, origin.slot, origin.trigger) });
        continue;
      }

      // **그 주 보고서를 모으는 종류는 앞 종류의 재시도를 기다린다**(2026-11-09) — 지금 돌면 재시도로
      // 늦게 나올 보고서가 빠진 다이제스트가 된다. 회차는 지금 연다(뒤쪽 타입을 미룰 때와 같은 까닭).
      if (typeConfig?.afterGroup === true && failedRetryTypes.length > 0) {
        this.logger.info('분석 종류를 앞 종류 재시도 뒤로 미룸', {
          type, reason: 'afterGroup — 앞 종류가 재시도 대기', waitingFor: failedRetryTypes.map((f) => f.type),
        });
        waitingTypes.push({ type, run: await this.openReportRun(type, origin.slot, origin.trigger) });
        continue;
      }

      const type0 = Date.now();
      this.logger.info('분석 종류 시작', {
        type, order: `${runnableTypes.indexOf(type) + 1}/${runnableTypes.length}`,
        sincePrevMs: type0 - prevEnd, sinceGroupMs: type0 - group0,
      });

      // 회차는 첫 시도 전에 한 번 연다 — 같은 종류의 다음 시도(타임아웃 · 오류 재시도)는
      // 같은 회차를 다시 쓴다. 열기가 실패했으면 다음 시도에서 다시 연다.
      let run: ReportRun | null = null;
      /** 시도들이 끝난 모양과 마지막 결과 — 루프를 나온 뒤 저장을 가른다(`finishReportRun`). */
      let end: RunEnd = 'failed';
      let last: AnalysisRunResult | null = null;
      let succeeded = false;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          run = run ?? await this.openReportRun(type, origin.slot, origin.trigger);
          const result = await this.runSingleAnalysis(type, undefined, false, { slot: origin.slot, run, modelBlocked: stopGroup });
          last = result;

          if (result.timedOut) {
            if (attempt < maxRetries) {
              this.logger.warn(`Analysis ${type} timed out, retry ${attempt + 1}/${maxRetries}`);
              continue; // Retry with fresh session (same WebFetch may hang again on resume)
            }
            this.logger.error(`Analysis ${type} timed out after ${attempt + 1} attempts`);
            errorCollector.add('AssistantScheduler', `분석 타임아웃 (${type}): ${maxRetries}회 재시도 후 포기`);
            timedOutTypes.push(type);
            this.appendAnalysisJournal(schedule, {
              kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'timeout', runId: run?.runId,
            });
            break;
          }

          if (result.rateLimited) {
            this.logger.warn(`Analysis ${type} hit session limit`);
            // Daily: 기본 no retry (data-sync 등) — 단, retryOnLimit=true면 +1h 단발 예약 재시도 1회 허용
            //        (2026-06-24: API 529·타임아웃으로 데일리 통째 누락 방지. 단발 지연 재시도라 7-spawn 사고와 무관)
            // Weekly: 기본 retry (retryOnLimit=false면 차단)
            const shouldRetry = typeConfig?.retryOnLimit === true
              || (!isDaily && typeConfig?.retryOnLimit !== false);
            // 세션 id 가 없으면(init 전에 죽은 회차 — 2026-04-24 처럼 CLI 가 3초 만에
            // rc=1 로 끝나는 모양) 이어받을 것이 없으니 **새로** 돌린다. 예전에는
            // 이 경우 큐가 비어 그 타입이 조용히 빠졌다.
            if (shouldRetry) {
              failedRetryTypes.push(result.sessionId
                ? { type, sessionId: result.sessionId, run }
                : { type, run });
              end = 'resume';
            }
            // **뒤쪽 타입도 같은 큐에 넣는다.** 리미트는 그룹 전체를 끊는데
            // 재시도는 당사자만 돌리던 비대칭이 2026-08-22에 보고서 4종을
            // 통째로 날렸다(kg-regression 광역 게이트 포함). 못 돈 것은
            // 「나중에 돌 것」이지 「없던 일」이 아니다.
            // 못 돈 뒤쪽 타입의 회차도 지금 연다(예정일 · 시작 방식은 이 그룹 것) — 재시도가 그
            // 회차를 쓰고, 재시작으로 재시도 예약이 사라져도 열린 회차가 남아 정리 작업(sweep)이
            // 그 공백을 기록한다.
            // **단 폴백이 받을 수 있으면 안 미룬다**(2026-11-09) — 뒤쪽 타입은 시작할 때 「Claude 막힘」을
            // 보고 codex 로 간다(`spawnOrFallback`). 늘 미루던 동안 11-07 주간 한도에서 13종이 58시간
            // 기다렸다. codex 도 막혔으면 예전 그대로 미루고 끊는다 — 돌려 봐야 곧장 실패하고, 러너를
            // 미리 띄우는 종류는 재시도 때 러너를 한 번 더 띄운다.
            const fb0 = Date.now();
            // 크레딧 칸도 받으면 열린 것 — 재시도 문(`retryHeld`)과 같은 기준(12/21, GPT 만 보던 동안 기준이 둘로 갈렸다)
            const fallbackOpen = shouldRetry ? (await this.analysisFallbackOpen()) || this.creditOpen() : true;
            if (shouldRetry) this.logger.info('분석 한도 — 폴백이 받을 수 있나 확인', { type, fallbackOpen, ms: Date.now() - fb0 });
            if (shouldRetry && !fallbackOpen) {
              stopGroup = true;   // 뒤쪽 종류는 고리 머리에서 가른다
            }
            if (result.resetsAt) limitResetsAt = result.resetsAt;
            if (!shouldRetry) failedOf.set(type, '한도 · 재시도 없음');
            this.appendAnalysisJournal(schedule, {
              kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'rate_limited',
              sessionId: result.sessionId, willRetry: shouldRetry,
              deferred: stopGroup
                ? runnableTypes.slice(runnableTypes.indexOf(type) + 1).filter((t) => !scriptFirstOn(this.config!.analysis.types[t])) : [],
              runId: run?.runId,
            });
            break; // 이 타입의 시도를 끝낸다 — 그룹을 끊을지는 아래 `stopGroup`
          }

          if (result.noOutput) {
            // 되묻고 두 번 끝난 회차 — 「완료」가 아니다. 다음 타입으로 넘어간다
            // (리미트가 아니라 그룹을 끊을 이유가 없다).
            noOutputTypes.push(type);
            end = 'no-output';
            this.appendAnalysisJournal(schedule, {
              kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'no-output', sessionId: result.sessionId, runId: run?.runId,
            });
            break;
          }

          if (result.failed) {
            // 오류로 끝나고 낸 것이 없는 회차 — 「완료」가 아니다(W4). 재시도는 예전처럼 안 한다.
            failedOf.set(type, `세션 오류 ${result.failed}`);
            this.appendAnalysisJournal(schedule, {
              kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'error',
              error: `세션 ${result.failed}`, sessionId: result.sessionId, runId: run?.runId,
            });
            break;
          }

          succeeded = true;
          end = 'completed';
          completedTypes.push(type);
          this.appendAnalysisJournal(schedule, {
            kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'completed', runId: run?.runId,
          });
          break;
        } catch (error) {
          const msg = (error as Error).message || '';
          if (isRateLimitText(msg)) {
            this.logger.warn(`Analysis ${type} hit rate limit, stopping group`);
            failedOf.set(type, '한도(던짐)');
            this.appendAnalysisJournal(schedule, {
              kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'rate_limited', viaThrow: true, runId: run?.runId,
            });
            break;
          }
          if (attempt < maxRetries) {
            this.logger.warn(`Analysis ${type} failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying`, { error: msg });
            continue;
          }
          // 「시스템 이슈」는 저장 뒤에 한 줄로 — 저장 상태까지 같이 적는다(아래).
          failedOf.set(type, `오류 — ${msg.slice(0, 160)}`);
          this.logger.error(`Analysis failed for type: ${type}`, error);
          this.appendAnalysisJournal(schedule, {
            kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'error', error: msg.slice(0, 300), runId: run?.runId,
          });
          break;
        }
      }

      // **결과대로 저장한다** — 완료는 그대로 · 이어받을 예정이면 안 함 · 마지막 시도까지 실패면
      // `--partial` · 되물음은 비었으면 report-log 가 `no-output` 으로 닫는다(`commitPlan`).
      const save0 = Date.now();
      const saved = await this.finishReportRun(run, end, last);
      servedOf.set(type, last?.servedBy);
      saveOf.set(type, saveTag(run, saved, end));
      prevEnd = Date.now();
      typeMs[type] = prevEnd - type0;
      this.logger.info('분석 종류 끝', { type, end, ms: typeMs[type], saveMs: prevEnd - save0, runId: run?.runId });
      const failedWhy = failedOf.get(type);
      if (failedWhy) {
        errorCollector.add('AssistantScheduler',
          `분석 실패 (${type} ${origin.slot}): ${failedWhy} · ${saveOf.get(type)}`);
      }

    }
    // 기다리던 종류는 재시도 큐 맨 뒤 — 앞 종류의 재시도가 끝난 뒤에 돈다.
    failedRetryTypes.push(...waitingTypes);
    this.logger.info('분석 그룹 끝', { schedule, slot: origin.slot, totalMs: Date.now() - group0, typeMs });

    // data-sync(daily-00:00)=야간, data-sync-noon(daily-12:00)=정오. 둘 다 startsWith('daily').
    const label = !isDaily ? '주간 분석' : (schedule === 'daily-12:00' ? '정오 동기화' : '야간 동기화');
    // 이름 옆에 Claude 가 아닌 처리 백엔드와 저장 결과 — 「돌았다」 와 「저장됐다」 를 한 줄에서 가른다.
    // 실패한 종류는 그 앞에 까닭.
    // 「저장 complete」는 잘 된 것이라 안 붙인다(배관 정보 — 2026-11-30 실장 결정 「문구반영 — 매일까지」)
    const tagged = (ts: string[]) => ts.map((t) => {
      const bits = [failedOf.get(t), servedOf.get(t), saveOf.get(t)].filter((b) => b && b !== 'claude' && b !== '저장 complete');
      return bits.length > 0 ? `${t}(${bits.join(' · ')})` : t;
    }).join(', ');
    // **동기화가 다 잘 됐으면 DM 을 안 보낸다**(같은 결정) — 하루 두 번 「잘 됐다」만 오던 소식이다. 문제가 있을 때만
    // 세나 말투 머리로 보낸다. 주간 분석은 그대로 보낸다
    const quiet = isDaily && syncAllGood({
      failed: failedOf.size, timedOut: timedOutTypes.length, noOutput: noOutputTypes.length,
      // 한도로 미룬 것과 앞 종류를 기다리는 것은 모두 재시도 큐에 들어 저절로 다시 돈다 — 손대실 것이 없다(12/24 알림 가르기).
      // 재시도까지 실패하면 그때 알린다(`runAnalysisRetry`)
      deferred: 0, waiting: 0, saves: completedTypes.map((t) => saveOf.get(t)),
    });
    const head = isDaily ? `📊 ${label}에서 확인하실 게 있어요\n완료` : `📊 ${label} 완료`;
    const parts = [`${head}: ${tagged(completedTypes) || '(없음)'}`];
    if (failedOf.size > 0) {
      parts.push(`❌ 실패: ${tagged([...failedOf.keys()])}`);
    }
    if (timedOutTypes.length > 0) {
      parts.push(`⏱️ 타임아웃: ${tagged(timedOutTypes)}`);
    }
    if (noOutputTypes.length > 0) {
      parts.push(`🫥 산출물 없음(세션이 되묻고 끝남): ${tagged(noOutputTypes)}`);
    }
    if (skippedTypes.length > 0) {
      parts.push(`⏭️ 이번 주기는 건너뜀: ${skippedTypes.map(s => s.type).join(', ')}`);
    }
    // **계획을 기준으로 보고한다.** 「완료 5 · 스킵 5」만 적으면 계획이 10종이었다는
    // 것을 읽는 사람이 산술해서 알아내야 한다 — 2026-08-22에 4종이 그렇게 조용히
    // 빠졌다. 못 돈 것은 못 돌았다고 적는다.
    // 모으는 종류도 그룹이 막혔으면 못 돈 것이다 — 「재시도 뒤에」 줄은 막히지 않은 그룹에서만 뜻이 맞는다
    const notRun = stopGroup ? [...deferredTypes, ...waitingTypes.map((w) => w.type)] : deferredTypes;
    if (notRun.length > 0) {
      parts.push(`🚧 중단으로 미실행: ${notRun.join(', ')}`);
    }
    if (waitingTypes.length > 0 && !stopGroup) {
      parts.push(`⏸ 앞 종류 재시도 뒤에 실행: ${waitingTypes.map((w) => w.type).join(', ')}`);
    }
    if (quiet) this.logger.info(`${label} 잘 끝남 — DM 안 보냄`, { completed: completedTypes, skipped: skippedTypes.length });
    else await this.sendMessage(parts.join('\n')).catch(() => {});

    // 밤 데일리 회차(`daily-22:00` 등, 낮 회차 제외)가 끝나면 방금 등록된 처리 제안을
    // 1시간 주기 타이머를 기다리지 않고 곧장 밤 검토 시간대에 태운다.
    if (isDaily && schedule.toLowerCase() !== 'daily-12:00' && this.config?.actions?.enabled && reportLogAvailable()) {
      const a = this.config.actions;
      const window = parseWindow(a.reviewWindow ?? '23:00-00:50');
      const now = new Date();
      void this.actionPipeline.tick({
        review: !!a.nightlyReview, window, workingDay: this.isActionsWorkingDay(window, now),
      }, now);
    }

    // Schedule retry for session-limit failures
    if (failedRetryTypes.length > 0) {
      // 해제 시각을 받았으면 그 시각 +5분에 잡는다. 없으면 종전대로 다음 정시+5분
      // (근거가 없는 값이라 폴백으로만 남긴다). 어느 쪽이든 최소 1분은 띄우고,
      // 데일리 스케줄은 새벽 쿼터 보호 구간(00:50~06:05)을 피해 06:05 뒤로 미룬다.
      const rawRetryTime = limitResetsAt
        ? new Date(Math.max(Date.now() + 60_000, limitResetsAt * 1000 + 5 * 60_000))
        : this.getNextHourPlus5Min();
      const retryTime = clampDailyRetryTime(schedule, rawRetryTime);
      const retryTypes = failedRetryTypes.map(f => f.type);

      this.logger.info('Scheduling retry for session-limited types', {
        types: retryTypes,
        retryTime: retryTime.toISOString(),
        via: limitResetsAt ? 'resetsAt' : 'next-hour',
      });
      const deferredNote = deferredTypes.length > 0
        ? ` (중단으로 미실행 ${deferredTypes.length}종 포함)` : '';
      this.quietNews(
        `⏳ 세션 리미트 초과: ${retryTypes.join(', ')}${deferredNote}`
        + ` → ${retryTime.toLocaleTimeString('ko-KR')} 재시도 예정`,
      );

      this.scheduleAnalysisRetry(schedule, origin, failedRetryTypes, retryTime);
    }
  }

  /**
   * 한도로 멈춘 그룹의 재시도를 예약한다 — 큐의 칸마다 회차를 같이 들고 간다.
   *
   * **설정을 다시 읽어도 안 지운다**(`analysisRetryTimers` · 2026-10-07 검토 K2). 예전에는 그룹
   * 타이머 맵에 `retry-<스케줄>` 칸으로 두어 설정 저장마다 지워졌고 `scheduleAll` 은 정규 그룹만
   * 다시 걸어, 열린 회차를 6시간 뒤 정리 작업이 반쪽으로 닫았다. 칸 이름도 스케줄 하나에 하나라
   * 같은 스케줄 재시도가 둘이면 앞엣것이 장부에서 빠졌다.
   */
  private scheduleAnalysisRetry(
    schedule: string, origin: { slot: string; trigger: RunTrigger }, queue: RetryEntry[], retryTime: Date,
  ): void {
    // **계획을 먼저 파일에 남긴다**(2026-10-14) — 타이머만 있던 동안 재시작이 그 재시도를 지웠다.
    const plan: RetryPlan = {
      id: `${schedule}:${origin.slot}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      schedule, origin, queue, due: retryTime.getTime(),
    };
    this.saveRetryPlans([...this.loadRetryPlans(), plan]);
    this.armRetryPlan(plan);
  }

  /** 파일의 계획들. 깨졌거나 없으면 빈 목록(안 던진다). */
  private loadRetryPlans(): RetryPlan[] {
    try {
      const raw = JSON.parse(fs.readFileSync(analysisRetryFile(), 'utf-8'));
      const plans = Array.isArray(raw?.plans) ? raw.plans : [];
      return plans.filter((p: any) => p && typeof p.id === 'string' && typeof p.schedule === 'string'
        && typeof p.due === 'number' && Array.isArray(p.queue) && p.origin && typeof p.origin.slot === 'string');
    } catch {
      return [];
    }
  }

  /** 임시 파일에 쓰고 바꿔 끼운다 — 비면 파일을 지운다. 실패해도 던지지 않는다(타이머는 그대로 돈다). */
  private saveRetryPlans(plans: RetryPlan[]): void {
    const file = analysisRetryFile();
    try {
      if (plans.length === 0) { fs.rmSync(file, { force: true }); return; }
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, plans }, null, 2), 'utf-8');
      try {
        fs.renameSync(tmp, file);
      } catch {
        fs.writeFileSync(file, fs.readFileSync(tmp, 'utf-8'), 'utf-8');
        fs.rmSync(tmp, { force: true });
      }
    } catch (err) {
      this.logger.warn('한도 재시도 계획을 못 적었습니다 — 재시작하면 이 재시도는 사라집니다', err);
    }
  }

  /** 계획을 파일에서 꺼낸다(돌리기 **전에** — 재시도는 한 번뿐이라 도중에 죽어도 두 번 안 돈다). */
  private takeRetryPlan(id: string): RetryPlan | null {
    const plans = this.loadRetryPlans();
    const plan = plans.find((p) => p.id === id) ?? null;
    if (plan) this.saveRetryPlans(plans.filter((p) => p.id !== id));
    const t = this.analysisRetryTimers.get(id);
    if (t) { t.stop('taken'); this.analysisRetryTimers.delete(id); }
    return plan;
  }

  /** 계획 하나에 타이머를 건다. 때가 되면 Claude 가 풀렸을 때만 돌린다 — 막혀 있으면 회복을 기다린다. */
  private armRetryPlan(plan: RetryPlan): void {
    const prev = this.analysisRetryTimers.get(plan.id);
    if (prev) prev.stop('rearm');
    const timer: Task = once({
      name: retryTaskName(plan.schedule),
      ms: Math.max(0, plan.due - Date.now()),
      run: () => this.fireRetryPlan(plan.id, timer, '예약 시각'),
    });
    this.analysisRetryTimers.set(plan.id, timer);
  }

  /** 때가 지난 계획 하나를 지금 돌린다 — 0ms 예약으로 감싸 예약 시각에 돈 것과 같이 기록한다. 끝날 때까지 기다린다. */
  private runRetryPlanNow(plan: RetryPlan, why: string, nowMs: number): Promise<boolean | RunFailure> {
    return new Promise((resolve) => {
      const timer: Task = once({
        name: retryTaskName(plan.schedule),
        ms: 0,
        run: () => {
          const r = this.fireRetryPlan(plan.id, timer, why, nowMs);
          void r.then(resolve, () => resolve(false));
          return r;
        },
      });
    });
  }

  /**
   * 공통 장치가 부르는 재시도 한 회차 — 돌리는 동안이 그 이름의 「실행 중」으로 남아 점검기의 「오래 돎」이 본다.
   * 다시 걸리지 않았으면 끝난 까닭을 남긴다(`done` 돌림, `skipped` 안 돌림) — 한 번뿐인 예약이라 까닭이 없으면
   * 점검기가 「사라진 타이머」로 잡는다. 재시도가 던지면 실패로 기록해 「연속 실패」가 본다.
   */
  private async fireRetryPlan(id: string, timer: Task, why: string, nowMs?: number): Promise<boolean | RunFailure> {
    if (this.analysisRetryTimers.get(id) === timer) this.analysisRetryTimers.delete(id);
    let r: boolean | RunFailure = false;
    try {
      r = await this.runRetryPlanIfClear(id, why, nowMs);
    } finally {
      if (!this.analysisRetryTimers.has(id)) timer.stop(r === false ? 'skipped' : 'done');
    }
    return r;
  }

  /**
   * 때가 된 계획 하나를 돌린다 — **Claude 가 막혀 있으면 안 돌리고 파일에 둔다**(회복 타이머가
   * `onEngineRecover` 로 다시 부른다). 막힌 채 돌리면 한 번뿐인 재시도를 헛되이 쓴다.
   * 또한 데일리 재시도가 새벽 쿼터 보호 구간에 깨어나면 06:05 로 미룬다.
   */
  private async runRetryPlanIfClear(id: string, why: string, nowMs: number = Date.now()): Promise<boolean | RunFailure> {
    if (await this.retryHeld()) {
      this.logger.info(`한도 재시도를 미룹니다 — Claude 가 아직 막혀 있음 (${why})`, { id });
      return false;
    }
    const plans = this.loadRetryPlans();
    const peek = plans.find((p) => p.id === id);
    if (!peek) return false;
    // 러너 종이 든 계획은 Claude 를 쓸 수 있을 때만(`retryWaitsForClaude`) — 회복 때 `onEngineRecover` 가 다시 부른다
    if (retryWaitsForClaude(peek.queue, this.claudeUnavailable())) {
      // 러너 종만 남겨 기다리고 나머지는 새 계획으로 바로 — 그 계획은 이 함수를 다시 지나 GPT, 크레딧이 받는다(12/21)
      const { runners, rest } = splitRunnerQueue(peek.queue);
      peek.queue = runners;
      // 회복 신호를 놓쳐도 묻히지 않게 30분 뒤에 다시 본다(타이머 없이 두면 재시작 때까지 묻힌다)
      peek.due = nowMs + RUNNER_RETRY_RECHECK_MS;
      this.saveRetryPlans(plans);
      this.armRetryPlan(peek);
      this.logger.info(`한도 재시도를 미룹니다 — 러너 종이라 Claude 를 기다림 (${why})`, {
        id, types: peek.queue.map((e) => e.type), due: new Date(peek.due).toISOString(),
      });
      // 새 계획은 위에서 고친 계획을 파일에 적은 **뒤에** — 앞에 두면 위 저장이 옛 목록으로 덮어 새 계획이 파일에서 빠진다
      if (rest.length > 0) {
        this.logger.info('한도 재시도를 나눕니다 — 나머지는 지금(GPT, 크레딧이 받음)', { id, now: rest.map((e) => e.type) });
        this.scheduleAnalysisRetry(peek.schedule, peek.origin, rest, new Date(nowMs));
      }
      return false;
    }
    const clamped = clampDailyRetryTime(peek.schedule, new Date(nowMs));
    if (clamped.getTime() > nowMs) {
      peek.due = clamped.getTime();
      this.saveRetryPlans(plans);
      this.armRetryPlan(peek);
      this.logger.info(`한도 재시도를 새벽 쿼터 보호 구간 뒤(06:05)로 미룹니다 (${why})`, { id, due: clamped.toISOString() });
      return false;
    }
    const plan = this.takeRetryPlan(id);
    if (!plan) return false;
    try {
      await this.runAnalysisRetry(plan.schedule, plan.origin, plan.queue);
    } catch (error) {
      this.logger.error('Analysis retry failed', { schedule: plan.schedule, error });
      return { ok: false, code: 'threw' };
    }
    return true;
  }

  /**
   * 기동 때 파일의 계획을 다시 건다 — 때가 안 됐으면 타이머, 지났으면 Claude 가 풀렸을 때 지금 돌린다.
   * 막혀 있으면 파일에 둔다(회복 때 `runDueAnalysisRetries`).
   */
  async rearmAnalysisRetries(now: number = Date.now()): Promise<void> {
    await this.requeueInterruptedRuns(now).catch((err) =>
      this.logger.warn('재시작으로 끊긴 분석 회차를 못 찾았습니다(무시)', { error: (err as Error)?.message }));
    const plans = this.loadRetryPlans();
    if (plans.length === 0) return;
    this.logger.info('한도 재시도 계획을 다시 겁니다', { plans: plans.map((p) => [p.id, new Date(p.due).toISOString()]) });
    for (const p of plans) if (p.due > now) this.armRetryPlan(p);
    await this.runDueAnalysisRetries('기동', now);
  }

  /**
   * 한도 재시도를 아직 못 돌리나 — **Claude 가 막혔고 GPT 폴백도 못 받을 때만**(2026-12-07 실장님 「claude, gpt, gemini 어느
   * 하나라도 사용량이 남아있다면(크레딧 포함), 적절히 폴백」). 그전에는 Claude 만 봐서, GPT 가 먼저 풀려도 13종 보고서가
   * Claude 주간 회복까지 기다렸다(11/07 58시간). 폴백이 받으면 재시도는 `spawnOrFallback` 의 GPT 칸으로 간다.
   */
  /**
   * 기동 때 — 봇 재시작으로 끊긴 러너 분석 회차를 같은 회차 그대로 재시도 대기열에 넣는다(`interruptedRuns`, 2026-12-12 실장님 결정
   * 정오해설고침 「둘다」). 기록 파일에 `requeue` 줄을 먼저 남겨 한 회차는 한 번만 넣는다. 정리 작업보다 앞(6시간 안)만 본다.
   */
  private async requeueInterruptedRuns(now: number): Promise<void> {
    const since = kstDate(new Date(now - 2 * 86_400_000));
    const runs = await this.reportLog('report_log', ['runs', '--since', since]);
    if (!Array.isArray(runs)) return;
    const queued = new Set(this.loadRetryPlans().flatMap((p) => p.queue.map((e) => e.run?.runId)).filter((x): x is string => !!x));
    const found = interruptedRuns(runs, this.readAnalysisJournals(now, 3), queued, now, RUN_SWEEP_OLDER_THAN_HOURS * 3_600_000);
    if (found.length === 0) return;
    const groups = new Map<string, InterruptedRun[]>();
    for (const f of found) {
      const k = `${f.schedule}|${f.slot}|${f.trigger}`;
      groups.set(k, [...(groups.get(k) ?? []), f]);
    }
    for (const g of groups.values()) {
      const { schedule, slot, trigger } = g[0];
      const queue: RetryEntry[] = g.map((f) => ({
        type: f.type, run: { runId: f.runId, out: path.join(reportLogState(), 'tmp', `${f.runId}.md`), type: f.type, slot: f.slot },
      }));
      for (const f of g) {
        this.appendAnalysisJournal(schedule, { kind: 'requeue', slot, trigger, type: f.type, runId: f.runId, why: 'restart' });
      }
      this.logger.warn('재시작으로 끊긴 분석 회차를 재시도 대기열에 넣습니다', { schedule, slot, types: g.map((f) => f.type) });
      errorCollector.add('AssistantScheduler', `재시작으로 끊긴 분석 회차 다시 잇기 (${g.map((f) => f.type).join(', ')} ${slot})`);
      this.scheduleAnalysisRetry(schedule, { slot, trigger }, queue, new Date(now));
    }
  }

  /** 최근 `days` 일의 분석 기록 파일 줄 — 파일 이름의 날짜는 쓴 날(예정일이 아님)이라 며칠을 함께 읽는다. 못 읽은 줄은 건너뜀. */
  private readAnalysisJournals(now: number, days: number): Record<string, unknown>[] {
    const dir = path.join(this.workingDir, 'reports', 'pipeline-runs');
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < days; i++) {
      const day = kstDate(new Date(now - i * 86_400_000));
      let names: string[] = [];
      try {
        names = fs.readdirSync(dir).filter((n) => n.startsWith(`${day}-analysis-`) && n.endsWith('.jsonl'));
      } catch {
        return out;
      }
      for (const n of names) {
        let text = '';
        try { text = fs.readFileSync(path.join(dir, n), 'utf-8'); } catch { continue; }
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try { out.push(JSON.parse(line)); } catch { /* 깨진 줄 */ }
        }
      }
    }
    return out;
  }

  /** 러너 종의 Claude 1차를 지금 못 띄우나 — `spawnOrFallback` 과 같은 기준(막힘, 구독 멈춤, 크레딧 물길이 닫힘). 실장님 작업 중
   *  보류(`busy-hold.ts`)는 넘길 곳이 있는 일에만 걸려 러너 종에는 안 본다(2026-12-17). */
  private claudeUnavailable(): boolean {
    const blocked = engineState.isBlocked('claude') || !!claudeSubscriptionStop();
    return blocked && !routeCreditOpen();
  }

  private async retryHeld(): Promise<boolean> {
    // 구독 멈춤(결제 실패 · 해지)도 Claude 막힘이다 — `spawnOrFallback` 과 같은 기준(12/07 독립 검토)
    if (!engineState.isBlocked('claude') && !claudeSubscriptionStop()) return false;
    // GPT 가 받거나 마지막 칸(크레딧)이 받을 수 있으면 돈다 — 크레딧 칸은 한도 계열 실패에만 쓰므로 여기와 같은 조건
    return !(await this.analysisFallbackOpen()) && !this.creditOpen();
  }

  /** 때가 지난 계획을 차례로 돌린다(겹쳐 돌지 않게). Claude 도 GPT 폴백도 막혀 있으면 아무것도 안 한다. */
  async runDueAnalysisRetries(why: string, now: number = Date.now()): Promise<void> {
    if (this.retryBusy) return;
    if (await this.retryHeld()) return;   // 안 돌릴 회차를 예약 기록에 남기지 않는다
    this.retryBusy = true;
    try {
      for (const p of this.loadRetryPlans().filter((x) => x.due <= now)) {
        if (!(await this.runRetryPlanNow(p, why, now)) && (await this.retryHeld())) break;
      }
    } finally {
      this.retryBusy = false;
    }
  }

  /**
   * 큐가 든 회차 중 이미 닫힌 것(정리 작업이 `abandoned` 로 닫았거나 저장된 것)의 번호. 재시도 계획이 Claude 를 며칠 기다리는 동안
   * 6시간 정리 작업이 회차를 닫을 수 있다(12/21). 못 읽으면 빈 집합 — 예전처럼 든 회차를 그대로 쓴다.
   */
  private async closedRunIds(slot: string, queue: RetryEntry[]): Promise<Set<string>> {
    const ids = new Set(queue.map((e) => e.run?.runId).filter((x): x is string => !!x));
    if (ids.size === 0) return new Set();
    try {
      const runs = await this.reportLog('report_log', ['runs', '--since', slot]);
      if (!Array.isArray(runs)) return new Set();
      return new Set(runs.filter((r: any) => ids.has(r?.run_id) && r?.status && r.status !== 'open').map((r: any) => r.run_id));
    } catch {
      return new Set();
    }
  }

  /**
   * 재시도 큐를 돈다. **원래 회차 · 원래 예정일을 그대로 쓴다** — 재시도가 다른 날 돌아도
   * 그 보고서는 원래 예정일의 판이다.
   */
  private async runAnalysisRetry(
    schedule: string, origin: { slot: string; trigger: RunTrigger }, queue: RetryEntry[],
  ): Promise<void> {
    // **재시도 결과도 저널에 남긴다.** 예전에는 재시도가 저널에 아무것도 안
    // 적어서, 감시 검사(M12)가 재시도로 살아난 타입까지 「무기록」으로 셌다.
    const done: string[] = [];
    const failed: string[] = [];
    /** 종류마다 저장 결과 — 재시도 완료 메시지에서 이름 옆에 붙인다. */
    const saveOf = new Map<string, string>();
    /** 한도에 걸린 뒤 못 돌려 다음 재시도 계획으로 넘기는 칸(`retryStepAfterLimit`). */
    const carry: RetryEntry[] = [];
    let limited: 'none' | 'claude' | 'all' = 'none';
    // 기다리는 동안 정리 작업이 닫은 회차는 새로 연다 — 닫힌 회차에 쓰면 저장이 거절된다(12/21)
    const closed = await this.closedRunIds(origin.slot, queue);
    for (let i = 0; i < queue.length; i++) {
      const { type, sessionId } = queue[i];
      if (retryStepAfterLimit(type, limited) === 'carry') { carry.push(queue[i]); continue; }
      // 원래 회차를 못 열었던 칸만 여기서 연다 — 그때만 시작 방식이 `retry` 다.
      let run = queue[i].run && !closed.has(queue[i].run!.runId) ? queue[i].run! : null;
      try {
        this.logger.info(`Retrying analysis: ${type}`, { sessionId, runId: run?.runId });
        run = run ?? await this.openReportRun(type, origin.slot, 'retry');
        // Claude 가 막혀 GPT 가 받을 회차면 이어받기를 버리고 새 회차로 — 이어받는 회차는 폴백하지 않는다(`spawnOrFallback`,
        // 앞 대화가 Claude 쪽에만 있음). 보고서는 회차 임시 파일에 다시 쓰므로 두 번 쓰여도 마지막 것이 남는다(12/07)
        const resumeSid = sessionId && (engineState.isBlocked('claude') || claudeSubscriptionStop()) ? undefined : sessionId;
        const r = await this.runSingleAnalysis(type, resumeSid, false, { slot: origin.slot, run });
        const outcome = r.rateLimited ? 'rate_limited'
          : r.timedOut ? 'timeout'
          : r.noOutput ? 'no-output'
          : r.failed ? 'error'
          : 'completed';
        (outcome === 'completed' ? done : failed).push(type);
        this.appendAnalysisJournal(schedule, {
          kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome, viaRetry: true,
          ...(r.failed ? { error: `세션 ${r.failed}` } : {}), sessionId: r.sessionId, runId: run?.runId,
        });
        // 재시도 뒤에는 더 이어받지 않는다 — 또 막혀도 마지막 시도로 보고 `--partial` 로 저장한다.
        const end: RunEnd = outcome === 'completed' ? 'completed' : outcome === 'no-output' ? 'no-output' : 'failed';
        const saved = await this.finishReportRun(run, end, r);
        saveOf.set(type, [r.servedBy && r.servedBy !== 'claude' ? r.servedBy : '', saveTag(run, saved, end)]
          .filter(Boolean).join(' · '));
        // 재시도에서도 못 낸 것은 「시스템 이슈」로 — 재시도 완료 메시지에만 있던 것(W4).
        if (outcome !== 'completed') {
          errorCollector.add('AssistantScheduler',
            `분석 재시도 실패 (${type} ${origin.slot}): ${outcome}${r.failed ? ` ${r.failed}` : ''} · ${saveTag(run, saved, end)}`);
        }
        // **또 막히면 남은 칸을 돌리지 않고 다음 계획으로 넘긴다.** 한도가 안 풀린 채 전부 돌리면 그만큼
        // 낭비다. 다만 러너 종(Claude 만)의 한도는 Claude 만 막힌 것이라 다른 엔진이 받는 종은 계속 돌린다(12/21).
        if (r.rateLimited) limited = AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[type] ? 'claude' : 'all';
      } catch (error) {
        failed.push(type);
        this.logger.error(`Retry failed for: ${type}`, error);
        this.appendAnalysisJournal(schedule, {
          kind: 'outcome', slot: origin.slot, trigger: origin.trigger, type, outcome: 'error', viaRetry: true,
          error: ((error as Error).message || '').slice(0, 300), runId: run?.runId,
        });
        saveOf.set(type, saveTag(run, await this.finishReportRun(run, 'failed', null), 'failed'));
        errorCollector.add('AssistantScheduler',
          `분석 재시도 실패 (${type} ${origin.slot}): error — ${((error as Error).message || '').slice(0, 160)} · ${saveOf.get(type)}`);
      }
    }
    // 한도로 못 돌린 칸은 회차를 든 채 다음 재시도 계획으로 — 예전에는 열린 채 두어 6시간 뒤 정리 작업이 `abandoned` 로
    // 닫았다(12/21 4종). 아직 시도 전이라 「한 회차는 재시도 한 번」에 어긋나지 않는다. 러너 종이 든 계획은 Claude 가 풀릴 때까지
    // 기다리고(`retryWaitsForClaude`), 나머지는 GPT, 크레딧이 받는다. 저널에는 `requeue` 로 남겨 재시작 다시 잇기가 겹쳐 넣지 않게 한다.
    if (carry.length > 0) {
      for (const e of carry) {
        this.appendAnalysisJournal(schedule, {
          kind: 'requeue', slot: origin.slot, trigger: origin.trigger, type: e.type, runId: e.run?.runId, why: 'limit',
        });
      }
      this.scheduleAnalysisRetry(schedule, origin, carry, clampDailyRetryTime(schedule, this.getNextHourPlus5Min()));
    }
    // **성공한 것만 완료라고 적는다.** 예전에는 무엇이 어찌 됐든 「재시도 완료」
    // 한 줄이라, 아무 일도 안 한 회차가 성공으로 읽혔다(2026-08-22).
    const tagged = (ts: string[]) => ts.map((t) => (saveOf.get(t) ? `${t}(${saveOf.get(t)})` : t)).join(', ');
    const lines = [`📊 재시도 완료: ${tagged(done) || '(없음)'}`];
    if (failed.length > 0) lines.push(`⚠️ 재시도 실패: ${tagged(failed)}`);
    if (carry.length > 0) {
      lines.push(`🚧 한도로 다음 재시도에 넘김: ${carry.map((e) => e.type).join(', ')}`);
    }
    // 끝내 못 낸 종류가 있으면 알린다 — 시스템 이슈는 다음 날 브리핑 끝에야 보이고, 한도 글이면 종류 이름이 묻힌다(`issue-summary.ts`)
    if (failed.length > 0) await this.sendMessage(lines.join('\n')).catch(() => {});
    else this.quietNews(lines.join('\n'));
  }

  /**
   * 저절로 이어지는 정기 분석의 소식 — DM 없이 로그에만(work-assistant TSK-141.161). 한도로 미룸, 재시도가 다 잘 됨.
   * 재시도까지 실패한 종류가 있으면 DM 으로 가고, 계획이 밀려 안 돌면 PC 작업 점검이 잡는다(`pc-jobs.py` judge_retry_plans).
   */
  private quietNews(text: string): void {
    this.logger.info(`알림 없이 남김 — ${text.replace(/\n/g, ' / ')}`);
  }

  /** Calculate next hour + 5 minutes (retry buffer). */
  private getNextHourPlus5Min(): Date {
    const next = new Date();
    next.setHours(next.getHours() + 1, 5, 0, 0);
    return next;
  }

  /**
   * 예약 세션에 붙는 시스템 프롬프트 한 줄 — **사람이 없다는 것을 모델에게 말한다.**
   *
   * 2026-09-08 분석 모델이 Sonnet 4.6 → Sonnet 5 로 바뀐 뒤 첫 토요일(09-12)에 13종 중
   * 5종이 일을 못 마쳤다. 둘은 프롬프트를 설명문으로 읽고 「what would you like me to
   * do?」로 되물으며 7초 만에 끝났고(도구 0회), 하나는 Edit 가 거부되자 Write 로 안
   * 넘어가고 사용자에게 물었고, 하나는 외부 요인(다우 세션 만료)에 막히자 보고서 없이
   * 끝났다. **전부 `subtype: success`.** 09-09 자정(#35)과 같은 유형이다.
   *
   * 제목+설명문으로 시작하는 프롬프트에서만 났고 명령문으로 시작하는 프롬프트는 전부
   * 정상이었다 — 그러나 같은 모양이라도 통과한 것이 있어 확률적이다. 프롬프트마다
   * 첫 줄을 고치는 대신 여기서 한 번에 말한다. 되묻는 것 자체를 막는 층이고, 그래도
   * 되물으면 `runSingleAnalysis` 의 도구 0회 재시도가 받는다.
   */
  private static readonly SCHEDULED_SESSION_DIRECTIVE = [
    '이 세션은 사람이 없는 예약 실행이다. 프롬프트는 설명이 아니라 지금 수행할 절차다.',
    '되묻지 않는다 — 질문으로 끝내면 이 회차는 산출물 없이 사라진다.',
    '도구 호출이 거부되면 허용된 다른 도구(Write·Bash)로 같은 결과를 낸다.',
    '외부 요인(세션 만료·자격증명 등)으로 막히면 막힌 단계와 사유를 보고서에 적고 끝낸다 — 보고서 없이 끝내지 않는다.',
  ].join(' ');

  /**
   * 도구 0회로 끝난 회차에 다시 주는 머리말. 본문은 같은 프롬프트다.
   */
  private static readonly NUDGE_PREAMBLE =
    '[지시] 아래는 지금 실행할 절차다. 되묻지 말고 첫 단계부터 수행한다.\n\n';

  /**
   * 프롬프트 자리의 값. **틀에 있는 자리만** report-log 에 묻는다 — 안 쓰는 종류가 명령을
   * 부르지 않게. 명령이 실패하면 그 자리는 값이 없다(→ 남은 `{{` 로 세션을 안 띄움).
   */
  private async promptValues(type: string, template: string, ctx: AnalysisCtx): Promise<Record<string, string>> {
    const values: Record<string, string> = { SLOT: ctx.slot };
    if (ctx.run) values.REPORT_OUT = slashPath(ctx.run.out);
    // 종류마다 한 번만 묻는다 — `{{PREV_REPORT}}` 와 `{{PREV_REPORT:<같은 종류>}}` 가 함께 있어도.
    const contexts = new Map<string, any | null>();
    const contextOf = async (t: string): Promise<any | null> => {
      if (!contexts.has(t)) {
        // 직전 보고서 = 이 예정일 **앞** 판 — 같은 예정일을 다시 쓰는 재시도 · 수동 재실행이 제 판을
        // 직전으로 읽지 않게. 다른 종류는 같은 예정일 것까지 본다(같은 그룹에서 먼저 돈 판이 가장 새 재료).
        const before = t === type ? ctx.slot : shiftDate(ctx.slot, 1);
        const c = await this.reportLog('report_log', ['prompt-context', '--type', t, '--before', before]);
        if (!c || c.error) {
          this.logger.warn('prompt-context 실패 — 직전 보고서 · 피할 권고 자리를 못 채움', { type: t, error: c?.error });
        }
        contexts.set(t, c && !c.error ? c : null);
      }
      return contexts.get(t);
    };
    if (template.includes('{{PREV_REPORT}}') || template.includes('{{AVOID_LIST}}')) {
      const c = await contextOf(type);
      if (c) {
        values.PREV_REPORT = renderPrevReport(c.prev);
        values.AVOID_LIST = renderAvoidList(c.avoid);
      }
    }
    for (const named of new Set([...template.matchAll(NAMED_PREV_RE)].map((m) => m[1]))) {
      const c = await contextOf(named);
      if (c) values[`PREV_REPORT:${named}`] = renderPrevReport(c.prev);
    }
    if (template.includes('{{WEEK_INPUT}}')) {
      const w = await this.reportLog('report_log', ['week-input', '--since', shiftDate(ctx.slot, -7)]);
      if (w && !w.error) values.WEEK_INPUT = renderWeekInput(w);
      else this.logger.warn('week-input 실패 — 그 주 판 목록 자리를 못 채움', { type, error: w?.error });
    }
    return values;
  }

  /**
   * 분석 한 종을 **GPT 크레딧 도구 실행기**로(`gpt-runner.ts`, 2026-12-07 실장님 결정 GPT사용처 「도구실행기까지」). 켜는 문이
   * 닫혔거나, 대응 모델이 없거나, 실행기가 쓰기 없이 못 했으면 `null` — 부르는 쪽이 원래 길(Claude 세션)로 간다. 모델은 1차
   * Claude 의 서비스 폴백 대응표 칸(`service_fallback`). 쓰기가 돈 뒤 실패면 실패 결과(다시 안 돌림).
   */
  private async gptRunnerAnalysis(
    type: string, cfg: GptRunnerConfig | undefined, prompt: string,
    o: { model: string; effort: string; writable: string[]; system: string; env: Record<string, string>;
         maxDurationMinutes: number; runId?: string },
  ): Promise<SessionResult | null> {
    if (!cfg || cfg.enabled !== true) return null;
    const svc = serviceCodex(o.model, o.effort);
    if (!svc) {
      this.logger.warn(`분석 ${type} — GPT 실행기를 켰지만 ${o.model}/${o.effort} 의 대응 모델이 없어 원래 길로`);
      return null;
    }
    const traceDir = path.join(reportLogState(), 'gpt-runner');
    try { fs.mkdirSync(traceDir, { recursive: true }); } catch { /* 못 만들면 기록만 빠진다 */ }
    const t0 = Date.now();
    const r = await runGptTools({
      label: `analysis-${type}`, prompt, system: o.system,
      model: svc.effort ? `${svc.alias}-${svc.effort}` : svc.alias,
      cwd: this.workingDir, read_roots: cfg.readRoots ?? [],
      write_roots: o.writable.map((p) => path.resolve(this.workingDir, p)),
      commands: cfg.commands ?? [], env: o.env, max_usd: cfg.maxUsd, timeout_s: o.maxDurationMinutes * 60,
      trace: path.join(traceDir, `${o.runId ?? `${type}-${t0}`}.trace.jsonl`),
    }, o.maxDurationMinutes * 60_000 + 120_000);
    recordEvent('gpt-runner', { type, status: r.status, why: r.why, model: r.model, costUsd: r.cost_usd, turns: r.turns,
      toolCalls: r.tool_calls, writeToolCalls: r.write_calls ?? null });
    this.logger.info(`분석 ${type} — GPT 실행기 ${r.status}`, { why: r.why, model: r.model, costUsd: r.cost_usd,
      turns: r.turns, toolCalls: r.tool_calls, writeToolCalls: r.write_calls });
    const base = { costUsd: 0, sessionId: '', toolCalls: r.tool_calls, writeToolCalls: r.write_calls,
      servedBy: 'codex' as Backend, timing: { resultMs: Date.now() - t0 } };
    if (r.status === 'ok') return { ...base, text: r.text ?? '', subtype: 'success', isError: false };
    if (r.write_calls === 0) return null;
    errorCollector.add('GPT 실행기', `analysis-${type} — 쓰기 ${r.write_calls ?? '모름'}번 뒤 ${r.status}(${r.why ?? ''})`
      + ' · 그 쓰기가 두 번 되지 않게 Claude 로 다시 안 돌림');
    return { ...base, text: '', subtype: `gpt-runner-${r.status}`, isError: true };
  }

  /**
   * 분석 한 종 한 번. `ctx` 는 회차 문맥이다 — 예정일과 열린 회차(못 열었으면 `null`).
   * 없으면 오늘 날짜 · 회차 없음으로 돈다(시험 · 옛 호출).
   */
  private async runSingleAnalysis(
    type: string,
    resumeSessionId?: string,
    nudged = false,
    ctx: AnalysisCtx = { slot: kstDate(new Date()), run: null },
  ): Promise<AnalysisRunResult> {
    const promptPath = path.join(this.promptsDir, `analysis-${type}.md`);
    if (!fs.existsSync(promptPath)) {
      this.logger.warn(`Analysis prompt not found: ${promptPath}`);
      return { rateLimited: false, timedOut: false, costUsd: 0, failed: '프롬프트 없음' };
    }

    const template = fs.readFileSync(promptPath, 'utf-8');
    const defaults = this.config!.analysis.defaults;
    const typeConfig = this.config!.analysis.types[type];
    const allowedTools = typeConfig?.allowedTools ?? defaults.allowedTools;
    const writablePaths = typeConfig?.writablePaths ?? defaults.writablePaths;
    const maxDurationMinutes = (typeConfig?.maxDurationMinutes as number | undefined)
      ?? defaults.maxDurationMinutes ?? 60;

    // **별칭으로 박는다** — `sonnet`·`opus` 는 세대가 바뀌어도 그 등급에 머문다.
    // 원래 취지(SDK 기본값이 조용히 Opus 로 올라가는 것 차단)는 그대로 지키면서
    // 세대만 따라간다. 앞서 박혀 있던 `claude-sonnet-4-6` 은 Sonnet 5 보다 낡은
    // 데다 $3/$15 로 **50% 더 비쌌다**(Sonnet 5 는 $2/$10 · 2026-09-08).
    //
    // 등급은 `config.analysis.types[type].model`·`.effort` 로 종마다 정한다.
    // 폭은 sonnet+low ~ opus+high 이고 haiku 는 쓰지 않는다(2026-09-08 사용자).
    // xhigh 와 max 는 사람이 명시할 때만 — ai-practice, competitors 도 high 로 내림(2026-10-20 사용자).
    const analysisModel = (typeConfig as any)?.model
      ?? process.env.ANALYSIS_MODEL
      ?? 'sonnet';
    const analysisEffort = ((typeConfig as any)?.effort
      ?? process.env.ANALYSIS_EFFORT
      ?? 'low') as 'low' | 'medium' | 'high' | 'xhigh' | 'max';

    // **러너 기동을 세션에 맡기지 않는다.** 세션이 뜨기 전에 여기서 띄운다 —
    // 근거와 경위는 `launchPipelineRunner` 주석. 재시도 회차에서도 그대로 부른다
    // (러너 가드가 「이미 진행 중」이면 안 띄우므로, 첫 회차가 못 띄웠을 때만 뜬다).
    // **세션 앞 단계마다 걸린 시간**(12/08) — 완료 로그에 싣는다. 회차 열림부터 세션 시작까지가 비면 어디서
    // 멈췄는지를 이것과 `Assistant session started` 의 `prepMs` · `tokenWaitMs` 로 가른다.
    const analysis0 = Date.now();
    const phases: Record<string, number> = {};
    // **스크립트가 먼저인 종류**(2026-12-26) — 일은 여기서 끝나고, 새로 이상이 생긴 회차만 아래 모델로 간다.
    // 이미 끝낸 회차의 재시도(기록과 임시 파일이 남음)는 다시 돌리지 않는다.
    const sf = scriptFirstOn(typeConfig);
    let scriptDone = false;
    if (sf && ctx.run && !resumeSessionId) {
      const rec = scriptRecord(this.workingDir, ctx.slot, type);
      scriptDone = !outIsEmpty(ctx.run.out) && rec !== null;
      // 깨끗하게 끝낸 뒤 저장 전에 봇이 다시 떴다 — 모델을 열 일이 없다
      if (scriptDone && rec && !rec.needsModel) return { rateLimited: false, timedOut: false, costUsd: 0, produced: true, byScript: true };
      if (!scriptDone) {
        const r = await runScriptFirst({ type, slot: ctx.slot, out: ctx.run.out, workingDir: this.workingDir,
          timeoutMinutes: sf.timeoutMinutes ?? maxDurationMinutes, killTree: !AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[type] });
        phases.scriptMs = Date.now() - analysis0;
        this.logger.info('분석 종류 — 스크립트가 먼저 끝냄', { type, slot: ctx.slot, ok: r.ok, needsModel: r.needsModel, reasons: r.reasons, why: r.why, ms: phases.scriptMs });
        if (!r.needsModel) return { rateLimited: false, timedOut: false, costUsd: 0, produced: true, byScript: true };
        if (r.why) errorCollector.add('AssistantScheduler', `주간 스크립트 (${type} ${ctx.slot}): ${r.why}`);
        // 결과 없이 끝났으면 러너가 남아 있을 수 있다 — 끝나기를 기다린다. 그래도 낸 것이 없으면 모델이 볼 것도 없다
        if (r.why && AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[type]) await waitRunnerDone(type, this.workingDir, ctx.slot, maxDurationMinutes * 60_000);
        scriptDone = !outIsEmpty(ctx.run.out);
        if (!scriptDone) return { rateLimited: false, timedOut: false, costUsd: 0, failed: `스크립트 — ${r.why ?? '산출물 없음'}` };
      }
      if (ctx.modelBlocked) return { rateLimited: true, timedOut: false, costUsd: 0 };
    }
    const prelaunch = scriptDone ? undefined : AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[type];
    if (prelaunch) {
      const spec = type === 'discovery-improvement'
        ? { ...prelaunch, argv: [...prelaunch.argv, ...discoveryRunnerArgs(typeConfig.discovery)] }
        : prelaunch;
      const p0 = Date.now();
      await this.launchPipelineRunner(type, spec, ctx);
      phases.prelaunchMs = Date.now() - p0;
    }
    // **Claude 가 막혔으면 러너가 끝날 때까지 봇이 기다렸다가 GPT 에 해설을 넘긴다**(12/21 러너폴백 「해설만넘김」). 끝난 표시를
    // 못 보면(기한 넘김, 기록 없음) 넘기지 않는다 — 한도로 돌아와 재시도 대기열이 잇는다. Claude 가 받을 수 있으면 지금처럼 세션이 기다린다.
    let runnerDone = scriptDone;
    if (prelaunch && runnerFallbackOn() && this.claudeUnavailable()) {
      const w0 = Date.now();
      runnerDone = await waitRunnerDone(type, this.workingDir, ctx.slot, maxDurationMinutes * 60_000);
      phases.runnerWaitMs = Date.now() - w0;
      this.logger.info('러너 종 — Claude 가 막혀 러너 끝을 기다림', { type, slot: ctx.slot, runnerDone, waitMs: phases.runnerWaitMs });
    }

    // **프롬프트 자리를 채운다** — 이어받는 회차는 `'continue'` 한 낱말이라 채울 것이 없다.
    // 못 채운 자리(`{{`)가 남으면 **세션을 안 띄운다.** 모르는 경로 · 빈 날짜로 돈 세션은
    // 보고서를 엉뚱한 곳에 쓰거나 날짜를 지어낸다 — 그것이 옛 흐름의 실패 모양이다.
    // 러너는 위에서 이미 띄웠다(데이터 작업은 보고서와 무관하게 돌아야 한다).
    let prompt = 'continue';
    if (!resumeSessionId) {
      const v0 = Date.now();
      const values = await this.promptValues(type, template, ctx);
      phases.promptMs = Date.now() - v0;
      const filled = fillPrompt(template, values);
      if (filled.left.length > 0) {
        const why = `프롬프트 자리를 못 채워 세션을 안 띄움 (${type}): ${filled.left.join(', ')}`;
        this.logger.error(why, { slot: ctx.slot, runId: ctx.run?.runId ?? null });
        errorCollector.add('AssistantScheduler', why);
        throw new Error(why);
      }
      prompt = (nudged ? AssistantScheduler.NUDGE_PREAMBLE : '') + filled.text;
    }

    // **쓰기 범위** — 보고서는 회차 임시 파일 폴더에만 쓴다. Claude 는 작업 폴더 밖을 허용
    // 없이 못 고치므로 추가 폴더로, Codex 폴백은 쓰기 허용 폴더로 연다(기존 폴더 목록에 더함).
    // 폴더가 아직 없으면(회차를 한 번도 못 엶) 열지 않는다 — 없는 폴더를 넘기면 실행체가 넘어진다.
    const tmpDir = path.join(reportLogState(), 'tmp');
    const tmpOpen = fs.existsSync(tmpDir) ? [tmpDir] : [];
    const writable = analysisWritable(writablePaths, tmpDir);

    // 산출물 백스톱의 기준선 — **이 시각 이후에 쓰인 파일만** 이 세션의 성과다.
    const startedAtMs = Date.now();
    const system = `CRITICAL: ${writable.join(', ')} 디렉토리에만 새 파일 생성/수정. 그 외 파일 수정/삭제 금지.\n`
      + AssistantScheduler.SCHEDULED_SESSION_DIRECTIVE;
    // 회차를 세션에도 알린다(audit.py 처럼 세션이 부르는 스크립트가 `REPORT_OUT` 을 읽는다).
    // Codex 폴백도 이 값을 받지만(2026-10-14 `codexTurn`) 정본은 프롬프트 본문의 `{{REPORT_OUT}}` 이다.
    const env = { ASSISTANT_MODE: 'analysis', CLAUDE_SCHEDULED: '1', ...(ctx.run ? reportRunEnv(ctx.run) : {}) };

    // GPT 크레딧 도구 실행기가 먼저 — 그 종류의 켜는 문이 열렸을 때만. 못 받으면(`null`) 원래 길(2026-12-07)
    const g0 = Date.now();
    const gpt = resumeSessionId ? null : await this.gptRunnerAnalysis(type, typeConfig?.gptRunner as GptRunnerConfig, prompt, {
      model: analysisModel, effort: analysisEffort, writable, system, env, maxDurationMinutes, runId: ctx.run?.runId,
    });
    if ((typeConfig?.gptRunner as GptRunnerConfig | undefined)?.enabled === true) phases.gptRunnerMs = Date.now() - g0;
    const s0 = Date.now();
    this.logger.info('분석 세션 앞 단계 끝', {
      type, runId: ctx.run?.runId, sinceStartMs: s0 - analysis0, ...phases, resume: !!resumeSessionId, nudged,
    });
    const result = gpt ?? await this.spawnOrFallback('분석',
      prompt,
      {
        workingDirectory: this.workingDir,
        model: analysisModel,
        permissionMode: 'default',
        allowedTools,
        appendSystemPrompt: system,
        additionalDirectories: tmpOpen,
        // 러너 종은 러너 끝을 확인했을 때만 폴백(`analysisFallbackScope` — 아니면 한도로 돌아와 재시도 대기열이 잇는다)
        fallbackScope: analysisFallbackScope(type, this.workingDir, [...codexWritableDirs(), ...tmpOpen], runnerDone),
        fallbackNetwork: analysisFallbackNetwork(),
        env,
        resumeSessionId,
        skipMcp: true,
        maxDurationMs: maxDurationMinutes * 60_000,
        // **종마다 다르게 준다** — 예전에는 안 넘겨 전부 기본값 'high' 로 돌았다.
        // 기계 산출물에 판단만 얹는 종은 그게 과하고, 웹을 훑어 판단까지 내는
        // 종은 모자랐다. 앞서 여기 걸려 있던 `thinkingBudgetTokens: 5000` 은
        // 적응형 사고를 끄는 구형 경로였다 — 깊게 하려던 설정이 오히려 얕게
        // 묶고 있었다(2026-08-06).
        effort: analysisEffort,
      },
    );

    this.recordSessionCost(`analysis-${type}`, result);
    // 「썼나」 — 회차 임시 파일이 이 세션 시작 뒤에 판정까지 된 본문으로 쓰였나(`reportProduced`).
    // 회차가 없으면(못 엶) 낸 것이 없다.
    const produced = ctx.run ? reportProduced(ctx.run.out, startedAtMs) : false;
    /** 돌려줄 때마다 붙는 것 — 세션 번호 · 비용 · 처리한 백엔드 · 냈나. */
    const base = { sessionId: result.sessionId, costUsd: result.costUsd, servedBy: result.servedBy, produced };

    // 시작 시각 · 전체 걸린 시간 · 세션 앞 단계 · 토큰 대기 · 세션이 실제로 돈 시간, 데일리 러너면 러너 끝 시각(12/08)
    const doneAt = Date.now();
    const runner = dailyRunnerSpan(prelaunch, this.workingDir, ctx.slot);
    const runnerEnd = runner?.finishedAt ? new Date(runner.finishedAt).getTime() : NaN;
    this.logger.info('Analysis session completed', {
      type,
      slot: ctx.slot,
      runId: ctx.run?.runId,
      servedBy: result.servedBy,
      subtype: result.subtype,
      costUsd: result.costUsd.toFixed(4),
      via: 'sdk',
      cacheRead: result.usage?.cacheReadTokens,
      startedAt: new Date(analysis0).toISOString(),
      totalMs: doneAt - analysis0,
      ...phases,
      sessionMs: doneAt - s0,
      tokenWaitMs: result.timing?.waitMs,
      runMs: result.timing?.resultMs,
      ...(runner ? {
        runnerStatus: runner.status,
        runnerStartedAt: runner.startedAt,
        runnerFinishedAt: runner.finishedAt,
        afterRunnerMs: Number.isFinite(runnerEnd) ? doneAt - runnerEnd : undefined,
      } : {}),
      textPreview: result.text?.substring(0, 600),
    });

    // Timeout detection
    if (result.subtype === 'error_timeout') {
      return { rateLimited: false, timedOut: true, ...base };
    }

    // **되묻고 끝난 회차 — 도구 0회 + 보고서 없음.** 2026-09-12 archive-sync·product-docs
    // 가 7초 만에 「what would you like me to do?」로 끝났고 `completed` 로 기록됐다.
    // 도구를 하나도 안 돌렸으니 부작용이 없다 — 머리말을 붙여 **새 세션으로 한 번** 다시
    // 돌린다. `toolCalls` 를 못 읽는 회차(`undefined`)는 0 으로 읽지 않는다(모르는 것을
    // 0 으로 읽으면 두 번 돈다 — `spawnOrFallback` 과 같은 규칙). 보고서 검사는 codex
    // 폴백(`toolCalls: 0` 으로 돌아온다)이 이미 보고서를 남긴 경우를 거른다.
    // 이어받는 회차는 안 한다 — 그 프롬프트는 `'continue'` 한 낱말이다.
    // 산출물 없음이 정상인 종류(`noOutputOkType`)는 폴백(codex · 도구 횟수를 0 으로 돌려준다)이
    // 빈손으로 끝내도 되물음으로 치지 않는다 — 정말 바뀐 것이 없었을 수 있고, Claude 로 다시
    // 돌리면 1차가 막혀 폴백했던 그 회차를 또 부른다. 저장은 `no-output` 이다.
    const quietOk = noOutputOkType(typeConfig) && result.servedBy !== undefined
      && result.servedBy !== 'claude';
    if (!resumeSessionId && result.toolCalls === 0 && !result.isError && !produced && !quietOk) {
      if (!nudged) {
        this.logger.warn('분석 세션이 도구 0회로 끝났다(되물음) — 머리말 붙여 1회 재시도', {
          type, subtype: result.subtype, textPreview: result.text?.substring(0, 200),
        });
        recordEvent('analysis-askback', { type, retried: true });
        return this.runSingleAnalysis(type, undefined, true, ctx);
      }
      // 두 번째도 빈손 — 성공으로 적지 않는다. 저널의 `no-output` 이 M12 보다 하루 먼저
      // 「이 회차는 아무것도 안 했다」를 말해 준다.
      this.logger.error('분석 세션이 재시도에서도 도구 0회로 끝났다 — no-output', { type });
      recordEvent('analysis-askback', { type, retried: false });
      errorCollector.add('AssistantScheduler', `분석 산출물 없음 (${type}): 세션이 두 번 다 되묻고 끝남`);
      return { rateLimited: false, timedOut: false, noOutput: true, ...base };
    }

    // Rate limit / session limit detection
    //
    // **정상 완료한 세션의 본문은 보지 않는다.** 예전에는 `result.text` 를 그대로
    // 정규식에 넣었는데, 이 분석들이 다루는 주제가 「사용량·한도·실패」라 보고서가
    // 잘 나올수록 `429`·`usage limit` 이 요약문에 들어간다. 그래서 2026-05-22 부터
    // 08-22 까지 13번을 오탐했고, 그때마다 그룹 뒤쪽 타입이 통째로 날아갔다.
    // 사용자 세션 경로는 이미 같은 결론에 도달해 `is_error` 뒤로 텍스트 검사를
    // 가둬 뒀다(slack-handler.ts 의 NOTE) — 여기도 같은 형태로 맞춘다.
    // 자기 예산 상한은 여기서만 더한다 — 분석은 그때 재시도가 맞고,
    // 브리핑은 있는 만큼이라도 전달하는 것이 맞아서 대응이 갈린다.
    const flaggedLimit = isSessionRateLimited(result)
      || result.subtype === 'error_max_budget_usd';

    // **산출물 백스톱** — 판정이 무엇을 잘못 보든, 이번 세션이 보고서를 남겼으면
    // 그 세션은 일을 마친 것이다. 「성공으로 기록됨 ≠ 일을 마쳤음」의 반대 방향.
    // 시작 시각 이후에 쓰인 파일만 인정한다 — 그냥 존재만 보면 사람이 같은 창에
    // 수동으로 돌려 둔 것을 이 세션의 성과로 착각한다. 러너 종류는 대기 표식이 남아 있으면
    // (기계본만 있고 판정 전) 낸 것이 아니다 — 그대로 한도로 두어 이어받게 한다.
    if (flaggedLimit) {
      if (produced) {
        this.logger.warn('리미트로 찍혔지만 이번 세션이 보고서를 남겼다 — 완료로 처리', {
          type, out: ctx.run?.out, subtype: result.subtype, rateLimitEvent: result.rateLimited === true,
        });
        return { rateLimited: false, timedOut: false, ...base };
      }
      return { rateLimited: true, timedOut: false, ...base, resetsAt: result.rateLimitResetsAt };
    }

    // **오류로 끝났는데 낸 것이 없으면 실패다**(2026-10-07 검토 W4) — 도구를 돌린 뒤 넘어졌거나 1차 ·
    // 폴백이 둘 다 못 한 회차. 완료로 적던 동안 빈 임시 파일이 `no-output` 으로 저장돼, 산출물 없음이
    // 정상인 종류에서는 정상 「변경 없음」과 구별이 안 됐고 그룹 메시지에는 완료로까지 보였다.
    // 낸 것이 있으면 위 백스톱과 같은 까닭으로 완료다.
    // **러너 종의 해설 세션이 Claude 막힘으로 끝났으면 한도처럼 재시도 대기로**(2026-12-29) — 구독 접근 막힘(결제 끝남)과 로그인
    // 거절의 첫 회차. 러너 종은 러너 끝을 모르면 폴백을 안 해(`analysisFallbackScope`) 보통 실패로 끝났고 재시도도 없었다.
    // 풀리는 시각은 모른다(구독 멈춤의 `until` 은 풀리는 때가 아니다) — 지금 시각을 주어 5분 뒤 다시 본다. 그때도 막혀 있으면
    // 러너가 끝난 뒤 GPT 가 해설을 받고, 폴백도 막혔으면 계획이 회복을 기다린다(`retryHeld`). 재시도에서 또 막히면 거기서 끝난다.
    // 도구를 안 돌린 회차는 이어받을 것이 없어 새로 돌린다.
    if (result.isError && !produced && AssistantScheduler.RUNNER_PRELAUNCH_BY_TYPE[type]
        && claudeBlockedFailure(result, this.claudeUnavailable())) {
      this.logger.warn('러너 종 해설 세션이 Claude 막힘으로 끝남 — 재시도 대기로', { type, slot: ctx.slot, subtype: result.subtype });
      return { rateLimited: true, timedOut: false, ...base, sessionId: result.toolCalls === 0 ? '' : result.sessionId,
               resetsAt: Math.floor(Date.now() / 1000) };
    }

    if (result.isError && !produced) {
      return { rateLimited: false, timedOut: false, failed: result.subtype || 'error', ...base };
    }

    return { rateLimited: false, timedOut: false, ...base };
  }

  // --- Date/time utilities ---

  /**
   * Check if a type should run today based on cadence config.
   * - weekly (default): always true
   * - biweekly: every 14 days from cadenceFrom
   * - monthly + monthlyWeek='first': only first Saturday of the month
   * - monthly + monthlyWeek='last': only last Saturday of the month
   */
  private shouldRunToday(type: string, today: Date = new Date()): { run: boolean; reason?: string } {
    const cfg = this.config?.analysis.types[type];
    if (!cfg) return { run: true };
    const cadence = cfg.cadence ?? 'weekly';

    if (cadence === 'weekly') return { run: true };

    if (cadence === 'biweekly') {
      if (!cfg.cadenceFrom) return { run: true, reason: 'biweekly without cadenceFrom, treating as weekly' };
      const from = new Date(cfg.cadenceFrom + 'T00:00:00');
      const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const diffDays = Math.floor((todayMidnight.getTime() - from.getTime()) / 86_400_000);
      if (diffDays < 0) return { run: false, reason: `biweekly not started (from=${cfg.cadenceFrom})` };
      if (diffDays % 14 === 0) return { run: true };
      return { run: false, reason: `biweekly off-cycle (day ${diffDays} from ${cfg.cadenceFrom})` };
    }

    if (cadence === 'monthly') {
      const day = today.getDay();       // 6 = Saturday
      const date = today.getDate();
      if (day !== 6) return { run: false, reason: 'monthly: not Saturday' };

      if (cfg.monthlyWeek === 'first') {
        if (date <= 7) return { run: true };
        return { run: false, reason: 'monthly-first: not first Saturday' };
      }
      if (cfg.monthlyWeek === 'last') {
        const nextWeek = new Date(today);
        nextWeek.setDate(date + 7);
        if (nextWeek.getMonth() !== today.getMonth()) return { run: true };
        return { run: false, reason: 'monthly-last: not last Saturday' };
      }
      // monthly without monthlyWeek → treat as first
      return date <= 7 ? { run: true } : { run: false, reason: 'monthly: not first Saturday (default)' };
    }

    return { run: true };
  }

  /**
   * 오늘이 내가 일하지 않는 날인가.
   *
   * 달력 **둘을 합친다.** `date-holidays` 는 해마다 바뀌는 한국 공휴일을 알고,
   * `config.json` 의 `holidays` 는 **개인 휴가·건강검진**을 안다 — 후자는 파이썬
   * 쪽 마감 역산이 이미 보던 목록인데 **봇만 안 보고 있었다**(2026-08-21 발견).
   */
  private isNonWorkingDay(date: Date = new Date()): { skip: boolean; reason?: string } {
    const day = date.getDay();
    if (day === 0) return { skip: true, reason: 'Sunday' };
    if (day === 6) return { skip: true, reason: 'Saturday' };
    if (offDays().has(ymd(date))) return { skip: true, reason: '휴가·휴일 (config.json)' };
    const result = this.holidays.isHoliday(date);
    if (Array.isArray(result)) {
      const publicHoliday = result.find(h => h.type === 'public');
      if (publicHoliday) return { skip: true, reason: publicHoliday.name };
    }
    return { skip: false };
  }

  /** Get next occurrence of HH:MM on a working day. */
  private getNextWorkingDay(time: string): Date {
    const [h, m] = time.split(':').map(Number);
    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);

    // If time already passed today, start from tomorrow
    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }

    // Skip non-working days
    while (this.isNonWorkingDay(next).skip) {
      next.setDate(next.getDate() + 1);
    }

    return next;
  }

  /** Get next analysis time based on schedule like "saturday-03:00" or "daily-02:00". */
  private getNextAnalysisTime(schedule: string): Date {
    // Split on first '-' only: "daily-02:00" → ["daily", "02:00"], "wednesday-20:00" → ["wednesday", "20:00"]
    const dashIdx = schedule.indexOf('-');
    const dayStr = schedule.substring(0, dashIdx);
    const timeStr = schedule.substring(dashIdx + 1);
    const [h, m] = timeStr.split(':').map(Number);

    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);

    if (dayStr.toLowerCase() === 'daily') {
      // Daily: next working day at the specified time (evening schedules target the next day)
      if (next <= now) {
        next.setDate(next.getDate() + 1);
      }
      while (this.isNonWorkingDay(targetDateForSchedule(schedule, next)).skip) {
        next.setDate(next.getDate() + 1);
      }
    } else {
      // Weekly: next occurrence of target day
      const targetDay = this.dayNameToNumber(dayStr);
      const currentDay = now.getDay();
      let daysUntil = targetDay - currentDay;
      if (daysUntil < 0 || (daysUntil === 0 && next <= now)) {
        daysUntil += 7;
      }
      next.setDate(next.getDate() + daysUntil);
    }

    return next;
  }

  private dayNameToNumber(day: string): number {
    const days: Record<string, number> = {
      sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
      thursday: 4, friday: 5, saturday: 6,
    };
    return days[day.toLowerCase()] ?? 6; // Default to Saturday
  }
}
