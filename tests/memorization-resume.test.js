import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { MemorizationMarkStore } from "../src/services/memorization-mark-store";
import { StudyUiStore } from "../src/services/study-ui-store";
import { ModalOpenGuard } from "../src/ui/modal-open-guard";
import { MiaStudyView } from "../src/ui/study-view";
import { createLayoutDom } from "./fixtures/study-layout-render";

const notices = vi.hoisted(() => []);

vi.mock("obsidian", async () => {
  const { obsidianLayoutBoundary } = await import("./fixtures/study-layout-obsidian");
  const boundary = obsidianLayoutBoundary();
  return {
    ...boundary,
    Platform: { isMobile: true, isPhone: true },
    Notice: class { constructor(message) { notices.push(message); } },
    // 실제 Obsidian 창처럼 문서에 붙였다가 닫으면 떼어 낸다.
    Modal: class {
      constructor(app) {
        this.app = app;
        this.modalEl = document.createElement("div");
        this.titleEl = this.modalEl.createDiv({ cls: "modal-title" });
        this.contentEl = this.modalEl.createDiv();
      }
      setTitle(text) { this.titleEl.textContent = text; return this; }
      open() { document.body.append(this.modalEl); this.onOpen?.(); }
      close() { this.modalEl.remove(); this.onClose?.(); }
    },
    Component: class extends boundary.Component {
      cleanups = new Set();
      register(cleanup) { this.cleanups.add(cleanup); }
      addChild(child) { this.register(() => child.unload()); return child; }
      removeChild(child) { child.unload(); }
      unload() { for (const cleanup of this.cleanups) cleanup(); this.cleanups.clear(); }
    },
  };
});

let dom;
let view;

beforeEach(() => {
  notices.length = 0;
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

const questions = [
  { id: "delta", heading: "삼각주", subject: "지리학" },
  { id: "dune", heading: "모래 언덕", subject: "지리학" },
  { id: "fjord", heading: "피오르", subject: "지리학" },
  { id: "median", heading: "중앙값", subject: "통계" },
].map(question => ({
  ...question, questionMarkdown: question.heading, answerMarkdown: "정의",
  questionType: "정의형", filePath: "문제은행.md", coreKeywords: [], subKeywords: [], followUpIds: [],
}));

function device(files) {
  const local = new Map();
  const adapter = {
    exists: async path => files.has(path),
    read: async path => files.get(path),
    write: async (path, text) => { files.set(path, text); },
  };
  return {
    workspace: { requestSaveLayout() {} },
    loadLocalStorage: key => local.get(key),
    saveLocalStorage: (key, value) => { local.set(key, value); },
    vault: { adapter },
  };
}

async function setup({ memorizationSlot = true } = {}) {
  const files = new Map();
  const app = device(files);
  const marks = new MemorizationMarkStore(app, "marks.json", app.vault.adapter);
  await marks.load();
  const studyUi = new StudyUiStore(app, "ui-state.json");
  studyUi.updateAppearance({ memorizationOrder: "sequential" });
  const memorizationResume = memorizationSlot ? new StudyUiStore(app, "memorization-resume.json") : undefined;
  const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });
  const reviews = {};
  const plugin = {
    manifest: { version: "1.0.0" },
    studyUi, memorizationResume, fsrs, memorizationMarks: marks,
    modalOpenGuard: new ModalOpenGuard(),
    synchronizeStudyData: async () => {},
    openQuestionDetail: vi.fn().mockResolvedValue(undefined),
    questionDetailSource: async question => ({ question, review: undefined, recommendations: [], meanings: new Map(), actions: { study() {}, edit() {}, connections() {}, remove() {} } }),
    listSubjects: () => [],
    index: { diagnostics: [], candidates: [], isReady: true, registered: questions, questionById: id => questions.find(q => q.id === id) },
    store: {
      settings: structuredClone(DEFAULT_SETTINGS), reviews, conflicts: {}, hasPendingRecovery: false,
      getReview: id => reviews[id], getReviewVersion: id => reviews[id] ? JSON.stringify(reviews[id]) : null,
    },
  };
  app.workspace.rootSplit = {};
  const leaf = { app, getRoot: () => app.workspace.rootSplit, setViewState: async ({ state }) => view.setState(state, {}) };
  view = new MiaStudyView(leaf, plugin);
  document.body.append(view.contentEl);
  await view.setState({ route: "questions" }, {});
  const root = view.contentEl;
  const buttons = () => Array.from(document.querySelectorAll("button"));
  const findButton = text => buttons().find(button => button.textContent === text);
  const findStarting = text => buttons().find(button => button.textContent.startsWith(text));
  const exit = () => root.querySelector(".mia-focus-exit").click();
  const settle = () => vi.waitFor(async () => { await studyUi.load(); await memorizationResume?.load(); });
  return { app, files, root, plugin, studyUi, memorizationResume, findButton, findStarting, exit, settle };
}

it("암기 위치는 전용 칸에 저장되고 시험 이어하기를 덮어쓰지 않는다", async () => {
  const { studyUi, memorizationResume, findButton } = await setup();
  view.startReview(["delta", "dune"], "recall");
  const recall = studyUi.resume;
  expect(recall).toMatchObject({ sessionMode: "recall", queue: ["delta", "dune"] });
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  expect(memorizationResume.resume).toMatchObject({ sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(studyUi.resume).toEqual(recall);
});

it("암기 중 학습 나가기는 저장 여부를 묻고, 취소하면 그대로 남는다", async () => {
  const { findButton, exit } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  exit();
  expect(findButton("저장 후 나가기")).toBeDefined();
  expect(findButton("그냥 나가기")).toBeDefined();
  findButton("취소").click();
  expect(findButton("저장 후 나가기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 1 });
});

it("저장 후 나가기 → 대시보드의 저장된 암기에서 같은 위치로 이어 본다", async () => {
  const { root, memorizationResume, findButton, exit } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("저장 후 나가기").click();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
  expect(memorizationResume.resume).toMatchObject({ queueIndex: 1 });
  await vi.waitFor(() => expect(root.querySelector(".mia-memorization-resume-card")?.textContent).toContain("2 / 3"));
  findButton("이어서 암기").click();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 1 }));
});

it("다른 기기에서도 저장된 암기 위치를 읽는다", async () => {
  const { files, findButton, exit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  exit();
  findButton("저장 후 나가기").click();
  await settle();
  const other = new StudyUiStore(device(files), "memorization-resume.json");
  await other.load();
  expect(other.resume).toMatchObject({ sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 2 });
});

it("그냥 나가기는 이번 진행을 버리고 시작 전 저장 위치로 되돌린다", async () => {
  const { memorizationResume, findButton, exit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("저장 후 나가기").click();
  view.startReview(["median", "delta"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
  await settle();
  expect(memorizationResume.resume).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(notices).toEqual([]);
});

it("저장된 위치가 없을 때 그냥 나가기는 암기 칸을 비운다", async () => {
  const { root, memorizationResume, findButton, exit, settle } = await setup();
  view.startReview(["delta", "dune"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  await settle();
  expect(memorizationResume.resume).toBeNull();
  expect(root.querySelector(".mia-memorization-resume-card")).toBeNull();
});

it("검색 결과 암기는 저장 위치가 있으면 처음부터·저장된 곳부터를 고른다", async () => {
  const { root, findButton, findStarting, exit } = await setup();
  view.startReview(["delta", "dune", "fjord", "median"], "browse");
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  exit();
  findButton("저장 후 나가기").click();
  view.showQuestions("all");
  findButton("검색 결과 암기").click();
  expect(document.body.textContent).not.toContain("다른 문제 묶음");
  findStarting("저장된 곳부터 암기 (3/4)").click();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 2 }));

  exit();
  findButton("저장 후 나가기").click();
  view.showQuestions("all");
  const subject = root.querySelector('[aria-label="과목 필터"]');
  subject.value = "지리학";
  subject.dispatchEvent(new window.Event("change"));
  findButton("검색 결과 암기").click();
  expect(document.body.textContent).toContain("다른 문제 묶음");
  findButton("처음부터 암기").click();
  const state = view.getState();
  expect(state).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 0 });
  expect([...state.queue].sort()).toEqual(["delta", "dune", "fjord"]);
});

it("저장된 암기가 없으면 검색 결과 암기를 바로 시작한다", async () => {
  const { findButton } = await setup();
  findButton("검색 결과 암기").click();
  expect(findButton("처음부터 암기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 0 });
});

it("시험(일반복습)과 끝까지 본 암기는 묻지 않고 나간다", async () => {
  const { findButton, exit } = await setup();
  view.startReview(["delta"], "recall");
  exit();
  expect(findButton("저장 후 나가기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
  view.startReview(["delta"], "browse");
  findButton("다음 문제 →").click();
  exit();
  expect(findButton("저장 후 나가기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
});

it("암기 전용 칸이 없으면 예전처럼 바로 나간다", async () => {
  const { findButton, exit } = await setup({ memorizationSlot: false });
  view.startReview(["delta", "dune"], "browse");
  exit();
  expect(findButton("저장 후 나가기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
});
