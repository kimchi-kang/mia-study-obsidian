import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Rating } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { parseSessionPositions, StudyUiStore } from "../src/services/study-ui-store";
import { MiaStudyView } from "../src/ui/study-view";
import { createLayoutDom } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => {
  const { obsidianLayoutBoundary } = await import("./fixtures/study-layout-obsidian");
  return { ...obsidianLayoutBoundary(), Notice: class {} };
});

function sharedVault(ids) {
  const questions = ids.map(id => ({
    id, heading: `문제 ${id}`, questionMarkdown: `질문 ${id}`, answerMarkdown: `정답 ${id}`,
    subject: "지리학", questionType: "정의형", filePath: "bank.md", coreKeywords: [], subKeywords: [], followUpIds: [],
  }));
  const files = new Map();
  const reviews = {};
  const settings = structuredClone(DEFAULT_SETTINGS);
  const store = {
    settings, reviews,
    getReview: id => reviews[id],
    getReviewVersion: id => reviews[id] ? JSON.stringify(reviews[id]) : null,
    async setReview(id, state) { reviews[id] = state; },
    async removeReview(id) { delete reviews[id]; },
  };
  const fsrs = new FsrsService(settings);

  // 보관함은 공유하고 기기마다 Obsidian의 로컬 저장소를 따로 둔다.
  function device() {
    const local = new Map();
    const app = {
      loadLocalStorage: key => local.get(key),
      saveLocalStorage(key, value) { local.set(key, value); },
      vault: {
        adapter: {
          exists: async path => files.has(path),
          read: async path => files.get(path),
          async write(path, data) { files.set(path, data); },
        },
      },
      workspace: { requestSaveLayout() {} },
    };
    function open() {
      const studyUi = new StudyUiStore(app, "ui-state.json");
      const plugin = {
        manifest: { version: "test" }, studyUi, fsrs, store, listSubjects: () => [],
        index: { diagnostics: [], candidates: [], isReady: true, registered: questions, questionById: id => questions.find(q => q.id === id) },
      };
      const leaf = { app, setViewState: async ({ state }) => view.setState(state, {}) };
      const view = new MiaStudyView(leaf, plugin);
      document.body.append(view.contentEl);
      return { view, studyUi };
    }
    return { open };
  }
  return { device, reviews, fsrs };
}

const buttons = view => [...view.contentEl.querySelectorAll("button")];
const button = (view, label) => buttons(view).find(item => item.textContent.trim() === label);
const gradeButton = (view, grade) => view.contentEl.querySelector(`button[data-grade="${grade}"]`);
const reveal = view => button(view, "정답 보기")?.click();
const previous = view => button(view, "← 이전 문제").click();
const next = view => button(view, "다음 문제 →").click();
const advance = milliseconds => vi.setSystemTime(Date.now() + milliseconds);

async function rate(view, grade) {
  const previousIndex = view.getState().queueIndex;
  reveal(view);
  advance(15_000);
  gradeButton(view, grade).click();
  await vi.waitFor(() => expect(view.getState().queueIndex).toBe(previousIndex + 1));
}

function expectLocked(view) {
  reveal(view);
  const ratings = buttons(view).filter(item => item.dataset.grade);
  expect(ratings).toHaveLength(4);
  expect(ratings.every(item => item.disabled)).toBe(true);
}

let dom;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T09:00:00Z"));
  dom = createLayoutDom();
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("window", dom.window);
});
afterEach(() => {
  dom.window.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("시험 모드 이어하기의 평가 위치", () => {
  it("다른 기기에서 평가한 위치를 잠그고 틀린 문제를 다시 출제한다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const originalDevice = vault.device();
    const initial = originalDevice.open();
    initial.view.startReview(queue);
    await rate(initial.view, Rating.Good);
    await initial.studyUi.load();

    const other = vault.device().open();
    await other.view.resumeStudy();
    await rate(other.view, Rating.Again);
    await other.studyUi.load();

    const { view } = originalDevice.open();
    await view.resumeStudy();
    expect(view.getState().queueIndex).toBe(2);
    previous(view);
    expectLocked(view);
    next(view);
    expect([...view.sessionSkipped]).toEqual([]);
    advance(120_000);
    await rate(view, Rating.Good);
    expect(view.getState().queue).toEqual(["a", "b", "c", "b"]);
  });

  it("작업 공간 큐가 더 오래됐으면 공통 앞부분의 평가 위치를 복원한다", async () => {
    const queue = ["a", "b", "c"];
    const device = sharedVault(queue).device();
    const original = device.open();
    original.view.startReview(queue);
    await rate(original.view, Rating.Again);
    await rate(original.view, Rating.Easy);
    previous(original.view);
    previous(original.view);
    const workspace = structuredClone(original.view.getState());

    advance(120_000);
    next(original.view);
    next(original.view);
    await original.studyUi.load();
    expect(original.studyUi.resume.queue).toEqual(["a", "b", "a", "c"]);

    const restored = device.open();
    await restored.studyUi.load();
    await restored.view.setState(workspace, {});
    expect(restored.view.getState()).toMatchObject({ queue, queueIndex: 0 });
    expectLocked(restored.view);
    next(restored.view);
    expectLocked(restored.view);
    expect([...restored.view.sessionSkipped]).toEqual([]);
  });

  it("큐와 위치가 같은 새 집중 시험에서 이전 시험의 평가를 취소하지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const original = vault.device().open();
    original.view.startReview(queue, "recall", true);
    await rate(original.view, Rating.Good);
    await original.studyUi.load();

    advance(30_000);
    const other = vault.device().open();
    other.view.startReview(queue, "recall", true);
    next(other.view);
    await other.studyUi.load();

    await original.view.resumeStudy();
    expect(original.view.getState()).toMatchObject({ queue, queueIndex: 1 });
    await original.view.undoLastRating();
    expect(vault.reviews.a.history.map(item => item.rating)).toEqual([Rating.Good]);
  });

  it("위치 기록 없이 이어한 반복 평가를 취소하면 이전 결과와 큐를 복원한다", async () => {
    const vault = sharedVault(["a", "b"]);
    const original = vault.device().open();
    original.view.startReview(["a", "b"]);
    await rate(original.view, Rating.Again);
    await original.studyUi.load();

    const other = vault.device().open();
    await other.view.resumeStudy();
    advance(120_000);
    await rate(other.view, Rating.Good);
    await rate(other.view, Rating.Good);
    await other.view.undoLastRating();
    await other.studyUi.load();
    expect(other.studyUi.resume).toMatchObject({
      queue: ["a", "b", "a"], queueIndex: 2,
      sessionSummary: { grades: expect.arrayContaining([{ id: "a", grade: Rating.Again }]) },
    });
    expect(vault.reviews.a.history.map(item => item.rating)).toEqual([Rating.Again]);
  });

  it("외부 평가로 등급을 잊은 위치가 건너뜀으로 기록되지 않고 다시 열어도 잠긴다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const device = vault.device();
    const original = device.open();
    original.view.startReview(queue);
    await rate(original.view, Rating.Again);
    advance(1_000);
    vault.reviews.a = vault.fsrs.rate(vault.reviews.a, Rating.Again, new Date(), "a");
    original.view.session.forgetChangedReviews(id => vault.reviews[id]);
    original.view.render();

    previous(original.view);
    expectLocked(original.view);
    next(original.view);
    expect([...original.view.sessionSkipped]).toEqual([]);
    await original.studyUi.load();
    const saved = original.studyUi.resume;
    expect(original.studyUi.sessionPositions(saved.sessionSummary.startedAt, saved.queue)).toMatchObject({
      attempts: [], rated: [0], resumeUpdatedAt: saved.updatedAt,
    });

    const { view } = device.open();
    await view.resumeStudy();
    previous(view);
    expectLocked(view);
    next(view);
    expect([...view.sessionSkipped]).toEqual([]);
  });

  it("1.11.16이 남긴 위치 기록으로 이어해도 이 기기에서 평가한 문제의 반복 차례는 잠그지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const device = vault.device();
    const first = device.open();
    first.view.startReview(queue);
    await rate(first.view, Rating.Again);
    advance(120_000);
    await rate(first.view, Rating.Good);
    expect(first.view.getState()).toMatchObject({ queue: ["a", "b", "a", "c"], queueIndex: 2 });
    await first.studyUi.load();
    // 1.11.16은 rated·resumeUpdatedAt 없이 위치 기록을 남겼다.
    const resume = first.studyUi.resume;
    const record = first.studyUi.sessionPositions(resume.sessionSummary.startedAt, resume.queue);
    const { rated, resumeUpdatedAt, ...legacy } = record;
    first.studyUi.saveSessionPositions(legacy);

    const { view } = device.open();
    await view.resumeStudy();
    expect(view.getState().queueIndex).toBe(2);
    const before = vault.reviews.a.history.length;
    await rate(view, Rating.Good);
    expect(vault.reviews.a.history).toHaveLength(before + 1);
  });

  it("다른 기기가 평가한 뒤 앞 문제로 돌아가 저장해도 원래 기기에서 그 평가 위치를 잠근다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const originalDevice = vault.device();
    const initial = originalDevice.open();
    initial.view.startReview(queue);
    await rate(initial.view, Rating.Good);
    await initial.studyUi.load();

    const other = vault.device().open();
    await other.view.resumeStudy();
    await rate(other.view, Rating.Again);
    previous(other.view);
    previous(other.view);
    expect(other.view.getState().queueIndex).toBe(0);
    await other.studyUi.load();

    const { view } = originalDevice.open();
    await view.resumeStudy();
    expect(view.getState().queueIndex).toBe(0);
    next(view);
    expect(view.getState().queueIndex).toBe(1);
    expectLocked(view);
    next(view);
    expect([...view.sessionSkipped]).toEqual([]);
    expect(vault.reviews.b.history).toHaveLength(1);
  });

  it("열어 둔 탭에서 이어할 때 위치가 같아도 다른 기기에서 틀린 문제를 큐에서 빼지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const tab = vault.device().open();
    tab.view.startReview(queue);
    await rate(tab.view, Rating.Good);
    await tab.studyUi.load();

    const other = vault.device().open();
    await other.view.resumeStudy();
    await rate(other.view, Rating.Again);
    previous(other.view);
    expect(other.view.getState().queueIndex).toBe(1);
    await other.studyUi.load();

    await tab.studyUi.load();
    await tab.view.resumeStudy();
    expect(tab.view.getState()).toMatchObject({ queue, queueIndex: 1 });
    expectLocked(tab.view);
    next(tab.view);
    expect([...tab.view.sessionSkipped]).toEqual([]);
    advance(120_000);
    await rate(tab.view, Rating.Good);
    expect(tab.view.getState().queue).toEqual(["a", "b", "c", "b"]);
  });

  it("같은 위치를 다시 평가한 뒤 취소하면 세션 결과에서도 그 위치의 첫 평가 전으로 돌아간다", async () => {
    const queue = ["a", "b"];
    const vault = sharedVault(queue);
    const { view, studyUi } = vault.device().open();
    view.startReview(queue);
    await rate(view, Rating.Again);
    previous(view);
    reveal(view);
    advance(15_000);
    gradeButton(view, Rating.Good).click();
    await vi.waitFor(() => expect(view.getState().queueIndex).toBe(1));
    await view.undoLastRating();
    expect(vault.reviews.a).toBeUndefined();
    await studyUi.load();
    expect(studyUi.resume?.sessionSummary?.grades ?? []).not.toContainEqual(expect.objectContaining({ id: "a" }));
  });
});

it("옛 기기 위치 기록을 읽고 잘못된 선택 필드만 무시한다", () => {
  const legacy = { startedAt: 1, queue: ["a"], attempts: [{ index: 0, id: "a", grade: Rating.Again }], frontier: 0 };
  expect(parseSessionPositions({ version: 1, ...legacy })).toEqual(legacy);
  expect(parseSessionPositions({ version: 1, ...legacy, rated: [1], resumeUpdatedAt: "invalid" })).toEqual(legacy);
});

describe("문제 노트를 읽지 못한 기기의 이어하기", () => {
  async function savedSession() {
    const queue = ["a", "b"];
    const vault = sharedVault(queue);
    const original = vault.device().open();
    original.view.startReview(queue);
    await rate(original.view, Rating.Good);
    await original.studyUi.load();
    return { vault, original, saved: original.studyUi.resume };
  }
  const unreadable = diagnostics => ({ registered: [], questionById: () => undefined, diagnostics });

  it("읽기 오류가 있으면 저장된 학습을 지우지 않는다", async () => {
    const { vault, original, saved } = await savedSession();
    expect(saved).not.toBeNull();
    const phone = vault.device().open();
    Object.assign(phone.view.plugin.index, unreadable([
      { filePath: "bank.md", line: 0, code: "read-error", message: "노트를 읽지 못했습니다: 아직 내려받지 않았습니다" },
    ]));
    await phone.view.resumeStudy();
    await phone.studyUi.load();
    expect(phone.studyUi.resume).toEqual(saved);
    await original.studyUi.load();
    expect(original.studyUi.resume).toEqual(saved);
  });

  it("읽기 오류 없이 문제가 모두 사라졌으면 저장된 학습을 정리한다", async () => {
    const { vault, saved } = await savedSession();
    expect(saved).not.toBeNull();
    const phone = vault.device().open();
    Object.assign(phone.view.plugin.index, unreadable([]));
    await phone.view.resumeStudy();
    await phone.studyUi.load();
    expect(phone.studyUi.resume).toBeNull();
  });
});

describe("위치 기록이 없는 기기에서 이어할 때의 평가 잠금", () => {
  it("원래 기기가 평가한 뒤 되돌아가 저장한 문제를 다시 평가하지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const original = vault.device().open();
    original.view.startReview(queue);
    await rate(original.view, Rating.Good);
    await rate(original.view, Rating.Good);
    previous(original.view);
    previous(original.view);
    await original.studyUi.load();
    expect(original.studyUi.resume.queueIndex).toBe(0);

    const phone = vault.device().open();
    await phone.view.resumeStudy();
    expect(phone.view.getState().queueIndex).toBe(0);
    expectLocked(phone.view);
    next(phone.view);
    expectLocked(phone.view);
    next(phone.view);
    advance(15_000);
    await rate(phone.view, Rating.Good);
    expect(["a", "b", "c"].map(id => vault.reviews[id].history.length)).toEqual([1, 1, 1]);
  });

  it("틀린 문제의 다시 나온 차례는 잠그지 않는다", async () => {
    const queue = ["a", "b"];
    const vault = sharedVault(queue);
    const original = vault.device().open();
    original.view.startReview(queue);
    await rate(original.view, Rating.Again);
    await rate(original.view, Rating.Easy);
    await original.studyUi.load();
    const saved = original.studyUi.resume;
    expect(saved.queue).toEqual(["a", "b", "a"]);
    expect(saved.queueIndex).toBe(2);

    advance(120_000);
    const phone = vault.device().open();
    await phone.view.resumeStudy();
    expect(phone.view.getState().queueIndex).toBe(2);
    await rate(phone.view, Rating.Good);
    expect(vault.reviews.a.history.map(item => item.rating)).toEqual([Rating.Again, Rating.Good]);
  });
});

describe("예전 화면의 스크롤 저장", () => {
  async function scrollAndFlush(view) {
    const layout = view.contentEl.querySelector(".mia-study-layout");
    layout.scrollTop = 120;
    layout.dispatchEvent(new window.Event("scroll"));
    await vi.advanceTimersByTimeAsync(500);
  }

  it("다른 기기가 이어서 저장했으면 예전 화면의 스크롤이 그 이어하기를 덮어쓰지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const mac = vault.device().open();
    mac.view.startReview(queue);
    await rate(mac.view, Rating.Good);
    await mac.studyUi.load();

    advance(60_000);
    const phone = vault.device().open();
    await phone.view.resumeStudy();
    await rate(phone.view, Rating.Good);
    await phone.studyUi.load();
    const latest = phone.studyUi.resume;
    expect(latest.queueIndex).toBe(2);

    advance(60_000);
    await scrollAndFlush(mac.view);
    await mac.studyUi.load();
    await phone.studyUi.load();
    expect(phone.studyUi.resume).toEqual(latest);
    // 다시 열면 이 기기도 다른 기기의 최신 위치를 이어간다.
    expect(mac.studyUi.resume).toEqual(latest);
  });

  it("다른 기기가 저장하지 않았으면 스크롤 위치를 그대로 저장한다", async () => {
    const queue = ["a", "b"];
    const vault = sharedVault(queue);
    const { view, studyUi } = vault.device().open();
    view.startReview(queue);
    await rate(view, Rating.Good);
    await studyUi.load();
    const before = studyUi.resume.updatedAt;

    advance(60_000);
    await scrollAndFlush(view);
    await studyUi.load();
    expect(studyUi.resume.updatedAt).not.toBe(before);
    expect(studyUi.resume.queueIndex).toBe(1);
  });
});

describe("다른 기기의 이어하기를 불러온 뒤의 스크롤 저장", () => {
  it("불러온 이어하기가 화면의 기준과 다르면 기기 안 사본도 쓰지 않는다", async () => {
    const queue = ["a", "b", "c"];
    const vault = sharedVault(queue);
    const mac = vault.device().open();
    mac.view.startReview(queue);
    await rate(mac.view, Rating.Good);
    await mac.studyUi.load();

    advance(60_000);
    const phone = vault.device().open();
    await phone.view.resumeStudy();
    await rate(phone.view, Rating.Good);
    await phone.studyUi.load();
    const latest = phone.studyUi.resume;

    // 맥이 다시 활성화되며 최신 이어하기를 불러온 뒤 예전 화면을 스크롤한다.
    await mac.studyUi.load();
    expect(mac.studyUi.resume).toEqual(latest);
    advance(60_000);
    const layout = mac.view.contentEl.querySelector(".mia-study-layout");
    layout.scrollTop = 80;
    layout.dispatchEvent(new window.Event("scroll"));
    await vi.advanceTimersByTimeAsync(500);
    await mac.studyUi.load();
    expect(mac.studyUi.resume).toEqual(latest);
    await phone.studyUi.load();
    expect(phone.studyUi.resume).toEqual(latest);
  });
});
