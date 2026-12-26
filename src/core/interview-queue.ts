import type { FsrsService } from "./fsrs-service";
import type { QuestionRecord, QuestionReviewState } from "./models";
import { hasWeakRating, isHesitant } from "./question-query";
import { COMMON_KEYWORDS, recommendQuestions, RecommendationInternals, type QuestionRecommendation } from "./recommendation-engine";
import { withoutSourceAttribution } from "./source-attribution";
import { isLeech } from "./study-automation";

export type InterviewQuestion = QuestionRecord & { id: string };
export type InterviewScope = "all" | "weak" | "leech" | "hesitant" | "subject" | "filtered";
export type InterviewLinkMode = "auto-chain" | "manual-followup" | "random";

export interface InterviewLinkMeta {
  fromQuestionId: string;
  reasons: string[];
  matchedKeywords: string[];
}

export interface InterviewQueueItem {
  questionId: string;
  linkMeta: InterviewLinkMeta | null;
  extra: boolean;
}

export interface InterviewPoolConfig {
  scope: InterviewScope;
  subject?: string;
  questionIds?: string[];
}

export interface InterviewQueueConfig {
  count: number | "all";
  linkMode: InterviewLinkMode;
  maxChainLength: number;
}

export const DEFAULT_INTERVIEW_COUNT = 20;
export const DEFAULT_MAX_CHAIN_LENGTH = 3;

export const INTERVIEW_LEVEL_BARS = 7;

export function levelBars(level: number, bars = INTERVIEW_LEVEL_BARS): number {
  const clamped = Number.isNaN(level) ? 0 : Math.min(1, Math.max(0, level));
  return Math.round(Math.sqrt(clamped) * bars);
}

export const INTERVIEW_PLAYBACK_RATES: readonly number[] = [1, 1.25, 1.5];

export function nextPlaybackRate(rate: number): number {
  const nextIndex = (INTERVIEW_PLAYBACK_RATES.indexOf(rate) + 1) % INTERVIEW_PLAYBACK_RATES.length;
  return INTERVIEW_PLAYBACK_RATES[nextIndex]!;
}

export function formatPlaybackRate(rate: number): string {
  return rate === 1 ? "1.0x" : `${rate}x`;
}

export type InterviewCountChoice = 10 | 20 | 30 | "all";
export type InterviewTargetSeconds = 0 | 30 | 60 | 90;
export const INTERVIEW_TARGET_SECONDS: readonly InterviewTargetSeconds[] = [0, 30, 60, 90];

export interface InterviewPreferences {
  count: InterviewCountChoice;
  linkMode: InterviewLinkMode;
  autoRecord: boolean;
  playbackRate: number;
  targetSeconds: InterviewTargetSeconds;
  /** 블라인드 압박 모드. 켰을 때만 저장한다(예전 저장값과 모양을 같게 두려고 꺼짐은 키를 생략). */
  blindMode?: boolean;
  reviewAutoPlay: boolean;
  speakQuestion: boolean;
  hidePromptWhileSpeaking: boolean;
  /** 질문을 읽을 음성의 voiceURI(또는 이름). 빈 문자열이면 가장 좋은 한국어 음성을 자동으로 고른다. */
  voiceURI: string;
  /** 질문 읽기 속도 (INTERVIEW_SPEECH_RATES 중 하나). */
  speechRate: number;
}

/** 질문 읽기 속도 선택지. */
export const INTERVIEW_SPEECH_RATES: readonly number[] = [0.9, 1, 1.1, 1.2];

export const DEFAULT_INTERVIEW_PREFERENCES: Readonly<InterviewPreferences> = {
  count: DEFAULT_INTERVIEW_COUNT,
  linkMode: "auto-chain",
  autoRecord: true,
  playbackRate: 1,
  targetSeconds: 0,
  reviewAutoPlay: false,
  speakQuestion: false,
  hidePromptWhileSpeaking: false,
  voiceURI: "",
  speechRate: 1,
};

export function parseInterviewPreferences(value: unknown): InterviewPreferences {
  const defaults = DEFAULT_INTERVIEW_PREFERENCES;
  if (!value || typeof value !== "object") return { ...defaults };
  const { count, linkMode, autoRecord, playbackRate, targetSeconds, blindMode, reviewAutoPlay, speakQuestion, hidePromptWhileSpeaking, voiceURI, speechRate } = value as Record<string, unknown>;
  return {
    count: count === 10 || count === 20 || count === 30 || count === "all" ? count : defaults.count,
    linkMode: linkMode === "auto-chain" || linkMode === "manual-followup" || linkMode === "random" ? linkMode : defaults.linkMode,
    autoRecord: typeof autoRecord === "boolean" ? autoRecord : defaults.autoRecord,
    playbackRate: typeof playbackRate === "number" && INTERVIEW_PLAYBACK_RATES.includes(playbackRate) ? playbackRate : defaults.playbackRate,
    targetSeconds: INTERVIEW_TARGET_SECONDS.find(seconds => seconds === targetSeconds) ?? defaults.targetSeconds,
    reviewAutoPlay: typeof reviewAutoPlay === "boolean" ? reviewAutoPlay : defaults.reviewAutoPlay,
    speakQuestion: typeof speakQuestion === "boolean" ? speakQuestion : defaults.speakQuestion,
    hidePromptWhileSpeaking: typeof hidePromptWhileSpeaking === "boolean" ? hidePromptWhileSpeaking : defaults.hidePromptWhileSpeaking,
    voiceURI: typeof voiceURI === "string" && voiceURI.length <= 300 ? voiceURI : defaults.voiceURI,
    speechRate: typeof speechRate === "number" && INTERVIEW_SPEECH_RATES.includes(speechRate) ? speechRate : defaults.speechRate,
    ...(blindMode === true ? { blindMode: true } : {}),
  };
}

export function selectInterviewPool(
  questions: readonly InterviewQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  config: InterviewPoolConfig,
): InterviewQuestion[] {
  switch (config.scope) {
    case "all": return [...questions];
    case "weak": return questions.filter(({ id }) => hasWeakRating(reviews[id]));
    case "leech": return questions.filter(({ id }) => isLeech(reviews[id]));
    case "hesitant": return questions.filter(({ id }) => isHesitant(reviews[id]));
    case "subject": return questions.filter(({ subject }) => subject === config.subject);
    case "filtered": {
      const byId = new Map(questions.map(question => [question.id, question]));
      const result: InterviewQuestion[] = [];
      for (const id of new Set(config.questionIds)) {
        const question = byId.get(id);
        if (question) result.push(question);
      }
      return result;
    }
  }
}

export function shuffleQuestions<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

export function buildInterviewQueue(
  pool: readonly InterviewQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrs: FsrsService,
  config: InterviewQueueConfig,
  random?: () => number,
): InterviewQueueItem[] {
  const target = config.count === "all" ? pool.length : Math.min(config.count, pool.length);
  if (target <= 0) return [];
  const remaining = new Map(pool.map(question => [question.id, question]));
  const queue: InterviewQueueItem[] = [];
  const append = (id: string, linkMeta: InterviewLinkMeta | null) => {
    queue.push({ questionId: id, linkMeta, extra: false });
    remaining.delete(id);
  };
  for (const seed of shuffleQuestions(pool, random)) {
    if (queue.length >= target) break;
    if (!remaining.has(seed.id)) continue;
    append(seed.id, null);
    if (config.linkMode !== "auto-chain") continue;
    let last = seed;
    for (let length = 1; length < config.maxChainLength && queue.length < target; length++) {
      const recommendation = recommendQuestions(last, [...remaining.values()], reviews, fsrs, { limit: 3 })[0];
      if (!recommendation?.question.id) break;
      const next = remaining.get(recommendation.question.id)!;
      append(next.id, linkMetaFor(last, recommendation));
      last = next;
    }
  }
  return queue;
}

function keywordNames(question: QuestionRecord): Set<string> {
  return new Set([...question.coreKeywords, ...question.subKeywords]
    .map(({ target }) => RecommendationInternals.normalizeKeyword(target))
    // 추천 점수 계산과 같게 '개념'·'정의' 같은 일반어는 일치 키워드로 보여 주지 않는다.
    .filter(name => Boolean(name) && !COMMON_KEYWORDS.has(name)));
}

export function linkMetaFor(base: InterviewQuestion, recommendation: QuestionRecommendation): InterviewLinkMeta {
  const candidateKeywords = keywordNames(recommendation.question);
  return {
    fromQuestionId: base.id,
    reasons: [...recommendation.reasons],
    matchedKeywords: [...keywordNames(base)].filter(name => candidateKeywords.has(name)),
  };
}

export function findManualFollowUps(
  current: InterviewQuestion,
  pool: readonly InterviewQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrs: FsrsService,
  excludeIds: Iterable<string>,
  limit = 5,
): QuestionRecommendation[] {
  const excluded = new Set(excludeIds);
  excluded.add(current.id);
  return recommendQuestions(current, pool.filter(({ id }) => !excluded.has(id)), reviews, fsrs, { limit });
}

export function insertFollowUp(
  queue: readonly InterviewQueueItem[],
  currentIndex: number,
  questionId: string,
  linkMeta: InterviewLinkMeta | null,
): { queue: InterviewQueueItem[]; extra: boolean } {
  const updated = [...queue];
  const index = updated.findIndex(item => item.questionId === questionId);
  if (index >= 0 && index <= currentIndex) return { queue: updated, extra: false };
  const existing = index >= 0 ? updated.splice(index, 1)[0] : undefined;
  // 당겨 온 질문 바로 뒤에서 그 질문을 연계 원본으로 삼던 항목은 이제 원본과 떨어지므로 연계 표시를 지운다.
  const follower = existing ? updated[index] : undefined;
  if (follower?.linkMeta?.fromQuestionId === questionId) updated[index] = { ...follower, linkMeta: null };
  updated.splice(currentIndex + 1, 0, { questionId, linkMeta, extra: existing?.extra ?? true });
  return { queue: updated, extra: !existing };
}

export type InterviewPhase = "practicing" | "completed" | "reviewing";
export type InterviewKeyAction =
  | "next" | "rerecord" | "followup" | "escape" | "enter-review"
  | "toggle-play" | "prev" | "back5" | "forward5" | "fullscreen" | "rate"
  | "toggle-retry" | "toggle-autoplay" | "skip-speech" | "replay-question"
  | `mention-${MentionShortcutNumber}`;

/** 리뷰에서 숫자 키 1~9로 N번째 핵심 키워드의 「언급?」 체크를 토글한다. */
export type MentionShortcutNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface InterviewKeyInput {
  code: string;
  isComposing?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const shortcuts: Record<InterviewPhase, ReadonlyMap<string, InterviewKeyAction>> = {
  practicing: new Map([
    ["Enter", "next"], ["NumpadEnter", "next"], ["KeyR", "rerecord"], ["Tab", "followup"],
    ["Space", "skip-speech"], ["KeyL", "replay-question"],
  ]),
  completed: new Map([["Enter", "enter-review"], ["NumpadEnter", "enter-review"]]),
  reviewing: new Map([
    ["Space", "toggle-play"], ["KeyP", "toggle-play"], ["ArrowLeft", "prev"],
    ["ArrowRight", "next"], ["Enter", "next"], ["NumpadEnter", "next"],
    ["BracketLeft", "back5"], ["BracketRight", "forward5"],
    // 리뷰 배속 버튼을 키보드로도 바꿀 수 있게 한다 (Tab 포커스 이동은 막혀 있으므로).
    ["KeyS", "rate"], ["KeyM", "toggle-retry"], ["KeyA", "toggle-autoplay"],
  ]),
};

export function interviewKeyAction(phase: InterviewPhase, input: InterviewKeyInput): InterviewKeyAction | null {
  const { code, isComposing, ctrlKey, metaKey, altKey, shiftKey } = input;
  if (isComposing || ctrlKey || metaKey || altKey || (code === "Tab" && shiftKey)) return null;
  if (code === "Escape") return "escape";
  if (code === "KeyF" && phase !== "completed") return "fullscreen";
  const mention = phase === "reviewing" ? /^(?:Digit|Numpad)([1-9])$/.exec(code) : null;
  if (mention) return `mention-${Number(mention[1]) as MentionShortcutNumber}`;
  return shortcuts[phase].get(code) ?? null;
}

function durationSeconds(ms: number): number {
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
}

export function formatClock(ms: number): string {
  const seconds = durationSeconds(ms);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatTotalDuration(ms: number): string {
  const seconds = durationSeconds(ms);
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

export const SILENCE_LEVEL_THRESHOLD = 0.03;
export const SILENCE_WARN_MS = 6000;

export interface SilenceMonitorState {
  heardVoice: boolean;
  silentSinceMs: number | null;
  warningVisible: boolean;
}

export function createSilenceMonitor(): SilenceMonitorState {
  return { heardVoice: false, silentSinceMs: null, warningVisible: false };
}

export function updateSilenceMonitor(state: SilenceMonitorState, level: number, recordedMs: number): SilenceMonitorState {
  if (state.heardVoice || level >= SILENCE_LEVEL_THRESHOLD) {
    return { heardVoice: true, silentSinceMs: null, warningVisible: false };
  }
  const silentSinceMs = state.silentSinceMs ?? recordedMs;
  return { heardVoice: false, silentSinceMs, warningVisible: recordedMs - silentSinceMs >= SILENCE_WARN_MS };
}

export interface InterviewStatsInput {
  order: number;
  durationMs: number | null;
}

export interface InterviewSessionStats {
  totalQuestions: number;
  recordedCount: number;
  totalDurationMs: number;
  averageDurationMs: number | null;
  longest: { order: number; durationMs: number } | null;
  overtimeCount: number;
}

export function summarizeInterviewSession(items: readonly InterviewStatsInput[], targetSeconds: number): InterviewSessionStats {
  let recordedCount = 0;
  let totalDurationMs = 0;
  let longest: InterviewSessionStats["longest"] = null;
  let overtimeCount = 0;
  for (const { order, durationMs } of items) {
    if (durationMs === null) continue;
    recordedCount++;
    totalDurationMs += durationMs;
    if (!longest || durationMs > longest.durationMs) longest = { order, durationMs };
    if (targetSeconds > 0 && durationMs > targetSeconds * 1000) overtimeCount++;
  }
  return {
    totalQuestions: items.length,
    recordedCount,
    totalDurationMs,
    averageDurationMs: recordedCount ? Math.round(totalDurationMs / recordedCount) : null,
    longest,
    overtimeCount,
  };
}

const GREEK_NAMES: Readonly<Record<string, string>> = {
  alpha: "알파", beta: "베타", gamma: "감마", Gamma: "감마", delta: "델타", Delta: "델타",
  epsilon: "엡실론", varepsilon: "엡실론", zeta: "제타", eta: "에타", theta: "세타", Theta: "세타",
  kappa: "카파", lambda: "람다", Lambda: "람다", mu: "뮤", nu: "뉴", xi: "크사이",
  pi: "파이", Pi: "파이", rho: "로", sigma: "시그마", Sigma: "시그마", tau: "타우",
  phi: "파이", varphi: "파이", Phi: "파이", chi: "카이", psi: "프사이", omega: "오메가", Omega: "오메가",
};

/** 수식 하나를 읽을 수 있는 말로 바꿀 때, 이보다 길어지면 읽기 어려워 "수식"으로 줄인다. */
const MAX_SPOKEN_MATH = 40;

/**
 * 인라인 수식($…$)을 낭독용 말로 바꾼다.
 * 변수·숫자·그리스 문자·제곱·첨자·간단한 연산만 읽고, 분수·적분·합 같은 복합 수식은 "수식"으로 줄인다.
 */
export function speakableMath(tex: string): string {
  let text = tex.trim()
    .replace(/\\(?:text|mathrm|operatorname|mathit|mathbf)\{([^{}\\]*)\}/g, " $1 ")
    .replace(/\\([A-Za-z]+)(?![A-Za-z])/g, (whole, name: string) => GREEK_NAMES[name] ? ` ${GREEK_NAMES[name]} ` : whole)
    .replace(/\\(hat|bar|sqrt)\{([^{}\\]+)\}/g, (_whole, mark: string, inner: string) =>
      mark === "sqrt" ? ` 루트 ${inner} ` : ` ${inner} ${mark === "hat" ? "햇" : "바"} `)
    .replace(/\^(?:\{\s*2\s*\}|2(?![0-9]))/g, " 제곱 ")
    .replace(/\^(?:\{\s*3\s*\}|3(?![0-9]))/g, " 세제곱 ")
    .replace(/\^(?:\{\s*T\s*\}|T)/g, " 전치 ")
    .replace(/\^\{\s*-\s*1\s*\}/g, " 역 ")
    .replace(/\^(?:\{([^{}\\]+)\}|([A-Za-z]|[0-9]+))/g, (_whole, braced?: string, single?: string) => ` 의 ${(braced ?? single)!.trim()} 제곱 `)
    .replace(/_(?:\{([^{}\\]+)\}|([A-Za-z0-9]))/g, (_whole, braced?: string, single?: string) => ` ${(braced ?? single)!.trim()} `)
    .replace(/\\%/g, "%")
    .replace(/\\[,;: !]/g, " ")
    .replace(/\\times(?![A-Za-z])|\\cdot(?![A-Za-z])/g, " 곱하기 ")
    .replace(/\\pm(?![A-Za-z])/g, " 플러스마이너스 ")
    .replace(/\\(?:leq|le)(?![A-Za-z])/g, " 작거나 같다 ")
    .replace(/\\(?:geq|ge)(?![A-Za-z])/g, " 크거나 같다 ")
    .replace(/\\(?:neq|ne)(?![A-Za-z])/g, " 같지 않다 ")
    .replace(/\+/g, " 플러스 ")
    .replace(/-/g, " 마이너스 ")
    .replace(/=/g, " 이퀄 ")
    .replace(/</g, " 작다 ")
    .replace(/>/g, " 크다 ")
    .replace(/\//g, " 나누기 ");
  text = text.replace(/\s+/g, " ").trim();
  // 남은 명령어·괄호·첨자 기호가 있으면 복합 수식이다.
  if (!text || /[\\{}^_&|]/.test(text) || text.length > MAX_SPOKEN_MATH) return "수식";
  return text;
}

/**
 * 줄 앞 문제 번호(Q1., Q1-2), **Q3.**, [Q4], 인용·제목·목록 기호 뒤의 Q5: 등). 번호 뒤에
 * 구분 기호가 있을 때만 번호로 본다. "Q3 사분위수", "Q1-Q3 범위"처럼 공백·하이픈만
 * 오는 경우는 본문 용어일 수 있어 그대로 읽는다.
 */
const LEADING_QUESTION_NUMBER =
  /^([ \t]*(?:(?:>[ \t]*|(?:#+|[-*+]|\d+\.)[ \t]+))*)[*_~]*[[(【]?[*_~]*[ \t]*Q[ \t]*\d+(?:[ \t]*[-.][ \t]*\d+)*[ \t]*(?:[*_~]*[\])】.:：][*_~]*)+[ \t]*/gim;

function speakableMarkdown(markdown: string): string {
  return markdown
    // 닫는 펜스는 여는 펜스와 같은 문자로 같거나 더 길게 쓸 수 있다.
    .replace(/^[ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^[ \t]*\1[`~]*[\t ]*\r?$/gm, " 코드 ")
    // 문제 번호는 읽지 않는다. 수식 변환 전에 지워야 수식이 풀린 글자를 번호로 오인하지 않는다.
    .replace(LEADING_QUESTION_NUMBER, "$1")
    // 블록 수식($$…$$)은 길어서 "수식"으로 줄이고, 인라인 수식은 짧으면 읽는다.
    .replace(/\$\$[\s\S]*?\$\$|\$([^$\r\n]+)\$/g, (_whole, inline?: string) => ` ${inline === undefined ? "수식" : speakableMath(inline)} `)
    .replace(/!\[\[[^\]\r\n]+\]\]|!\[[^\]\r\n]*\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g, "")
    .replace(/\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g, (_link, target: string, label?: string) =>
      label ?? target.split("#", 1)[0]!.replace(/\.md$/i, "").split("/").pop()!)
    .replace(/\[([^\]\r\n]+)\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g, "$1")
    .replace(/^[ \t]*(?:(?:>[ \t]*|(?:#+|[-*+]|\d+\.)[ \t]+))+/gm, "")
    .replace(/\*+|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 실전 낭독용: 제목(큰 주제)은 빼고 질문 본문만 읽는다. 본문이 비면(출처 줄뿐인 경우 포함) 제목을 읽는다. */
export function speakablePrompt(heading: string, questionMarkdown: string): string {
  const body = speakableMarkdown(withoutSourceAttribution(questionMarkdown));
  return body || speakableMarkdown(heading);
}

export function extractSpeakableText(heading: string, questionMarkdown: string): string {
  const title = speakableMarkdown(heading);
  const body = speakableMarkdown(withoutSourceAttribution(questionMarkdown));
  if (!body || body === title) return title;
  if (!title) return body;
  return `${title}${/[.?!。？！]$/.test(title) ? "" : "."} ${body}`;
}
