import { App, Component, MarkdownRenderer } from "obsidian";
import { splitQuestionLabel } from "../core/question-label";

/** Keep ordinary labels literal; pass equation titles through Obsidian's renderer. 앞의 문제 번호는 제목 글과 나눠 표로 붙인다. */
export async function renderQuestionTitle(app: App, text: string, element: HTMLElement, sourcePath: string, component: Component): Promise<void> {
  if (text.trim() === "$$") { element.setText("수식 질문"); return; }
  const label = splitQuestionLabel(text);
  if (!label && !text.includes("$")) { element.setText(text); return; }
  element.empty();
  if (label) {
    // 끝 공백은 화면에 보이지 않지만, 번호와 제목이 한 낱말로 읽히거나 복사되지 않게 한다.
    element.createSpan({ text: `Q${label.number} `, cls: "mia-question-number" });
    text = label.body;
    if (!text.includes("$")) { element.createSpan({ text }); return; }
  }
  element.addClass("mia-question-heading");
  // A numbered question title must remain a label rather than become a Markdown list.
  const markdown = text.replace(/^( {0,3})(\d{1,9})([.)])(?=\s)/u, "$1$2\\$3")
    .replace(/^( {0,3})([#>*+-])(?=\s)/u, "$1\\$2");
  await MarkdownRenderer.render(app, markdown, element, sourcePath, component);
}
