import { Component, MarkdownRenderer, Modal, Notice } from "obsidian";
import { keywordLinkPath } from "../core/keyword-path";
import { readKeywordDisplayMeaning } from "../core/keyword-note";
import { createKeywordNoteFile } from "../services/keyword-operations";
import { errorMessage } from "./error-message";

/** Shows only the keyword and its meaning; the note's link list and other sections stay in the note. */
export class KeywordMeaningModal extends Modal {
  private renderer: Component | null = null;
  private renderRevision = 0;

  constructor(
    app: ConstructorParameters<typeof Modal>[0],
    private readonly target: string,
    private readonly label: string,
    private readonly sourcePath: string,
    private readonly keywordFolder: string,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const revision = ++this.renderRevision;
    this.contentEl.empty();
    this.modalEl.addClass("mia-preview-modal", "mia-keyword-meaning-modal");
    this.titleEl.setText(this.label);
    const file = this.app.metadataCache.getFirstLinkpathDest(keywordLinkPath(this.target), this.sourcePath);
    if (file) {
      if (file.extension !== "md") {
        this.contentEl.createEl("p", { text: "이 링크는 노트가 아닌 파일을 가리킵니다.", cls: "mia-warning" });
        return;
      }
      const renderer = new Component();
      this.renderer = renderer;
      renderer.load();
      try {
        const markdown = await this.app.vault.cachedRead(file);
        if (revision !== this.renderRevision) return;
        const meaning = readKeywordDisplayMeaning(markdown);
        const section = this.contentEl.createDiv({ cls: "mia-keyword-meaning" });
        section.createDiv({ text: "의미", cls: "mia-card-label" });
        if (meaning) {
          const content = section.createDiv({ cls: "mia-markdown mia-answer" });
          await MarkdownRenderer.render(this.app, meaning, content, file.path, renderer);
          if (revision !== this.renderRevision) return;
        } else {
          section.createEl("p", { text: "아직 의미가 적혀 있지 않습니다. 편집에서 의미를 적으면 여기에 보입니다.", cls: "mia-muted" });
        }
        const actions = this.contentEl.createDiv({ cls: "mia-preview-actions" });
        actions.createEl("button", { text: "닫기" }).addEventListener("click", () => this.close());
        const open = actions.createEl("button", { text: "키워드 노트 열기" });
        open.addEventListener("click", async () => {
          try {
            await this.app.workspace.getLeaf("tab").openFile(file);
            this.close();
          } catch (error) {
            new Notice(`키워드 노트 열기 실패: ${errorMessage(error)}`);
          }
        });
      } catch (error) {
        if (revision !== this.renderRevision) return;
        this.contentEl.createEl("p", { text: `키워드 노트를 읽지 못했습니다: ${errorMessage(error)}`, cls: "mia-warning" });
      }
      return;
    }
    this.contentEl.createEl("p", { text: "아직 이 키워드의 의미 노트가 없습니다." });
    const create = this.contentEl.createEl("button", { text: "의미 노트 만들기", cls: "mod-cta" });
    create.addEventListener("click", async () => {
      create.disabled = true;
      try {
        const fileToOpen = await createKeywordNoteFile(this.app, this.target, this.label, this.keywordFolder);
        await this.app.workspace.getLeaf("tab").openFile(fileToOpen);
        new Notice("키워드 의미 노트를 만들었습니다.");
        this.close();
      } catch (error) {
        new Notice(`키워드 노트 생성 실패: ${errorMessage(error)}`);
        create.disabled = false;
      }
    });
  }

  onClose(): void {
    this.renderRevision++;
    this.renderer?.unload();
    this.renderer = null;
    this.contentEl.empty();
  }
}
