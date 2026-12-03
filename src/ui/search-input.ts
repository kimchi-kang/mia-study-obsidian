import type { Component } from "obsidian";

/**
 * 검색 입력 공통 처리. 한글 조합(IME) 중에는 다시 그리지 않고, 조합이 끝나거나
 * 일반 입력이 들어오면 바로 반영한다. 지연(디바운스)은 두지 않는다 — 입력 직후의
 * 목록·시작 버튼이 항상 같은 검색어를 보도록 하기 위함이다.
 * 반환값은 기존 호출부 호환용 정리 함수(대기 작업이 없어 아무것도 하지 않는다).
 */
export function bindSearchInput(
  input: HTMLInputElement, _owner: Component, update: (value: string) => void, render: () => void,
): () => void {
  let composing = false;
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => {
    composing = false;
    update(input.value);
    render();
  });
  input.addEventListener("input", () => {
    if (composing) return;
    update(input.value);
    render();
  });
  return () => {};
}
