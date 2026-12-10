import { checkParameters, State, type StepUnit } from "ts-fsrs";
import { DEFAULT_STUDY_MANAGEMENT, MAX_GRADE_INTERVAL_MINUTES, type QuestionRecord, type QuestionReviewState, type SerializedReviewLog, type StudyManagementSettings } from "./models";

export function parseSteps(text: string): StepUnit[] | null {
  const parts = text.trim() ? text.trim().split(/\s+/) : [];
  const result: StepUnit[] = [];
  for (const part of parts) {
    if (!/^(?:\d+(?:\.\d+)?)(?:m|h|d)$/.test(part)) return null;
    const rawAmount = part.slice(0, -1);
    const amount = Number(rawAmount);
    const unit = part.at(-1);
    const [whole, fraction = ""] = rawAmount.split(".");
    const scale = 10n ** BigInt(fraction.length);
    const scaledMinutes = BigInt(whole! + fraction) * BigInt(unit === "d" ? 1440 : unit === "h" ? 60 : 1);
    if (scaledMinutes % scale !== 0n) return null;
    const exactMinutes = scaledMinutes / scale;
    if (exactMinutes < 1n || exactMinutes > BigInt(MAX_GRADE_INTERVAL_MINUTES)) return null;
    const minutes = Number(exactMinutes);
    // ts-fsrs parses step amounts with parseInt. Normalize fractional hours/days
    // to whole minutes instead of silently truncating the configured duration.
    if (unit === "m" || unit === "h" || unit === "d") result.push(Number.isInteger(amount) ? `${amount}${unit}` : `${minutes}m`);
  }
  return result;
}

export function validParameters(value: unknown): value is number[] {
  if (!Array.isArray(value) || (value.length !== 0 && value.length !== 21)) return false;
  if (!value.every(item => typeof item === "number" && Number.isFinite(item))) return false;
  if (!value.length) return true;
  try { checkParameters(value); return true; } catch { return false; }
}

export function parseStudyManagement(value: unknown): StudyManagementSettings {
  const raw: Record<string, unknown> = typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};
  const defaults = DEFAULT_STUDY_MANAGEMENT;
  const integer = (key: "newCardsPerDay" | "reviewsPerDay" | "dayStartsAt" | "learnAheadMinutes", max: number) => {
    const item = raw[key];
    return typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= max ? item : defaults[key];
  };
  const steps = (key: "learningSteps" | "relearningSteps") => Array.isArray(raw[key]) && raw[key].every(item => typeof item === "string")
    ? parseSteps(raw[key].join(" ")) ?? [...defaults[key]] : [...defaults[key]];
  const choice = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T => choices.find(item => item === value) ?? fallback;
  return {
    newCardsPerDay: integer("newCardsPerDay", 9999),
    reviewsPerDay: integer("reviewsPerDay", 9999),
    dayStartsAt: integer("dayStartsAt", 23),
    learnAheadMinutes: integer("learnAheadMinutes", 1440),
    newCardsIgnoreReviewLimit: typeof raw.newCardsIgnoreReviewLimit === "boolean" ? raw.newCardsIgnoreReviewLimit : defaults.newCardsIgnoreReviewLimit,
    learningSteps: steps("learningSteps"), relearningSteps: steps("relearningSteps"),
    newCardOrder: choice(raw.newCardOrder, ["sequential", "random"], defaults.newCardOrder),
    newReviewOrder: choice(raw.newReviewOrder, ["before", "after", "mix"], defaults.newReviewOrder),
    interdayLearningOrder: choice(raw.interdayLearningOrder, ["before", "after", "mix"], defaults.interdayLearningOrder),
    reviewOrder: choice(raw.reviewOrder, ["due", "retrievability", "retrievability-descending", "random", "interval-ascending", "interval-descending"], defaults.reviewOrder),
    enableFuzz: typeof raw.enableFuzz === "boolean" ? raw.enableFuzz : defaults.enableFuzz,
    fsrsParameters: validParameters(raw.fsrsParameters) ? [...raw.fsrsParameters] : [],
  };
}

export function calendarDate(date: Date): string {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")].join("-");
}

/** Local calendar arithmetic preserves a 04:00 boundary across DST transitions. */
export function studyDayStart(now: Date, hour: number): Date {
  const start = new Date(now);
  start.setHours(hour, 0, 0, 0);
  if (now < start) {
    start.setDate(start.getDate() - 1);
    // Today's missing DST hour may have normalized forward. Restore the
    // configured hour on yesterday rather than carrying that adjustment back.
    start.setHours(hour, 0, 0, 0);
    // A whole civil date can be skipped (e.g. Pacific/Apia 2011-12-30).
    while (now < start) {
      start.setTime(start.getTime() - 86400000);
      start.setHours(hour, 0, 0, 0);
    }
  }
  return start;
}

/** Start of the study day after the one containing `now` (same local-calendar rules). */
export function nextStudyDayStart(now: Date, hour: number): Date {
  const start = studyDayStart(now, hour);
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  next.setHours(hour, 0, 0, 0);
  // Guard against a DST normalization landing on or before the current start.
  while (next.getTime() <= start.getTime()) {
    next.setTime(next.getTime() + 3600000);
    next.setHours(hour, 0, 0, 0);
  }
  return next;
}

export interface ReviewLogTimes {
  /** 기록 배열 길이. 배열에 기록이 더해지면 다시 계산한다. */
  length: number;
  /** Date.parse(log.review). 읽지 못한 값은 NaN 그대로 둔다. */
  review: Float64Array;
  /** Date.parse(log.due). */
  due: Float64Array;
}

const reviewLogTimesCache = new WeakMap<readonly SerializedReviewLog[], ReviewLogTimes>();

/**
 * 평가 기록의 시각을 숫자로 바꿔 둔다. 화면을 그릴 때마다 모든 기록을 다시 읽지 않도록
 * 같은 기록 배열이면 앞서 계산한 값을 쓴다. 저장소는 평가할 때 새 배열을 만들고,
 * 배열에 기록이 더해진 경우도 길이로 알아챈다.
 */
export function reviewLogTimes(history: readonly SerializedReviewLog[]): ReviewLogTimes {
  const cached = reviewLogTimesCache.get(history);
  if (cached && cached.length === history.length) return cached;
  const review = new Float64Array(history.length);
  const due = new Float64Array(history.length);
  history.forEach((log, index) => {
    review[index] = Date.parse(log.review);
    due[index] = Date.parse(log.due);
  });
  const times = { length: history.length, review, due };
  reviewLogTimesCache.set(history, times);
  return times;
}

export function dailyStudyCounts(reviews: Readonly<Record<string, QuestionReviewState>>, settings: StudyManagementSettings, now: Date): { fresh: number; review: number } {
  const start = studyDayStart(now, settings.dayStartsAt).getTime();
  const nowMs = now.getTime();
  let fresh = 0; let review = 0;
  for (const state of Object.values(reviews)) {
    let introduced = false;
    const { history } = state;
    const times = reviewLogTimes(history);
    for (let index = 0; index < history.length; index += 1) {
      const log = history[index]!;
      const time = times.review[index]!;
      if (time < start || time > nowMs) continue;
      if (log.state === State.New) introduced = true;
      // Intraday repetitions never consume the review budget. Interday learning does.
      if (log.state === State.Review || ((log.state === State.Learning || log.state === State.Relearning) && times.due[index]! < start)) review += 1;
    }
    if (introduced) fresh += 1;
  }
  return { fresh, review };
}

export type DailyLimitReason = "new-limit" | "review-limit";

export function isIntradayLearning(review: QuestionReviewState, studyStart: number): boolean {
  const card = review.card;
  // 평가 기록과 같은 기준으로, 오늘 시작한 학습 단계만 복습 한도에서 제외한다.
  return (card.state === State.Learning || card.state === State.Relearning)
    && Date.parse(card.last_review ?? card.due) >= studyStart;
}

export function managedQueueLimits(
  scheduledCount: number, settings: StudyManagementSettings, counts: ReturnType<typeof dailyStudyCounts>,
): { scheduled: number; newBudget: number; remainingNew: number } {
  const remaining = Math.max(0, settings.reviewsPerDay - counts.review - (settings.newCardsIgnoreReviewLimit ? 0 : counts.fresh));
  // 배열 slice의 끝 인덱스와 같은 방식으로 정수 개수를 구한다.
  const scheduled = Math.min(scheduledCount, Math.trunc(remaining) || 0);
  const remainingNew = settings.newCardsPerDay - counts.fresh;
  const newBudget = Math.max(0, Math.min(remainingNew,
    settings.newCardsIgnoreReviewLimit ? 9999 : remaining - scheduled));
  return { scheduled, newBudget: Math.trunc(newBudget) || 0, remainingNew };
}

export function orderManagedQueue<T extends QuestionRecord & { id: string }>(
  due: T[], fresh: T[], reviews: Readonly<Record<string, QuestionReviewState>>, settings: StudyManagementSettings,
  now: Date, random: () => number, compareRecall: (left: string, right: string) => number,
  onLimited?: (id: string, reason: DailyLimitReason) => void,
  dailyCounts?: ReturnType<typeof dailyStudyCounts>,
): T[] {
  const shuffle = (items: T[]) => {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const target = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
      [items[i], items[target]] = [items[target]!, items[i]!];
    }
  };
  const start = studyDayStart(now, settings.dayStartsAt).getTime();
  const intraday = (item: T) => isIntradayLearning(reviews[item.id]!, start);
  const learning = due.filter(intraday).sort((a, b) => Date.parse(reviews[a.id]!.card.due) - Date.parse(reviews[b.id]!.card.due));
  const scheduled = due.filter(item => !intraday(item));
  if (settings.reviewOrder === "random") shuffle(scheduled);
  else scheduled.sort((a, b) => {
    const left = reviews[a.id]!.card; const right = reviews[b.id]!.card;
    if (settings.reviewOrder === "retrievability") return compareRecall(a.id, b.id);
    if (settings.reviewOrder === "retrievability-descending") {
      // compareRecall은 학습 단계 카드를 앞에 두고 기한순으로 정렬한다. 인자를 뒤집으면 그 부분까지 뒤집히므로
      // 학습 단계 카드는 오름차순과 같게 앞쪽·기한순으로 두고, 복습 카드끼리만 회상 확률을 뒤집는다.
      const learning = (card: typeof left) => card.state === State.Learning || card.state === State.Relearning;
      if (learning(left) || learning(right)) return compareRecall(a.id, b.id);
      return compareRecall(b.id, a.id);
    }
    if (settings.reviewOrder === "interval-ascending") return left.scheduled_days - right.scheduled_days;
    if (settings.reviewOrder === "interval-descending") return right.scheduled_days - left.scheduled_days;
    return Date.parse(left.due) - Date.parse(right.due);
  });
  if (settings.newCardOrder === "random") shuffle(fresh);
  const counts = dailyCounts ?? dailyStudyCounts(reviews, settings, now);
  const limits = managedQueueLimits(scheduled.length, settings, counts);
  let orderedScheduled = scheduled;
  // Intraday steps remain first. Interday learning shares the review budget,
  // with its explicit placement applied before that budget is selected.
  if (settings.interdayLearningOrder !== "mix") {
    const interday = (item: T) => reviews[item.id]!.card.state === State.Learning || reviews[item.id]!.card.state === State.Relearning;
    const steps = scheduled.filter(interday), regular = scheduled.filter(item => !interday(item));
    orderedScheduled = settings.interdayLearningOrder === "before" ? [...steps, ...regular] : [...regular, ...steps];
  }
  const selectedReviews = orderedScheduled.slice(0, limits.scheduled);
  const selectedNew = fresh.slice(0, limits.newBudget);
  if (onLimited) {
    for (const item of orderedScheduled.slice(selectedReviews.length)) onLimited(item.id, "review-limit");
    for (let index = selectedNew.length; index < fresh.length; index += 1) {
      onLimited(fresh[index]!.id, index >= limits.remainingNew ? "new-limit" : "review-limit");
    }
  }
  if (settings.newReviewOrder === "before") return [...learning, ...selectedNew, ...selectedReviews];
  if (settings.newReviewOrder === "after") return [...learning, ...selectedReviews, ...selectedNew];
  // Spread new cards evenly through reviews instead of clustering either group.
  const mixed: T[] = [];
  let n = 0;
  for (let r = 0; r < selectedReviews.length; r += 1) {
    mixed.push(selectedReviews[r]!);
    const target = Math.floor((r + 1) * selectedNew.length / selectedReviews.length);
    while (n < target) mixed.push(selectedNew[n++]!);
  }
  return [...learning, ...mixed, ...selectedNew.slice(n)];
}
