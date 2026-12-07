import { keywordReferencesFromInput } from "../core/keyword-path";
import { applyKeywordSuggestion, keywordSuggestions } from "../core/keyword-suggest";
import type { QuestionRecord } from "../core/models";

/**
 * 키워드 입력칸 자동완성 후보 이름 목록.
 * 후보는 그대로 넣었을 때 같은 노트를 가리키는 표기로 준다. 이름만 넣으면 키워드 폴더 기준으로 다른 노트가 되는
 * 별칭·경로 키워드는 원래 링크 표기([[경로|이름]])를 넣는다. 아직 어느 문제에도 연결되지 않은 키워드 노트도 후보에 넣는다.
 */
export function keywordSuggestionNames(
  questions: ReadonlyArray<Pick<QuestionRecord, "coreKeywords" | "subKeywords">>,
  keywordNotes: ReadonlyArray<{ name: string; target: string }>,
  keywordFolder: string,
): string[] {
  const suggestionName = (name: string, target: string, raw: string) => {
    try {
      if (keywordReferencesFromInput(name, keywordFolder)[0]?.target === target) return name;
    } catch { /* 링크 특수문자가 든 이름은 원래 표기로 */ }
    return raw;
  };
  return [
    ...questions.flatMap(({ coreKeywords, subKeywords }) =>
      [...coreKeywords, ...subKeywords].map(({ label, target, raw }) => suggestionName(label ?? target, target, raw ?? label ?? target))),
    ...keywordNotes.map(({ name, target }) => suggestionName(name, target, `[[${target}|${name}]]`)),
  ];
}

export function attachKeywordSuggestions(
  control: HTMLElement, input: HTMLInputElement, label: string, names: readonly string[], otherInputs: () => string[] = () => [],
): void {
  input.setAttribute("aria-label", label);
  const list = control.createDiv({ cls: "mia-keyword-suggest", attr: { role: "listbox", "aria-label": `${label} 추천` } });
  list.hidden = true;

  const hide = () => {
    list.empty();
    list.hidden = true;
  };
  input.addEventListener("input", () => {
    const suggestions = keywordSuggestions(input.value, names, 8, otherInputs());
    list.empty();
    for (const name of suggestions) {
      const button = list.createEl("button", { text: name, attr: { type: "button", role: "option" } });
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        input.value = applyKeywordSuggestion(input.value, name);
        const Event = input.ownerDocument.defaultView!.Event;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        hide();
        input.focus();
      });
    }
    list.hidden = suggestions.length === 0;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || list.hidden || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    hide();
  });
  // 키보드(Tab)로 후보에 들어가는 경우에는 닫지 않고, 입력칸과 목록 밖으로 포커스가 나가면 닫는다.
  const leaving = (event: FocusEvent) => {
    const next = event.relatedTarget as Node | null;
    if (next && (next === input || list.contains(next))) return;
    hide();
  };
  input.addEventListener("blur", leaving);
  list.addEventListener("focusout", leaving);
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    hide();
    input.focus();
  });
}
