export interface ExportReceipt { path: string; count: number; warnings: string[]; openFile?: () => Promise<void>; revealFile?: () => void }

// 모바일에서도 플러그인을 불러올 수 있도록 데스크톱 API는 필요할 때만 가져온다.
interface PdfPrintOptions {
  pageSize: "A4";
  printBackground: boolean;
  preferCSSPageSize: boolean;
  displayHeaderFooter: boolean;
  headerTemplate: string;
  footerTemplate: string;
}

interface PdfWindow {
  loadFile(path: string): Promise<void>;
  webContents: { printToPDF(options: PdfPrintOptions): Promise<Uint8Array> };
  destroy(): void;
}

interface DesktopExportApi {
  // 최신 Electron에서는 remote가 빠질 수 있어 선택 속성으로 둔다.
  remote?: {
    app?: { getPath(name: "downloads"): string };
    BrowserWindow?: new (options: {
      show: boolean;
      webPreferences: { javascript: boolean; nodeIntegration: boolean; contextIsolation: boolean; sandbox: boolean };
    }) => PdfWindow;
  };
  shell: { openPath(path: string): Promise<string>; showItemInFolder(path: string): void };
}
function desktopApi(): DesktopExportApi { return require("electron"); }

export async function writeExportFile(directory: string, filename: string, data: ArrayBuffer): Promise<string> {
  const { writeFile }: typeof import("node:fs/promises") = require("node:fs/promises");
  const { join, basename }: typeof import("node:path") = require("node:path");
  const extension = filename.slice(filename.lastIndexOf("."));
  if (basename(filename) !== filename || (extension !== ".docx" && extension !== ".pdf" && extension !== ".zip")) throw new Error("잘못된 출력 파일 이름입니다.");
  const stem = filename.slice(0, -extension.length);
  for (let suffix = 1; ; suffix++) {
    const path = join(directory, `${stem}${suffix === 1 ? "" : ` ${suffix}`}${extension}`);
    try { await writeFile(path, new Uint8Array(data), { flag: "wx" }); return path; }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") continue;
      throw error;
    }
  }
}

export async function printHtmlToPdf(html: string): Promise<ArrayBuffer> {
  const { mkdtemp, rm, writeFile }: typeof import("node:fs/promises") = require("node:fs/promises");
  const { tmpdir }: typeof import("node:os") = require("node:os");
  const { join }: typeof import("node:path") = require("node:path");
  // Obsidian이 쓰는 Electron에서 remote가 빠지면 숨김 창을 만들 수 없으므로 원인을 알려 준다.
  const BrowserWindow = desktopApi().remote?.BrowserWindow;
  if (typeof BrowserWindow !== "function") throw new Error("이 Obsidian 버전에서는 PDF 출력을 쓸 수 없습니다. Word로 출력해 주세요.");
  const directory = await mkdtemp(join(tmpdir(), "mia-subject-pdf-"));
  let window: PdfWindow | undefined;
  try {
    const path = join(directory, "export.html");
    // 콘텐츠 보안 정책을 먼저 읽도록 문서 선언 바로 다음에 넣는다.
    const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`;
    const doctype = /^\s*<!doctype html>/iu.exec(html)?.[0] ?? "<!doctype html>";
    const markup = html.startsWith(doctype) ? html.slice(doctype.length) : html;
    await writeFile(path, `${doctype}${policy}${markup}`, "utf8");
    window = new BrowserWindow({ show: false, webPreferences: {
      javascript: false, nodeIntegration: false, contextIsolation: true, sandbox: true,
    } });
    await window.loadFile(path);
    const pdf = await window.webContents.printToPDF({
      pageSize: "A4", printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: '<div style="width:100%;text-align:center;font-size:9px;color:#000"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return Uint8Array.from(pdf).buffer;
  } finally {
    try { window?.destroy(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
}

/** 다운로드 폴더 경로. remote를 쓸 수 없는 Obsidian이면 null. */
export function downloadsDirectory(): string | null {
  const getPath = desktopApi().remote?.app?.getPath;
  return typeof getPath === "function" ? getPath.call(desktopApi().remote?.app, "downloads") : null;
}
export async function openExportFile(path: string): Promise<void> {
  const error = await desktopApi().shell.openPath(path);
  if (error) throw new Error(error);
}
export function revealExportFile(path: string): void { desktopApi().shell.showItemInFolder(path); }
