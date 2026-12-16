import type { StudyResume, StudyUiStore } from "./study-ui-store";

/**
 * 암기 저장 칸의 열쇠. 한 과목 문제만 담은 암기는 그 과목 이름, 여러 과목이 섞인 암기(전체 암기 등)는 null.
 */
export type MemorizationSlotKey = string | null;

/** 과목 이름을 파일 이름에 쓸 짧은 고정 문자열로 바꾼다(FNV-1a 32비트). 한글 정규화 차이(NFC·NFD)에도 같은 값을 낸다. */
export function memorizationSlotId(subject: MemorizationSlotKey): string {
  if (subject === null) return "";
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(subject.normalize("NFC"))) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** 질문 ID들이 모두 한 과목이면 그 과목, 여러 과목이거나 과목을 알 수 없으면 null. */
export function memorizationSlotKey(ids: readonly string[], subjectOf: (id: string) => string | undefined): MemorizationSlotKey {
  let found: string | undefined;
  for (const id of ids) {
    const subject = subjectOf(id);
    if (subject === undefined) continue;
    if (found === undefined) found = subject;
    else if (found !== subject) return null;
  }
  return found ?? null;
}

/**
 * 과목별 암기 저장 칸 묶음. 칸마다 따로 파일에 저장해, 두 기기가 서로 다른 과목을 암기해도 서로 덮어쓰지 않는다.
 * 여러 과목 칸은 1.12.7의 단일 암기 칸 파일을 그대로 쓴다.
 */
export class MemorizationResumeSlots {
  private readonly stores = new Map<string, StudyUiStore>();
  /** 한 번이라도 파일에서 읽은 칸. */
  private readonly loaded = new Set<string>();

  constructor(private readonly create: (id: string) => StudyUiStore) {}

  store(subject: MemorizationSlotKey): StudyUiStore {
    const id = memorizationSlotId(subject);
    let store = this.stores.get(id);
    if (!store) { store = this.create(id); this.stores.set(id, store); }
    return store;
  }

  resume(subject: MemorizationSlotKey): StudyResume | null {
    return this.store(subject).resume;
  }

  /** 주어진 칸들을 파일에서 다시 읽는다. 한 칸이 손상돼도 나머지는 읽고, 첫 오류를 알린다. */
  async load(subjects: Iterable<MemorizationSlotKey>): Promise<void> {
    const keys = new Map<string, MemorizationSlotKey>();
    for (const subject of [null, ...subjects]) keys.set(memorizationSlotId(subject), subject);
    const results = await Promise.allSettled([...keys].map(async ([id, subject]) => {
      await this.store(subject).load();
      this.loaded.add(id);
    }));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  /** 아직 한 번도 읽지 않은 칸만 읽는다. 새로 읽은 칸이 있으면 true. */
  async loadNew(subjects: Iterable<MemorizationSlotKey>): Promise<boolean> {
    const fresh = [null, ...subjects].filter(subject => !this.loaded.has(memorizationSlotId(subject)));
    if (!fresh.length) return false;
    await this.load(fresh.filter((subject): subject is string => subject !== null));
    return true;
  }

  /** 화면 갱신 비교용: 지금까지 연 칸들의 저장 내용. */
  snapshot(): string {
    return JSON.stringify([...this.stores].sort(([left], [right]) => left.localeCompare(right)).map(([id, store]) => [id, store.resume]));
  }
}
