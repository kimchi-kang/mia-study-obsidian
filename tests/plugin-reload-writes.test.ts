import { afterEach, describe, expect, it, vi } from "vitest";
import { MiaDataStore, sharedDataWriteQueue } from "../src/services/data-store";
import { DEFAULT_PLUGIN_DATA, type MiaPluginData } from "../src/core/models";
import { FsrsService } from "../src/core/fsrs-service";

const clone = <T>(value: T): T => structuredClone(value);
const fsrs = new FsrsService(DEFAULT_PLUGIN_DATA.settings);
const review = (rating: 3 | 4) => fsrs.rate(undefined, rating, new Date("2026-12-01T00:00:00Z"), "q");

/** 기기 하나: data.json과 기기 로컬 사본(복구·미완료). 다음 saveData 한 번만 붙잡아 늦게 끝나게 할 수 있다. */
function device() {
  let disk: unknown = clone(DEFAULT_PLUGIN_DATA);
  const local = new Map<string, unknown>();
  let held: { gate: Promise<void>; started: () => void } | null = null;
  const storage = {
    loadData: async () => clone(disk),
    saveData: async (data: unknown) => {
      const snapshot = clone(data);
      const current = held;
      held = null;
      if (current) { current.started(); await current.gate; }
      disk = snapshot;
    },
  };
  const recovery = {
    read: () => local.get("recovery"),
    write: (data: MiaPluginData) => { local.set("recovery", clone(data)); },
    readPending: () => local.get("pending"),
    writePending: (data: MiaPluginData | null) => { local.set("pending", data === null ? null : clone(data)); },
  };
  return {
    storage, recovery,
    disk: () => clone(disk) as MiaPluginData,
    recovered: () => local.get("recovery") as MiaPluginData,
    /** 다음 저장 한 번을 붙잡는다. started는 그 저장이 시작되면(미완료 사본을 쓴 뒤) 끝난다. */
    holdNextWrite(): { started: Promise<void>; release: () => void } {
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const begun = new Promise<void>((resolve) => { started = resolve; });
      held = { gate, started };
      return { started: begun, release };
    },
  };
}

afterEach(() => { vi.useRealTimers(); });

describe("플러그인을 다시 켤 때의 저장 순서", () => {
  it("다시 켠 플러그인은 이전 인스턴스의 저장이 끝난 뒤 불러와 바로 평가를 저장한다", async () => {
    const app = {};
    const phone = device();
    const before = new MiaDataStore(phone.storage, phone.recovery, sharedDataWriteQueue(app));
    await before.load();
    const slow = phone.holdNextWrite();
    const late = before.setReview("one", review(3));
    await slow.started;

    const after = new MiaDataStore(phone.storage, phone.recovery, sharedDataWriteQueue(app));
    const loading = after.load();
    // 예전처럼 기다리지 않고 불러오면 이 사이에 이전 인스턴스의 미완료 사본을 읽게 된다.
    await new Promise((resolve) => setTimeout(resolve, 0));
    slow.release();
    await late;
    await loading;
    expect(after.hasPendingRecovery).toBe(false);
    await after.setReview("two", review(4));

    expect(Object.keys(phone.disk().reviews).sort()).toEqual(["one", "two"]);
    expect(Object.keys(phone.recovered().reviews).sort()).toEqual(["one", "two"]);
  });

  it("이전 저장이 오래 걸려도 새 인스턴스의 재시도와 평가는 그 저장 뒤에 쓴다", async () => {
    vi.useFakeTimers();
    const app = {};
    const phone = device();
    const before = new MiaDataStore(phone.storage, phone.recovery, sharedDataWriteQueue(app));
    await before.load();
    const slow = phone.holdNextWrite();
    const late = before.setReview("one", review(3));
    await slow.started;

    const after = new MiaDataStore(phone.storage, phone.recovery, sharedDataWriteQueue(app));
    const loading = after.load();
    await vi.advanceTimersByTimeAsync(10_000);
    await loading;
    expect(after.hasPendingRecovery).toBe(true);
    const retry = after.retryPending();
    const rating = after.setReview("two", review(4));
    await vi.advanceTimersByTimeAsync(0);
    slow.release();
    await late;
    await retry;
    await rating;

    expect(Object.keys(phone.disk().reviews).sort()).toEqual(["one", "two"]);
    expect(Object.keys(phone.recovered().reviews).sort()).toEqual(["one", "two"]);
  });

  it("앱이 다르면 대기열을 나누어 쓴다", () => {
    expect(sharedDataWriteQueue({})).not.toBe(sharedDataWriteQueue({}));
    const app = {};
    expect(sharedDataWriteQueue(app)).toBe(sharedDataWriteQueue(app));
  });
});
