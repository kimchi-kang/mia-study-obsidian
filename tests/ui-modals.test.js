import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => {
  class Element {
    children = []; handlers = new Map(); text = ""; disabled = false; dataset = {};
    constructor(options = {}) { this.text = options.text ?? ""; this.cls = options.cls ?? ""; this.attributes = {}; }
    createEl(tag, options = {}) { const child = new Element(options); child.tag = tag; this.children.push(child); return child; }
    createDiv(options) { return this.createEl("div", options); }
    createSpan(options) { return this.createEl("span", options); }
    empty() { this.children = []; }
    addClass() {} removeClass() {} setAttribute(name, value) { this.attributes[name] = value; } setText(text) { this.text = text; }
    addEventListener(name, handler) { this.handlers.set(name, handler); }
    scrollIntoView() {}
    focus() { this.focused = true; }
    querySelectorAll(selector) { const tags=selector.split(",").map(tag=>tag.trim()); return this.children.flatMap(child=>[...(tags.includes(child.tag)?[child]:[]),...child.querySelectorAll(selector)]); }
    find(text) { return this.children.flatMap(child => [child, child.find(text)]).find(child => child && child.text === text); }
    click() { if (!this.disabled) this.handlers.get("click")?.(); }
  }
  class Setting {
    constructor(parent) { this.parent = parent; this.controlEl = parent; }
    setName() { return this; } setDesc() { return this; }
    addDropdown(callback) {
      const select = this.parent.createEl("select");
      callback({ addOption() { return this; }, setValue(value) { select.value = value; return this; }, setDisabled(value) { select.disabled = value; return this; }, onChange(handler) { select.handlers.set("change", handler); return this; } }); return this;
    }
    addToggle(callback) {
      const toggle = this.parent.createEl("input");
      callback({ setValue(value) { toggle.value = value; return this; }, onChange(handler) { toggle.handlers.set("change", handler); return this; } }); return this;
    }
    addText(callback) {
      const input = this.parent.createEl("input");
      callback({ inputEl: input, setPlaceholder() { return this; }, setValue(value) { input.value = value; return this; }, onChange(handler) { input.handlers.set("change", handler); return this; } });
      return this;
    }
    addTextArea(callback) {
      const input = this.parent.createEl("textarea");
      callback({ inputEl: input, setPlaceholder() { return this; }, setValue(value) { input.value = value; return this; }, onChange(handler) { input.handlers.set("change", handler); return this; } }); return this;
    }
    addSearch(callback) { return this.addText(callback); }
    addButton(callback) {
      const button = this.parent.createEl("button");
      callback({ buttonEl: button, setButtonText(text) { button.text = text; return this; }, setCta() { return this; }, setWarning() { return this; }, setDisabled(value) { button.disabled = value; return this; }, onClick(handler) { button.addEventListener("click", handler); return this; } });
      return this;
    }
  }
  return {
    Modal: class {
      contentEl = new Element(); modalEl = new Element(); containerEl = new Element(); titleEl = new Element();
      close = vi.fn(); constructor(app) { this.app = app; } setTitle() {}
    },
    Setting, Component: class { load() {} unload() {} }, Notice: class {},
    TFile: class {}, TFolder: class {}, normalizePath: path => path,
    MarkdownRenderer: { render: async (_app, text, element) => { element.text = text; } },
  };
});
import { MarkdownRenderer, TFile, TFolder } from "obsidian";
import { createKeywordNote } from "../src/core/keyword-note";
import { QuestionPreviewModal } from "../src/ui/question-preview-modal";
import { StudyAppearanceModal } from "../src/ui/study-appearance-modal";
import { StudyUiStore } from "../src/services/study-ui-store";
import { QuestionDetailModal } from "../src/ui/question-detail-modal";
import { QuestionMetadataModal } from "../src/ui/metadata-modal";
import { ConfirmDeleteModal } from "../src/ui/manage-modals";
import { parseQuestionFile } from "../src/core/question-parser";
import { updateQuestionMetadata } from "../src/core/question-writer";

const question = { id: "base", heading: "질문", questionMarkdown: "문제", answerMarkdown: "정답", subject: "과목", questionType: "정의형", filePath: "과목A/문제은행.md", coreKeywords: [{ target: "키워드", raw: "키워드", label: "키워드" }], subKeywords: [], followUpIds: ["other"] };

describe("modal interaction regressions", () => {
  it("runs a delete confirmation action only once while it is pending", async () => {
    let finish;
    const confirm = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const modal = new ConfirmDeleteModal({}, "삭제", "설명", "삭제", confirm);
    modal.modalEl.classList = { add: vi.fn() };
    modal.onOpen();
    const button = modal.contentEl.children.at(-1);
    const click = button.handlers.get("click");
    const pending = click();
    await click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    finish();
    await pending;
  });

  it("does not rebuild a closed detail modal after a slow markdown render", async () => {
    let finish;
    const render = vi.spyOn(MarkdownRenderer, "render").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    try {
      const modal = new QuestionDetailModal({}, question, undefined, [], new Map(), {});
      const opening = modal.onOpen(); modal.onClose(); finish(); await opening;
      expect(modal.contentEl.children).toHaveLength(0);
    } finally { render.mockRestore(); }
  });
  it("blocks editing, deleting and starting study while a detail rating is saving", async () => {
    let finish;
    const edit = vi.fn(), remove = vi.fn(), study = vi.fn();
    const rate = () => new Promise(resolve => { finish = resolve; });
    const modal = new QuestionDetailModal({}, question, undefined, [], new Map(), { rate, edit, remove, study });
    await modal.onOpen(); modal.contentEl.find("암기").click();
    modal.contentEl.find("편집").click(); modal.contentEl.find("삭제").click(); modal.contentEl.find("학습").click();
    expect(edit).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(study).not.toHaveBeenCalled();
    finish(); await new Promise(resolve => setTimeout(resolve, 0));
  });
  it("previews just the question and answer, restores the reading position callback and offers a separate details action", async () => {
    const details = vi.fn(), restore = vi.fn();
    const modal = new QuestionPreviewModal({}, question, details, restore, { size: "large" });
    await modal.onOpen();
    expect(modal.modalEl.dataset.readingSize).toBe("large");
    expect(modal.contentEl.find("정답")).toBeDefined();
    for (const text of ["못 암기", "학습", "편집", "삭제"]) expect(modal.contentEl.find(text)).toBeUndefined();
    modal.contentEl.find("전체 상세").click(); expect(modal.close).toHaveBeenCalledOnce(); expect(details).toHaveBeenCalledOnce();
    modal.onClose(); expect(restore).toHaveBeenCalledOnce(); expect(modal.contentEl.children).toHaveLength(0);
  });
  it("applies device appearance settings only after saving", () => {
    const saved = new Map(), change = vi.fn();
    const store = new StudyUiStore({ vault: { adapter: { exists: async()=>false, read: async()=>{throw Error("unexpected file read");}, write: async()=>{throw Error("unexpected file write");} } }, loadLocalStorage: key => saved.get(key), saveLocalStorage: (key, value) => saved.set(key, value) }, "ui.json");
    const modal = new StudyAppearanceModal({}, store, change); modal.onOpen();
    // Rows sit inside titled groups; collect controls in document order.
    const descendants = element => element.children.flatMap(child => [child, ...descendants(child)]);
    const selects = descendants(modal.contentEl).filter(item => item.tag === "select");
    const toggles = descendants(modal.contentEl).filter(item => item.tag === "input");
    selects[0].handlers.get("change")("large"); selects[1].handlers.get("change")("compact");
    toggles[0].handlers.get("change")(true); selects[2].handlers.get("change")("split");
    toggles[2].handlers.get("change")(false); selects[4].handlers.get("change")("firm"); selects[3].handlers.get("change")("sequential");
    expect(change).not.toHaveBeenCalled();
    modal.contentEl.find("보기 설정 저장").click();
    expect(store.appearance).toEqual({ size: "large", density: "compact", focus: true, answerTimer: true, answerLayout: "split", swipeEnabled: false, swipeSensitivity: "firm", memorizationOrder: "sequential" });
    expect(change).toHaveBeenCalledOnce(); expect(modal.close).toHaveBeenCalledOnce();
  });
  it("preserves another subject's follow-up path when metadata is saved without edits", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const modal = new QuestionMetadataModal({}, question, "키워드", save, id => id === "other" ? { ...question, id, filePath: "과목B/문제은행.md" } : undefined);
    modal.onOpen();
    const field = modal.contentEl.children.filter(child => child.tag === "input").at(-1);
    expect(field.value).toBe("[[과목B/문제은행.md#^other]]");
    await modal.contentEl.find("저장").handlers.get("click")();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ followUpLinks: ["[[과목B/문제은행.md#^other]]"] }));
  });

  it("shows unresolved follow-ups and saves their original metadata line byte for byte", async () => {
    const raw = "> **이어볼 질문**:  [[지리학/기후, 지형.md#^mia-q-missing|기후, 지형]] ,  [[이전 경로#^mia-q-indexed|별칭]]  ";
    const source = [
      "### 지형", "> [!question] 문제", "> 지형의 예는?", "^mia-q-geography", "",
      "> [!mia]- 학습 정보", "> 유형: 정의형", "> 핵심: [[지형]]", "> 보조: ", raw, "",
      "#### 정답", "", "산지와 평야.",
    ].join("\r\n");
    const parsed = parseQuestionFile("지리학/문제은행.md", source).questions[0];
    let written;
    const save = vi.fn(async metadata => { written = updateQuestionMetadata(source, parsed, metadata); });
    const modal = new QuestionMetadataModal({}, parsed, "키워드", save,
      id => id === "mia-q-indexed" ? { ...parsed, filePath: "새 경로.md" } : undefined);
    modal.onOpen();
    const field = modal.contentEl.children.filter(child => child.tag === "input").at(-1);
    expect(field.value).toBe(raw.slice(raw.indexOf("[[")).trimEnd());
    await modal.contentEl.find("저장").handlers.get("click")();
    expect(save.mock.calls[0][0]).not.toHaveProperty("followUpLinks");
    expect(written).toBe(source);
  });

  it("parses edited links with commas in their paths and aliases and retains plain text", async () => {
    const source = [
      "### 통계량", "> [!question] 문제", "> 통계량의 예는?", "^mia-q-statistics", "",
      "> [!mia]- 학습 정보", "> 유형: 정의형", "> 핵심: [[통계량]]", "> 보조: ", "",
      "#### 정답", "", "표본 평균.",
    ].join("\n");
    const parsed = parseQuestionFile("통계이론/문제은행.md", source).questions[0];
    const save = vi.fn().mockResolvedValue(undefined);
    const modal = new QuestionMetadataModal({}, parsed, "키워드", save, () => undefined);
    modal.onOpen();
    const field = modal.contentEl.children.filter(child => child.tag === "input").at(-1);
    const links = ["[[통계이론/평균, 중앙값.md#^mia-q-summary|평균, 중앙값]]", "[[통계이론/산포#^mia-q-spread]]", "일반 입력"];
    field.handlers.get("change")(links.join(", "));
    await modal.contentEl.find("저장").handlers.get("click")();
    const [metadata] = save.mock.calls[0];
    expect(metadata.followUpLinks).toEqual(links);
    const roundTrip = parseQuestionFile(parsed.filePath, updateQuestionMetadata(source, parsed, metadata)).questions[0];
    expect(roundTrip.followUpText).toBe(links.join(", "));
    expect(roundTrip.followUpIds).toEqual(["mia-q-summary", "mia-q-spread"]);
  });

  it.each([false, true])("serializes different rating/reset buttons and recovers from save failure=%s", async fail => {
    let finish;
    const rate = vi.fn(() => new Promise((resolve, reject) => { finish = () => fail ? reject(Error("disk full")) : resolve(); }));
    const resetReview = vi.fn();
    const modal = new QuestionDetailModal({}, question, undefined, [], new Map(), { rate, resetReview });
    await modal.onOpen();
    const again = modal.contentEl.find("못 암기");
    const good = modal.contentEl.find("암기");
    const reset = modal.contentEl.find("학습 전으로 초기화");
    again.click(); good.click(); reset.click();
    expect(rate).toHaveBeenCalledTimes(1);
    expect(resetReview).not.toHaveBeenCalled();
    expect(good.disabled).toBe(true);
    finish(); await new Promise(resolve => setTimeout(resolve, 0));
    if (fail) {
      expect(again.disabled).toBe(false);
      expect(good.disabled).toBe(false);
      expect(reset.disabled).toBe(true);
      expect(modal.close).not.toHaveBeenCalled();
    } else expect(modal.close).toHaveBeenCalledTimes(1);
  });
});

it("asks before resetting a review and only clears it after confirmation", async () => {
  const { ConfirmDeleteModal } = await import("../src/ui/manage-modals");
  const opened = [];
  ConfirmDeleteModal.prototype.open = function () { opened.push(this); this.modalEl.classList = { add() {} }; this.onOpen(); };
  const resetReview = vi.fn().mockResolvedValue(undefined);
  const saved = { history: [{}, {}, {}] };
  const modal = new QuestionDetailModal({}, question, saved, [], new Map(), { resetReview });
  await modal.onOpen();
  modal.contentEl.find("학습 전으로 초기화").click();
  expect(resetReview).not.toHaveBeenCalled();
  expect(opened).toHaveLength(1);
  const dialog = opened[0];
  expect(dialog.contentEl.children[0].text).toContain("복습 기록 3회");
  dialog.contentEl.find("취소").click();
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(resetReview).not.toHaveBeenCalled();
  await dialog.contentEl.find("초기화").handlers.get("click")();
  expect(resetReview).toHaveBeenCalledOnce();
  expect(modal.close).toHaveBeenCalledOnce();
});

it("allows undo directly from the final-question completion dialog", async () => {
  const { StudyResultModal } = await import('../src/ui/study-result-modal');
  const undo=vi.fn();
  const modal=new StudyResultModal({}, {total:1,again:0,hard:0,good:1,easy:0,skipped:0,durationSeconds:3},vi.fn(),vi.fn(),undo);
  modal.onOpen();modal.contentEl.find('직전 평가 취소').click();
  expect(modal.close).toHaveBeenCalledOnce();expect(undo).toHaveBeenCalledOnce();
});


describe("subject export chooser", () => {
  it("exports the clicked subject once while busy and shows the saved file", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    let finish;
    const save = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const modal = new SubjectExportModal({}, [{ name: "수학", count: 2, weakCount: 1 }, { name: "역사", count: 1, weakCount: 0 }], save, exportPreferences().store);
    modal.onOpen();
    const math = modal.contentEl.find("수학 · 2문제");
    const history = modal.contentEl.find("역사 · 1문제");
    const pending = math.handlers.get("click")();
    history.click();
    expect(save).toHaveBeenCalledExactlyOnceWith("수학", { scope: "all", order: "note" });
    expect(history.disabled).toBe(true);
    finish({ path: "MIA 출력/수학.docx", count: 2, warnings: [] });
    await pending;
    expect(modal.contentEl.find("2문제 저장 완료: MIA 출력/수학.docx")).toBeDefined();
    expect(modal.contentEl.find("파일 열기")).toBeDefined();
    expect(history.disabled).toBe(false);
  });
  it("recovers from export failure and does not rebuild a dismissed dialog", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const save = vi.fn().mockRejectedValueOnce(Error("disk full"));
    const modal = new SubjectExportModal({}, [{ name: "수학", count: 2, weakCount: 1 }, { name: "빈 과목", count: 0, weakCount: 0 }], save, exportPreferences().store);
    modal.onOpen();
    const button = modal.contentEl.find("수학 · 2문제");
    await button.handlers.get("click")();
    expect(button.disabled).toBe(false);
    expect(modal.contentEl.find("빈 과목 · 0문제").disabled).toBe(true);
    expect(modal.contentEl.find("저장하지 못했습니다. 다시 시도해 주세요.")).toBeDefined();
    let finish;
    save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = button.handlers.get("click")();
    modal.onClose();
    finish({ path: "MIA 출력/수학.docx", count: 2, warnings: [] });
    await pending;
    expect(modal.contentEl.children).toHaveLength(0);
  });
  it("explains how to start when there are no registered questions", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const modal = new SubjectExportModal({}, [], vi.fn(), exportPreferences().store);
    modal.onOpen();
    expect(modal.contentEl.find("등록된 질문이 없습니다. 먼저 과목과 질문을 추가해 주세요.")).toBeDefined();
  });

  it("updates the scope immediately, persists both choices locally, and restores them on reopen", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const { app, local, store, key } = exportPreferences();
    const subjects = [{ name: "지리학", count: 12, weakCount: 3 }, { name: "통계이론", count: 4, weakCount: 0 }];
    let finish;
    const save = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const modal = new SubjectExportModal(app, subjects, save, store);
    modal.onOpen();
    const [scope, order] = modal.contentEl.querySelectorAll("select");
    expect([scope.value, order.value]).toEqual(["all", "note"]);
    expect(modal.contentEl.find("통계이론 · 4문제").disabled).toBe(false);
    scope.value = "weak";
    scope.handlers.get("change")();
    expect(modal.contentEl.find("지리학 · 3문제").disabled).toBe(false);
    expect(modal.contentEl.find("통계이론 · 0문제").disabled).toBe(true);
    expect(local.get(key)).toEqual({ scope: "weak", order: "note" });
    order.value = "weak";
    order.handlers.get("change")();
    expect(modal.contentEl.find("지리학 · 3문제").disabled).toBe(false);
    expect(local.get(key)).toEqual({ scope: "weak", order: "weak" });
    expect(app.vault.adapter.write).not.toHaveBeenCalled();

    const click = modal.contentEl.find("지리학 · 3문제").handlers.get("click");
    const pending = click();
    await click();
    expect(save).toHaveBeenCalledExactlyOnceWith("지리학", { scope: "weak", order: "weak" });
    expect([scope.disabled, order.disabled]).toEqual([true, true]);
    finish({ count: 3, path: "MIA 출력/지리학.docx", warnings: [] });
    await pending;
    expect([scope.disabled, order.disabled]).toEqual([false, false]);
    expect(modal.contentEl.find("통계이론 · 0문제").disabled).toBe(true);

    modal.onClose();
    const reopened = new SubjectExportModal(app, subjects, save, new StudyUiStore(app, "shared/ui-state.json", { localStatePath: "vault/ui-state.json" }));
    reopened.onOpen();
    expect(reopened.contentEl.querySelectorAll("select").map(select => select.value)).toEqual(["weak", "weak"]);
    expect(reopened.contentEl.find("지리학 · 3문제")).toBeDefined();
  });

  it("normalizes unsupported choices and shows the empty scope hint only when needed", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const { app, local, store, key } = exportPreferences();
    local.set(key, { scope: "unknown", order: 1 });
    const modal = new SubjectExportModal(app, [{ name: "지리학", count: 2, weakCount: 0 }], vi.fn(), store);
    modal.onOpen();
    const [scope, order] = modal.contentEl.querySelectorAll("select");
    const hint = "부족한 문제가 없습니다. 전체 질문으로 출력해 보세요.";
    expect([scope.value, order.value]).toEqual(["all", "note"]);
    expect(modal.contentEl.find(hint)).toBeUndefined();
    scope.value = "weak";
    scope.handlers.get("change")();
    expect(modal.contentEl.find(hint)).toBeDefined();
    expect(modal.contentEl.find("지리학 · 0문제").disabled).toBe(true);
    scope.value = "all";
    scope.handlers.get("change")();
    expect(modal.contentEl.find(hint)).toBeUndefined();
    expect(modal.contentEl.find("지리학 · 2문제").disabled).toBe(false);
  });

  it("persists the selected desktop format separately and exports with the selected format", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const { app, local, store, key } = exportPreferences();
    const subjects = [{ name: "지리학", count: 2, weakCount: 0 }];
    let finish;
    const save = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const desktop = () => new SubjectExportModal(app, subjects, save, store, "다운로드 폴더", ["docx", "pdf"]);
    const modal = desktop();
    modal.onOpen();
    const [format, scope, order] = modal.contentEl.querySelectorAll("select");
    expect([format.value, scope.value, order.value]).toEqual(["docx", "all", "note"]);
    format.value = "pdf";
    format.handlers.get("change")();
    expect(local.get("mia-study:subject-export-format:vault/ui-state.json")).toBe("pdf");
    expect(local.has(key)).toBe(false);
    expect(app.vault.adapter.write).not.toHaveBeenCalled();
    const pending = modal.contentEl.find("지리학 · 2문제").handlers.get("click")();
    expect(format.disabled).toBe(true);
    expect(modal.contentEl.find("지리학 PDF 정리본을 만드는 중입니다…")).toBeDefined();
    expect(save).toHaveBeenCalledExactlyOnceWith("지리학", { scope: "all", order: "note" }, "pdf");
    finish({ path: "/example/지리학.pdf", count: 2, warnings: [] });
    await pending;
    expect(modal.contentEl.find("PDF 2문제 저장 완료: /example/지리학.pdf")).toBeDefined();
    const reopened = desktop();
    reopened.onOpen();
    expect(reopened.contentEl.querySelectorAll("select")[0].value).toBe("pdf");
  });

  it("hides format selection on mobile even when PDF was previously saved", async () => {
    const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
    const { app, store } = exportPreferences();
    store.saveExportFormat("pdf");
    const save = vi.fn().mockResolvedValue({ path: "MIA 출력/지리학.docx", count: 2, warnings: [] });
    const modal = new SubjectExportModal(app, [{ name: "지리학", count: 2, weakCount: 0 }], save, store, "보관함의 MIA 출력 폴더", ["docx"]);
    modal.onOpen();
    expect(modal.contentEl.querySelectorAll("select").map(select => select.value)).toEqual(["all", "note"]);
    await modal.contentEl.find("지리학 · 2문제").handlers.get("click")();
    expect(save).toHaveBeenCalledExactlyOnceWith("지리학", { scope: "all", order: "note" }, "docx");
    expect(store.exportFormat).toBe("pdf");
  });
});

function exportPreferences() {
  const local = new Map();
  const app = {
    loadLocalStorage: key => local.get(key), saveLocalStorage: (key, value) => local.set(key, value),
    vault: { adapter: { write: vi.fn() } },
  };
  const store = new StudyUiStore(app, "vault/ui-state.json");
  return { app, local, store, key: "mia-study:subject-export:vault/ui-state.json" };
}

it("opens desktop exports through the system and offers the saved folder", async () => {
  const { SubjectExportModal } = await import("../src/ui/subject-export-modal");
  const openFile = vi.fn().mockResolvedValue(undefined), revealFile = vi.fn();
  const openLinkText = vi.fn();
  const save = vi.fn().mockResolvedValue({ path: "/example/Downloads/수학.docx", count: 2, warnings: [], openFile, revealFile });
  const modal = new SubjectExportModal({ workspace: { openLinkText } }, [{ name: "수학", count: 2, weakCount: 1 }], save, exportPreferences().store, "다운로드 폴더");
  modal.onOpen();
  expect(modal.contentEl.children.some(child => child.text.includes("저장 위치: 다운로드 폴더"))).toBe(true);
  await modal.contentEl.find("수학 · 2문제").handlers.get("click")();
  modal.contentEl.find("파일 열기").click();
  modal.contentEl.find("저장 폴더에서 보기").click();
  expect(openFile).toHaveBeenCalledOnce(); expect(revealFile).toHaveBeenCalledOnce();
  expect(openLinkText).not.toHaveBeenCalled();
});


import { ManagedQuestionModal } from "../src/ui/manage-modals";
import { appendManagedQuestion, createSubjectBank } from "../src/core/managed-question";
import { parseQuestionFile } from "../src/core/question-parser";
import { MAX_FOLLOW_UPS } from "../src/core/follow-up";
import { readKeywordMeaning, updateKeywordMeaning } from "../src/core/keyword-note";

describe("manual question follow-up selection", () => {
  function editor(questions) {
    const save = vi.fn().mockResolvedValue(undefined);
    const modal = new ManagedQuestionModal({}, ["과목"], "키워드", null, new Map(), save, questions);
    modal.onOpen();
    const inputs = modal.contentEl.children.filter(child => child.tag === "input");
    inputs[1].handlers.get("change")("핵심");
    const areas = modal.contentEl.children.filter(child => child.tag === "textarea");
    areas[0].handlers.get("change")("새 질문"); areas[1].handlers.get("change")("새 정답");
    return { modal, save, search: inputs.at(-1).handlers.get("change"), submit: () => modal.contentEl.find("저장").handlers.get("click")() };
  }
  const other = { ...question, id: "mia-q-other", heading: "연결 질문", subject: "다른 과목", filePath: "다른 과목/문제은행.md" };
  it("searches, selects, deselects and writes cross-subject links into the saved bank", async () => {
    const ui = editor([other, { ...other, id: "mia-q-second", heading: "두 번째" }]);
    ui.search("연결 질문");
    expect(ui.modal.contentEl.find("다른 과목 · 두 번째")).toBeUndefined();
    ui.modal.contentEl.find("다른 과목 · 연결 질문").click();
    ui.search("검색 결과 없음");
    expect(ui.modal.contentEl.find("다른 과목 · 연결 질문 · 선택 해제")).toBeDefined();
    ui.modal.contentEl.find("다른 과목 · 연결 질문 · 선택 해제").click();
    ui.search("연결 질문"); ui.modal.contentEl.find("다른 과목 · 연결 질문").click();
    await ui.submit();
    const draft = ui.save.mock.calls[0][0];
    expect(draft.followUpLinks).toEqual(["[[다른 과목/문제은행#^mia-q-other|연결 질문]]"]);
    const bank = appendManagedQuestion(createSubjectBank("과목"), draft, "mia-q-new");
    expect(parseQuestionFile("과목/문제은행.md", bank).questions[0].followUpIds).toEqual(["mia-q-other"]);
  });
  it("allows saving with no follow-ups and caps selections at the supported limit", async () => {
    const empty = editor([]); await empty.submit();
    expect(empty.save).toHaveBeenCalledWith(expect.objectContaining({ followUpLinks: [] }));
    const ui = editor(Array.from({ length: MAX_FOLLOW_UPS + 1 }, (_, i) => ({ ...other, id: `mia-q-${i}`, heading: `질문 ${i}` })));
    for (let i = 0; i < MAX_FOLLOW_UPS; i++) ui.modal.contentEl.find(`다른 과목 · 질문 ${i}`).click();
    expect(ui.modal.contentEl.find(`다른 과목 · 질문 ${MAX_FOLLOW_UPS}`).disabled).toBe(true);
    await ui.submit(); expect(ui.save.mock.calls[0][0].followUpLinks).toHaveLength(MAX_FOLLOW_UPS);
  });
  it("keeps existing links untouched when editing an existing question", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const modal = new ManagedQuestionModal({}, ["과목"], "키워드", question, new Map(), save, [other]);
    modal.onOpen(); await modal.contentEl.find("저장").handlers.get("click")();
    expect(save.mock.calls[0][0].followUpLinks).toBeUndefined();
  });
  it("offers question deletion only when editing an existing question with a delete handler", () => {
    const onDelete = vi.fn();
    const editing = new ManagedQuestionModal({}, ["과목"], "키워드", question, new Map(), vi.fn(), [], undefined, undefined, undefined, [], onDelete);
    editing.onOpen();
    editing.contentEl.find("질문 삭제…").click();
    expect(editing.close).toHaveBeenCalled();
    expect(onDelete).toHaveBeenCalledTimes(1);
    const creating = new ManagedQuestionModal({}, ["과목"], "키워드", null, new Map(), vi.fn(), [], undefined, undefined, undefined, [], onDelete);
    creating.onOpen();
    expect(creating.contentEl.find("질문 삭제…")).toBeUndefined();
    const withoutHandler = new ManagedQuestionModal({}, ["과목"], "키워드", question, new Map(), vi.fn(), []);
    withoutHandler.onOpen();
    expect(withoutHandler.contentEl.find("질문 삭제…")).toBeUndefined();
  });
});


describe("preview question-only markdown", () => {
  it.each(["$E=mc^2$", "$\\frac{a}{b}$"])("renders the matching title once: %s", async text => {
    const render = vi.spyOn(MarkdownRenderer, "render");
    try {
      const modal = new QuestionPreviewModal({}, { ...question, heading: text, questionMarkdown: text }, vi.fn(), vi.fn(), { size: "large" });
      await modal.onOpen();
      const calls = render.mock.calls.filter(call => call[1] === text);
      expect(calls).toHaveLength(1);
      expect(calls[0][2].tag).toBe("h3");
      expect(calls[0][3]).toBe(question.filePath);
    } finally { render.mockRestore(); }
  });
});

describe("keyword meaning dialog lifetime", () => {
  async function creationDialog(target, entries = {}) {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const root = { children: Object.entries(entries).filter(([path]) => !path.includes("/"))
      .map(([name, file]) => Object.assign(file, { name, children: file.children ?? [] })) };
    const file = new TFile();
    const vault = {
      getRoot: () => root,
      getAbstractFileByPath: path => entries[path],
      createFolder: vi.fn(async path => { entries[path] = new TFolder(); }),
      create: vi.fn().mockResolvedValue(file),
    };
    const openFile = vi.fn();
    const app = { vault, metadataCache: { getFirstLinkpathDest: () => null }, workspace: { getLeaf: () => ({ openFile }) } };
    const modal = new KeywordMeaningModal(app, target, "재료", "source.md", "개념/레시피");
    await modal.onOpen();
    await modal.contentEl.find("의미 노트 만들기").handlers.get("click")();
    return { file, vault, openFile, modal };
  }

  it("creates parent folders and the standard meaning note", async () => {
    const { file, vault, openFile } = await creationDialog("재료");
    expect(vault.createFolder.mock.calls).toEqual([["개념"], ["개념/레시피"]]);
    expect(vault.create).toHaveBeenCalledExactlyOnceWith("개념/레시피/재료.md", createKeywordNote("재료", ""));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(file);
  });

  it("opens an existing exact vault file even before the metadata cache resolves it", async () => {
    const existing = new TFile();
    const { vault, openFile } = await creationDialog("재료.md", { "재료.md": existing });
    expect(vault.create).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalledExactlyOnceWith(existing);
  });

  it.each([
    ["../재료", {}],
    ["notes/재료", { Notes: new TFolder() }],
    ["개념/재료", { 개념: new TFile() }],
    ["재료.md", { "재료.md": new TFolder() }],
  ])("leaves the vault untouched on invalid or conflicting path %s", async (target, entries) => {
    const { vault, openFile, modal } = await creationDialog(target, entries);
    expect(vault.createFolder).not.toHaveBeenCalled();
    expect(vault.create).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
    expect(modal.contentEl.find("의미 노트 만들기").disabled).toBe(false);
  });
  it.each(["png", "pdf"])("explains a linked %s attachment without reading it or offering note creation", async extension => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const target = `자료.${extension}`;
    const getFirstLinkpathDest = vi.fn(() => ({ path: `첨부/${target}`, extension }));
    const cachedRead = vi.fn().mockResolvedValue("첨부 내용");
    const modal = new KeywordMeaningModal({ metadataCache: { getFirstLinkpathDest }, vault: { cachedRead } },
      target, "자료", "source.md", "keywords");
    await modal.onOpen();
    expect(cachedRead).not.toHaveBeenCalled();
    expect(modal.contentEl.find("이 링크는 노트가 아닌 파일을 가리킵니다.")).toBeDefined();
    expect(modal.contentEl.find("의미 노트 만들기")).toBeUndefined();
    expect(modal.contentEl.find("키워드 노트 열기")).toBeUndefined();
  });

  it("resolves an anchored keyword preview using its note path and source file", async () => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const file = { path: "keywords/키워드.md", extension: "md" };
    const getFirstLinkpathDest = vi.fn(target => target === "키워드" ? file : null);
    const cachedRead = vi.fn().mockResolvedValue("뜻");
    const modal = new KeywordMeaningModal({ metadataCache: { getFirstLinkpathDest }, vault: { cachedRead } },
      "키워드#정의", "키워드", "source.md", "keywords");
    await modal.onOpen();
    expect(getFirstLinkpathDest).toHaveBeenCalledExactlyOnceWith("키워드", "source.md");
    expect(cachedRead).toHaveBeenCalledExactlyOnceWith(file);
    expect(modal.contentEl.find("키워드 노트 열기")).toBeDefined();
  });

  it("shows only the keyword and its meaning, not the note's link list", async () => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const file = { path: "keywords/기류.md", extension: "md" };
    const note = "# 기류\n\n## 의미\n\n단위 시간에 단면을 통과하는 재료량이다.\n\n## 연결\n\n- [[지리학#^q61|Q61. 자기 쌍극자]]\n";
    const app = { metadataCache: { getFirstLinkpathDest: () => file }, vault: { cachedRead: async () => note } };
    const render = vi.spyOn(MarkdownRenderer, "render");
    try {
      const modal = new KeywordMeaningModal(app, "기류", "기류", "source.md", "keywords");
      await modal.onOpen();
      expect(render).toHaveBeenCalledOnce();
      expect(render.mock.calls[0][1]).toBe("단위 시간에 단면을 통과하는 재료량이다.");
      expect(modal.contentEl.find("의미")).toBeDefined();
      expect(modal.contentEl.find("닫기")).toBeDefined();
      expect(modal.contentEl.find("키워드 노트 열기")).toBeDefined();
    } finally { render.mockRestore(); }
  });
  it("explains an empty meaning instead of rendering the link list", async () => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const note = "# 기류\n\n## 의미\n\n\n## 연결\n\n- [[문제]]\n";
    const app = { metadataCache: { getFirstLinkpathDest: () => ({ path: "k/기류.md", extension: "md" }) }, vault: { cachedRead: async () => note } };
    const render = vi.spyOn(MarkdownRenderer, "render");
    try {
      const modal = new KeywordMeaningModal(app, "기류", "기류", "source.md", "keywords");
      await modal.onOpen();
      expect(render).not.toHaveBeenCalled();
      expect(modal.contentEl.find("아직 의미가 적혀 있지 않습니다. 편집에서 의미를 적으면 여기에 보입니다.")).toBeDefined();
    } finally { render.mockRestore(); }
  });
  it.each([false, true])("ignores a read completing after close (failure=%s)", async fail => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    let finish;
    const app = { metadataCache: { getFirstLinkpathDest: () => ({ path: "keyword.md", extension: "md" }) }, vault: {
      cachedRead: () => new Promise((resolve, reject) => { finish = () => fail ? reject(Error("read failed")) : resolve("meaning"); }),
    } };
    const render = vi.spyOn(MarkdownRenderer, "render");
    try {
      const modal = new KeywordMeaningModal(app, "keyword", "키워드", "source.md", "keywords");
      const pending = modal.onOpen(); modal.onClose(); finish(); await pending;
      expect(render).not.toHaveBeenCalled();
      expect(modal.contentEl.children).toHaveLength(0);
    } finally { render.mockRestore(); }
  });
  it("does not append controls after a closed dialog's slow renderer finishes", async () => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    let finish;
    const app = { metadataCache: { getFirstLinkpathDest: () => ({ path: "keyword.md", extension: "md" }) }, vault: { cachedRead: async () => "meaning" } };
    const render = vi.spyOn(MarkdownRenderer, "render").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    try {
      const modal = new KeywordMeaningModal(app, "keyword", "키워드", "source.md", "keywords");
      const pending = modal.onOpen(); await Promise.resolve(); modal.onClose(); finish(); await pending;
      expect(modal.contentEl.children).toHaveLength(0);
    } finally { render.mockRestore(); }
  });
  it("still renders a readable note and reports an active read failure", async () => {
    const { KeywordMeaningModal } = await import("../src/ui/keyword-modal");
    const cachedRead = vi.fn().mockResolvedValueOnce("meaning").mockRejectedValueOnce(Error("read failed"));
    const app = { metadataCache: { getFirstLinkpathDest: () => ({ path: "keyword.md", extension: "md" }) }, vault: { cachedRead } };
    const modal = new KeywordMeaningModal(app, "keyword", "키워드", "source.md", "keywords");
    await modal.onOpen(); expect(modal.contentEl.find("키워드 노트 열기")).toBeDefined(); modal.onClose();
    await modal.onOpen(); expect(modal.contentEl.find("키워드 노트를 읽지 못했습니다: read failed")).toBeDefined();
  });
});

it.each([1, 2])("reports invalid keyword input and permits correction without losing the question (field=%s)", async fieldIndex => {
  const { ManagedQuestionModal } = await import("../src/ui/manage-modals");
  const save = vi.fn().mockResolvedValue(undefined);
  const modal = new ManagedQuestionModal({}, ["과목"], "키워드", question, new Map(), save);
  modal.onOpen();
  const inputs = modal.contentEl.children.filter(child => child.tag === "input");
  inputs[fieldIndex].handlers.get("change")("잘못된\u0001키워드");
  const button = modal.contentEl.find("저장");
  await expect(button.handlers.get("click")()).resolves.toBeUndefined();
  expect(save).not.toHaveBeenCalled(); expect(modal.close).not.toHaveBeenCalled(); expect(button.disabled).toBe(false);
  inputs[fieldIndex].handlers.get("change")("정상키워드");
  await button.handlers.get("click")();
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0]).toMatchObject({ questionMarkdown: "문제", answerMarkdown: "정답" });
  expect(modal.close).toHaveBeenCalledOnce();
});

it("shows question saving progress, blocks duplicate submission and keeps failure guidance for retry", async () => {
  const { ManagedQuestionModal } = await import("../src/ui/manage-modals");
  let fail;
  const save = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; })).mockResolvedValue(undefined);
  const modal = new ManagedQuestionModal({}, ["과목"], "키워드", question, new Map(), save);
  modal.onOpen();
  const button = modal.contentEl.find("저장");
  const pending = button.handlers.get("click")();
  expect(button.disabled).toBe(true);
  expect(modal.contentEl.find("질문을 저장하고 있습니다…")).toBeDefined();
  await button.handlers.get("click")();
  expect(save).toHaveBeenCalledOnce();
  fail(Error("쓰기 권한이 없습니다")); await pending;
  expect(modal.contentEl.find("저장하지 못했습니다: 쓰기 권한이 없습니다. 입력 내용은 유지되었습니다. 원인을 확인한 뒤 다시 저장해 주세요.")).toBeDefined();
  expect(button.disabled).toBe(false); expect(modal.close).not.toHaveBeenCalled();
  await button.handlers.get("click")();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
  expect(modal.close).toHaveBeenCalledOnce();
});

it("keeps a first-question draft and identifies the missing keyword before submitting its new subject", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const modal = new ManagedQuestionModal({}, [], "MIA/키워드", null, new Map(), save);
  modal.onOpen();
  const inputs = modal.contentEl.children.filter(child => child.tag === "input");
  const areas = modal.contentEl.children.filter(child => child.tag === "textarea");
  inputs[0].handlers.get("change")("첫 과목");
  areas[0].handlers.get("change")("첫 질문");
  areas[1].handlers.get("change")("첫 정답");
  const button = modal.contentEl.find("저장");
  await button.handlers.get("click")();
  expect(save).not.toHaveBeenCalled();
  expect(modal.contentEl.find("핵심 키워드를 하나 이상 입력하세요. 입력 내용은 유지됩니다.")).toBeDefined();
  inputs[1].handlers.get("change")("첫 키워드");
  await button.handlers.get("click")();
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ subject: "첫 과목", questionMarkdown: "첫 질문", answerMarkdown: "첫 정답" }));
});

describe("source-free reading surfaces", () => {
  it.each(["preview", "detail"])("hides attributed footers in %s while keeping saved content", async surface => {
    const source = "\n\n---\n원문: [[과목/원본|링크]] · &lt;09. 단원명&gt;";
    const record = { ...question, questionMarkdown: "검증 질문" + source, answerMarkdown: "검증 답안" + source };
    const before = structuredClone(record);
    const modal = surface === "preview"
      ? new QuestionPreviewModal({}, record, vi.fn(), vi.fn(), { size: "large" })
      : new QuestionDetailModal({}, record, undefined, [], new Map(), {});
    await modal.onOpen();
    const content = element => [element.text, ...element.children.map(content)].join("\n");
    expect(content(modal.contentEl)).toContain("검증 질문");
    expect(content(modal.contentEl)).toContain("검증 답안");
    expect(content(modal.contentEl)).not.toContain("원문");
    expect(content(modal.contentEl)).not.toContain("단원명");
    expect(record).toEqual(before);
  });
});


it("cancels a session edit without submitting and invokes the return callback after modal focus restoration", async () => {
  const save=vi.fn(), returned=vi.fn();
  const modal=new ManagedQuestionModal({},["과목"],"키워드",question,new Map(),save,[],returned);
  modal.onOpen();
  modal.contentEl.children.filter(child=>child.tag==="textarea")[0].handlers.get("change")("버릴 초안");
  modal.contentEl.find("취소하고 학습으로 돌아가기").click();
  expect(save).not.toHaveBeenCalled();expect(modal.close).toHaveBeenCalledOnce();
  modal.onClose();expect(returned).not.toHaveBeenCalled();await Promise.resolve();expect(returned).toHaveBeenCalledOnce();
});

it("locks draft inputs during a pending save and restores them after failure for retry",async()=>{
  let reject;const save=vi.fn(()=>new Promise((_resolve,r)=>{reject=r;}));
  const modal=new ManagedQuestionModal({},["과목"],"키워드",question,new Map(),save,[],()=>{});modal.onOpen();
  const fields=modal.contentEl.querySelectorAll("input, textarea, select"), original=fields.map(f=>f.disabled);
  const saveButton=modal.contentEl.find("저장"),pending=saveButton.handlers.get("click")();
  expect(fields.every(f=>f.disabled)).toBe(true);expect(modal.contentEl.find("취소하고 학습으로 돌아가기").disabled).toBe(true);
  ManagedQuestionModal.prototype.close.call(modal);expect(modal.close).not.toHaveBeenCalled();
  reject(Error("disk full"));await pending;
  expect(fields.map(f=>f.disabled)).toEqual(original);expect(modal.contentEl.find("취소하고 학습으로 돌아가기").disabled).toBe(false);
});

describe("keyword meaning preservation while editing a question", () => {
  const refs = ["평균", "중앙값", "범위"].map(label => ({
    target: `키워드/${label}`, label, raw: `[[키워드/${label}|${label}]]`,
  }));
  const notes = ["첫 줄\n둘째 줄\n\n끝 문단", "다른 키워드 의미", "보조 첫 줄\n보조 둘째 줄"];
  const note = (label, meaning) => `# ${label}\r\n\r\n## 의미\r\n\r\n${meaning.replaceAll("\n", "\r\n")}\r\n\r\n## 연결\r\n\r\n보존할 메모\r\n`;
  function editor(core = refs.slice(0, 2), sub = [], creating = false, loadMeaning) {
    const original = new Map(refs.map(({ target, label }, index) => [target, note(label, notes[index])]));
    const disk = new Map(original);
    const meanings = new Map([...core, ...sub].map(({ target }) => [target, readKeywordMeaning(disk.get(target))]));
    const save = vi.fn(async draft => {
      for (const { target, label, meaning, preserveExistingWhenEmpty } of draft.keywordMeanings) {
        const existing = disk.get(target);
        if (existing && preserveExistingWhenEmpty && !meaning) continue;
        disk.set(target, existing ? updateKeywordMeaning(existing, label, meaning) : note(label, meaning));
      }
    });
    const modal = new ManagedQuestionModal({}, ["통계이론"], "키워드",
      creating ? null : { ...question, subject: "통계이론", coreKeywords: core, subKeywords: sub }, meanings, save, [], undefined, loadMeaning);
    modal.onOpen();
    const inputs = modal.contentEl.children.filter(child => child.tag === "input");
    const areas = modal.contentEl.children.filter(child => child.tag === "textarea");
    if (creating) {
      areas[0].handlers.get("change")("대표값은 무엇인가요?");
      areas[1].handlers.get("change")("자료를 대표하는 값입니다.");
    }
    const groups = modal.contentEl.children.filter(child => child.cls === "mia-keyword-meanings");
    const fields = (group = 0) => groups[group].querySelectorAll("textarea");
    const nameInput = (value, group = 0, blur = true) => {
      const input = inputs[group + 1];
      input.handlers.get("change")(value);
      if (blur) input.handlers.get("blur")();
    };
    const edit = (index, value, group = 0) => fields(group)[index].handlers.get("change")(value);
    return { modal, disk, original, save, fields, nameInput, edit, submit: () => modal.contentEl.find("저장").handlers.get("click")() };
  }

  it("does not send a meaning change when only the answer changes", async () => {
    const ui = editor();
    ui.modal.answer = "질문의 정답만 수정";
    await ui.submit();
    expect(ui.save.mock.calls[0][0].keywordMeanings).toEqual([]);
    expect(ui.disk).toEqual(ui.original);
  });

  it("preserves a meaning updated externally while the question editor was open", async () => {
    const ui = editor([refs[0]]);
    const external = note(refs[0].label, "외부에서 갱신한 의미");
    ui.disk.set(refs[0].target, external);
    await ui.submit();
    expect(ui.disk.get(refs[0].target)).toBe(external);
  });

  it.each([2, 3])("writes only the edited multiline meaning with %i keywords", async count => {
    const ui = editor(refs.slice(0, count));
    expect(ui.fields().map(field => field.value)).toEqual(notes.slice(0, count));
    expect(ui.fields().map(field => field.attributes["aria-label"])).toEqual(refs.slice(0, count).map(ref => `${ref.label} 의미`));
    const meaning = "새 첫 줄\n새 둘째 줄\n\n새 문단";
    ui.edit(0, meaning);
    await ui.submit();
    expect(ui.save.mock.calls[0][0].keywordMeanings).toEqual([{ target: refs[0].target, label: refs[0].label, meaning }]);
    expect(readKeywordMeaning(ui.disk.get(refs[0].target))).toBe(meaning);
    for (const { target } of refs.slice(1)) expect(ui.disk.get(target)).toBe(ui.original.get(target));
  });

  it("keeps edits with their targets after reordering, removing, and adding keywords on blur", async () => {
    const ui = editor();
    const initial = ui.fields();
    ui.edit(0, "평균 초안");
    ui.edit(1, "중앙값 초안");
    ui.nameInput("중앙값, 평균", 0, false);
    expect(ui.fields()).toEqual(initial);
    ui.nameInput("중앙값, 평균");
    expect(ui.fields().map(field => field.value)).toEqual(["중앙값 초안", "평균 초안"]);
    ui.nameInput("범위, 중앙값");
    expect(ui.fields().map(field => field.value)).toEqual(["", "중앙값 초안"]);
    await ui.submit();
    expect(ui.save.mock.calls[0][0].keywordMeanings).toEqual([{ target: refs[1].target, label: refs[1].label, meaning: "중앙값 초안" }]);
    expect(ui.disk.get(refs[0].target)).toBe(ui.original.get(refs[0].target));
  });

  it("preserves unedited multiline auxiliary meanings and allows an explicit clear", async () => {
    const ui = editor([refs[0]], [refs[2]]);
    expect(ui.fields(1)[0].value).toBe(notes[2]);
    ui.edit(0, "");
    await ui.submit();
    expect(ui.save.mock.calls[0][0].keywordMeanings).toEqual([{ target: refs[0].target, label: refs[0].label, meaning: "" }]);
    expect(ui.disk.get(refs[2].target)).toBe(ui.original.get(refs[2].target));
  });

  it("previews a reused note on create and preserves it if the new meaning is left empty", async () => {
    const ui = editor([], [], true, async ({ target }) => notes[refs.findIndex(ref => ref.target === target)] ?? "");
    expect(ui.fields()).toHaveLength(0);
    ui.nameInput("평균, 사분위수, 범위");
    await vi.waitFor(() => expect(ui.fields()[0].value).toBe(notes[0]));
    expect(ui.fields().map(field => field.value)).toEqual([notes[0], "", notes[2]]);
    ui.edit(0, "");
    ui.edit(1, "첫 줄\n새 질문에 쓸 둘째 줄");
    await ui.submit();
    expect(ui.save.mock.calls[0][0].keywordMeanings).toEqual([
      { target: refs[0].target, label: refs[0].label, meaning: "", preserveExistingWhenEmpty: true },
      { target: "키워드/사분위수", label: "사분위수", meaning: "첫 줄\n새 질문에 쓸 둘째 줄" },
    ]);
    for (const { target } of refs) expect(ui.disk.get(target)).toBe(ui.original.get(target));
    expect(readKeywordMeaning(ui.disk.get("키워드/사분위수"))).toBe("첫 줄\n새 질문에 쓸 둘째 줄");
  });

  it("locks a meaning field until the existing meaning loads, and keeps it locked if loading fails", async () => {
    let finish;
    const ui = editor([], [], true, ({ target }) => target === refs[0].target
      ? new Promise(resolve => { finish = resolve; })
      : Promise.reject(new Error("읽기 실패")));
    ui.nameInput("평균, 중앙값");
    const [loading, failing] = ui.fields();
    expect(loading.readOnly).toBe(true);
    await vi.waitFor(() => expect(failing.readOnly).toBe(true));
    finish(notes[0]);
    await vi.waitFor(() => expect(ui.fields()[0].readOnly).toBe(false));
    expect(ui.fields()[0].value).toBe(notes[0]);
    expect(ui.fields()[1].readOnly).toBe(true);
  });
});

it("does not present the FSRS log's previous-review timestamp as a scheduled due date", async () => {
  const { FsrsService } = await import("../src/core/fsrs-service");
  const scheduler = new FsrsService({ targetRetention: .9, maximumIntervalDays: 36500 });
  const initial = scheduler.rate(undefined, 4, new Date("2026-11-01T00:00:00Z"), "base");
  const saved = scheduler.rate(initial, 3, new Date("2026-11-09T00:00:00Z"), "base");
  const before = structuredClone(saved);
  // Upstream log.due is Nov 1 (last review), not the Nov 9 preceding reservation.
  expect(saved.history.at(-1).due).toBe("2026-11-01T00:00:00.000Z");
  const modal = new QuestionDetailModal({}, question, saved, [], new Map(), {});
  await modal.onOpen();
  const content = element => [element.text, ...element.children.map(content)].join("\n");
  expect(content(modal.contentEl)).not.toContain("당시 예정");
  expect(content(modal.contentEl)).toContain("계산 기준");
  expect(saved).toEqual(before);
});

describe("질문 편집 창의 원문 표기", () => {
  const sourced = { ...question, answerMarkdown: "정답 본문\n\n---\n원문: [[자료/지리 12|지리 12]] · <1장 개요>" };
  const open = () => {
    const save = vi.fn(async () => {});
    const modal = new ManagedQuestionModal({}, ["과목"], "키워드", sourced, new Map(), save);
    modal.onOpen();
    const answer = modal.contentEl.children.filter(child => child.tag === "textarea")[1];
    return { modal, save, answer, submit: () => modal.contentEl.find("저장").handlers.get("click")() };
  };
  it("답 끝 원문 줄을 편집 칸에 보이지 않고, 고치지 않고 저장하면 원래 답을 그대로 보낸다", async () => {
    const ui = open();
    expect(ui.answer.value).toBe("정답 본문");
    await ui.submit();
    expect(ui.save.mock.calls[0][0].answerMarkdown).toBe(sourced.answerMarkdown);
  });
  it("본문을 고쳐도 원문 줄은 뒤에 그대로 붙는다", async () => {
    const ui = open();
    ui.answer.handlers.get("change")("고친 본문");
    await ui.submit();
    expect(ui.save.mock.calls[0][0].answerMarkdown).toBe("고친 본문\n\n---\n원문: [[자료/지리 12|지리 12]] · <1장 개요>");
  });
});

describe("질문 편집 창의 문제 번호", () => {
  const numbered = { ...question, heading: "Q12. 위도란?", questionMarkdown: "Q12. 위도란?", answerMarkdown: "A12. 적도에서 잰 각도\n\n---\n원문: [[자료/지리 12|지리 12]] · <1장 개요>" };
  const open = (existing = numbered) => {
    const save = vi.fn(async () => {});
    const modal = new ManagedQuestionModal({}, ["과목"], "키워드", existing, new Map([["키워드", ""]]), save);
    modal.onOpen();
    const [questionInput, answer] = modal.contentEl.children.filter(child => child.tag === "textarea");
    const number = modal.contentEl.children.find(child => child.cls === "mia-editor-number").children[0];
    const type = (input, value) => input.handlers.get("change")(value);
    const submit = async () => { await modal.contentEl.find("저장").handlers.get("click")(); return save.mock.calls[0]?.[0]; };
    return { modal, save, number, questionInput, answer, type, submit };
  };

  it("질문·정답 칸에는 본문만 보이고, 고치지 않고 저장하면 원래 글을 그대로 보낸다", async () => {
    const ui = open();
    expect([ui.number.value, ui.questionInput.value, ui.answer.value]).toEqual(["12", "위도란?", "적도에서 잰 각도"]);
    expect(await ui.submit()).toMatchObject({ questionMarkdown: numbered.questionMarkdown, answerMarkdown: numbered.answerMarkdown });
  });
  it("본문만 고쳐도 번호가 남는다", async () => {
    const ui = open();
    ui.type(ui.questionInput, "위도의 뜻은?"); ui.type(ui.answer, "적도 기준 각도");
    expect(await ui.submit()).toMatchObject({ questionMarkdown: "Q12. 위도의 뜻은?", answerMarkdown: "A12. 적도 기준 각도\n\n---\n원문: [[자료/지리 12|지리 12]] · <1장 개요>" });
  });
  it("번호 칸을 고치면 질문과 정답 번호가 함께 바뀌고, 비우면 둘 다 빠진다", async () => {
    const changed = open(); changed.type(changed.number, "13-1");
    expect(await changed.submit()).toMatchObject({ questionMarkdown: "Q13-1. 위도란?", answerMarkdown: expect.stringMatching(/^A13-1\. 적도에서/) });
    const cleared = open(); cleared.type(cleared.number, "");
    expect(await cleared.submit()).toMatchObject({ questionMarkdown: "위도란?", answerMarkdown: expect.stringMatching(/^적도에서/) });
  });
  it("새 질문은 번호 칸의 번호를 붙이고, 본문에 같은 번호를 또 적어도 한 번만 저장한다", async () => {
    const ui = open(null);
    ui.type(ui.modal.contentEl.children.filter(child => child.tag === "input")[1], "핵심");
    ui.type(ui.number, "Q5"); ui.type(ui.questionInput, "Q5. 경도란?"); ui.type(ui.answer, "본초 자오선에서 잰 각도");
    expect(await ui.submit()).toMatchObject({ questionMarkdown: "Q5. 경도란?", answerMarkdown: "본초 자오선에서 잰 각도" });
  });
  it("번호가 아닌 값은 저장하지 않고 안내한다", async () => {
    const ui = open(); ui.type(ui.number, "열둘");
    expect(await ui.submit()).toBeUndefined();
    expect(ui.modal.contentEl.find("문제 번호는 12 또는 12-1처럼 숫자로 입력하세요. 입력 내용은 유지됩니다.")).toBeDefined();
  });
  it.each(["preview", "detail"])("%s 화면은 번호를 제목 앞에 한 번만 따로 보여 준다", async surface => {
    const modal = surface === "preview"
      ? new QuestionPreviewModal({}, numbered, vi.fn(), vi.fn(), { size: "large" })
      : new QuestionDetailModal({}, numbered, undefined, [], new Map(), {});
    await modal.onOpen();
    const all = element => [element, ...element.children.flatMap(all)];
    const elements = [...all(modal.titleEl), ...all(modal.contentEl)];
    expect(elements.filter(element => element.cls === "mia-question-number").map(element => element.text)).toEqual(["Q12 "]);
    expect(elements.some(element => /[QA]12\./.test(element.text))).toBe(false);
    expect(elements.some(element => element.text === "적도에서 잰 각도")).toBe(true);
  });
});
