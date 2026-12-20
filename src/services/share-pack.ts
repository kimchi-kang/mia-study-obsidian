import { Platform, TFile, TFolder, normalizePath } from "obsidian";
import type { App, TAbstractFile } from "obsidian";
import type JSZip from "jszip";
import type { MiaSettings } from "../core/models";
import {
  SHARE_LIMITS, SHARE_MANIFEST_PATH, assertSafeSharePath, createShareManifest, isShareablePath, normalizeSharePath,
  parseShareManifest, planShareImport, pruneKeywordConnections, questionIdsInBank, shareFileName, shareLinkTargets,
  type ShareExistingState, type ShareImportPlan, type ShareManifest,
} from "../core/share-pack";
import { downloadsDirectory, openExportFile, revealExportFile, writeExportFile, type ExportReceipt } from "./export-file";
import type { MiaHost } from "./mia-host";
import { assertPortablePath, ensureFolder } from "./vault-files";

export interface ShareSubjectOption { name: string; count: number }

export interface SharePackReceipt extends ExportReceipt { subjects: number; files: number }

export interface PreparedShareImport {
  plan: ShareImportPlan;
  /** 미리 읽어 둔 Markdown 원문. 바이너리는 실제로 쓸 때 읽는다. */
  texts: ReadonlyMap<string, string>;
  entries: ReadonlyMap<string, JSZip.JSZipObject>;
}

export interface ShareImportResult {
  written: string[];
  skipped: Array<{ path: string; reason: string }>;
  failed: Array<{ path: string; reason: string }>;
  questions: number;
  settingsChanged: Array<"sourceRoots" | "keywordFolder">;
  keywordFolderKept: boolean;
}

const README_PATH = "읽어 주세요.txt";
const README = [
  "Major Study 문제은행 공유본입니다.",
  "",
  "1. Obsidian에 Major Study 플러그인을 설치합니다.",
  "2. 설정 → Major Study → '공유본 가져오기'를 누르거나, 명령 팔레트에서 'Major Study: 문제은행 공유본 가져오기'를 실행합니다.",
  "3. 이 ZIP 파일을 고르면 문제·키워드·이미지가 원래 경로 그대로 들어가고 폴더 설정도 맞춰집니다.",
  "",
  "복습 기록은 들어 있지 않으므로 처음부터 새로 공부합니다.",
  "",
].join("\n");

async function loadJsZip(): Promise<typeof JSZip> {
  const module = await import("jszip");
  return (module as unknown as { default?: typeof JSZip }).default ?? (module as unknown as typeof JSZip);
}

/** 과목별 등록 문제 수. 공유본 만들기 창의 목록에 쓴다. */
export function shareSubjects(host: MiaHost): ShareSubjectOption[] {
  const counts = new Map<string, number>();
  for (const question of host.index.registered) counts.set(question.subject, (counts.get(question.subject) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((left, right) => left.name.localeCompare(right.name, "ko"));
}

function matchingRoot(path: string, roots: readonly string[]): string | undefined {
  return roots.map(root => normalizePath(root)).filter(root => root !== "/" && path.startsWith(`${root}/`))
    .sort((left, right) => right.length - left.length)[0];
}

function isHiddenOrConfig(app: App, path: string): boolean {
  const configDir = app.vault.configDir;
  return path.split("/").some(part => part.startsWith(".")) || path === configDir || path.startsWith(`${configDir}/`);
}

function collectFolder(app: App, folder: TFolder, into: Set<string>): void {
  for (const child of folder.children) {
    if (isHiddenOrConfig(app, child.path)) continue;
    if (child instanceof TFolder) collectFolder(app, child, into);
    else if (child instanceof TFile) into.add(child.path);
  }
}

function resolveFile(app: App, target: string, sourcePath: string): TFile | null {
  const file = app.metadataCache.getFirstLinkpathDest(target, sourcePath);
  if (file instanceof TFile) return file;
  const direct = app.vault.getAbstractFileByPath(normalizePath(target));
  if (direct instanceof TFile) return direct;
  const withExtension = app.vault.getAbstractFileByPath(normalizePath(`${target}.md`));
  return withExtension instanceof TFile ? withExtension : null;
}

/**
 * 고른 과목의 문제은행 폴더, 문제가 쓰는 키워드 노트와 이미지를 ZIP 하나로 묶는다.
 * 복습 기록·설정·동기화 폴더는 넣지 않는다. 보관함 파일은 읽기만 한다.
 */
export async function buildSharePack(host: MiaHost, subjects: readonly string[], now = new Date()): Promise<{
  data: ArrayBuffer; filename: string; manifest: ShareManifest; warnings: string[];
}> {
  const { app } = host;
  const selected = new Set(subjects);
  if (!selected.size) throw new Error("공유할 과목을 하나 이상 고르세요.");
  await host.index.rebuild();
  const { sourceRoots, keywordFolder } = host.store.settings;
  const questions = host.index.registered.filter(question => selected.has(question.subject));
  if (!questions.length) throw new Error("고른 과목에 등록된 문제가 없습니다.");
  const roots = sourceRoots.length ? sourceRoots : [""];
  const files = new Set<string>();
  const bankPaths = new Set<string>();
  for (const question of questions) {
    bankPaths.add(question.filePath);
    files.add(question.filePath);
    const root = matchingRoot(question.filePath, sourceRoots);
    const folderPath = root === undefined ? question.subject : `${root}/${question.subject}`;
    // 과목 폴더 안의 참고 노트·첨부도 함께 넣는다. 문제 폴더 바로 아래 파일(미분류)은 그 파일만 넣는다.
    const folder = app.vault.getAbstractFileByPath(normalizePath(folderPath));
    if (folder instanceof TFolder && question.filePath.startsWith(`${folder.path}/`)) collectFolder(app, folder, files);
  }
  const keywordPaths = new Set<string>();
  for (const question of questions) {
    for (const reference of [...question.coreKeywords, ...question.subKeywords]) {
      const file = resolveFile(app, reference.target, question.filePath);
      if (file && file.extension === "md" && !isHiddenOrConfig(app, file.path)) keywordPaths.add(file.path);
    }
  }
  for (const path of keywordPaths) files.add(path);

  const warnings: string[] = [];
  const texts = new Map<string, string>();
  // 노트가 끌어다 쓰는 이미지·첨부(임베드)를 모은다. Markdown 임베드는 넣지 않는다.
  for (const path of [...files]) {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension !== "md") continue;
    const text = await app.vault.cachedRead(file);
    texts.set(path, text);
    for (const target of shareLinkTargets(text).embeds) {
      const embedded = resolveFile(app, target, path);
      if (!embedded) { warnings.push(`${path}: 찾을 수 없는 첨부 ${target}`); continue; }
      if (embedded.extension !== "md" && !isHiddenOrConfig(app, embedded.path)) files.add(embedded.path);
    }
  }

  // 공유하지 않는 과목의 문제를 가리키는 키워드 연결 줄은 뺀다.
  const isExcluded = (sourcePath: string) => (target: string) => {
    const file = resolveFile(app, target, sourcePath);
    return !!file && !files.has(file.path) && host.index.questionsInFile(file.path).length > 0;
  };
  let removedConnections = 0;
  for (const path of keywordPaths) {
    if (bankPaths.has(path)) continue;
    const text = texts.get(path);
    if (text === undefined) continue;
    const pruned = pruneKeywordConnections(text, isExcluded(path));
    removedConnections += pruned.removed;
    texts.set(path, pruned.content);
  }

  const JSZipClass = await loadJsZip();
  const zip = new JSZipClass();
  const included: string[] = [];
  const names = new Set<string>();
  let totalBytes = 0;
  for (const path of [...files].sort((left, right) => left.localeCompare(right, "ko"))) {
    if (!isShareablePath(path)) { warnings.push(`공유본에 넣을 수 없는 이름이라 뺐습니다: ${path}`); continue; }
    const name = normalizeSharePath(path);
    if (names.has(name.toLowerCase())) { warnings.push(`이름이 겹쳐 뺐습니다: ${path}`); continue; }
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) continue;
    const text = texts.get(path);
    const data = text ?? await app.vault.readBinary(file);
    totalBytes += typeof data === "string" ? data.length * 3 : data.byteLength;
    if (totalBytes > SHARE_LIMITS.totalBytes || included.length >= SHARE_LIMITS.files) throw new Error("공유본이 너무 큽니다. 과목을 나눠서 만들어 주세요.");
    names.add(name.toLowerCase());
    zip.file(name, data);
    included.push(name);
  }
  if (removedConnections) warnings.push(`키워드 노트에서 공유하지 않는 과목의 연결 ${removedConnections}줄을 뺐습니다.`);
  const subjectList = [...selected].sort((left, right) => left.localeCompare(right, "ko"));
  const manifest = createShareManifest({
    createdAt: now.toISOString(),
    sourceRoot: roots[0] ?? "",
    keywordFolder,
    subjects: subjectList.map(name => ({ name, questions: questions.filter(question => question.subject === name).length })),
    files: included,
  });
  zip.file(SHARE_MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  zip.file(README_PATH, README);
  const data = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  return { data, filename: shareFileName(subjectList, now), manifest, warnings };
}

/** 데스크톱은 다운로드 폴더, 모바일은 보관함의 MIA 출력 폴더에 저장한다. */
export async function exportSharePack(host: MiaHost, subjects: readonly string[]): Promise<SharePackReceipt> {
  const { data, filename, manifest, warnings } = await buildSharePack(host, subjects);
  const count = manifest.subjects.reduce((sum, subject) => sum + subject.questions, 0);
  const summary = { count, warnings, subjects: manifest.subjects.length, files: manifest.files.length };
  const directory = Platform.isDesktopApp ? downloadsDirectory() : null;
  if (directory !== null) {
    const path = await writeExportFile(directory, filename, data);
    return { ...summary, path, openFile: () => openExportFile(path), revealFile: () => revealExportFile(path) };
  }
  const folder = "MIA 출력";
  await ensureFolder(host.app, folder);
  const stem = `${folder}/${filename.slice(0, -4)}`;
  let path = `${stem}.zip`;
  for (let suffix = 2; host.app.vault.getAbstractFileByPath(path); suffix++) path = `${stem} ${suffix}.zip`;
  await host.app.vault.createBinary(path, data);
  return { ...summary, path };
}

function existingState(app: App, path: string): ShareExistingState {
  const existing: TAbstractFile | null = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFolder) return "folder";
  if (existing) return "file";
  try { assertPortablePath(app, path); return "none"; }
  catch { return "blocked"; }
}

function folderHasNotes(app: App, path: string): boolean {
  const folder = path ? app.vault.getAbstractFileByPath(normalizePath(path)) : null;
  if (!(folder instanceof TFolder)) return false;
  const stack: TAbstractFile[] = [...folder.children];
  while (stack.length) {
    const item = stack.pop()!;
    if (item instanceof TFile && item.extension === "md") return true;
    if (item instanceof TFolder) stack.push(...item.children);
  }
  return false;
}

/** 받은 ZIP을 열어 검사하고, 무엇을 가져올지 계획을 세운다. 이 단계에서는 보관함에 아무것도 쓰지 않는다. */
export async function readSharePack(host: MiaHost, data: ArrayBuffer): Promise<PreparedShareImport> {
  if (data.byteLength > SHARE_LIMITS.totalBytes) throw new Error("공유본 파일이 너무 큽니다.");
  const JSZipClass = await loadJsZip();
  let zip: JSZip;
  try { zip = await JSZipClass.loadAsync(data); }
  catch { throw new Error("ZIP 파일을 열 수 없습니다. 받은 공유본 파일이 맞는지 확인하세요."); }
  const entries = new Map<string, JSZip.JSZipObject>();
  zip.forEach((relativePath, entry) => {
    if (!entry.dir) entries.set(normalizeSharePath(relativePath), entry);
  });
  const manifestEntry = entries.get(SHARE_MANIFEST_PATH);
  if (!manifestEntry) throw new Error("Major Study 공유본이 아닙니다. 공유본 만들기로 만든 ZIP을 골라 주세요.");
  const manifest = parseShareManifest(await manifestEntry.async("string"));
  const texts = new Map<string, string>();
  const bankIds = new Map<string, string[]>();
  const missing: Array<{ path: string; reason: string }> = [];
  let textBytes = 0;
  for (const path of manifest.files) {
    const entry = entries.get(path);
    if (!entry) { missing.push({ path, reason: "공유본에 파일이 없음" }); continue; }
    if (!path.toLowerCase().endsWith(".md")) continue;
    const text = await entry.async("string");
    textBytes += text.length;
    if (textBytes > SHARE_LIMITS.totalBytes) throw new Error("공유본의 노트가 너무 큽니다.");
    texts.set(path, text);
    const ids = questionIdsInBank(text);
    if (ids.length) bankIds.set(path, ids);
  }
  await host.index.rebuild();
  const { app } = host;
  const settings = host.store.settings;
  const present = { ...manifest, files: manifest.files.filter(path => entries.has(path)) };
  const plan = planShareImport({
    manifest: present,
    existing: (path) => existingState(app, path),
    bankIds,
    existingIdPath: (id) => host.index.questionById(id)?.filePath,
    settings,
    rootsHaveQuestions: host.index.registered.length > 0 || host.index.candidates.length > 0,
    keywordFolderHasNotes: folderHasNotes(app, settings.keywordFolder),
  });
  plan.manifest = manifest;
  plan.skipped.push(...missing);
  return { plan, texts, entries };
}

/**
 * 계획대로 파일을 쓰고 폴더 설정을 맞춘다. 이미 있는 파일은 덮어쓰지 않는다.
 * `updateSettings`는 설정 저장과 색인 다시 읽기를 함께 하는 플러그인 함수다.
 */
export async function applySharePack(
  host: MiaHost,
  prepared: PreparedShareImport,
  options: { changeKeywordFolder: boolean },
  updateSettings: (patch: Partial<MiaSettings>) => Promise<void>,
): Promise<ShareImportResult> {
  const { app } = host;
  const { plan } = prepared;
  const written: string[] = [];
  const skipped = [...plan.skipped];
  const failed: ShareImportResult["failed"] = [];
  let questions = 0;
  let binaryBytes = 0;
  for (const path of plan.write) {
    try {
      const safe = assertSafeSharePath(path);
      // 계획을 세운 뒤 다른 기기에서 같은 파일이 도착했을 수 있으므로 쓰기 직전에 다시 확인한다.
      const state = existingState(app, safe);
      if (state !== "none") { skipped.push({ path, reason: state === "file" ? "이미 있는 파일" : "같은 경로에 다른 항목이 있음" }); continue; }
      const parent = safe.includes("/") ? safe.slice(0, safe.lastIndexOf("/")) : "";
      if (parent) await ensureFolder(app, parent);
      const text = prepared.texts.get(safe);
      if (text !== undefined) {
        await app.vault.create(safe, text);
        questions += questionIdsInBank(text).length;
      } else {
        const entry = prepared.entries.get(safe);
        if (!entry) { skipped.push({ path, reason: "공유본에 파일이 없음" }); continue; }
        const bytes = await entry.async("uint8array");
        binaryBytes += bytes.byteLength;
        if (binaryBytes > SHARE_LIMITS.totalBytes) throw new Error("공유본 첨부가 너무 큽니다.");
        await app.vault.createBinary(safe, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      }
      written.push(safe);
    } catch (error) {
      failed.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  const patch: Partial<MiaSettings> = {};
  const settingsChanged: ShareImportResult["settingsChanged"] = [];
  const keepKeywordFolder = !!plan.keywordFolder?.needsConfirm && !options.changeKeywordFolder;
  if (plan.sourceRoots && (questions > 0 || plan.banks === 0 || skipped.some(item => item.reason === "이미 있는 파일"))) {
    patch.sourceRoots = plan.sourceRoots;
    settingsChanged.push("sourceRoots");
  }
  if (plan.keywordFolder && !keepKeywordFolder) {
    patch.keywordFolder = plan.keywordFolder.to;
    settingsChanged.push("keywordFolder");
  }
  if (settingsChanged.length) await updateSettings(patch);
  else await host.index.rebuild();
  return { written, skipped, failed, questions, settingsChanged, keywordFolderKept: keepKeywordFolder };
}
