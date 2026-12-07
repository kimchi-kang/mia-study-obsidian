import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";
import { ManagedQuestionModal } from "../src/ui/manage-modals";
import { QuestionMetadataModal } from "../src/ui/metadata-modal";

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

it("문제 등록 창의 핵심·보조 키워드 칸도 같은 후보를 추천하고, 다른 칸에 이미 넣은 키워드는 빼며, 고르면 저장 값에 반영된다", async () => {
  const { view } = await renderLayoutCase({ route: "questions" });
  const [question, ...rest] = view.plugin.index.registered;
  const questions = [{ ...question, coreKeywords: [{ target: "분산", label: "분산", raw: "[[분산]]" }], subKeywords: [] }, ...rest];
  const notes = [{ name: "분포", target: "분포" }];
  const save = vi.fn().mockResolvedValue(undefined);
  const editing = { ...question, coreKeywords: [{ target: "분포", label: "분포", raw: "분포" }], subKeywords: [] };
  const modal = new QuestionMetadataModal(view.app, editing, "", save, () => undefined, questions, notes);
  modal.onOpen();
  const sub = modal.contentEl.querySelector('input[aria-label="보조 키워드"]');
  sub.value = "분";
  sub.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  const list = sub.parentElement.querySelector(".mia-keyword-suggest") ?? modal.contentEl.querySelectorAll(".mia-keyword-suggest")[1];
  const texts = [...list.querySelectorAll("button")].map(button => button.textContent);
  expect(texts).toContain("분산");
  expect(texts).not.toContain("분포");
  list.querySelector("button").click();
  expect(sub.value).toBe("분산, ");
  expect(list.hidden).toBe(true);
  const saveButton = [...modal.contentEl.querySelectorAll("button")].find(button => button.textContent === "저장");
  saveButton.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0].subKeywords.map(keyword => keyword.target)).toEqual(["분산"]);
});
