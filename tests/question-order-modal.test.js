import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  Plugin: class {}, TFile: class {}, normalizePath: path => path,
}));
import { createLayoutDom } from "./fixtures/study-layout-render";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";
import { QuestionOrderModal } from "../src/ui/question-order-modal";

let dom;
beforeEach(() => {
  dom = createLayoutDom(); installLayoutOptions(dom);
  vi.stubGlobal("document", dom.window.document); vi.stubGlobal("window", dom.window);
});
afterEach(() => { vi.unstubAllGlobals(); });

function open(submit = vi.fn(async () => {})) {
  const record = heading => ({ heading, filePath: "MIA/지리학/문제은행.md" });
  const units = [["Q1. 위도"], ["Q2. 경도", "Q2-1. ↳ 자오선"], ["Q4. 축척"], ["Q5. 극점"]].map(headings => ({ records: headings.map(record) }));
  const modal = new QuestionOrderModal({}, units, 3, submit);
  modal.close = vi.fn();
  modal.onOpen();
  const button = text => [...modal.contentEl.querySelectorAll("button")].find(item => item.textContent === text);
  const rows = () => [...modal.contentEl.querySelectorAll(".mia-order-row")].map(row => row.textContent);
  return { modal, submit, button, rows, row: title => [...modal.contentEl.querySelectorAll(".mia-order-row")].find(item => item.textContent.includes(title)) };
}

it("누른 카드 자리로 옮기며 새 번호를 미리 보여 주고, 저장할 때만 그 자리를 보낸다", async () => {
  const ui = open();
  expect(ui.rows()).toEqual(["Q1위도", "Q2경도꼬리 1개", "Q4축척", "Q5극점"]);
  expect(ui.button("이 순서로 저장").disabled).toBe(true);
  ui.row("경도").click();
  expect(ui.rows()).toEqual(["Q1위도", "Q2극점", "Q4경도꼬리 1개", "Q5축척"]);
  expect(ui.modal.contentEl.textContent).toContain("4장 중 2번째 · 번호가 바뀌는 카드 4장");
  ui.button("위로").click();
  expect(ui.button("맨 위로").disabled).toBe(true);
  ui.button("아래로").click();
  expect(ui.submit).not.toHaveBeenCalled();
  ui.button("이 순서로 저장").click();
  await vi.waitFor(() => expect(ui.modal.close).toHaveBeenCalledOnce());
  expect(ui.submit).toHaveBeenCalledExactlyOnceWith(1);
});

it("저장에 실패하면 창을 닫지 않고 이유를 보여 준다", async () => {
  const ui = open(vi.fn(async () => { throw new Error("쓰기 권한이 없습니다"); }));
  ui.button("맨 위로").click();
  ui.button("이 순서로 저장").click();
  await vi.waitFor(() => expect(ui.modal.contentEl.textContent).toContain("순서를 저장하지 못했습니다: 쓰기 권한이 없습니다"));
  expect(ui.modal.close).not.toHaveBeenCalled();
  expect(ui.button("이 순서로 저장").disabled).toBe(false);
});
