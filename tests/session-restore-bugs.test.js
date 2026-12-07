import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installLayoutOptions } from "./fixtures/slim-layout-obsidian";
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => ({
  ...(await import("./fixtures/slim-layout-obsidian")).slimLayoutBoundary(),
  TFile: class {},
  TFolder: class {},
  normalizePath: path => path,
}));

let dom;

beforeEach(() => {
  dom = createLayoutDom();
  installLayoutOptions(dom);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("window", dom.window);
});

afterEach(() => {
  dom.window.close();
  vi.unstubAllGlobals();
});

it("작업 공간 복원으로 저장된 집중 시험을 다시 열면 집중 시험 설정을 유지한다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  await view.plugin.studyUi.saveResume({
    queue: ["related", "q"], seed: ["related", "q"], skipped: [], queueIndex: 0,
    answerVisible: false, sessionMode: "recall", focusedReview: true, updatedAt: new Date().toISOString(),
  });

  await view.setState({ route: "study", queue: ["related", "q"], queueIndex: 0, sessionMode: "recall" }, {});

  expect(view.focusedReview).toBe(true);
});

it("작업 공간 복원으로 연 일반 세션은 집중 시험이 되지 않는다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  await view.plugin.studyUi.saveResume({
    queue: ["related", "q"], seed: ["related", "q"], skipped: [], queueIndex: 0,
    answerVisible: false, sessionMode: "recall", updatedAt: new Date().toISOString(),
  });

  await view.setState({ route: "study", queue: ["related", "q"], queueIndex: 0, sessionMode: "recall" }, {});

  expect(view.focusedReview).toBe(false);
});

it("평가한 뒤 삭제된 문제를 건너뛰어 다음 미평가 문제에 도착하면 정답을 펼치지 않는다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  await view.setState({ route: "study", queue: ["q", "gone", "related"], queueIndex: 0, sessionMode: "recall" }, {});
  view.sessionAttempts.set(1, { id: "gone", grade: 3 });

  view.skipQuestion();

  expect(view.getState()).toMatchObject({ queueIndex: 2, answerVisible: false });
});

it("평가한 뒤 삭제된 문제를 건너뛰어 이미 평가한 문제에 도착하면 정답을 펼친다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  await view.setState({ route: "study", queue: ["q", "gone", "related"], queueIndex: 0, sessionMode: "recall" }, {});
  view.sessionAttempts.set(1, { id: "gone", grade: 3 });
  view.sessionAttempts.set(2, { id: "related", grade: 3 });

  view.skipQuestion();

  expect(view.getState()).toMatchObject({ queueIndex: 2, answerVisible: true });
});
