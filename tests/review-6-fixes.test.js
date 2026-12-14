import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Rating } from "ts-fsrs";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { FsrsService } from "../src/core/fsrs-service";
import { groupKeywordQuestions, rankKeywordWeakness } from "../src/core/keyword-radar";
import { DEFAULT_PLUGIN_DATA, DEFAULT_SETTINGS } from "../src/core/models";
import { queryQuestions } from "../src/core/question-query";
import { MiaDataStore } from "../src/services/data-store";
import { bindSearchInput } from "../src/ui/search-input";
import { parseFsrsParameterText } from "../src/ui/study-management-settings";

// 2026-12-14 아스트라 전체 검수에서 확인한 사소한 문제들(통계이론·지리학 예시).
const fsrs = new FsrsService(DEFAULT_SETTINGS);
function question(id, keywords) {
  return {
    id, heading: `${id} 질문`, filePath: "통계이론/문제은행.md", headingLevel: 3,
    questionMarkdown: "질문", answerMarkdown: "답", subject: "통계이론", deck: "기초", questionType: "정의형",
    coreKeywords: keywords.map(label => ({ target: label, label, raw: `[[${label}]]` })), subKeywords: [], followUpIds: [],
    location: { headingLine: 0, questionStartLine: 1, questionEndLine: 2, answerHeadingLine: 3, answerEndLine: 4, metadataStartLine: null, metadataEndLine: null, anchorLine: null },
  };
}
const baseQuery = { text: "", subject: "all", questionType: "all", review: "all", keyword: "평균", sort: "title" };

it("keyword-card browsing shows only questions linked to that keyword, not names that merely contain it", () => {
  const questions = [question("mean", ["평균"]), question("moving", ["이동평균"]), question("both", ["이동평균", "평균"])];
  expect(queryQuestions(questions, {}, fsrs, baseQuery).map(item => item.id).sort()).toEqual(["both", "mean", "moving"]);
  expect(queryQuestions(questions, {}, fsrs, { ...baseQuery, keywordKey: "평균" }).map(item => item.id).sort()).toEqual(["both", "mean"]);
});

it("reads FSRS parameters without turning an empty trailing item into 0", () => {
  expect(parseFsrsParameterText("1, 2, 3,")).toEqual([1, 2, 3]);
  expect(parseFsrsParameterText("[1 2 3]")).toEqual([1, 2, 3]);
  expect(parseFsrsParameterText("  ")).toEqual([]);
});

it("keeps quarantined history when a rating is undone, and removes it only with the question", async () => {
  const corrupt = { card: "old corrupt" };
  let disk = { ...structuredClone(DEFAULT_PLUGIN_DATA), quarantinedReviews: { q: corrupt } };
  const plugin = { loadData: vi.fn(async () => structuredClone(disk)), saveData: vi.fn(async next => { disk = structuredClone(next); }) };
  const store = new MiaDataStore(plugin);
  await store.load();
  const rated = fsrs.rate(undefined, Rating.Good, new Date("2026-10-20T00:00:00Z"), "q");
  await store.setReview("q", rated, { state: undefined });
  await store.removeReview("q", { state: rated });
  expect(disk.reviews.q).toBeUndefined();
  expect(disk.quarantinedReviews.q).toEqual(corrupt);
  await store.removeReviews(["q"]);
  expect(disk.quarantinedReviews.q).toBeUndefined();
});

it("orders tied weak keywords with digits by size", () => {
  const questions = [question("a", ["10진 표기"]), question("b", ["2진 표기"])];
  const at = new Date(2026, 10, 1, 9);
  const reviews = { a: fsrs.rate(undefined, Rating.Hard, at), b: fsrs.rate(undefined, Rating.Hard, at) };
  const ranked = rankKeywordWeakness(groupKeywordQuestions(questions), reviews, fsrs, new Map(), new Date(2026, 10, 20, 9));
  expect(ranked.map(item => item.label)).toEqual(["2진 표기", "10진 표기"]);
});

it("skips only the duplicate input that follows composition end right away", () => {
  const handlers = new Map();
  const input = { value: "", addEventListener: (name, handler) => handlers.set(name, handler) };
  const seen = [];
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  bindSearchInput(input, value => seen.push(value), () => {});
  const fire = (name, value) => { if (value !== undefined) input.value = value; handlers.get(name)(); };
  fire("compositionstart"); fire("input", "평"); fire("input", "평균"); fire("compositionend"); fire("input", "평균");
  expect(seen).toEqual(["평", "평균"]);
  // 칩 ×로 비운 뒤 한참 지나 같은 말을 붙여 넣으면 반영한다.
  fire("compositionstart"); fire("input", "평균"); fire("compositionend");
  input.value = "";
  now.mockReturnValue(5_000);
  fire("input", "평균");
  expect(seen.at(-1)).toBe("평균");
  expect(seen).toEqual(["평", "평균", "평균", "평균"]);
  now.mockRestore();
});

it("styles: phone title follows the reading size, month labels share the grid's week columns, interview overlay restores tooltips only on buttons, and a closed filter panel stays reopenable", () => {
  const css = readFileSync("styles.css", "utf8");
  expect(css).toMatch(/\.mia-question-section > h2 \{ clear: both;[^}]*font-size: clamp\(calc\(var\(--mia-reading-title\) \* \.76\), 5\.4vw, calc\(var\(--mia-reading-title\) \* \.88\)\)/);
  expect(css).toMatch(/\.mia-history-months \{[^}]*grid-template-columns: 1\.25rem repeat\(var\(--mia-history-weeks, 12\), minmax\(0, 1fr\)\)/);
  expect(css).toContain(".mia-interview-overlay button[aria-label]:not(.mia-interview-chip, [title]) { --no-tooltip: initial; }");
  expect(css).not.toContain(".mia-interview-overlay [aria-label]:not(");
  expect(css).toContain(".mia-filter-panel:not([open]) > summary { display: flex; }");
});
