interface LocalStore {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}
type StartupPhase = "starting" | "loaded" | "failed" | "unloaded";
interface StartupEvent { phase: StartupPhase; version: string; at: string; errorName?: string }
const KEY = "mia-study:startup-diagnostics:v1";
const phases: readonly string[] = ["starting", "loaded", "failed", "unloaded"];
function events(value: unknown): StartupEvent[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is StartupEvent => entry !== null && typeof entry === "object"
    && phases.includes(entry.phase) && typeof entry.version === "string" && typeof entry.at === "string"
    && (entry.errorName === undefined || typeof entry.errorName === "string"));
}

// Device-local only. Do not put note contents, paths or error messages in shared diagnostics.
export class StartupDiagnostics {
  private history: StartupEvent[] = [];
  /** 이번 실행의 시작 소요 시간. 기기에도 저장하지 않고 메모리에만 둔다. */
  private timing: { indexMs?: number; indexFiles?: number; sinceLoadMs?: number; subjectMs?: number } = {};
  constructor(private readonly store: LocalStore, private readonly version: string) {
    try { this.history = events(store.loadLocalStorage(KEY)); }
    catch (error) { console.warn("MIA 시작 기록 읽기 실패", error); }
  }
  record(phase: StartupPhase, error?: unknown): void {
    this.history = [...this.history.slice(-19), { phase, version: this.version, at: new Date().toISOString(),
      ...(error instanceof Error ? { errorName: error.name } : {}) }];
    try { this.store.saveLocalStorage(KEY, this.history); }
    catch (storageError) { console.warn("MIA 시작 기록 저장 실패", storageError); }
  }
  /** 문제 찾기(색인)가 끝난 시점: 걸린 시간, 읽은 노트 수, 플러그인 시작부터 걸린 시간. */
  recordIndexReady(indexMs: number, indexFiles: number, sinceLoadMs: number): void {
    this.timing = { ...this.timing, indexMs, indexFiles, sinceLoadMs };
  }
  /** 시작 직후 과목 노트 정리가 끝난 시점. */
  recordSubjectSync(subjectMs: number): void {
    this.timing = { ...this.timing, subjectMs };
  }
  private timingSummary(): string {
    const { indexMs, indexFiles, sinceLoadMs, subjectMs } = this.timing;
    if (indexMs === undefined) return "";
    const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}초`;
    return ` · 이번 시작: 문제 찾기 ${seconds(indexMs)}(노트 ${indexFiles ?? 0}개), 시작부터 문제 목록 준비까지 ${seconds(sinceLoadMs ?? indexMs)}`
      + (subjectMs === undefined ? "" : `, 과목 노트 정리 ${seconds(subjectMs)}`);
  }
  summary(): string {
    const latest = this.history.at(-1);
    const failure = [...this.history].reverse().find((event) => event.phase === "failed");
    const labels: Record<StartupPhase, string> = { starting: "시작 중", loaded: "플러그인 불러옴", failed: "시작 실패", unloaded: "종료됨" };
    return `MIA ${this.version} · 현재 ${latest ? labels[latest.phase] : "기록 없음"}${failure ? ` · 최근 시작 실패 ${failure.at} (${failure.errorName ?? "알 수 없는 오류"})` : " · 기록된 시작 실패 없음"}${this.timingSummary()} · 활성화 목록 변경의 주체는 이 기록만으로 알 수 없습니다.`;
  }
}
