import { App, Component, Modal, Setting } from "obsidian";
import { splitQuestionLabel } from "../core/question-label";
import { changedNumber, movedOrder, plannedNumbers, type QuestionOrderUnit } from "../core/question-order";
import { questionNumber } from "../core/question-query";
import { errorMessage } from "./error-message";
import { renderQuestionTitle } from "./question-title";

interface OrderRow { unit: QuestionOrderUnit; row: HTMLElement; number: HTMLElement }

/** 한 과목 안에서 카드 하나의 자리를 고른다. 저장을 누르기 전에는 화면에서만 옮긴다. */
export class QuestionOrderModal extends Modal {
  private readonly titleRenderer = new Component();
  private saving = false;
  private position: number;

  constructor(
    app: App,
    private readonly units: readonly QuestionOrderUnit[],
    private readonly index: number,
    private readonly onSubmit: (toIndex: number) => Promise<void>,
  ) {
    super(app);
    this.position = index;
    this.setTitle("카드 순서 이동");
  }

  onOpen(): void {
    this.modalEl.addClass("mia-preview-modal", "mia-order-modal");
    this.titleRenderer.load();
    const { contentEl, units } = this;
    const numbered = questionNumber(units[this.index]!.records[0]!.heading) !== null;
    contentEl.createEl("p", {
      text: `옮길 자리의 카드를 누르거나 아래 버튼으로 옮기세요.${numbered ? " 번호는 새 순서에 맞게 바뀌고, 꼬리 번호 카드는 함께 움직입니다." : ""}`,
      cls: "mia-muted",
    });
    const list = contentEl.createDiv({ cls: "mia-order-list" });
    const rows = units.map((unit): OrderRow => {
      const [record] = unit.records;
      const row = list.createEl("button", { cls: "mia-order-row", attr: { type: "button" } });
      const number = row.createSpan({ cls: "mia-question-number" });
      void renderQuestionTitle(this.app, splitQuestionLabel(record!.heading)?.body ?? record!.heading, row.createSpan({ cls: "mia-order-title" }), record!.filePath, this.titleRenderer);
      if (unit.records.length > 1) row.createEl("small", { text: `꼬리 ${unit.records.length - 1}개` });
      row.addEventListener("click", () => moveTo(movedOrder(rows, this.index, this.position).findIndex((item) => item.row === row)));
      return { unit, row, number };
    });
    const moving = rows[this.index]!;
    moving.row.setAttribute("aria-current", "true");

    const steps = contentEl.createDiv({ cls: "mia-order-steps" });
    const last = units.length - 1;
    const stepButtons = ([
      ["맨 위로", () => 0], ["위로", () => this.position - 1], ["아래로", () => this.position + 1], ["맨 아래로", () => last],
    ] as const).map(([text, target], order) => {
      const button = steps.createEl("button", { text, attr: { type: "button" } });
      button.addEventListener("click", () => moveTo(target()));
      return { button, atEnd: () => this.position === (order < 2 ? 0 : last) };
    });
    const status = contentEl.createEl("p", { cls: "mia-muted", attr: { role: "status", "aria-live": "polite" } });
    let refreshSave = (): void => {};

    const refresh = (): void => {
      const changes = plannedNumbers(units, this.index, this.position);
      for (const { unit, number } of rows) {
        const record = unit.records[0]!;
        const change = changes.get(record);
        const value = change ? changedNumber(change) : questionNumber(record.heading)?.join("-");
        number.setText(value === undefined ? "–" : `Q${value}`);
      }
      const renumbered = changes.size ? ` · 번호가 바뀌는 카드 ${changes.size}장` : "";
      status.setText(`${units.length}장 중 ${this.position + 1}번째${renumbered}`);
      for (const { button, atEnd } of stepButtons) button.disabled = this.saving || atEnd();
      refreshSave();
    };
    const moveTo = (position: number): void => {
      if (this.saving || position < 0 || position > last || position === this.position) return;
      this.position = position;
      // 옮기는 카드만 자리를 바꿔 끼워, 방금 누른 카드의 초점과 목록의 스크롤을 지킨다.
      const next = movedOrder(rows, this.index, position)[position + 1];
      list.insertBefore(moving.row, next?.row ?? null);
      refresh();
      moving.row.scrollIntoView?.({ block: "nearest" });
    };

    new Setting(contentEl)
      .addButton((button) => button.setButtonText("취소").onClick(() => this.close()))
      .addButton((button) => {
        refreshSave = () => { button.setDisabled(this.saving || this.position === this.index); };
        button.setButtonText("이 순서로 저장").setCta().onClick(async () => {
          if (this.saving || this.position === this.index) return;
          this.saving = true;
          refresh();
          status.setText("순서를 저장하고 있습니다…");
          try {
            await this.onSubmit(this.position);
            this.saving = false;
            this.close();
          } catch (error) {
            this.saving = false;
            refresh();
            status.addClass("mia-warning");
            status.setText(`순서를 저장하지 못했습니다: ${errorMessage(error)}`);
          }
        });
      });
    refresh();
    // 창이 자리를 잡은 뒤라야 목록 가운데로 옮길 수 있다.
    window.requestAnimationFrame?.(() => moving.row.scrollIntoView?.({ block: "center" }));
  }

  onClose(): void { this.titleRenderer.unload(); this.contentEl.empty(); }
}
