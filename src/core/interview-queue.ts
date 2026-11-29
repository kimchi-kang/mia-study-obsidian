import type { FsrsService } from "./fsrs-service";
import type { QuestionRecord, QuestionReviewState } from "./models";
import { hasWeakRating } from "./question-query";
import { COMMON_KEYWORDS, recommendQuestions, RecommendationInternals, type QuestionRecommendation } from "./recommendation-engine";
import { isLeech } from "./study-automation";

export type InterviewQuestion = QuestionRecord & { id: string };
export type InterviewScope = "all" | "weak" | "leech" | "subject" | "filtered";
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

export interface InterviewPreferences {
  count: InterviewCountChoice;
  linkMode: InterviewLinkMode;
  autoRecord: boolean;
  playbackRate: number;
}

export const DEFAULT_INTERVIEW_PREFERENCES: Readonly<InterviewPreferences> = {
  count: DEFAULT_INTERVIEW_COUNT,
  linkMode: "auto-chain",
  autoRecord: true,
  playbackRate: 1,
};

export function parseInterviewPreferences(value: unknown): InterviewPreferences {
  const defaults = DEFAULT_INTERVIEW_PREFERENCES;
  if (!value || typeof value !== "object") return { ...defaults };
  const { count, linkMode, autoRecord, playbackRate } = value as Record<string, unknown>;
  return {
    count: count === 10 || count === 20 || count === 30 || count === "all" ? count : defaults.count,
    linkMode: linkMode === "auto-chain" || linkMode === "manual-followup" || linkMode === "random" ? linkMode : defaults.linkMode,
    autoRecord: typeof autoRecord === "boolean" ? autoRecord : defaults.autoRecord,
    playbackRate: typeof playbackRate === "number" && INTERVIEW_PLAYBACK_RATES.includes(playbackRate) ? playbackRate : defaults.playbackRate,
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
  | "toggle-play" | "prev" | "back5" | "forward5" | "fullscreen" | "rate";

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
  ]),
  completed: new Map([["Enter", "enter-review"], ["NumpadEnter", "enter-review"]]),
  reviewing: new Map([
    ["Space", "toggle-play"], ["KeyP", "toggle-play"], ["ArrowLeft", "prev"],
    ["ArrowRight", "next"], ["Enter", "next"], ["NumpadEnter", "next"],
    ["BracketLeft", "back5"], ["BracketRight", "forward5"],
    // 리뷰 배속 버튼을 키보드로도 바꿀 수 있게 한다 (Tab 포커스 이동은 막혀 있으므로).
    ["KeyS", "rate"],
  ]),
};

export function interviewKeyAction(phase: InterviewPhase, input: InterviewKeyInput): InterviewKeyAction | null {
  const { code, isComposing, ctrlKey, metaKey, altKey, shiftKey } = input;
  if (isComposing || ctrlKey || metaKey || altKey || (code === "Tab" && shiftKey)) return null;
  if (code === "Escape") return "escape";
  if (code === "KeyF" && phase !== "completed") return "fullscreen";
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
