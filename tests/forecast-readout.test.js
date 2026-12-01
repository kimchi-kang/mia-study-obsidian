import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
vi.mock("obsidian", () => ({ Modal: class {}, Setting: class {}, Notice: class {}, Component: class {}, Menu: class {}, Platform: { isMobile: false }, setIcon() {}, normalizePath: p => p }));
import { renderReviewForecast } from "../src/ui/target-date-panels";

function render() {
  const dom = new JSDOM("<main></main>");
  const proto = dom.window.HTMLElement.prototype;
  proto.createEl = function(tag, o = {}) { const e = this.ownerDocument.createElement(tag); if (o.text !== undefined) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.append(e); return e; };
  proto.createDiv = function(o) { return this.createEl("div", o); };
  proto.createSpan = function(o) { return this.createEl("span", o); };
  const root = dom.window.document.querySelector("main");
  const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, count: i }));
  renderReviewForecast(root, days, []);
  // 칸마다 10px 폭으로 나란히 놓인 것처럼 위치를 흉내 낸다.
  const columns = [...root.querySelectorAll(".mia-forecast-column")];
  columns.forEach((column, i) => { column.getBoundingClientRect = () => ({ left: 10 + i * 10, right: 18 + i * 10, top: 0, bottom: 100, width: 8, height: 100 }); });
  const bars = root.querySelector(".mia-forecast-bars");
  const fire = (type, clientX) => bars.dispatchEvent(new dom.window.MouseEvent(type, { clientX, bubbles: true }));
  return { root, columns, fire, readout: () => root.querySelector(".mia-forecast-readout").textContent };
}

describe("30일 복습량 막대 끌어서 읽기", () => {
  it("누른 채 옆으로 밀면 지나가는 날짜를 읽고, 손을 떼면 멈춘다", () => {
    const ui = render();
    ui.fire("pointerdown", 14);
    expect(ui.readout()).toBe(ui.columns[0].title);
    ui.fire("pointermove", 55);
    expect(ui.readout()).toBe(ui.columns[4].title);
    ui.fire("pointermove", 19); // 칸 사이 틈은 가까운 칸으로
    expect(ui.readout()).toBe(ui.columns[0].title);
    ui.fire("pointermove", 9999); // 오른쪽 밖은 마지막 칸
    expect(ui.readout()).toBe(ui.columns[29].title);
    expect(ui.root.querySelectorAll(".mia-forecast-column.is-selected")).toHaveLength(1);
    ui.fire("pointerup", 9999);
    ui.fire("pointermove", 14);
    expect(ui.readout()).toBe(ui.columns[29].title);
  });
});
