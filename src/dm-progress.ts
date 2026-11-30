/**
 * 세나 DM 의 진행 표시 — 차례가 도는 동안 한 글을 고쳐 쓰는 상태 줄을 세나 말투 한 줄로(2026-11-30 실장 결정
 * 「진행표시안 — 세나말투」). 전에는 「💻 *Bash 사용 중... (3)*」처럼 도구 이름과 횟수가 보였다.
 *
 * **무엇을 하는지 고르는 기준은 서랍과 같다** — 서랍 단계 줄(`stepLabel`, 도구 이름과 명령 앞부분만 봄)을 받아
 * 해요체로 바꿀 뿐이다. 명령 인자(업무 이름, 검색어, 메일 제목)는 싣지 않는다. 채널은 그대로 도구 이름을 보인다 —
 * 여럿이 보는 방에서는 무엇을 만졌는지가 기록이 된다.
 */
import { stepLabel } from './drawer-progress';

export const SENA_START = '잠깐만요, 볼게요';
export const SENA_PLAN = '계획 세우고 있어요';
export const SENA_WRITING = '답 정리하고 있어요';
const SENA_UNKNOWN = '일하고 있어요';

/** 서랍 단계 줄 → 세나 말투. 빠진 줄은 `check:dmprogress` 가 잡는다. */
const SENA: Record<string, string> = {
  '답을 서랍에 정리하는 중': SENA_WRITING,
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

const ALL = new Set([SENA_START, SENA_PLAN, SENA_WRITING, SENA_UNKNOWN, ...Object.values(SENA)]);

/** 이 글이 세나 진행 표시 한 줄인지 — 서랍 차례와 메일 차례가 첫 상태 줄을 답으로 착각하지 않게. */
export function isSenaStatus(text: string): boolean {
  return ALL.has(text.trim());
}
