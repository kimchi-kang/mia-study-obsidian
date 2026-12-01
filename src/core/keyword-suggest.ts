import { splitKeywordInput } from "./keyword-path";

/** 쉼표로 구분한 입력의 마지막 조각에 맞는 키워드 이름을 돌려준다. [[링크]] 안의 쉼표는 구분자로 보지 않는다. */
export function keywordSuggestions(value: string, names: readonly string[], limit = 8): string[] {
  const parts = splitKeywordInput(value);
  const query = parts.pop()!.trim().toLowerCase();
  if (!query || limit <= 0) return [];

  const excluded = new Set(parts.map((part) => part.trim().toLowerCase()));
  excluded.add(query);
  const prefixes: string[] = [];
  const matches: string[] = [];
  for (const name of new Set(names.map((name) => name.trim()))) {
    const normalized = name.toLowerCase();
    if (!normalized || excluded.has(normalized)) continue;
    if (normalized.startsWith(query)) prefixes.push(name);
    else if (normalized.includes(query)) matches.push(name);
  }

  const compare = (a: string, b: string) => a.localeCompare(b, "ko");
  return [...prefixes.sort(compare), ...matches.sort(compare)].slice(0, limit);
}

/** 마지막 조각을 name으로 바꾸고 ", "를 붙인 새 입력값. */
export function applyKeywordSuggestion(value: string, name: string): string {
  const parts = splitKeywordInput(value).slice(0, -1).map((part) => part.trim()).filter(Boolean);
  return `${[...parts, name].join(", ")}, `;
}
