import { readFileSync } from "node:fs";
import postcss from "postcss";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";
import { ManagedQuestionModal } from "../src/ui/manage-modals";
import { bindSearchInput, endsWithLoneJamo } from "../src/ui/search-input";

let dom;
beforeEach(() => {
  dom = createLayoutDom(); installLayoutOptions(dom);
  vi.stubGlobal("document", dom.window.document); vi.stubGlobal("window", dom.window);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("낱자로 끝나는 값만 조합 중 검색에서 건너뛴다", () => {
  expect(["콘ㅂ", "등ㄱ", "ㅎ", "콘보ㅣ"].every(endsWithLoneJamo)).toBe(true);
  expect(["콘", "콘보", "콘볼", "", "abc", "지리학 1"].some(endsWithLoneJamo)).toBe(false);
});

it("검색칸은 조합 중 완성 글자를 바로 반영하고, 조합 끝 값이 같으면 다시 그리지 않으며, 밖에서 비운 뒤 같은 말을 쳐도 반영한다", () => {
  const input = dom.window.document.createElement("input");
  const seen = [];
  const render = vi.fn();
  bindSearchInput(input, value => seen.push(value), render);
  const type = value => { input.value = value; input.dispatchEvent(new dom.window.Event("input")); };
  input.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  type("콘"); type("콘ㅂ"); type("콘보"); type("콘볼");
  input.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  expect(seen).toEqual(["콘", "콘보", "콘볼"]);
  expect(render).toHaveBeenCalledTimes(3);
  // 검색 칩 ×처럼 밖에서 값을 비운 뒤 같은 말을 다시 쳐도 반영된다.
  input.value = "";
  input.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  type("콘");
  input.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  expect(seen.at(-1)).toBe("콘");
  // 조합이 낱자 상태로 끝나면(지우기 등) 조합 끝 값으로 반영한다.
  input.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  type("콘ㅂ");
  input.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  expect(seen.at(-1)).toBe("콘ㅂ");
});

async function keywordInput() {
  const { view } = await renderLayoutCase({ route: "questions" });
  const questions = view.plugin.index.registered.map((question, i) => i === 0
    ? { ...question, coreKeywords: [{ target: "분산", label: "분산", raw: "[[분산]]" }] }
    : question);
  const modal = new ManagedQuestionModal(view.app, ["생명과학"], "", null, new Map(), async () => {}, questions);
  await modal.onOpen();
  const input = modal.contentEl.querySelector('input[aria-label="핵심 키워드"]');
  const list = modal.contentEl.querySelector(".mia-keyword-suggest");
  return { input, list };
}

it("한글 조합 중 자동완성 후보를 누르면, 조합 끝에 입력기가 뒤늦게 넣은 글자를 지우고 고른 값으로 되돌린다", async () => {
  const { input, list } = await keywordInput();
  input.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  input.value = "분";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  const option = [...list.querySelectorAll("button")].find(button => button.textContent === "분산");
  option.click();
  expect(input.value).toBe("분산, ");
  // 맥 입력기는 조합이 끝나며 남은 글자를 다시 넣는다.
  input.value = "분산, 분";
  input.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  expect(input.value).toBe("분산, ");
  expect(list.hidden).toBe(true);
});

it("후보를 누르지 않은 조합은 조합 끝 값을 그대로 둔다", async () => {
  const { input } = await keywordInput();
  input.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  input.value = "분산";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  input.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  expect(input.value).toBe("분산");
});

it("입력·선택칸에만 Obsidian 마우스 말풍선을 끄고, 바깥 상자에는 주지 않아 아이콘 버튼 말풍선은 남긴다", () => {
  const rules = [];
  postcss.parse(readFileSync(new URL("../styles.css", import.meta.url), "utf8")).walkDecls("--no-tooltip", decl => rules.push(decl.parent));
  // 입력·선택칸 규칙(다른 화면의 말풍선 규칙은 tooltip-suppression.test.js가 검사한다).
  const fieldRules = rules.filter(candidate => candidate.selector.includes("select, textarea"));
  expect(fieldRules).toHaveLength(1);
  const [rule] = fieldRules;
  expect(rule.nodes.find(node => node.prop === "--no-tooltip").value).toBe("true");
  // 상속되는 사용자 정의 속성이므로 마지막 대상이 칸 자체여야 한다.
  expect(rule.selector).toMatch(/:is\(select, textarea, input:not\(\[type="checkbox"\], \[type="radio"\], \[type="range"\]\)\)$/);
  for (const root of [".mia-view", ".mia-keyboard-settings", ".mia-study-management-settings", '[class*="mia-"]']) expect(rule.selector).toContain(root);
});
