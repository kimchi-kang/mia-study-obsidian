import { isExternalExportImage } from "./export-image-target";
import { fencedCodeLines } from "./markdown-structure";
import { assertPortablePathSegment } from "./note-name";

// 문제은행 공유본(ZIP) 형식. 문제·키워드 노트는 보관함의 Markdown을 그대로 담고,
// 복습 기록·설정 파일은 담지 않는다. 받는 쪽이 원래 경로 그대로 풀 수 있게 경로와 폴더 설정만 적는다.
export const SHARE_MANIFEST_PATH = "major-study-share.json";
export const SHARE_FORMAT = "major-study-share";
export const SHARE_VERSION = 1;
/** 휴대폰 메모리에서 한 번에 풀어도 안전한 크기. */
export const SHARE_LIMITS = { files: 20000, totalBytes: 300 * 1024 * 1024 } as const;
/** 범용 동기화 폴더. 학습 기록이 들어 있으므로 공유본에 넣지도, 풀지도 않는다. */
const SYNC_FOLDER = "MIA Study Sync";

export interface ShareSubject { name: string; questions: number }

export interface ShareManifest {
  format: typeof SHARE_FORMAT;
  version: typeof SHARE_VERSION;
  createdAt: string;
  sourceRoot: string;
  keywordFolder: string;
  subjects: ShareSubject[];
  files: string[];
}

/** 경로를 NFC·슬래시 기준으로 맞춘다. 다른 기기(Windows·Android)에서도 같은 이름으로 보이게 한다. */
export function normalizeSharePath(path: string): string {
  return path.normalize("NFC").replaceAll("\\", "/").replace(/\/{2,}/gu, "/").replace(/^\/+|\/+$/gu, "").trim();
}

/** 공유본에 넣거나 풀 수 있는 보관함 상대 경로인지 검사하고, 맞춘 경로를 돌려준다. */
export function assertSafeSharePath(path: string): string {
  if (typeof path !== "string" || /^[/\\]/u.test(path) || path.includes("\\")) throw new Error(`공유본에 쓸 수 없는 경로입니다: ${String(path)}`);
  const normalized = normalizeSharePath(path);
  if (!normalized) throw new Error("공유본에 빈 경로가 있습니다.");
  const parts = normalized.split("/");
  for (const part of parts) {
    // .obsidian·.trash 같은 숨김 폴더와 상위 폴더 탈출을 막는다.
    if (part.startsWith(".")) throw new Error(`숨김 파일·폴더는 공유본에 넣지 않습니다: ${normalized}`);
    assertPortablePathSegment(part, "공유본 경로");
  }
  if (parts[0] === SYNC_FOLDER) throw new Error(`${SYNC_FOLDER} 폴더는 공유본에 넣지 않습니다.`);
  return normalized;
}

export function isShareablePath(path: string): boolean {
  try { assertSafeSharePath(path); return true; }
  catch { return false; }
}

function assertSafeFolder(path: string, label: string): string {
  if (typeof path !== "string") throw new Error(`공유본의 ${label} 정보가 올바르지 않습니다.`);
  return path.trim() ? assertSafeSharePath(path) : "";
}

export function createShareManifest(input: Omit<ShareManifest, "format" | "version">): ShareManifest {
  const files = [...new Set(input.files.map(assertSafeSharePath))].sort((left, right) => left.localeCompare(right, "ko"));
  return {
    format: SHARE_FORMAT,
    version: SHARE_VERSION,
    createdAt: input.createdAt,
    sourceRoot: assertSafeFolder(input.sourceRoot, "문제 폴더"),
    keywordFolder: assertSafeFolder(input.keywordFolder, "키워드 폴더"),
    subjects: input.subjects.map(subject => ({ name: subject.name, questions: subject.questions })),
    files,
  };
}

/** 받은 공유본의 정보 파일을 검사한다. 형식이 다르거나 위험한 경로가 있으면 거부한다. */
export function parseShareManifest(text: string): ShareManifest {
  let value: unknown;
  try { value = JSON.parse(text.replace(/^\uFEFF/u, "")); }
  catch { throw new Error("공유본 정보 파일을 읽을 수 없습니다."); }
  if (!value || typeof value !== "object") throw new Error("공유본 정보 파일이 올바르지 않습니다.");
  const raw = value as Record<string, unknown>;
  if (raw.format !== SHARE_FORMAT) throw new Error("Major Study 공유본이 아닙니다.");
  if (raw.version !== SHARE_VERSION) throw new Error("이 버전에서 열 수 없는 공유본입니다. Major Study를 업데이트해 주세요.");
  if (!Array.isArray(raw.files) || !raw.files.every(item => typeof item === "string")) throw new Error("공유본의 파일 목록이 올바르지 않습니다.");
  if (raw.files.length > SHARE_LIMITS.files) throw new Error("공유본에 파일이 너무 많습니다.");
  const subjects = Array.isArray(raw.subjects) ? raw.subjects.flatMap((item): ShareSubject[] => {
    if (!item || typeof item !== "object") return [];
    const { name, questions } = item as Record<string, unknown>;
    return typeof name === "string" && Number.isInteger(questions) && Number(questions) >= 0 ? [{ name, questions: Number(questions) }] : [];
  }) : [];
  return createShareManifest({
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    sourceRoot: raw.sourceRoot as string,
    keywordFolder: raw.keywordFolder as string,
    subjects,
    files: raw.files as string[],
  });
}

function stripLinkTarget(inner: string): string {
  // 표 안의 [[a\|b]]처럼 이스케이프된 구분자도 함께 떼어 낸다.
  return inner.split("|")[0]!.replace(/\\$/u, "").split("#")[0]!.trim();
}

/** Markdown에서 코드 밖의 위키 링크와 이미지(임베드) 대상을 모은다. 외부 URL은 뺀다. */
export function shareLinkTargets(markdown: string): { links: string[]; embeds: string[] } {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const code = fencedCodeLines(lines);
  const links = new Set<string>();
  const embeds = new Set<string>();
  lines.forEach((line, index) => {
    if (code[index]) return;
    const text = line.replace(/`[^`]*`/gu, "");
    for (const match of text.matchAll(/(!?)\[\[([^\]\n]+?)\]\]/gu)) {
      const target = stripLinkTarget(match[2]!);
      if (!target || isExternalExportImage(target)) continue;
      (match[1] ? embeds : links).add(target);
    }
    for (const match of text.matchAll(/!\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/gu)) {
      let target = match[1]!.replace(/^<|>$/gu, "").split("#")[0]!.trim();
      if (!target || isExternalExportImage(target)) continue;
      try { target = decodeURIComponent(target); }
      catch (error) { if (!(error instanceof URIError)) throw error; }
      embeds.add(target);
    }
  });
  return { links: [...links], embeds: [...embeds] };
}

/**
 * 키워드 노트 `## 연결` 목록에서 공유하지 않는 문제를 가리키는 줄을 뺀다.
 * 공유하지 않은 과목의 질문 제목이 키워드 노트를 통해 새어 나가지 않게 한다.
 */
export function pruneKeywordConnections(content: string, isExcluded: (target: string) => boolean): { content: string; removed: number } {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  const code = fencedCodeLines(lines);
  let inConnections = false;
  let removed = 0;
  const kept = lines.filter((line, index) => {
    if (!code[index] && /^ {0,3}#{1,2}\s+/u.test(line)) inConnections = /^ {0,3}##\s+연결\s*$/u.test(line);
    if (!inConnections || code[index] || !/^\s*(?:[-*+]|\d+[.)])\s/u.test(line)) return true;
    const targets = [...line.matchAll(/\[\[([^\]\n]+?)\]\]/gu)].map(match => stripLinkTarget(match[1]!)).filter(Boolean);
    if (targets.length && targets.some(isExcluded)) { removed += 1; return false; }
    return true;
  });
  return { content: kept.join(newline), removed };
}

/** 문제은행에서 등록된 문제 ID(`^mia-q-…` 줄)를 모은다. */
export function questionIdsInBank(markdown: string): string[] {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const code = fencedCodeLines(lines);
  return lines.flatMap((line, index) => {
    const match = code[index] ? null : /^\^(mia-q-[A-Za-z0-9-]+)\s*$/u.exec(line);
    return match ? [match[1]!] : [];
  });
}

export function shareFileName(subjects: readonly string[], now: Date): string {
  const safe = (value: string) => value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, "_");
  const label = subjects.length === 1 ? safe(subjects[0]!) : `${safe(subjects[0] ?? "문제은행")} 외 ${Math.max(0, subjects.length - 1)}과목`;
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `Major Study 공유본 ${label} ${stamp}.zip`;
}

export type ShareExistingState = "none" | "file" | "folder" | "blocked";

export interface ShareImportInput {
  manifest: ShareManifest;
  /** 보관함에 이미 같은 경로가 있는지. blocked는 대소문자·한글 표기만 다른 이름이 있는 경우. */
  existing: (path: string) => ShareExistingState;
  /** 공유본 문제은행 파일별 문제 ID. */
  bankIds: ReadonlyMap<string, readonly string[]>;
  /** 받는 보관함에서 이 ID를 쓰는 파일 경로. 없으면 undefined. */
  existingIdPath: (id: string) => string | undefined;
  settings: { sourceRoots: readonly string[]; keywordFolder: string };
  /** 지금 문제 폴더에 등록된 문제가 하나라도 있는지. */
  rootsHaveQuestions: boolean;
  /** 지금 키워드 폴더에 노트가 하나라도 있는지. */
  keywordFolderHasNotes: boolean;
}

export interface ShareImportPlan {
  manifest: ShareManifest;
  write: string[];
  skipped: Array<{ path: string; reason: string }>;
  questions: number;
  banks: number;
  keywords: number;
  others: number;
  /** 바꿀 문제 폴더 목록. 바꿀 필요가 없으면 null. */
  sourceRoots: string[] | null;
  /** 키워드 폴더 변경. 같거나 정보가 없으면 null. needsConfirm이면 사용자에게 묻는다. */
  keywordFolder: { from: string; to: string; needsConfirm: boolean } | null;
  warnings: string[];
}

const folderKey = (path: string) => normalizeSharePath(path).toLowerCase();
const inFolder = (path: string, folder: string) => folder !== "" && (folderKey(path) === folderKey(folder) || folderKey(path).startsWith(`${folderKey(folder)}/`));

/** 받는 보관함 상태를 보고 무엇을 쓰고 무엇을 건너뛸지, 설정을 어떻게 맞출지 정한다. 덮어쓰기는 하지 않는다. */
export function planShareImport(input: ShareImportInput): ShareImportPlan {
  const { manifest, settings } = input;
  const write: string[] = [];
  const skipped: ShareImportPlan["skipped"] = [];
  const warnings: string[] = [];
  const claimed = new Map<string, string>();
  let questions = 0, banks = 0, keywords = 0, others = 0;
  for (const path of manifest.files) {
    const state = input.existing(path);
    if (state === "file") { skipped.push({ path, reason: "이미 있는 파일" }); continue; }
    if (state === "folder") { skipped.push({ path, reason: "같은 이름의 폴더가 있음" }); continue; }
    if (state === "blocked") { skipped.push({ path, reason: "대소문자나 한글 표기만 다른 이름이 있음" }); continue; }
    const ids = input.bankIds.get(path);
    if (ids?.length) {
      const clash = ids.find(id => {
        const owner = input.existingIdPath(id) ?? claimed.get(id);
        return owner !== undefined && owner !== path;
      });
      if (clash) { skipped.push({ path, reason: `문제 ID가 이미 다른 파일에 있음 (${clash})` }); continue; }
      for (const id of ids) claimed.set(id, path);
      questions += ids.length;
      banks += 1;
    } else if (inFolder(path, manifest.keywordFolder)) keywords += 1;
    else others += 1;
    write.push(path);
  }

  let sourceRoots: string[] | null = null;
  const root = manifest.sourceRoot;
  const current = settings.sourceRoots.map(normalizeSharePath);
  if (root === "") {
    if (current.length) warnings.push("공유본이 보관함 전체를 문제 폴더로 쓰던 기기에서 만들어졌습니다. 설정의 문제 폴더를 확인하세요.");
  } else if (current.length && !current.some(folder => folderKey(folder) === folderKey(root) || inFolder(root, folder))) {
    // 처음 쓰는 보관함이면 공유본 폴더를 기본 폴더로 삼아, 새 과목·문제도 그 아래에 만들어지게 한다.
    sourceRoots = input.rootsHaveQuestions ? [...current, root] : [root];
  }

  const keywordFolder = manifest.keywordFolder && folderKey(manifest.keywordFolder) !== folderKey(settings.keywordFolder)
    ? { from: settings.keywordFolder, to: manifest.keywordFolder, needsConfirm: input.keywordFolderHasNotes }
    : null;
  return { manifest, write, skipped, questions, banks, keywords, others, sourceRoots, keywordFolder, warnings };
}
