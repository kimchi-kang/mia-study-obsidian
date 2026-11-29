import { describe, expect, it, vi } from "vitest";
import { findBratUpdate } from "../src/ui/brat-update";

function appWith(brat: unknown) {
  return { plugins: { plugins: { "obsidian42-brat": brat } } };
}

describe("BRAT 바로 업데이트", () => {
  it("BRAT이 없거나 이 저장소가 목록에 없으면 버튼을 만들지 않는다", () => {
    expect(findBratUpdate({ plugins: { plugins: {} } })).toBeNull();
    expect(findBratUpdate(null)).toBeNull();
    const updatePlugin = vi.fn();
    expect(findBratUpdate(appWith({ settings: { pluginList: ["someone/other-plugin"] }, betaPlugins: { updatePlugin } }))).toBeNull();
    expect(findBratUpdate(appWith({ settings: { pluginList: ["kimchi-kang/mia-study-obsidian"] }, betaPlugins: {} }))).toBeNull();
  });

  it("이 플러그인 저장소만 BRAT으로 업데이트하고 최신일 때도 알림을 받는다", async () => {
    const betaPlugins = { updatePlugin: vi.fn(async function (this: unknown) { return this === betaPlugins; }) };
    const update = findBratUpdate(appWith({
      settings: {
        pluginList: ["someone/other-plugin", "Kimchi-Kang/mia-study-obsidian"],
        pluginSubListFrozenVersion: [{ repo: "Kimchi-Kang/mia-study-obsidian", version: "", tokenName: "토큰" }],
      },
      betaPlugins,
    }));
    expect(update).not.toBeNull();
    await expect(update!()).resolves.toBe(true);
    expect(betaPlugins.updatePlugin).toHaveBeenCalledExactlyOnceWith("Kimchi-Kang/mia-study-obsidian", false, true, false, "토큰");
  });

  it("BRAT에서 특정 버전으로 고정했으면 버튼을 감춘다", () => {
    const settings = { pluginList: ["kimchi-kang/mia-study-obsidian"], pluginSubListFrozenVersion: [{ repo: "kimchi-kang/mia-study-obsidian", version: "1.9.0" }] };
    expect(findBratUpdate(appWith({ settings, betaPlugins: { updatePlugin: vi.fn() } }))).toBeNull();
    settings.pluginSubListFrozenVersion[0]!.version = "latest";
    expect(findBratUpdate(appWith({ settings, betaPlugins: { updatePlugin: vi.fn() } }))).not.toBeNull();
  });
});
