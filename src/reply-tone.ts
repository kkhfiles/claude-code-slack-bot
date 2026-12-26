/**
 * 세나 DM 답의 합쇼체 끝말(「필요합니다」)을 올리기 직전에 해요체(「필요해요」)로 바꾼다 — 2026-12-26, work-assistant TSK-141.161.
 *
 * **왜** — 정체성이 「해요체로 맺고 합쇼체를 섞지 않는다」인데 글로만 있어 네 번 어겼다(사고 ic-20261130-4, ic-20261217-8 과 재발).
 * 다시 쓰게 하면 답이 늦어지므로 코드가 바로 바꾼다. 모델도, 새 차례도 없다.
 *
 * **아는 끝말만 바꾼다** — 못 가르는 것(「삽니다」 = 사다, 살다)은 그대로 둔다. 틀리게 바꾼 말이 합쇼체보다 나쁘다.
 *
 * **안 바꾸는 곳** — 코드(``` 와 `), 인용(「」 『』 “” "" ‘’ '' 와 `>` 줄), 주소와 슬랙 표시(`<…>`), 굳은 인사말(「감사합니다」),
 * 남에게 보낼 초안. 초안은 인용 없이 본문에 그대로 쓰는 일이 있어(메일 글), 초안으로 보이는 답은 통째로 둔다(`looksLikeDraft`).
 *
 * **스위치** — `sena-switches.json` 의 `"reply_tone": true` 일 때만. 부를 때마다 읽으므로 끄면 바로 예전대로 나간다.
 */
import { controlOn } from './control-switch';
import { Logger } from './logger';

const logger = new Logger('ReplyTone');

export const REPLY_TONE = 'reply_tone';

/** 한글 한 글자를 첫소리, 가운뎃소리, 끝소리로 — 한글이 아니면 null. */
function parts(ch: string | undefined): [number, number, number] | null {
  const c = (ch ?? '').charCodeAt(0) - 0xac00;
  return c >= 0 && c < 11172 ? [Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28] : null;
}
const join = (cho: number, jung: number, jong = 0) => String.fromCharCode(0xac00 + cho * 588 + jung * 28 + jong);

const table = (s: string) => new Map(s.trim().split(/\s+/).map((p) => p.split('=') as [string, string]));

/** 「~습니다」 앞의 받침 있는 줄기 → 해요체. 끝이 같으면 앞에 무엇이 붙어도 맞는 것만(「알아듣」, 「승인받」). */
const CONSONANT = table(`
  없=없어 않=않아 맞=맞아 같=같아 남=남아 적=적어 닫=닫아 넣=넣어 읽=읽어 여쭙=여쭤 막=막아 받=받아 붙=붙어
  이렇=이래 그렇=그래 저렇=저래 어렵=어려워 잡=잡아 찾=찾아 낫=나아 맡=맡아 싣=실어 좋=좋아 작=작아 많=많아 쉽=쉬워 죽=죽어
  덮=덮어 담=담아 좁=좁아 듣=들어 스럽=스러워 끄럽=끄러워 잇=이어 낮=낮아 낡=낡아 잃=잃어 앉=앉아 높=높아 넘=넘어 쌓=쌓아
  굳=굳어 묶=묶어 짓=지어 뽑=뽑아 싶=싶어 가깝=가까워 찍=찍어 믿=믿어 얹=얹어 넓=넓어 놓=놓아 박=박아 먹=먹어 늦=늦어
  끊=끊어 옅=옅어 훑=훑어 뒤집=뒤집어 괜찮=괜찮아 접=접어 짚=짚어 엮=엮어 짧=짧아 가볍=가벼워 무겁=무거워 줍=주워 닿=닿아
  솟=솟아 심=심어 밝=밝아 깎=깎아 얻=얻어 뺏=뺏어 돕=도와 새롭=새로워 까다롭=까다로워 웃=웃어 익=익어 겪=겪어 갖=가져
  맺=맺어 꽂=꽂아 꼽=꼽아 긋=그어 반갑=반가워 즐겁=즐거워 뜨겁=뜨거워 차갑=차가워 두껍=두꺼워 입=입어 씻=씻어 벗=벗어
`);

/** 「~ㅂ니다」 — 끝 글자로만 정해지지 않는 줄기. 긴 것부터 맞춘다. */
const VOWEL = table(`
  아닙=아니에 합=해 됩=돼 봅=봐 둡=둬 여쭙=여쭤 씁=써 갑=가 옵=와 셉=세어 켭=켜 냅=내 뺍=빼 잽=재 뗍=떼 샙=새 쪼갭=쪼개
  보탭=보태 없앱=없애 섭=서 폅=펴 만듭=만들어 듭=들어 바뀝=바뀌어 나뉩=나뉘어 뜁=뛰어 큽=커 뜹=떠 나쁩=나빠 기쁩=기뻐 아픕=아파 고픕=고파 슬픕=슬퍼
  납=나 모읍=모아 쌉=싸 견줍=견줘 멈춥=멈춰 맞춥=맞춰 낮춥=낮춰 늦춥=늦춰 감춥=감춰 갖춥=갖춰 바꿉=바꿔 나눕=나눠 다룹=다뤄 미룹=미뤄 이룹=이뤄
  거둡=거둬 기웁=기울어 머뭅=머물러 드뭅=드물어 부풉=부풀어 잠급=잠가 그럽=그래 꾸밉=꾸며 다닙=다녀
  모릅=몰라 다릅=달라 부릅=불러 고릅=골라 가릅=갈라 누릅=눌러 거릅=걸러 따릅=따라 오릅=올라 자릅=잘라 나릅=날라 빠릅=빨라
  흐릅=흘러 지릅=질러 치릅=치러 두릅=둘러 기릅=길러 마십=마셔 모십=모셔 십=세
`);

/** 낱말이 통째로 이것일 때만 — 앞에 글자가 붙으면 다른 말이 된다(「압니다」와 「보압니다」). */
const WHOLE = table(`
  압=알아 돕=돌아 엽=열어 늡=늘어 깁=길어 웁=울어 풉=풀어 멉=멀어 밉=밀어 쉽=쉬어 끕=꺼 찹=차 탑=타 짭=짜 튑=튀어
  자랍=자라 모자랍=모자라 놀랍=놀라
  보입=보여 쓰입=쓰여 모입=모여 벌입=벌여 꼬입=꼬여
`);

/** 「~이다」가 아니라 「이」로 끝나는 동사 — 「이에요」를 붙이면 틀린다. */
const VERB_I = /(?:붙|높|섞|쌓|묶|놓|움직|죽|끓|꺾|깎|덮|기울|반짝|망설|깜빡|깜박|번쩍|들썩|끄덕|속삭|늘|사들|길들|[아어여워와둬]들|선보|돋보|엿보|내보)입$/;
/** 띄어 쓰지 않은 「커보입니다」 — 「정보입니다」, 「후보입니다」와 가른다. */
const LOOKS = /[아어여해커워와져려혀겨펴쳐돼]보입$/;
/** 「달라보입니다」인지 「화보입니다」인지 못 가르는 것 */
const LOOKS_MAYBE = /보입$/;
/** 무엇인지 앞말 없이는 못 가르는 것 */
const UNSURE = new Set(['들입', '속입', '줄입', '녹입', '먹입', '조입', '싸입', '트입', '파입', '덧입', '숙입']);

/**
 * 「~겠습니다」가 하겠다는 말인 줄기(「할게요」) — **통째로 맞을 때만**. 끝만 맞추면 「위험하겠습니다」(짐작)가 「위험할게요」(약속)가 되고
 * 「시간이 더 들어가겠습니다」가 「들어갈게요」가 된다. 느낌이나 물음이면 「~겠어요」, 그 밖은 둔다.
 */
const WILL = table(`
  만들=만들 여쭙=여쭐 여쭤보=여쭤볼 보=볼 해보=해볼 알아보=알아볼 찾아보=찾아볼 살펴보=살펴볼 넣=넣을 올리=올릴 고치=고칠 두=둘 해두=해둘 않=않을 기다리=기다릴 가=갈 바꾸=바꿀 적=적을 맞추=맞출
  남기=남길 합치=합칠 드리=드릴 알려드리=알려드릴 보내드리=보내드릴 말씀드리=말씀드릴 보고드리=보고드릴 닫=닫을 돌리=돌릴 지우=지울 다루=다룰 쓰=쓸 빼=뺄 부르=부를 보내=보낼 나누=나눌 고르=고를
  접=접을 채우=채울 붙이=붙일 옮기=옮길 챙기=챙길 살피=살필 알리=알릴 미루=미룰 찾=찾을 읽=읽을 묶=묶을 풀=풀 열=열 걸=걸
  세=셀 짜=짤 밝히=밝힐 끄=끌 켜=켤 넘기=넘길 시키=시킬 재=잴 잡=잡을 매기=매길 내=낼 다듬=다듬을 모으=모을 맡=맡을 맡기=맡길
`);
const FEEL = /(?:좋|알|모르|시)$/;
/** 「~하겠습니다」가 하겠다는 말인 앞말 — 이것도 통째로 */
const WILL_HA = /^(?:안|못|그렇게|확인|재확인|진행|정리|보고|반영|수정|추가|삭제|제거|등록|준비|시작|계속|전달|공유|검토|재검토|조사|점검|기록|작성|요약|비교|대조|측정|시험|적용|마무리|처리|교체|제외|포함|요청|답|답변|말|말씀|생각|완료|설명|안내|예약|취소|저장|복구|정)?하$/;

const FIXED = /^(?:감사|죄송|송구|고맙|축하|수고|안녕|실례|바랍|환영)/;
const OBJECT = /(?:을|를|걸)$/;

/** 「이에요」인가 「예요」인가 — 앞 글자를 읽는 소리의 받침. 모르면 null. */
function copula(before: string): string | null {
  // 「…」 안의 끝 글자로 읽는다. 괄호와 코드 뒤는 무엇을 읽는지 몰라 둔다
  const ch = /[」』”"’'*_]$/.test(before) ? before.replace(/[」』”"’'*_]+$/, '').slice(-1) : before.slice(-1);
  const p = parts(ch);
  if (p) return p[2] ? '이에요' : '예요';
  if (/[0-9]/.test(ch)) {
    const num = before.replace(/[」』”"’'*_]+$/, '');
    if (/\$[\d,.]+$/.test(num)) return '예요';                              // 1.80달러
    if (/\d:00$/.test(num)) return '예요';                                  // 16시
    if (/\d:\d\d$/.test(num)) return '이에요';                              // 21분
    if (/\d\/\d+$/.test(num) && /[2459]$/.test(num)) return null;           // 10/2 는 날짜(2일)인지 분수(2)인지 모른다
    return /[013678]/.test(ch) ? '이에요' : '예요';
  }
  if (ch === '%') return '예요';
  const caps = /(?:^|[^A-Za-z0-9_./-])[A-Z]*([A-Z])$/.exec(before);
  return caps && /[^A-Za-z]?[A-Z]{2,}$/.test(before) ? (/[LMNR]/.test(caps[1]) ? '이에요' : '예요') : null;
}

const longest = (map: Map<string, string>, stem: string): string | null => {
  for (let n = Math.min(4, stem.length); n > 0; n--) {
    const v = map.get(stem.slice(-n));
    if (v !== undefined) return stem.slice(0, -n) + v;
  }
  return null;
};

/** 「이다」가 아니라 「이」로 끝나는 동사이거나 그럴 수 있는 것 */
const isVerbI = (stem: string) => WHOLE.has(stem) || VERB_I.test(stem) || UNSURE.has(stem) || looksMaybe(stem);
/** 「커보입니다」 꼴 — 앞이 받침 없는 ㅏ, ㅐ, ㅓ, ㅕ, ㅘ, ㅝ 면 「정보입니다」가 아닐 수 있다 */
function looksMaybe(stem: string): boolean {
  const p = LOOKS_MAYBE.test(stem) ? parts(stem.slice(-3, -2)) : null;
  return !!p && p[2] === 0 && [0, 1, 4, 6, 9, 14].includes(p[1]);
}

/**
 * 끝 낱말 하나 — 「필요합니다」 → 「필요해요」. 못 가르면 null.
 * `before` 는 같은 줄에서 그 낱말 앞의 글(띄어쓰기까지), 「입니다」만 따로 서면 앞 글자를 읽는다.
 */
export function politeWord(word: string, before = ''): string | null {
  if (FIXED.test(word)) return null;
  const prev = before.trimEnd().split(/\s/).pop() ?? '';
  let m: RegExpExecArray | null;
  if ((m = /^(.*)십시오$/.exec(word))) return `${m[1]}세요`;
  if ((m = /^(.*)겠습니까$/.exec(word))) return `${m[1]}겠어요`;
  if ((m = /^(.*[있없]|.*[았었했됐갔왔봤줬났냈렸졌겼쳤켰])습니까$/.exec(word))) return `${m[1]}나요`;
  if ((m = /^(.*)([합됩입])니까$/.exec(word))) {
    if (m[2] === '입') return m[1] && !isVerbI(`${m[1]}입`) ? `${m[1]}인가요` : null;
    return `${m[1]}${m[2] === '합' ? '하' : '되'}나요`;
  }
  if ((m = /^(.*)겠습니다$/.exec(word))) {
    const stem = m[1];
    if (FEEL.test(stem)) return `${stem}겠어요`;
    if (WILL_HA.test(stem)) return `${stem.slice(0, -1)}할게요`;
    return WILL.has(stem) ? `${WILL.get(stem)}게요` : null;
  }
  if ((m = /^(.+)습니다$/.exec(word))) {
    const stem = m[1];
    if (parts(stem.slice(-1))?.[2] === 20) return `${stem}어요`;            // 있, 했, 갔 — 받침 ㅆ
    if (stem === '묻') return /에$/.test(prev) ? null : '물어요';            // 「기록에 묻습니다」는 파묻다일 수 있다
    const v = longest(CONSONANT, stem);
    return v ? `${v}요` : null;
  }
  if (!(m = /^(.*)니다$/.exec(word)) || !m[1]) return null;
  const stem = m[1];
  const last = parts(stem.slice(-1));
  if (!last || last[2] !== 17) return null;                                 // 받침 ㅂ 이 아니면 「아니다」 같은 말
  if (WHOLE.has(stem)) return `${WHOLE.get(stem)}요`;
  if (stem === '줍') return OBJECT.test(prev) || /[아어여해워와려켜겨혀져쳐]$/.test(prev) ? '줘요' : null;   // 주다, 줄다
  if (stem === '겁') {                                                       // 전화를 겁니다, 했을 겁니다, 보일 겁니다. 「예약을 겁니다」는 둔다
    if (/를$/.test(prev)) return '걸어요';
    if (/을$/.test(prev)) return parts(prev.slice(-2, -1))?.[2] === 20 || /[없않같많좋싶]을$/.test(prev) ? '거예요' : null;
    return parts(prev.slice(-1))?.[2] === 8 && !/(?:오늘|[내매메]일)$/.test(prev) ? '거예요' : null;
  }
  if (stem === '답') return OBJECT.test(prev) ? '달아요' : null;            // 표시를 답니다, 「했답니다」
  if (stem === '줄입' && OBJECT.test(prev)) return '줄여요';
  if (stem === '줄입' && /(?:^|[^가-힣])(?:한|두|세|네|몇|[0-9]+)$/.test(` ${prev}`)) return '줄이에요';
  if (UNSURE.has(stem)) return null;
  if (stem.endsWith('입')) {
    if (VERB_I.test(stem) || LOOKS.test(stem)) return `${stem.slice(0, -1)}여요`;
    if (looksMaybe(stem)) return null;
    if (stem === '것입') return '거예요';
    const noun = stem.slice(0, -1);
    const end = noun ? copula(noun) : /\s$/.test(before) ? null : copula(before);
    return end && `${noun}${end}`;
  }
  if (/[부적]십$/.test(stem)) return null;                                  // 눈이 부십니다, 땅을 적십니다 — 「세요」가 아니다
  const irregular = longest(VOWEL, stem);
  if (irregular) return `${irregular}요`;
  // 규칙대로 줄어드는 줄기 — 「올립」 → 「올려」, 「지웁」 → 「지워」
  const [cho, jung] = last;
  if (jung === 20 && [0, 1, 5, 12, 14, 15, 18].includes(cho)) return `${stem.slice(0, -1)}${join(cho, 6)}요`;
  if (jung === 13 && cho === 11 && stem.length > 1) return `${stem.slice(0, -1)}${join(cho, 14)}요`;
  if (/[어아여해려켜겨혀져쳐워와봐내]줍$/.test(stem)) return `${stem.slice(0, -1)}줘요`;
  return null;
}

/** 바꾸지 않는 구간 — 코드, 인용, 주소와 슬랙 표시, 파일 이름. `>>>` 는 그 뒤가 전부 인용이다. 안쪽 말 점검(`internal-labels.ts`)도 같이 쓴다. */
export const KEEP = new RegExp([
  '```[\\s\\S]*?(?:```|(?![\\s\\S]))', '`[^`\\n]*`', '^[ \\t]*(?:>>>|&gt;&gt;&gt;)[\\s\\S]*', '^[ \\t]*(?:>|&gt;).*$', '「[^」]*」', '『[^』]*』', '“[^”]*”', '‘[^’]*’',
  '"[^"\\n]*"', "(?<![A-Za-z0-9])'[^'\\n]*'", '<[^<>\\n]*>', '\\]\\([^)\\n]*\\)', '(?:https?|file)://\\S+', '[^\\s,()|*]+\\.[A-Za-z][A-Za-z0-9]{1,4}(?![A-Za-z0-9])',
].join('|'), 'gm');

/** 뒤에 「라고」, 「고 적혀」가 오면 옮긴 말이라 둔다. */
const ENDING = /(?<![_/가-힣])[가-힣]*(?:니다|니까|십시오)(?![가-힣_]|[ \t]*(?:이?라고|이?라는|하고 |고 (?:적|쓰|말|답)))/g;

/** 남에게 보낼 글이 인용 없이 본문에 든 답인가 — 인사말, 맺음말, 「메일 초안:」 같은 머리. 그런 답은 통째로 둔다. */
export function looksLikeDraft(text: string): boolean {
  const body = text.replace(/「[^」]*」|`[^`\n]*`/g, ' ');
  return /안녕하(?:세요|십니까)|감사합니다|부탁드립니다|부탁드리겠습니다/.test(body)
    || /^[ \t]*(?:[가-힣A-Za-z]+[ \t]+){1,3}(?:드림|올림|배상)[ \t]*$/m.test(body)
    || /^\s*[*_]*(?:제목|수신|받는 사람|본문)[*_]*\s*[:：]/m.test(body)
    || /(?:초안|문안|문구|본문|답장|답글|회신(?:할| 글)?|보낼 (?:글|말|메시지)|메시지)[^\n]{0,30}[:：][*_]*\s*$/m.test(body);
}

/**
 * 실장님이 글을 써 달라거나 고쳐 달라고 하신 말인가 — 그때는 세나 말(해요체)이 하나도 없는 줄을 초안으로 보고 둔다.
 * 그런 말이 없어도 불릿이 아닌 줄은 똑같이 본다 — 세나의 자료 줄은 불릿이고, 따로 선 합쇼체 문단은 남에게 보낼 글일 수 있다.
 */
const ASKED_TEXT = /(?:초안|문안|문구|답장|회신|메일|메시지|댓글|공지|글|문장|보고서)[^\n]{0,12}(?:써|쓰|작성|다듬|고쳐|만들|적어|바꿔)|정중|공손|부드럽|간결|짧게|다듬|다시 써|번역|말투/;
const BULLET = /^[ \t]*(?:[•◦▪*\-·✕▶⚠]|\d+[.)])/;
/** 「주요 안건」, 「필요 시」의 「요」는 끝말이 아니다 — 뒤가 문장 끝일 때만 */
const SENA_ENDING = /[가-힣](?:요|죠)[*_~]*(?=[ \t]*(?:[.!?…,~)—:]|$|\p{Extended_Pictographic}))/u;

/** 답 글의 합쇼체 끝말을 해요체로 — 바꾼 글과 바꾼 짝. 초안으로 보이면 그대로. */
export function politeReply(text: string, question = ''): { text: string; changed: Array<[string, string]> } {
  const changed: Array<[string, string]> = [];
  if (!text || !/니다|니까|십시오/.test(text) || looksLikeDraft(text)) return { text, changed };
  const asked = ASKED_TEXT.test(question);
  const keep = [...text.matchAll(KEEP)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
  const out = text.replace(ENDING, (word, at: number) => {
    if (keep.some(([a, b]) => at < b && at + word.length > a)) return word;
    const from = at ? text.lastIndexOf('\n', at - 1) + 1 : 0;
    const whole = text.slice(from).split('\n', 1)[0];
    if ((asked || (!BULLET.test(whole) && text.trim() !== whole.trim())) && !SENA_ENDING.test(whole)) return word;
    const to = politeWord(word, text.slice(from, at));
    if (!to || to === word) return word;
    changed.push([word, to]);
    return to;
  });
  return { text: out, changed };
}

/** 슬랙에 올릴 답 — 스위치가 꺼졌거나 넘어지면 받은 그대로. */
export function toneReply(text: string, question = '', on: () => boolean = () => controlOn(REPLY_TONE)): string {
  try {
    if (!on()) return text;
    const r = politeReply(text, question);
    if (r.changed.length) logger.info('답의 끝말을 해요체로 바꿈', { n: r.changed.length });
    return r.text;
  } catch (error) {
    logger.warn('끝말 바꾸기 실패 — 그대로 올립니다', { error: String(error) });
    return text;
  }
}
