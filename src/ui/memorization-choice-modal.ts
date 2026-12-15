import { App, Modal } from "obsidian";

export interface MemorizationChoice {
  text: string;
  /** 주로 고를 버튼이면 true. 강조색으로 표시한다. */
  cta?: boolean;
  run: () => void;
}

/**
 * 암기 모드의 두 갈래 선택(저장 후 나가기·그냥 나가기, 처음부터·저장된 곳부터)을 묻는 작은 창.
 * 버튼을 누르면 창을 먼저 닫고 고른 동작을 실행한다. 「취소」는 아무것도 바꾸지 않는다.
 */
export class MemorizationChoiceModal extends Modal {
  constructor(app: App, title: string, private readonly lines: string[], private readonly choices: MemorizationChoice[]) {
    super(app);
    this.setTitle(title);
  }

  onOpen(): void {
    this.modalEl.classList.add("mia-preview-modal", "mia-confirm-modal", "mia-choice-modal");
    for (const line of this.lines) this.contentEl.createEl("p", { text: line });
    const actions = this.contentEl.createDiv({ cls: "mia-choice-actions" });
    for (const choice of this.choices) {
      const button = actions.createEl("button", { text: choice.text, attr: { type: "button" } });
      if (choice.cta) button.classList.add("mod-cta");
      button.addEventListener("click", () => { this.close(); choice.run(); });
    }
    actions.createEl("button", { text: "취소", attr: { type: "button" } }).addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
