import { describe, expect, it } from "vitest";
import { MemorizationMarkLocalSaveError, MemorizationMarkStore, memorizationMarkSaveError } from "../src/services/memorization-mark-store";

const PATH = ".obsidian/plugins/mia-study/marks.json";
function adapter(files = new Map<string, string>()) {
  return {
    files,
    exists: async (path: string) => files.has(path),
    read: async (path: string) => files.get(path)!,
    write: async (path: string, text: string) => { files.set(path, text); },
  };
}
function host() {
  const local = new Map<string, unknown>();
  return { local, loadLocalStorage: (key: string) => local.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { local.set(key, structuredClone(value)); } };
}

describe("암기 표시 기기 간 경합", () => {
  it("다른 기기의 늦은 쓰기가 이 기기 표시를 덮어도 다시 읽을 때 파일을 복구한다", async () => {
    const shared = adapter();
    const mac = new MemorizationMarkStore(host(), PATH, shared, { now: () => new Date("2026-12-02T10:00:00.000Z") });
    await mac.load();
    await mac.setMarked("geo-1", true);
    // 휴대폰이 geo-1을 모른 채 geo-2만 쓴 파일이 동기화로 도착
    shared.files.set(PATH, JSON.stringify({ version: 1, marks: { "geo-2": { marked: true, updatedAt: "2026-12-02T10:00:01.000Z" } } }));
    await mac.load();
    const saved = JSON.parse(shared.files.get(PATH)!).marks;
    expect(saved["geo-1"].marked).toBe(true);
    expect(saved["geo-2"].marked).toBe(true);
  });

  it("오래된 해제 기록을 읽기만 해서 지우지 않아, 파일의 옛 표시가 되살아나지 않는다", async () => {
    const local = host();
    local.local.set(`mia-study:memorization-marks:${PATH}`, { version: 1, marks: { "geo-1": { marked: false, updatedAt: "2026-08-01T00:00:00.000Z" } } });
    const files = new Map([[PATH, JSON.stringify({ version: 1, marks: { "geo-1": { marked: true, updatedAt: "2026-07-01T00:00:00.000Z" } } })]]);
    const readOnly = { ...adapter(files), write: async () => { throw new Error("쓰기 불가"); } };
    const store = new MemorizationMarkStore(local, PATH, readOnly, { now: () => new Date("2026-12-02T00:00:00.000Z") });
    await store.load().catch(() => {});
    expect(store.isMarked("geo-1")).toBe(false);
    await store.load().catch(() => {});
    expect(store.isMarked("geo-1")).toBe(false);
  });

  it("로컬 기록 저장이 실패하면 화면에는 반영하되, 알림이 '이 기기에 남아 있다'고 하지 않는다", async () => {
    const full = { loadLocalStorage: () => null, saveLocalStorage: () => { throw new Error("용량 초과"); } };
    const failing = { ...adapter(), write: async () => { throw new Error("디스크 오류"); } };
    const store = new MemorizationMarkStore(full, PATH, failing);
    await store.load();
    const error = await store.setMarked("geo-1", true).catch((caught: unknown) => caught);
    expect(store.isMarked("geo-1")).toBe(true);
    expect(error).toBeInstanceOf(MemorizationMarkLocalSaveError);
    expect(memorizationMarkSaveError(error)).not.toContain("이 기기에는 남아 있습니다");
  });
});
