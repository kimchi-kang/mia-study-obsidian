import type { QuestionRecord } from "./models";
import { withoutSourceAttribution } from "./source-attribution";

/** 글 맨 앞의 문제 번호 표기. `prefix + body`는 언제나 원래 글과 글자 하나까지 같다. */
export interface QuestionLabel {
  prefix: string;
  /** 하위 번호까지 포함한 번호. 예: "12", "12-1" */
  number: string;
  body: string;
}

// Q12. · Q1-2) · [Q4] · **Q3.** 모양. "Q1.2 제목"처럼 점으로 나눈 하위 번호는 뒤에 띄어 쓰기만 해도 된다.
// 구분 기호가 없는 "Q3 사분위수"나 "Q1.5배"는 본문 용어로 보고 나누지 않는다.
const labelPattern = (letter: "Q" | "A") => {
  const label = String.raw`${letter}[ \t]*(\d+(?:[-.]\d+)*)`;
  return new RegExp(String.raw`^(\*\*)?(?:\[${label}\][.:：]?|${label}[.):：]|${letter}[ \t]*(\d+(?:\.\d+)+)(?=\s))\1(?!\d)(?:(?:[ \t]*\n)+|[ \t]*)`, "iu");
};
const QUESTION_LABEL = labelPattern("Q");
const ANSWER_LABEL = labelPattern("A");

function splitLabel(markdown: string, pattern: RegExp): QuestionLabel | null {
  const match = pattern.exec(markdown);
  if (!match) return null;
  const prefix = match[0];
  const body = markdown.slice(prefix.length);
  // 번호뿐인 글은 비워 보이지 않게, 들여쓴 코드로 시작하는 글은 들여쓰기를 잃지 않게 그대로 둔다.
  if (!body.trim() || /^[ \t]/.test(body)) return null;
  return { prefix, number: (match[2] ?? match[3] ?? match[4])!, body };
}

export function splitQuestionLabel(markdown: string): QuestionLabel | null {
  return splitLabel(markdown, QUESTION_LABEL);
}

/** 질문 번호와 같은 A번호만 표기로 본다. 번호가 다르면(「A4. 용지」 등) 답 내용이다. */
export function splitAnswerLabel(markdown: string, number: string | undefined): QuestionLabel | null {
  const label = number === undefined ? null : splitLabel(markdown, ANSWER_LABEL);
  return label?.number === number ? label : null;
}

/** 입력한 번호를 저장 모양으로 맞춘다. 비면 "", 번호가 아니면 null. */
export function normalizeQuestionNumber(input: string): string | null {
  const text = input.trim();
  if (!text) return "";
  const match = /^Q?\s*(\d+(?:\s*[-.]\s*\d+)*)\s*[.):]?$/iu.exec(text);
  return match ? match[1]!.replace(/\s+/g, "") : null;
}

/** 원래 표기의 모양은 두고 번호만 바꾼다. 표기가 없던 글은 `fallback` 모양을 쓴다. */
export function labelPrefix(original: QuestionLabel | null, number: string, fallback = ""): string {
  if (!number) return "";
  return original ? original.prefix.replace(original.number, () => number) : fallback;
}

type LabeledQuestion = Pick<QuestionRecord, "heading" | "questionMarkdown" | "answerMarkdown">;

/** 화면용 질문 본문: 번호 표기와 출처 줄을 뺀다. 저장된 글은 바꾸지 않는다. */
export function visibleQuestion(question: Pick<LabeledQuestion, "questionMarkdown">): string {
  const markdown = withoutSourceAttribution(question.questionMarkdown);
  return splitQuestionLabel(markdown)?.body ?? markdown;
}

/** 질문에 적힌 번호. 질문 글에 없으면 제목에서 찾는다. 정답의 A번호와 견줄 때 쓴다. */
export function labeledNumber(question: Pick<LabeledQuestion, "heading" | "questionMarkdown">): string | undefined {
  return (splitQuestionLabel(question.questionMarkdown) ?? splitQuestionLabel(question.heading))?.number;
}

/** 화면용 정답: 질문과 같은 번호의 A표기와 출처 줄을 뺀다. */
export function visibleAnswer(question: LabeledQuestion): string {
  const markdown = withoutSourceAttribution(question.answerMarkdown);
  return splitAnswerLabel(markdown, labeledNumber(question))?.body ?? markdown;
}
