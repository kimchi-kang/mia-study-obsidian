import { Platform, TFile } from "obsidian";
import type { App } from "obsidian";
import { parseSubjectExportOptions, prepareSubjectExport, type SubjectExportFormat, type SubjectExportOptions } from "../core/export-priority";
import type { FsrsService } from "../core/fsrs-service";
import type { ExportImage, ExportImageReader, SubjectExportResult } from "../core/subject-export";
import { downloadsDirectory, openExportFile, printHtmlToPdf, revealExportFile, writeExportFile, type ExportReceipt } from "./export-file";
import type { MiaHost } from "./mia-host";
import { ensureFolder } from "./vault-files";

type SubjectExportHost = MiaHost & { fsrs: FsrsService };

async function prepareExport(host: SubjectExportHost, subject: string, options: SubjectExportOptions) {
  await host.index.rebuild();
  const now = new Date();
  const questions = host.index.registered;
  const prepared = options.scope === "weak" || options.order === "weak"
    ? prepareSubjectExport(questions.filter((question) => question.subject === subject), host.store.reviews, host.fsrs, options, now, host.fsrs.targetRetention)
    : undefined;
  const readImage: ExportImageReader = (target, source) => readExportImage(host.app, target, source);
  return { questions: prepared?.questions ?? questions, presentation: prepared?.presentation, readImage, preparedAt: prepared ? now : undefined };
}

async function saveDesktopExport(filename: string, { data, count, warnings }: SubjectExportResult): Promise<ExportReceipt> {
  const directory = downloadsDirectory();
  if (directory === null) throw new Error("이 Obsidian 버전에서는 다운로드 폴더를 찾을 수 없습니다.");
  const path = await writeExportFile(directory, filename, data);
  return { path, count, warnings, openFile: () => openExportFile(path), revealFile: () => revealExportFile(path) };
}

/** 데스크톱은 다운로드 폴더, 모바일(또는 다운로드 폴더를 못 찾는 데스크톱)은 보관함에 Word 파일을 저장한다. */
export async function exportSubjectWord(
  host: SubjectExportHost,
  subject: string,
  options = parseSubjectExportOptions(undefined),
): Promise<ExportReceipt> {
  const { app } = host;
  const { questions, presentation, readImage, preparedAt } = await prepareExport(host, subject, options);
  const { exportSubjectDocx } = await import("../core/subject-export");
  const result = await exportSubjectDocx(subject, questions, readImage, presentation);
  const filename = subjectExportFilename(subject, options, preparedAt ?? new Date());
  // 다운로드 폴더를 쓸 수 없는 데스크톱은 모바일처럼 보관함에 저장한다.
  if (Platform.isDesktopApp && downloadsDirectory() !== null) return saveDesktopExport(filename, result);
  const folder = "MIA 출력";
  await ensureFolder(app, folder);
  const stem = `${folder}/${filename.slice(0, -5)}`;
  let path = `${stem}.docx`;
  for (let suffix = 2; app.vault.getAbstractFileByPath(path); suffix++) path = `${stem} ${suffix}.docx`;
  await app.vault.createBinary(path, result.data);
  return { path, count: result.count, warnings: result.warnings };
}

export async function exportSubjectPdf(host: SubjectExportHost, subject: string, options: SubjectExportOptions): Promise<ExportReceipt> {
  if (!Platform.isDesktopApp) throw new Error("PDF 출력은 데스크톱 앱에서만 할 수 있습니다.");
  const { questions, presentation, readImage, preparedAt } = await prepareExport(host, subject, options);
  const { exportSubjectHtml } = await import("../core/subject-export-html");
  const { html, count, warnings } = await exportSubjectHtml(subject, questions, readImage, presentation);
  const data = await printHtmlToPdf(html);
  const filename = subjectExportFilename(subject, options, preparedAt ?? new Date(), "pdf");
  return saveDesktopExport(filename, { data, count, warnings });
}

export function subjectExportFilename(subject: string, options: SubjectExportOptions, now: Date, format: SubjectExportFormat = "docx"): string {
  const safeSubject = subject.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, "_");
  const stamp = now.toISOString().replace(/[:.]/gu, "-");
  const scope = options.scope === "weak" ? " 부족한 문제" : "";
  const order = options.order === "weak" ? " 부족한 순" : "";
  return `${safeSubject} 질문 답변${scope}${order} ${stamp}.${format}`;
}

export async function readExportImage(app: App, target: string, source: string): Promise<ExportImage | null> {
  // Resolve vault attachments only; exporting never fetches remote resources.
  const isExternal = (path: string) => /^[a-z][a-z0-9+.-]*:/iu.test(path) || path.startsWith("//");
  if (isExternal(target)) return null;
  let decoded = target;
  try { decoded = decodeURIComponent(target); }
  catch (error) { if (!(error instanceof URIError)) throw error; }
  let file = isExternal(decoded) ? null : app.metadataCache.getFirstLinkpathDest(decoded, source);
  if (!(file instanceof TFile) && decoded !== target) file = app.metadataCache.getFirstLinkpathDest(target, source);
  if (!(file instanceof TFile)) return null;
  const extension = file.extension.toLowerCase();
  if (extension !== "png" && extension !== "jpg" && extension !== "jpeg" && extension !== "gif" && extension !== "bmp") return null;
  const data = await app.vault.readBinary(file);
  // Image decoders sniff bytes; the document media type must match those bytes too.
  const header = new Uint8Array(data, 0, Math.min(data.byteLength, 8));
  const startsWith = (signature: readonly number[]): boolean => signature.every((byte, index) => header[index] === byte);
  const type: ExportImage["type"] | null = startsWith([137, 80, 78, 71, 13, 10, 26, 10]) ? "png"
    : startsWith([255, 216, 255]) ? "jpg"
    : startsWith([71, 73, 70, 56, 55, 97]) || startsWith([71, 73, 70, 56, 57, 97]) ? "gif"
    : startsWith([66, 77]) ? "bmp" : null;
  if (!type) throw new Error(`지원하지 않는 이미지 형식입니다: ${file.path}`);
  const blob = new Blob([data]);
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve(); image.onerror = () => reject(new Error(`이미지를 읽을 수 없습니다: ${file.path}`)); image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error(`이미지 크기를 읽을 수 없습니다: ${file.path}`);
    return { data, type, width: image.naturalWidth, height: image.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
}
