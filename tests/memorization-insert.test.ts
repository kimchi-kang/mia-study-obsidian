import { describe, expect, it } from "vitest";
import { insertNewMemorizationCards } from "../src/core/memorization-insert";
import { parseStudyResume } from "../src/services/study-ui-store";

describe("insertNewMemorizationCards", () => {
  const ordered = ["q1", "q2", "q3", "q4"];

  it("새 카드는 기준 순서에서 바로 앞 카드 뒤에 들어간다", () => {
    const result = insertNewMemorizationCards(["q1", "q2", "q3", "q4"], 0, ordered, ["q1", "q2", "q2-1", "q3", "q4"]);
    expect(result).toEqual({ queue: ["q1", "q2", "q2-1", "q3", "q4"], seed: [...ordered, "q2-1"], inserted: ["q2-1"] });
  });

  it("지금 보는 카드가 바로 앞 카드면 그 다음에 넣는다", () => {
    expect(insertNewMemorizationCards(ordered, 1, ordered, ["q1", "q2", "q2-1", "q3", "q4"])?.queue).toEqual(["q1", "q2", "q2-1", "q3", "q4"]);
  });

  it("이미 지나간 자리에 생긴 카드는 지금 카드 바로 다음에 기준 순서대로 넣는다", () => {
    const result = insertNewMemorizationCards(ordered, 2, ordered, ["q0", "q1", "q1-1", "q2", "q3", "q4"]);
    expect(result?.queue).toEqual(["q1", "q2", "q3", "q0", "q1-1", "q4"]);
    expect(result?.inserted).toEqual(["q0", "q1-1"]);
  });

  it("무작위 순서 세션에서도 형제 카드 뒤에 넣는다", () => {
    expect(insertNewMemorizationCards(["q3", "q1", "q4", "q2"], 0, ordered, ["q1", "q1-1", "q2", "q3", "q4"])?.queue).toEqual(["q3", "q1", "q1-1", "q4", "q2"]);
  });

  it("새 카드가 없거나 세션이 끝났으면 바꾸지 않는다", () => {
    expect(insertNewMemorizationCards(ordered, 0, ordered, ordered)).toBeNull();
    expect(insertNewMemorizationCards(ordered, 4, ordered, [...ordered, "q5"])).toBeNull();
    // 세션 중 지운 카드(seed에만 남은 카드)를 새 카드로 보지 않는다.
    expect(insertNewMemorizationCards(["q1", "q3"], 0, ["q1", "q2", "q3"], ["q1", "q2", "q3"])).toBeNull();
  });
});

describe("암기 이어하기의 과목 전체 표시", () => {
  const base = { queue: ["q1"], seed: ["q1"], skipped: [], queueIndex: 0, answerVisible: true, updatedAt: "2026-12-15T00:00:00.000Z" };
  it("암기 세션의 과목 이름만 읽고, 시험·빈 값은 버린다", () => {
    expect(parseStudyResume({ ...base, sessionMode: "browse", wholeSubject: "지리학" })?.wholeSubject).toBe("지리학");
    expect(parseStudyResume({ ...base, sessionMode: "browse" })).not.toHaveProperty("wholeSubject");
    expect(parseStudyResume({ ...base, sessionMode: "browse", wholeSubject: "" })).not.toHaveProperty("wholeSubject");
    expect(parseStudyResume({ ...base, sessionMode: "recall", wholeSubject: "지리학" })).not.toHaveProperty("wholeSubject");
  });
});
