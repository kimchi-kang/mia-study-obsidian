import type { App, EventRef, TAbstractFile, TFile } from "obsidian";
import { ParsedQuestionFile, QuestionDiagnostic, QuestionRecord } from "../core/models";
import { parseQuestionFile } from "../core/question-parser";

function inSourceRoots(path: string, roots: string[]): boolean {
  if (roots.length === 0) return true;
  return roots.some((root) => {
    const normalized = root.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    return path === normalized || path.startsWith(`${normalized}/`);
  });
}

function normalizeRoot(root: string): string {
  return root.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
}

/**
 * 문제를 찾을 노트인지 판단한다. 키워드 폴더처럼 문제가 들어가지 않는 폴더는 건너뛰어
 * 시작할 때 읽는 노트 수를 줄인다. 단, 제외 폴더가 문제 폴더와 같거나 그 위 폴더면 제외하지 않는다.
 */
function isIndexedPath(path: string, roots: string[], excluded: string[]): boolean {
  if (!inSourceRoots(path, roots)) return false;
  const normalizedRoots = roots.map(normalizeRoot);
  return !excluded.map(normalizeRoot).some((folder) => folder !== ""
    && !normalizedRoots.some((root) => root === folder || root.startsWith(`${folder}/`))
    && (path === folder || path.startsWith(`${folder}/`)));
}

function subjectForPath(path: string, roots: string[]): string | undefined {
  const normalizedPath = path.replaceAll("\\", "/");
  const matchingRoot = roots
    .map((root) => root.replaceAll("\\", "/").replace(/^\/+|\/+$/g, ""))
    .filter((root) => normalizedPath.startsWith(`${root}/`))
    .sort((left, right) => right.length - left.length)[0];
  if (!matchingRoot) return undefined;
  const relativeParts = normalizedPath.slice(matchingRoot.length + 1).split("/").filter(Boolean);
  return relativeParts.length >= 2 ? relativeParts[0] : "미분류";
}

type RegisteredQuestion = QuestionRecord & { id: string };
/** 노트 하나를 읽은 결과와, 읽을 때 붙인 과목. */
type ParsedEntry = { file: ParsedQuestionFile; subject: string | undefined };

function registeredQuestions(questions: QuestionRecord[]): RegisteredQuestion[] {
  return questions.filter((question): question is RegisteredQuestion => question.id !== null);
}

function duplicateIdSet(questions: RegisteredQuestion[]): Set<string> {
  const counts = new Map<string, number>();
  for (const question of questions) counts.set(question.id, (counts.get(question.id) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
}

function uniqueRegisteredQuestions(questions: QuestionRecord[]): RegisteredQuestion[] {
  const registered = registeredQuestions(questions);
  const duplicates = duplicateIdSet(registered);
  return registered.filter((question) => !duplicates.has(question.id));
}

/** Questions hidden because the same ID is claimed by more than one file (typically a sync-app copy). */
export interface CrossFileDuplicateSummary {
  /** Distinct question IDs that are hidden from lists and study because of cross-file duplicates. */
  hiddenQuestions: number;
  /** Every file involved, with the other files it shares at least one ID with. Sorted by path. */
  files: Array<{ filePath: string; hiddenQuestions: number; sharesWith: string[] }>;
}

const MAX_NAMED_DUPLICATE_FILES = 3;
/** 보관함 이벤트로 바뀐 파일들의 화면 알림을 모으는 시간(ms). */
const DEFERRED_NOTIFY_MS = 300;
/** 동기화로 파일이 쏟아지는 동안 화면 알림을 모으는 시간(ms). 화면을 덜 다시 그려 휴대폰이 동기화·색인에 힘을 쓰게 한다. */
const BURST_NOTIFY_MS = 2000;
/** 한 번의 알림에 이만큼 이상 파일이 모였으면 동기화가 몰리는 중으로 본다. */
const BURST_FILE_COUNT = 10;
/** 전체 색인에서 동시에 읽는 노트 수. 수천 개를 한꺼번에 읽으면 휴대폰에서 메모리·디스크가 막힌다. */
const REBUILD_READ_CONCURRENCY = 16;
/** 파일 목록 순서는 기기마다 다르다(데스크톱·모바일). 색인 결과는 경로 순으로 고정해 어느 기기에서나 같게 한다. */
const filePathCollator = new Intl.Collator("ko", { numeric: true });
/** 색인 진행률 알림 간격(ms). */
const PROGRESS_NOTIFY_MS = 250;

/** 순서를 지키면서 최대 limit개씩만 동시에 처리한다. 첫 작업들은 호출 즉시 시작한다. */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const position = next;
      next += 1;
      results[position] = await task(items[position] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** 전체 색인 중 읽은 노트 수. */
export interface IndexLoadProgress { done: number; total: number }

function otherFilesLabel(paths: string[]): string {
  const shown = paths.slice(0, MAX_NAMED_DUPLICATE_FILES).join(", ");
  return paths.length > MAX_NAMED_DUPLICATE_FILES ? `${shown} 외 ${paths.length - MAX_NAMED_DUPLICATE_FILES}개` : shown;
}

export class QuestionIndex {
  private readonly byFile = new Map<string, ParsedQuestionFile>();
  /** byFile 항목을 읽을 때의 과목과 순번. 다시 읽지 않고 결과를 재사용해도 되는지 판단한다. */
  private readonly parsedMeta = new Map<string, { subject: string | undefined; revision: number }>();
  private readonly listeners = new Set<() => void>();
  private readonly progressListeners = new Set<() => void>();
  private progress: IndexLoadProgress | undefined;
  private progressTimer: number | undefined;
  private initialized = false;
  private cachedSnapshot: {
    registered: RegisteredQuestion[];
    byId: Map<string, RegisteredQuestion>;
    candidates: QuestionRecord[];
    diagnostics: QuestionDiagnostic[];
    duplicates: CrossFileDuplicateSummary;
  } | undefined;
  private eventRefs: EventRef[] = [];
  private startPromise: Promise<void> | undefined;
  /** 가장 최근에 시작한 전체 색인. 앞선 색인이 밀려나면 이것이 끝날 때 함께 끝난다. */
  private latestRebuild: Promise<void> | undefined;
  private refreshTimers = new Map<string, number>();
  /** 동기화로 여러 파일이 몰릴 때 화면 알림을 한 번으로 모으는 타이머. */
  private notifyTimer: number | undefined;
  /** 지난 화면 알림 뒤로 모인 파일 수와, 마지막 알림 때 모였던 수·시각. */
  private deferredFiles = 0;
  private lastBatchFiles = 0;
  private lastEmitAt = 0;
  private lastRebuildFiles = 0;
  private revision = 0;
  private rebuildRevision = 0;
  private lifetime = 0;
  private readonly pathRevisions = new Map<string, number>();

  constructor(
    private readonly app: App,
    private readonly getSourceRoots: () => string[],
    private readonly getManagedRoot?: () => string,
    private readonly getExcludedRoots: () => string[] = () => [],
  ) {}

  private isIndexed(path: string): boolean {
    return isIndexedPath(path, this.getSourceRoots(), this.getExcludedRoots());
  }

  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    const lifetime = this.lifetime;
    this.eventRefs.push(this.app.vault.on("create", (file) => this.onCreateOrModify(file)));
    this.eventRefs.push(this.app.vault.on("modify", (file) => this.onCreateOrModify(file)));
    this.eventRefs.push(this.app.vault.on("delete", (file) => this.remove(file.path)));
    this.eventRefs.push(this.app.vault.on("rename", (file, oldPath) => {
      this.remove(oldPath);
      if ("extension" in file) this.onCreateOrModify(file);
      else for (const child of this.app.vault.getMarkdownFiles()) {
        if (child.path.startsWith(`${file.path}/`)) this.onCreateOrModify(child);
      }
    }));
    this.startPromise = this.rebuild().catch((error: unknown) => {
      if (this.lifetime === lifetime) this.stop();
      throw error;
    });
    return this.startPromise;
  }

  stop(): void {
    this.lifetime += 1;
    this.startPromise = undefined;
    this.eventRefs.forEach((eventRef) => this.app.vault.offref(eventRef));
    this.eventRefs = [];
    for (const timer of this.refreshTimers.values()) window.clearTimeout(timer);
    this.refreshTimers.clear();
    this.cancelDeferredNotify();
    this.cancelProgressNotify();
    this.progress = undefined;
  }

  /**
   * 보관함 전체를 다시 색인한다. 도중에 더 새로운 전체 색인이 시작되면 그 결과가 반영될 때
   * 함께 끝난다 — 그래서 start()가 끝나면 첫 색인 결과가 실제로 준비돼 있다.
   */
  rebuild(): Promise<void> {
    const run = this.runRebuild();
    this.latestRebuild = run;
    return run;
  }

  private async runRebuild(): Promise<void> {
    const rebuildRevision = ++this.rebuildRevision;
    const revision = ++this.revision;
    const lifetime = this.lifetime;
    const files = this.app.vault.getMarkdownFiles().filter((file) => this.isIndexed(file.path));
    // Track even unread files so a folder deletion can invalidate their results.
    for (const file of files) this.pathRevisions.set(file.path, revision);
    const tracksProgress = !this.initialized;
    if (tracksProgress) this.progress = { done: 0, total: files.length };
    const parsed = await mapWithConcurrency(files, REBUILD_READ_CONCURRENCY, async (file) => {
      const result = await this.parse(file);
      if (tracksProgress && lifetime === this.lifetime && rebuildRevision === this.rebuildRevision && this.progress) {
        this.progress.done += 1;
        this.scheduleProgressNotify();
      }
      return result;
    });
    if (lifetime !== this.lifetime) return;
    if (rebuildRevision !== this.rebuildRevision) {
      // 실패는 그 색인을 부른 쪽이 받는다. 여기서는 끝나기만 기다린다.
      await this.latestRebuild?.catch(() => undefined);
      return;
    }
    for (const path of this.byFile.keys()) {
      if ((this.pathRevisions.get(path) ?? 0) <= revision) this.deleteEntry(path);
    }
    for (const item of parsed) {
      const path = item.file.filePath;
      if ((this.pathRevisions.get(path) ?? 0) <= revision && this.isIndexed(path)) this.setEntry(item, revision);
    }
    this.progress = undefined;
    this.cancelProgressNotify();
    this.lastRebuildFiles = files.length;
    this.initialized = true;
    this.emit();
  }

  /** 마지막 전체 색인에서 읽은 노트 수(시작 소요 시간 표시용). */
  get lastRebuildFileCount(): number {
    return this.lastRebuildFiles;
  }

  get isReady(): boolean {
    return this.initialized;
  }

  /** 첫 전체 색인 중이면 읽은 노트 수, 아니면 undefined. */
  get loadProgress(): IndexLoadProgress | undefined {
    return this.progress ? { ...this.progress } : undefined;
  }

  /** 첫 전체 색인 진행률이 바뀔 때(최대 250ms마다) 알린다. */
  subscribeProgress(listener: () => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /**
   * 색인이 읽은 뒤로 바뀌지 않은 노트면 같은 과목으로 읽은 문제 목록을 돌려준다.
   * 읽는 중이거나 다시 읽기를 기다리거나 읽기에 실패했으면 undefined — 호출한 쪽이 직접 읽는다.
   */
  freshQuestionsInFile(path: string, subject: string): QuestionRecord[] | undefined {
    const entry = this.byFile.get(path), meta = this.parsedMeta.get(path);
    if (!entry || !meta || meta.subject !== subject || meta.revision !== this.pathRevisions.get(path) || this.refreshTimers.has(path)) return undefined;
    if (entry.diagnostics.some((diagnostic) => diagnostic.code === "read-error")) return undefined;
    return entry.questions;
  }

  /** 등록 목록의 복사본을 만들지 않고 현재 색인 스냅샷을 비교한다. */
  get registeredVersion(): object {
    return this.snapshot;
  }

  get registered(): Array<QuestionRecord & { id: string }> {
    return this.snapshot.registered.slice();
  }

  get candidates(): QuestionRecord[] {
    return this.snapshot.candidates.slice();
  }

  get diagnostics(): QuestionDiagnostic[] {
    return this.snapshot.diagnostics.slice();
  }

  /** Cross-file duplicate IDs, grouped by file. Empty when no ID spans two files. */
  get crossFileDuplicates(): CrossFileDuplicateSummary {
    const { hiddenQuestions, files } = this.snapshot.duplicates;
    return { hiddenQuestions, files: files.map(file => ({ ...file, sharesWith: file.sharesWith.slice() })) };
  }

  questionById(id: string): RegisteredQuestion | undefined {
    return this.snapshot.byId.get(id);
  }

  questionsInFile(path: string): QuestionRecord[] {
    return this.byFile.get(path)?.questions ?? [];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 파일 하나를 다시 읽는다. deferNotify면 결과는 바로 반영하되 구독자 알림은
   * 잠시 모아 한 번만 보낸다(보관함 이벤트로 여러 파일이 한꺼번에 들어올 때).
   */
  async refreshFile(file: TFile, deferNotify = false): Promise<void> {
    const path = file.path;
    if (file.extension !== "md" || !this.isIndexed(path)) {
      this.remove(path);
      return;
    }
    const revision = ++this.revision;
    const lifetime = this.lifetime;
    this.pathRevisions.set(path, revision);
    const parsed = await this.parse(file);
    if (lifetime !== this.lifetime || this.pathRevisions.get(path) !== revision || file.path !== path || !this.isIndexed(path)) return;
    this.setEntry(parsed, revision);
    if (deferNotify) this.deferNotify();
    else this.emit();
  }

  private get snapshot(): NonNullable<QuestionIndex["cachedSnapshot"]> {
    if (this.cachedSnapshot) return this.cachedSnapshot;
    const all = [...this.byFile.values()]
      .sort((left, right) => filePathCollator.compare(left.filePath, right.filePath) || (left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0))
      .flatMap(file => file.questions);
    const registered = uniqueRegisteredQuestions(all);
    const diagnostics = [...this.byFile.values()].flatMap(file => file.diagnostics);
    const locations = new Map<string, RegisteredQuestion[]>();
    for (const question of registeredQuestions(all)) {
      const list = locations.get(question.id) ?? [];
      list.push(question);
      locations.set(question.id, list);
    }
    const perFile = new Map<string, { hidden: number; sharesWith: Set<string> }>();
    const hiddenIds = new Set<string>();
    for (const [id, questions] of locations) {
      if (questions.length < 2) continue;
      const paths = [...new Set(questions.map(question => question.filePath))].sort();
      if (paths.length < 2) continue;
      hiddenIds.add(id);
      const diagnosedFiles = new Set<string>();
      for (const question of questions) {
        const filePath = question.filePath;
        const others = paths.filter(path => path !== filePath);
        const entry = perFile.get(filePath) ?? { hidden: 0, sharesWith: new Set<string>() };
        entry.hidden += 1;
        for (const path of others) entry.sharesWith.add(path);
        perFile.set(filePath, entry);
        if (diagnosedFiles.has(filePath)) continue;
        diagnosedFiles.add(filePath);
        diagnostics.push({
          filePath,
          line: question.location.anchorLine ?? question.location.questionStartLine,
          code: "duplicate-id",
          message: `여러 파일에서 중복된 문제 ID: ${id} · 같은 ID가 있는 다른 파일: ${otherFilesLabel(others)}`,
        });
      }
    }
    const duplicates: CrossFileDuplicateSummary = {
      hiddenQuestions: hiddenIds.size,
      files: [...perFile].sort(([left], [right]) => left.localeCompare(right))
        .map(([filePath, entry]) => ({ filePath, hiddenQuestions: entry.hidden, sharesWith: [...entry.sharesWith].sort() })),
    };
    this.cachedSnapshot = {
      registered, byId: new Map(registered.map(question => [question.id, question])),
      candidates: all.filter(question => question.id === null), diagnostics, duplicates,
    };
    return this.cachedSnapshot;
  }

  private subjectFor(path: string): string | undefined {
    const roots = this.getSourceRoots();
    return subjectForPath(path, roots.length === 0 && this.getManagedRoot ? [this.getManagedRoot()] : roots);
  }

  /** 읽을 때 쓴 과목을 그대로 기록한다(저장 시점에 다시 계산하면 그 사이 설정이 바뀌었을 때 어긋난다). */
  private setEntry(entry: ParsedEntry, revision: number): void {
    this.byFile.set(entry.file.filePath, entry.file);
    this.parsedMeta.set(entry.file.filePath, { subject: entry.subject, revision });
  }

  private deleteEntry(path: string): boolean {
    this.parsedMeta.delete(path);
    return this.byFile.delete(path);
  }

  private async parse(file: TFile): Promise<ParsedEntry> {
    const path = file.path;
    let subject: string | undefined;
    try {
      subject = this.subjectFor(path);
      return { file: parseQuestionFile(path, await this.app.vault.cachedRead(file), subject ? { subject } : {}), subject };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { subject, file: {
        filePath: path,
        questions: [],
        diagnostics: [{
          filePath: path,
          line: 0,
          code: "read-error",
          message: `노트를 읽지 못했습니다: ${reason}`,
        }],
      } };
    }
  }

  private onCreateOrModify(file: TAbstractFile): void {
    if (!("extension" in file) || file.extension !== "md") return;
    const markdownFile = file as TFile;
    const previous = this.refreshTimers.get(file.path);
    if (previous !== undefined) window.clearTimeout(previous);
    this.refreshTimers.set(file.path, window.setTimeout(() => {
      this.refreshTimers.delete(file.path);
      void this.refreshFile(markdownFile, true);
    }, 150));
  }

  private remove(path: string, notify = true): void {
    const revision = ++this.revision;
    const paths = new Set([path, ...this.pathRevisions.keys(), ...this.byFile.keys(), ...this.refreshTimers.keys()]);
    let changed = false;
    for (const candidate of paths) {
      if (candidate !== path && !candidate.startsWith(`${path}/`)) continue;
      this.pathRevisions.set(candidate, revision);
      const timer = this.refreshTimers.get(candidate);
      if (timer !== undefined) window.clearTimeout(timer);
      this.refreshTimers.delete(candidate);
      changed = this.deleteEntry(candidate) || changed;
    }
    if (changed) this.cachedSnapshot = undefined;
    if (notify && changed) this.emit();
  }

  private emit(): void {
    this.cancelDeferredNotify();
    this.lastBatchFiles = this.deferredFiles;
    this.deferredFiles = 0;
    this.lastEmitAt = Date.now();
    this.cachedSnapshot = undefined;
    for (const listener of this.listeners) listener();
  }

  /**
   * 화면 알림을 잠시 모은다. 방금 알림에 파일이 많이 모였고(동기화로 쏟아지는 중)
   * 그 알림이 최근이면 더 길게 모아, 화면을 다시 그리는 횟수를 줄인다.
   */
  private deferNotify(): void {
    this.cachedSnapshot = undefined;
    this.deferredFiles += 1;
    if (this.notifyTimer !== undefined) return;
    const bursting = this.lastBatchFiles >= BURST_FILE_COUNT && Date.now() - this.lastEmitAt < BURST_NOTIFY_MS;
    this.notifyTimer = window.setTimeout(() => {
      this.notifyTimer = undefined;
      this.emit();
    }, bursting ? BURST_NOTIFY_MS : DEFERRED_NOTIFY_MS);
  }

  private scheduleProgressNotify(): void {
    if (this.progressTimer !== undefined || this.progressListeners.size === 0 || typeof window === "undefined") return;
    this.progressTimer = window.setTimeout(() => {
      this.progressTimer = undefined;
      for (const listener of this.progressListeners) listener();
    }, PROGRESS_NOTIFY_MS);
  }

  private cancelProgressNotify(): void {
    if (this.progressTimer === undefined) return;
    window.clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
  }

  private cancelDeferredNotify(): void {
    if (this.notifyTimer === undefined) return;
    window.clearTimeout(this.notifyTimer);
    this.notifyTimer = undefined;
  }
}

export const QuestionIndexInternals = { inSourceRoots, isIndexedPath, subjectForPath, uniqueRegisteredQuestions, mapWithConcurrency };
