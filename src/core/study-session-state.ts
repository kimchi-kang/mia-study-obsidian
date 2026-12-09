import type { StudyGrade } from "./fsrs-service";
import type { QuestionReviewState } from "./models";
import type { MiaSessionMode } from "./navigation";

export interface LastRatedSnapshot {
  id: string;
  queueIndex: number;
  queueBefore: string[];
  savedState: QuestionReviewState;
  gradeBefore?: StudyGrade;
}

type SessionAttempt = { id: string; grade: StudyGrade };

export class StudySessionState {
  queue: string[] = [];
  queueIndex = 0;
  sessionMode: MiaSessionMode = "recall";
  focusedReview = false;
  sessionSeed: string[] = [];
  sessionStartedAt: number;
  sessionBaselines = new Map<number, QuestionReviewState | undefined>();
  /**
   * 이번 세션에서 평가된 적이 있는 큐 위치. 다른 기기 기록이 들어와 등급·평가 전 상태를 잊어도 위치 사실은 남긴다.
   */
  readonly ratedPositions = new Set<number>();
  sessionAttempts = new Map<number, SessionAttempt>();
  /** 위치별로 그 위치를 처음 평가하기 직전의 세션 등급. 취소하면 이 값으로 되돌린다. */
  private readonly gradesBeforePosition = new Map<number, StudyGrade | undefined>();
  sessionGrades = new Map<string, StudyGrade>();
  sessionSkipped = new Set<string>();
  /**
   * 이어하기 파일에서 되살린 평가 위치. 평가 전 상태(기준선)는 저장하지 않으므로 이 위치는 다시 평가하지 않는다.
   */
  readonly restoredAttempts = new Set<number>();
  /**
   * 위치 기록이 없는 옛 이어하기 기록을 열었을 때, 다시 열 때 이미 지나온 위치 수.
   * 이 앞 위치는 평가했는지 알 수 없으므로 평가한 것으로 보아 반복 단계에서 빠지지 않게 한다.
   */
  restoredFrontier = 0;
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
    this.ratedPositions.clear();
    this.gradesBeforePosition.clear();
    this.recallDrafts.clear();
    this.sessionGrades.clear();
    this.sessionSkipped.clear();
    this.restoredAttempts.clear();
    this.restoredFrontier = 0;
    this.changedGradedAnswers.clear();
    this.editedSessionQuestion = null;
  }

  /** 이번 세션에서 평가한 위치 전체(등급을 아는 위치와 등급을 잊은 위치). */
  ratedIndices(): number[] {
    return [...new Set([...this.ratedPositions, ...this.sessionAttempts.keys()])];
  }

  isRatedPosition(index: number): boolean {
    return this.ratedPositions.has(index) || this.sessionAttempts.has(index);
  }

  reviewingHistory(): boolean {
    return this.queueIndex + 1 < this.restoredFrontier || this.ratedIndices().some(index => index > this.queueIndex);
  }

  answerVisibleAt(index: number): boolean {
    return this.sessionMode === "browse" || this.sessionAttempts.has(index);
  }

  ratingBaseline(index: number, stored: QuestionReviewState | undefined): QuestionReviewState | undefined {
    return this.sessionBaselines.has(index) ? this.sessionBaselines.get(index) : stored;
  }

  recordRating(input: {
    index: number;
    id: string;
    grade: StudyGrade;
    baseline: QuestionReviewState | undefined;
    state: QuestionReviewState;
    queueBefore: string[];
  }): void {
    const { index, id, grade, baseline, state, queueBefore } = input;
    if (!this.sessionBaselines.has(index)) this.sessionBaselines.set(index, baseline);
    this.sessionSavedStates.set(id, state);
    this.changedGradedAnswers.delete(id);
    // 같은 위치를 다시 평가해도 취소는 그 위치의 첫 평가 전으로 돌아가므로, 등급도 첫 평가 전 값을 남긴다.
    if (!this.gradesBeforePosition.has(index)) this.gradesBeforePosition.set(index, this.sessionGrades.get(id));
    const gradeBefore = this.gradesBeforePosition.get(index);
    this.sessionGrades.set(id, grade);
    this.sessionAttempts.set(index, { id, grade });
    this.ratedPositions.add(index);
    this.sessionSkipped.delete(id);
    this.lastRated = { id, queueIndex: index, queueBefore, savedState: state, ...(gradeBefore === undefined ? {} : { gradeBefore }) };
    this.queueIndex = index + 1;
  }

  undoTarget(): { snapshot: LastRatedSnapshot; baseline: QuestionReviewState | undefined } | null {
    const snapshot = this.lastRated;
    return snapshot ? { snapshot, baseline: this.sessionBaselines.get(snapshot.queueIndex) } : null;
  }

  applyUndo(snapshot: LastRatedSnapshot): void {
    const { id, queueIndex, queueBefore } = snapshot;
    const baseline = this.sessionBaselines.get(queueIndex);
    if (baseline) this.sessionSavedStates.set(id, baseline);
    else this.sessionSavedStates.delete(id);

    this.sessionBaselines.delete(queueIndex);
    this.sessionAttempts.delete(queueIndex);
    this.ratedPositions.delete(queueIndex);
    this.gradesBeforePosition.delete(queueIndex);
    let previousGrade = snapshot.gradeBefore;
    let latestIndex = -Infinity;
    for (const [index, attempt] of this.sessionAttempts) {
      if (attempt.id !== id || index <= latestIndex) continue;
      latestIndex = index;
      previousGrade = attempt.grade;
    }
    if (previousGrade === undefined) this.sessionGrades.delete(id);
    else this.sessionGrades.set(id, previousGrade);
    this.sessionSkipped.delete(id);
    this.queueIndex = queueIndex;
    this.queue = queueBefore;
    this.lastRated = null;
  }

  forgetChangedReviews(current: (id: string) => QuestionReviewState | undefined): void {
    for (const [id, saved] of this.sessionSavedStates) {
      if (JSON.stringify(saved) === JSON.stringify(current(id))) continue;
      for (const [index, attempt] of this.sessionAttempts) {
        if (attempt.id !== id) continue;
        this.ratedPositions.add(index);
        this.sessionAttempts.delete(index);
        this.sessionBaselines.delete(index);
        this.restoredAttempts.add(index);
      }
      this.sessionSavedStates.delete(id);
      this.sessionGrades.delete(id);
    }
    if (this.lastRated && JSON.stringify(current(this.lastRated.id)) !== JSON.stringify(this.lastRated.savedState)) {
      this.lastRated = null;
    }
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
