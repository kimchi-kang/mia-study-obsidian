import { MarkdownView, Notice, Platform, Plugin, TFile, normalizePath } from "obsidian";
import type { ExportImage } from "./core/subject-export";
import { StartupDiagnostics } from "./services/startup-diagnostics";
import type { ExportReceipt } from "./services/export-file";
import { SubjectExportModal } from "./ui/subject-export-modal";
import { ShareExportModal, ShareImportModal } from "./ui/share-pack-modal";
import { applySharePack, exportSharePack, readSharePack, shareSubjects, type PreparedShareImport } from "./services/share-pack";
import { isWeakForExport, parseSubjectExportOptions, type SubjectExportFormat } from "./core/export-priority";
import { FsrsService, StudyGrade } from "./core/fsrs-service";
import { StudyUiStore } from "./services/study-ui-store";
import { QuestionPreviewModal } from "./ui/question-preview-modal";
import { errorMessage, reportUiFailure } from "./ui/error-message";
import { openEditorWithNotice } from "./ui/editor-notice";
import { MAX_FOLLOW_UPS, planFollowUpChanges } from "./core/follow-up";
import type { ManagedQuestionDraft } from "./core/managed-question";
import { MiaSettings, QuestionRecord, QuestionReviewState } from "./core/models";
import { questionOrderSignature, questionOrderUnits } from "./core/question-order";
import { parseQuestionFile } from "./core/question-parser";
import { QuestionMetadataInput, assertQuestionUnchanged } from "./core/question-writer";
import { MiaDataStore, sharedDataWriteQueue } from "./services/data-store";
import { FollowUpLinks } from "./services/follow-up-links";
import { KeywordOperations, type KeywordNoteEntry } from "./services/keyword-operations";
import { createManagedQuestionEditorSaver } from "./services/managed-question-editor-saver";
import type { MiaHost } from "./services/mia-host";
import { QuestionOperations } from "./services/question-operations";
import { SubjectNotes } from "./services/subject-notes";
import { SubjectOperations } from "./services/subject-operations";
import { exportSubjectPdf, exportSubjectWord, readExportImage } from "./services/subject-word-export";
import { VerifiedPluginStorage, type PluginDataStorage } from "./services/verified-plugin-storage";
import { MemorizationMarkStore, memorizationMarkSaveError } from "./services/memorization-mark-store";
import { MemorizationResumeSlots } from "./services/memorization-resume-slots";
import { PORTABLE_MARKS_PATH, PORTABLE_MEMORIZATION_RESUME_PATH, PORTABLE_RESUME_PATH, PORTABLE_SYNC_INCOMPLETE_WARNING, type PortableStudyStorage, portableSyncPartiallyArrived, preparePortableStudyStorage, selectPortableStudyStorage } from "./services/portable-study-storage";
import { QuestionIndex } from "./services/question-index";
import { QuestionMetadataModal } from "./ui/metadata-modal";
import { MiaSettingTab } from "./ui/settings-tab";
import { syncPhoneChrome } from "./ui/phone-chrome";
import { MIA_VIEW_TYPE, MiaStudyView } from "./ui/study-view";

import { NightModeController } from "./ui/night-mode";
import type { NightPreference } from "./services/study-ui-store";
import { KeywordMeaningModal } from "./ui/keyword-modal";
import { FollowUpModal } from "./ui/follow-up-modal";
import { QuestionOrderModal } from "./ui/question-order-modal";
import { QuestionDetailModal } from "./ui/question-detail-modal";
import { dialogKey, ModalOpenGuard } from "./ui/modal-open-guard";
import type { QuestionDetailSource } from "./ui/question-detail-view";
import { recommendQuestions } from "./core/recommendation-engine";
import {
  ConfirmDeleteModal,
  KeywordEditorModal,
  ManagedQuestionModal,
  SubjectEditorModal,
} from "./ui/manage-modals";

export type { KeywordNoteEntry };

/**
 * Plugin entry point: loading, commands, and wiring modals to the vault
 * services. File-changing work lives in `services/`; the plugin only routes
 * to it, so each operation can be read and tested on its own.
 */
export default class MiaStudyPlugin extends Plugin implements MiaHost {
  store!: MiaDataStore;
  index!: QuestionIndex;
  fsrs!: FsrsService;
  activeInterview: { close(): void } | null = null;
  /** 면접을 시작한 학습 화면. 그 화면이 닫힐 때만 면접을 정리한다. */
  activeInterviewOwner: object | null = null;
  private fsrsKey = "";
  studyUi!: StudyUiStore;
  /** 과목별 암기 저장 칸. 시험(일반복습) 이어하기와 따로 저장해 서로 덮어쓰지 않는다. */
  memorizationResumes?: MemorizationResumeSlots;
  memorizationMarks!: MemorizationMarkStore;
  private legacyMarksPath = "";
  private readonly markListeners = new Set<() => void>();
  private unsubscribeMarkStore?: () => void;
  portableSyncActive = false;
  /** Legacy storage is in use although a portable sync folder has started to arrive. */
  portableSyncIncomplete = false;
  private portableSyncSwitch: Promise<void> | null = null;
  private legacyStudyStorage!: VerifiedPluginStorage;
  private activeStudyStorage!: PluginDataStorage;
  private legacyResumePath = "";
  private legacyMemorizationResumePath = "";
  private portableSyncKey = "";
  private startupDiagnostics: StartupDiagnostics | null = null;
  private loadStartedAt = 0;
  private unloadRequested = false;
  // Services read app/store/index from the plugin on each call, so they work
  // whether those are set by Obsidian before load or assigned later.
  private readonly subjectNotes = new SubjectNotes(this);
  private readonly followUps = new FollowUpLinks(this);
  private readonly keywords = new KeywordOperations(this);
  private readonly subjects = new SubjectOperations(this, this.subjectNotes, this.followUps);
  private readonly questions = new QuestionOperations(this, this.subjectNotes, this.keywords, this.followUps);
  readonly modalOpenGuard = new ModalOpenGuard();
  private nightMode: NightModeController | null = null;

  async onload(): Promise<void> {
    this.loadStartedAt = Date.now();
    this.unloadRequested = false;
    this.startupDiagnostics = new StartupDiagnostics(this.app, this.manifest.version);
    this.startupDiagnostics.record("starting");
    try {
      await this.loadMia();
      if (!this.unloadRequested) this.startupDiagnostics.record("loaded");
    } catch (error) {
      if (this.unloadRequested) return;
      this.startupDiagnostics.record("failed", error);
      throw error;
    }
  }

  private async loadMia(): Promise<void> {
    const recoveryKey = `mia-study:review-recovery:${this.app.vault.getName()}:${this.app.vault.configDir}`;
    const dataDirectory = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.legacyStudyStorage = new VerifiedPluginStorage(this, this.app.vault.adapter, normalizePath(`${dataDirectory}/data.json`));
    this.legacyResumePath = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/ui-state.json`);
    this.legacyMemorizationResumePath = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/memorization-resume.json`);
    this.portableSyncKey = `mia-study:portable-sync:${this.app.vault.getName()}:${this.app.vault.configDir}`;
    const portable = await selectPortableStudyStorage(this.app.vault.adapter, this.app.loadLocalStorage(this.portableSyncKey) === true);
    if (this.unloadRequested) return;
    this.activeStudyStorage = portable ?? this.legacyStudyStorage;
    this.portableSyncActive = portable !== null;
    if (portable) this.app.saveLocalStorage(this.portableSyncKey, true);
    else {
      this.portableSyncIncomplete = await portableSyncPartiallyArrived(this.app.vault.adapter);
      if (this.unloadRequested) return;
      if (this.portableSyncIncomplete) new Notice(`Major Study: ${PORTABLE_SYNC_INCOMPLETE_WARNING}`, 60000);
    }
    const storage: PluginDataStorage = {
      loadData: () => this.activeStudyStorage.loadData(),
      saveData: data => this.activeStudyStorage.saveData(data),
    };
    this.store = new MiaDataStore(storage, {
      readPending: () => this.app.loadLocalStorage(`${recoveryKey}:pending`),
      writePending: data => this.app.saveLocalStorage(`${recoveryKey}:pending`, data),
      read: () => this.app.loadLocalStorage(recoveryKey),
      write: (data) => this.app.saveLocalStorage(recoveryKey, data),
      onWarning: (message) => { new Notice(`Major Study: ${message}`, 12000); },
    }, sharedDataWriteQueue(this.app));
    await this.store.load();
    if (this.unloadRequested) return;
    this.studyUi = portable
      ? new StudyUiStore(this.app, PORTABLE_RESUME_PATH, { localStatePath: this.legacyResumePath, adapter: portable.resumeAdapter })
      : new StudyUiStore(this.app, this.legacyResumePath);
    this.memorizationResumes = this.createMemorizationResumes(portable);
    // 저장된 야간 모드는 학습 화면을 열지 않아도 시작할 때 바로 적용한다.
    this.nightMode = new NightModeController(typeof document === "undefined" ? null : document.body, () => this.studyUi.night);
    this.nightMode.apply();
    // 데스크톱에서 떼어 낸 별도 창에도 같은 야간 상태를 붙인다.
    const workspace = this.app.workspace;
    if (typeof workspace.on === "function") {
      // 별도 창에 들어올 때도 다른 기기의 표시를 다시 읽는다. 창을 닫으면 리스너를 뗀다.
      const popoutFocus = new Map<Window, () => void>();
      this.registerEvent(workspace.on("window-open", (win, popout) => {
        this.nightMode?.attach(win.doc.body);
        if (popout && typeof popout.addEventListener === "function" && !popoutFocus.has(popout)) {
          const reload = () => void this.reloadMemorizationMarks();
          popout.addEventListener("focus", reload);
          popoutFocus.set(popout, reload);
        }
      }));
      this.registerEvent(workspace.on("window-close", (win, popout) => {
        this.nightMode?.detach(win.doc.body);
        const reload = popout && popoutFocus.get(popout);
        if (reload) { popout.removeEventListener("focus", reload); popoutFocus.delete(popout); }
      }));
      this.register(() => {
        for (const [popout, reload] of popoutFocus) popout.removeEventListener("focus", reload);
        popoutFocus.clear();
      });
    }
    try { await this.studyUi.load(); }
    catch (error) { new Notice(`이어하기 정보 불러오기 실패: ${errorMessage(error)}`); }
    try { await this.memorizationResumes.load([]); }
    catch (error) { new Notice(`저장된 암기 위치 불러오기 실패: ${errorMessage(error)}`); }
    if (this.unloadRequested) return;
    this.legacyMarksPath = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/marks.json`);
    this.selectMarkStore(portable);
    await this.reloadMemorizationMarks();
    if (this.unloadRequested) return;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function" && typeof this.registerDomEvent === "function") {
      this.registerDomEvent(window, "focus", () => void this.reloadMemorizationMarks());
    }
    for (const warning of this.store.loadWarnings) new Notice(`Major Study: ${warning}`);
    this.refreshFsrs();
    this.register(this.store.subscribe(() => this.refreshFsrs()));
    this.index = new QuestionIndex(this.app, () => this.store.settings.sourceRoots, () => this.managedRoot, () => [this.store.settings.keywordFolder]);

    this.registerView(MIA_VIEW_TYPE, (leaf) => new MiaStudyView(leaf, this));
    this.watchPhoneNavbar();
    this.addRibbonIcon("brain-circuit", "Major Study 열기", () => reportUiFailure(this.activateView()));
    this.addCommand({ id: "open-mia-study", name: "Major Study 열기", callback: () => reportUiFailure(this.activateView()) });
    this.addCommand({ id: "show-startup-status", name: "시작 상태 확인", callback: () => {
      new Notice(this.startupDiagnostics?.summary() ?? "시작 기록이 없습니다.", 12000);
    } });
    this.addCommand({ id: "toggle-night-mode", name: "적색 야간 모드 전환", callback: () => { this.updateNightMode({ nightMode: !this.studyUi.night.nightMode }); } });
    this.addCommand({ id: "export-subject-word", name: "과목 질문 답변 Word·PDF로 출력", callback: () => this.openSubjectExport() });
    this.addCommand({ id: "export-share-pack", name: "문제은행 공유본 만들기", callback: () => this.openShareExport() });
    this.addCommand({ id: "import-share-pack", name: "문제은행 공유본 가져오기", callback: () => this.openShareImport() });
    this.addCommand({ id: "add-managed-subject", name: "GUI로 과목 추가", callback: () => this.openSubjectEditor() });
    this.addCommand({ id: "add-managed-question", name: "GUI로 질문 추가", callback: () => openEditorWithNotice("질문 추가", () => this.openManagedQuestionEditor()) });
    this.addCommand({ id: "add-managed-keyword", name: "GUI로 키워드 추가", callback: () => this.openKeywordEditor() });
    this.addCommand({
      id: "sync-managed-subject-notes",
      name: "과목 노트 다시 동기화",
      callback: () => void this.syncAllSubjectNotes(true),
    });
    this.addCommand({
      id: "register-question-at-cursor",
      name: "커서의 문제를 MIA에 등록/편집",
      editorCheckCallback: (checking, editor, view) => {
        if (!view.file) return false;
        const question = this.questionAtLine(view.file.path, editor.getCursor().line);
        if (!question) return false;
        if (!checking) this.editMetadata(question);
        return true;
      },
    });
    this.addCommand({
      id: "study-question-at-cursor",
      name: "커서의 문제만 학습",
      editorCheckCallback: (checking, editor, view) => {
        if (!view.file) return false;
        const question = this.questionAtLine(view.file.path, editor.getCursor().line);
        if (!question?.id) return false;
        if (!checking) reportUiFailure(this.activateView([question.id]));
        return true;
      },
    });
    this.addSettingTab(new MiaSettingTab(this.app, this));
    this.app.workspace.onLayoutReady(() => {
      void (async () => {
        if (this.unloadRequested) return;
        const indexStartedAt = Date.now();
        await this.index.start();
        if (this.unloadRequested) return;
        const indexReadyAt = Date.now();
        this.startupDiagnostics?.recordIndexReady(indexReadyAt - indexStartedAt, this.index.lastRebuildFileCount, indexReadyAt - this.loadStartedAt);
        await this.syncAllSubjectNotes(false);
        this.startupDiagnostics?.recordSubjectSync(Date.now() - indexReadyAt);
      })().catch((error) => {
        new Notice(`Major Study 초기 동기화 실패: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
  }

  async synchronizeStudyData(): Promise<void> {
    const roots = JSON.stringify(this.store.settings.sourceRoots);
    const keywordFolder = this.store.settings.keywordFolder;
    await this.store.synchronize();
    if (this.unloadRequested) return;
    if (roots !== JSON.stringify(this.store.settings.sourceRoots) || keywordFolder !== this.store.settings.keywordFolder) {
      await this.index.rebuild();
    }
  }

  async onExternalSettingsChange(): Promise<void> {
    if (this.unloadRequested || !this.store) return;
    try { await this.synchronizeStudyData(); }
    catch (error) { new Notice(`기기 간 복습 기록 확인 실패: ${errorMessage(error)}`); }
    // .obsidian 안의 marks.json은 보관함 이벤트가 없으므로 여기서 다시 읽는다.
    await this.reloadMemorizationMarks();
  }

  /** 야간 모드 저장 → body 클래스 → 열린 MIA 화면 순서로 같은 상태를 맞춘다. */
  updateNightMode(patch: Partial<NightPreference>): NightPreference {
    let next: NightPreference;
    try { next = this.studyUi.updateNight(patch); }
    catch (error) {
      // 기기 저장소가 가득 찼거나 막힌 경우: 바꾸지 않고 알린다.
      new Notice(`야간 모드 설정 저장 실패: ${errorMessage(error)}`);
      return this.studyUi.night;
    }
    this.nightMode?.apply();
    for (const leaf of this.app.workspace.getLeavesOfType(MIA_VIEW_TYPE)) {
      if (leaf.view instanceof MiaStudyView) leaf.view.refreshNight();
    }
    return next;
  }

  /**
   * 휴대폰 본문에서 Major Study가 앞에 있는 동안 Obsidian 하단 막대를 숨긴다(styles.css 8절).
   * 막대의 ≡ 메뉴는 오늘 화면 머리줄 버튼으로 대신한다.
   * 앱은 화면을 누를 때마다 숨김을 풀고 사이드바를 여닫을 때도 바꾸므로, 두 요소의 클래스가 바뀔 때마다 다시 맞춘다.
   */
  private watchPhoneNavbar(): void {
    const workspace = this.app.workspace;
    if (!Platform.isPhone || typeof document === "undefined" || typeof workspace.on !== "function") return;
    // 시작할 때 복원된 탭은 아직 불러오지 않은(지연) 뷰라 getActiveViewOfType으로는 못 찾는다.
    // 본문에서 마지막으로 쓴 탭의 뷰 종류로 판단하고, 뷰가 열리고 닫힐 때도 다시 맞춘다(syncPhoneNavbar).
    const sync = () => this.syncPhoneNavbar();
    this.registerEvent(workspace.on("active-leaf-change", sync));
    this.registerEvent(workspace.on("layout-change", sync));
    workspace.onLayoutReady(sync);
    const observer = new MutationObserver(sync);
    for (const element of [document.body, workspace.containerEl]) observer.observe(element, { attributes: true, attributeFilter: ["class"] });
    this.register(() => {
      observer.disconnect();
      syncPhoneChrome(document.body, false, false);
    });
  }

  syncPhoneNavbar(): void {
    // 꺼진 뒤 늦게 도착한 onLayoutReady 등이 클래스를 다시 붙여 막대가 계속 숨는 일을 막는다.
    if (this.unloadRequested || !Platform.isPhone || typeof document === "undefined") return;
    const workspace = this.app.workspace;
    const leaf = typeof workspace.getMostRecentLeaf === "function" ? workspace.getMostRecentLeaf(workspace.rootSplit) : null;
    const sidebarOpen = [workspace.leftSplit, workspace.rightSplit].some((split) => split?.collapsed === false);
    syncPhoneChrome(document.body, leaf?.view?.getViewType() === MIA_VIEW_TYPE, sidebarOpen);
  }

  onunload(): void {
    this.unloadRequested = true;
    this.unsubscribeMarkStore?.();
    this.markListeners.clear();
    this.activeInterview?.close();
    this.activeInterview = null;
    this.activeInterviewOwner = null;
    this.nightMode?.destroy();
    this.nightMode = null;
    this.startupDiagnostics?.record("unloaded");
    this.index?.stop();
  }

  private selectMarkStore(portable: PortableStudyStorage | null): void {
    this.unsubscribeMarkStore?.();
    this.memorizationMarks = new MemorizationMarkStore(this.app,
      portable ? PORTABLE_MARKS_PATH : this.legacyMarksPath,
      portable?.marksAdapter ?? this.app.vault.adapter,
      { localKey: this.legacyMarksPath });
    this.unsubscribeMarkStore = this.memorizationMarks.subscribe(() => this.notifyMarkListeners());
    if (portable && typeof this.app.vault.on === "function") {
      const reload = (file: { path: string }) => {
        if (file.path === PORTABLE_MARKS_PATH) void this.reloadMemorizationMarks();
      };
      this.registerEvent(this.app.vault.on("modify", reload));
      this.registerEvent(this.app.vault.on("create", reload));
    }
  }

  private notifyMarkListeners(): void {
    for (const listener of this.markListeners) listener();
  }

  subscribeMemorizationMarks(listener: () => void): () => void {
    this.markListeners.add(listener);
    return () => { this.markListeners.delete(listener); };
  }

  /** 다른 기기에서 온 암기 표시를 다시 읽는다. 실패해도 화면 흐름은 막지 않는다. */
  async reloadMemorizationMarks(): Promise<void> {
    if (!this.memorizationMarks) return;
    try { await this.memorizationMarks.load(); }
    catch (error) { console.error("암기 표시를 불러오지 못했습니다.", error); }
  }

  enablePortableSync(): Promise<void> {
    if (this.portableSyncActive) return Promise.resolve();
    // 두 번 눌러도 전환은 한 번만 한다.
    this.portableSyncSwitch ??= this.switchToPortableSync().finally(() => { this.portableSyncSwitch = null; });
    return this.portableSyncSwitch;
  }

  private async switchToPortableSync(): Promise<void> {
    await this.store.synchronize();
    await this.studyUi.load();
    const resume = this.studyUi.sharedSnapshot;
    const previousMarks = this.memorizationMarks;
    // 기존 표시 파일을 읽지 못했거나 손상됐으면 전환하지 않는다(일부 표시만 옮겨지는 일을 막는다).
    await previousMarks.load();
    if (previousMarks.isDamaged) throw new Error("암기 표시 파일(marks.json)이 손상되어 공유 폴더로 옮기지 못했습니다. 파일을 확인한 뒤 다시 시도하세요.");
    let portable: PortableStudyStorage | null = null;
    // 저장 대기열 안에서 준비하고 저장소를 바꾼다. 기존 폴더에서 읽은 저장이 전환 뒤 공유 폴더에
    // 쓰여 다른 기기 기록을 덮는 일이 없게 한다. 공유 폴더 표시 파일이 생기면 다음 시작부터 이 폴더를
    // 쓰므로, 바꾼 즉시 상태도 함께 맞춘다.
    await this.store.exclusive(async () => {
      const copiedMarks = previousMarks.snapshot;
      await preparePortableStudyStorage(this.app.vault.adapter, this.legacyStudyStorage, resume, copiedMarks);
      portable = await selectPortableStudyStorage(this.app.vault.adapter, true);
      if (!portable) throw new Error("공유 폴더를 확인하지 못했습니다.");
      this.activeStudyStorage = portable;
      this.app.saveLocalStorage(this.portableSyncKey, true);
      this.portableSyncActive = true;
      this.portableSyncIncomplete = false;
      await previousMarks.whenIdle();
      this.selectMarkStore(portable);
      await this.reloadMemorizationMarks();
      if (previousMarks.snapshot !== copiedMarks) {
        await this.memorizationMarks.flush().catch(error => new Notice(memorizationMarkSaveError(error)));
      }
      this.notifyMarkListeners();
    });
    await this.store.synchronize();
    const selected = portable as PortableStudyStorage | null;
    if (!selected) return;
    this.studyUi = new StudyUiStore(this.app, PORTABLE_RESUME_PATH, { localStatePath: this.legacyResumePath, adapter: selected.resumeAdapter });
    await this.studyUi.load();
    // 기기 로컬 기록(localStatePath)을 같이 쓰므로, 이 기기에 남은 암기 위치는 공유 폴더 칸에도 그대로 이어진다.
    this.memorizationResumes = this.createMemorizationResumes(selected);
    try { await this.memorizationResumes.load([]); }
    catch (error) { new Notice(`저장된 암기 위치 불러오기 실패: ${errorMessage(error)}`); }
  }

  /** 과목 칸 파일 이름: 여러 과목 칸은 memorization-resume, 과목 칸은 memorization-resume-<과목 해시>. */
  private createMemorizationResumes(portable: PortableStudyStorage | null): MemorizationResumeSlots {
    const withId = (path: string, id: string) => id ? path.replace(/(\.[^./]+)$/, `-${id}$1`) : path;
    return new MemorizationResumeSlots(id => {
      const local = withId(this.legacyMemorizationResumePath, id);
      return portable
        ? new StudyUiStore(this.app, withId(PORTABLE_MEMORIZATION_RESUME_PATH, id), { localStatePath: local, adapter: portable.resumeAdapter })
        : new StudyUiStore(this.app, local);
    });
  }

  /** Rebuilds the scheduler only when a setting it actually uses has changed. */
  private refreshFsrs(): void {
    const { targetRetention, maximumIntervalDays, gradeIntervalsMinutes, studyManagement } = this.store.settings;
    const key = JSON.stringify([targetRetention, maximumIntervalDays, gradeIntervalsMinutes, studyManagement]);
    if (this.fsrs && key === this.fsrsKey) return;
    this.fsrsKey = key;
    this.fsrs = new FsrsService(this.store.settings);
  }

  async updateSettings(patch: Partial<MiaSettings>, expectedBase?: MiaSettings): Promise<void> {
    await this.store.updateSettings(patch, expectedBase);
    this.refreshFsrs();
    // Scheduling options do not change indexed questions. A scan failure after a
    // successful write must not report that these settings failed to save.
    if (patch.sourceRoots !== undefined || patch.keywordFolder !== undefined) await this.index.rebuild();
  }

  async activateView(questionIds?: string[]): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(MIA_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: MIA_VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (view instanceof MiaStudyView) {
      if (questionIds) view.startReview(questionIds);
      else view.showDashboard();
    }
  }

  editMetadata(question: QuestionRecord): void {
    if (!question.questionMarkdown.trim() || !question.answerMarkdown.trim()) {
      new Notice("질문과 풀이가 모두 있어야 MIA에 등록할 수 있습니다. 원문을 먼저 확인하세요.");
      reportUiFailure(this.openQuestion(question));
      return;
    }
    this.modalOpenGuard.open(dialogKey("question-metadata", question.id ?? `${question.filePath}:${question.location.headingLine}`), () => new QuestionMetadataModal(
      this.app,
      question,
      this.store.settings.keywordFolder,
      (metadata) => this.writeMetadata(question, metadata),
      (id) => this.index.questionById(id),
      this.index.registered,
      this.keywordNotesForSuggestions(),
    ));
  }

  showKeywordMeaning(target: string, label: string, sourcePath: string): void {
    this.modalOpenGuard.open(dialogKey("keyword-meaning", target), () => new KeywordMeaningModal(this.app, target, label, sourcePath, this.store.settings.keywordFolder));
  }

  get managedRoot(): string {
    return this.store.settings.sourceRoots[0] ?? "MIA";
  }

  listSubjects(): string[] {
    return this.subjects.list();
  }

  /** 자동완성 후보용. 목록을 읽지 못해도 질문 편집 창은 열려야 하므로 빈 목록으로 대신한다. */
  private keywordNotesForSuggestions(): KeywordNoteEntry[] {
    try { return this.listKeywordNotes(); } catch { return []; }
  }

  listKeywordNotes(): KeywordNoteEntry[] {
    return this.keywords.list();
  }

  openSubjectExport(): void {
    this.modalOpenGuard.open(dialogKey("subject-export"), () => {
      const counts = new Map(this.listSubjects().map((name) => [name, { name, count: 0, weakCount: 0 }]));
      const now = new Date();
      for (const question of this.index.registered) {
        const subject = counts.get(question.subject) ?? { name: question.subject, count: 0, weakCount: 0 };
        subject.count++;
        if (isWeakForExport(this.store.reviews[question.id], this.fsrs, now, this.fsrs.targetRetention)) subject.weakCount++;
        counts.set(subject.name, subject);
      }
      const subjects = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, "ko"));
      return new SubjectExportModal(this.app, subjects, (subject, options, format) => this.exportSubject(subject, options, format), this.studyUi,
        Platform.isDesktopApp ? "다운로드 폴더" : "보관함의 MIA 출력 폴더", Platform.isDesktopApp ? ["docx", "pdf"] : ["docx"]);
    });
  }

  /** 고른 과목을 공유본 ZIP으로 묶는다. 복습 기록은 넣지 않는다. */
  openShareExport(): void {
    this.modalOpenGuard.open(dialogKey("share-export"), () => new ShareExportModal(this.app, shareSubjects(this),
      (subjects) => exportSharePack(this, subjects), Platform.isDesktopApp ? "다운로드 폴더" : "보관함의 MIA 출력 폴더"));
  }

  /** 받은 공유본 ZIP을 원래 경로 그대로 넣고 폴더 설정과 과목 노트를 맞춘다. */
  openShareImport(): void {
    this.modalOpenGuard.open(dialogKey("share-import"), () => {
      let prepared: PreparedShareImport | null = null;
      return new ShareImportModal(this.app, {
        read: async (data) => { prepared = await readSharePack(this, data); return prepared.plan; },
        apply: async (options) => {
          if (!prepared) throw new Error("공유본을 먼저 골라 주세요.");
          const result = await applySharePack(this, prepared, options, (patch) => this.updateSettings(patch));
          await this.syncAllSubjectNotes(false);
          return result;
        },
      });
    });
  }

  openSubjectEditor(current: string | null = null): void {
    this.modalOpenGuard.open(dialogKey("subject-editor", current ?? "new"), () => new SubjectEditorModal(this.app, current, async (name) => {
      if (current) await this.renameSubject(current, name);
      else await this.createSubject(name);
    }));
  }

  confirmDeleteSubject(subject: string): void {
    const folderPath = normalizePath(`${this.managedRoot}/${subject}`);
    const count = this.index.registered.filter((question) => question.filePath.startsWith(`${folderPath}/`)).length;
    this.modalOpenGuard.open(dialogKey("subject-delete", subject), () => new ConfirmDeleteModal(
      this.app,
      `${subject} 과목 삭제`,
      `${subject} 폴더와 질문 ${count}개를 Obsidian 휴지통으로 이동합니다. 해당 질문의 FSRS 복습 기록도 삭제됩니다.`,
      "과목 삭제",
      () => this.deleteSubject(subject),
    ));
  }

  async openManagedQuestionEditor(question: QuestionRecord | null = null, onClosed?: () => void, onSaved?: () => void, isActive?: () => boolean, onDeleted?: () => void): Promise<void> {
    const target = question ? question.id ?? `${question.filePath}:${question.location.headingLine}` : "new";
    await this.modalOpenGuard.openAsync(dialogKey("managed-question-editor", target), async () => {
      if (question) {
        const current = question.id ? this.index.questionById(question.id) : undefined;
        if (!current) throw new Error("원본 문제를 찾을 수 없습니다. 삭제 또는 ID 충돌 여부를 확인하세요.");
        question = current;
      }
      const subjects = [...new Set([...(question ? [question.subject] : []), ...this.listSubjects()])];
      const meanings = question ? await this.loadKeywordMeanings(question) : new Map<string, string>();
      if (isActive && !isActive()) return null;
      let onEditConnections: (() => void) | undefined;
      let onDelete: (() => void) | undefined;
      if (question) {
        const current = question.id ? this.index.questionById(question.id) : undefined;
        if (!current) throw new Error("원본 문제를 찾을 수 없습니다. 삭제 또는 ID 충돌 여부를 확인하세요.");
        assertQuestionUnchanged(question, current);
        onEditConnections = () => {
          // 학습 화면의 복귀 처리가 포커스를 돌려준 뒤 연결 편집 창을 연다.
          queueMicrotask(() => { void openEditorWithNotice("문제 연결", () => this.openFollowUpEditor(current)); });
        };
        const deletable = current.id ? { ...current, id: current.id } : null;
        if (deletable) {
          // 편집 창이 닫히고 학습 화면이 포커스를 되찾은 뒤 삭제 확인 창을 연다.
          onDelete = () => { queueMicrotask(() => this.confirmDeleteQuestion(deletable, onDeleted)); };
        }
      }
      const saver = createManagedQuestionEditorSaver(question, {
        update: (q, d, p) => this.updateManagedQuestion(q, d, p),
        create: (d, p) => this.createManagedQuestion(d, p),
        containsQuestion: (q) => this.subjectNotes.containsQuestion(q),
        getFile: (path) => {
          const file = this.app.vault.getAbstractFileByPath(path);
          return file instanceof TFile ? file : null;
        },
        refreshFile: (file) => this.index.refreshFile(file),
        syncSubjectNote: async (subject) => this.syncSubjectNote(subject, await this.subjectQuestions(subject)),
      });
      return new ManagedQuestionModal(
        this.app,
        subjects,
        this.store.settings.keywordFolder,
        question,
        meanings,
        async (draft) => {
          await saver.save(draft);
          onSaved?.();
        },
        this.index.registered,
        onClosed,
        (keyword, subject) => this.keywords.loadReferenceMeaning(
          keyword.target, saver.editorPath ?? `${this.managedRoot}/${subject}/문제은행.md`, keyword.label,
        ),
        onEditConnections,
        this.keywordNotesForSuggestions(),
        onDelete,
      );
    });
  }

  openKeywordEditor(entry: KeywordNoteEntry | null = null): void {
    if (entry) entry = this.keywords.withExistingNote(entry);
    const target = entry?.filePath ?? entry?.target;
    void this.modalOpenGuard.openAsync(dialogKey("keyword-editor", target), async () => {
      const meaning = entry?.filePath ? await this.readKeywordNote(entry.filePath) : "";
      return new KeywordEditorModal(this.app, entry ? { name: entry.name, meaning } : null, (name, value) =>
        this.saveKeyword(entry, name, value),
      );
    }).catch((error) => new Notice(`키워드 열기 실패: ${error instanceof Error ? error.message : String(error)}`));
  }

  confirmDeleteKeyword(entry: KeywordNoteEntry): void {
    entry = this.keywords.withExistingNote(entry);
    const targets = [entry.target];
    const linked = this.keywords.questionsUsing(targets, entry.filePath ? targets : []);
    this.modalOpenGuard.open(dialogKey("keyword-delete", entry.filePath ?? entry.target), () => new ConfirmDeleteModal(
      this.app,
      `${entry.name} 키워드 삭제`,
      entry.filePath
        ? `키워드 노트를 휴지통으로 이동하고 연결된 질문 ${linked.length}개의 핵심·보조 키워드 목록에서도 제거합니다.`
        : `키워드 노트가 없습니다. 연결된 질문 ${linked.length}개의 핵심·보조 키워드 목록에서 제거합니다.`,
      "키워드 삭제",
      () => this.deleteKeyword(entry),
    ));
  }

  confirmDeleteQuestion(question: QuestionRecord & { id: string }, onDeleted?: () => void): void {
    const hasSubjectNote = this.subjectNotes.containsQuestion(question)
      && this.app.vault.getAbstractFileByPath(this.subjectNotes.path(question.subject)) instanceof TFile;
    const location = hasSubjectNote ? `원문과 ${question.subject} 노트` : "원문";
    this.modalOpenGuard.open(dialogKey("question-delete", question.id), () => new ConfirmDeleteModal(
      this.app,
      "질문 삭제",
      `“${question.heading}”을 ${location}에서 삭제하고 FSRS 복습 기록도 제거합니다.`,
      "질문 삭제",
      async () => {
        await this.deleteManagedQuestion(question);
        onDeleted?.();
      },
    ));
  }

  async openQuestion(question: QuestionRecord): Promise<void> {
    await this.openLocation(question.filePath, question.location.headingLine);
  }

  async openLocation(filePath: string, line: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) {
      new Notice("원문 파일을 찾지 못했습니다.");
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    const view = leaf.view;
    if (view instanceof MarkdownView) {
      view.editor.setCursor({ line, ch: 0 });
      view.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
      view.editor.focus();
    }
  }

  openFollowUpEditor(question: QuestionRecord & { id: string }): void {
    const opened = this.index.registered.map(item => structuredClone(item));
    const current = opened.find(item => item.id === question.id);
    if (!current) throw new Error("연결을 편집할 질문을 찾지 못했습니다.");
    const expected = new Map(opened.map(item => [item.id, item]));
    this.modalOpenGuard.open(dialogKey("question-connections", question.id), () => new FollowUpModal(this.app, current, opened, async (ids, bidirectional) => {
      const atLimit: string[] = [];
      const changes = planFollowUpChanges(current, ids, opened, bidirectional, question => atLimit.push(question.heading));
      await this.index.rebuild();
      await this.applyFollowUpChanges(changes, expected);
      new Notice(`${changes.size}개 질문의 연결을 갱신했습니다.`);
      if (atLimit.length === 1) {
        new Notice(`${atLimit[0]} 문제는 꼬리질문이 이미 ${MAX_FOLLOW_UPS}개라 반대 방향 연결을 추가하지 못했습니다.`);
      } else if (atLimit.length > 1) {
        new Notice(`${atLimit.length}개 문제는 꼬리질문이 이미 ${MAX_FOLLOW_UPS}개라 반대 방향 연결을 추가하지 못했습니다.`);
      }
    }));
  }

  /** 같은 문제은행 파일 안에서 카드 순서를 옮기는 창. 순서와 번호는 지금 원문에서 새로 읽는다. */
  async openQuestionOrder(question: QuestionRecord & { id: string }): Promise<void> {
    await this.modalOpenGuard.openAsync(dialogKey("question-order", question.id), async () => {
      const file = this.app.vault.getAbstractFileByPath(question.filePath);
      if (!(file instanceof TFile)) throw new Error("문제 파일을 찾지 못했습니다.");
      const records = parseQuestionFile(file.path, await this.app.vault.read(file)).questions;
      const target = records.find(({ id }) => id === question.id);
      if (!target) throw new Error("옮길 문제를 원문에서 찾지 못했습니다.");
      const { units, index } = questionOrderUnits(records, target);
      if (units.length < 2) throw new Error("자리를 바꿀 다른 카드가 없습니다.");
      return new QuestionOrderModal(this.app, units, index, async (toIndex) => {
        new Notice(await this.questions.reorder(question, toIndex, questionOrderSignature(records)));
      });
    });
  }

  openQuestionPreview(question: QuestionRecord & { id: string }, restore: () => void, compareWith?: QuestionRecord & { id?: string }): void {
    const current = this.index.questionById(question.id) ?? question;
    this.modalOpenGuard.open(dialogKey("question-preview", question.id), () => new QuestionPreviewModal(
      this.app, current, () => reportUiFailure(this.openQuestionDetail(current)), restore, this.studyUi.appearance,
      this.studyUi.features.compareView ? compareWith : undefined,
    ));
  }

  /** Resolves a question's detail (status, keyword meanings, related questions) and its actions. */
  async questionDetailSource(question: QuestionRecord & { id: string }): Promise<QuestionDetailSource> {
    const current = this.index.questionById(question.id) ?? question;
    const meanings = await this.loadKeywordMeanings(current);
    const recommendations = recommendQuestions(current, this.index.registered, this.store.reviews, this.fsrs);
    const review = this.store.getReview(current.id);
    return {
      question: current,
      review,
      recommendations,
      meanings,
      actions: {
        study: () => { reportUiFailure(this.activateView([current.id])); },
        edit: () => openEditorWithNotice("문제 편집", () => this.openManagedQuestionEditor(current)),
        connections: () => openEditorWithNotice("문제 연결", () => this.openFollowUpEditor(current)),
        reorder: () => openEditorWithNotice("순서 이동", () => this.openQuestionOrder(current)),
        remove: () => this.confirmDeleteQuestion(current),
        showKeyword: (target, label) => this.showKeywordMeaning(target, label, current.filePath),
        rate: (grade) => this.rateQuestionDirectly(current.id, grade, review),
        resetReview: () => this.store.removeReview(current.id, { state: review }),
        ...(this.memorizationMarks && {
          isMarked: () => this.memorizationMarks.isMarked(current.id),
          toggleMark: async () => {
            const marks = this.memorizationMarks;
            try { await marks.setMarked(current.id, !marks.isMarked(current.id)); }
            catch (error) { new Notice(memorizationMarkSaveError(error)); }
          },
          subscribeMark: listener => this.subscribeMemorizationMarks(listener),
        }),
      },
    };
  }

  async openQuestionDetail(question: QuestionRecord & { id: string }): Promise<void> {
    await this.modalOpenGuard.openAsync(dialogKey("question-detail", question.id), async () => {
      const { question: current, review, recommendations, meanings, actions } = await this.questionDetailSource(question);
      return new QuestionDetailModal(this.app, current, review, recommendations, meanings, actions, this.modalOpenGuard,
        (target) => { this.openQuestionDetail(target).catch((error: unknown) => new Notice(`관련 질문을 열지 못했습니다: ${errorMessage(error)}`)); });
    });
  }

  private questionAtLine(path: string, line: number): QuestionRecord | undefined {
    return this.index.questionsInFile(path).find((question) =>
      line >= question.location.headingLine && line < question.location.answerEndLine,
    );
  }

  private async rateQuestionDirectly(id: string, grade: StudyGrade, baseline: QuestionReviewState | undefined): Promise<void> {
    await this.store.setReview(id, this.fsrs.rate(baseline, grade, new Date(), id), { state: baseline });
  }

  private async syncAllSubjectNotes(notify: boolean): Promise<void> {
    if (this.unloadRequested) return;
    let count = 0;
    const failures: string[] = [];
    for (const subject of this.listSubjects()) {
      if (this.unloadRequested) return;
      try {
        // 시작할 때는 방금 색인이 읽은 결과를 재사용한다(노트마다 디스크를 한 번 더 읽지 않음).
        // 직접 실행한 "과목 노트 다시 동기화"는 확실하게 파일을 다시 읽는다.
        const questions = notify
          ? await this.subjectQuestions(subject)
          : await this.subjectNotes.questions(subject, new Map(), (path) => this.index.freshQuestionsInFile(path, subject));
        if (this.unloadRequested) return;
        await this.syncSubjectNote(subject, questions);
        count += 1;
      } catch (error) {
        failures.push(`${subject}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (this.unloadRequested) return;
    if (failures.length) new Notice(`과목 노트 ${failures.length}개 동기화 실패: ${failures.join(" / ")}`);
    if (notify) new Notice(`과목 노트 ${count}개를 문제은행과 다시 동기화했습니다.`);
  }

  // Routes to the vault services. Kept as plugin methods so modal callbacks
  // and the file-safety regression tests address one stable surface.
  private exportSubject(subject: string, options = parseSubjectExportOptions(undefined), format: SubjectExportFormat = "docx"): Promise<ExportReceipt> {
    return format === "pdf" ? exportSubjectPdf(this, subject, options) : exportSubjectWord(this, subject, options);
  }
  private readExportImage(target: string, source: string): Promise<ExportImage | null> { return readExportImage(this.app, target, source); }
  private async writeMetadata(question: QuestionRecord, metadata: QuestionMetadataInput): Promise<void> {
    const message = await this.questions.writeMetadata(question, metadata);
    if (message) new Notice(message);
  }
  private async createSubject(value: string): Promise<void> {
    const message = await this.subjects.create(value);
    if (message) new Notice(message);
  }
  private async renameSubject(current: string, value: string): Promise<void> {
    const message = await this.subjects.rename(current, value);
    if (message) new Notice(message);
  }
  private async deleteSubject(subject: string): Promise<void> {
    const message = await this.subjects.delete(subject);
    if (message) new Notice(message);
  }
  private async createManagedQuestion(draft: ManagedQuestionDraft, onPersisted?: (question: QuestionRecord) => void): Promise<void> {
    const message = await this.questions.create(draft, onPersisted);
    if (message) new Notice(message);
  }
  private async updateManagedQuestion(question: QuestionRecord, draft: ManagedQuestionDraft, onPersisted?: (question: QuestionRecord) => void): Promise<void> {
    const message = await this.questions.update(question, draft, onPersisted);
    if (message) new Notice(message);
  }
  private moveManagedQuestion(question: QuestionRecord & { id: string }, draft: ManagedQuestionDraft, onPersisted?: (question: QuestionRecord) => void): Promise<void> {
    return this.questions.move(question, draft, onPersisted);
  }
  private async deleteManagedQuestion(question: QuestionRecord & { id: string }): Promise<void> {
    const message = await this.questions.delete(question);
    if (message) new Notice(message);
  }
  private saveKeywordReferenceMeaning(target: string, label: string, meaning: string, sourcePath: string, preserveExistingWhenEmpty = false): Promise<void> {
    return this.keywords.saveReferenceMeaning(target, label, meaning, sourcePath, preserveExistingWhenEmpty);
  }
  private async saveKeywordMeaning(name: string, meaning: string, notify = true): Promise<void> {
    const message = await this.keywords.saveMeaning(name, meaning);
    if (notify && message) new Notice(message);
  }
  private async saveKeyword(current: KeywordNoteEntry | null, value: string, meaning: string): Promise<void> {
    const message = await this.keywords.save(current, value, meaning);
    if (message) new Notice(message);
    // 키워드 노트는 문제 색인 알림이 없어, 연결 문제가 없는 새 키워드는 키워드 탭을 직접 다시 그려야 보인다.
    for (const leaf of this.app.workspace?.getLeavesOfType(MIA_VIEW_TYPE) ?? []) {
      if (leaf.view instanceof MiaStudyView) leaf.view.refreshKeywords();
    }
  }
  private async deleteKeyword(entry: KeywordNoteEntry): Promise<void> {
    const message = await this.keywords.delete(entry);
    if (message) new Notice(message);
  }
  private loadKeywordMeanings(question: QuestionRecord): Promise<Map<string, string>> { return this.keywords.loadMeanings(question); }
  private readKeywordNote(path: string): Promise<string> { return this.keywords.readMeaning(path); }
  private applyFollowUpChanges(
    changes: ReadonlyMap<string, readonly string[]>,
    expected?: ReadonlyMap<string, QuestionRecord & { id: string }>,
  ): Promise<void> {
    return this.followUps.apply(changes, expected);
  }
  private subjectQuestions(subject: string, written?: ReadonlyMap<string, string>): Promise<QuestionRecord[]> { return this.subjectNotes.questions(subject, written); }
  private syncSubjectNote(subject: string, questions: QuestionRecord[]): Promise<void> { return this.subjectNotes.sync(subject, questions); }
}
