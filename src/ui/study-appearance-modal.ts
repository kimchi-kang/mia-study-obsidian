import { AUTO_QUESTION_SECONDS, AUTO_ANSWER_SECONDS, parseAutoAdvance } from "../core/study-automation";
import type { StudyFeatures } from "../core/study-features";
import { Modal, Notice, Setting } from "obsidian";
import { NightPreference, NightScope, StudyAppearance, StudyUiStore } from "../services/study-ui-store";
import { errorMessage } from "./error-message";
import { labelToggle } from "./toggle-label";

const FEATURE_OPTIONS = [
  ["hesitationFilter", "떠올리기 지연 필터", "문제 목록의 떠올리기 지연 필터와 면접의 망설인 문제 범위를 표시합니다."],
  ["targetPace", "목표일 페이스 안내", "목표일 카드에 학습 페이스 안내를 표시합니다."],
  ["recallDraft", "백지 인출 초안 칸", "학습 카드에 핵심어 초안 칸과 정답 위 키워드 대조를 표시합니다."],
  ["foundationLadder", "기초 문제 먼저 짚기", "정답을 본 뒤 연결된 기초 문제를 먼저 풀 수 있는 버튼을 표시합니다."],
  ["keywordBuildUp", "키워드 빌드업 학습", "키워드 카드에 정의형부터 응용형까지 단계별로 학습하는 버튼을 표시합니다."],
  ["compareView", "혼동 개념 나란히 비교", "이어볼 문제 미리보기에 현재 문제와 비교하는 버튼을 표시합니다."],
  ["interviewKeywordCheck", "면접 키워드 언급 체크", "면접 리뷰에서 핵심 키워드마다 언급했는지 표시하는 버튼을 보여 줍니다."],
] as const satisfies ReadonlyArray<readonly [keyof StudyFeatures, string, string]>;

export class StudyAppearanceModal extends Modal {
  private draft!: StudyAppearance;
  private draftFeatures!: StudyFeatures;
  private initialFeatures!: StudyFeatures;
  private nightScope: NightScope = "app";
  private initialNightScope: NightScope = "app";
  private initial = "";
  private saveButton: HTMLButtonElement | null = null;
  private status: HTMLElement | null = null;
  private closeHandled = false;

  open(): void {
    this.closeHandled = false;
    super.open();
    // Opening a dialog must not make the first option look newly selected.
    this.modalEl.tabIndex = -1;
    this.modalEl.focus({ preventScroll: true });
  }

  constructor(app: Modal["app"], private readonly store: StudyUiStore, private readonly onChange: () => void, private readonly onClosed?: () => void, private readonly saveNight?: (patch: Partial<NightPreference>) => void) { super(app); }
  onOpen(): void {
    this.contentEl.empty();
    this.draft = this.store.appearance;
    this.initial = JSON.stringify(this.draft);
    this.initialFeatures = this.store.features;
    this.draftFeatures = { ...this.initialFeatures };
    this.nightScope = this.initialNightScope = this.store.night.nightScope;
    this.setTitle("보기 설정");
    this.modalEl.addClass("mia-appearance-modal", "mia-setting-controls");
    this.contentEl.createEl("p", { text: "현재 저장된 값을 보여줍니다. 변경 후 저장하면 이 기기에만 적용됩니다.", cls: "mia-muted" });
    const screen = this.group("학습 화면");
    new Setting(screen).setName("글자 크기").addDropdown((dropdown) => {
      dropdown.addOption("small", "작게").addOption("medium", "보통").addOption("large", "크게").setValue(this.draft.size);
      dropdown.onChange((value) => { if (value === "small" || value === "medium" || value === "large") this.change({ size: value }); });
    });
    new Setting(screen).setName("정보량").setDesc("시험(일반복습)모드에만 적용합니다. 암기 모드는 항상 간결하게 표시합니다. 간결하게: 질문·답안에 집중합니다. 자세하게: 키워드와 이어볼 문제도 함께 표시합니다.").addDropdown((dropdown) => {
      dropdown.addOption("compact", "간결하게").addOption("detailed", "자세하게").setValue(this.draft.density);
      dropdown.onChange((value) => { if (value === "compact" || value === "detailed") this.change({ density: value }); });
    });
    this.toggle(screen, "focus", "집중 모드", "학습 중 상단 메뉴를 접습니다. 기본값은 꺼짐입니다.");
    this.toggle(screen, "answerTimer", "답변 타이머", "시험(일반복습)모드에서 정답을 볼 때까지 걸린 시간을 보여줍니다. 꺼도 시간은 기록됩니다. 기본값은 켜짐입니다.");
    new Setting(screen).setName("답안 배치").setDesc("나란히 보기는 넓은 창에서 적용됩니다. 좁아지면 자동으로 한 열로 돌아옵니다.").addDropdown((dropdown) => {
      dropdown.addOption("stacked", "위아래로").addOption("split", "나란히").setValue(this.draft.answerLayout);
      dropdown.onChange((value) => { if (value === "stacked" || value === "split") this.change({ answerLayout: value }); });
    });
    new Setting(this.group("암기 모드")).setName("암기 모드 순서").setDesc("새 학습부터 적용합니다. 순서대로는 문제 목록 순서를 따릅니다.").addDropdown((dropdown) => {
      dropdown.addOption("sequential", "순서대로").addOption("random", "랜덤").setValue(this.draft.memorizationOrder);
      dropdown.onChange((value) => { if (value === "sequential" || value === "random") this.change({ memorizationOrder: value }); });
    });
    const touch = this.group("터치 조작");
    this.toggle(touch, "swipeEnabled", "쓸어서 뒤로가기", "터치 화면에서 왼쪽 가장자리를 쓸거나, 맥 트랙패드에서 두 손가락을 오른쪽으로 쓸면 돌아갑니다. 기본값은 켜짐입니다.");
    new Setting(touch).setName("쓸어넘기기 민감도").addDropdown((dropdown) => {
      dropdown.addOption("light", "가볍게").addOption("normal", "기본").addOption("firm", "확실하게").setValue(this.draft.swipeSensitivity);
      dropdown.onChange((value) => { if (value === "light" || value === "normal" || value === "firm") this.change({ swipeSensitivity: value }); });
    });
    const auto = this.group("자동 진행");
    for (const [key, name, description, values] of [
      ["autoQuestionSeconds", "질문 시간", "시험(일반복습)모드에서 이 시간이 지나면 정답을 자동으로 보여줍니다. 기본값은 끔입니다.", AUTO_QUESTION_SECONDS],
      ["autoAnswerSeconds", "정답 시간", "정답을 본 뒤 이 시간이 지나면 아래 동작을 하고 다음 문제로 넘어갑니다. 기본값은 끔입니다.", AUTO_ANSWER_SECONDS],
    ] as const) {
      new Setting(auto).setName(name).setDesc(description).addDropdown(dropdown => {
        for (const seconds of values) dropdown.addOption(String(seconds), seconds ? `${seconds}초` : "끔");
        dropdown.setValue(String(this.draft[key] ?? 0)).onChange(value => this.change(parseAutoAdvance({ ...this.draft, [key]: Number(value) })));
      });
    }
    new Setting(auto).setName("정답 후 동작").setDesc("평가 없이 넘어가면 다음 복습 일정이 바뀌지 않습니다.").addDropdown(dropdown => {
      dropdown.addOption("skip", "건너뛰기").addOption("again", "못 암기로 평가").setValue(this.draft.autoAnswerAction ?? "skip");
      dropdown.onChange(value => this.change({ autoAnswerAction: value === "again" ? "again" : "skip" }));
    });
    const features = this.group("학습 보조 기능");
    for (const [key, name, description] of FEATURE_OPTIONS) {
      this.booleanToggle(features, name, `${description} 기본값은 켜짐입니다.`, this.draftFeatures[key], value => {
        this.draftFeatures[key] = value;
        this.updateSaveState();
      });
    }
    const night = new Setting(this.group("야간 모드")).setName("야간 모드를 Obsidian 전체에 적용")
      .setDesc("켜면 야간 버튼이 상단·하단 막대, 노트, 다른 창까지 적색으로 바꿉니다. 끄면 MIA 화면만 바꿉니다. 휴대폰 상태 표시줄과 키보드는 바꿀 수 없습니다. 기본값은 켜짐입니다.");
    const nightState = night.controlEl.createSpan({ cls: "mia-toggle-state", text: this.nightScope === "app" ? "켜짐" : "꺼짐" });
    nightState.setAttribute("aria-hidden", "true");
    night.addToggle(toggle => {
      labelToggle(toggle, "야간 모드를 Obsidian 전체에 적용");
      toggle.setValue(this.nightScope === "app").onChange(value => {
        this.nightScope = value ? "app" : "plugin";
        nightState.setText(value ? "켜짐" : "꺼짐");
        this.change({});
      });
    });
    this.status = this.contentEl.createEl("p", { text: "변경한 내용이 없습니다.", cls: "mia-muted mia-appearance-status" });
    this.status.setAttribute("role", "status");
    const actions = this.contentEl.createDiv({ cls: "mia-appearance-actions" });
    actions.createEl("button", { text: "취소" }).addEventListener("click", () => this.close());
    this.saveButton = actions.createEl("button", { text: "보기 설정 저장", cls: "mod-cta" });
    this.saveButton.disabled = true;
    this.saveButton.addEventListener("click", () => {
      try {
        if (this.initial !== JSON.stringify(this.draft)) {
          this.store.updateAppearance(this.draft);
          this.initial = JSON.stringify(this.draft);
        }
        if (this.nightScope !== this.initialNightScope) {
          if (this.saveNight) this.saveNight({ nightScope: this.nightScope });
          else this.store.updateNight({ nightScope: this.nightScope });
          this.initialNightScope = this.nightScope;
        }
        const featurePatch = this.changedFeatures();
        if (Object.keys(featurePatch).length) this.store.updateFeatures(featurePatch);
      }
      catch (error) { new Notice(`보기 설정 저장 실패: ${errorMessage(error)}`); return; }
      this.close();
      this.onChange();
    });
  }

  /** A titled card that holds related rows. */
  private group(title: string): HTMLElement {
    const section = this.contentEl.createDiv({ cls: "mia-settings-group" });
    section.createEl("h4", { text: title, cls: "mia-settings-group-title" });
    return section.createDiv({ cls: "mia-settings-list" });
  }

  private toggle(parent: HTMLElement, key: "focus" | "swipeEnabled" | "answerTimer", name: string, description: string): void {
    this.booleanToggle(parent, name, description, this.draft[key], value => this.change({ [key]: value }));
  }

  private booleanToggle(parent: HTMLElement, name: string, description: string, enabled: boolean, onChange: (value: boolean) => void): void {
    const row = new Setting(parent).setName(name).setDesc(description);
    const state = row.controlEl.createSpan({ cls: "mia-toggle-state", text: enabled ? "켜짐" : "꺼짐" });
    state.setAttribute("aria-hidden", "true");
    row.addToggle(toggle => {
      labelToggle(toggle, name);
      toggle.setValue(enabled).onChange(value => {
        onChange(value);
        state.setText(value ? "켜짐" : "꺼짐");
      });
    });
  }

  private change(patch: Partial<StudyAppearance>): void {
    this.draft = { ...this.draft, ...patch };
    this.updateSaveState();
  }

  private changedFeatures(): Partial<StudyFeatures> {
    const patch: Partial<StudyFeatures> = {};
    for (const [key] of FEATURE_OPTIONS) {
      if (this.initialFeatures[key] !== this.draftFeatures[key]) patch[key] = this.draftFeatures[key];
    }
    return patch;
  }

  private updateSaveState(): void {
    const dirty = this.initial !== JSON.stringify(this.draft) || this.nightScope !== this.initialNightScope
      || Object.keys(this.changedFeatures()).length > 0;
    if (this.saveButton) this.saveButton.disabled = !dirty;
    this.status?.setText(dirty ? "아직 저장하지 않은 변경사항이 있습니다." : "변경한 내용이 없습니다.");
  }
  onClose(): void { this.saveButton = null; this.status = null; this.contentEl.empty(); }
  close(): void {
    // 저장을 기다리는 동안 먼저 닫혔으면, 저장이 끝난 뒤의 닫기는 건너뛴다(닫힘 처리를 두 번 하지 않게).
    if (this.closeHandled) return;
    this.closeHandled = true;
    super.close();
    this.onClosed?.();
  }
}
