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

it("초안을 적고 정답을 열면 키워드 대조가 나오고, 다시 그려도 초안이 남는다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  const root = view.contentEl;
  const draft = root.querySelector("details.mia-recall-draft");
  expect(draft?.open).toBe(false);
  const input = draft.querySelector("textarea");
  input.value = "재료 보존이 핵심";
  input.dispatchEvent(new dom.window.Event("input"));
  view.render();
  expect(root.querySelector("textarea.mia-recall-draft-input").value).toBe("재료 보존이 핵심");

  const reveal = root.querySelector("textarea.mia-recall-draft-input");
  reveal.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  expect(view.getState().answerVisible).toBe(true);
  const coverage = root.querySelector(".mia-recall-coverage");
  expect(coverage?.textContent).toContain("핵심 키워드 1/1 포함");
  expect(coverage?.querySelector(".mia-recall-hit")?.textContent).toBe("✓ 재료 보존");
  expect(root.querySelector("details.mia-recall-draft")).toBeNull();
});

it("초안을 비워 두면 대조 칸을 만들지 않는다", async () => {
  const { view } = await renderLayoutCase({ revealed: true });
  expect(view.contentEl.querySelector(".mia-recall-coverage")).toBeNull();
});
