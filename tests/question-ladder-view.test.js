import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Notice: class {},
}));

let dom;
beforeEach(() => {
  dom = createLayoutDom();
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("window", dom.window);
});
afterEach(() => {
  dom.window.close();
  vi.unstubAllGlobals();
});

it("계산형 정답 뒤 기초 문제 버튼을 누르면 다음 순서에 들어가고 버튼이 잠긴다", async () => {
  const { view } = await renderLayoutCase({ related: false });
  const [question] = view.plugin.index.registered;
  question.questionType = "계산형";
  view.plugin.index.registered.push({ ...question, id: "basis", heading: "재료 보존의 정의는?", questionType: "정의형" });
  view.render();
  const button = view.contentEl.querySelector("button.mia-ladder-button");
  expect(button?.textContent).toBe("기초 정의·원리 먼저 짚기 (1문제)");
  button.click();
  expect(view.queue).toEqual(["q", "basis"]);
  const after = view.contentEl.querySelector("button.mia-ladder-button");
  expect(after?.textContent).toBe("기초 정의·원리 문제가 이미 학습에 포함됨");
  expect(after?.disabled).toBe(true);
});

it("정의형 문제에는 사다리 버튼이 없다", async () => {
  const { view } = await renderLayoutCase({ related: false });
  expect(view.contentEl.querySelector(".mia-ladder")).toBeNull();
});

it("키워드 카드의 빌드업 버튼은 단계가 2개 이상일 때만 있고, 누르면 단계순으로 시험한다", async () => {
  const { view } = await renderLayoutCase({ route: "keywords" });
  const root = view.contentEl;
  expect(root.querySelector("button.mia-keyword-buildup")).toBeNull();
  // "개념 1" 키워드에 연결된 문제: q, q-12, q-24, q-36
  const linked = view.plugin.index.registered.filter(item => item.coreKeywords[0].target === "개념 1");
  linked[0].questionType = "응용형";
  linked[1].questionType = "원리형";
  view.render();
  const buttons = [...root.querySelectorAll("button.mia-keyword-buildup")];
  expect(buttons.length).toBe(1);
  buttons[0].click();
  expect(view.getState().route).toBe("study");
  expect(view.queue).toEqual([linked[2].id, linked[3].id, linked[1].id, linked[0].id]);
});
