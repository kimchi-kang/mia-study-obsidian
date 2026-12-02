import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { MemorizationMarkStore } from "../src/services/memorization-mark-store";
import { StudyUiStore } from "../src/services/study-ui-store";
import { MiaStudyView } from "../src/ui/study-view";
import { createLayoutDom } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => {
  const { obsidianLayoutBoundary } = await import("./fixtures/study-layout-obsidian");
  const boundary = obsidianLayoutBoundary();
  return {
    ...boundary,
    Platform: { isMobile: true, isPhone: true },
    Component: class extends boundary.Component {
      cleanups = new Set();
      register(cleanup) { this.cleanups.add(cleanup); }
      addChild(child) { this.register(() => child.unload()); return child; }
      removeChild(child) { child.unload(); }
      unload() { for (const cleanup of this.cleanups) cleanup(); this.cleanups.clear(); }
    },
  };
});

const action = 'button[data-action="memorization-mark"]';
let dom;
let view;

beforeEach(() => {
  Platform.isPhone = true;
  dom = createLayoutDom();
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
});

afterEach(async () => {
  await view?.onClose();
  view = undefined;
  dom.window.close();
  vi.unstubAllGlobals();
});

async function setup(marked = []) {
  const questions = [
    { id: "delta", heading: "삼각주", subject: "지리학" },
    { id: "dune", heading: "모래 언덕", subject: "지리학" },
    { id: "median", heading: "중앙값", subject: "통계" },
  ].map(question => ({
    ...question, questionMarkdown: question.heading, answerMarkdown: "정의",
    questionType: "정의형", filePath: "문제은행.md", coreKeywords: [], subKeywords: [], followUpIds: [],
  }));
  const files = new Map();
  const local = new Map();
  const app = {
    workspace: { requestSaveLayout() {} },
    loadLocalStorage: key => local.get(key),
    saveLocalStorage: (key, value) => { local.set(key, value); },
  };
  const adapter = {
    exists: async path => files.has(path),
    read: async path => files.get(path),
    write: async (path, text) => { files.set(path, text); },
  };
  app.vault = { adapter };
  const marks = new MemorizationMarkStore(app, "marks.json", adapter);
  await marks.load();
  for (const id of marked) await marks.setMarked(id, true);
  const studyUi = new StudyUiStore(app, "ui-state.json");
  studyUi.updateAppearance({ memorizationOrder: "sequential" });
  const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });
  const reviews = { dune: fsrs.rate(undefined, 3, new Date("2026-10-15T00:00:00Z"), "dune") };
  const plugin = {
    manifest: { version: "1.0.0" },
    studyUi, fsrs, memorizationMarks: marks,
    openQuestionDetail: vi.fn().mockResolvedValue(undefined),
    questionDetailSource: async question => ({
      question, review: reviews[question.id], recommendations: [], meanings: new Map(),
      actions: {
        study() {}, edit() {}, connections() {}, remove() {},
        isMarked: () => marks.isMarked(question.id),
        toggleMark: () => marks.setMarked(question.id, !marks.isMarked(question.id)),
        subscribeMark: listener => marks.subscribe(listener),
      },
    }),
    listSubjects: () => [],
    index: { diagnostics: [], candidates: [], isReady: true, registered: questions, questionById: id => questions.find(q => q.id === id) },
    store: { settings: structuredClone(DEFAULT_SETTINGS), reviews, getReview: id => reviews[id], getReviewVersion: id => reviews[id] ? JSON.stringify(reviews[id]) : null },
  };
  const leaf = { app, setViewState: async ({ state }) => view.setState(state, {}) };
  view = new MiaStudyView(leaf, plugin);
  document.body.append(view.contentEl);
  await view.setState({ route: "questions" }, {});
  const root = view.contentEl;
  const findButton = text => Array.from(root.querySelectorAll("button")).find(button => button.textContent === text);
  return { root, marks, plugin, findButton, reviews };
}

it("문제 행의 표시 버튼으로 표시만 바꾸고 상세를 열지 않는다", async () => {
  const { root, marks, plugin, findButton } = await setup();
  const button = root.querySelector('[data-question-id="delta"] .mia-row-mark');
  expect(button.getAttribute("aria-pressed")).toBe("false");
  button.click();
  expect(marks.isMarked("delta")).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(findButton("표시함 1")).toBeDefined();
  expect(plugin.openQuestionDetail).not.toHaveBeenCalled();
  button.closest(".mia-row").click();
  expect(plugin.openQuestionDetail).toHaveBeenCalledOnce();
});

it("현재 필터 결과의 표시분만 목록 순서로 암기하고 복습 기록을 유지한다", async () => {
  const { root, findButton, reviews } = await setup(["delta", "dune", "median"]);
  const before = structuredClone(reviews);
  const subject = root.querySelector('[aria-label="과목 필터"]');
  subject.value = "지리학";
  subject.dispatchEvent(new window.Event("change"));
  const order = Array.from(root.querySelectorAll(".mia-list .mia-row"), row => row.dataset.questionId);
  expect(findButton("표시함 2")).toBeDefined();
  findButton("표시한 문제 암기 (2)").click();
  expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queue: order });
  expect(reviews).toEqual(before);
});

it("암기 카드에서 표시를 해제해도 현재 대기열과 읽는 순번이 유지된다", async () => {
  const { root, marks, findButton } = await setup(["dune"]);
  view.startReview(["delta", "dune", "median"], "browse");
  findButton("다음 문제 →").click();
  const button = root.querySelector(action);
  expect(button.textContent).toBe("표시됨 ✓");
  button.click();
  expect(marks.isMarked("dune")).toBe(false);
  expect(button.textContent).toBe("암기 표시");
  expect(view.getState()).toMatchObject({ queue: ["delta", "dune", "median"], queueIndex: 1 });
  view.startReview(["delta"], "recall");
  expect(root.querySelector(action)).toBeNull();
});

it("완료 화면에서 현재 표시가 남은 세션 문제만 다시 암기한다", async () => {
  const { root, marks, findButton } = await setup(["delta", "dune", "median"]);
  view.startReview(["dune", "delta"], "browse");
  root.querySelector(action).click();
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  expect(root.textContent).toContain("끝까지 봤습니다");
  const restart = findButton("표시한 문제만 다시 암기 (남은 1개)");
  expect(restart.parentElement.firstElementChild).toBe(restart);
  expect(restart.classList.contains("mod-cta")).toBe(true);
  expect(findButton("처음부터 다시").classList.contains("mod-cta")).toBe(false);
  restart.click();
  expect(view.getState()).toMatchObject({ queue: ["delta"], queueIndex: 0, sessionMode: "browse" });
  findButton("다음 문제 →").click();
  await marks.clear(["delta"]);
  expect(findButton("처음부터 다시").classList.contains("mod-cta")).toBe(true);
  expect(root.querySelector(".mia-marked-restart")).toBeNull();
});

it("표시함 필터에서 범위의 표시를 해제하고 필터 전체 해제로 목록을 되돌린다", async () => {
  const { root, marks, findButton } = await setup(["delta", "median"]);
  const subject = root.querySelector('[aria-label="과목 필터"]');
  subject.value = "지리학";
  subject.dispatchEvent(new window.Event("change"));
  findButton("표시함 1").click();
  expect(root.querySelectorAll(".mia-list .mia-row")).toHaveLength(1);
  expect(root.querySelector(".mia-list .mia-row").dataset.questionId).toBe("delta");
  expect(findButton("표시함만 ×")).toBeDefined();
  findButton("표시 해제").click();
  expect(root.querySelectorAll(".mia-list .mia-row")).toHaveLength(0);
  expect(findButton("표시 해제").hidden).toBe(true);
  expect(marks.isMarked("median")).toBe(true);
  findButton("필터 전체 해제").click();
  expect(root.querySelectorAll(".mia-list .mia-row")).toHaveLength(3);
  expect(findButton("표시함 1").getAttribute("aria-pressed")).toBe("false");
});

it("넓은 화면의 목록과 상세 표시 상태를 함께 갱신하고 뷰를 닫으면 구독을 해제한다", async () => {
  Platform.isPhone = false;
  const { root, marks } = await setup();
  const row = root.querySelector('[data-question-id="delta"]');
  row.click();
  const detail = await vi.waitFor(() => {
    const button = root.querySelector(`.mia-detail-panel ${action}`);
    expect(button).not.toBeNull();
    return button;
  });
  const rowMark = row.querySelector(".mia-row-mark");
  detail.click();
  expect(detail.textContent).toBe("암기 표시됨 ✓");
  expect(rowMark.textContent).toBe("★");
  await marks.clear(["delta"]);
  expect(detail.textContent).toBe("암기 표시");
  expect(rowMark.textContent).toBe("☆");
  await view.onClose();
  await marks.setMarked("delta", true);
  expect(detail.textContent).toBe("암기 표시");
  expect(rowMark.textContent).toBe("☆");
});
