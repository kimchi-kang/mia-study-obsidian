import { describe, expect, it } from "vitest";
import { compareKeywords } from "../src/core/keyword-compare";
import { DEFAULT_STUDY_FEATURES, parseStudyFeatures } from "../src/core/study-features";

describe("학습 보조 기능", () => {
  it("정확히 false인 기능만 끄고 알려지지 않은 키는 버린다", () => {
    expect(parseStudyFeatures(null)).toEqual(DEFAULT_STUDY_FEATURES);
    expect(parseStudyFeatures({ recallDraft: false, targetPace: 0, extra: false }))
      .toEqual({ ...DEFAULT_STUDY_FEATURES, recallDraft: false });
  });
});

describe("핵심 키워드 비교", () => {
  it("정규화된 대상으로 대조하고 각 문제에서 처음 나타난 순서와 표기를 쓴다", () => {
    const kw = (target: string, label = target) => ({ target, label, raw: target });
    const current = { coreKeywords: [kw("개념/Delta.md#정의", "하구"), kw("해안선"), kw("delta", "다른 표기"), kw("#빈 값"), kw("침식")] };
    const other = { coreKeywords: [kw("침식"), kw("퇴적", " "), kw("지형\\DELTA", "삼각주"), kw("습지"), kw("습지", "중복")] };
    expect(compareKeywords(current, other)).toEqual({
      shared: ["하구", "침식"], onlyCurrent: ["해안선"], onlyOther: ["퇴적", "습지"],
    });
  });
});
