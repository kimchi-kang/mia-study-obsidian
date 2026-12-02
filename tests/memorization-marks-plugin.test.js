import { afterEach, expect, it, vi } from "vitest";
import MiaStudyPlugin from "../src/main";
import { PORTABLE_MARKS_PATH } from "../src/services/portable-study-storage";

vi.mock("obsidian", () => ({
  Plugin: class {
    cleanups = [];
    register(cleanup) { this.cleanups.push(cleanup); }
    registerEvent(cleanup) { this.register(cleanup); }
    registerDomEvent(target, type, listener) {
      target.addEventListener(type, listener);
      this.register(() => target.removeEventListener(type, listener));
    }
    registerView() {}
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab() {}
  },
  Modal: class {}, ItemView: class {}, PluginSettingTab: class {}, Component: class {},
  MarkdownView: class {}, TFile: class {}, TFolder: class {},
  Platform: { isMobile: false }, Notice: class {},
  normalizePath: path => path,
}));

const legacy = ".obsidian/plugins/mia-study/marks.json";
const mode = "MIA Study Sync/sync-mode.md";
const makeMarks = (id, updatedAt) => ({ version: 1, marks: { [id]: { marked: true, updatedAt } } });
const wrap = (kind, value) => `<!-- mia-study-sync:${kind}:v1 -->\n\n이 파일은 MIA Study가 관리합니다. 직접 편집하지 마세요.\n\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n`;
let stop;

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

async function setup(entries) {
  const files = new Map(entries);
  const folders = new Set();
  const local = new Map();
  const vaultEvents = new Map();
  const writePaths = [];
  const hostWindow = new EventTarget();
  vi.stubGlobal("window", hostWindow);
  const adapter = {
    exists: async path => files.has(path) || folders.has(path),
    read: async path => files.get(path),
    write: async (path, text) => { writePaths.push(path); files.set(path, text); },
    mkdir: async path => { folders.add(path); },
  };
  const vault = {
    configDir: ".obsidian", adapter, getName: () => "지리학",
    on: (type, listener) => {
      const listeners = vaultEvents.get(type) ?? new Set();
      listeners.add(listener);
      vaultEvents.set(type, listeners);
      return () => listeners.delete(listener);
    },
  };
  const plugin = new MiaStudyPlugin();
  plugin.manifest = { id: "mia-study", version: "1.0.0" };
  plugin.app = {
    vault, workspace: { onLayoutReady() {} },
    loadLocalStorage: key => local.get(key),
    saveLocalStorage: (key, value) => { local.set(key, structuredClone(value)); },
  };
  plugin.loadData = async () => null;
  stop = () => { plugin.onunload(); for (const cleanup of plugin.cleanups) cleanup(); };
  await plugin.onload();
  return {
    plugin, files, local, writePaths,
    focus: () => hostWindow.dispatchEvent(new Event("focus")),
    emit: (event, path) => { for (const listener of vaultEvents.get(event) ?? []) listener({ path }); },
  };
}

it("기본 표시 파일을 시작과 창 포커스에서 다시 읽고 전환 뒤에도 표시와 구독을 이어 간다", async () => {
  const initial = makeMarks("delta", "2026-12-02T00:00:00Z");
  const { plugin, files, focus, emit, local, writePaths } = await setup([[legacy, JSON.stringify(initial)]]);
  expect(plugin.memorizationMarks.isMarked("delta")).toBe(true);
  const listener = vi.fn();
  const unsubscribe = plugin.subscribeMemorizationMarks(listener);

  const dune = makeMarks("dune", "2026-12-02T00:01:00Z");
  files.set(legacy, JSON.stringify(dune));
  focus();
  await plugin.memorizationMarks.whenIdle();
  expect(plugin.memorizationMarks.markedIds(["delta", "dune"])).toEqual(["delta", "dune"]);
  expect(local.get(`mia-study:memorization-marks:${legacy}`)).toMatchObject({ marks: { ...initial.marks, ...dune.marks } });
  const previous = plugin.memorizationMarks;
  await plugin.enablePortableSync();
  expect(plugin.memorizationMarks).not.toBe(previous);
  expect(writePaths.at(-1)).toBe(mode);
  expect(files.get(PORTABLE_MARKS_PATH)).toContain('"dune"');
  expect(files.get(PORTABLE_MARKS_PATH)).toContain('"delta"');

  listener.mockClear();
  files.set(PORTABLE_MARKS_PATH, wrap("marks", makeMarks("median", "2026-12-02T00:02:00Z")));
  emit("modify", "다른 파일.md");
  await plugin.memorizationMarks.whenIdle();
  expect(listener).not.toHaveBeenCalled();
  emit("modify", PORTABLE_MARKS_PATH);
  await plugin.memorizationMarks.whenIdle();
  expect(plugin.memorizationMarks.isMarked("median")).toBe(true);
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

it("표시 파일 없이 범용 동기화를 시작하고 생성 이벤트에서 파일을 읽는다", async () => {
  const { plugin, files, emit } = await setup([
    [mode, wrap("mode", { version: 1 })],
    ["MIA Study Sync/study-data.md", wrap("records", { version: 1 })],
    ["MIA Study Sync/study-resume.md", wrap("resume", { version: 1, resume: null })],
  ]);
  expect(plugin.portableSyncActive).toBe(true);
  expect(files.has(PORTABLE_MARKS_PATH)).toBe(false);
  files.set(PORTABLE_MARKS_PATH, wrap("marks", makeMarks("median", "2026-12-02T00:02:00Z")));
  emit("create", PORTABLE_MARKS_PATH);
  await plugin.memorizationMarks.whenIdle();
  expect(plugin.memorizationMarks.isMarked("median")).toBe(true);
});
