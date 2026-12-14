import { expect, it } from "vitest";
import { Rating } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import { groupKeywordQuestions, rankKeywordWeakness } from "../src/core/keyword-radar";
import { DEFAULT_SETTINGS, type QuestionRecord, type QuestionType } from "../src/core/models";
import { foundationQuestions } from "../src/core/question-ladder";
import { compareQuestionHeadings } from "../src/core/question-query";
import { recommendQuestions } from "../src/core/recommendation-engine";
import { keywordSuggestions } from "../src/core/keyword-suggest";
import { summarizeTargetDates } from "../src/core/target-dates";

// 동점일 때의 순서: Q번호는 숫자로, 무작위 ID는 순서로 쓰지 않는다(지리학 예시).
function question(id: string, heading: string, type: QuestionType = "정의형"): QuestionRecord & { id: string } {
  const link = { target: "위도", label: "위도", raw: "위도" };
  return {
    id, heading, filePath: "지리학/문제은행.md", headingLevel: 3,
    questionMarkdown: "질문", answerMarkdown: "답", subject: "지리학", deck: "기초",
    questionType: type, coreKeywords: [link], subKeywords: [], followUpIds: [],
    location: { headingLine: 0, questionStartLine: 1, questionEndLine: 2, answerHeadingLine: 3, answerEndLine: 4, metadataStartLine: null, metadataEndLine: null, anchorLine: null },
  };
}
const fsrs = new FsrsService(DEFAULT_SETTINGS);
const numbersOf = (items: Array<{ heading: string }>) => items.map(item => item.heading.split(".")[0]);

it("compares headings by Q number first", () => {
  const headings = ["Q13. 축척", "Q9. 경도", "Q1-1. 위도선", "Q1. 위도", "등고선"].map(heading => ({ heading }));
  expect(numbersOf(headings.sort(compareQuestionHeadings))).toEqual(["Q1", "Q1-1", "Q9", "Q13", "등고선"]);
});

it("orders tied related-question recommendations by Q number", () => {
  const base = question("base", "Q20. 기준");
  const candidates = [question("q13", "Q13. 축척"), question("q9", "Q9. 경도"), question("q2", "Q2. 위도")];
  const recommended = recommendQuestions(base, [base, ...candidates], {}, fsrs);
  expect(new Set(recommended.map(item => item.score)).size).toBe(1);
  expect(numbersOf(recommended.map(item => item.question))).toEqual(["Q2", "Q9", "Q13"]);
});

it("orders tied build-up foundation questions by Q number", () => {
  const base = question("base", "Q20. 응용", "응용형");
  const found = foundationQuestions(base, [base, question("q13", "Q13. 축척"), question("q9", "Q9. 경도")]);
  expect(numbersOf(found)).toEqual(["Q9", "Q13"]);
});

it("keeps the list order for tied risk and weak-keyword questions instead of the random ID order", () => {
  const listed = [question("mia-q-zz", "Q1. 위도"), question("mia-q-mm", "Q2. 경도"), question("mia-q-aa", "Q3. 축척")];
  const ratedAt = new Date(2026, 10, 1, 9);
  const reviews = Object.fromEntries(listed.map(item => [item.id, fsrs.rate(undefined, Rating.Hard, ratedAt)]));
  const target = { id: "exam", label: "모의 시험", date: "2026-12-20" };
  const [summary] = summarizeTargetDates([target], listed, reviews, fsrs, 4, 0.9, new Date(2026, 10, 2, 9));
  expect(summary!.risks.map(risk => risk.id)).toEqual(["mia-q-zz", "mia-q-mm", "mia-q-aa"]);
  const [weak] = rankKeywordWeakness(groupKeywordQuestions(listed), reviews, fsrs, new Map(), new Date(2026, 10, 20, 9));
  expect(weak!.questionIds).toEqual(["mia-q-zz", "mia-q-mm", "mia-q-aa"]);
});

it("compares digits in keyword suggestions by size", () => {
  expect(keywordSuggestions("진", ["10진 표기", "2진 표기"])).toEqual(["2진 표기", "10진 표기"]);
});
