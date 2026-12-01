import { describe, expect, it } from "vitest";
import { keywordCoverage } from "../src/core/recall-coverage";

const kw = (label: string, target = label) => ({ target, label, raw: `[[${target}|${label}]]` });

describe("백지 인출 초안 키워드 대조", () => {
  it("핵심·보조 키워드별로 포함 여부를 표시한다", () => {
    const result = keywordCoverage("표본분산은 편향 추정량이다", [kw("표본 분산"), kw("편향 추정량"), kw("자유도")], [kw("불편성")]);
    expect(result).toEqual({
      core: [{ label: "표본 분산", hit: true }, { label: "편향 추정량", hit: true }, { label: "자유도", hit: false }],
      sub: [{ label: "불편성", hit: false }],
    });
  });

  it("링크 대상 노트 이름과 대소문자 차이도 인정한다", () => {
    const result = keywordCoverage("p-value 해석", [kw("유의확률", "통계/P value.md#정의")], []);
    expect(result?.core).toEqual([{ label: "유의확률", hit: true }]);
  });

  it("빈 초안이나 키워드 없는 문제는 대조하지 않고, 겹치는 키워드는 한 번만 센다", () => {
    expect(keywordCoverage("   ", [kw("해안선")], [])).toBeNull();
    expect(keywordCoverage("해안선", [], [])).toBeNull();
    expect(keywordCoverage("해안선", [kw("해안선")], [kw("해안선")])).toEqual({ core: [{ label: "해안선", hit: true }], sub: [] });
  });
});
