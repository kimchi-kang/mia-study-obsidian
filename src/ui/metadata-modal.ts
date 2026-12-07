import { renderQuestionTitle } from "./question-title";
import { App, Component, Notice, Setting } from "obsidian";
import { QUESTION_TYPES, QuestionRecord, QuestionType } from "../core/models";
import { keywordReferencesFromInput } from "../core/keyword-path";
import { QuestionMetadataInput } from "../core/question-writer";
import { errorMessage } from "./error-message";
import { KeyboardAwareModal } from "./mobile-keyboard";
import { MAX_FOLLOW_UPS } from "../core/follow-up";
import { splitWikiLinkList } from "../core/markdown-structure";
import { attachKeywordSuggestions, keywordSuggestionNames } from "./keyword-suggest-input";

export class QuestionMetadataModal extends KeyboardAwareModal {
  private readonly titleRenderer = new Component();
  private type: QuestionType;
  private core: string;
  private sub: string;
  private followUps: string;

  constructor(
    app: App,
    private readonly question: QuestionRecord,
    private readonly keywordFolder: string,
    private readonly onSubmit: (metadata: QuestionMetadataInput) => Promise<void>,
    resolveQuestion: (id: string) => QuestionRecord | undefined,
    // 키워드 자동완성 후보 출처. 질문 수정 창과 같은 후보를 쓴다.
    private readonly availableQuestions: ReadonlyArray<QuestionRecord> = [],
    private readonly keywordNotes: ReadonlyArray<{ name: string; target: string }> = [],
  ) {
    super(app);
    this.type = question.questionType;
    this.core = question.coreKeywords.map((item) => item.raw).join(", ");
    this.sub = question.subKeywords.map((item) => item.raw).join(", ");
    this.followUps = question.followUpText ?? question.followUpIds.map((id) => {
      const target = resolveQuestion(id);
      return target ? `[[${target.filePath}#^${id}]]` : `#^${id}`;
    }).join(", ");
  }

  onOpen(): void {
    this.titleRenderer.load();
    this.titleEl.setText(this.question.id ? "문제 학습 정보 편집" : "MIA 문제로 등록");
    void renderQuestionTitle(this.app, this.question.heading, this.contentEl.createDiv({ cls: "mia-muted" }), this.question.filePath, this.titleRenderer);
    new Setting(this.contentEl).setName("문제 유형").addDropdown((dropdown) => {
      QUESTION_TYPES.forEach((type) => dropdown.addOption(type, type));
      dropdown.setValue(this.type).onChange((value) => { this.type = value as QuestionType; });
    });
    const keywordNames = keywordSuggestionNames(this.availableQuestions, this.keywordNotes, this.keywordFolder);
    const coreSetting = new Setting(this.contentEl).setName("핵심 키워드").setDesc("쉼표로 구분. 위키링크 형식도 지원합니다.");
    coreSetting.addText((text) => {
      text.setPlaceholder("레시피 원칙, 인구 분석").setValue(this.core).onChange((value) => { this.core = value; });
      attachKeywordSuggestions(coreSetting.controlEl, text.inputEl, "핵심 키워드", keywordNames, () => [this.sub]);
    });
    const subSetting = new Setting(this.contentEl).setName("보조 키워드");
    subSetting.addText((text) => {
      text.setPlaceholder("대칭성, 폐곡면").setValue(this.sub).onChange((value) => { this.sub = value; });
      attachKeywordSuggestions(subSetting.controlEl, text.inputEl, "보조 키워드", keywordNames, () => [this.core]);
    });
    new Setting(this.contentEl).setName("이어볼 문제").setDesc("문제 블록 링크를 쉼표로 구분합니다.").addText((text) => {
      text.setPlaceholder("[[노트#^mia-q-...]]").setValue(this.followUps).onChange((value) => { this.followUps = value; });
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText(this.question.id ? "저장" : "등록").setCta().onClick(async () => {
      button.setDisabled(true);
      try {
        const coreKeywords = keywordReferencesFromInput(this.core, this.keywordFolder);
        if (coreKeywords.length === 0) {
          new Notice("핵심 키워드를 하나 이상 입력하세요.");
          button.setDisabled(false);
          return;
        }
        const followUpLinks = this.followUps === this.question.followUpText ? undefined
          : splitWikiLinkList(this.followUps).map((item) => item.trim()).filter(Boolean);
        if (followUpLinks && followUpLinks.length > MAX_FOLLOW_UPS) {
          new Notice(`이어볼 문제는 최대 ${MAX_FOLLOW_UPS}개까지 연결할 수 있습니다.`);
          button.setDisabled(false);
          return;
        }
        await this.onSubmit({
          questionType: this.type,
          coreKeywords,
          subKeywords: keywordReferencesFromInput(this.sub, this.keywordFolder),
          ...(followUpLinks ? { followUpLinks } : {}),
        });
        this.close();
      } catch (error) {
        new Notice(`MIA 학습 정보 저장 실패: ${errorMessage(error)}`);
        button.setDisabled(false);
      }
    }));
  }

  onClose(): void {
    this.titleRenderer.unload();
    this.contentEl.empty();
  }
}
