import { describe, expect, it } from "vitest";
import { clearMarks, markedIds, mergeMemorizationMarks, parseMemorizationMarks, pruneMemorizationMarks, setMark } from "../src/core/memorization-marks";

describe("암기 표시", () => {
  const now = new Date("2026-12-02T00:00:00Z");

  it("일반 객체의 유효한 표시만 읽고 날짜 문자열을 보존한다", () => {
    const updatedAt = "2026-12-02T09:00:00+09:00";
    expect(parseMemorizationMarks({ version: 1, marks: new Map() }).marks).toEqual({});
    expect(parseMemorizationMarks({ version: 1, marks: {
      delta: { marked: true, updatedAt }, invalid: { marked: false, updatedAt: "어제" },
    } }).marks).toEqual({ delta: { marked: true, updatedAt } });
  });

  it("동일 시각의 해제가 표시를 이기고 날짜 표현이 달라도 입력 순서와 무관하다", () => {
    const left = setMark(parseMemorizationMarks(null), "delta", true, now);
    const right = parseMemorizationMarks({ version: 1, marks: {
      delta: { marked: false, updatedAt: "2026-12-02T09:00:00+09:00" },
    } });
    expect(mergeMemorizationMarks(left, right)).toEqual(right);
    expect(mergeMemorizationMarks(right, left)).toEqual(right);
    const sameTimeOff = setMark(left, "delta", false, now);
    expect(mergeMemorizationMarks(right, sameTimeOff)).toEqual(mergeMemorizationMarks(sameTimeOff, right));
  });

  it("현재 표시만 해제하고 정확히 90일 된 해제는 보존한다", () => {
    const seed = setMark(parseMemorizationMarks(null), "__proto__", true, now);
    const cleared = clearMarks(seed, ["__proto__", "unknown"], now);
    expect(markedIds(seed, ["unknown", "__proto__"])).toEqual(["__proto__"]);
    expect(Object.keys(cleared.marks)).toEqual(["__proto__"]);
    const cutoff = now.getTime() + 90 * 86_400_000;
    expect(pruneMemorizationMarks(cleared, new Date(cutoff))).toEqual(cleared);
    expect(pruneMemorizationMarks(cleared, new Date(cutoff + 1)).marks).toEqual({});
  });
});
