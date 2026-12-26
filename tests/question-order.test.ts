import { describe, expect, it } from "vitest";
import { moveQuestion, ORDER_CHANGED_ERROR, questionOrderSignature, questionOrderUnits, renumberLinkLabels } from "../src/core/question-order";
import { parseQuestionFile } from "../src/core/question-parser";

const path = "MIA/지리학/문제은행.md";
const ids: Record<string, string> = { 위도: "lat", 경도: "lon", 축척: "scale", 극점: "pole", 위선: "parallel", 적도: "equator", 열대: "tropic", 등고선: "contour", 투영: "projection" };
const card = (number: string, title: string, { answer = `A${number}. ${title} 답`, extra = "" } = {}) => {
  const label = number ? `Q${number}. ` : "";
  return `### ${label}${title}\n\n> [!question] 문제\n> ${label}${title}\n^mia-q-${ids[title]}\n\n> [!mia]- 학습 정보\n> 유형: 정의형\n${extra}> 수정: 2026-01-01T00:00:00.000Z\n\n#### 정답\n\n${number ? answer : `${title} 답`}\n`;
};
const bank = (...cards: string[]) => `# 지리학 문제은행\n\n${cards.join("\n")}`;
const read = (content: string) => parseQuestionFile(path, content).questions;
const listed = (content: string) => read(content).map(({ heading }) => heading);
const move = (content: string, title: string, to: number) => {
  const records = read(content);
  const target = records.find(({ id }) => id === `mia-q-${ids[title]}`)!;
  return moveQuestion(content, { ...target, id: target.id! }, to, questionOrderSignature(records));
};
const four = bank(card("1", "위도"), card("2", "경도"), card("3", "축척"), card("5", "극점"));

describe("과목 안 카드 순서 이동", () => {
  it("앞으로 옮기면 사이 카드만 한 칸씩 밀리고, 비어 있던 번호는 비운 채로 둔다", () => {
    const { content, changes } = move(four, "극점", 1);
    expect(listed(content)).toEqual(["Q1. 위도", "Q2. 극점", "Q3. 경도", "Q5. 축척"]);
    expect([...changes.keys()].sort()).toEqual(["mia-q-lon", "mia-q-pole", "mia-q-scale"]);
    expect(read(content).map(({ questionMarkdown, answerMarkdown }) => `${questionMarkdown}|${answerMarkdown}`))
      .toEqual(["Q1. 위도|A1. 위도 답", "Q2. 극점|A2. 극점 답", "Q3. 경도|A3. 경도 답", "Q5. 축척|A5. 축척 답"]);
  });

  it("뒤로 옮겼다가 제자리로 돌리면 파일이 처음과 글자 하나까지 같다", () => {
    const back = move(four, "위도", 3).content;
    expect(listed(back)).toEqual(["Q1. 경도", "Q2. 축척", "Q3. 극점", "Q5. 위도"]);
    expect(move(back, "위도", 0).content).toBe(four);
    const windows = four.replaceAll("\n", "\r\n");
    expect(move(move(windows, "위도", 2).content, "위도", 0).content).toBe(windows);
  });

  it("꼬리 번호 카드는 함께 움직이고, 꼬리 카드는 제 묶음 안에서만 움직인다", () => {
    const nested = bank(card("1", "위도"), card("1-1", "위선"), card("1-2", "적도"), card("1-2-1", "열대"), card("2", "경도"), card("3-1", "축척"));
    expect(listed(move(nested, "위도", 1).content)).toEqual(["Q1. 경도", "Q2. 위도", "Q2-1. 위선", "Q2-2. 적도", "Q2-2-1. 열대", "Q3-1. 축척"]);
    expect(listed(move(nested, "적도", 0).content)).toEqual(["Q1. 위도", "Q1-1. 적도", "Q1-1-1. 열대", "Q1-2. 위선", "Q2. 경도", "Q3-1. 축척"]);
    expect(() => move(nested, "적도", 2)).toThrow(ORDER_CHANGED_ERROR);
  });

  it("숫자로 시작하는 제목을 꼬리 번호로 보지 않는다", () => {
    const digits = four.replaceAll("Q2. 경도", "Q2. 2월 경도");
    expect(listed(move(digits, "극점", 1).content)).toEqual(["Q1. 위도", "Q2. 극점", "Q3. 2월 경도", "Q5. 축척"]);
  });

  it("번호 없는 카드는 번호 없는 카드끼리 파일 위치만 바꾼다", () => {
    const mixed = bank(card("1", "위도"), card("", "등고선"), card("", "투영"));
    const records = read(mixed);
    expect(questionOrderUnits(records, records[2]!).units).toHaveLength(2);
    const { content, changes } = move(mixed, "투영", 0);
    expect(read(content).map(({ heading }) => heading)).toEqual(["Q1. 위도", "투영", "등고선"]);
    expect(changes.size).toBe(0);
  });

  it("큰 제목으로 나눈 단원에서는 고른 카드가 있는 단원으로 들어간다", () => {
    const chapters = `# 지리학\n\n## 1장\n\n${card("1", "위도")}\n${card("2", "경도")}\n## 2장\n\n${card("3", "축척")}\n${card("4", "극점")}`;
    const forward = move(chapters, "극점", 1).content;
    expect(forward.indexOf("mia-q-pole")).toBeLessThan(forward.indexOf("## 2장"));
    const backward = move(chapters, "위도", 2).content;
    expect(backward.indexOf("mia-q-lat")).toBeGreaterThan(backward.indexOf("## 2장"));
    expect(listed(backward)).toEqual(["Q1. 경도", "Q2. 축척", "Q3. 위도", "Q4. 극점"]);
  });

  it("이어보기 링크 글자의 번호는 맞추고, 수정 시각·본문 속 숫자·다른 번호의 A표기는 두어 둔다", () => {
    const linked = bank(card("1", "위도", { extra: "> 이어보기: [[MIA/지리학/문제은행#^mia-q-lon|Q2. 경도]], [[MIA/지리학/문제은행#^mia-q-lat|내 별칭]]\n" }),
      card("2", "경도", { answer: "A4. 용지 2장에 Q1. 표기를 적는다" }));
    const { content, changes } = move(linked, "경도", 0);
    expect(content).toContain("#^mia-q-lon|Q1. 경도]], [[MIA/지리학/문제은행#^mia-q-lat|내 별칭]]");
    expect(content).toContain("A4. 용지 2장에 Q1. 표기를 적는다");
    expect(content.match(/수정: 2026-01-01T00:00:00\.000Z/g)).toHaveLength(2);
    const other = "> 이어보기: [[MIA/지리학/문제은행#^mia-q-lat|Q1. 위도]]\n```\n#^mia-q-lat|Q1. 예시\n```";
    expect(renumberLinkLabels(other, changes)).toBe(other.replace("|Q1. 위도", "|Q2. 위도"));
  });

  it("창을 연 뒤 번호나 문제가 바뀌었거나 옮기면 문제 범위가 겹치면 저장하지 않는다", () => {
    const signature = questionOrderSignature(read(four));
    const target = { ...read(four)[3]!, id: "mia-q-pole" };
    expect(() => moveQuestion(four.replaceAll("Q2.", "Q4."), target, 0, signature)).toThrow(ORDER_CHANGED_ERROR);
    const uneven = `# 지리학\n\n${card("1", "위도").replace("### ", "## ")}\n${card("2", "경도").replace("### ", "## ")}\n# 부록\n\n${card("3", "축척")}`;
    expect(() => move(uneven, "축척", 1)).toThrow("문제 제목 수준");
    const mismatched = four.replace("> Q2. 경도", "> Q7. 경도");
    expect(() => move(mismatched, "극점", 0)).toThrow("번호 표기를 확인");
  });
});
