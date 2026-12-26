import { describe, expect, it } from "vitest";
import { labelPrefix, normalizeQuestionNumber, splitAnswerLabel, splitQuestionLabel, visibleAnswer, visibleQuestion } from "../src/core/question-label";

describe("문제 번호 표기 나누기", () => {
  it.each([
    ["Q12. 위도란?", "12", "위도란?"],
    ["q 3) 위도란?", "3", "위도란?"],
    ["Q1-2. ↳ 위도선은?", "1-2", "↳ 위도선은?"],
    ["Q1.2. 위도선은?", "1.2", "위도선은?"],
    ["Q1.2 위도선은?", "1.2", "위도선은?"],
    ["Q1-2-3: 극점은?", "1-2-3", "극점은?"],
    ["**Q3.** 등고선이란?", "3", "등고선이란?"],
    ["[Q4] 축척이란?", "4", "축척이란?"],
    ["Q5.경도란?", "5", "경도란?"],
    ["Q6.\n\n| 표 | 값 |", "6", "| 표 | 값 |"],
    ["Q7. 첫 줄\n둘째 줄", "7", "첫 줄\n둘째 줄"],
  ])("%s", (markdown, number, body) => {
    const label = splitQuestionLabel(markdown)!;
    expect(label).toMatchObject({ number, body });
    expect(label.prefix + label.body).toBe(markdown);
  });

  it.each(["위도란?", "Q3 사분위수를 구하라", "Q1-Q3 범위를 구하라", "Q1.5배는 얼마인가?", "**Q3. 등고선**이란?",
    "Q7.", "Q7.\n\n    들여쓴 코드", "두 값 Q1. Q3를 비교하라", "A12. 답", ""])("본문으로 두는 글: %s", (markdown) => {
    expect(splitQuestionLabel(markdown)).toBeNull();
  });

  it("A번호는 질문 번호와 같을 때만 표기로 본다", () => {
    expect(splitAnswerLabel("A12. 적도에서 잰 각도", "12")?.body).toBe("적도에서 잰 각도");
    expect(splitAnswerLabel("A4. 용지의 크기", "12")).toBeNull();
    expect(splitAnswerLabel("A12. 적도에서 잰 각도", undefined)).toBeNull();
  });

  it("화면용 질문·정답에서 번호와 출처 줄을 뺀다", () => {
    const question = { heading: "Q12. 위도란?", questionMarkdown: "Q12. 위도란?", answerMarkdown: "A12. 적도에서 잰 각도\n\n---\n원문: [[지리학 노트]]" };
    expect(visibleQuestion(question)).toBe("위도란?");
    expect(visibleAnswer(question)).toBe("적도에서 잰 각도");
    expect(visibleAnswer({ ...question, questionMarkdown: "위도란?" })).toBe("적도에서 잰 각도");
    expect(visibleAnswer({ ...question, answerMarkdown: "A4. 용지의 크기" })).toBe("A4. 용지의 크기");
  });

  it("입력한 번호를 맞추고, 번호를 바꿔도 원래 표기 모양을 지킨다", () => {
    expect(["12", " Q12. ", "q12-1", "12 - 1", "1.2", ""].map(normalizeQuestionNumber)).toEqual(["12", "12", "12-1", "12-1", "1.2", ""]);
    expect(["열둘", "12번", "Q", "12-"].map(normalizeQuestionNumber)).toEqual([null, null, null, null]);
    const label = splitQuestionLabel("**Q3.** 등고선이란?");
    expect(labelPrefix(label, "13")).toBe("**Q13.** ");
    expect(labelPrefix(label, "")).toBe("");
    expect(labelPrefix(null, "5", "Q5. ")).toBe("Q5. ");
  });
});
