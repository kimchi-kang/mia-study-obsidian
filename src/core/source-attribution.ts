import { fencedCodeLines } from "./markdown-structure";

// 링크 뒤에는 〈단원〉 꺾쇠나 「· 설명」 구분자 꼬리를 허용한다. 링크 없이 「파일명 · 단원」처럼
// 쓴 출처는 공백으로 둘러싼 구분자(·•|)가 있어야 출처로 본다 — 「원문: [[예]]의 뜻」 같은 문장은 그대로 둔다.
const link = String.raw`(?:\[\[[^\n]+\]\]|\[[^\]]+\]\([^)]+\))`;
const tail = String.raw`(?:\s*(?:[·•|—–-]\s*)?[<〈《][^\n<>〈〉《》]+[>〉》]|\s+[·•|—–-]\s+\S[^\n]*)?`;
const plain = String.raw`[^\s\[][^\n]*?\s[·•|]\s+\S[^\n]*`;
const SOURCE_LINE = new RegExp(String.raw`^\s*(?:\*\*)?원문(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(?:${link}${tail}|${plain})\s*$`, "u");

/** Recognize generated standalone source links, not prose mentioning a source. */
export function isSourceAttributionLine(line: string): boolean {
  // Markdown renders escaped chapter brackets like literal ones. Normalize only
  // this comparison so the saved Markdown and unrelated answer text stay intact.
  const sourceLine = line.replace(/&(?:lt|#0*60|#x0*3c);/giu, "<").replace(/&(?:gt|#0*62|#x0*3e);/giu, ">");
  return SOURCE_LINE.test(sourceLine);
}

const SEPARATOR_LINE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u;
const LOOSE_SOURCE_LINE = /^\s*(?:\*\*)?원문(?:\*\*)?\s*[:：]\s*\S/u;

/** 형식이 느슨한 「원문: …」 줄도 답 맨 끝에서 구분선 바로 아래에 있으면 출처 꼬리로 본다. */
function isFooterSourceLine(lines: string[], fenced: readonly boolean[], index: number): boolean {
  if (fenced[index] || !LOOSE_SOURCE_LINE.test(lines[index] ?? "")) return false;
  if (lines.slice(index + 1).some(line => line.trim())) return false;
  let previous = index - 1;
  while (previous >= 0 && !lines[previous]?.trim()) previous -= 1;
  return previous >= 0 && !fenced[previous] && SEPARATOR_LINE.test(lines[previous] ?? "");
}

function hiddenAttributionLines(lines: string[]): Set<number> {
  const fenced = fencedCodeLines(lines);
  const hidden = new Set<number>();
  lines.forEach((line, index) => {
    if (fenced[index] || !(isSourceAttributionLine(line) || isFooterSourceLine(lines, fenced, index))) return;
    hidden.add(index);
    // Remove only separators touching the generated attribution block.
    for (const direction of [-1, 1]) {
      let adjacent = index + direction;
      while (adjacent >= 0 && adjacent < lines.length && !lines[adjacent]?.trim()) adjacent += direction;
      if (!fenced[adjacent] && SEPARATOR_LINE.test(lines[adjacent] ?? "")) hidden.add(adjacent);
    }
  });
  return hidden;
}

/** Presentation only: retain the stored answer and source note for editing. */
export function withoutSourceAttribution(markdown: string): string {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const hidden = hiddenAttributionLines(lines);
  return lines.filter((_, index) => !hidden.has(index)).join("\n").trim();
}

/**
 * 편집 창용: 답 끝에 붙은 원문 표기 블록(구분선 포함)을 본문과 나눈다. 저장할 때 `body + footer`로
 * 되붙이면 본문을 고치지 않은 경우 원래 글과 글자 하나까지 같다. 원문 줄이 끝이 아닌 곳에 있거나
 * 본문이 비면 나누지 않는다(null).
 */
export function splitSourceAttributionFooter(markdown: string): { body: string; footer: string } | null {
  if (markdown.includes("\r")) return null;
  const lines = markdown.split("\n");
  const hidden = hiddenAttributionLines(lines);
  if (!hidden.size) return null;
  const first = Math.min(...hidden);
  if (lines.some((line, index) => index > first && !hidden.has(index) && line.trim())) return null;
  const body = lines.slice(0, first).join("\n").trimEnd();
  if (!body.trim()) return null;
  return { body, footer: markdown.slice(body.length) };
}
