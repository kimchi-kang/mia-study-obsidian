import { describe, expect, it } from "vitest";
import { foundationQuestions, ladderOrder, ladderStageCount } from "../src/core/question-ladder";
import type { QuestionRecord, QuestionType } from "../src/core/models";

const kw = (name: string) => ({ target: `키워드/${name}.md`, label: name, raw: `[[${name}]]` });
function q(id: string, questionType: QuestionType, keywords: string[], heading = `${id} 제목`): QuestionRecord & { id: string } {
  return {
    id, heading, questionType, filePath: "지리학.md", headingLevel: 3, questionMarkdown: heading, answerMarkdown: "답",
    subject: "지리학", deck: "지리학", coreKeywords: keywords.map(kw), subKeywords: [], followUpIds: [],
    location: { headingLine: 0, questionStartLine: 1, questionEndLine: 2, answerHeadingLine: 3, answerEndLine: 4, metadataStartLine: null, metadataEndLine: null, anchorLine: 2 },
  };
}

describe("질문 유형 사다리: 기초 문제 찾기", () => {
  it("응용형 문제와 핵심 키워드를 공유하는 정의형→원리형 문제를 고른다", () => {
    const base = q("base", "응용형", ["해안선", "침식"]);
    const all = [
      base,
      q("p1", "원리형", ["침식"], "가 침식 원리"),
      q("d2", "정의형", ["해안선"], "나 해안선 정의"),
      q("d1", "정의형", ["해안선", "침식"], "다 해안 침식 정의"),
      q("other", "정의형", ["기후"]),
      q("calc", "계산형", ["해안선"]),
    ];
    expect(foundationQuestions(base, all).map(item => item.id)).toEqual(["d1", "d2", "p1"]);
  });

  it("정의·원리·비교형 문제, 키워드 없는 문제, 흔한 키워드만 겹치는 경우는 빈 목록", () => {
    const def = q("d", "정의형", ["해안선"]);
    expect(foundationQuestions(q("x", "정의형", ["해안선"]), [def])).toEqual([]);
    expect(foundationQuestions(q("x", "비교형", ["해안선"]), [def])).toEqual([]);
    expect(foundationQuestions(q("x", "계산형", []), [def])).toEqual([]);
    expect(foundationQuestions(q("x", "계산형", ["개념"]), [q("d", "정의형", ["개념"])])).toEqual([]);
  });

  it("최대 개수를 넘기지 않는다", () => {
    const many = Array.from({ length: 8 }, (_, i) => q(`d${i}`, "정의형", ["해안선"], `정의 ${i}`));
    expect(foundationQuestions(q("x", "예외형", ["해안선"]), many)).toHaveLength(5);
  });
});

describe("개념 빌드업 순서", () => {
  it("정의 → 원리 → 비교·예외 → 계산·응용 순으로, 같은 단계는 원래 순서대로", () => {
    const list = [q("a", "응용형", []), q("b", "비교형", []), q("c", "정의형", []), q("d", "계산형", []), q("e", "예외형", []), q("f", "원리형", []), q("g", "정의형", [])];
    expect(ladderOrder(list).map(item => item.id)).toEqual(["c", "g", "f", "b", "e", "a", "d"]);
  });

  it("걸친 단계 수를 센다", () => {
    expect(ladderStageCount([q("a", "계산형", []), q("b", "응용형", [])])).toBe(1);
    expect(ladderStageCount([q("a", "정의형", []), q("b", "응용형", []), q("c", "비교형", [])])).toBe(3);
    expect(ladderStageCount([])).toBe(0);
  });
});
