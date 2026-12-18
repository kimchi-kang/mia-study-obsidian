import { parseAutoAdvance, type AutoAdvanceSettings } from "../core/study-automation";
import type { App, DataAdapter } from "obsidian";
import { SwipeSensitivity } from "../core/study-swipe";
import { MiaSessionMode, ReviewCheckpoint, parseReviewCheckpoint } from "../core/navigation";
import type { StudyGrade } from "../core/fsrs-service";
import { parseSubjectExportFormat, parseSubjectExportOptions, type SubjectExportFormat, type SubjectExportOptions } from "../core/export-priority";
import { parseInterviewPreferences, type InterviewPreferences } from "../core/interview-queue";
import { parseStudyFeatures, type StudyFeatures } from "../core/study-features";

export interface StudySessionSummary {
  startedAt: number;
  grades: { id: string; grade: StudyGrade }[];
}

/**
 * 이번 세션에서 평가한 큐 위치와, 위치를 모르는 채 다시 열었을 때 이미 지나온 경계.
 * 다시 열어도 어느 위치를 평가했는지 알아야 이전·다음으로 오갈 때 평가한 문제가 '건너뜀'이 되지 않는다.
 * 이어하기 파일·범용 Sync 파일 형식을 바꾸지 않도록 기기 로컬 저장소에만 둔다.
 */
export interface StudySessionPositions {
  startedAt: number;
  queue: string[];
  attempts: { index: number; id: string; grade: StudyGrade }[];
  frontier: number;
  rated?: number[];
  resumeUpdatedAt?: string;
}

/** 위치·문제·평가가 큐와 하나라도 어긋나면 기록 전체를 버린다. */
export function parseSessionPositions(value: unknown): StudySessionPositions | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1 || typeof raw.startedAt !== "number" || !Number.isFinite(raw.startedAt) || !Array.isArray(raw.queue)
    || !raw.queue.every((id) => typeof id === "string" && id.length > 0) || !Array.isArray(raw.attempts)) return null;
  const queue = raw.queue as string[];
  if (typeof raw.frontier !== "number" || !Number.isInteger(raw.frontier) || raw.frontier < 0 || raw.frontier > queue.length) return null;
  const attempts: StudySessionPositions["attempts"] = [];
  const positions = new Set<number>();
  for (const entry of raw.attempts) {
    if (!entry || typeof entry !== "object") return null;
    const item = entry as Record<string, unknown>;
    if (typeof item.index !== "number" || !Number.isInteger(item.index) || item.index < 0 || item.index >= queue.length
      || positions.has(item.index) || typeof item.id !== "string" || queue[item.index] !== item.id
      || (item.grade !== 1 && item.grade !== 2 && item.grade !== 3 && item.grade !== 4)) return null;
    positions.add(item.index);
    attempts.push({ index: item.index, id: item.id, grade: item.grade });
  }
  const record: StudySessionPositions = { startedAt: raw.startedAt, queue: [...queue], attempts, frontier: raw.frontier };
  if (Array.isArray(raw.rated)) {
    const rated = new Set<number>(raw.rated);
    const indices = [...rated];
    if (indices.every(index => Number.isInteger(index) && index >= 0 && index < queue.length)
      && attempts.every(({ index }) => rated.has(index))) record.rated = indices;
  }
  if (typeof raw.resumeUpdatedAt === "string" && Number.isFinite(Date.parse(raw.resumeUpdatedAt))) {
    record.resumeUpdatedAt = raw.resumeUpdatedAt;
  }
  return record;
}

export interface StudyAppearance extends Partial<AutoAdvanceSettings> {
  size: "small" | "medium" | "large";
  density: "compact" | "detailed";
  focus: boolean;
  answerTimer: boolean;
  answerLayout: "stacked" | "split";
  memorizationOrder: "sequential" | "random";
  swipeEnabled: boolean;
  swipeSensitivity: SwipeSensitivity;
}
export interface StudyResume {
  queue: string[];
  seed: string[];
  skipped: string[];
  queueIndex: number;
  answerVisible: boolean;
  sessionMode: MiaSessionMode;
  updatedAt: string;
  scrollTop?: number;
  pageScrollTop?: number;
  conceptsOpen?: boolean;
  /** 빌드업·위험 문제처럼 고른 순서를 지키는 집중 시험이면 true. 첫 바퀴 동안 단기 재출제를 미룬다. */
  focusedReview?: boolean;
  /** 이 과목의 문제 전체로 시작한 암기 세션이면 그 과목 이름. 이어할 때 그 뒤 새로 생긴 카드를 끼워 넣는다. */
  wholeSubject?: string;
  reviewCheckpoint?: ReviewCheckpoint;
  sessionSummary?: StudySessionSummary;
}

function parseSessionSummary(value: unknown, queue: string[]): StudySessionSummary | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.startedAt !== "number" || !Number.isFinite(raw.startedAt) || raw.startedAt < 0 || !Array.isArray(raw.grades)) return undefined;
  const grades: StudySessionSummary["grades"] = [];
  const ids = new Set<string>();
  const scope = new Set(queue);
  for (const entry of raw.grades) {
    if (!entry || typeof entry !== "object") return undefined;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== "string" || !scope.has(item.id) || ids.has(item.id)
      || (item.grade !== 1 && item.grade !== 2 && item.grade !== 3 && item.grade !== 4)) return undefined;
    ids.add(item.id);
    grades.push({ id: item.id, grade: item.grade });
  }
  return { startedAt: raw.startedAt, grades };
}

export function parseStudyResume(value: unknown): StudyResume | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.queue) || !raw.queue.length || !raw.queue.every((id) => typeof id === "string" && id.length > 0)) return null;
  if (typeof raw.queueIndex !== "number" || !Number.isInteger(raw.queueIndex) || raw.queueIndex < 0 || raw.queueIndex > raw.queue.length) return null;
  if (raw.sessionMode !== "recall" && raw.sessionMode !== "browse") return null;
  if (typeof raw.updatedAt !== "string" || !Number.isFinite(Date.parse(raw.updatedAt))) return null;
  const checkpoint = raw.reviewCheckpoint === undefined ? undefined : parseReviewCheckpoint(raw.reviewCheckpoint);
  if (checkpoint === null) return null;
  const seed = Array.isArray(raw.seed) && raw.seed.every((id) => typeof id === "string" && id.length > 0) ? raw.seed : raw.queue;
  const skipped = Array.isArray(raw.skipped) ? raw.skipped.filter((id): id is string => typeof id === "string") : [];
  const sessionSummary = parseSessionSummary(raw.sessionSummary, raw.queue);
  return { queue: [...raw.queue], seed: [...seed], skipped, queueIndex: raw.queueIndex, answerVisible: raw.answerVisible === true, sessionMode: raw.sessionMode, updatedAt: raw.updatedAt,
    ...(sessionSummary ? { sessionSummary } : {}),
    ...(checkpoint ? { reviewCheckpoint: checkpoint } : {}),
    ...(typeof raw.scrollTop === "number" && Number.isFinite(raw.scrollTop) && raw.scrollTop >= 0 ? { scrollTop: raw.scrollTop } : {}),
    ...(typeof raw.pageScrollTop === "number" && Number.isFinite(raw.pageScrollTop) && raw.pageScrollTop >= 0 ? { pageScrollTop: raw.pageScrollTop } : {}),
    ...(typeof raw.conceptsOpen === "boolean" ? { conceptsOpen: raw.conceptsOpen } : {}),
    ...(raw.focusedReview === true && raw.sessionMode === "recall" ? { focusedReview: true } : {}),
    ...(typeof raw.wholeSubject === "string" && raw.wholeSubject.length > 0 && raw.sessionMode === "browse" ? { wholeSubject: raw.wholeSubject } : {}),
  };
}

export function parseStudyAppearance(value: unknown): StudyAppearance {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    // Preserve the legacy preference shape until an auto setting is saved; absent keys mean off.
    ...(("autoQuestionSeconds" in raw || "autoAnswerSeconds" in raw || "autoAnswerAction" in raw) ? parseAutoAdvance(raw) : {}),
    size: raw.size === "small" || raw.size === "large" ? raw.size : "medium",
    density: raw.density === "compact" ? "compact" : "detailed",
    focus: raw.focus === true,
    answerTimer: raw.answerTimer !== false,
    answerLayout: raw.answerLayout === "split" ? "split" : "stacked",
    memorizationOrder: raw.memorizationOrder === "sequential" ? "sequential" : "random",
    swipeEnabled: raw.swipeEnabled !== false,
    swipeSensitivity: raw.swipeSensitivity === "light" || raw.swipeSensitivity === "firm" ? raw.swipeSensitivity : "normal",
  };
}

/** 적색 야간 모드. 기기마다 따로 저장하며, 범위가 "app"이면 Obsidian 화면 전체에 적용한다. */
export type NightScope = "plugin" | "app";
export interface NightPreference { nightMode: boolean; nightScope: NightScope }

export function parseNightPreference(value: unknown): NightPreference {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { nightMode: raw.nightMode === true, nightScope: raw.nightScope === "plugin" ? "plugin" : "app" };
}

type StudyUiHost = Pick<App, "loadLocalStorage" | "saveLocalStorage"> & { vault: { adapter: Pick<DataAdapter, "exists" | "read" | "write"> } };

// Keep in-flight ordering across plugin module reloads in the same Obsidian App.
const RESUME_WRITES = Symbol.for("mia-study:resume-writes:v1");
interface ResumeWrites { pending: Promise<void>; checkpointRevision: number }
interface ResumeWriteHost { [RESUME_WRITES]?: Map<string, ResumeWrites> }
function resumeWrites(app: StudyUiHost, path: string): ResumeWrites {
  const host: StudyUiHost & ResumeWriteHost = app;
  let paths = host[RESUME_WRITES];
  if (!paths) {
    paths = new Map();
    Object.defineProperty(host, RESUME_WRITES, { value: paths });
  }
  let writes = paths.get(path);
  if (!writes) { writes = { pending: Promise.resolve(), checkpointRevision: 0 }; paths.set(path, writes); }
  return writes;
}

/** 기준 시각 뒤에 다른 기기가 이어하기를 저장해 자동 저장을 버렸다는 표시. 호출한 쪽에는 오류로 알리지 않는다. */
class SupersededResumeSave extends Error {}

/** Resume travels with the vault; reading preferences remain local to each device. */
export class StudyUiStore {
  private currentResume: StudyResume | null = null;
  private committedResume: StudyResume | null = null;
  private currentAppearance: StudyAppearance;
  private revision = 0;
  private loadRevision = 0;
  private filePresent = false;
  private committedUpdatedAt = "1970-01-01T00:00:00.000Z";
  /** 지금 들고 있는 이어하기(currentResume)의 시각. 저장 요청·불러오기·되돌리기 때 currentResume과 함께 바뀐다. */
  private currentUpdatedAt = "1970-01-01T00:00:00.000Z";
  private readonly resumeKey: string;
  private writes: Promise<void> = Promise.resolve();
  private readonly preferenceKey: string;
  private readonly exportPreferenceKey: string;
  private readonly exportFormatKey: string;
  private readonly interviewPreferenceKey: string;
  private readonly nightPreferenceKey: string;
  private readonly featureKey: string;
  private readonly positionsKey: string;
  private readonly sharedWrites: ResumeWrites;

  private readonly adapter: Pick<DataAdapter, "exists" | "read" | "write">;

  constructor(private readonly app: StudyUiHost, private readonly path: string, options: { localStatePath?: string; adapter?: Pick<DataAdapter, "exists" | "read" | "write"> } = {}) {
    this.sharedWrites = resumeWrites(app, path);
    const localPath = options.localStatePath ?? path;
    this.adapter = options.adapter ?? app.vault.adapter;
    this.preferenceKey = `mia-study:appearance:${localPath}`;
    this.exportPreferenceKey = `mia-study:subject-export:${localPath}`;
    this.exportFormatKey = `mia-study:subject-export-format:${localPath}`;
    this.interviewPreferenceKey = `mia-study:interview:${localPath}`;
    this.nightPreferenceKey = `mia-study:night:${localPath}`;
    this.featureKey = `mia-study:features:${localPath}`;
    this.resumeKey = `mia-study:resume-checkpoint:${localPath}`;
    this.positionsKey = `mia-study:session-positions:${localPath}`;
    this.currentAppearance = parseStudyAppearance(app.loadLocalStorage(this.preferenceKey));
  }
  get resume(): StudyResume | null { return this.currentResume ? structuredClone(this.currentResume) : null; }
  get sharedSnapshot(): { version: 1; resume: StudyResume | null; updatedAt: string } {
    return { version: 1, resume: this.resume, updatedAt: this.committedUpdatedAt };
  }
  get appearance(): StudyAppearance { return { ...this.currentAppearance }; }
  get features(): StudyFeatures {
    try { return parseStudyFeatures(this.app.loadLocalStorage(this.featureKey)); }
    catch { return parseStudyFeatures(undefined); }
  }
  get exportOptions(): SubjectExportOptions {
    return parseSubjectExportOptions(this.app.loadLocalStorage(this.exportPreferenceKey));
  }
  get exportFormat(): SubjectExportFormat {
    return parseSubjectExportFormat(this.app.loadLocalStorage(this.exportFormatKey));
  }
  get interviewPreferences(): InterviewPreferences {
    try { return parseInterviewPreferences(this.app.loadLocalStorage(this.interviewPreferenceKey)); }
    catch { return parseInterviewPreferences(undefined); }
  }
  get night(): NightPreference {
    // 기기 저장소를 읽지 못해도 플러그인 시작을 막지 않고 기본값(야간 꺼짐)을 쓴다.
    try { return parseNightPreference(this.app.loadLocalStorage(this.nightPreferenceKey)); }
    catch { return parseNightPreference(undefined); }
  }
  get hasResumeFile(): boolean { return this.filePresent; }
  get resumeRevision(): number { return this.sharedWrites.checkpointRevision; }
  /** 지금 들고 있는 이어하기의 시각. 화면은 이 값을 기준으로 삼아, 그 뒤 다른 기기가 바꾼 이어하기를 자동 저장으로 덮어쓰지 않는다. */
  get resumeUpdatedAt(): string { return this.currentUpdatedAt; }

  async load(): Promise<void> {
    const loadRevision = ++this.loadRevision;
    const revision = this.revision;
    // A local move still being saved must finish before checking the synced file.
    await this.writes;
    const adapter = this.adapter;
    const exists = await adapter.exists(this.path);
    const raw: unknown = exists ? JSON.parse(await adapter.read(this.path)) : { version: 1, resume: null };
    if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 1 || !("resume" in raw)) throw new Error("이어하기 파일 형식을 확인하세요.");
    const resume = parseStudyResume(raw.resume);
    if (raw.resume !== null && !resume) throw new Error("이어하기 정보가 손상되었습니다.");
    const diskTime = "updatedAt" in raw && typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : resume?.updatedAt ?? "1970-01-01T00:00:00.000Z";
    const checkpoint: unknown = this.app.loadLocalStorage(this.resumeKey);
    let chosen = resume, updatedAt = diskTime;
    if (checkpoint && typeof checkpoint === "object" && "resume" in checkpoint && "updatedAt" in checkpoint && typeof checkpoint.updatedAt === "string" && Number.isFinite(Date.parse(checkpoint.updatedAt))) {
      const local = parseStudyResume(checkpoint.resume);
      if ((checkpoint.resume === null || local) && Date.parse(checkpoint.updatedAt) > Date.parse(diskTime)) { chosen = local; updatedAt = checkpoint.updatedAt; }
    }
    if (revision === this.revision && loadRevision === this.loadRevision) { this.currentResume = chosen; this.currentUpdatedAt = updatedAt; this.committedResume = chosen; this.committedUpdatedAt = updatedAt; this.filePresent = exists; }
  }

  /**
   * `basedOn`을 주면, 그 시각 뒤에 이 기기나 다른 기기가 이어하기를 바꿨을 때 저장하지 않고 조용히 끝낸다.
   * 스크롤 위치처럼 사용자가 직접 고르지 않은 저장이 다른 기기의 최신 이어하기를 덮어쓰지 않게 한다.
   */
  saveResume(resume: StudyResume | null, options: { basedOn?: string } = {}): Promise<void> {
    const { basedOn } = options;
    if (basedOn !== undefined && basedOn !== this.currentUpdatedAt) return Promise.resolve();
    const revision = ++this.revision;
    this.currentResume = resume ? structuredClone(resume) : null;
    const snapshot = this.currentResume;
    const editTime = snapshot?.updatedAt ?? new Date().toISOString();
    const checkpoint = { version: 1, resume: this.currentResume, updatedAt: editTime };
    // Synchronous device checkpoint survives suspension before an asynchronous cloud write finishes.
    try { this.app.saveLocalStorage(this.resumeKey, checkpoint); }
    catch (error) { this.currentResume = this.committedResume; return Promise.reject(error); }
    this.currentUpdatedAt = editTime;
    const checkpointRevision = ++this.sharedWrites.checkpointRevision;
    const payload = JSON.stringify(checkpoint, null, 2);
    const write = this.sharedWrites.pending.then(async () => {
      const adapter = this.adapter;
      if (await adapter.exists(this.path)) {
        const raw: unknown = JSON.parse(await adapter.read(this.path));
        if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 1 || !("resume" in raw)) throw new Error("이어하기 파일 형식을 확인하세요.");
        const remote = parseStudyResume(raw.resume);
        if (raw.resume !== null && !remote) throw new Error("이어하기 정보가 손상되었습니다.");
        const remoteTime = "updatedAt" in raw && typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : remote?.updatedAt ?? "1970-01-01T00:00:00.000Z";
        if (basedOn !== undefined && Date.parse(remoteTime) > Date.parse(basedOn)) {
          // 기준 시각 뒤에 다른 기기가 저장했다. 그 이어하기를 받아들이고 이번 자동 저장은 버린다.
          this.committedResume = remote; this.committedUpdatedAt = remoteTime;
          throw new SupersededResumeSave();
        }
        if (Date.parse(remoteTime) > Date.parse(editTime)) {
          this.committedResume = remote; this.committedUpdatedAt = remoteTime;
          throw new Error("다른 기기의 더 최근 이어하기 위치가 있어 덮어쓰지 않았습니다. 시작 화면에서 이어하기를 다시 선택하세요.");
        }
      }
      const verify = async (): Promise<void> => {
        const raw: unknown = JSON.parse(await adapter.read(this.path));
        if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 1
          || !("resume" in raw) || !("updatedAt" in raw) || raw.updatedAt !== editTime
          || (raw.resume !== null && !parseStudyResume(raw.resume))
          || JSON.stringify(parseStudyResume(raw.resume)) !== JSON.stringify(parseStudyResume(snapshot))) {
          throw new Error("이어하기 위치를 저장한 뒤 파일에서 같은 내용을 확인하지 못했습니다. 최신 위치를 확인한 뒤 다시 시도하세요.");
        }
      };
      try { await adapter.write(this.path, payload); }
      catch (error) {
        // A rejected write may already be durable; do not roll its checkpoint back.
        try { await verify(); } catch { throw error; }
      }
      await verify();
      this.committedResume = snapshot;
      this.committedUpdatedAt = editTime;
      this.filePresent = true;
    });
    // Keep later saves usable; each caller still receives its own write failure.
    this.writes = write.catch(() => {});
    this.sharedWrites.pending = this.writes;
    return write.catch((error: unknown) => {
      if (revision === this.revision) {
        this.currentResume = this.committedResume;
        this.currentUpdatedAt = this.committedUpdatedAt;
        if (checkpointRevision === this.sharedWrites.checkpointRevision) {
          this.app.saveLocalStorage(this.resumeKey, { version: 1, resume: this.committedResume, updatedAt: this.committedUpdatedAt });
        }
      }
      if (error instanceof SupersededResumeSave && basedOn !== undefined) {
        // 화면이 이 저장 시각으로 남긴 평가 위치 기록은 기준 시각으로 되돌린다. 다른 기기의 평가를 이 기기가 아는 것으로 잘못 세지 않게 한다.
        this.rewindSessionPositions(editTime, basedOn);
        return;
      }
      throw error;
    });
  }

  updateAppearance(patch: Partial<StudyAppearance>): void {
    const next = parseStudyAppearance({ ...this.currentAppearance, ...patch });
    this.app.saveLocalStorage(this.preferenceKey, next);
    this.currentAppearance = next;
  }

  updateFeatures(patch: Partial<StudyFeatures>): StudyFeatures {
    const next = parseStudyFeatures({ ...this.features, ...patch });
    this.app.saveLocalStorage(this.featureKey, next);
    return next;
  }

  updateNight(patch: Partial<NightPreference>): NightPreference {
    const next = parseNightPreference({ ...this.night, ...patch });
    this.app.saveLocalStorage(this.nightPreferenceKey, next);
    return next;
  }

  saveExportOptions(options: SubjectExportOptions): void {
    this.app.saveLocalStorage(this.exportPreferenceKey, options);
  }

  saveExportFormat(format: SubjectExportFormat): void {
    this.app.saveLocalStorage(this.exportFormatKey, format);
  }

  /** 같은 세션(시작 시각·큐가 같음)의 평가 위치 기록만 돌려준다. 읽지 못하면 null. */
  sessionPositions(startedAt: number, queue: readonly string[]): StudySessionPositions | null {
    let record: StudySessionPositions | null;
    try { record = parseSessionPositions(this.app.loadLocalStorage(this.positionsKey)); }
    catch { return null; }
    if (!record || record.startedAt !== startedAt || record.queue.length !== queue.length
      || record.queue.some((id, index) => id !== queue[index])) return null;
    return record;
  }

  private rewindSessionPositions(from: string, to: string): void {
    try {
      const record = parseSessionPositions(this.app.loadLocalStorage(this.positionsKey));
      if (record?.resumeUpdatedAt === from) this.app.saveLocalStorage(this.positionsKey, { version: 1, ...record, resumeUpdatedAt: to });
    } catch { /* 고치지 못하면 다음 이어하기의 잠금 계산이 조금 덜 정확할 뿐이다. */ }
  }

  saveSessionPositions(record: StudySessionPositions | null): void {
    try { this.app.saveLocalStorage(this.positionsKey, record ? { version: 1, ...record } : null); }
    catch { /* 기기 저장소에 쓰지 못하면 다시 열 때 지나온 위치를 평가한 것으로 보는 처리로 대신한다. */ }
  }

  saveInterviewPreferences(preferences: InterviewPreferences): void {
    this.app.saveLocalStorage(this.interviewPreferenceKey, parseInterviewPreferences(preferences));
  }
}
