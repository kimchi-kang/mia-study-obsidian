import { Rating } from "ts-fsrs";
import { FsrsService } from "./fsrs-service";
import { QuestionRecord, QuestionReviewState } from "./models";

type RegisteredQuestion = QuestionRecord & { id: string };

export interface ProgressCounts {
  total: number;
  new: number;
  studied: number;
  due: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
  stable: number;
  today: number;
}

export interface StudyProgress extends ProgressCounts {
  bySubject: Array<{ subject: string; counts: ProgressCounts }>;
}

function emptyCounts(): ProgressCounts {
  return { total: 0, new: 0, studied: 0, due: 0, again: 0, hard: 0, good: 0, easy: 0, stable: 0, today: 0 };
}

export function calculateProgress(
  questions: readonly RegisteredQuestion[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  fsrs: FsrsService,
  now = new Date(),
): StudyProgress {
  const overall = emptyCounts();
  const subjects = new Map<string, ProgressCounts>();
  for (const question of questions) {
    const review = reviews[question.id];
    const subject = subjects.get(question.subject) ?? emptyCounts();
    const fresh = fsrs.isNew(review);
    const due = fsrs.isDue(review, now);
    const rating = review?.lastRating;
    const stable = fsrs.isStable(review, now);
    // 대시보드와 같은 학습일 경계로 오늘 평가 여부를 판정한다.
    const today = fsrs.isInStudyDay(review?.history.at(-1)?.review, now);
    for (const counts of [overall, subject]) {
      counts.total += 1;
      if (fresh) counts.new += 1;
      else counts.studied += 1;
      if (due) counts.due += 1;
      if (rating === Rating.Again) counts.again += 1;
      if (rating === Rating.Hard) counts.hard += 1;
      if (rating === Rating.Good) counts.good += 1;
      if (rating === Rating.Easy) counts.easy += 1;
      if (stable) counts.stable += 1;
      if (today) counts.today += 1;
    }
    subjects.set(question.subject, subject);
  }
  return {
    ...overall,
    bySubject: [...subjects.entries()]
      .sort(([left], [right]) => left.localeCompare(right, "ko"))
      .map(([subject, counts]) => ({ subject, counts })),
  };
}
