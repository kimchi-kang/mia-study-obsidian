import type { StudyGrade } from "./fsrs-service";
import type { QuestionReviewState } from "./models";
import type { MiaSessionMode } from "./navigation";

export interface LastRatedSnapshot {
  id: string;
  queueIndex: number;
  queueBefore: string[];
  savedState: QuestionReviewState;
}

export class StudySessionState {
  queue: string[] = [];
  queueIndex = 0;
  sessionMode: MiaSessionMode = "recall";
  focusedReview = false;
  sessionSeed: string[] = [];
  sessionStartedAt: number;
  sessionBaselines = new Map<number, QuestionReviewState | undefined>();
  sessionAttempts = new Map<number, { id: string; grade: StudyGrade }>();
  sessionGrades = new Map<string, StudyGrade>();
  sessionSkipped = new Set<string>();
  sessionSavedStates = new Map<string, QuestionReviewState>();
  /** 백지 인출 초안은 카드 위치별로 메모리에만 둔다. */
  readonly recallDrafts = new Map<string, string>();
  readonly changedGradedAnswers = new Set<string>();
  editedSessionQuestion: string | null = null;
  lastRated: LastRatedSnapshot | null = null;

  constructor(now: () => number = Date.now) {
    this.sessionStartedAt = now();
  }

  reset(): void {
    this.lastRated = null;
    this.sessionSavedStates.clear();
    this.sessionBaselines.clear();
    this.sessionAttempts.clear();
    this.recallDrafts.clear();
    this.sessionGrades.clear();
    this.sessionSkipped.clear();
    this.changedGradedAnswers.clear();
    this.editedSessionQuestion = null;
  }

  reviewingHistory(): boolean {
    return [...this.sessionAttempts.keys()].some(index => index > this.queueIndex);
  }

  answerVisibleAt(index: number): boolean {
    return this.sessionMode === "browse" || this.sessionAttempts.has(index);
  }

  insertQuestions(ids: readonly string[], atEnd: boolean = this.reviewingHistory()): string[] {
    const fresh = [...new Set(ids)].filter(id => !this.queue.includes(id));
    if (!fresh.length) return fresh;

    let insertionIndex = atEnd ? this.queue.length : this.queueIndex + 1;
    for (const id of fresh) {
      this.queue.splice(insertionIndex, 0, id);
      if (this.lastRated) {
        // 평가를 취소해도 직접 추가한 문제는 선택한 순서에 남긴다.
        const snapshot = this.lastRated.queueBefore;
        const nextAnchor = this.queue.slice(insertionIndex + 1).find(queued => snapshot.includes(queued));
        snapshot.splice(nextAnchor === undefined ? snapshot.length : snapshot.indexOf(nextAnchor), 0, id);
      }
      insertionIndex += 1;
    }
    this.sessionSeed = [...new Set([...this.sessionSeed, ...fresh])];
    return fresh;
  }
}
