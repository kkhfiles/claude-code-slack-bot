/**
 * 세나 DM 의 진행 표시 — 차례가 도는 동안 한 글을 고쳐 쓰는 상태 줄을 세나 말투 한 줄로(2026-11-30 실장 결정
 * 「진행표시안 — 세나말투」). 전에는 「💻 *Bash 사용 중... (3)*」처럼 도구 이름과 횟수가 보였다.
 *
 * **무엇을 하는지 고르는 기준은 서랍과 같다** — 서랍 단계 줄(`stepLabel`, 도구 이름과 명령 앞부분만 봄)을 받아
 * 해요체로 바꿀 뿐이다. 명령 인자(업무 이름, 검색어, 메일 제목)는 싣지 않는다. 채널은 그대로 도구 이름을 보인다 —
 * 여럿이 보는 방에서는 무엇을 만졌는지가 기록이 된다.
 *
 * **첫 줄 · 계획 줄 · 작성 줄은 Tension 구간마다 여러 말에서 고른다**(2026-11-30 실장 「항상 똑같은 말은 사람 같지
 * 않다 — 다양하게, 텐션의 영향도 받게」). 모델을 부르지 않는다 — 첫 줄은 말을 받자마자 나가야 한다. 같은 갈래에서
 * 바로 앞 `RECENT` 번 쓴 말은 건너뛴다. 도구 줄은 하는 일을 알리는 줄이라 구간과 상관없이 하나다.
 */
import { stepLabel } from './drawer-progress';
import { readHumor } from './persona';

export type SenaKind = 'start' | 'plan' | 'writing';

/** Tension 구간 — 정체성 눈금(0 · 25 · 50 · 65 · 80 · 100)을 다섯으로 묶음. 65 는 80 쪽. */
export function tensionBand(h: number): 0 | 25 | 50 | 80 | 100 {
  return h < 13 ? 0 : h < 38 ? 25 : h < 65 ? 50 : h < 90 ? 80 : 100;
}

/**
 * 구간별 말. 지켜야 할 것(`check:dmprogress`): 해요체로 끝남 · 도구 이름 · 이모지 · 굵게 없음 · 「실장님」 없음
 * (실원 DM 에도 나감) · 지금 상태보다 앞선 말 없음(「거의 다 됐어요」 — 작성 줄은 중간 글에서도 뜬다).
 */
export const SENA_LINES: Record<SenaKind, Record<0 | 25 | 50 | 80 | 100, string[]>> = {
  start: {
    0: ['확인해 볼게요', '살펴볼게요', '찾아볼게요', '알아볼게요', '잠깐만요, 볼게요', '바로 확인할게요'],
    25: ['잠깐만요, 볼게요', '네, 볼게요', '한번 볼게요', '잠시만요, 찾아볼게요', '알겠어요, 살펴볼게요', '네, 바로 알아볼게요'],
    50: ['좋아요, 볼게요', '네네, 금방 볼게요', '접수했어요, 찾아볼게요', '맡겨 주세요, 볼게요', '오, 그거요. 바로 볼게요', '금방 챙겨 볼게요'],
    80: ['접수 완료, 세나 출동해요', '소매 걷고 볼게요', '이건 제 전문이죠, 볼게요', '눈에 불 켜고 찾아볼게요', '맡겨만 주세요, 싹 뒤져 볼게요', '바로 달려갈게요'],
    100: ['오오, 일이다 일, 볼게요', '앗 이거요? 후다닥 볼게요', '네넵, 세나 출동이에요', '좋아요 좋아, 바로 파헤쳐 볼게요', '두두두, 달려가는 중이에요', '흠흠, 탐정 모드 들어가요', '으쌰, 잠깐만 기다려 주세요'],
  },
  plan: {
    0: ['계획 세우고 있어요', '순서부터 정하고 있어요', '계획을 먼저 짜고 있어요', '진행 순서 정리하고 있어요'],
    25: ['계획 세우고 있어요', '어떻게 할지 먼저 정리하고 있어요', '순서부터 정하고 있어요', '계획부터 짜 볼게요'],
    50: ['계획부터 세워 볼게요', '작전부터 짜고 있어요', '순서 잡고 있어요', '어디서부터 할지 고르고 있어요'],
    80: ['작전 회의 중이에요, 저 혼자서요', '설계도 펼쳐 놓고 있어요', '순서표 그리는 중이에요', '머릿속 화이트보드 꺼냈어요'],
    100: ['흠흠, 작전 짜는 중이에요', '머리 굴러가는 소리 들리시죠, 계획 중이에요', '큰 그림 그리는 중이에요', '두뇌 풀가동이에요'],
  },
  writing: {
    0: ['답 정리하고 있어요', '답 쓰고 있어요', '내용 정리하고 있어요', '답 작성하고 있어요'],
    25: ['답 정리하고 있어요', '정리해서 드릴게요', '답 다듬고 있어요', '하나씩 정리하고 있어요'],
    50: ['정리하면서 보고 있어요', '답 다듬고 있어요', '차곡차곡 정리하고 있어요', '보기 좋게 정리하고 있어요'],
    80: ['예쁘게 포장하고 있어요', '포장지 고르는 중이에요', '마무리 손질하고 있어요', '한 줄 한 줄 다듬는 중이에요'],
    100: ['조금만요, 쓰는 중이에요', '두구두구, 답 나오는 중이에요', '키보드에 불나는 중이에요', '문장 굴리는 중이에요'],
  },
};

/** 같은 갈래에서 이만큼 바로 앞에 쓴 말은 다시 안 고른다. 재시작하면 잊는다(장식 한 줄이라 디스크에 안 적음). */
const RECENT = 3;
const recent = new Map<SenaKind, string[]>();

/** 갈래 하나의 말을 지금 Tension 에 맞춰 고른다. `humor`·`rand` 는 시험이 넣는다. */
export function senaLine(kind: SenaKind, humor: number = readHumor(), rand: () => number = Math.random): string {
  const pool = SENA_LINES[kind][tensionBand(humor)];
  const used = recent.get(kind) ?? [];
  const fresh = pool.filter((s) => !used.includes(s));
  const from = fresh.length ? fresh : pool.filter((s) => s !== used[used.length - 1]);
  const line = from[Math.floor(rand() * from.length)] ?? pool[0];
  recent.set(kind, [...used, line].slice(-RECENT));
  return line;
}

const SENA_UNKNOWN = '일하고 있어요';

/** 서랍 단계 줄 → 세나 말투. 빠진 줄은 `check:dmprogress` 가 잡는다. */
const SENA: Record<string, string> = {
  '답을 서랍에 정리하는 중': '답 정리하고 있어요',
  '업무 판 보는 중': '업무 판 보고 있어요',
  '업무 판에 적는 중': '업무 판에 적고 있어요',
  'PC 세션 목록 보는 중': '세션 목록 보고 있어요',
  '세션에 지시 보내는 중': '세션에 지시 보내고 있어요',
  '메일 보는 중': '메일 찾아보고 있어요',
  '달력 보는 중': '일정 보고 있어요',
  'Mycelium 보는 중': 'Mycelium 에서 찾아보고 있어요',
  'Tension 설정 바꾸는 중': '말투 설정 바꾸고 있어요',
  '크레딧 장부 보는 중': '크레딧 장부 보고 있어요',
  '저장소 기록 보는 중': '저장소 기록 보고 있어요',
  'GitHub 보는 중': 'GitHub 보고 있어요',
  '명령 실행하는 중': '확인하고 있어요',
  '연결된 도구 쓰는 중': '연결된 도구 쓰고 있어요',
  '파일 읽는 중': '자료 읽고 있어요',
  '파일 안을 찾는 중': '자료 찾아보고 있어요',
  '파일 찾는 중': '자료 찾아보고 있어요',
  '웹 검색하는 중': '웹에서 찾아보고 있어요',
  '웹 페이지 읽는 중': '웹 페이지 읽고 있어요',
  '하위 에이전트에 맡기는 중': '나눠서 알아보고 있어요',
  '파일 고치는 중': '자료 고치고 있어요',
  '파일 쓰는 중': '자료 쓰고 있어요',
  '할 일 정리하는 중': '할 일 정리하고 있어요',
  '스킬 불러오는 중': '방법 찾아보고 있어요',
  '작업하는 중': SENA_UNKNOWN,
};

/** 서랍 단계 줄 하나를 세나 말투로. 표에 없으면 「일하고 있어요」. */
export function senaStatus(label: string): string {
  return SENA[label] ?? SENA_UNKNOWN;
}

/** 도구 호출 하나를 세나 말투 한 줄로. */
export function senaStep(name: string, input: unknown): string {
  return senaStatus(stepLabel(name, input));
}

const ALL = new Set([
  SENA_UNKNOWN, ...Object.values(SENA),
  ...Object.values(SENA_LINES).flatMap((bands) => Object.values(bands).flat()),
]);

const WRITING = new Set(Object.values(SENA_LINES.writing).flat());

/** 지금 상태 줄이 이미 작성 줄인지 — 중간 글이 올 때마다 다른 말로 바꿔 쓰지 않게. */
export function isSenaWriting(text: string): boolean {
  return WRITING.has(text);
}

/** 이 글이 세나 진행 표시 한 줄인지 — 서랍 차례와 메일 차례가 첫 상태 줄을 답으로 착각하지 않게. */
export function isSenaStatus(text: string): boolean {
  return ALL.has(text.trim());
}
