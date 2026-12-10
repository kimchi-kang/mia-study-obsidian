import { afterEach, describe, expect, it, vi } from "vitest";
import { QuestionIndex, QuestionIndexInternals } from "../src/services/question-index";
import type { App, TAbstractFile, TFile } from "obsidian";

// 새 기기에서 처음 열 때(동기화로 노트가 쏟아질 때) 색인 부담을 줄이는 동작.
const bank = (id: string, title = "문제") => `### ${title}\n\n> [!question] 문제\n> 질문\n\n^${id}\n\n#### 정답\n\n정답`;

function harness(options: { manualReads?: boolean } = {}) {
  const events = new Map<string, (file: TAbstractFile, oldPath?: string) => void>();
  const files = new Map<string, TFile>();
  const contents = new Map<string, string | Error>();
  const pending: Array<() => void> = [];
  let roots = ["면접"];
  let inFlight = 0, maxInFlight = 0;
  const cachedRead = async (file: TFile) => {
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    if (options.manualReads) await new Promise<void>(resolve => pending.push(resolve));
    else await Promise.resolve();
    inFlight -= 1;
    const text = contents.get(file.path) ?? "";
    if (text instanceof Error) throw text;
    return text;
  };
  const app = { vault: {
    getMarkdownFiles: () => [...files.values()],
    cachedRead,
    on: (name: string, callback: (file: TAbstractFile, oldPath?: string) => void) => { events.set(name, callback); return { name }; },
    offref: () => {},
  } };
  const add = (path: string, text: string | Error) => {
    const file = { path, extension: "md" } as TFile;
    files.set(path, file); contents.set(path, text);
    return file;
  };
  const setRoots = (value: string[]) => { roots = value; };
  return { index: new QuestionIndex(app as unknown as App, () => roots), add, events, pending, contents, setRoots, max: () => maxInFlight };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("전체 색인의 동시 읽기 제한", () => {
  it("노트가 많아도 한 번에 16개까지만 읽고, 결과 순서와 내용은 그대로다", async () => {
    const run = harness();
    for (let n = 0; n < 100; n += 1) run.add(`면접/지리학/문제${String(n).padStart(3, "0")}.md`, bank(`mia-q-${n}`));
    await run.index.rebuild();
    expect(run.max()).toBe(16);
    expect(run.index.registered).toHaveLength(100);
    expect(run.index.lastRebuildFileCount).toBe(100);
  });

  it("작업 결과를 입력 순서대로 돌려준다", async () => {
    const delays = [30, 0, 10, 5, 20];
    const result = await QuestionIndexInternals.mapWithConcurrency(delays, 2, async (ms) => {
      await new Promise(resolve => setTimeout(resolve, ms));
      return ms * 2;
    });
    expect(result).toEqual([60, 0, 20, 10, 40]);
  });
});

describe("첫 색인 진행률", () => {
  it("읽은 노트 수를 알려 주고, 끝나면 사라진다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness({ manualReads: true });
    for (let n = 0; n < 20; n += 1) run.add(`면접/지리학/문제${n}.md`, bank(`mia-q-${n}`));
    let notified = 0;
    run.index.subscribeProgress(() => { notified += 1; });
    const rebuild = run.index.rebuild();
    expect(run.index.loadProgress).toEqual({ done: 0, total: 20 });
    for (const resolve of run.pending.splice(0, 5)) resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(run.index.loadProgress).toEqual({ done: 5, total: 20 });
    await vi.advanceTimersByTimeAsync(300);
    expect(notified).toBe(1);
    while (run.pending.length) { for (const resolve of run.pending.splice(0)) resolve(); await vi.advanceTimersByTimeAsync(0); }
    await rebuild;
    expect(run.index.isReady).toBe(true);
    expect(run.index.loadProgress).toBeUndefined();
  });

  it("이미 준비된 뒤 다시 색인할 때는 진행률을 띄우지 않는다", async () => {
    const run = harness();
    run.add("면접/지리학/문제.md", bank("mia-q-one"));
    await run.index.rebuild();
    const again = run.index.rebuild();
    expect(run.index.loadProgress).toBeUndefined();
    await again;
  });
});

describe("동기화로 파일이 계속 쏟아질 때 화면 알림", () => {
  it("첫 묶음은 바로 알리고, 쏟아지는 동안에는 2초마다 한 번만 알린다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness();
    await run.index.start();
    let notified = 0;
    run.index.subscribe(() => { notified += 1; });
    let n = 0;
    const burst = () => { for (let k = 0; k < 12; k += 1, n += 1) run.events.get("create")!(run.add(`면접/지리학/문제${n}.md`, bank(`mia-q-${n}`))); };
    burst();
    await vi.advanceTimersByTimeAsync(600);
    expect(notified).toBe(1);
    burst();
    await vi.advanceTimersByTimeAsync(600);
    expect(notified).toBe(1);
    expect(run.index.registered).toHaveLength(24);
    await vi.advanceTimersByTimeAsync(1600);
    expect(notified).toBe(2);
    run.index.stop();
  });

  it("쏟아짐이 끝나고 한참 뒤의 변경은 다시 빠르게 알린다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness();
    await run.index.start();
    let notified = 0;
    run.index.subscribe(() => { notified += 1; });
    for (let n = 0; n < 12; n += 1) run.events.get("create")!(run.add(`면접/지리학/문제${n}.md`, bank(`mia-q-${n}`)));
    await vi.advanceTimersByTimeAsync(600);
    expect(notified).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    run.events.get("modify")!(run.add("면접/지리학/문제0.md", bank("mia-q-0", "새 제목")));
    await vi.advanceTimersByTimeAsync(600);
    expect(notified).toBe(2);
    run.index.stop();
  });
});

describe("시작 때 과목 노트 정리가 색인 결과를 재사용", () => {
  it("방금 읽은 노트는 같은 과목이면 결과를 돌려준다", async () => {
    const run = harness();
    run.add("면접/지리학/문제.md", bank("mia-q-one"));
    await run.index.rebuild();
    expect(run.index.freshQuestionsInFile("면접/지리학/문제.md", "지리학")?.map(q => q.id)).toEqual(["mia-q-one"]);
    expect(run.index.freshQuestionsInFile("면접/지리학/문제.md", "통계이론")).toBeUndefined();
    expect(run.index.freshQuestionsInFile("면접/지리학/없는노트.md", "지리학")).toBeUndefined();
  });

  it("다시 읽기를 기다리거나 읽는 중이거나 읽기에 실패한 노트는 재사용하지 않는다", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const run = harness();
    const file = run.add("면접/지리학/문제.md", bank("mia-q-one"));
    run.add("면접/지리학/깨진.md", new Error("읽기 실패"));
    await run.index.start();
    expect(run.index.freshQuestionsInFile("면접/지리학/깨진.md", "지리학")).toBeUndefined();
    run.events.get("modify")!(file);
    expect(run.index.freshQuestionsInFile(file.path, "지리학")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(run.index.freshQuestionsInFile(file.path, "지리학")).toBeDefined();
    const pending = run.index.refreshFile(file);
    expect(run.index.freshQuestionsInFile(file.path, "지리학")).toBeUndefined();
    await pending;
    expect(run.index.freshQuestionsInFile(file.path, "지리학")).toBeDefined();
    run.events.get("delete")!(file);
    expect(run.index.freshQuestionsInFile(file.path, "지리학")).toBeUndefined();
    run.index.stop();
  });
});

describe("첫 색인이 도중에 다시 시작될 때", () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  it("start()는 밀려난 첫 색인이 아니라 새 색인 결과가 반영된 뒤에 끝난다", async () => {
    const run = harness({ manualReads: true });
    run.add("면접/지리학/문제.md", bank("mia-q-one"));
    let started = false;
    const start = run.index.start().then(() => { started = true; });
    // 예: 다른 기기의 설정이 늦게 도착해 전체 색인을 다시 시작
    const again = run.index.rebuild();
    run.pending.shift()!();
    await settle();
    expect(started).toBe(false);
    expect(run.index.isReady).toBe(false);
    run.pending.shift()!();
    await again; await start;
    expect(started).toBe(true);
    expect(run.index.isReady).toBe(true);
    expect(run.index.lastRebuildFileCount).toBe(1);
    expect(run.index.freshQuestionsInFile("면접/지리학/문제.md", "지리학")?.map(q => q.id)).toEqual(["mia-q-one"]);
    run.index.stop();
  });

  it("새 색인이 실패해도 앞선 색인은 실패로 끝나지 않는다", async () => {
    const run = harness({ manualReads: true });
    run.add("면접/지리학/문제.md", bank("mia-q-one"));
    const first = run.index.rebuild();
    const failing = (run.index as unknown as { app: App }).app.vault as unknown as { getMarkdownFiles: () => TFile[] };
    const original = failing.getMarkdownFiles;
    failing.getMarkdownFiles = () => { throw new Error("목록 실패"); };
    const second = run.index.rebuild();
    failing.getMarkdownFiles = original;
    await expect(second).rejects.toThrow("목록 실패");
    run.pending.shift()!();
    await expect(first).resolves.toBeUndefined();
  });
});

describe("재사용하는 결과의 과목", () => {
  it("읽는 도중 문제 폴더 설정이 바뀌어도, 읽을 때 붙인 과목으로만 재사용한다", async () => {
    const run = harness({ manualReads: true });
    const file = run.add("면접/지리학/문제.md", bank("mia-q-one"));
    const pending = run.index.refreshFile(file);
    run.setRoots(["면접/지리학"]);
    run.pending.shift()!();
    await pending;
    expect(run.index.freshQuestionsInFile(file.path, "미분류")).toBeUndefined();
    expect(run.index.freshQuestionsInFile(file.path, "지리학")?.[0]?.subject).toBe("지리학");
  });
});
