import { isLeech } from "./study-automation";
import { Rating, State } from "ts-fsrs";
import { FsrsService, isInterdayReview } from "./fsrs-service";
import { KeywordReference, QuestionRecord, QuestionReviewState, QuestionType } from "./models";
import { nextStudyDayStart } from "./study-management";

export type ReviewFilter = "all" | "due" | "new" | "again" | "hard" | "good" | "easy" | "weak" | "leech" | "stable" | "today" | "hesitant";
export type QuestionSort = "review" | "title" | "number" | "subject" | "type" | "created" | "updated" | "weak" | "ambiguous";

export interface QuestionQuery {
  text: string;
  subject: string;
  questionType: "all" | QuestionType;
  review: ReviewFilter;
  keyword: string;
  /** 키워드 카드에서 모아볼 때의 키워드 묶음 키. 있으면 이름 부분 일치 대신 이 키워드에 연결된 문제만 고른다. */
  keywordKey?: string;
  sort: QuestionSort;
  now?: Date;
}

type RegisteredQuestion = QuestionRecord & { id: string };

/** 키워드 탭은 노트 링크를 경로 끝 이름(소문자)으로 묶는다. */
export function keywordKey(keyword: KeywordReference): string {
  const path = keyword.target.split("#")[0]?.replace(/\.md$/i, "").replaceAll("\\", "/") ?? keyword.label;
  return (path.split("/").at(-1) ?? path).trim().toLocaleLowerCase("ko");
}
const DAY_MS = 86_400_000;
const koreanCollator = new Intl.Collator("ko");
/** 과목명·제목 안의 숫자를 값으로 비교한다 (2장 < 10장). */
const numericCollator = new Intl.Collator("ko", { numeric: true });
const searchableTextCache = new WeakMap<QuestionRecord, string>();
const keywordTextCache = new WeakMap<QuestionRecord, string>();

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase("ko");
}

function searchableText(question: QuestionRecord): string {
  const cached = searchableTextCache.get(question);
  if (cached !== undefined) return cached;
  const text = [
    question.heading,
    question.questionMarkdown,
    question.answerMarkdown,
    question.subject,
    question.deck,
    ...question.coreKeywords.flatMap((keyword) => [keyword.label, keyword.target]),
    ...question.subKeywords.flatMap((keyword) => [keyword.label, keyword.target]),
  ].join("\n").toLocaleLowerCase("ko");
  searchableTextCache.set(question, text);
  return text;
}

function keywordText(question: QuestionRecord): string {
  const cached = keywordTextCache.get(question);
  if (cached !== undefined) return cached;
  const text = [...question.coreKeywords, ...question.subKeywords]
    .flatMap((keyword) => [keyword.label, keyword.target])
    .join("\n")
    .toLocaleLowerCase("ko");
  keywordTextCache.set(question, text);
  return text;
}

export function hasWeakRating(review: QuestionReviewState | undefined): boolean {
  return review?.lastRating === Rating.Again || review?.lastRating === Rating.Hard;
}

/** 맞혔지만(암기·애매) 떠올리는 데 이만큼 이상 걸린 문제를 '망설임'으로 본다. */
export const HESITATION_MS = 25_000;

/** 마지막 평가가 암기·애매이고 그때 떠올린 시간이 HESITATION_MS 이상이면 참. 일정 계산과는 무관한 표시용 판정이다. */
export function isHesitant(review: QuestionReviewState | undefined): boolean {
  const last = review?.history.at(-1);
  if (!last || (last.rating !== Rating.Good && last.rating !== Rating.Hard)) return false;
  return typeof last.answer_ms === "number" && Number.isFinite(last.answer_ms) && last.answer_ms >= HESITATION_MS;
}

function matchesReview(
  filter: ReviewFilter,
  review: QuestionReviewState | undefined,
  fsrsService: FsrsService,
  now: Date,
): boolean {
  if (filter === "leech") return isLeech(review);
  if (filter === "all") return true;
  if (filter === "hesitant") return isHesitant(review);
  if (filter === "due") return fsrsService.isDue(review, now);
  if (filter === "new") return fsrsService.isNew(review);
  if (filter === "stable") return fsrsService.isStable(review, now);
  if (filter === "today") {
    return fsrsService.isInStudyDay(review?.history.at(-1)?.review, now);
  }
  const rating = review?.lastRating;
  if (filter === "weak") return hasWeakRating(review);
  if (filter === "again") return rating === Rating.Again;
  if (filter === "hard") return rating === Rating.Hard;
  if (filter === "good") return rating === Rating.Good;
  return rating === Rating.Easy;
}

export function countReviewFilters(
  questions: RegisteredQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService,
  filters: readonly ReviewFilter[],
  now = new Date(),
): Map<ReviewFilter, number> {
  const counts = new Map(filters.map(filter => [filter, filter === "all" ? questions.length : 0]));
  for (const question of questions) {
    const review = reviews[question.id];
    for (const [filter, count] of counts) {
      if (filter !== "all" && matchesReview(filter, review, fsrsService, now)) counts.set(filter, count + 1);
    }
  }
  return counts;
}

export function weaknessUrgency(review: QuestionReviewState | undefined, now = new Date()): number {
  if (!review || !hasWeakRating(review)) return 0;
  const base = review.lastRating === Rating.Again ? 100 : 60;
  const due = new Date(review.card.due).getTime();
  const overdue = Number.isFinite(due) && due < now.getTime()
    ? Math.min(30, Math.floor((now.getTime() - due) / DAY_MS))
    : 0;
  return base + overdue;
}

export function nextQuestionQueryChange(
  questions: readonly RegisteredQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  query: QuestionQuery & { now: Date },
  dayStartsAt: number,
): number {
  const tracksDue = query.review === "due" || query.sort === "review";
  const tracksRecall = query.review === "stable" || query.sort === "review";
  const weakSort = query.sort === "weak";
  if (!tracksDue && !tracksRecall && !weakSort && query.review !== "today") return Infinity;

  const now = query.now.getTime();
  const offset = query.now.getTimezoneOffset() * 60_000;
  let next = nextStudyDayStart(query.now, dayStartsAt).getTime();
  for (const { id } of questions) {
    const review = reviews[id];
    if (!review) continue;
    const { card } = review;
    const due = Date.parse(card.due);
    if (tracksDue && card.state !== State.New && !isInterdayReview(card) && due > now) next = Math.min(next, due);
    if (weakSort && hasWeakRating(review) && Number.isFinite(due)) {
      // 지연 긴급도는 기한을 기준으로 하루씩 올라가고 30일에서 멈춘다.
      const step = Math.max(1, Math.floor((now - due) / DAY_MS) + 1);
      if (step <= 30) next = Math.min(next, due + step * DAY_MS);
    }
    if (tracksRecall && card.state === State.Review && card.last_review) {
      const last = new Date(card.last_review);
      if (!Number.isFinite(last.getTime())) continue;
      // FSRS가 사용하는 현지 시각 기준 경과 일수의 다음 변화 시점이다.
      const elapsed = now - offset - (last.getTime() - last.getTimezoneOffset() * 60_000);
      const step = Math.max(1, Math.floor(elapsed / DAY_MS) + 1);
      next = Math.min(next, now + step * DAY_MS - elapsed);
    }
  }
  return next;
}

/**
 * 제목 앞에 붙인 문제 번호(Q1, q 12, **Q3.**, [Q4], Q1-2 등)를 숫자 배열로 읽는다.
 * 앞쪽 기호·공백은 건너뛰고, 하위 번호(Q1-2, Q1.2)는 뒤 원소로 둔다. 번호가 없으면 null.
 * 하위 번호는 붙여 쓴 것만 본다. "Q2. 2월 평균 기온"의 뒤 숫자는 제목이다.
 */
export function questionNumber(heading: string): number[] | null {
  const match = /^[^\p{L}\p{N}]*Q\s*(\d+(?:[-.]\d+)*)/iu.exec(heading);
  return match ? match[1]!.split(/[-.]/).map(Number) : null;
}

/** 제목 비교: Q번호를 숫자로 먼저 보고(Q2 < Q11), 같으면 글자순. 다른 정렬의 동점을 가를 때 쓴다. */
export function compareQuestionHeadings(left: Pick<QuestionRecord, "heading">, right: Pick<QuestionRecord, "heading">): number {
  return compareQuestionNumbers(questionNumber(left.heading), questionNumber(right.heading)) || koreanCollator.compare(left.heading, right.heading);
}

/** 번호 있는 문제가 먼저, 번호는 자리별 숫자 크기로, 같은 앞자리면 짧은 쪽(Q1 < Q1-2)이 먼저. */
export function compareQuestionNumbers(left: readonly number[] | null, right: readonly number[] | null): number {
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/**
 * 순서대로 암기할 때의 순서. Q번호가 붙은 문제가 하나라도 있으면 과목별 Q번호 순으로 다시 늘어놓고,
 * 번호 없는 문제는 각 과목의 뒤에 원래 목록 순서대로 둔다. 번호가 하나도 없으면 목록 순서를 그대로 둔다.
 */
export function orderByQuestionNumber<T extends Pick<QuestionRecord, "heading" | "subject">>(questions: readonly T[]): T[] {
  const keyed = questions.map((question, index) => ({ question, index, number: questionNumber(question.heading) }));
  if (!keyed.some(({ number }) => number)) return [...questions];
  return keyed.sort((left, right) => numericCollator.compare(left.question.subject, right.question.subject)
    || compareQuestionNumbers(left.number, right.number)
    || left.index - right.index)
    .map(({ question }) => question);
}

function timestamp(question: RegisteredQuestion, key: "createdAt" | "updatedAt"): number {
  const value = question[key];
  const time = value ? Date.parse(value) : 0;
  return Number.isFinite(time) ? time : 0;
}

function dueTime(due: string | undefined): number {
  const time = due ? new Date(due).getTime() : Number.POSITIVE_INFINITY;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

interface ReviewSortKeys {
  review: QuestionReviewState | undefined;
  priority: number;
  learning: boolean;
  /** 회상 확률은 기존 compareDue처럼 실제로 비교할 때만 계산해 캐시한다. */
  recall?: number;
  due: number;
}

function reviewSortKeys(review: QuestionReviewState | undefined, fsrsService: FsrsService, now: Date): ReviewSortKeys {
  if (!review || !fsrsService.isDue(review, now)) {
    return { review, priority: fsrsService.isNew(review) ? 1 : 2, learning: false, due: dueTime(review?.card.due) };
  }
  const learning = review.card.state === State.Learning || review.card.state === State.Relearning;
  return { review, priority: 0, learning, due: Date.parse(review.card.due) };
}

function compareReviewKeys(left: ReviewSortKeys, right: ReviewSortKeys, fsrsService: FsrsService, now: Date): number {
  const priority = left.priority - right.priority;
  if (priority !== 0) return priority;
  if (left.priority === 0) {
    // fsrsService.compareDue와 같은 규칙: 학습 단계 우선 → 회상 확률 오름차순 → 기한.
    if (left.learning !== right.learning) return left.learning ? -1 : 1;
    if (!left.learning) {
      left.recall ??= fsrsService.retrievability(left.review, now) ?? 1;
      right.recall ??= fsrsService.retrievability(right.review, now) ?? 1;
      const recall = left.recall - right.recall;
      if (recall !== 0) return recall;
    }
  }
  return left.due - right.due;
}

export function queryQuestions(
  questions: RegisteredQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService,
  query: QuestionQuery,
): RegisteredQuestion[] {
  const now = query.now ?? new Date();
  const text = normalize(query.text);
  const keyword = normalize(query.keyword);
  const filtered = questions.filter((question) => {
    if (query.subject !== "all" && question.subject !== query.subject) return false;
    if (query.questionType !== "all" && question.questionType !== query.questionType) return false;
    if (!matchesReview(query.review, reviews[question.id], fsrsService, now)) return false;
    if (text && !searchableText(question).includes(text)) return false;
    if (query.keywordKey) {
      if (![...question.coreKeywords, ...question.subKeywords].some(reference => keywordKey(reference) === query.keywordKey)) return false;
    } else if (keyword && !keywordText(question).includes(keyword)) return false;
    return true;
  });

  // 제목 비교는 Q번호를 숫자로 본다(Q2가 Q11보다 먼저). 복습 우선 등에서 동점일 때도 이 순서가 된다.
  const numbers = new Map<RegisteredQuestion, number[] | null>();
  const numberOf = (question: RegisteredQuestion) => {
    if (!numbers.has(question)) numbers.set(question, questionNumber(question.heading));
    return numbers.get(question)!;
  };
  const compareHeadings = (left: RegisteredQuestion, right: RegisteredQuestion) =>
    compareQuestionNumbers(numberOf(left), numberOf(right)) || koreanCollator.compare(left.heading, right.heading);
  const sort = query.sort;
  if (sort === "title") return filtered.sort(compareHeadings);
  if (sort === "number") {
    // 과목마다 Q번호를 따로 매기므로 과목끼리 묶고, 그 안에서 번호 순 → 번호 없는 문제는 뒤에 제목 순.
    return filtered.map(question => ({ question, number: questionNumber(question.heading) }))
      .sort((left, right) => numericCollator.compare(left.question.subject, right.question.subject)
        || compareQuestionNumbers(left.number, right.number)
        || numericCollator.compare(left.question.heading, right.question.heading)
        || left.question.id.localeCompare(right.question.id))
      .map(({ question }) => question);
  }
  if (sort === "subject" || sort === "type") {
    const field = sort === "subject" ? "subject" : "questionType";
    return filtered.sort((left, right) => koreanCollator.compare(left[field], right[field]) || compareHeadings(left, right));
  }
  if (sort === "created" || sort === "updated") {
    const field = sort === "created" ? "createdAt" : "updatedAt";
    return filtered.map(question => ({ question, time: timestamp(question, field) }))
      .sort((left, right) => right.time - left.time || compareHeadings(left.question, right.question))
      .map(({ question }) => question);
  }
  if (sort === "weak" || sort === "ambiguous") {
    return filtered.map(question => {
      const review = reviews[question.id];
      const priority = sort === "weak" ? -weaknessUrgency(review, now) : Number(review?.lastRating !== Rating.Hard);
      return { question, priority, due: dueTime(review?.card.due) };
    }).sort((left, right) => left.priority - right.priority || left.due - right.due
      || compareHeadings(left.question, right.question))
      .map(({ question }) => question);
  }
  return filtered.map(question => ({ question, keys: reviewSortKeys(reviews[question.id], fsrsService, now) }))
    .sort((left, right) => compareReviewKeys(left.keys, right.keys, fsrsService, now) || compareHeadings(left.question, right.question))
    .map(({ question }) => question);
}
