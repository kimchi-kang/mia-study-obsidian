import { readFileSync } from "node:fs";
import postcss from "postcss";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";

// Obsidian은 [aria-label] 요소에 마우스를 올리면 말풍선을 띄우되, 계산된 --no-tooltip이 "true"면 띄우지 않는다.
const rules = { off: [], on: [] };
postcss.parse(readFileSync(new URL("../styles.css", import.meta.url), "utf8")).walkDecls("--no-tooltip", decl => {
  (decl.value === "true" ? rules.off : rules.on).push(decl.parent.selector);
});
/** 사용자 정의 속성은 상속되므로 자신부터 바깥으로 가장 가까운, 끄거나 다시 푸는 규칙을 따른다. */
const tooltipOff = (el) => {
  for (let node = el; node; node = node.parentElement) {
    if (rules.on.some(selector => node.matches(selector))) return false;
    if (rules.off.some(selector => node.matches(selector))) return true;
  }
  return false;
};

let dom;
beforeEach(() => {
  dom = createLayoutDom(); installLayoutOptions(dom);
  vi.stubGlobal("document", dom.window.document); vi.stubGlobal("window", dom.window);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("문제 탭의 제목·상단 탭·title이 있는 머리 버튼과 상태 점은 Obsidian 말풍선을 끈다", async () => {
  const { root } = await renderLayoutCase({ route: "questions" });
  const heading = root.querySelector(".mia-row-body > strong[role=button]");
  expect(heading.getAttribute("aria-label")).toMatch(/상세 보기$/);
  expect(tooltipOff(heading)).toBe(true);
  const nav = [...root.querySelectorAll(".mia-nav button")];
  expect(nav.length).toBeGreaterThan(0);
  expect(nav.every(tooltipOff)).toBe(true);
  const titled = [...root.querySelectorAll("[aria-label][title]")];
  expect(titled.length).toBeGreaterThan(0);
  expect(titled.every(tooltipOff)).toBe(true);
});

it("키워드 탭의 키워드 이름은 끄고, 아이콘만 있는 관리 버튼 말풍선은 남긴다", async () => {
  const { root } = await renderLayoutCase({ route: "keywords" });
  const name = root.querySelector(".mia-keyword strong[role=button]");
  expect(name.getAttribute("aria-label")).toMatch(/의미 보기$/);
  expect(tooltipOff(name)).toBe(true);
  const menu = root.querySelector(".mia-card-menu-button");
  expect(menu.getAttribute("aria-label")).toBeTruthy();
  expect(tooltipOff(menu)).toBe(false);
});

it("학습 화면의 키워드 칩·평가 버튼은 끄고, 학습 진행 막대 같은 정보 요소는 남긴다", async () => {
  const { root } = await renderLayoutCase();
  const chips = [...root.querySelectorAll(".mia-keyword-chips button")];
  expect(chips.length).toBeGreaterThan(0);
  expect(chips.every(tooltipOff)).toBe(true);
  const ratings = [...root.querySelectorAll("button[data-grade]")];
  expect(ratings).toHaveLength(4);
  expect(ratings.every(button => button.title && tooltipOff(button))).toBe(true);
  const timer = root.querySelector(".mia-answer-timer");
  if (timer) expect(tooltipOff(timer)).toBe(true);
  const meter = root.querySelector(".mia-session-meter");
  if (meter) expect(tooltipOff(meter)).toBe(false);
});

it("면접 화면은 화면 전체 이름 말풍선을 끄되, 안쪽의 이름 붙은 버튼은 다시 띄운다", () => {
  const doc = dom.window.document;
  const overlay = doc.body.appendChild(doc.createElement("div"));
  overlay.className = "mia-interview-overlay mia-view";
  overlay.setAttribute("aria-label", "면접 연습");
  const plain = overlay.appendChild(doc.createElement("p"));
  const icon = overlay.appendChild(doc.createElement("button"));
  icon.setAttribute("aria-label", "다음 문제");
  const titled = overlay.appendChild(doc.createElement("button"));
  titled.setAttribute("aria-label", "재생 배속 바꾸기 (S)"); titled.title = "배속 바꾸기 (S)";
  const chip = overlay.appendChild(doc.createElement("button"));
  chip.className = "mia-interview-chip"; chip.setAttribute("aria-label", "잔열 의미 보기");
  expect(tooltipOff(overlay)).toBe(true);
  expect(tooltipOff(plain)).toBe(true);
  expect(tooltipOff(icon)).toBe(false);
  expect(tooltipOff(titled)).toBe(true);
  expect(tooltipOff(chip)).toBe(true);
});

it("설정 토글·학습 설정 모드 묶음·연속 학습일도 끄는 대상에 든다", () => {
  const doc = dom.window.document;
  const modal = doc.body.appendChild(doc.createElement("div"));
  modal.className = "modal mia-setting-controls";
  const toggle = modal.appendChild(doc.createElement("div"));
  toggle.className = "checkbox-container"; toggle.setAttribute("aria-label", "집중 모드");
  const modes = modal.appendChild(doc.createElement("div"));
  modes.className = "mia-settings-modes"; modes.setAttribute("aria-label", "학습 설정 화면");
  const tab = modes.appendChild(doc.createElement("button"));
  const view = doc.body.appendChild(doc.createElement("div"));
  view.className = "mia-view";
  const streak = view.appendChild(doc.createElement("span"));
  streak.className = "mia-hero-date mia-hero-streak"; streak.setAttribute("aria-label", "연속 학습일 3일");
  expect([toggle, modes, tab, streak].every(tooltipOff)).toBe(true);
});
