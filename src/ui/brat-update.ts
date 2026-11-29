// BRAT(obsidian42-brat)으로 설치한 경우 이 플러그인만 바로 업데이트한다.
// BRAT의 공개 API가 아니므로 필요한 모양이 아니면 버튼을 만들지 않는다.

export const BRAT_PLUGIN_ID = "obsidian42-brat";
const REPOSITORY_PATTERN = /(^|\/)mia-study-obsidian$/i;

interface BratFrozenVersion {
  repo?: unknown;
  version?: unknown;
  tokenName?: unknown;
}

interface BratLike {
  settings?: { pluginList?: unknown; pluginSubListFrozenVersion?: unknown };
  betaPlugins?: {
    updatePlugin?: (repository: string, onlyCheck?: boolean, reportIfNotUpdated?: boolean,
      forceReinstall?: boolean, tokenName?: string) => Promise<boolean>;
  };
}

interface AppWithPlugins {
  plugins?: { plugins?: Record<string, unknown> };
}

/** BRAT에 등록된 이 플러그인의 업데이트 실행 함수. 쓸 수 없으면 null. */
export function findBratUpdate(app: unknown): (() => Promise<boolean>) | null {
  const brat = (app as AppWithPlugins | null)?.plugins?.plugins?.[BRAT_PLUGIN_ID] as BratLike | undefined;
  const betaPlugins = brat?.betaPlugins;
  const updatePlugin = betaPlugins?.updatePlugin;
  const list = brat?.settings?.pluginList;
  if (typeof updatePlugin !== "function" || !Array.isArray(list)) return null;
  const repository = list.find((entry): entry is string => typeof entry === "string" && REPOSITORY_PATTERN.test(entry.trim()));
  if (!repository) return null;
  const frozen = Array.isArray(brat?.settings?.pluginSubListFrozenVersion)
    ? (brat!.settings!.pluginSubListFrozenVersion as BratFrozenVersion[]).find(item => item?.repo === repository)
    : undefined;
  // BRAT에서 특정 버전으로 고정했다면 그 선택을 존중해 버튼을 감춘다.
  const version = typeof frozen?.version === "string" ? frozen.version.trim() : "";
  if (version && version !== "latest") return null;
  const tokenName = typeof frozen?.tokenName === "string" ? frozen.tokenName : "";
  // 이미 최신이면 BRAT이 직접 알림을 띄우도록 reportIfNotUpdated를 켠다. 업데이트되면 BRAT이 플러그인을 다시 불러온다.
  return () => updatePlugin.call(betaPlugins, repository, false, true, false, tokenName);
}
