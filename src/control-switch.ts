/**
 * 세나 관제판의 스위치(2026-12-16, 설명은 `control-note.ts` 머리말) — 일지(`episodes.ts`)와 붙이기(`control-note.ts`)가 함께 읽는다.
 * `sena-switches.json` 의 값이 `true` 일 때만 켜짐(파이썬 `sena_results.switch` 와 같은 규칙).
 */
import fs from 'node:fs';
import { switchesFile } from './defer-catch';

export const CONTROL_NOTE = 'control_note';
export const CONTROL_WRITE = 'control_write';
export const OVERSEER_LOG = 'overseer_log';
/** 한도가 아닌 멈춤의 안내 말(`slack-handler.ts` `handleRateLimitUI`) — 끄면 예전 한도 말 */
export const SUB_END_WORDS = 'sub_end_words';

/** 스위치가 켜졌나 — 파일이 없거나 못 읽거나 값이 `true` 가 아니면 꺼짐. */
export function controlOn(name: string, file = switchesFile()): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return !!v && typeof v === 'object' && v[name] === true;
  } catch {
    return false;
  }
}

/** 일지 시작 줄에 더할 칸 — 적기가 꺼져 있으면 빈 것(줄이 지금과 같음). */
export function controlStamp(on: () => boolean = () => controlOn(CONTROL_WRITE)): { pid?: number } {
  return on() ? { pid: process.pid } : {};
}
