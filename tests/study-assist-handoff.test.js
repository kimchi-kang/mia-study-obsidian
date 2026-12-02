import { afterEach, describe, expect, it, vi } from "vitest";
import { StudyUiStore } from "../src/services/study-ui-store";
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => {
  const { obsidianLayoutBoundary } = await import("./fixtures/study-layout-obsidian");
  return obsidianLayoutBoundary();
});

afterEach(() => vi.unstubAllGlobals());

describe("학습 보조 기능 연동", () => {
  it("기존 기기 설정을 읽고 블라인드 모드와 언급 체크 설정을 기기별로 저장한다", () => {
    const local = new Map([["mia-study:interview:device-a", { autoRecord: false }]]);
    const save = vi.fn();
    const app = {
      loadLocalStorage: key => local.get(key),
      saveLocalStorage: (key, value) => local.set(key, value),
      vault: { adapter: { write: save } },
    };
    const first = new StudyUiStore(app, "ui.json", { localStatePath: "device-a" });
    expect(first.interviewPreferences).toMatchObject({ autoRecord: false });
    expect(first.interviewPreferences.blindMode).toBeUndefined();
    first.saveInterviewPreferences({ ...first.interviewPreferences, blindMode: true });
    first.updateFeatures({ interviewKeywordCheck: false });

    const reloaded = new StudyUiStore(app, "ui.json", { localStatePath: "device-a" });
    expect(reloaded.interviewPreferences).toMatchObject({ autoRecord: false, blindMode: true });
    expect(reloaded.features.interviewKeywordCheck).toBe(false);
    const other = new StudyUiStore(app, "ui.json", { localStatePath: "device-b" });
    expect(other.interviewPreferences.blindMode).toBeUndefined();
    expect(other.features.interviewKeywordCheck).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("키워드 카드에서 문제 탭으로 이동하면 연결된 문제만 표시한다", async () => {
    const dom = createLayoutDom();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    const { view, root } = await renderLayoutCase({ route: "keywords" });
    try {
      const button = root.querySelector('button[aria-label="개념 12 연결 문제를 문제 탭에서 모아보기"]');
      expect(button.previousElementSibling.tagName).toBe("SUMMARY");
      button.click();
      expect(root.querySelector('input[aria-label="키워드 필터"]').value).toBe("개념 12");
      const ids = [...root.querySelectorAll(".mia-row")].map(row => row.dataset.questionId);
      expect(ids.sort()).toEqual(["q-11", "q-23", "q-35", "q-47"]);
    } finally {
      await view.onClose();
      dom.window.close();
    }
  });
});
