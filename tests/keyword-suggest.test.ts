import { describe, expect, it } from "vitest";
import { applyKeywordSuggestion, keywordSuggestions } from "../src/core/keyword-suggest";

describe("키워드 자동완성", () => {
  it("이미 입력한 이름과 일치하는 이름을 빼고 접두어가 맞는 후보를 먼저 정렬한다", () => {
    const names = ["A분포", "분포도", " 분산 ", "분산", " ", "분포", "분"];
    expect(keywordSuggestions(" 분포도 , 분", names)).toEqual(["분산", "분포", "A분포"]);
    expect(keywordSuggestions("분", names, 1)).toEqual(["분산"]);
  });

  it("대소문자를 무시하고 빈 입력이나 제한이 0이면 후보를 반환하지 않는다", () => {
    const names = ["Mean", "Median", "MED", "Trimmed mean"];
    expect(keywordSuggestions(" mean , mEd", names)).toEqual(["Median", "Trimmed mean"]);
    expect(keywordSuggestions("Mean, ", names)).toEqual([]);
    expect(keywordSuggestions("m", names, 0)).toEqual([]);
  });

  it("마지막 조각을 바꾸고 앞 조각의 공백과 빈 조각을 정리한다", () => {
    expect(applyKeywordSuggestion(" 중앙값 , , 분", "분포")).toBe("중앙값, 분포, ");
    expect(applyKeywordSuggestion("", "표본")).toBe("표본, ");
  });

  it("[[링크]] 안의 쉼표는 조각을 나누지 않는다", () => {
    expect(applyKeywordSuggestion("[[개념,정리|개념]], 분", "분포")).toBe("[[개념,정리|개념]], 분포, ");
    expect(keywordSuggestions("[[개념,정리|개념]], 분", ["분포", "[[개념,정리|개념]]"])).toEqual(["분포"]);
  });
});
