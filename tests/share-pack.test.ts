import { describe, expect, it, vi } from "vitest";
vi.mock("obsidian", () => ({
  TFile: class {}, TFolder: class {}, Platform: { isDesktopApp: false, isMobile: true },
  normalizePath: (path: string) => path.replace(/\/+/gu, "/").replace(/^\/|\/$/gu, ""),
}));
import { TFile, TFolder } from "obsidian";
import JSZip from "jszip";
import {
  SHARE_MANIFEST_PATH, assertSafeSharePath, parseShareManifest, planShareImport, pruneKeywordConnections,
  questionIdsInBank, shareLinkTargets,
} from "../src/core/share-pack";
import { applySharePack, buildSharePack, readSharePack } from "../src/services/share-pack";
import { QuestionIndex } from "../src/services/question-index";
import type { MiaHost } from "../src/services/mia-host";

// 지리학·통계이론·레시피 같은 중립 예시만 쓴다.
const bank = (subject: string, items: Array<[string, string, string[]]>) => [
  `# ${subject} 문제은행`, "",
  ...items.flatMap(([id, title, keywords]) => [
    `### ${title}`, "", "> [!question] 문제", `> ${title}`, `^${id}`, "",
    "> [!mia]- 학습 정보", "> 유형: 정의형", `> 핵심: ${keywords.map(k => `[[공부/MIA/키워드/${k}|${k}]]`).join(", ")}`, "> 보조:",
    "> 생성: 2026-01-01T00:00:00.000Z", "> 수정: 2026-01-01T00:00:00.000Z", "", "#### 정답", "", `${title}의 답이다.`, "",
  ]),
].join("\n");

function fakeVault(initial: Record<string, string | Uint8Array>) {
  const root = Object.assign(new TFolder(), { path: "", name: "", children: [] as unknown[] });
  const entries = new Map<string, TFile | TFolder>([["", root]]);
  const contents = new Map<string, string | ArrayBuffer>();
  const add = (path: string, entry: TFile | TFolder) => {
    const parts = path.split("/"); const name = parts.pop()!;
    const parent = entries.get(parts.join("/")) as TFolder & { children: unknown[] };
    Object.assign(entry, { path, name, parent, ...(entry instanceof TFolder ? { children: [] } : { extension: name.split(".").pop(), basename: name.replace(/\.[^.]+$/u, "") }) });
    parent.children.push(entry); entries.set(path, entry); return entry;
  };
  const ensureParents = (path: string) => {
    const parts = path.split("/"); parts.pop();
    for (let index = 1; index <= parts.length; index++) {
      const folder = parts.slice(0, index).join("/");
      if (!entries.has(folder)) add(folder, new TFolder());
    }
  };
  const put = (path: string, data: string | ArrayBuffer) => { ensureParents(path); contents.set(path, data); return add(path, new TFile()); };
  for (const [path, data] of Object.entries(initial)) put(path, typeof data === "string" ? data : data.slice().buffer);
  const files = () => [...entries.values()].filter((entry): entry is TFile => entry instanceof TFile);
  const vault = {
    configDir: ".obsidian",
    getRoot: () => root,
    getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
    getMarkdownFiles: () => files().filter(file => file.extension === "md"),
    getFiles: files,
    cachedRead: async (file: TFile) => contents.get(file.path) as string,
    read: async (file: TFile) => contents.get(file.path) as string,
    readBinary: async (file: TFile) => contents.get(file.path) as ArrayBuffer,
    createFolder: async (path: string) => add(path, new TFolder()),
    create: vi.fn(async (path: string, text: string) => { if (entries.has(path)) throw new Error("exists"); return put(path, text); }),
    createBinary: vi.fn(async (path: string, data: ArrayBuffer) => { if (entries.has(path)) throw new Error("exists"); return put(path, data); }),
  };
  const metadataCache = {
    getFirstLinkpathDest: (target: string) => entries.get(target) instanceof TFile ? entries.get(target)
      : entries.get(`${target}.md`) instanceof TFile ? entries.get(`${target}.md`)
        : files().find(file => file.name === target || file.basename === target) ?? null,
  };
  return { app: { vault, metadataCache } as never, contents, entries };
}

async function host(initial: Record<string, string | Uint8Array>, settings = { sourceRoots: ["공부"], keywordFolder: "공부/MIA/키워드" }) {
  const vault = fakeVault(initial);
  const store = { settings: { ...settings } };
  const index = new QuestionIndex(vault.app, () => store.settings.sourceRoots, () => store.settings.sourceRoots[0] ?? "MIA", () => [store.settings.keywordFolder]);
  await index.rebuild();
  const miaHost = { app: vault.app, store, index, get managedRoot() { return store.settings.sourceRoots[0] ?? "MIA"; } } as unknown as MiaHost;
  const updateSettings = vi.fn(async (patch: Partial<typeof settings>) => { Object.assign(store.settings, patch); await index.rebuild(); });
  return { ...vault, store, index, host: miaHost, updateSettings };
}

const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const source = () => ({
  "공부/지리학/문제은행.md": bank("지리학", [["mia-q-geo-1", "하천 지형", ["침식"]], ["mia-q-geo-2", "해안 지형", ["퇴적"]]]) + "\n![[하천.png]]\n",
  "공부/지리학/참고/정리.md": "# 정리\n",
  "공부/지리학/지리학 노트.md": "<!-- mia-study-subject-note:v1 -->\n# 지리학 노트\n",
  "공부/통계이론/문제은행.md": bank("통계이론", [["mia-q-stat-1", "표본 분산", ["분산"]]]),
  "공부/레시피/문제은행.md": bank("레시피", [["mia-q-cook-1", "비공개 레시피", ["침식"]]]),
  "공부/MIA/키워드/침식.md": [
    "# 침식", "", "## 의미", "", "깎이는 현상이다.", "", "## 연결", "",
    "- [[공부/지리학/문제은행#^mia-q-geo-1|지리학 · 하천 지형]]",
    "- [[공부/레시피/문제은행#^mia-q-cook-1|레시피 · 비공개 레시피]]", "",
  ].join("\n"),
  "공부/MIA/키워드/퇴적.md": "# 퇴적\n\n## 의미\n\n쌓이는 현상이다.\n\n## 연결\n",
  "공부/MIA/키워드/분산.md": "# 분산\n\n## 의미\n\n흩어진 정도.\n\n## 연결\n",
  "첨부/하천.png": image,
  ".obsidian/plugins/mia-study/data.json": "{\"reviews\":{\"mia-q-geo-1\":{}}}",
});

describe("share pack core", () => {
  it("rejects unsafe paths and foreign manifests", () => {
    for (const path of ["../밖.md", "/절대.md", "a\\b.md", ".obsidian/plugins/mia-study/data.json", "MIA Study Sync/study-data.md", "공부/./a.md"]) {
      expect(() => assertSafeSharePath(path)).toThrow();
    }
    expect(assertSafeSharePath("공부/지리학/문제은행.md".normalize("NFD"))).toBe("공부/지리학/문제은행.md");
    expect(() => parseShareManifest("{\"format\":\"other\"}")).toThrow("공유본이 아닙니다");
    expect(() => parseShareManifest(JSON.stringify({ format: "major-study-share", version: 1, sourceRoot: "공부", keywordFolder: "", files: ["../x.md"] }))).toThrow();
  });

  it("collects links outside code and prunes only connection lines", () => {
    const text = "[[a|A]] ![[b.png]] ![그림](c%20d.png) ![](https://x.invalid/e.png)\n```\n![[숨김.png]]\n```\n`![[인라인.png]]`";
    expect(shareLinkTargets(text)).toEqual({ links: ["a"], embeds: ["b.png", "c d.png"] });
    const note = "# 키\n\n## 의미\n\n- [[제외/문제은행#^x|본문]]\n\n## 연결\n\n- [[제외/문제은행#^x|빼기]]\n- [[포함/문제은행#^y|두기]]\n";
    const pruned = pruneKeywordConnections(note, target => target.startsWith("제외/"));
    expect(pruned.removed).toBe(1);
    expect(pruned.content).toContain("- [[제외/문제은행#^x|본문]]");
    expect(pruned.content).not.toContain("빼기");
    expect(questionIdsInBank("^mia-q-a\n> ^mia-q-b\n```\n^mia-q-c\n```\n^mia-q-d  ")).toEqual(["mia-q-a", "mia-q-d"]);
  });

  it("adds the shared root and asks before replacing a keyword folder in use", () => {
    const manifest = parseShareManifest(JSON.stringify({ format: "major-study-share", version: 1, sourceRoot: "공부", keywordFolder: "공부/MIA/키워드", subjects: [], files: ["공부/지리학/문제은행.md"] }));
    const base = { manifest, existing: () => "none" as const, bankIds: new Map([["공부/지리학/문제은행.md", ["mia-q-1"]]]), existingIdPath: () => undefined };
    const fresh = planShareImport({ ...base, settings: { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" }, rootsHaveQuestions: false, keywordFolderHasNotes: false });
    expect(fresh.sourceRoots).toEqual(["공부"]);
    expect(fresh.keywordFolder).toEqual({ from: "MIA/키워드", to: "공부/MIA/키워드", needsConfirm: false });
    const used = planShareImport({ ...base, settings: { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" }, rootsHaveQuestions: true, keywordFolderHasNotes: true });
    expect(used.sourceRoots).toEqual(["MIA", "공부"]);
    expect(used.keywordFolder?.needsConfirm).toBe(true);
    const clash = planShareImport({ ...base, existingIdPath: () => "MIA/다른/문제은행.md", settings: { sourceRoots: ["공부"], keywordFolder: "공부/MIA/키워드" }, rootsHaveQuestions: true, keywordFolderHasNotes: true });
    expect(clash.write).toEqual([]);
    expect(clash.skipped[0]?.reason).toContain("문제 ID");
    expect(clash.sourceRoots).toBeNull();
    expect(clash.keywordFolder).toBeNull();
  });
});

describe("share pack round trip", () => {
  it("exports chosen subjects without review data and imports them with the same paths and settings", async () => {
    const sender = await host(source());
    const pack = await buildSharePack(sender.host, ["지리학", "통계이론"], new Date(2026, 11, 20, 9, 5));
    expect(pack.filename).toBe("Major Study 공유본 지리학 외 1과목 2026-12-20 0905.zip");
    expect([...pack.manifest.files].sort()).toEqual([
      "공부/MIA/키워드/분산.md", "공부/MIA/키워드/침식.md", "공부/MIA/키워드/퇴적.md",
      "공부/지리학/문제은행.md", "공부/지리학/지리학 노트.md", "공부/지리학/참고/정리.md", "공부/통계이론/문제은행.md", "첨부/하천.png",
    ].sort());
    expect(pack.manifest.subjects).toEqual([{ name: "지리학", questions: 2 }, { name: "통계이론", questions: 1 }]);
    const zip = await JSZip.loadAsync(pack.data);
    expect(Object.keys(zip.files).some(name => name.includes(".obsidian") || name.includes("레시피/"))).toBe(false);
    const keyword = await zip.file("공부/MIA/키워드/침식.md")!.async("string");
    expect(keyword).toContain("지리학 · 하천 지형");
    expect(keyword).not.toContain("비공개 레시피");
    expect(await zip.file("공부/지리학/문제은행.md")!.async("string")).toBe(source()["공부/지리학/문제은행.md"]);
    expect(zip.file(SHARE_MANIFEST_PATH)).not.toBeNull();

    // 받는 쪽: 새로 설치한 기본 설정 보관함.
    const receiver = await host({}, { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" });
    const prepared = await readSharePack(receiver.host, pack.data);
    expect(prepared.plan.write).toHaveLength(8);
    expect(prepared.plan.questions).toBe(3);
    const result = await applySharePack(receiver.host, prepared, { changeKeywordFolder: false }, receiver.updateSettings);
    expect(result.failed).toEqual([]);
    expect(result.questions).toBe(3);
    expect(receiver.store.settings).toEqual({ sourceRoots: ["공부"], keywordFolder: "공부/MIA/키워드" });
    expect(receiver.index.registered.map(question => question.id).sort()).toEqual(["mia-q-geo-1", "mia-q-geo-2", "mia-q-stat-1"]);
    expect(receiver.index.questionById("mia-q-geo-1")?.subject).toBe("지리학");
    expect(new Uint8Array(receiver.contents.get("첨부/하천.png") as ArrayBuffer)).toEqual(image);
    expect(receiver.contents.get("공부/지리학/문제은행.md")).toBe(source()["공부/지리학/문제은행.md"]);

    // 같은 공유본을 다시 가져오면 아무것도 덮어쓰지 않는다.
    const again = await readSharePack(receiver.host, pack.data);
    expect(again.plan.write).toEqual([]);
    expect(again.plan.skipped).toHaveLength(8);
    expect(again.plan.sourceRoots).toBeNull();
  });

  it("keeps an existing keyword folder when the user declines, and skips banks whose IDs already exist", async () => {
    const sender = await host(source());
    const pack = await buildSharePack(sender.host, ["지리학"]);
    const receiver = await host({
      "MIA/수학/문제은행.md": bank("수학", [["mia-q-geo-2", "같은 ID", []]]),
      "MIA/키워드/덧셈.md": "# 덧셈\n",
    }, { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" });
    const prepared = await readSharePack(receiver.host, pack.data);
    expect(prepared.plan.keywordFolder?.needsConfirm).toBe(true);
    expect(prepared.plan.skipped.map(item => item.path)).toContain("공부/지리학/문제은행.md");
    const result = await applySharePack(receiver.host, prepared, { changeKeywordFolder: false }, receiver.updateSettings);
    expect(result.keywordFolderKept).toBe(true);
    expect(receiver.store.settings.keywordFolder).toBe("MIA/키워드");
    expect(receiver.store.settings.sourceRoots).toEqual(["MIA", "공부"]);
    expect(receiver.contents.get("MIA/수학/문제은행.md")).toContain("같은 ID");
  });

  it("refuses ZIPs that are not share packs and never writes entries outside the manifest", async () => {
    const receiver = await host({}, { sourceRoots: ["MIA"], keywordFolder: "MIA/키워드" });
    const plain = new JSZip(); plain.file("문제은행.md", "# 아무거나");
    await expect(readSharePack(receiver.host, await plain.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("공유본이 아닙니다");
    await expect(readSharePack(receiver.host, new TextEncoder().encode("zip 아님").buffer)).rejects.toThrow("ZIP 파일을 열 수 없습니다");
    const sneaky = new JSZip();
    sneaky.file(SHARE_MANIFEST_PATH, JSON.stringify({ format: "major-study-share", version: 1, sourceRoot: "공부", keywordFolder: "", subjects: [], files: ["공부/a.md"] }));
    sneaky.file("공부/a.md", "# a\n");
    sneaky.file(".obsidian/plugins/mia-study/data.json", "{}");
    const prepared = await readSharePack(receiver.host, await sneaky.generateAsync({ type: "arraybuffer" }));
    await applySharePack(receiver.host, prepared, { changeKeywordFolder: true }, receiver.updateSettings);
    expect([...receiver.contents.keys()]).toEqual(["공부/a.md"]);
  });
});
