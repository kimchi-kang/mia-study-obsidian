import { State } from "ts-fsrs";
import { isInterdayReview } from "./fsrs-service";
import { QuestionReviewState } from "./models";

/**
 * 반복 단계 문제를 이만큼 연달아 보여 준 뒤에는, 남은 다른 문제(새 문제·복습)를 하나 끼워 넣는다.
 * 틀린 문제가 쌓여도 같은 문제만 돌지 않고 다른 문제가 섞여 나오게 하려는 출제 순서 규칙이며,
 * FSRS 일정 계산과는 무관하다.
 */
export const LEARNING_RUN_BEFORE_OTHER = 2;

/** Reinsert only learning steps, never a future long-term review. */
export function planLearningQueue(
  queue: readonly string[],
  index: number,
  scope: readonly string[],
  reviews: Readonly<Record<string, QuestionReviewState>>,
  skipped: ReadonlySet<string>,
  now = new Date(),
  learnAheadLimitMs = 0,
): { queue: string[]; nextDue: Date | null } {
  const learners = [...new Set(scope)].flatMap((id) => {
    const card = reviews[id]?.card;
    if (skipped.has(id) || !card || isInterdayReview(card)
      || (card.state !== State.Learning && card.state !== State.Relearning)) return [];
    return [{ id, due: new Date(card.due) }];
  }).sort((left, right) => left.due.getTime() - right.due.getTime());
  const alreadySeen = new Set(queue.slice(0, index));
  const learnerIds = new Set(learners.map(({ id }) => id));
  // Learn ahead (Anki) only once nothing else is left to show in this session.
  const othersLeft = queue.slice(index).some(id => !alreadySeen.has(id) && !learnerIds.has(id));
  const hasDue = learners.some(({ due }) => due.getTime() <= now.getTime());
  const cutoff = now.getTime() + (!othersLeft && !hasDue ? Math.max(0, learnAheadLimitMs) : 0);
  const ready = learners.filter(({ due }) => due.getTime() <= cutoff).map(({ id }) => id);
  const readyIds = new Set(ready);
  const rest = queue.slice(index).filter((id) => !readyIds.has(id) && !alreadySeen.has(id));
  // 직전에 반복 단계 문제만 연달아 나왔다면 다른 문제 하나를 먼저 보여 준다. 방금 처음 본 새 문제를
  // 틀려 반복 단계에 들어간 경우는 세지 않도록, 마지막 평가 당시 상태가 반복 단계였는지로 판단한다.
  // 같은 문제가 뒤쪽에 여러 번 있으면 뒤에서부터 차례로 이전 평가 기록과 짝짓는다.
  const seenFromEnd = new Map<string, number>();
  const shownInLearning = (id: string) => {
    // 평가 없이 넘긴 문제는 그 위치의 평가가 없으므로 연속을 끊는다.
    if (skipped.has(id)) return false;
    const back = (seenFromEnd.get(id) ?? 0) + 1;
    seenFromEnd.set(id, back);
    const state = reviews[id]?.history.at(-back)?.state;
    return state === State.Learning || state === State.Relearning;
  };
  let run = 0;
  while (run < LEARNING_RUN_BEFORE_OTHER && run < index && shownInLearning(queue[index - 1 - run]!)) run += 1;
  // 하루 이상 간격의 반복 단계 문제도 끼워 넣을 '다른 문제'로 고르지 않는다.
  const inLearning = (id: string) => {
    const state = reviews[id]?.card.state;
    return state === State.Learning || state === State.Relearning;
  };
  // 당일 재출제할 문제가 없어도 다음 차례가 하루 이상 간격의 반복 단계 문제면 다른 문제를 먼저 끼운다.
  const learningNext = ready.length > 0 || (rest[0] !== undefined && inLearning(rest[0]));
  const otherAt = learningNext && run >= LEARNING_RUN_BEFORE_OTHER ? rest.findIndex((id) => !inLearning(id)) : -1;
  const ordered = otherAt < 0 ? [...ready, ...rest] : [rest[otherAt]!, ...ready, ...rest.filter((_, position) => position !== otherAt)];
  return {
    queue: [...queue.slice(0, index), ...ordered],
    nextDue: learners.find(({ due }) => due.getTime() > cutoff)?.due ?? null,
  };
}
