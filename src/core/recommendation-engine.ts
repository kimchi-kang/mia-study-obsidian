import { dailyStudyCounts, isIntradayLearning, managedQueueLimits, orderManagedQueue, studyDayStart, type DailyLimitReason } from "./study-management";
import type { StudyManagementSettings } from "./models";
import { Rating } from "ts-fsrs";
import { FsrsService } from "./fsrs-service";
import { QUESTION_TYPES, QuestionRecord, QuestionReviewState } from "./models";
import { compareQuestionHeadings } from "./question-query";

export interface QuestionRecommendation {
  question: QuestionRecord;
  score: number;
  reasons: string[];
}

export const COMMON_KEYWORDS: ReadonlySet<string> = new Set(["개념", "정의", "원리", "방법", "특징", "함수", "시스템", "시간", "빈도"]);

function normalizeKeyword(target: string): string {
  const path = target
    .split("#")[0]
    ?.replace(/\.md$/i, "")
    .replaceAll("\\", "/")
    .trim() ?? "";
  return (path.split("/").at(-1) ?? path).trim().toLocaleLowerCase("ko");
}

function keywordSet(question: QuestionRecord, kind: "core" | "sub"): Set<string> {
  const values = kind === "core" ? question.coreKeywords : question.subKeywords;
  return new Set(values
    .map((item) => normalizeKeyword(item.target))
    .filter((keyword) => Boolean(keyword) && !COMMON_KEYWORDS.has(keyword)));
}

export function recommendQuestions(
  base: QuestionRecord,
  questions: QuestionRecord[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService,
  options: { limit?: number; now?: Date } = {},
): QuestionRecommendation[] {
  const limit = options.limit ?? 5;
  const now = options.now ?? new Date();
  const baseCore = keywordSet(base, "core");
  const baseSub = keywordSet(base, "sub");
  const baseTypeIndex = QUESTION_TYPES.indexOf(base.questionType);

  return questions
    .filter((candidate) => candidate.id && candidate.id !== base.id)
    .map((candidate): QuestionRecommendation | null => {
      const candidateCore = keywordSet(candidate, "core");
      const candidateSub = keywordSet(candidate, "sub");
      const direct = candidate.id ? base.followUpIds.includes(candidate.id) : false;
      let score = direct ? 1000 : 0;
      const reasons: string[] = direct ? ["직접 연결"] : [];

      const coreMatches = [...candidateCore].filter((keyword) => baseCore.has(keyword));
      const subMatches = [...new Set([
        ...[...candidateSub].filter(keyword => baseSub.has(keyword) || baseCore.has(keyword)),
        ...[...candidateCore].filter(keyword => baseSub.has(keyword)),
      ])].filter(keyword => !(baseCore.has(keyword) && candidateCore.has(keyword)));
      if (coreMatches.length) {
        score += coreMatches.length * 5;
        reasons.push(`핵심 키워드 ${coreMatches.length}개 일치`);
      }
      if (subMatches.length) {
        score += subMatches.length * 2;
        reasons.push(`보조 키워드 ${subMatches.length}개 일치`);
      }
      if (!direct && coreMatches.length === 0 && subMatches.length === 0) return null;

      if (candidate.subject === base.subject) {
        score += 2;
        reasons.push("같은 과목");
      }
      const candidateTypeIndex = QUESTION_TYPES.indexOf(candidate.questionType);
      if (candidateTypeIndex === baseTypeIndex + 1) {
        score += 1;
        reasons.push(`${candidate.questionType} 흐름`);
      }

      const review = candidate.id ? reviews[candidate.id] : undefined;
      if (review?.lastRating === Rating.Again) {
        score += 1;
        reasons.push("최근 못암기");
      } else if (review?.lastRating === Rating.Hard) {
        score += 0.5;
        reasons.push("최근 애매");
      }
      if (fsrsService.isDue(review, now)) {
        reasons.push("복습 기한 경과");
      }

      return direct || score >= 5 ? { question: candidate, score, reasons } : null;
    })
    .filter((item): item is QuestionRecommendation => item !== null)
    .sort((left, right) => right.score - left.score || compareQuestionHeadings(left.question, right.question))
    .slice(0, limit);
}

export interface ReviewQueueOptions {
  now?: Date;
  random?: () => number;
  management?: StudyManagementSettings;
  includeFuture?: boolean;
  /** 미리 계산한 dailyStudyCounts(reviews, management, now) 결과. 있으면 다시 계산하지 않는다. */
  dailyCounts?: ReturnType<typeof dailyStudyCounts>;
}

type RegisteredQuestion = QuestionRecord & { id: string };
export type ReviewQueueExclusion = { id: string; reason: DailyLimitReason | "missing" }
  | { id: string; reason: "not-due"; nextDue: Date };

function shuffle<T>(items: T[], random: () => number): void {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [items[index], items[target]] = [items[target]!, items[index]!];
  }
}

/**
 * 여러 과목의 새 문제를 과목별 진도율이 같은 속도로 오르게 섞는다(제자리 변경).
 * 과목마다 (과목 안 순번 + 시작점) / 그 과목의 남은 새 문제 수 순으로 늘어놓으므로, 몇 개에서 끊어도
 * 과목별 개수가 남은 문제 수에 거의 비례하고, 과목 안 순서(꼬리질문이 뒤에 오는 목록 순서)는 그대로다.
 * 정확한 비례는 아니다: 아주 짧게 끊으면(예: 남은 6·2·2개에서 2개) 큰 과목이 기대보다 하나 이상 적을 수 있다.
 * 시작점은 출제 목록을 만들 때마다 과목별로 새로 뽑아 매번 같은 과목부터 나오지 않게 한다.
 * 파일 하나는 후보에 남은 그 파일의 첫 새 문제 과목 묶음에 통째로 넣어, 같은 파일 안의 위→아래 순서는 바꾸지 않는다.
 * (첫 문제를 이미 학습했거나 선택 범위에서 빠지면 묶음이 바뀔 수 있지만 파일 안 순서는 그대로다.)
 */
function interleaveBySubject<T extends QuestionRecord>(items: T[], random: () => number): void {
  const fileSubject = new Map<string, string>();
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const subject = fileSubject.get(item.filePath) ?? item.subject;
    fileSubject.set(item.filePath, subject);
    const group = groups.get(subject);
    if (group) group.push(item);
    else groups.set(subject, [item]);
  }
  if (groups.size < 2) return;
  const placed = [...groups.values()].flatMap((list) => {
    const drawn = random();
    const offset = drawn >= 0 && drawn < 1 ? drawn : 0;
    return list.map((item, rank) => ({ item, position: (rank + offset) / list.length }));
  });
  // 위치가 같으면 경로가 앞선 과목을 먼저 둔다(안정 정렬).
  placed.sort((left, right) => left.position - right.position);
  placed.forEach(({ item }, index) => { items[index] = item; });
}

const filePathCollator = new Intl.Collator("ko", { numeric: true });
// localeCompare(…, "ko")와 같은 비교. 정렬마다 비교 규칙을 다시 찾지 않게 하나를 공유한다.
const headingCollator = new Intl.Collator("ko");

export function countReviewQueue(
  questions: QuestionRecord[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService,
  options: ReviewQueueOptions = {},
): { due: number; fresh: number } {
  const now = options.now ?? new Date();
  const management = options.management;
  const start = management ? studyDayStart(now, management.dayStartsAt).getTime() : 0;
  let learning = 0;
  let due = 0;
  let fresh = 0;
  for (const question of questions) {
    if (!question.id) continue;
    const review = reviews[question.id];
    if (options.includeFuture && !management) {
      if (fsrsService.isNew(review)) fresh++;
      else due++;
    } else if (fsrsService.isDue(review, now)) {
      if (management && review && isIntradayLearning(review, start)) learning++;
      else due++;
    } else if (fsrsService.isNew(review)) {
      fresh++;
    }
  }
  if (!management) return { due, fresh };
  const counts = options.dailyCounts ?? dailyStudyCounts(reviews, management, now);
  const limits = managedQueueLimits(due, management, counts);
  return { due: learning + limits.scheduled, fresh: Math.min(fresh, limits.newBudget) };
}

export function buildReviewQueue(
  questions: QuestionRecord[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService,
  options: ReviewQueueOptions = {},
  onExcluded?: (exclusion: ReviewQueueExclusion) => void,
): RegisteredQuestion[] {
  const now = options.now ?? new Date();
  const registered = questions.filter((question): question is RegisteredQuestion => Boolean(question.id));
  if (options.includeFuture && !options.management) {
    if (options.random) shuffle(registered, options.random);
    return registered;
  }
  const due: RegisteredQuestion[] = [], fresh: RegisteredQuestion[] = [];
  for (const question of registered) {
    const review = reviews[question.id];
    if (fsrsService.isDue(review, now)) due.push(question);
    else if (fsrsService.isNew(review)) fresh.push(question);
    else if (review) onExcluded?.({ id: question.id, reason: "not-due", nextDue: fsrsService.nextReviewAt(review) });
  }
  // 비교할 때마다 회상 확률을 다시 계산하지 않도록 정렬 한 번 동안 공유한다(순서는 compareDue와 같음).
  const compareDue = fsrsService.dueComparator(now);
  due.sort((left, right) => compareDue(reviews[left.id], reviews[right.id])
    || headingCollator.compare(left.heading, right.heading));
  if (options.management?.newCardOrder === "sequential") {
    // 새 문제는 과목 안에서 파일 경로순, 같은 파일 안에서는 문서 위→아래 순서(안정 정렬)로 낸다.
    // 보관함이 파일을 읽은 순서나 이름 변경에 따라 출제 순번이 바뀌지 않게 한다.
    fresh.sort((left, right) => filePathCollator.compare(left.filePath, right.filePath));
    // 여러 과목을 함께 낼 때는 과목별 진도를 맞춰 섞는다. 일일 새 문제 상한에 걸려도
    // 경로가 앞선 과목만 계속 나오지 않게 하고, 과목 안에서는 위 순서를 그대로 지킨다.
    // 과목별 시작점을 아래 복습 섞기보다 먼저 뽑는다. 앱은 Math.random을 쓰므로 영향이 없지만,
    // 고정 난수를 넘기는 테스트에서는 무작위 복습 순서가 이 섞기가 없을 때와 달라질 수 있다.
    interleaveBySubject(fresh, options.random ?? Math.random);
  }
  if (options.management) {
    return orderManagedQueue(due, fresh, reviews, options.management, now, options.random ?? Math.random,
      (left, right) => compareDue(reviews[left], reviews[right]),
      onExcluded && ((id, reason) => onExcluded({ id, reason })), options.dailyCounts);
  }
  if (options.random) {
    // Shuffle each eligibility group once; future reviews never enter either group.
    for (const group of [due, fresh]) shuffle(group, options.random);
  }
  return [...due, ...fresh];
}

export function planSelectedReview(
  questions: QuestionRecord[], ids: Iterable<string>, reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrsService: FsrsService, options: ReviewQueueOptions,
): { queue: RegisteredQuestion[]; exclusions: ReviewQueueExclusion[] } {
  const requested = new Set(ids);
  const scope = questions.filter(question => question.id && requested.has(question.id));
  const found = new Set(scope.map(question => question.id));
  const exclusions: ReviewQueueExclusion[] = [];
  const queue = buildReviewQueue(scope, reviews, fsrsService, options, exclusion => exclusions.push(exclusion));
  for (const id of requested) if (!found.has(id)) exclusions.push({ id, reason: "missing" });
  return { queue, exclusions };
}

export const RecommendationInternals = { normalizeKeyword };
