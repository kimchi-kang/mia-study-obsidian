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
