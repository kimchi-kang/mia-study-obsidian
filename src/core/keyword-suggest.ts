import { splitKeywordInput } from "./keyword-path";

/** 같은 노트를 가리키는 표기(이름, [[경로|이름]], [[경로]])를 같은 값으로 맞춘 비교 키. 링크는 노트 파일 이름으로 본다. */
function suggestionKey(value: string): string {
  const trimmed = value.trim();
  const link = /^\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/.exec(trimmed);
  const name = link ? (link[1]!.replaceAll("\\", "/").split("/").at(-1) ?? "").replace(/\.md$/i, "").trim() : trimmed;
  return name.normalize("NFC").toLowerCase();
}

/**
 * 쉼표로 구분한 입력의 마지막 조각에 맞는 키워드 이름을 돌려준다. [[링크]] 안의 쉼표는 구분자로 보지 않는다.
 * otherInputs(다른 키워드 칸의 입력)에 이미 든 키워드도 후보에서 뺀다.
 */
export function keywordSuggestions(value: string, names: readonly string[], limit = 8, otherInputs: readonly string[] = []): string[] {
  const parts = splitKeywordInput(value);
  const query = parts.pop()!.trim().normalize("NFC").toLowerCase();
  if (!query || limit <= 0) return [];

  const excluded = new Set([...parts, ...otherInputs.flatMap((input) => splitKeywordInput(input))].map(suggestionKey));
  excluded.add(suggestionKey(query));
  const prefixes: string[] = [];
  const matches: string[] = [];
  // 자소가 분리된(NFD) 이름과 보통(NFC) 이름은 하나로 보고 먼저 나온 표기를 쓴다.
  const unique = new Map<string, string>();
  for (const name of names.map((name) => name.trim())) {
    const key = name.normalize("NFC");
    if (!unique.has(key)) unique.set(key, name);
  }
  for (const [nfc, name] of unique) {
    const normalized = nfc.toLowerCase();
    if (!normalized || excluded.has(suggestionKey(name))) continue;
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
