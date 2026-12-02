import { expect, it } from "vitest";
import { MemorizationMarkStore } from "../src/services/memorization-mark-store";

const PATH = "marks.json";
const now = () => new Date("2026-12-02T00:00:00Z");

function storage() {
  const files = new Map<string, string>();
  const local = new Map<string, unknown>();
  const host = {
    loadLocalStorage: (key: string) => local.get(key),
    saveLocalStorage: (key: string, value: unknown) => { local.set(key, structuredClone(value)); },
  };
  const adapter = {
    exists: async (path: string) => files.has(path),
    read: async (path: string) => files.get(path)!,
    write: async (path: string, text: string) => { files.set(path, text); },
  };
  return { host, adapter, files, local };
}

it("동일한 시계 값에서 저장 도중 되토글해도 마지막 입력을 유지한다", async () => {
  const { host, adapter, files, local } = storage();
  let release = () => {};
  let started = () => {};
  const writing = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const store = new MemorizationMarkStore(host, PATH, {
    ...adapter,
    write: async (path, text) => {
      started();
      await blocked;
      await adapter.write(path, text);
    },
  }, { now });
  const first = store.setMarked("delta", false);
  await writing;
  const second = store.setMarked("delta", true);
  expect(store.isMarked("delta")).toBe(true);
  expect(local.get(`mia-study:memorization-marks:${PATH}`)).toMatchObject({ marks: { delta: { marked: true } } });
  release();
  await Promise.all([first, second]);
  expect(JSON.parse(files.get(PATH)!)).toMatchObject({ marks: { delta: { marked: true } } });
});

it("손상 파일이 복구되어 다시 읽힌 뒤 보관함에 로컬 변경을 저장할 수 있다", async () => {
  const { host, adapter, files } = storage();
  const store = new MemorizationMarkStore(host, PATH, adapter, { now });
  files.set(PATH, '{"version":1,"marks":[]}');
  await store.load();
  await expect(store.setMarked("delta", true)).rejects.toThrow("손상");
  expect(files.get(PATH)).toBe('{"version":1,"marks":[]}');
  files.set(PATH, '{"version":1,"marks":{}}');
  await store.load();
  await store.setMarked("dune", true);
  expect(JSON.parse(files.get(PATH)!)).toMatchObject({ marks: { delta: { marked: true }, dune: { marked: true } } });
});

it("오래된 해제도 파일의 이전 표시와 먼저 병합한 뒤 정리한다", async () => {
  const { host, adapter, files } = storage();
  host.saveLocalStorage(`mia-study:memorization-marks:${PATH}`, {
    version: 1, marks: { delta: { marked: false, updatedAt: "2026-08-02T00:00:00Z" } },
  });
  files.set(PATH, JSON.stringify({
    version: 1, marks: { delta: { marked: true, updatedAt: "2026-08-01T00:00:00Z" } },
  }));
  const store = new MemorizationMarkStore(host, PATH, adapter, { now });
  await store.load();
  expect(store.isMarked("delta")).toBe(false);
  expect(store.snapshot.marks).toEqual({});
});
