import { describe, expect, it } from "vitest";
import { MiaDataStore } from "../src/services/data-store";
import { DEFAULT_PLUGIN_DATA, type MiaPluginData } from "../src/core/models";
import { FsrsService } from "../src/core/fsrs-service";

const clone = <T>(value: T): T => structuredClone(value);
const fsrs = new FsrsService(DEFAULT_PLUGIN_DATA.settings);

/** 기기 하나: data.json과 기기 로컬 사본(복구·미완료). 다음 저장 한 번을 실패하게 할 수 있다. */
function device() {
  let disk: unknown = clone(DEFAULT_PLUGIN_DATA);
  const local = new Map<string, unknown>();
  let failNext = false;
  const storage = {
    loadData: async () => clone(disk),
    saveData: async (data: unknown) => {
      if (failNext) { failNext = false; throw new Error("disk full"); }
      disk = clone(data);
    },
  };
  const recovery = {
    read: () => local.get("recovery"),
    write: (data: MiaPluginData) => { local.set("recovery", clone(data)); },
    readPending: () => local.get("pending"),
    writePending: (data: MiaPluginData | null) => { local.set("pending", data === null ? null : clone(data)); },
  };
  return { storage, recovery, local, disk: () => clone(disk) as MiaPluginData, failNextWrite: () => { failNext = true; } };
}

async function ratedQuestion() {
  const phone = device();
  const store = new MiaDataStore(phone.storage, phone.recovery);
  await store.load();
  await store.setReview("q", fsrs.rate(undefined, 3, new Date("2026-12-01T00:00:00Z"), "q"));
  return { phone, store, state: store.getReview("q") };
}

describe("되돌린 문제 삭제의 미완료 사본", () => {
  it("평가 삭제가 파일에 쓰이지 않았으면 미완료 사본을 버려, 재시도하거나 다시 켜도 기록이 남는다", async () => {
    const { phone, store, state } = await ratedQuestion();
    phone.failNextWrite();
    await expect(store.removeReview("q", { state, removeArchives: true, discardPendingOnFailure: true })).rejects.toThrow("disk full");
    expect(store.hasPendingRecovery).toBe(false);
    expect(phone.local.get("pending")).toBeNull();

    await store.retryPending();
    expect(phone.disk().reviews.q).toEqual(state);
    const restarted = new MiaDataStore(phone.storage, phone.recovery);
    await restarted.load();
    expect(restarted.hasPendingRecovery).toBe(false);
    expect(restarted.getReview("q")).toEqual(state);
  });

  it("선택하지 않은 평가 삭제가 실패하면 지금처럼 미완료 사본을 남긴다", async () => {
    const { phone, store, state } = await ratedQuestion();
    phone.failNextWrite();
    await expect(store.removeReview("q", { state, removeArchives: true })).rejects.toThrow("disk full");
    expect(store.hasPendingRecovery).toBe(true);
    expect(phone.local.get("pending")).not.toBeNull();
  });
});
