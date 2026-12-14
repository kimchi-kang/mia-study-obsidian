import { reviewConflictKey, settingsConflictKey } from "../core/conflict-dismissals";
import { normalizeAnswerMs } from "../core/answer-time";
import { rebaseSettings, reviseSettings, settingsKey, settingsSnapshot } from "../core/settings-sync";
import { parseStudyManagement } from "../core/study-management";
import { parseTargetDates } from "../core/target-dates";
import { parseStudyProfiles } from "../core/simple-study-settings";
import { mergeIntoOwnedIncoming, mergeReviewData, nextReviewVersion } from "../core/review-sync";
import type { PluginDataStorage } from "./verified-plugin-storage";
import {
  DEFAULT_PLUGIN_DATA,
  DEFAULT_SETTINGS,
  GradeIntervalsMinutes,
  MAX_GRADE_INTERVAL_MINUTES,
  MiaPluginData,
  MiaSettings,
  QuestionReviewState,
  SettingsSnapshot,
  SerializedFsrsCard,
  SerializedReviewLog,
} from "../core/models";

const RESERVED_REVIEW_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  const number = finiteNumber(value, fallback);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

export function configuredPath(value: string, allowInternal = false): string | null {
  const normalized = value.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").trim();
  if (!normalized) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  if (!allowInternal && segments[0]?.toLocaleLowerCase("en") === ".obsidian") return null;
  return normalized;
}

export function parseSettings(value: unknown): MiaSettings {
  const raw = isRecord(value) ? value : {};
  const roots = Array.isArray(raw.sourceRoots)
    ? [...new Set(raw.sourceRoots
      .filter((item): item is string => typeof item === "string")
      .map((item) => configuredPath(item, true))
      .filter((item): item is string => item !== null))]
    : DEFAULT_SETTINGS.sourceRoots;
  const retention = finiteNumber(raw.targetRetention, DEFAULT_SETTINGS.targetRetention);
  const keywordFolder = typeof raw.keywordFolder === "string" ? configuredPath(raw.keywordFolder) : null;
  const gradeIntervalsMinutes: GradeIntervalsMinutes = {};
  if (isRecord(raw.gradeIntervalsMinutes)) {
    for (const grade of [1, 2, 3, 4] as const) {
      const minutes = raw.gradeIntervalsMinutes[grade];
      if (Object.hasOwn(raw.gradeIntervalsMinutes, grade) && typeof minutes === "number"
        && Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_GRADE_INTERVAL_MINUTES) gradeIntervalsMinutes[grade] = minutes;
    }
  }
  const targetDates = parseTargetDates(raw.targetDates);
  return {
    ...(targetDates.length ? { targetDates } : {}),
    ...(raw.savedStudyProfiles !== undefined ? { savedStudyProfiles: parseStudyProfiles(raw.savedStudyProfiles) } : {}),
    studyManagement: parseStudyManagement(raw.studyManagement),
    sourceRoots: roots,
    targetRetention: Math.min(0.99, Math.max(0.7, retention)),
    maximumIntervalDays: positiveInteger(raw.maximumIntervalDays, DEFAULT_SETTINGS.maximumIntervalDays),
    gradeIntervalsMinutes,
    keywordFolder: keywordFolder ?? DEFAULT_SETTINGS.keywordFolder,
  };
}

function isDateString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function isNonnegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonnegativeInteger(value: unknown): value is number {
  return isNonnegativeNumber(value) && Number.isInteger(value);
}

function isCardState(value: unknown): value is number {
  return isNonnegativeInteger(value) && value <= 3;
}

function isStudyRating(value: unknown): value is number {
  return isNonnegativeInteger(value) && value >= 1 && value <= 4;
}

function parseCard(value: unknown): SerializedFsrsCard | null {
  if (!isRecord(value)) return null;
  if (!isDateString(value.due) || !isNonnegativeNumber(value.stability) || !isNonnegativeNumber(value.difficulty)) return null;
  if (!isNonnegativeNumber(value.elapsed_days) || !isNonnegativeNumber(value.scheduled_days)) return null;
  if (!isNonnegativeInteger(value.learning_steps) || !isNonnegativeInteger(value.reps) || !isNonnegativeInteger(value.lapses)) return null;
  if (!isCardState(value.state)) return null;
  if (value.last_review !== undefined && !isDateString(value.last_review)) return null;

  return {
    due: value.due,
    stability: value.stability,
    difficulty: value.difficulty,
    elapsed_days: value.elapsed_days,
    scheduled_days: value.scheduled_days,
    learning_steps: value.learning_steps,
    reps: value.reps,
    lapses: value.lapses,
    state: value.state,
    ...(value.last_review ? { last_review: value.last_review } : {}),
  };
}

function parseLog(value: unknown): SerializedReviewLog | null {
  if (!isRecord(value) || !isStudyRating(value.rating) || !isCardState(value.state)) return null;
  if (!isDateString(value.due) || !isDateString(value.review)) return null;
  if (!isNonnegativeNumber(value.stability) || !isNonnegativeNumber(value.difficulty)) return null;
  if (!isNonnegativeNumber(value.elapsed_days) || !isNonnegativeNumber(value.last_elapsed_days)) return null;
  if (!isNonnegativeNumber(value.scheduled_days) || !isNonnegativeInteger(value.learning_steps)) return null;
  const answer_ms = normalizeAnswerMs(value.answer_ms);
  return {
    rating: value.rating,
    state: value.state,
    due: value.due,
    stability: value.stability,
    difficulty: value.difficulty,
    elapsed_days: value.elapsed_days,
    last_elapsed_days: value.last_elapsed_days,
    scheduled_days: value.scheduled_days,
    learning_steps: value.learning_steps,
    review: value.review,
    ...(answer_ms === undefined ? {} : { answer_ms }),
  };
}

function parseReview(value: unknown): QuestionReviewState | null {
  if (!isRecord(value) || !Array.isArray(value.history)) return null;
  const card = parseCard(value.card);
  if (!card) return null;
  const history: SerializedReviewLog[] = [];
  for (const entry of value.history) {
    const log = parseLog(entry);
    if (!log) return null;
    history.push(log);
  }
  return { card, history, lastRating: history.at(-1)?.rating ?? null };
}

interface ParsedReviews {
  reviews: Record<string, QuestionReviewState>;
  quarantined: Record<string, unknown>;
}

function parseReviews(value: unknown, existingQuarantine: unknown = {}): ParsedReviews {
  const reviews: Record<string, QuestionReviewState> = {};
  const quarantined: Record<string, unknown> = isRecord(existingQuarantine) ? { ...existingQuarantine } : {};
  if (!isRecord(value)) return { reviews, quarantined };
  for (const [id, rawReview] of Object.entries(value)) {
    const review = parseReview(rawReview);
    if (review) {
      reviews[id] = review;
    } else {
      if (Object.hasOwn(quarantined, id) && JSON.stringify(quarantined[id]) !== JSON.stringify(rawReview)) {
        throw new InvalidReviewDataError("같은 문제의 격리 원본이 서로 달라 저장을 중단했습니다. 원본들을 백업한 뒤 확인하세요.");
      }
      quarantined[id] = rawReview;
    }
  }
  return { reviews, quarantined };
}

class InvalidReviewDataError extends Error {}

function assertReviewKey(id: string): void {
  if (RESERVED_REVIEW_KEYS.has(id)) {
    throw new InvalidReviewDataError("복습 기록에 안전하게 처리할 수 없는 문제 키가 있습니다. 원본을 덮어쓰지 않았습니다.");
  }
}
class UnsupportedReviewDataVersionError extends InvalidReviewDataError {}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:.+$/.test(value) && Number.isFinite(Date.parse(value.slice(0, 24)));
}

function recordDismissals(data: MiaPluginData, keys: readonly string[]): void {
  if (!keys.length) return;
  const dismissals = data.conflictDismissals ?? {};
  const revision = nextReviewVersion(dismissals);
  for (const key of keys) dismissals[key] = revision;
  data.conflictDismissals = Object.fromEntries(Object.keys(dismissals).sort().map(key => [key, dismissals[key]!]));
}

export function parsePluginData(raw: unknown): MiaPluginData {
  if (raw === null || raw === undefined) return structuredClone(DEFAULT_PLUGIN_DATA);
  if (!isRecord(raw)) throw new InvalidReviewDataError("복습 기록의 저장 형식이 손상되었습니다. 원본을 덮어쓰지 않았습니다.");
  const record = raw;
  if (record.version !== undefined && record.version !== 1) {
    throw new UnsupportedReviewDataVersionError("이 버전에서 지원하지 않는 복습 기록입니다. 모든 기기의 플러그인 버전을 확인하세요.");
  }
  for (const field of ["settings", "reviews", "quarantinedReviews", "reviewVersions", "reviewConflicts"]) {
    if (record[field] !== undefined && !isRecord(record[field])) {
      throw new InvalidReviewDataError("복습 기록의 저장 형식이 손상되었습니다. 원본을 덮어쓰지 않았습니다.");
    }
    // Reject inherited object keys before plain record maps can reinterpret them.
    if (field !== "settings" && isRecord(record[field])) {
      for (const id of Object.keys(record[field])) assertReviewKey(id);
    }
  }
  const parsed = parseReviews(record.reviews, record.quarantinedReviews);
  const reviewVersions: Record<string, string> = {};
  if (isRecord(record.reviewVersions)) for (const [id, value] of Object.entries(record.reviewVersions)) {
    if (!isRevision(value)) {
      throw new InvalidReviewDataError("복습 기록의 수정 번호가 손상되어 저장을 중단했습니다.");
    }
    reviewVersions[id] = value;
  }
  const reviewConflicts: Record<string, QuestionReviewState[]> = {};
  if (isRecord(record.reviewConflicts)) for (const [id, value] of Object.entries(record.reviewConflicts)) {
    if (!Array.isArray(value)) throw new InvalidReviewDataError("보관된 평가 이력이 손상되어 저장을 중단했습니다.");
    const states: QuestionReviewState[] = [];
    for (const entry of value) {
      const state = parseReview(entry);
      if (!state) throw new InvalidReviewDataError("보관된 평가 이력이 손상되어 저장을 중단했습니다.");
      states.push(state);
    }
    if (states.length) reviewConflicts[id] = states;
  }
  const result: MiaPluginData = { version: 1, settings: parseSettings(record.settings), reviews: parsed.reviews, quarantinedReviews: parsed.quarantined, reviewVersions, reviewConflicts };
  if (record.settingsSync !== undefined) {
    const meta = record.settingsSync;
    const validIdentity = (item: unknown): item is Record<string, unknown> & { id: string; ancestors: string[] } => isRecord(item) && typeof item.id === "string" && item.id.length > 0 && Array.isArray(item.ancestors) && item.ancestors.every(id => typeof id === "string" && id.length > 0) && !item.ancestors.includes(item.id);
    if (!validIdentity(meta) || !isRecord(meta) || !Array.isArray(meta.conflicts)) throw new InvalidReviewDataError("설정 변경 보관 정보가 손상되어 저장을 중단했습니다.");
    const conflicts = meta.conflicts.map((item: unknown) => {
      if (!validIdentity(item) || !isRecord(item) || !isRecord(item.settings)) throw new InvalidReviewDataError("보관된 설정이 손상되어 저장을 중단했습니다.");
      const original = structuredClone(item.settings);
      // Pre-1.4 archives have the same mixed interday policy implicitly. Migrate
      // only the absent field; explicit invalid values still fail strict validation.
      if (isRecord(original.studyManagement) && !Object.hasOwn(original.studyManagement, "interdayLearningOrder")) {
        original.studyManagement.interdayLearningOrder = DEFAULT_SETTINGS.studyManagement.interdayLearningOrder;
      }
      // Learn-ahead was added in 1.4.19; older archived branches use its default too.
      if (isRecord(original.studyManagement) && !Object.hasOwn(original.studyManagement, "learnAheadMinutes")) {
        original.studyManagement.learnAheadMinutes = DEFAULT_SETTINGS.studyManagement.learnAheadMinutes;
      }
      const settings = parseSettings(original);
      // This optional list recovers valid entries from partially malformed input,
      // including archived settings, without relaxing validation of other fields.
      delete original.targetDates;
      if (settings.targetDates) original.targetDates = settings.targetDates;
      if (settingsKey(settings) !== settingsKey(original)) throw new InvalidReviewDataError("보관된 설정이 손상되어 저장을 중단했습니다.");
      return { id: item.id, ancestors: [...item.ancestors], settings };
    });
    result.settingsSync = { id: meta.id, ancestors: [...meta.ancestors], conflicts };
  }
  if (record.conflictDismissals !== undefined) {
    if (!isRecord(record.conflictDismissals)) throw new InvalidReviewDataError("보관 기록 삭제 정보가 손상되어 저장을 중단했습니다.");
    const dismissals: Record<string, string> = {};
    for (const [key, revision] of Object.entries(record.conflictDismissals)) {
      if (!/^(review|settings):[0-9a-f]{32}$/.test(key) || !isRevision(revision)) throw new InvalidReviewDataError("보관 기록 삭제 정보가 손상되어 저장을 중단했습니다.");
      dismissals[key] = revision;
    }
    if (Object.keys(dismissals).length) {
      result.conflictDismissals = dismissals;
      for (const [id, reviews] of Object.entries(reviewConflicts)) {
        const kept = reviews.filter(review => !Object.hasOwn(dismissals, reviewConflictKey(id, review)));
        if (kept.length) reviewConflicts[id] = kept;
        else delete reviewConflicts[id];
      }
      if (result.settingsSync) result.settingsSync.conflicts = result.settingsSync.conflicts.filter(item => !Object.hasOwn(dismissals, settingsConflictKey(item.id)));
    }
  }
  return result;
}

class ReviewChangedError extends Error {}

const DATA_WRITES = Symbol.for("mia-study:data-writes:v1");
/** 저장 대기열의 끝. 같은 대기열을 쓰는 저장소는 앞선 저장이 끝난 뒤에야 다음 저장을 시작한다. */
export interface DataWriteQueue { tail: Promise<void> }
interface DataWriteHost { [DATA_WRITES]?: DataWriteQueue }

/**
 * Obsidian 앱에 붙여 둔 data.json 저장 대기열. 플러그인을 다시 켜도(업데이트 등) 앱 객체는 그대로라,
 * 이전 인스턴스가 끝내지 못한 저장 뒤에 새 인스턴스의 저장이 이어진다. 늦게 끝난 이전 저장이 새 평가를 덮어쓰지 않게 한다.
 */
export function sharedDataWriteQueue(app: object): DataWriteQueue {
  const host: object & DataWriteHost = app;
  let queue = host[DATA_WRITES];
  if (!queue) {
    queue = { tail: Promise.resolve() };
    Object.defineProperty(host, DATA_WRITES, { value: queue });
  }
  return queue;
}

/** 불러오기 전에 앞선 저장을 기다리는 최대 시간. 끝나지 않는 저장 때문에 플러그인 시작이 멈추지 않게 한다. */
const LOAD_WAIT_MS = 5000;

function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = (): void => { clearTimeout(timer); resolve(); };
    promise.then(done, done);
  });
}

export interface ReviewRecovery {
  readPending?(): unknown;
  writePending?(data: MiaPluginData | null): void;
  read(): unknown;
  write(data: MiaPluginData): void;
  onWarning?(message: string): void;
}

export class MiaDataStore {
  private data: MiaPluginData = structuredClone(DEFAULT_PLUGIN_DATA);
  private writePending = false;
  private pending: MiaPluginData | null = null;
  private pendingReadFailed = false;
  private listeners = new Set<() => void>();
  private recoveryWriteFailed = false;
  private pendingWriteFailed = false;
  private pendingClearFailed = false;
  private recoveryReadFailed = false;
  private unchangedSync: { rawText: string | undefined; data: MiaPluginData } | null = null;
  loadWarnings: string[] = [];

  constructor(
    private readonly plugin: PluginDataStorage,
    private readonly recovery?: ReviewRecovery,
    private readonly writes: DataWriteQueue = { tail: Promise.resolve() },
  ) {}

  async load(): Promise<void> {
    // 플러그인을 다시 켠 직후라면 이전 인스턴스의 저장(미완료 사본 정리 포함)이 끝난 뒤에 읽는다.
    await settleWithin(this.writes.tail, LOAD_WAIT_MS);
    this.unchangedSync = null;
    this.loadWarnings = [];
    this.recoveryReadFailed = false;
    let disk: MiaPluginData | undefined;
    let diskMissing = false;
    let diskError: unknown;
    try {
      const raw = await this.plugin.loadData();
      diskMissing = raw === null || raw === undefined;
      disk = parsePluginData(raw);
    } catch (error) {
      if (error instanceof UnsupportedReviewDataVersionError) throw error;
      diskError = error;
    }
    let recovered: MiaPluginData | undefined;
    try {
      const raw = this.recovery?.read();
      if (raw !== null && raw !== undefined) recovered = parsePluginData(raw);
    }
    catch {
      this.recoveryReadFailed = true;
      this.loadWarnings.push("기기 내 복구 사본을 읽지 못했습니다. 복구 원본을 보존하기 위해 이번 실행에서는 사본을 갱신하지 않습니다. 저장소 상태를 확인한 뒤 다시 시작하세요.");
    }
    if (!disk) {
      if (!recovered) throw diskError;
      this.data = recovered;
      this.loadWarnings.push("보관함의 복습 기록을 읽지 못해 기기 내 복구 사본을 불러왔습니다. 원본 오류가 해결되기 전에는 평가를 저장할 수 없습니다.");
    } else {
      // Both states were freshly parsed above and are owned by this load.
      this.data = recovered ? (diskMissing ? recovered : mergeIntoOwnedIncoming(recovered, disk)) : disk;
    }
    try {
      const pending = this.recovery?.readPending?.();
      this.pending = pending === null || pending === undefined ? null : parsePluginData(pending);
      this.pendingReadFailed = false;
      if (this.pending) this.loadWarnings.push("완료를 확인하지 못한 저장 사본이 있습니다. 시작 화면에서 미완료 저장 확인을 선택하세요. 자동 재평가는 하지 않았습니다.");
    } catch {
      this.pendingReadFailed = true;
      this.loadWarnings.push("미완료 저장 사본을 읽지 못해 새 저장을 중단합니다. 기기 로컬 저장소를 백업한 뒤 확인하세요.");
    }
    const quarantinedCount = Object.keys(this.data.quarantinedReviews).length;
    if (quarantinedCount) this.loadWarnings.push(`손상되었거나 호환되지 않는 복습 기록 ${quarantinedCount}개를 격리했습니다.`);
  }

  get hasPendingRecovery(): boolean { return this.pending !== null; }

  get pendingRecovery(): MiaPluginData | null { return this.pending ? structuredClone(this.pending) : null; }

  async retryPending(): Promise<void> {
    await this.enqueue(async () => {
      if (this.pendingReadFailed) throw new Error("미완료 사본을 읽을 수 없습니다. 로컬 저장소를 보존하세요.");
      if (!this.pending) return;
      const merged = mergeReviewData(this.pending, mergeReviewData(this.data, parsePluginData(await this.plugin.loadData())));
      await this.persist(merged);
      this.data = merged;
      this.writeRecovery(merged);
      this.emit();
    });
  }

  get settingsConflicts() { return this.data.settingsSync?.conflicts ?? []; }

  get conflicts(): Readonly<Record<string, QuestionReviewState[]>> { return this.data.reviewConflicts; }

  synchronize(): Promise<void> {
    // A delivered file can disappear before the queued refresh runs if our host
    // write is still pending. Observe it now; merge using the existing rules only
    // after that write completes. Keep errors observable rather than invent data.
    const observed = this.writePending
      ? this.plugin.loadData().then(raw => ({ value: parsePluginData(raw) })).catch((error: unknown) => ({ error }))
      : null;
    return this.enqueue(async () => {
      try {
        const observation = await observed;
        if (observation && "error" in observation) throw observation.error;
        const raw = await this.plugin.loadData();
        const rawText = JSON.stringify(raw);
        if (!observed && !this.recoveryWriteFailed && this.unchangedSync?.data === this.data
          && this.unchangedSync.rawText === rawText) return;

        this.unchangedSync = null;
        const incoming = parsePluginData(raw);
        const delivered = observation ? mergeReviewData(observation.value, incoming) : incoming;
        const merged = mergeReviewData(this.data, delivered);
        let mergedText = JSON.stringify(merged);
        const needsSave = mergedText !== JSON.stringify(incoming);
        if (needsSave) {
          if (this.pending || this.pendingReadFailed) throw new Error("미완료 저장을 먼저 확인·재시도하세요. 외부 파일과 사본은 유지했습니다.");
          // 큰 스냅샷을 쓰기 전에 놓고 쓰기가 끝난 값을 비교한다.
          mergedText = "";
          await this.persist(merged);
          mergedText = JSON.stringify(merged);
        }
        const changed = mergedText !== JSON.stringify(this.data);
        this.data = merged;
        this.writeRecovery(merged);
        if (changed) this.emit();
        if (!needsSave && !changed && !this.recoveryWriteFailed) {
          this.unchangedSync = { rawText, data: merged };
        }
      } catch (error) {
        this.unchangedSync = null;
        throw error;
      }
    });
  }

  get settings(): MiaSettings {
    return this.data.settings;
  }

  get reviews(): Readonly<Record<string, QuestionReviewState>> {
    return this.data.reviews;
  }

  getReview(questionId: string): QuestionReviewState | undefined {
    return Object.hasOwn(this.data.reviews, questionId) ? this.data.reviews[questionId] : undefined;
  }

  getReviewVersion(questionId: string): string | null { return Object.hasOwn(this.data.reviewVersions, questionId) ? this.data.reviewVersions[questionId]! : null; }

  async updateSettings(patch: Partial<MiaSettings>, expectedBase?: MiaSettings): Promise<void> {
    const baseData = structuredClone(this.data);
    const baseline = structuredClone(expectedBase ?? baseData.settings);
    const intended = parseSettings({ ...baseline, ...structuredClone(patch) });
    let conflicts: string[] = [];
    await this.commit((next) => {
      const result = rebaseSettings(baseline, intended, next.settings);
      conflicts = result.conflicts;
      if (conflicts.length) {
        // Keep the current settings active and archive the complete attempted
        // branch. No timestamp or guessed per-field history chooses a winner.
        const candidate = { id: crypto.randomUUID(), ancestors: [] as string[], settings: intended };
        const current = settingsSnapshot(next);
        next.settingsSync = { id: current.id, ancestors: current.ancestors,
          conflicts: [...(next.settingsSync?.conflicts ?? []), candidate] };
        return;
      }
      const settings = parseSettings(result.value);
      if (JSON.stringify(settings) !== JSON.stringify(next.settings)) {
        reviseSettings(next);
        next.settings = settings;
      }
    });
    if (conflicts.length) throw new Error(`다른 기기와 같은 설정을 다르게 수정했습니다 (${conflicts.join(", ")}). 현재 설정은 유지하고 입력한 설정도 보관했습니다. 시작 화면의 보관된 설정 확인에서 비교·적용하세요.`);
  }

  async dismissReviewConflicts(expected: Readonly<Record<string, QuestionReviewState[]>>, all = false): Promise<void> {
    await this.commit(next => {
      const ids = Object.keys(expected);
      if (all && ids.length !== Object.keys(next.reviewConflicts).length) {
        throw new ReviewChangedError("보관된 평가 이력이 달라졌습니다. 다시 확인하세요.");
      }
      const dismissed: string[] = [];
      for (const id of ids) {
        const keys = (reviews: QuestionReviewState[] = []) => [...new Set(reviews.map(review => reviewConflictKey(id, review)))].sort();
        const confirmed = keys(expected[id]);
        if (JSON.stringify(confirmed) !== JSON.stringify(keys(next.reviewConflicts[id]))) {
          throw new ReviewChangedError("보관된 평가 이력이 달라졌습니다. 다시 확인하세요.");
        }
        for (const key of confirmed) dismissed.push(key);
      }
      recordDismissals(next, dismissed);
      for (const id of ids) delete next.reviewConflicts[id];
    });
  }

  async dismissSettingsConflict(expected: SettingsSnapshot): Promise<void> {
    await this.commit(next => {
      const meta = next.settingsSync;
      const item = meta?.conflicts.find(conflict => conflict.id === expected.id);
      if (!meta || !item || settingsKey(item) !== settingsKey(expected)) throw new ReviewChangedError("보관된 설정이 달라졌습니다. 다시 확인하세요.");
      meta.conflicts = meta.conflicts.filter(conflict => conflict.id !== expected.id);
      recordDismissals(next, [settingsConflictKey(expected.id)]);
    });
  }

  async restoreSettingsConflict(id: string): Promise<void> {
    await this.commit(next => {
      const chosen = next.settingsSync?.conflicts.find(item => item.id === id);
      if (!chosen) throw new Error("보관된 설정이 달라졌습니다. 다시 확인하세요.");
      const previous = settingsSnapshot(next);
      const alternatives = next.settingsSync!.conflicts.filter(item => item.id !== id);
      reviseSettings(next);
      next.settingsSync!.ancestors = [...new Set([...next.settingsSync!.ancestors, chosen.id, ...chosen.ancestors])].sort();
      // If the previously active version was dismissed elsewhere, archive it
      // under a new ID here so this explicit restore still has its safety copy.
      if (next.conflictDismissals && Object.hasOwn(next.conflictDismissals, settingsConflictKey(previous.id))) {
        previous.ancestors.push(previous.id);
        previous.id = crypto.randomUUID();
      }
      next.settingsSync!.conflicts = [...alternatives, previous];
      recordDismissals(next, [settingsConflictKey(id)]);
      next.settings = structuredClone(chosen.settings);
    });
  }

  async setReview(questionId: string, state: QuestionReviewState, expected?: { state: QuestionReviewState | undefined }): Promise<void> {
    assertReviewKey(questionId);
    const review = structuredClone(state);
    await this.commit((next) => {
      if (expected && JSON.stringify(next.reviews[questionId]) !== JSON.stringify(expected.state)) throw new ReviewChangedError("다른 기기에서 이 문제의 평가가 변경되었습니다. 최신 기록을 확인한 뒤 다시 평가하세요.");
      next.reviews[questionId] = review;
      next.reviewVersions[questionId] = nextReviewVersion(next.reviewVersions);
    });
  }

  /**
   * `discardPendingOnFailure`는 실패하면 호출한 쪽이 변경을 되돌리는 작업(문제 삭제)에 쓴다. 파일에 쓰이지 않은 것을
   * 다시 읽어 확인하면 미완료 사본도 버려, 나중에 재시도해도 되살아난 문제의 기록이 지워지지 않게 한다.
   */
  async removeReview(questionId: string, expected?: { state: QuestionReviewState | undefined; removeArchives?: true; discardPendingOnFailure?: true }): Promise<void> {
    await this.removeReviewStates([questionId], expected, expected?.removeArchives === true, expected?.discardPendingOnFailure === true);
  }

  async removeReviews(questionIds: readonly string[], expected?: { state: QuestionReviewState | undefined }): Promise<void> {
    await this.removeReviewStates(questionIds, expected, true);
  }

  private async removeReviewStates(questionIds: readonly string[], expected: { state: QuestionReviewState | undefined } | undefined, removeArchives: boolean, discardPendingOnFailure = false): Promise<void> {
    const ids = [...new Set(questionIds)];
    if (!ids.length) return;
    for (const id of ids) assertReviewKey(id);
    await this.commit((next) => {
      if (expected) {
        for (const id of ids) {
          if (JSON.stringify(next.reviews[id]) !== JSON.stringify(expected.state)) throw new ReviewChangedError("다른 기기에서 평가가 변경되어 취소하지 않았습니다.");
        }
      }
      const revision = nextReviewVersion(next.reviewVersions);
      const dismissed: string[] = [];
      for (const id of ids) {
        if (removeArchives) {
          const active = next.reviews[id];
          const archives = next.reviewConflicts[id] ?? [];
          for (const review of active ? [...archives, active] : archives) dismissed.push(reviewConflictKey(id, review));
          delete next.reviewConflicts[id];
        }
        next.reviewVersions[id] = revision;
        delete next.reviews[id];
        // 손상돼 격리한 옛 기록은 문제 삭제·기록 정리(removeArchives)에서만 지운다. 평가 취소로는 지우지 않는다.
        if (removeArchives) delete next.quarantinedReviews[id];
      }
      recordDismissals(next, dismissed);
    }, discardPendingOnFailure);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private commit(change: (next: MiaPluginData) => void, discardPendingOnFailure = false): Promise<void> {
    return this.enqueue(async () => {
      if (this.pendingReadFailed || this.pending) throw new Error("미완료 저장 사본이 있어 새 변경을 중단했습니다. 시작 화면의 미완료 저장 확인에서 확인·재시도하세요.");
      // Re-read immediately before a write; another device may have updated a different question.
      const next = mergeIntoOwnedIncoming(this.data, parsePluginData(await this.plugin.loadData()));
      try { change(next); }
      catch (error) {
        if (error instanceof ReviewChangedError) { this.data = next; this.emit(); }
        throw error;
      }
      await this.persist(next, discardPendingOnFailure);
      this.data = next;
      this.writeRecovery(next);
      this.emit();
    });
  }

  private async persist(data: MiaPluginData, discardPendingOnFailure = false): Promise<void> {
    // The vault file is the source of truth. The device-local pending copy is a
    // safety net only, so failing to store it must not block the file write.
    let pendingStored = false;
    if (this.recovery?.writePending) {
      try {
        this.recovery.writePending(data);
        this.pending = structuredClone(data);
        pendingStored = true;
        this.pendingWriteFailed = false;
      } catch {
        const alreadyWarned = this.pendingWriteFailed;
        this.pendingWriteFailed = true;
        if (!alreadyWarned) this.recovery.onWarning?.("기기 내 임시 저장 사본을 만들지 못했습니다. 기록은 보관함 파일에 직접 저장합니다. 저장 공간과 로컬 저장소 상태를 확인하세요.");
      }
    }
    this.writePending = true;
    try {
      try { await this.plugin.saveData(data); }
      catch (error) {
        // A rejected write may already have reached disk; confirm before reporting failure.
        let persisted: MiaPluginData;
        try { persisted = parsePluginData(await this.plugin.loadData()); }
        catch { throw error; }
        if (JSON.stringify(persisted) !== JSON.stringify(data)) {
          // 파일에 쓰이지 않은 것을 확인했다. 호출한 쪽이 변경을 되돌리는 작업이면 이 변경의 미완료 사본도 버린다.
          if (discardPendingOnFailure && pendingStored) this.discardPending();
          throw error;
        }
      }
      if (this.recovery?.writePending) {
        // The file is confirmed, so the commit must complete even if the copy cannot be cleared.
        // A copy left in device storage is read at the next start as an unconfirmed save, and
        // retryPending merges it with the file (equal content) and clears it.
        try {
          this.recovery.writePending(null);
          this.pendingClearFailed = false;
        } catch {
          const alreadyWarned = this.pendingClearFailed;
          this.pendingClearFailed = true;
          if (pendingStored && !alreadyWarned) this.recovery.onWarning?.("기록은 저장되었지만 기기 내 임시 저장 사본을 정리하지 못했습니다. 다음 실행에서 미완료 저장 확인이 나타나면 재시도를 눌러 정리하세요.");
        }
        this.pending = null;
      }
    } finally { this.writePending = false; }
  }

  private discardPending(): void {
    try {
      this.recovery?.writePending?.(null);
      this.pending = null;
    } catch { /* 지우지 못하면 미완료 사본으로 남고, 시작 화면의 미완료 저장 확인에서 사용자가 고른다. */ }
  }

  private writeRecovery(data: MiaPluginData): void {
    if (!this.recovery || this.recoveryReadFailed) return;
    try {
      this.recovery.write(data);
      this.recoveryWriteFailed = false;
    } catch {
      const alreadyWarned = this.recoveryWriteFailed;
      this.recoveryWriteFailed = true;
      if (!alreadyWarned) this.recovery.onWarning?.("현재 기록은 반영되었지만 기기 내 복구 사본을 저장하지 못했습니다. 저장 공간과 로컬 저장소 상태를 확인하세요.");
    }
  }

  /** 앞선 저장이 끝난 뒤 work를 실행하고, 그동안 들어온 저장은 work가 끝날 때까지 기다리게 한다. */
  exclusive(work: () => Promise<void>): Promise<void> {
    return this.enqueue(work);
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const write = this.writes.tail.then(work);
    this.writes.tail = write.catch(() => undefined);
    return write;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const DataStoreInternals = { parseSettings, parseReviews, configuredPath };
