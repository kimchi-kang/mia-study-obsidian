import { afterEach, describe, expect, it, vi } from "vitest";
import { QuestionIndex } from "../src/services/question-index";
import { StartupDiagnostics } from "../src/services/startup-diagnostics";
import type { App, TAbstractFile, TFile } from "obsidian";

const bank = (id: string, title = "문제") => `### ${title}\n\n> [!question] 문제\n> 질문\n\n^${id}\n\n#### 정답\n\n정답`;

function harness() {
  const events = new Map<string, (file: TAbstractFile, oldPath?: string) => void>();
  const files = new Map<string, TFile>();
  const contents = new Map<string, string>();
  const app = { vault: {
    getMarkdownFiles: () => [...files.values()],
    cachedRead: async (file: TFile) => contents.get(file.path) ?? "",
    on: (name: string, callback: (file: TAbstractFile, oldPath?: string) => void) => { events.set(name, callback); return { name }; },
    offref: () => {},
  } };
  const add = (path: string, text: string) => {
    const file = { path, extension: "md" } as TFile;
    files.set(path, file);
    contents.set(path, text);
    return file;
  };
  return { index: new QuestionIndex(app as unknown as App, () => ["면접"]), add, events };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("동기화로 파일이 몰릴 때 화면 알림 모으기", () => {
  it("여러 파일이 한꺼번에 바뀌어도 알림은 한 번이고, 목록은 바로 최신이다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness();
    await run.index.start();
    let notified = 0;
    run.index.subscribe(() => { notified += 1; });
    for (let n = 0; n < 20; n += 1) run.events.get("create")!(run.add(`면접/지리학/문제${n}.md`, bank(`mia-q-${n}`)));
    await vi.advanceTimersByTimeAsync(200);
    expect(run.index.registered).toHaveLength(20);
    expect(notified).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(notified).toBe(1);
  });

  it("직접 다시 읽기(편집 저장 등)는 기다리지 않고 바로 알린다", async () => {
    vi.stubGlobal("window", globalThis);
    const run = harness();
    const file = run.add("면접/지리학/문제.md", bank("mia-q-one"));
    await run.index.start();
    let seen = "";
    run.index.subscribe(() => { seen = run.index.questionById("mia-q-one")?.heading ?? ""; });
    run.add(file.path, bank("mia-q-one", "새 제목"));
    await run.index.refreshFile(file);
    expect(seen).toBe("새 제목");
  });

  it("멈춘 뒤에는 모아 둔 알림을 보내지 않는다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness();
    await run.index.start();
    let notified = 0;
    run.index.subscribe(() => { notified += 1; });
    run.events.get("modify")!(run.add("면접/지리학/문제.md", bank("mia-q-one")));
    await vi.advanceTimersByTimeAsync(200);
    run.index.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(notified).toBe(0);
  });
});

describe("시작 상태 확인의 소요 시간", () => {
  const store = () => { const map = new Map<string, unknown>(); return { loadLocalStorage: (key: string) => map.get(key), saveLocalStorage: (key: string, value: unknown) => { map.set(key, value); }, map }; };

  it("문제 찾기 시간과 읽은 노트 수, 과목 노트 정리 시간을 보여 주고 기기에는 저장하지 않는다", async () => {
    const local = store();
    const diagnostics = new StartupDiagnostics(local, "9.9.9");
    diagnostics.record("loaded");
    expect(diagnostics.summary()).not.toContain("이번 시작");
    diagnostics.recordIndexReady(1234, 21, 2500);
    diagnostics.recordSubjectSync(300);
    expect(diagnostics.summary()).toContain("이번 시작: 문제 찾기 1.2초(노트 21개), 시작부터 문제 목록 준비까지 2.5초, 과목 노트 정리 0.3초");
    expect(JSON.stringify([...local.map])).not.toContain("1234");
  });

  it("색인은 마지막 전체 읽기에서 읽은 노트 수를 알려 준다", async () => {
    vi.stubGlobal("window", globalThis);
    const run = harness();
    run.add("면접/지리학/a.md", bank("mia-q-a"));
    run.add("면접/지리학/b.md", "본문");
    run.add("밖/c.md", "본문");
    await run.index.start();
    expect(run.index.lastRebuildFileCount).toBe(2);
  });
});
