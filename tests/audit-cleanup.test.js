import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile, TFolder } from "obsidian";
import { readKeywordDisplayMeaning } from "../src/core/keyword-note";
import { appendManagedQuestion, createSubjectBank } from "../src/core/managed-question";
import { parseQuestionFile } from "../src/core/question-parser";
import { QuestionOperations } from "../src/services/question-operations";
import { KeywordMeaningModal } from "../src/ui/keyword-modal";
import { ManagedQuestionModal } from "../src/ui/manage-modals";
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

it("작업 공간에서 다른 큐를 복원하면 같은 문제의 정답 수정 경고도 사라진다", async () => {
  const { view, root } = await renderLayoutCase({ revealed: false });
  const warning = "정답 수정 후에도 기존 평가는 유지됩니다";
  view.changedGradedAnswers.add("q");
  view.render();
  expect(root.textContent).toContain(warning);

  await view.setState({ route: "study", queue: ["q", "related"], queueIndex: 0, sessionMode: "recall" }, {});

  expect(view.getState().queue).toEqual(["q", "related"]);
  expect(root.textContent).not.toContain(warning);
});

it("다른 세션을 이어갈 때 이전 저장 상태를 비우고 저장된 건너뛰기 목록을 복원한다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  const { studyUi, fsrs } = view.plugin;
  view.sessionSavedStates.set("q", fsrs.rate(undefined, 3));
  view.sessionSkipped.add("q");
  await studyUi.saveResume({
    queue: ["related"], seed: ["related"], skipped: ["related"], queueIndex: 0,
    answerVisible: false, sessionMode: "recall", updatedAt: new Date().toISOString(),
  });

  await view.resumeStudy();

  expect(view.getState().queue).toEqual(["related"]);
  expect(view.sessionSavedStates.size).toBe(0);
  expect([...view.sessionSkipped]).toEqual(["related"]);
});

it("건너뛰기로 이미 평가한 위치에 도착하면 정답이 펼쳐진다", async () => {
  const { view } = await renderLayoutCase({ revealed: false });
  await view.setState({ route: "study", queue: ["q", "related"], queueIndex: 0, sessionMode: "recall" }, {});
  view.sessionAttempts.set(1, { id: "related", grade: 3 });
  expect(view.getState().answerVisible).toBe(false);

  view.skipQuestion();

  expect(view.getState()).toMatchObject({ queueIndex: 1, answerVisible: true });
});

it("직접 작성한 키워드 노트는 제목을 제외한 본문을 의미 창에 표시한다", async () => {
  const heading = "등고선";
  const body = "높이가 같은 점을 이은 선.";
  const markdown = `\uFEFF# ${heading}\n\n${body}\n`;
  const file = Object.assign(new TFile(), { extension: "md", path: "키워드/등고선.md" });
  const app = {
    metadataCache: { getFirstLinkpathDest: () => file },
    vault: { cachedRead: async () => markdown },
  };
  const modal = new KeywordMeaningModal(app, heading, heading, "지리학/문제은행.md", "키워드");

  expect(readKeywordDisplayMeaning(markdown)).toBe(body);
  await modal.onOpen();
  expect(modal.contentEl.querySelector(".mia-keyword-meaning .mia-answer").textContent.trim()).toBe(body);
});

it("키워드 의미 표시는 코드 블록 안의 ## 의미 줄을 섹션으로 보지 않는다", () => {
  const body = "높이가 같은 점을 이은 선.\n\n```md\n## 의미\n```";
  expect(readKeywordDisplayMeaning(`# 등고선\n\n${body}\n`)).toBe(body);
  expect(readKeywordDisplayMeaning("# 등고선\r\n\r\n## 의미\r\n\r\n높이가 같은 점.\r\n\r\n## 연결\r\n")).toBe("높이가 같은 점.");
});

it("문제 편집의 꼬리질문 검색은 한글 조합 중에도 완성된 글자까지 바로 갱신하고 낱자 끝은 건너뛴다", () => {
  const questions = ["등고선", "해안선"].map((heading, index) => ({
    id: `mia-q-geography-${index}`, heading, questionMarkdown: `${heading}의 의미는?`,
    subject: "지리학", filePath: "지리학/문제은행.md", coreKeywords: [], subKeywords: [],
  }));
  const modal = new ManagedQuestionModal({}, [], "키워드", null, new Map(), vi.fn(), questions);
  modal.onOpen();
  const search = modal.contentEl.querySelector('input[type="search"]');
  const results = modal.contentEl.querySelector(".mia-follow-up-picker");
  const originalButtons = [...results.querySelectorAll("button")];
  expect(originalButtons).toHaveLength(2);

  search.dispatchEvent(new window.CompositionEvent("compositionstart"));
  // 낱자로 끝나는 순간("등ㄱ")은 결과를 0개로 깜빡이지 않게 그대로 둔다.
  search.value = "등ㄱ";
  search.dispatchEvent(new window.Event("change"));
  expect([...results.querySelectorAll("button")]).toHaveLength(2);
  expect(results.querySelector("button")).toBe(originalButtons[0]);
  // 완성된 글자는 조합이 끝나기 전에도 바로 반영해 한 글자 늦게 따라오지 않는다.
  search.value = "등고";
  search.dispatchEvent(new window.Event("change"));
  expect([...results.querySelectorAll("button")].map(button => button.textContent)).toEqual(["지리학 · 등고선"]);

  search.value = "  등고선  ";
  search.dispatchEvent(new window.CompositionEvent("compositionend"));
  const buttons = [...results.querySelectorAll("button")];
  expect(buttons.map(button => button.textContent)).toEqual(["지리학 · 등고선"]);
  expect(buttons[0]).not.toBe(originalButtons[0]);
});

it("문제 이동 후 과목 노트 갱신이 실패하면 저장 완료와 원인을 전달한다", async () => {
  const originalSubject = "지리학";
  const nextSubject = "통계이론";
  const bankPath = subject => `문제/${subject}/문제은행.md`;
  const entries = new Map();
  const contents = new Map();
  const addEntry = (path, entry) => {
    const parts = path.split("/");
    Object.assign(entry, { path, name: parts.pop() });
    entries.get(parts.join("/"))?.children.push(entry);
    entries.set(path, entry);
    return entry;
  };
  const root = addEntry("", Object.assign(new TFolder(), { children: [] }));
  for (const path of ["문제", `문제/${originalSubject}`, `문제/${nextSubject}`]) {
    addEntry(path, Object.assign(new TFolder(), { children: [] }));
  }
  const draft = {
    subject: originalSubject, questionMarkdown: "지도 축척은 무엇인가?", answerMarkdown: "지도와 실제 거리의 비율.",
    questionType: "정의형", coreKeywords: [], subKeywords: [], keywordMeanings: [],
  };
  const sourcePath = bankPath(originalSubject);
  const nextPath = bankPath(nextSubject);
  const id = "mia-q-scale";
  const source = appendManagedQuestion(createSubjectBank(originalSubject), draft, id);
  for (const [path, content] of [[sourcePath, source], [nextPath, createSubjectBank(nextSubject)]]) {
    addEntry(path, new TFile());
    contents.set(path, content);
  }
  const vault = {
    getRoot: () => root,
    getAbstractFileByPath: path => entries.get(path),
    read: async file => contents.get(file.path),
    process: async (file, update) => {
      const content = update(contents.get(file.path));
      contents.set(file.path, content);
      return content;
    },
  };
  const cause = new Error("과목 노트 쓰기 실패");
  const operations = new QuestionOperations(
    { app: { vault }, managedRoot: "문제", index: { refreshFile: async () => {} } },
    { containsQuestion: () => true, assertWritable: async () => {}, questions: async () => [], sync: async () => { throw cause; } },
    {},
    { validateIncoming: async () => {}, refreshIncoming: vi.fn() },
  );
  const [question] = parseQuestionFile(sourcePath, source).questions;
  const onPersisted = vi.fn();

  await expect(operations.move(question, { ...draft, subject: nextSubject }, onPersisted)).rejects.toMatchObject({
    message: "원본 문제는 저장됐지만 화면·연결 노트 갱신을 완료하지 못했습니다. 입력 내용은 유지됩니다. 다시 저장해 갱신을 재시도하세요. (과목 노트 쓰기 실패)",
    cause,
  });
  expect(onPersisted).toHaveBeenCalledWith(expect.objectContaining({ id, filePath: nextPath }));
  expect(parseQuestionFile(sourcePath, contents.get(sourcePath)).questions).toEqual([]);
  expect(parseQuestionFile(nextPath, contents.get(nextPath)).questions.map(item => item.id)).toEqual([id]);
});
