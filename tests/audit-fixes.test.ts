import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keywordSuggestions } from "../src/core/keyword-suggest";
import { parseStudyResume } from "../src/services/study-ui-store";

describe("키워드 자동완성 중복 제외", () => {
  it("[[경로|이름]]으로 입력된 키워드와 같은 노트의 이름 후보를 다시 추천하지 않는다", () => {
    expect(keywordSuggestions("[[키워드/선상지|선상지]], 선", ["선상지", "선형 회귀"])).toEqual(["선형 회귀"]);
    expect(keywordSuggestions("[[키워드/선상지]], 선", ["선상지", "선형 회귀"])).toEqual(["선형 회귀"]);
  });

  it("다른 키워드 칸에 이미 든 키워드도 후보에서 뺀다", () => {
    expect(keywordSuggestions("선", ["선상지", "선형 회귀"], 8, ["[[키워드/선상지|선상지]]"])).toEqual(["선형 회귀"]);
  });

  it("자소가 분리된(NFD) 입력도 같은 키워드로 본다", () => {
    expect(keywordSuggestions(`${"선상지".normalize("NFD")}, 선`, ["선상지", "선형 회귀"])).toEqual(["선형 회귀"]);
  });

  it("자소가 분리된(NFD) 후보 이름도 검색되고, 같은 이름의 NFC·NFD 후보는 한 번만 보인다", () => {
    const nfd = "선상지".normalize("NFD");
    expect(keywordSuggestions("선", [nfd])).toEqual([nfd]);
    expect(keywordSuggestions("선상".normalize("NFD"), ["선상지"])).toEqual(["선상지"]);
    expect(keywordSuggestions("선", ["선상지", nfd])).toEqual(["선상지"]);
  });
});

describe("2열 격자 버튼 배치", () => {
  const css = readFileSync("styles.css", "utf8");
  it("키워드 카드의 빌드업 버튼과 분할 답안의 사다리 버튼은 한 줄 전체를 쓴다", () => {
    expect(css).toContain(".mia-view .mia-keyword > .mia-keyword-buildup { grid-column: 1 / -1; }");
    expect(css).toContain('.mia-view[data-answer-layout="split"] .mia-study-card > .mia-ladder { grid-column: 1 / -1; }');
  });
});

describe("과목 카드 시험 버튼", () => {
  it("미리 계산한 대기열이 아니라 과목 문제 ID를 넘겨 제외 사유 안내를 받을 수 있게 한다", () => {
    const source = readFileSync("src/ui/progress-pages.ts", "utf8");
    expect(source).not.toContain("ctx.startReview(reviewQueue(");
    expect(source.match(/ctx\.startReview\(subjectQuestions\(ctx, subject\)\.map\(question => question\.id\)\)/g)).toHaveLength(2);
  });
});

describe("이어하기의 집중 시험 표시", () => {
  const base = { queue: ["a", "b"], seed: ["a", "b"], skipped: [], queueIndex: 1, answerVisible: false, updatedAt: "2026-12-02T00:00:00.000Z" };
  it("시험 세션의 집중 시험 표시는 저장·복원하고, 없거나 암기 세션이면 넣지 않는다", () => {
    expect(parseStudyResume({ ...base, sessionMode: "recall", focusedReview: true })?.focusedReview).toBe(true);
    expect(parseStudyResume({ ...base, sessionMode: "recall" })).not.toHaveProperty("focusedReview");
    expect(parseStudyResume({ ...base, sessionMode: "browse", focusedReview: true })).not.toHaveProperty("focusedReview");
  });
  it("학습 화면이 집중 시험 표시를 저장하고 이어하기에서 되살린다", () => {
    const source = readFileSync("src/ui/study-view.ts", "utf8");
    expect(source).toContain("...(this.focusedReview ? { focusedReview: true } : {}),");
    expect(source).toContain('this.focusedReview = saved.sessionMode === "recall" && saved.focusedReview === true;');
  });
});
