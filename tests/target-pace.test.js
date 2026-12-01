import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
vi.mock("obsidian", () => ({ Modal: class {}, Setting: class {}, Notice: class {}, Component: class {}, Menu: class {}, Platform: { isMobile: false }, setIcon() {}, normalizePath: p => p }));
import { targetPace } from "../src/core/target-dates";
import { renderTargetPace } from "../src/ui/target-date-panels";

describe("목표일 일일 완주 페이스 계산", () => {
  it("D-2까지 남은 학습일로 하루 필요량과 남는 문제를 계산한다", () => {
    // D-14 → 오늘(D-14)부터 D-2까지 13일
    expect(targetPace(42, 14, 20)).toEqual({ deadline: "D-2", days: 13, perDay: 4, leftover: 0 });
    expect(targetPace(42, 14, 2)).toEqual({ deadline: "D-2", days: 13, perDay: 4, leftover: 16 });
  });

  it("목표일이 이틀 이내면 목표일 당일까지로 잡는다", () => {
    expect(targetPace(5, 2, 1)).toEqual({ deadline: "목표일", days: 3, perDay: 2, leftover: 2 });
    expect(targetPace(5, 0, 20)).toEqual({ deadline: "목표일", days: 1, perDay: 5, leftover: 0 });
    expect(targetPace(5, 3, 20)).toEqual({ deadline: "D-2", days: 2, perDay: 3, leftover: 0 });
  });

  it("지난 목표일·학습 전 문제 없음·이상한 값은 표시하지 않는다", () => {
    expect(targetPace(0, 10, 20)).toBeNull();
    expect(targetPace(10, -1, 20)).toBeNull();
    expect(targetPace(10, Number.NaN, 20)).toBeNull();
    expect(targetPace(10, 10, Number.NaN)?.leftover).toBe(10);
  });
});

function card() {
  const dom = new JSDOM("<article></article>");
  const proto = dom.window.HTMLElement.prototype;
  proto.createEl = function(tag, o = {}) { const e = this.ownerDocument.createElement(tag); if (o.text !== undefined) e.textContent = o.text; if (o.cls) e.className = o.cls; this.append(e); return e; };
  return dom.window.document.querySelector("article");
}

describe("목표일 카드 페이스 줄", () => {
  const item = (unstudied, daysUntil) => ({ target: { id: "t", label: "시험", date: "2026-12-15" }, daysUntil, total: 50, unstudied, averageRecall: null, risks: [] });

  it("상한이 충분하면 권장 페이스를, 모자라면 남는 문제를 경고한다", () => {
    const enough = card();
    renderTargetPace(enough, item(42, 14), 20);
    const line = enough.querySelector("p.mia-target-pace");
    expect(line.textContent).toContain("하루 새 문제 4개");
    expect(line.textContent).toContain("D-2");
    expect(line.classList.contains("is-short")).toBe(false);

    const short = card();
    renderTargetPace(short, item(42, 14), 2);
    const warn = short.querySelector("p.mia-target-pace");
    expect(warn.classList.contains("is-short")).toBe(true);
    expect(warn.textContent).toContain("상한(2개)");
    expect(warn.textContent).toContain("16문제가 남습니다");
  });

  it("학습 전 문제가 없거나 지난 목표일이면 줄을 만들지 않는다", () => {
    const done = card();
    renderTargetPace(done, item(0, 14), 20);
    renderTargetPace(done, item(10, -3), 20);
    expect(done.querySelector("p")).toBeNull();
  });
});
