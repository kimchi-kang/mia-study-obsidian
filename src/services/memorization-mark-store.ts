import type { DataAdapter } from "obsidian";
import {
  clearMarks, hasMemorizationMarksFormat, markedIds, mergeMemorizationMarks,
  parseMemorizationMarks, pruneMemorizationMarks, setMark, type MemorizationMarks,
} from "../core/memorization-marks";

export interface MemorizationMarkHost {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}

function sameMarks(left: MemorizationMarks, right: MemorizationMarks): boolean {
  const entries = Object.entries(left.marks);
  return entries.length === Object.keys(right.marks).length && entries.every(([id, entry]) =>
    right.marks[id]?.marked === entry.marked && right.marks[id]?.updatedAt === entry.updatedAt);
}

export function parseMarksFile(raw: unknown): MemorizationMarks {
  if (!hasMemorizationMarksFormat(raw)) throw new SyntaxError("암기 표시 파일 형식이 손상되었습니다.");
  return parseMemorizationMarks(raw);
}

/** 이 기기의 로컬 기록에도 남기지 못한 저장 실패. 알림 문구가 "이 기기에는 남아 있다"고 말하지 않게 구분한다. */
export class MemorizationMarkLocalSaveError extends Error {}

export function memorizationMarkSaveError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof MemorizationMarkLocalSaveError) return `암기 표시를 저장하지 못했습니다: ${message} (앱을 다시 켜면 이 변경이 사라질 수 있습니다.)`;
  return `암기 표시를 동기화 파일에 저장하지 못했습니다: ${message} (이 기기에는 남아 있습니다.)`;
}

export class MemorizationMarkStore {
  private value = parseMemorizationMarks(null);
  private readonly localEditTimes = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly key: string;
  private readonly now: () => Date;
  private queue = Promise.resolve();
  private damaged = false;
  /** 마지막 로컬 체크포인트 저장이 실패했는지(용량 초과 등). */
  private checkpointFailed = false;

  constructor(private readonly host: MemorizationMarkHost, private readonly path: string,
    private readonly adapter: Pick<DataAdapter, "exists" | "read" | "write">,
    options?: { localKey?: string; now?: () => Date }) {
    this.key = `mia-study:memorization-marks:${options?.localKey ?? path}`;
    this.now = options?.now ?? (() => new Date());
  }

  get snapshot(): MemorizationMarks { return this.value; }

  /** 표시 파일이 손상되어 읽지도 덮어쓰지도 않는 상태인지. */
  get isDamaged(): boolean { return this.damaged; }

  whenIdle(): Promise<void> { return this.queue; }

  flush(): Promise<void> { return this.persist(); }

  load(): Promise<void> {
    return this.enqueue(async () => {
      this.applyCheckpoint();
      let remote: MemorizationMarks | null = null;
      try {
        remote = await this.read();
        this.damaged = false;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      // 오래된 해제 기록 정리는 파일에 쓸 때만 한다. 읽을 때 지우면 파일에 남은 옛 표시가 다시 살아난다.
      const merged = remote ? mergeMemorizationMarks(this.value, remote) : this.value;
      this.update(merged);
      // 이 기기에만 있는 변경(동시에 쓴 다른 기기에 덮였거나 아직 못 쓴 것)이 있으면 파일에 다시 써서 맞춘다.
      const pending = remote ? !sameMarks(merged, remote) : Object.keys(merged.marks).length > 0;
      if (!this.damaged && pending) await this.writeMerged();
    });
  }

  isMarked(id: string): boolean { return this.value.marks[id]?.marked === true; }

  markedIds(registeredIds: Iterable<string>): string[] { return markedIds(this.value, registeredIds); }

  async setMarked(id: string, marked: boolean): Promise<void> {
    this.update(setMark(this.value, id, marked, this.editTime([id])));
    await this.persist();
  }

  async clear(ids: Iterable<string>): Promise<void> {
    const marked = this.markedIds(ids);
    if (!marked.length) return;
    this.update(clearMarks(this.value, marked, this.editTime(marked)));
    await this.persist();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private editTime(ids: readonly string[]): Date {
    // 같은 문제를 한 기기에서 연달아 바꾸면 마지막 조작이 이전 저장에 밀리지 않게 한다.
    let time = this.now().getTime();
    for (const id of ids) time = Math.max(time, (this.localEditTimes.get(id) ?? -Infinity) + 1);
    for (const id of ids) this.localEditTimes.set(id, time);
    return new Date(time);
  }

  private applyCheckpoint(): void {
    const checkpoint = parseMemorizationMarks(this.host.loadLocalStorage(this.key));
    this.update(mergeMemorizationMarks(this.value, checkpoint), checkpoint);
  }

  private update(value: MemorizationMarks, checkpoint = this.value): void {
    const changed = !sameMarks(this.value, value);
    if (!sameMarks(checkpoint, value)) {
      // 용량 초과 등으로 로컬 저장이 실패해도 화면과 파일 저장은 계속한다. 실패 여부는 알림 문구에 쓴다.
      try { this.host.saveLocalStorage(this.key, value); this.checkpointFailed = false; }
      catch { this.checkpointFailed = true; }
    }
    if (!changed) return;
    this.value = value;
    for (const listener of this.listeners) listener();
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const pending = this.queue.then(operation);
    this.queue = pending.catch(() => {});
    return pending;
  }

  private async read(): Promise<MemorizationMarks | null> {
    if (!await this.adapter.exists(this.path)) return null;
    try {
      return parseMarksFile(JSON.parse(await this.adapter.read(this.path)));
    } catch (error) {
      if (error instanceof SyntaxError) this.damaged = true;
      throw error;
    }
  }

  private persist(): Promise<void> {
    return this.enqueue(() => this.writeMerged()).catch((error: unknown) => {
      if (!this.checkpointFailed) throw error;
      throw new MemorizationMarkLocalSaveError(error instanceof Error ? error.message : String(error));
    });
  }

  /** 대기열 안에서만 부른다: 파일을 다시 읽어 병합한 뒤 쓰고, 다시 읽어 확인한다. */
  private async writeMerged(): Promise<void> {
    if (this.damaged) throw new SyntaxError("암기 표시 파일 형식이 손상되었습니다.");
    const remote = await this.read();
    const merged = remote ? mergeMemorizationMarks(this.value, remote) : this.value;
    // 다른 기기 변경은 바로 반영하되, 오래된 해제 기록은 파일에 쓰고 확인한 뒤에만 메모리에서도 지운다.
    // 쓰기가 실패했는데 먼저 지우면 파일의 옛 표시가 다음 읽기에서 되살아난다.
    this.update(merged);
    const written = pruneMemorizationMarks(merged, this.now());
    await this.adapter.write(this.path, JSON.stringify(written, null, 2));
    const verified = await this.read();
    if (!verified || !sameMarks(written, verified)) {
      if (verified) this.update(mergeMemorizationMarks(this.value, verified));
      throw new Error("암기 표시 파일의 저장 결과가 달라졌습니다.");
    }
    this.update(pruneMemorizationMarks(mergeMemorizationMarks(this.value, verified), this.now()));
  }

}
