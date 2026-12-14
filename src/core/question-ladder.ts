import type { QuestionRecord, QuestionType } from "./models";
import { COMMON_KEYWORDS, RecommendationInternals } from "./recommendation-engine";
import { compareQuestionHeadings } from "./question-query";

/** 이 유형의 문제를 풀고 나면 바탕 개념(정의·원리) 문제를 먼저 짚어 보라고 권한다. */
export const LADDER_UPPER_TYPES: ReadonlySet<QuestionType> = new Set(["계산형", "응용형", "예외형"]);
/** 사다리 아래 칸. 앞에 있을수록 먼저 본다. */
export const LADDER_FOUNDATION_TYPES: readonly QuestionType[] = ["정의형", "원리형"];
export const MAX_FOUNDATION_QUESTIONS = 5;

function coreKeywords(question: QuestionRecord): Set<string> {
  return new Set(question.coreKeywords
    .map(item => RecommendationInternals.normalizeKeyword(item.target))
    .filter(keyword => Boolean(keyword) && !COMMON_KEYWORDS.has(keyword)));
}

/**
 * 계산·응용·예외형 문제와 핵심 키워드를 공유하는 정의형·원리형 문제를 찾는다.
 * 정의형 → 원리형 순, 같은 유형 안에서는 겹치는 핵심 키워드가 많은 순, 그다음 제목 순.
 */
export function foundationQuestions<T extends QuestionRecord & { id: string }>(
  base: QuestionRecord & { id?: string },
  questions: readonly T[],
  limit = MAX_FOUNDATION_QUESTIONS,
): T[] {
  if (!LADDER_UPPER_TYPES.has(base.questionType)) return [];
  const keywords = coreKeywords(base);
  if (!keywords.size) return [];
  const seen = new Set<string>();
  return questions
    .filter(question => question.id !== base.id && LADDER_FOUNDATION_TYPES.includes(question.questionType))
    .map(question => ({ question, shared: [...coreKeywords(question)].filter(keyword => keywords.has(keyword)).length }))
    .filter(({ question, shared }) => shared > 0 && !seen.has(question.id) && Boolean(seen.add(question.id)))
    .sort((left, right) =>
      LADDER_FOUNDATION_TYPES.indexOf(left.question.questionType) - LADDER_FOUNDATION_TYPES.indexOf(right.question.questionType)
      || right.shared - left.shared
      || compareQuestionHeadings(left.question, right.question))
    .slice(0, Math.max(0, limit))
    .map(({ question }) => question);
}

/** 개념 빌드업 순서: 정의 → 원리 → 비교·예외 → 계산·응용. */
export const LADDER_STAGE: Readonly<Record<QuestionType, number>> = {
  정의형: 0, 원리형: 1, 비교형: 2, 예외형: 2, 계산형: 3, 응용형: 3,
};

function stageOf(question: Pick<QuestionRecord, "questionType">): number {
  return LADDER_STAGE[question.questionType] ?? LADDER_STAGE.응용형;
}

/** 사다리 단계순으로 정렬한다. 같은 단계 안에서는 들어온 순서를 지킨다. */
export function ladderOrder<T extends Pick<QuestionRecord, "questionType">>(questions: readonly T[]): T[] {
  return questions.map((question, index) => ({ question, index, stage: stageOf(question) }))
    .sort((left, right) => left.stage - right.stage || left.index - right.index)
    .map(({ question }) => question);
}

/** 문제들이 걸쳐 있는 사다리 단계 수. 2 이상이어야 빌드업 순서가 의미 있다. */
export function ladderStageCount(questions: readonly Pick<QuestionRecord, "questionType">[]): number {
  return new Set(questions.map(stageOf)).size;
}
