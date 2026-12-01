import type { KeywordReference } from "./models";

export interface KeywordCoverageItem {
  label: string;
  hit: boolean;
}

export interface KeywordCoverage {
  core: KeywordCoverageItem[];
  sub: KeywordCoverageItem[];
}

/** 띄어쓰기·대소문자·흔한 구분 기호 차이는 무시하고 비교한다. */
function normalizeTerm(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase("ko").replace(/[\s\-_·.,/()[\]{}'"`]+/g, "");
}

/** 키워드를 가리키는 말: 표시 이름과 링크 대상 노트 이름. */
function keywordTerms(keyword: KeywordReference): string[] {
  const note = keyword.target.split("#")[0]?.split("/").pop()?.replace(/\.md$/i, "") ?? "";
  return [...new Set([keyword.label, note].map(normalizeTerm).filter(term => term.length > 0))];
}

function coverItems(draft: string, keywords: readonly KeywordReference[], seen: Set<string>): KeywordCoverageItem[] {
  const items: KeywordCoverageItem[] = [];
  for (const keyword of keywords) {
    const terms = keywordTerms(keyword);
    const label = keyword.label.trim() || keyword.target;
    const key = terms[0] ?? normalizeTerm(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push({ label, hit: terms.some(term => draft.includes(term)) });
  }
  return items;
}

/**
 * 백지 인출 초안에 문제의 핵심·보조 키워드가 들어 있는지 대조한다.
 * 초안이 비었거나 키워드가 하나도 없으면 null. 초안은 저장하지 않는 메모리 전용 값이다.
 */
export function keywordCoverage(
  draft: string,
  coreKeywords: readonly KeywordReference[],
  subKeywords: readonly KeywordReference[],
): KeywordCoverage | null {
  const text = normalizeTerm(draft);
  if (!text) return null;
  const seen = new Set<string>();
  const core = coverItems(text, coreKeywords, seen);
  const sub = coverItems(text, subKeywords, seen);
  return core.length || sub.length ? { core, sub } : null;
}
