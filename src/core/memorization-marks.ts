export interface MemorizationMarkEntry { marked: boolean; updatedAt: string }
export interface MemorizationMarks { version: 1; marks: Record<string, MemorizationMarkEntry> }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: object | null = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return true;
  // 별도 창의 Object.prototype도 일반 객체의 원형으로 인정한다.
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  return typeof constructor === "function" && Object.getPrototypeOf(prototype) === null
    && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object);
}

export function hasMemorizationMarksFormat(raw: unknown): raw is { version: 1; marks: Record<string, unknown> } {
  return isPlainObject(raw) && raw.version === 1 && isPlainObject(raw.marks);
}

export function parseMemorizationMarks(raw: unknown): MemorizationMarks {
  const entries: [string, MemorizationMarkEntry][] = [];
  if (hasMemorizationMarksFormat(raw)) {
    for (const [id, entry] of Object.entries(raw.marks)) {
      if (id && isPlainObject(entry) && typeof entry.marked === "boolean"
        && typeof entry.updatedAt === "string" && Number.isFinite(Date.parse(entry.updatedAt))) {
        entries.push([id, { marked: entry.marked, updatedAt: entry.updatedAt }]);
      }
    }
  }
  return { version: 1, marks: Object.fromEntries(entries) };
}

export function mergeMemorizationMarks(left: MemorizationMarks, right: MemorizationMarks): MemorizationMarks {
  const entries = new Map(Object.entries(left.marks));
  for (const [id, incoming] of Object.entries(right.marks)) {
    const current = entries.get(id);
    if (!current) {
      entries.set(id, incoming);
      continue;
    }
    const delta = Date.parse(incoming.updatedAt) - Date.parse(current.updatedAt);
    const winsTie = incoming.marked === current.marked ? incoming.updatedAt > current.updatedAt : !incoming.marked;
    if (delta > 0 || (delta === 0 && winsTie)) entries.set(id, incoming);
  }
  return { version: 1, marks: Object.fromEntries(entries) };
}

export function setMark(marks: MemorizationMarks, id: string, marked: boolean, now: Date): MemorizationMarks {
  return { version: 1, marks: { ...marks.marks, [id]: { marked, updatedAt: now.toISOString() } } };
}

export function clearMarks(marks: MemorizationMarks, ids: Iterable<string>, now: Date): MemorizationMarks {
  const changes = markedIds(marks, ids);
  if (!changes.length) return marks;
  const cleared = { ...marks.marks };
  const updatedAt = now.toISOString();
  for (const id of changes) cleared[id] = { marked: false, updatedAt };
  return { version: 1, marks: cleared };
}

export function markedIds(marks: MemorizationMarks, registeredIds: Iterable<string>): string[] {
  return Array.from(registeredIds).filter(id => Object.hasOwn(marks.marks, id) && marks.marks[id]?.marked === true);
}

export function pruneMemorizationMarks(marks: MemorizationMarks, now: Date, maxAgeDays = 90): MemorizationMarks {
  const cutoff = now.getTime() - maxAgeDays * 86_400_000;
  return {
    version: 1,
    marks: Object.fromEntries(Object.entries(marks.marks).filter(([, entry]) => entry.marked || Date.parse(entry.updatedAt) >= cutoff)),
  };
}
