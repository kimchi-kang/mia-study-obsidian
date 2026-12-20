import { App, Modal, Notice, Platform } from "obsidian";
import type { ShareImportPlan } from "../core/share-pack";
import type { ShareImportResult, SharePackReceipt, ShareSubjectOption } from "../services/share-pack";
import { errorMessage } from "./error-message";

const MAX_LISTED = 20;

/** 공유할 과목을 고르고 공유본 ZIP을 만든다. */
export class ShareExportModal extends Modal {
  private busy = false;
  private closed = false;

  constructor(app: App, private readonly subjects: readonly ShareSubjectOption[],
    private readonly build: (subjects: string[]) => Promise<SharePackReceipt>, private readonly destination: string) {
    super(app);
    this.setTitle("문제은행 공유본 만들기");
  }

  onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("mia-export-modal");
    const { contentEl } = this;
    contentEl.createEl("p", { text: `고른 과목의 문제은행, 문제가 쓰는 키워드 노트와 이미지를 ZIP 하나로 묶습니다. 저장 위치: ${this.destination}` });
    contentEl.createEl("p", { text: "복습 기록·암기 표시·설정은 넣지 않습니다. 받는 사람은 Major Study의 ‘공유본 가져오기’로 ZIP을 고르면 됩니다.", cls: "mia-muted" });
    if (!this.subjects.length) { contentEl.createEl("p", { text: "등록된 문제가 없습니다. 먼저 과목과 문제를 추가해 주세요." }); return; }
    const list = contentEl.createDiv({ cls: "mia-export-subjects mia-share-subjects" });
    const checks = this.subjects.map((subject) => {
      const label = list.createEl("label", { cls: "mia-share-subject" });
      const input = label.createEl("input", { attr: { type: "checkbox" } });
      input.checked = true;
      label.createSpan({ text: `${subject.name} · ${subject.count}문제` });
      return { input, subject };
    });
    const actions = contentEl.createDiv({ cls: "mia-inline-actions" });
    const create = actions.createEl("button", { text: "공유본 만들기", cls: "mod-cta", attr: { type: "button" } });
    const status = contentEl.createDiv({ cls: "mia-export-status", attr: { "aria-live": "polite" } });
    const refresh = () => {
      const chosen = checks.filter(item => item.input.checked);
      create.disabled = this.busy || chosen.length === 0;
      create.setText(this.busy ? "만드는 중…" : `공유본 만들기 (${chosen.length}과목 · ${chosen.reduce((sum, item) => sum + item.subject.count, 0)}문제)`);
      for (const { input } of checks) input.disabled = this.busy;
    };
    for (const { input } of checks) input.addEventListener("change", refresh);
    create.addEventListener("click", async () => {
      const chosen = checks.filter(item => item.input.checked).map(item => item.subject.name);
      if (this.busy || !chosen.length) return;
      this.busy = true;
      refresh();
      status.empty();
      status.createEl("p", { text: "공유본을 만드는 중입니다…" });
      try {
        const result = await this.build(chosen);
        const done = `공유본 저장 완료: ${result.subjects}과목 ${result.count}문제 · 파일 ${result.files}개 → ${result.path}`;
        if (this.closed) { new Notice(done, 10000); return; }
        status.empty();
        status.createEl("p", { text: done });
        for (const warning of result.warnings.slice(0, MAX_LISTED)) status.createEl("p", { text: warning, cls: "mia-muted" });
        if (result.warnings.length > MAX_LISTED) status.createEl("p", { text: `확인할 항목 ${result.warnings.length - MAX_LISTED}개 더 있음`, cls: "mia-muted" });
        const buttons = status.createDiv({ cls: "mia-inline-actions" });
        if (result.revealFile) buttons.createEl("button", { text: "저장 폴더에서 보기", attr: { type: "button" } }).addEventListener("click", () => {
          try { result.revealFile?.(); }
          catch (error) { new Notice(`저장 폴더 열기 실패: ${errorMessage(error)}`); }
        });
      } catch (error) {
        new Notice(`공유본 만들기 실패: ${errorMessage(error)}`);
        if (!this.closed) { status.empty(); status.createEl("p", { text: `만들지 못했습니다: ${errorMessage(error)}` }); }
      } finally {
        this.busy = false;
        if (!this.closed) refresh();
      }
    });
    refresh();
  }

  onClose(): void { this.closed = true; this.contentEl.empty(); }
}

export interface ShareImportActions {
  read(data: ArrayBuffer): Promise<ShareImportPlan>;
  apply(options: { changeKeywordFolder: boolean }): Promise<ShareImportResult>;
}

/** 받은 공유본 ZIP을 골라 미리 보고, 확인하면 보관함에 넣는다. */
export class ShareImportModal extends Modal {
  private busy = false;
  private closed = false;

  constructor(app: App, private readonly actions: ShareImportActions) {
    super(app);
    this.setTitle("문제은행 공유본 가져오기");
  }

  onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("mia-export-modal");
    const { contentEl } = this;
    contentEl.createEl("p", { text: "받은 공유본 ZIP을 고르면 문제·키워드·이미지를 원래 경로 그대로 넣고 폴더 설정을 맞춥니다. 이미 있는 파일은 덮어쓰지 않습니다." });
    // 안드로이드 파일 선택 창은 확장자 필터가 있으면 ZIP을 흐리게 보여 주는 경우가 있어 데스크톱에서만 거른다.
    const input = contentEl.createEl("input", { attr: { type: "file", ...(Platform.isDesktopApp ? { accept: ".zip,application/zip" } : {}) } });
    input.addClass("mia-share-file-input");
    input.hidden = true;
    const actions = contentEl.createDiv({ cls: "mia-inline-actions" });
    const pick = actions.createEl("button", { text: "공유본 ZIP 고르기", cls: "mod-cta", attr: { type: "button" } });
    const status = contentEl.createDiv({ cls: "mia-export-status", attr: { "aria-live": "polite" } });
    pick.addEventListener("click", () => { if (!this.busy) { input.value = ""; input.click(); } });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file || this.busy) return;
      this.busy = true;
      pick.disabled = true;
      status.empty();
      status.createEl("p", { text: `${file.name} 파일을 확인하는 중입니다…` });
      try {
        const plan = await this.actions.read(await file.arrayBuffer());
        if (this.closed) return;
        this.showPlan(status, plan, pick);
      } catch (error) {
        if (!this.closed) { status.empty(); status.createEl("p", { text: `공유본을 열지 못했습니다: ${errorMessage(error)}` }); }
        else new Notice(`공유본 가져오기 실패: ${errorMessage(error)}`);
      } finally {
        this.busy = false;
        if (!this.closed) pick.disabled = false;
      }
    });
  }

  private showPlan(status: HTMLElement, plan: ShareImportPlan, pick: HTMLButtonElement): void {
    status.empty();
    const subjects = plan.manifest.subjects.map(subject => `${subject.name}(${subject.questions})`).join(", ");
    if (subjects) status.createEl("p", { text: `들어 있는 과목: ${subjects}` });
    status.createEl("p", { text: `새로 넣을 파일 ${plan.write.length}개 · 문제은행 ${plan.banks}개(${plan.questions}문제) · 키워드 노트 ${plan.keywords}개 · 기타 ${plan.others}개` });
    if (plan.skipped.length) {
      status.createEl("p", { text: `건너뛸 파일 ${plan.skipped.length}개 (덮어쓰지 않음)`, cls: "mia-muted" });
      for (const item of plan.skipped.slice(0, MAX_LISTED)) status.createEl("p", { text: `· ${item.path}: ${item.reason}`, cls: "mia-muted" });
      if (plan.skipped.length > MAX_LISTED) status.createEl("p", { text: `· 외 ${plan.skipped.length - MAX_LISTED}개`, cls: "mia-muted" });
    }
    if (plan.sourceRoots) status.createEl("p", { text: `문제 폴더 설정을 ‘${plan.sourceRoots.join(", ")}’(으)로 맞춥니다.` });
    for (const warning of plan.warnings) status.createEl("p", { text: warning, cls: "mia-warning" });
    let changeKeywordFolder = { checked: true };
    if (plan.keywordFolder) {
      if (plan.keywordFolder.needsConfirm) {
        const label = status.createEl("label", { cls: "mia-share-subject" });
        const box = label.createEl("input", { attr: { type: "checkbox" } });
        box.checked = true;
        label.createSpan({ text: `키워드 폴더를 ‘${plan.keywordFolder.from}’에서 ‘${plan.keywordFolder.to}’(으)로 바꾸기. 끄면 지금 키워드 탭을 유지하지만 공유본 키워드는 키워드 탭에 안 보일 수 있습니다.` });
        changeKeywordFolder = box;
      } else status.createEl("p", { text: `키워드 폴더 설정을 ‘${plan.keywordFolder.to}’(으)로 맞춥니다.` });
    }
    const buttons = status.createDiv({ cls: "mia-inline-actions" });
    const run = buttons.createEl("button", { text: plan.write.length ? "가져오기" : "설정만 맞추기", cls: "mod-cta", attr: { type: "button" } });
    run.disabled = !plan.write.length && !plan.sourceRoots && !plan.keywordFolder;
    if (run.disabled) status.createEl("p", { text: "새로 넣을 파일이 없습니다. 이미 가져온 공유본일 수 있습니다.", cls: "mia-muted" });
    run.addEventListener("click", async () => {
      if (this.busy) return;
      this.busy = true;
      run.disabled = pick.disabled = true;
      run.setText("가져오는 중…");
      try {
        const result = await this.actions.apply({ changeKeywordFolder: changeKeywordFolder.checked });
        const done = `공유본 가져오기 완료: 파일 ${result.written.length}개 · ${result.questions}문제${result.skipped.length ? ` · 건너뜀 ${result.skipped.length}개` : ""}${result.failed.length ? ` · 실패 ${result.failed.length}개` : ""}`;
        new Notice(done, 10000);
        if (this.closed) return;
        status.empty();
        status.createEl("p", { text: done });
        if (result.settingsChanged.length) status.createEl("p", { text: `바뀐 설정: ${result.settingsChanged.map(key => key === "sourceRoots" ? "문제 폴더" : "키워드 폴더").join(", ")}` });
        for (const item of result.failed.slice(0, MAX_LISTED)) status.createEl("p", { text: `· 실패 ${item.path}: ${item.reason}`, cls: "mia-warning" });
      } catch (error) {
        new Notice(`공유본 가져오기 실패: ${errorMessage(error)}`);
        if (!this.closed) { status.createEl("p", { text: `가져오지 못했습니다: ${errorMessage(error)}`, cls: "mia-warning" }); run.disabled = false; run.setText("다시 시도"); }
      } finally {
        this.busy = false;
        if (!this.closed) pick.disabled = false;
      }
    });
  }

  onClose(): void { this.closed = true; this.contentEl.empty(); }
}
