/**
 * 가짜 GPT 크레딧 도구 실행기 — `check-gpt-runner.mjs` 가 `GPT_RUNNER_CMD` 로 끼운다. 진짜 API 를 안 부른다.
 *
 *   node fake-gpt-runner.mjs --spec <명세> --out <결과>
 *
 * `FAKE_GPT_RESULT`(JSON)를 결과 파일에 쓰고, 받은 명세는 `FAKE_GPT_SPEC_COPY` 에 복사한다. `FAKE_GPT_RESULT` 가 `crash` 면
 * 결과 없이 rc 1, `hang` 이면 진행 기록(status running, 쓰기 1번)만 쓰고 끝나지 않는다(시간 초과 시험).
 */
import fs from 'node:fs';

const arg = (k) => process.argv[process.argv.indexOf(k) + 1];
const spec = arg('--spec');
const out = arg('--out');
if (process.env.FAKE_GPT_SPEC_COPY) fs.copyFileSync(spec, process.env.FAKE_GPT_SPEC_COPY);
const mode = process.env.FAKE_GPT_RESULT ?? '';
if (mode === 'crash') process.exit(1);
if (mode === 'hang') {
  fs.writeFileSync(out, JSON.stringify({ status: 'running', write_calls: 1, tool_calls: 3 }), 'utf-8');
  setInterval(() => {}, 1000);
} else {
  fs.writeFileSync(out, mode, 'utf-8');
}
