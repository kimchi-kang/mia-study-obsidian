import type { QuestionRecord } from "./models";
import { RecommendationInternals } from "./recommendation-engine";

export interface KeywordComparison {
  shared: string[];
  onlyCurrent: string[];
  onlyOther: string[];
}

function keywordLabels({ coreKeywords }: Pick<QuestionRecord, "coreKeywords">): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { target, label } of coreKeywords) {
    const key = RecommendationInternals.normalizeKeyword(target);
    if (key && !labels.has(key)) labels.set(key, label.trim() ? label : target);
  }
  return labels;
}

export function compareKeywords(
  current: Pick<QuestionRecord, "coreKeywords">,
  other: Pick<QuestionRecord, "coreKeywords">,
): KeywordComparison {
  const currentLabels = keywordLabels(current);
  const otherLabels = keywordLabels(other);
  const comparison: KeywordComparison = { shared: [], onlyCurrent: [], onlyOther: [] };
  for (const [key, label] of currentLabels) {
    (otherLabels.has(key) ? comparison.shared : comparison.onlyCurrent).push(label);
  }
  for (const [key, label] of otherLabels) {
    if (!currentLabels.has(key)) comparison.onlyOther.push(label);
  }
  // 서로 다른 키워드가 같은 별칭을 쓰면 칩이 두 번 보이지 않게 묶음마다 표시 문자열 중복을 없앤다.
  return {
    shared: [...new Set(comparison.shared)],
    onlyCurrent: [...new Set(comparison.onlyCurrent)],
    onlyOther: [...new Set(comparison.onlyOther)],
  };
}
