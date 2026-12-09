import { afterEach, describe, expect, it, vi } from "vitest";
import { QuestionIndex, QuestionIndexInternals } from "../src/services/question-index";
import type { App, TAbstractFile, TFile } from "obsidian";

const bank = (id: string) => `### 문제\n\n> [!question] 문제\n> 질문\n\n^${id}\n\n#### 정답\n\n정답`;

function harness(roots: string[], keywordFolder: string) {
  const events = new Map<string, (file: TAbstractFile, oldPath?: string) => void>();
  const files = new Map<string, TFile>();
  const contents = new Map<string, string>();
  const reads: string[] = [];
  const app = { vault: {
    getMarkdownFiles: () => [...files.values()],
    cachedRead: async (file: TFile) => { reads.push(file.path); return contents.get(file.path) ?? ""; },
    on: (name: string, callback: (file: TAbstractFile, oldPath?: string) => void) => { events.set(name, callback); return { name }; },
    offref: () => {},
  } };
  const add = (path: string, text: string) => {
    const file = { path, extension: "md" } as TFile;
    files.set(path, file);
    contents.set(path, text);
    return file;
  };
  const index = new QuestionIndex(app as unknown as App, () => roots, undefined, () => [keywordFolder]);
  return { index, add, reads, events };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("문제 색인에서 키워드 폴더 건너뛰기", () => {
  it("시작할 때 키워드 노트는 읽지 않고 문제 노트만 읽는다", async () => {
    const run = harness(["면접"], "면접/MIA/키워드");
    run.add("면접/지리학/문제.md", bank("mia-q-geo"));
    for (let n = 0; n < 50; n += 1) run.add(`면접/MIA/키워드/개념${n}.md`, "뜻");
    await run.index.start();
    expect(run.reads).toEqual(["면접/지리학/문제.md"]);
    expect(run.index.registered.map(question => question.id)).toEqual(["mia-q-geo"]);
  });

  it("키워드 노트가 바뀌어도 다시 읽지 않고, 키워드 폴더로 옮긴 문제 노트는 목록에서 빠진다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness(["면접"], "면접/MIA/키워드");
    const question = run.add("면접/지리학/문제.md", bank("mia-q-geo"));
    await run.index.start();
    run.reads.length = 0;
    run.events.get("modify")!(run.add("면접/MIA/키워드/새개념.md", "뜻"));
    await vi.advanceTimersByTimeAsync(200);
    expect(run.reads).toEqual([]);
    const moved = { ...question, path: "면접/MIA/키워드/문제.md" } as TFile;
    run.events.get("rename")!(moved, "면접/지리학/문제.md");
    await vi.advanceTimersByTimeAsync(200);
    expect(run.index.registered).toEqual([]);
  });

  it("문제 폴더 전체를 쓸 때도 키워드 폴더는 건너뛴다", async () => {
    const run = harness([], "MIA/키워드");
    run.add("지리학/문제.md", bank("mia-q-geo"));
    run.add("MIA/키워드/개념.md", "뜻");
    await run.index.start();
    expect(run.reads).toEqual(["지리학/문제.md"]);
  });

  it("키워드 폴더가 문제 폴더와 같거나 그 위 폴더면 아무것도 빼지 않는다", () => {
    const { isIndexedPath } = QuestionIndexInternals;
    expect(isIndexedPath("면접/a.md", ["면접"], ["면접"])).toBe(true);
    expect(isIndexedPath("면접/a.md", ["면접"], [""])).toBe(true);
    expect(isIndexedPath("자료/면접/a.md", ["자료/면접"], ["자료"])).toBe(true);
    expect(isIndexedPath("면접/키워드/a.md", ["면접"], ["/면접/키워드/"])).toBe(false);
    expect(isIndexedPath("면접/키워드집/a.md", ["면접"], ["면접/키워드"])).toBe(true);
  });
});
