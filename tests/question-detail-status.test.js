import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Rating } from "ts-fsrs";
import { QuestionDetailModal } from "../src/ui/question-detail-modal";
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

it("상태 변경 칸을 펼쳐 평가를 저장하면 상세 창이 닫힌다", async () => {
  const { view } = await renderLayoutCase();
  const [question] = view.plugin.index.registered;
  const rate = vi.fn(async () => {});
  const modal = new QuestionDetailModal(view.app, question, undefined, [], new Map(), { rate });
  await modal.onOpen();

  const panel = modal.contentEl.querySelector("details.mia-detail-status-panel");
  const rateButton = panel.querySelector(`button[data-action="rate-${Rating.Good}"]`);
  expect(panel.open).toBe(false);
  expect(panel.querySelector('button[data-action="reset"]').disabled).toBe(true);
  panel.querySelector("summary").click();
  expect(panel.open).toBe(true);
  expect(rate).not.toHaveBeenCalled();

  rateButton.click();
  expect(rate).toHaveBeenCalledExactlyOnceWith(Rating.Good);
  await vi.waitFor(() => expect(modal.containerEl.isConnected).toBe(false));
});
