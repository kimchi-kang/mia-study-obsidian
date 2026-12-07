import { describe, expect, it } from "vitest";
import { splitSourceAttributionFooter, withoutSourceAttribution } from "../src/core/source-attribution";

describe("study answer source attribution", () => {
  it.each(["원문: [[과목/원본]]", "**원문:** [[과목/원본|링크]]", "원문： [원본](source.md)", "원문: [[통계이론 면접 154]] · <09. 계절 주기와 페이저>", "**원문:** [노트](source.md) · 〈단원명〉", "원문: [[과목/원본|링크]] · &lt;09. 단원명&gt;", "원문: [[과목/원본]] · &#60;단원명&#62;", "원문: [[과목/원본]] · &#x3c;단원명&#x3e;"])("hides standalone source link %s", line => {
    expect(withoutSourceAttribution(`답안입니다.\n\n${line}`)).toBe("답안입니다.");
  });
  it("removes the source footer separators while preserving other answer separators", () => {
    expect(withoutSourceAttribution("첫 부분\n\n---\n\n둘째 부분\n\n---\n\n원문: [[출처]]\n\n***")).toBe("첫 부분\n\n---\n\n둘째 부분");
  });
  it("preserves code, prose, links in the answer, equations and table structure", () => {
    const answer = "설명에서 원문: [[예제]]라는 표현을 쓴다.\n원문: [[예제]]의 의미를 설명한다.\n\n```md\n원문: [[코드 예제]] · &lt;단원명&gt;\n```\n\n$$E=mc^2$$\n\n|값|의미|\n|---|---|\n|1|[[참고]]|";
    expect(withoutSourceAttribution(answer)).toBe(answer);
  });
});

describe("편집 창의 답 끝 원문 표기 분리", () => {
  it("본문과 원문 블록을 나누고, 되붙이면 원래 글과 같다", () => {
    const answer = "첫 줄 설명입니다.\n\n\n---\n원문: [[자료/지리 84|지리 84]] · &lt;(x·y)' = x' + y'&gt;";
    const split = splitSourceAttributionFooter(answer);
    expect(split?.body).toBe("첫 줄 설명입니다.");
    expect(split && split.body + split.footer).toBe(answer);
  });
  it("원문 표기가 없거나, 끝이 아니거나, 본문이 비면 나누지 않는다", () => {
    expect(splitSourceAttributionFooter("답만 있습니다.")).toBeNull();
    expect(splitSourceAttributionFooter("앞\n\n원문: [[출처]]\n\n뒤에 이어지는 설명")).toBeNull();
    expect(splitSourceAttributionFooter("원문: [[출처]]")).toBeNull();
  });
});

describe("여러 형식의 원문 표기", () => {
  it.each([
    "원문: [[자료/지리 기출|지리 기출]] · 2018 기출 일반",
    "원문: 지리_답변_종합.md · 1. 핵심 답변",
    "원문: 지형 장비 정리 (2026-11-30) · Q6 꼬리질문",
    "**원문:** 통계 노트.md | 3. 분산",
  ])("링크 뒤 설명이나 「파일 · 단원」 형식도 숨긴다: %s", line => {
    expect(withoutSourceAttribution(`답안입니다.\n\n${line}`)).toBe("답안입니다.");
  });
  it("짧은 원문 줄은 답 끝 구분선 바로 아래에 있을 때만 숨긴다", () => {
    expect(withoutSourceAttribution("답안입니다.\n\n---\n원문: 지리 기출 Q13\n")).toBe("답안입니다.");
    const prose = "원문: 이 문장은 출처가 아니다.\n\n이어지는 설명";
    expect(withoutSourceAttribution(prose)).toBe(prose);
    expect(withoutSourceAttribution("답안입니다.\n\n원문: 지리 기출 Q13")).toBe("답안입니다.\n\n원문: 지리 기출 Q13");
  });
  it("편집 창에서도 새 형식 원문 블록을 나누고 그대로 되붙인다", () => {
    const answer = "설명입니다.\n\n---\n원문: 지리_답변_종합.md · 2. 학업";
    const split = splitSourceAttributionFooter(answer);
    expect(split?.body).toBe("설명입니다.");
    expect(split && split.body + split.footer).toBe(answer);
  });
});
