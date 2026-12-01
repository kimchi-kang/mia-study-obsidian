import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";
import { ManagedQuestionModal } from "../src/ui/manage-modals";

let dom;
beforeEach(() => {
  dom = createLayoutDom(); installLayoutOptions(dom);
  vi.stubGlobal("document", dom.window.document); vi.stubGlobal("window", dom.window);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("별칭·경로 키워드는 같은 노트를 가리키는 원래 링크 표기로 추천하고, 후보로 Tab 이동해도 목록이 닫히지 않는다", async () => {
  const { view } = await renderLayoutCase({ route: "questions" });
  const questions = view.plugin.index.registered.map((question, i) => i === 0
    ? { ...question, coreKeywords: [{ target: "이론/정규분포", label: "정규분포", raw: "[[이론/정규분포|정규분포]]" }, { target: "분산", label: "분산", raw: "[[분산]]" }] }
    : question);
  const modal = new ManagedQuestionModal(view.app, ["생명과학"], "", null, new Map(), async () => {}, questions);
  await modal.onOpen();
  const input = modal.contentEl.querySelector('input[aria-label="핵심 키워드"]');
  input.value = "분";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  const list = modal.contentEl.querySelector(".mia-keyword-suggest");
  const texts = [...list.querySelectorAll("button")].map(button => button.textContent);
  expect(texts).toEqual(["분산", "[[이론/정규분포|정규분포]]"]);
  const option = list.querySelector("button");
  input.dispatchEvent(new dom.window.FocusEvent("blur", { relatedTarget: option }));
  expect(list.hidden).toBe(false);
  option.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true, relatedTarget: modal.contentEl }));
  expect(list.hidden).toBe(true);
});
