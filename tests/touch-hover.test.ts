import { readFileSync } from "node:fs";
import postcss, { type AtRule, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const css = postcss.parse(readFileSync(new URL("../styles.css", import.meta.url), "utf8"));
const inHoverMedia = (rule: Rule) => {
  for (let parent = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
    if (parent.type === "atrule" && (parent as AtRule).name === "media" && /\(hover:\s*hover\)/.test((parent as AtRule).params)) return true;
  }
  return false;
};

describe("터치 기기 hover 고착·탭 하이라이트", () => {
  it("모든 :hover 규칙은 hover가 되는 기기(@media (hover: hover))에서만 적용된다", () => {
    const outside: string[] = [];
    css.walkRules(rule => { if (/:hover/.test(rule.selector) && !inHoverMedia(rule)) outside.push(rule.selector); });
    expect(outside).toEqual([]);
  });

  it("MIA 화면은 기본 탭 하이라이트를 끄고, 버튼은 더블탭 확대 판별 없이 바로 눌린다", () => {
    const decls: Record<string, string[]> = {};
    css.walkDecls(decl => { (decls[decl.prop] ??= []).push((decl.parent as Rule).selector ?? ""); });
    expect(decls["-webkit-tap-highlight-color"]?.some(selector => selector.includes(".mia-view"))).toBe(true);
    const manipulation: string[] = [];
    css.walkDecls("touch-action", decl => { if (decl.value === "manipulation") manipulation.push((decl.parent as Rule).selector); });
    expect(manipulation.some(selector => selector.includes(".mia-view") && selector.includes("button"))).toBe(true);
  });
});

it("문제 편집 중에는 트랙패드 뒤로가기도 동작하지 않는다", () => {
  const source = readFileSync(new URL("../src/ui/study-view.ts", import.meta.url), "utf8");
  const trackpad = source.slice(source.indexOf("bindTrackpadBack("), source.indexOf("this.ratingTapGuard ="));
  expect(trackpad).toContain("!this.editingSessionQuestion");
});
