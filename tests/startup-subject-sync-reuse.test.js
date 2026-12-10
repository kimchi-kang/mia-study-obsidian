import { describe, expect, it, vi } from "vitest";
vi.mock("obsidian", () => ({
  Plugin: class {}, Modal: class {}, ItemView: class {}, PluginSettingTab: class {}, MarkdownView: class {},
  TFile: class {}, TFolder: class {}, Component: class {}, Setting: class {}, Notice: class {}, Platform: { isMobile: true }, normalizePath: path => path,
}));
import { TFile, TFolder } from "obsidian";
import MiaStudyPlugin from "../src/main";
import { QuestionIndex } from "../src/services/question-index";
import { appendManagedQuestion, createSubjectBank } from "../src/core/managed-question";
import { renderSubjectNote } from "../src/core/subject-note";

// 시작할 때 과목 노트 정리는 방금 색인이 읽은 결과를 재사용해 노트를 두 번 읽지 않는다.
const bankPath = "MIA/지리학/문제은행.md", importPath = "MIA/지리학/가져온문제.md", notePath = "MIA/지리학/지리학 노트.md";
const question = (text) => ({ questionMarkdown: text, answerMarkdown: `${text} 정답`, questionType: "정의형", coreKeywords: [], subKeywords: [] });

async function environment() {
  const root = Object.assign(new TFolder(), { path: "", name: "", children: [] });
  const files = new Map([["", root]]), contents = new Map();
  const add = (path, entry) => {
    const parts = path.split("/"), name = parts.pop(), parent = files.get(parts.join("/"));
    Object.assign(entry, { path, name, ...(entry instanceof TFolder ? { children: [] } : { extension: "md" }) });
    parent.children.push(entry); files.set(path, entry); return entry;
  };
  for (const path of ["MIA", "MIA/지리학"]) add(path, new TFolder());
  const write = (path, text) => { contents.set(path, text); add(path, new TFile()); };
  write(bankPath, appendManagedQuestion(createSubjectBank("지리학"), question("하천 지형"), "mia-q-river"));
  write(importPath, appendManagedQuestion("# 가져온 문제\n", question("해안 지형"), "mia-q-coast"));
  write(notePath, renderSubjectNote("지리학", []));
  const vault = {
    getRoot: () => root, getAbstractFileByPath: path => files.get(path), getMarkdownFiles: () => [...files.values()].filter(f => f instanceof TFile),
    cachedRead: vi.fn(async file => contents.get(file.path)), read: vi.fn(async file => contents.get(file.path)),
    createFolder: vi.fn(async path => add(path, new TFolder())),
    create: vi.fn(async (path, text) => { contents.set(path, text); return add(path, new TFile()); }),
    process: vi.fn(async (file, update) => { const text = update(contents.get(file.path)); contents.set(file.path, text); return text; }),
  };
  const plugin = new MiaStudyPlugin();
  plugin.app = { vault, fileManager: {} };
  plugin.store = { settings: { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" }, reviews: {}, getReview: () => undefined };
  plugin.index = new QuestionIndex(plugin.app, () => ["MIA"]);
  await plugin.index.rebuild();
  return { plugin, contents, vault };
}

describe("시작 때 과목 노트 정리", () => {
  it("문제 파일을 다시 읽지 않고, 직접 읽었을 때와 같은 노트를 만든다", async () => {
    const reused = await environment();
    reused.vault.read.mockClear();
    await reused.plugin.syncAllSubjectNotes(false);
    const readPaths = reused.vault.read.mock.calls.map(([file]) => file.path);
    expect(readPaths).not.toContain(bankPath);
    expect(readPaths).not.toContain(importPath);

    const direct = await environment();
    await direct.plugin.syncAllSubjectNotes(true);
    expect(reused.contents.get(notePath)).toBe(direct.contents.get(notePath));
    expect(reused.contents.get(notePath)).toContain("하천 지형");
    expect(reused.contents.get(notePath)).toContain("해안 지형");
  });

  it("직접 실행한 다시 동기화는 문제 파일을 실제로 다시 읽는다", async () => {
    const { plugin, vault } = await environment();
    vault.read.mockClear();
    await plugin.syncAllSubjectNotes(true);
    const readPaths = vault.read.mock.calls.map(([file]) => file.path);
    expect(readPaths).toEqual(expect.arrayContaining([bankPath, importPath]));
  });
});
