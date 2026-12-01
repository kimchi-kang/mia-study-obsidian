import { compareKeywords } from "../core/keyword-compare";
import { withoutSourceAttribution } from "../core/source-attribution";
import { renderQuestionTitle } from "./question-title";
import { App, Component, MarkdownRenderer, Modal } from "obsidian";
import { QuestionRecord } from "../core/models";
import { StudyAppearance } from "../services/study-ui-store";

let lastCompareMode = false;

/** 학습 대기열과 복습 기록을 유지한 채 질문과 답안을 미리 본다. */
export class QuestionPreviewModal extends Modal {
  private renderer: Component | null = null;

  constructor(app: App, private readonly question: QuestionRecord, private readonly details: () => void, private readonly restore: () => void, private readonly appearance: StudyAppearance, private readonly compareWith?: QuestionRecord & { id?: string }) { super(app); }

  async onOpen(): Promise<void> {
    this.setTitle("이어볼 문제 미리보기");
    this.modalEl.addClass("mia-preview-modal");
    this.modalEl.dataset.readingSize = this.appearance.size;
    const current = this.compareWith?.id !== this.question.id ? this.compareWith : undefined;
    const body = current ? this.contentEl.createDiv() : this.contentEl;
    const renderSingle = (renderer: Component) => {
      body.createEl("p", { text: `${this.question.subject} · ${this.question.questionType}`, cls: "mia-muted" });
      return this.renderQuestion(body, this.question, renderer);
    };

    if (!current) {
      const rendering = renderSingle(this.reloadRenderer());
      this.renderActions(this.contentEl.createDiv({ cls: "mia-preview-actions" }));
      await rendering;
      return;
    }

    let comparing = lastCompareMode;
    const actions = this.contentEl.createDiv({ cls: "mia-preview-actions" });
    const toggle = actions.createEl("button", { cls: "mia-preview-compare-toggle" });
    const renderMode = async () => {
      toggle.setText(comparing ? "비교 닫기" : "현재 문제와 나란히 비교");
      toggle.setAttribute("aria-pressed", String(comparing));
      if (comparing) this.modalEl.addClass("mia-preview-compare");
      else this.modalEl.removeClass("mia-preview-compare");
      const renderer = this.reloadRenderer();
      body.empty();
      if (comparing) await this.renderComparison(body, current, renderer);
      else await renderSingle(renderer);
    };
    toggle.addEventListener("click", () => {
      comparing = !comparing;
      lastCompareMode = comparing;
      void renderMode();
    });
    this.renderActions(actions);
    await renderMode();
  }

  private reloadRenderer(): Component {
    this.renderer?.unload();
    const renderer = new Component();
    renderer.load();
    this.renderer = renderer;
    return renderer;
  }

  private renderActions(actions: HTMLElement): void {
    actions.createEl("button", { text: "전체 상세" }).addEventListener("click", () => { this.close(); this.details(); });
    actions.createEl("button", { text: "닫기", cls: "mod-cta" }).addEventListener("click", () => this.close());
  }

  private async renderComparison(body: HTMLElement, current: QuestionRecord, renderer: Component): Promise<void> {
    const { shared, onlyCurrent, onlyOther } = compareKeywords(current, this.question);
    const keywords = body.createDiv({ cls: "mia-compare-keywords" });
    for (const [cls, title, labels] of [
      ["mia-compare-shared", "공통 키워드", shared],
      ["mia-compare-only-current", "지금 문제에만", onlyCurrent],
      ["mia-compare-only-other", "이 문제에만", onlyOther],
    ] as const) {
      const group = keywords.createDiv({ cls });
      group.createEl("h4", { text: title });
      const chips = group.createDiv({ cls: "mia-compare-chips" });
      for (const label of labels) chips.createSpan({ text: label, cls: "mia-compare-chip" });
      if (!labels.length) chips.createSpan({ text: "없음", cls: "mia-muted" });
    }
    const columns = body.createDiv({ cls: "mia-compare-columns" });
    const questions = [[current, "지금 문제"], [this.question, "비교 문제"]] as const;
    await Promise.all(questions.map(([question, label]) => {
      const column = columns.createEl("section", { cls: "mia-compare-column" });
      column.createDiv({ text: label, cls: "mia-card-label" });
      return this.renderQuestion(column, question, renderer);
    }));
  }

  private async renderQuestion(parent: HTMLElement, question: QuestionRecord, renderer: Component): Promise<void> {
    const headingIsPrompt = question.questionMarkdown.trim() === question.heading.trim();
    const heading = parent.createEl("h3", { cls: "mia-question-heading" });
    const prompt = headingIsPrompt ? null : parent.createDiv({ cls: "mia-markdown" });
    parent.createEl("h4", { text: "모범 답안" });
    const answer = parent.createDiv({ cls: "mia-markdown mia-answer" });
    await Promise.all([
      renderQuestionTitle(this.app, question.heading, heading, question.filePath, renderer),
      prompt && MarkdownRenderer.render(this.app, withoutSourceAttribution(question.questionMarkdown), prompt, question.filePath, renderer),
      MarkdownRenderer.render(this.app, withoutSourceAttribution(question.answerMarkdown), answer, question.filePath, renderer),
    ]).catch((error: unknown) => console.error(error));
  }

  onClose(): void {
    this.renderer?.unload();
    this.renderer = null;
    if (this.compareWith) this.modalEl.removeClass("mia-preview-compare");
    this.contentEl.empty();
    this.restore();
  }
}
