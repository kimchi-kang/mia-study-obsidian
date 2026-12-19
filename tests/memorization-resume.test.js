import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { MemorizationMarkStore } from "../src/services/memorization-mark-store";
import { StudyUiStore } from "../src/services/study-ui-store";
import { MemorizationResumeSlots, memorizationSlotId } from "../src/services/memorization-resume-slots";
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
  // 테스트 중 문제은행에 추가한 카드를 되돌린다.
  for (let index = questions.length - 1; index >= 0; index -= 1) if (addedIds.has(questions[index].id)) questions.splice(index, 1);
  addedIds.clear();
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

const addedIds = new Set();
/** 문제은행 파일에서 `afterId` 카드 바로 뒤에 새 카드를 추가한 것처럼 색인에 넣는다. */
function addQuestion(id, heading, afterId) {
  const at = questions.findIndex(question => question.id === afterId) + 1;
  questions.splice(at, 0, { ...questions[0], id, heading, questionMarkdown: heading });
  addedIds.add(id);
}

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
  const slotPath = id => id ? `memorization-resume-${id}.json` : "memorization-resume.json";
  const memorizationResumes = memorizationSlot ? new MemorizationResumeSlots(id => new StudyUiStore(app, slotPath(id))) : undefined;
  const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });
  const reviews = {};
  const plugin = {
    manifest: { version: "1.0.0" },
    studyUi, memorizationResumes, fsrs, memorizationMarks: marks,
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
  const settle = () => vi.waitFor(async () => { await studyUi.load(); await memorizationResumes?.load(["지리학", "통계"]); });
  const slot = subject => memorizationResumes.resume(subject);
  const saveAndExit = () => { exit(); findButton("저장 후 나가기").click(); };
  return { app, files, root, plugin, studyUi, memorizationResumes, slot, slotPath, findButton, findStarting, exit, saveAndExit, settle };
}

it("한 과목 암기는 그 과목 칸에 저장되고 시험 이어하기를 덮어쓰지 않는다", async () => {
  const { studyUi, slot, findButton } = await setup();
  view.startReview(["delta", "dune"], "recall");
  const recall = studyUi.resume;
  expect(recall).toMatchObject({ sessionMode: "recall", queue: ["delta", "dune"] });
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  expect(slot("지리학")).toMatchObject({ sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(slot(null)).toBeNull();
  expect(studyUi.resume).toEqual(recall);
});

it("과목마다 따로 저장하고, 여러 과목이 섞인 암기는 여러 과목 칸에 둔다", async () => {
  const { slot, findButton, saveAndExit } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  view.startReview(["median"], "browse");
  saveAndExit();
  view.startReview(["median", "delta", "dune"], "browse");
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  saveAndExit();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(slot("통계")).toMatchObject({ queue: ["median"], queueIndex: 0 });
  expect(slot(null)).toMatchObject({ queueIndex: 2 });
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

it("대시보드 과목 카드에 저장 위치가 보이고, 과목 암기에서 저장된 곳부터 이어 본다", async () => {
  const { root, findButton, findStarting, saveAndExit } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
  const card = () => [...root.querySelectorAll(".mia-subject-card")].find(element => element.textContent.includes("지리학"));
  await vi.waitFor(() => expect(card()?.querySelector(".mia-memorization-chip")?.textContent).toBe("암기 저장 2/3"));
  expect(root.querySelector(".mia-memorization-resume-card")).toBeNull();
  [...card().querySelectorAll("button")].find(button => button.textContent === "암기").click();
  expect(document.body.textContent).not.toContain("다른 묶음");
  findStarting("저장된 곳부터 암기 (2/3)").click();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 1 }));
});

it("여러 과목 암기는 대시보드의 저장된 암기 카드에서 이어 본다", async () => {
  const { root, findButton, saveAndExit } = await setup();
  view.startReview(["delta", "median"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  await vi.waitFor(() => expect(root.querySelector(".mia-memorization-resume-card")?.textContent).toContain("여러 과목"));
  findButton("이어서 암기").click();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queue: ["delta", "median"], queueIndex: 1 }));
});

it("다른 기기에서도 과목별 암기 위치를 읽는다", async () => {
  const { files, slotPath, findButton, saveAndExit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  saveAndExit();
  await settle();
  const other = new StudyUiStore(device(files), slotPath(memorizationSlotId("지리학")));
  await other.load();
  expect(other.resume).toMatchObject({ sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 2 });
});

it("그냥 나가기는 이번 진행을 버리고 그 과목의 시작 전 저장 위치로 되돌린다", async () => {
  const { slot, findButton, exit, saveAndExit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  view.startReview(["fjord", "delta"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(notices).toEqual([]);
});

it("저장된 위치가 없을 때 그냥 나가기는 그 과목 칸을 비운다", async () => {
  const { root, slot, findButton, exit, settle } = await setup();
  view.startReview(["delta", "dune"], "browse");
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  await settle();
  expect(slot("지리학")).toBeNull();
  expect(root.querySelector(".mia-memorization-chip")).toBeNull();
});

it("검색 결과 암기는 같은 과목 칸에 저장 위치가 있으면 처음부터·저장된 곳부터를 고른다", async () => {
  const { root, findButton, findStarting, saveAndExit } = await setup();
  view.startReview(["delta", "dune"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  view.showQuestions("all");
  const subject = root.querySelector('[aria-label="과목 필터"]');
  subject.value = "지리학";
  subject.dispatchEvent(new window.Event("change"));
  findButton("검색 결과 암기").click();
  expect(document.body.textContent).toContain("다른 묶음");
  expect(findStarting("저장된 곳부터 암기 (2/2)")).toBeDefined();
  findButton("처음부터 암기").click();
  const state = view.getState();
  expect(state).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 0 });
  expect([...state.queue].sort()).toEqual(["delta", "dune", "fjord"]);

  saveAndExit();
  view.showQuestions("all");
  root.querySelector('[aria-label="과목 필터"]').value = "통계";
  root.querySelector('[aria-label="과목 필터"]').dispatchEvent(new window.Event("change"));
  findButton("검색 결과 암기").click();
  expect(findButton("처음부터 암기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "study", queue: ["median"], queueIndex: 0 });
});

it("저장된 암기가 없으면 검색 결과 암기를 바로 시작한다", async () => {
  const { findButton } = await setup();
  findButton("검색 결과 암기").click();
  expect(findButton("처음부터 암기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queueIndex: 0 });
});

it("1.12.7의 단일 암기 칸에 남은 한 과목 암기는 그 과목 칸으로 옮긴다", async () => {
  const { memorizationResumes, slot, settle } = await setup();
  await memorizationResumes.store(null).saveResume({
    queue: ["delta", "dune"], seed: ["delta", "dune"], skipped: [], queueIndex: 1, answerVisible: true,
    sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z",
  });
  view.showDashboard();
  await vi.waitFor(() => expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune"], queueIndex: 1 }));
  await settle();
  expect(slot(null)).toBeNull();
});

it("앱을 다시 켜 색인보다 먼저 복원된 암기도 그 과목 칸 기준으로 그냥 나가기를 되돌린다", async () => {
  const { plugin, memorizationResumes, slot, findButton, exit, settle } = await setup();
  const resume = (queue, queueIndex) => ({ queue, seed: queue, skipped: [], queueIndex, answerVisible: true, sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z" });
  await memorizationResumes.store("지리학").saveResume(resume(["delta", "dune", "fjord"], 1));
  await memorizationResumes.store(null).saveResume(resume(["delta", "median"], 1));
  const ready = plugin.index;
  plugin.index = { ...ready, isReady: false, registered: [], questionById: () => undefined };
  await view.setState({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 1, answerVisible: true }, {});
  plugin.index = ready;
  view.render();
  view.loadNewMemorizationSlots();
  await vi.waitFor(() => expect(view.memorizationBefore).toMatchObject({ queueIndex: 1 }));
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(slot(null)).toMatchObject({ queue: ["delta", "median"] });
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

it("암기 칸이 없으면 예전처럼 바로 나간다", async () => {
  const { findButton, exit } = await setup({ memorizationSlot: false });
  view.startReview(["delta", "dune"], "browse");
  exit();
  expect(findButton("저장 후 나가기")).toBeUndefined();
  expect(view.getState()).toMatchObject({ route: "dashboard" });
});

it("과목 전체 암기를 저장한 뒤 생긴 카드는 저장된 곳부터 이어 볼 때 순서에 맞춰 끼워 넣는다", async () => {
  const { root, slot, findButton, findStarting, saveAndExit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  saveAndExit();
  await settle();
  expect(slot("지리학")).toMatchObject({ wholeSubject: "지리학", queueIndex: 1 });
  addQuestion("glacier", "빙하", "dune");
  const card = () => [...root.querySelectorAll(".mia-subject-card")].find(element => element.textContent.includes("지리학"));
  await vi.waitFor(() => expect(card()?.querySelector(".mia-memorization-chip")).not.toBeNull());
  [...card().querySelectorAll("button")].find(button => button.textContent === "암기").click();
  expect(document.body.textContent).not.toContain("다른 묶음");
  expect(document.body.textContent).toContain("새로 생긴 카드 1장");
  findStarting("저장된 곳부터 암기 (2/3)").click();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queue: ["delta", "dune", "glacier", "fjord"], queueIndex: 1 }));
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "glacier", "fjord"], seed: ["delta", "dune", "fjord", "glacier"], queueIndex: 1, wholeSubject: "지리학" });
});

it("이미 지나간 자리에 생긴 카드는 지금 카드 바로 다음에 보여 준다", async () => {
  const { memorizationResumes, findButton, settle } = await setup();
  await memorizationResumes.store("지리학").saveResume({
    queue: ["delta", "dune", "fjord"], seed: ["delta", "dune", "fjord"], skipped: [], queueIndex: 2, answerVisible: true,
    sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z", wholeSubject: "지리학",
  });
  addQuestion("estuary", "하구", "delta");
  await view.resumeMemorization("지리학");
  expect(view.getState()).toMatchObject({ route: "study", queue: ["delta", "dune", "fjord", "estuary"], queueIndex: 2 });
  findButton("다음 문제 →").click();
  expect(view.getState()).toMatchObject({ queueIndex: 3 });
  await settle();
});

it("암기 세션을 연 채로 카드를 추가하면 열린 세션에도 바로 반영한다", async () => {
  const { slot, findButton, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  addQuestion("glacier", "빙하", "dune");
  view.applyNewSubjectCards();
  expect(view.getState()).toMatchObject({ queue: ["delta", "dune", "glacier", "fjord"], queueIndex: 0 });
  findButton("다음 문제 →").click();
  findButton("다음 문제 →").click();
  expect(view.contentEl.textContent).toContain("빙하");
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "glacier", "fjord"], queueIndex: 2 });
});

it("일부만 골라 시작한 암기와 과목 표시가 없는 옛 저장에는 새 카드를 넣지 않는다", async () => {
  const { memorizationResumes, slot, settle } = await setup();
  view.startReview(["delta", "fjord"], "browse");
  addQuestion("glacier", "빙하", "dune");
  view.applyNewSubjectCards();
  expect(view.getState()).toMatchObject({ queue: ["delta", "fjord"] });
  await settle();
  expect(slot("지리학")).not.toHaveProperty("wholeSubject");
  await memorizationResumes.store("지리학").saveResume({
    queue: ["delta", "dune", "fjord"], seed: ["delta", "dune", "fjord"], skipped: [], queueIndex: 0, answerVisible: true,
    sessionMode: "browse", updatedAt: new Date(Date.now() + 60_000).toISOString(),
  });
  await view.resumeMemorization("지리학");
  expect(view.getState()).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 0 });
});

/** 다른 기기가 같은 칸에 암기 위치를 저장한 것처럼 공유 파일을 바꾼다. 이 기기의 마지막 저장보다 1ms 늦은 시각을 쓴다. */
async function otherDeviceSaves(files, slotPath, subject, change) {
  const other = new StudyUiStore(device(files), slotPath(memorizationSlotId(subject)));
  await other.load();
  const saved = other.resume;
  const updatedAt = new Date(Date.parse(saved.updatedAt) + 1).toISOString();
  await other.saveResume({ ...change(saved), updatedAt });
  // 이 기기의 다음 저장 시각이 다른 기기의 저장보다 늦도록 기다린다.
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(updatedAt)));
}

it("다른 기기가 같은 암기를 더 넘겼으면 앱으로 돌아올 때 그 위치로 옮기고, 저장 후 나가기가 덮어쓰지 않는다", async () => {
  const { files, slot, slotPath, saveAndExit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  await settle();
  await otherDeviceSaves(files, slotPath, "지리학", saved => ({ ...saved, queueIndex: 2 }));
  await view.refreshAfterReturn(false);
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 2 }));
  expect(notices.some(notice => notice.includes("3/3"))).toBe(true);
  saveAndExit();
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 2 });
});

it("다른 기기가 넘긴 위치로 옮긴 뒤 그냥 나가기는 그 위치를 남긴다", async () => {
  const { files, slot, slotPath, findButton, exit, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  await settle();
  await otherDeviceSaves(files, slotPath, "지리학", saved => ({ ...saved, queueIndex: 1 }));
  await view.refreshAfterReturn(false);
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queueIndex: 1 }));
  findButton("다음 문제 →").click();
  exit();
  findButton("그냥 나가기").click();
  await settle();
  expect(slot("지리학")).toMatchObject({ queue: ["delta", "dune", "fjord"], queueIndex: 1 });
});

it("다른 기기가 같은 과목에서 다른 암기를 시작했으면 열린 화면은 제 위치를 지킨다", async () => {
  const { files, slotPath, findButton, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  findButton("다음 문제 →").click();
  await settle();
  // 휴대폰에서 일부만 골라 새로 시작한 암기(과목 전체 암기가 아니다).
  await otherDeviceSaves(files, slotPath, "지리학", ({ wholeSubject, ...saved }) => ({ ...saved, queue: ["fjord", "delta"], seed: ["fjord", "delta"], queueIndex: 0 }));
  await view.refreshAfterReturn(false);
  expect(view.getState()).toMatchObject({ route: "study", queue: ["delta", "dune", "fjord"], queueIndex: 1 });
  expect(notices).toEqual([]);
});

it("앱을 다시 켜 작업 공간이 옛 위치를 복원해도 그 과목 칸의 같은 암기가 더 넘어가 있으면 그 위치로 연다", async () => {
  const { plugin, memorizationResumes, slot, saveAndExit, settle } = await setup();
  await memorizationResumes.store("지리학").saveResume({
    queue: ["delta", "dune", "fjord"], seed: ["delta", "dune", "fjord"], skipped: [], queueIndex: 2, answerVisible: true,
    sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z",
  });
  const ready = plugin.index;
  plugin.index = { ...ready, isReady: false, registered: [], questionById: () => undefined };
  await view.setState({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 0, answerVisible: true }, {});
  plugin.index = ready;
  view.render();
  view.loadNewMemorizationSlots();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queueIndex: 2 }));
  saveAndExit();
  await settle();
  expect(slot("지리학")).toMatchObject({ queueIndex: 2 });
});

it("작업 공간 복원 뒤 처음 읽은 과목 칸에 같은 암기가 더 넘어가 있으면 그 위치로 옮긴다", async () => {
  const { files, slotPath, slot, saveAndExit, settle } = await setup();
  const other = new StudyUiStore(device(files), slotPath(memorizationSlotId("지리학")));
  await other.saveResume({
    queue: ["delta", "dune", "fjord"], seed: ["delta", "dune", "fjord"], skipped: [], queueIndex: 2, answerVisible: true,
    sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z",
  });
  await view.setState({ route: "study", sessionMode: "browse", queue: ["delta", "dune", "fjord"], queueIndex: 0, answerVisible: true }, {});
  view.loadNewMemorizationSlots();
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queueIndex: 2 }));
  saveAndExit();
  await settle();
  expect(slot("지리학")).toMatchObject({ queueIndex: 2 });
});

it("다른 과목 노트를 아직 읽지 못했으면 여러 과목 암기를 한 과목 칸으로 옮기지 않는다", async () => {
  const { plugin, memorizationResumes, slot } = await setup();
  await memorizationResumes.store(null).saveResume({
    queue: ["delta", "median"], seed: ["delta", "median"], skipped: [], queueIndex: 1, answerVisible: true,
    sessionMode: "browse", updatedAt: "2026-12-15T00:00:00.000Z",
  });
  // 통계 노트를 아직 iCloud에서 내려받는 중이라 색인이 median을 모른다.
  const known = questions.filter(question => question.subject !== "통계");
  plugin.index = { ...plugin.index, registered: known, questionById: id => known.find(question => question.id === id) };
  await view.loadMemorizationSlots();
  expect(slot(null)).toMatchObject({ queue: ["delta", "median"], queueIndex: 1 });
  expect(slot("지리학")).toBeNull();
});

it("과목 전체 암기는 다른 기기에서 새 카드가 끼어 묶음이 달라져도 더 넘긴 위치로 따라간다", async () => {
  const { files, slotPath, settle } = await setup();
  view.startReview(["delta", "dune", "fjord"], "browse");
  await settle();
  addQuestion("glacier", "빙하", "dune");
  await otherDeviceSaves(files, slotPath, "지리학", saved => ({ ...saved, queue: ["delta", "dune", "glacier", "fjord"], seed: [...saved.seed, "glacier"], queueIndex: 2 }));
  await view.refreshAfterReturn(false);
  await vi.waitFor(() => expect(view.getState()).toMatchObject({ route: "study", queue: ["delta", "dune", "glacier", "fjord"], queueIndex: 2 }));
});
