import { isLeech, LEECH_LAPSES } from "../core/study-automation";
import { StudyAutoAdvance, studyTimerBlocked } from "./study-auto-advance";
import { formatInterval, summarizeStudySession } from "./study-session-calculations";
import { AnswerClock, MAX_ANSWER_SECONDS } from "../core/answer-time";
import { withoutSourceAttribution } from "../core/source-attribution";
import { StudyManagementModal } from "./study-management-modal";
import { Component, ItemView, MarkdownRenderer, Menu, Notice, Platform, setIcon, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { Rating } from "ts-fsrs";
import type MiaStudyPlugin from "../main";
import { StudyGrade } from "../core/fsrs-service";
import { planLearningQueue } from "../core/learning-queue";
import { KeywordReference, QuestionRecord, QuestionReviewState } from "../core/models";
import { MiaRoute, MiaSessionMode, ReviewCheckpoint, parseMiaNavigationState } from "../core/navigation";
import { orderByQuestionNumber, type ReviewFilter } from "../core/question-query";
import { insertNewMemorizationCards } from "../core/memorization-insert";
import { buildReviewQueue, planSelectedReview, recommendQuestions, type ReviewQueueExclusion, type ReviewQueueOptions } from "../core/recommendation-engine";
import { errorMessage, reportUiFailure } from "./error-message";
import { bindKeyboardViewport, KeyboardViewportBinding } from "./mobile-keyboard";
import { StudyResult, StudyResultModal } from "./study-result-modal";
import { GRADE_LABELS, GRADE_HINTS } from "./study-grades";
import { bindStudyGestures, bindTrackpadBack, StudyGestureBinding } from "./study-gestures";
import { bindAdaptiveLayout } from "./adaptive-layout";
import { bindRatingTapGuard } from "./rating-tap-guard";
import { StudyControlsModal } from "./study-controls-modal";
import { dialogKey } from "./modal-open-guard";
import { StudyAppearanceModal } from "./study-appearance-modal";
import { memorizationMarkSaveError } from "../services/memorization-mark-store";
import type { StudyResume, StudySessionPositions, StudyUiStore } from "../services/study-ui-store";
import { MemorizationChoiceModal } from "./memorization-choice-modal";
import { memorizationSlotKey, type MemorizationSlotKey } from "../services/memorization-resume-slots";
import { renderKeywords } from "./keywords-page";
import { overviewSignature, readOverview, renderDashboard, renderProgress, type OverviewSnapshot } from "./progress-pages";
import { QuestionListState, renderQuestionsPage } from "./question-list-page";
import { renderQuestionHeading } from "./question-row";
import { activeTabIndex, animateProgressFill, bindDetailsReveal, fadeInRouteContent, NavGlideScheduler, routeDirection, staggerRouteItems, studyCardDirection } from "./nav-glide";
import { requestPluginUpdate } from "./plugin-update";
import type { StudyPageContext } from "./study-page-context";
import { openInterviewSetup } from "./interview-setup-modal";
import { keywordCoverage, type KeywordCoverageItem } from "../core/recall-coverage";
import { foundationQuestions } from "../core/question-ladder";
import { StudySessionState, type LastRatedSnapshot } from "../core/study-session-state";

/** 학습 영역 숨은 제목의 id가 여러 창에서 겹치지 않게 하는 번호 */
let studyLayoutLabelSeq = 0;

export const MIA_VIEW_TYPE = "mia-study-view";

/** 첫 색인 중 문구. 노트 수를 알면 몇 개를 읽었는지 함께 보여 준다. */
function loadingText(progress: { done: number; total: number } | undefined): string {
  return progress && progress.total > 0 ? `문제를 불러오는 중입니다… 노트 ${progress.done} / ${progress.total}` : "문제를 불러오는 중입니다…";
}

/** 키보드·화면 읽기 프로그램으로 누르면(detail 0) 마우스 좌표가 없으므로 버튼 아래에 연다. */
function showMenuFor(menu: Menu, event: MouseEvent, button: HTMLElement): void {
  if (event.detail === 0) {
    const { left, bottom } = button.getBoundingClientRect();
    menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument);
  } else {
    menu.showAtMouseEvent(event);
  }
}

interface RibbonMenuItem { title: string; icon: string; hidden?: boolean; callback: (event: MouseEvent | KeyboardEvent) => unknown; }

interface BlockedSelection {
  ids: string[];
  exclusions: ReviewQueueExclusion[];
}


/**
 * The MIA tab. Owns navigation and the study session (queue, ratings, undo,
 * resume, reading position); the read-only pages render from their own modules.
 */
export class MiaStudyView extends ItemView {
  private readonly session = new StudySessionState();
  /** 이 화면이 마지막으로 저장한 이어하기의 시각. 이어하기 파일이 이 값과 다르면 다른 기기가 그 뒤에 저장한 것이다. */
  private lastSavedResumeAt: string | null = null;
  /**
   * 이 화면이 마지막으로 저장하거나 불러온 이어하기의 시각(저장소 기준). 스크롤 같은 자동 저장은 저장소가 아직
   * 이 시각의 이어하기를 들고 있을 때만 한다. 모르면 null이고, 그동안 자동 저장은 하지 않는다.
   */
  private resumeBase: string | null = null;
  /**
   * 지금 암기 세션을 시작하거나 다시 열기 직전의 암기 저장 칸. 「그냥 나가기」가 이 값으로 되돌린다.
   * 암기 전용 칸이 없거나 시험 세션이면 undefined.
   */
  private memorizationBefore: StudyResume | null | undefined = undefined;
  /** 지금 암기 세션이 한 과목의 문제 전체로 시작했으면 그 과목 이름. 그 과목에 새로 생긴 카드를 세션에 끼워 넣는다. */
  private wholeSubject: string | null = null;

  private get queue(): string[] { return this.session.queue; }
  private set queue(value: string[]) { this.session.queue = value; }
  private get queueIndex(): number { return this.session.queueIndex; }
  private set queueIndex(value: number) { this.session.queueIndex = value; }
  private get sessionMode(): MiaSessionMode { return this.session.sessionMode; }
  private set sessionMode(value: MiaSessionMode) { this.session.sessionMode = value; }
  private get focusedReview(): boolean { return this.session.focusedReview; }
  private set focusedReview(value: boolean) { this.session.focusedReview = value; }
  private get sessionSeed(): string[] { return this.session.sessionSeed; }
  private set sessionSeed(value: string[]) { this.session.sessionSeed = value; }
  private get sessionStartedAt(): number { return this.session.sessionStartedAt; }
  private set sessionStartedAt(value: number) { this.session.sessionStartedAt = value; }
  private get sessionBaselines(): Map<number, QuestionReviewState | undefined> { return this.session.sessionBaselines; }
  private get sessionAttempts(): Map<number, { id: string; grade: StudyGrade }> { return this.session.sessionAttempts; }
  private get sessionGrades(): Map<string, StudyGrade> { return this.session.sessionGrades; }
  private set sessionGrades(value: Map<string, StudyGrade>) { this.session.sessionGrades = value; }
  private get sessionSkipped(): Set<string> { return this.session.sessionSkipped; }
  private set sessionSkipped(value: Set<string>) { this.session.sessionSkipped = value; }
  private get sessionSavedStates(): Map<string, QuestionReviewState> { return this.session.sessionSavedStates; }
  private get recallDrafts(): Map<string, string> { return this.session.recallDrafts; }
  private get changedGradedAnswers(): Set<string> { return this.session.changedGradedAnswers; }
  private get editedSessionQuestion(): string | null { return this.session.editedSessionQuestion; }
  private set editedSessionQuestion(value: string | null) { this.session.editedSessionQuestion = value; }
  private get lastRated(): LastRatedSnapshot | null { return this.session.lastRated; }
  private set lastRated(value: LastRatedSnapshot | null) { this.session.lastRated = value; }

  private route: MiaRoute = "dashboard";
  private editingSessionQuestion: string | null = null;
  private sessionEditGeneration = 0;
  private lastStudyCard: { index: number; id: string; ratio: number } | null = null;
  private answerVisible = false;
  private recallDraftOpen = false;
  /** 정답 보기를 막 누른 직후 한 번만 펼침 동작을 보여 준다. */
  private answerRevealPending = false;
  private readonly navGlide = new NavGlideScheduler();
  private answerEnter = false;
  private blockedSelection: BlockedSelection | null = null;
  private get readOnlyBrowse(): boolean { return this.sessionMode === "browse"; }
  /** 마지막으로 알아낸 암기 칸 열쇠. 색인이 아직 문제를 모를 때 대신 쓴다. */
  private memorizationKeyCache: MemorizationSlotKey = null;
  /**
   * 작업 공간 복원이 첫 색인보다 먼저 와서 암기 세션의 과목 칸을 아직 모르는 상태.
   * 색인이 준비되면 그 과목 칸을 읽어 시작 전 상태와 자동 저장 기준을 다시 잡는다.
   */
  private memorizationSlotPending = false;
  private subjectOf = (id: string): string | undefined => this.plugin.index.questionById(id)?.subject;
  /** 암기 세션의 저장 칸 열쇠: 한 과목이면 그 과목, 여러 과목이면 null(여러 과목 칸). */
  private memorizationKey(ids: readonly string[] = this.sessionSeed.length ? this.sessionSeed : this.queue): MemorizationSlotKey {
    if (ids.some(id => this.subjectOf(id) !== undefined)) this.memorizationKeyCache = memorizationSlotKey(ids, this.subjectOf);
    return this.memorizationKeyCache;
  }
  /** 세션 종류별 이어하기 저장소. 암기는 과목별 칸(있으면)에, 시험은 기존 이어하기 칸에 둬 서로 덮어쓰지 않는다. */
  private resumeStoreFor(mode: MiaSessionMode, ids?: readonly string[]): StudyUiStore {
    const slots = this.plugin.memorizationResumes;
    return mode === "browse" && slots ? slots.store(this.memorizationKey(ids)) : this.plugin.studyUi;
  }
  private get resumeStore(): StudyUiStore { return this.resumeStoreFor(this.sessionMode); }
  /** 암기 칸을 쓰는 세션의 시작 직전 상태를 기억한다. */
  private rememberMemorizationBefore(mode: MiaSessionMode, ids?: readonly string[]): void {
    const slots = this.plugin.memorizationResumes;
    this.memorizationSlotPending = false;
    this.memorizationBefore = mode === "browse" && slots ? slots.store(this.memorizationKey(ids)).resume : undefined;
  }
  /** 복원 때 몰랐던 암기 세션의 과목 칸을 색인이 준비된 뒤 읽고, 시작 전 상태·자동 저장 기준을 그 칸으로 맞춘다. */
  private resolvePendingMemorizationSlot(): void {
    const slots = this.plugin.memorizationResumes;
    if (!this.memorizationSlotPending || !slots || !this.plugin.index.isReady) return;
    this.memorizationSlotPending = false;
    if (this.sessionMode !== "browse" || !this.queue.some(id => this.subjectOf(id) !== undefined)) return;
    const store = this.resumeStore;
    const queue = [...this.queue];
    void store.load().then(() => {
      if (this.closed || this.sessionMode !== "browse" || this.resumeStore !== store
        || queue.length !== this.queue.length || queue.some((id, index) => id !== this.queue[index])) return;
      const saved = store.resume;
      this.memorizationBefore = saved;
      // 작업 공간이 옛 위치를 복원했고 그 칸에 같은 암기의 더 나중 위치가 있으면 그 위치로 옮긴다.
      if (this.savedMemorizationAhead() === store) { reportUiFailure(this.followSavedMemorization(store)); return; }
      const sameQueue = saved?.sessionMode === "browse" && saved.queue.length === queue.length && saved.queue.every((id, index) => id === queue[index]);
      if (this.resumeBase === null && sameQueue && saved.queueIndex === this.queueIndex) this.resumeBase = store.resumeUpdatedAt;
      if (sameQueue) {
        this.wholeSubject = saved.wholeSubject ?? null;
        if (this.applyNewSubjectCards()) reportUiFailure(Promise.resolve().then(() => this.render()));
      }
    }, (error: unknown) => new Notice(`저장된 암기 위치 불러오기 실패: ${errorMessage(error)}`));
  }

  /** 새로 색인된 과목의 암기 칸만 읽어, 대시보드 과목 카드에 저장 위치가 보이게 한다. */
  private loadNewMemorizationSlots(): void {
    this.resolvePendingMemorizationSlot();
    const slots = this.plugin.memorizationResumes;
    if (!slots || !this.plugin.index.isReady) return;
    const subjects = new Set(this.plugin.index.registered.map(question => question.subject));
    void slots.loadNew(subjects).then(changed => {
      if (!changed || this.closed) return;
      // 화면 그리기 오류를 불러오기 실패로 잘못 알리지 않게 따로 처리한다.
      if (this.route === "dashboard") { reportUiFailure(Promise.resolve().then(() => this.render())); return; }
      // 작업 공간 복원 뒤 처음 읽은 칸에 열린 암기의 더 나중 위치가 있으면 그 위치로 옮긴다.
      const ahead = this.savedMemorizationAhead();
      if (ahead) reportUiFailure(this.followSavedMemorization(ahead));
    }, (error: unknown) => new Notice(`저장된 암기 위치 불러오기 실패: ${errorMessage(error)}`));
  }

  /**
   * 열린 암기 세션과 같은 암기가 그 칸에 다른 위치로 더 나중에 저장돼 있으면 그 칸을 돌려준다.
   * 다른 기기에서 더 넘겼거나, 앱을 다시 켤 때 작업 공간이 옛 위치를 복원한 경우다. 오래 열어 둔 화면이
   * 다음 카드로 넘기거나 나갈 때 그 위치를 덮어쓰지 않게 먼저 따라간다.
   * 이 화면이 저장하거나 불러온 뒤 그 칸이 바뀌지 않았거나, 다른 묶음의 암기이거나, 위치가 같으면 null.
   */
  private savedMemorizationAhead(): StudyUiStore | null {
    if (!this.plugin.memorizationResumes || this.closed || this.route !== "study" || this.sessionMode !== "browse"
      || this.blockedSelection || this.isMutatingReview || this.queueIndex >= this.queue.length || !this.plugin.index.isReady) return null;
    const store = this.resumeStore;
    const saved = store.resume;
    if (saved?.sessionMode !== "browse") return null;
    // 이 화면이 마지막으로 저장하거나 불러온 시각 뒤에 바뀐 저장만 따라간다(모르면 칸을 믿는다).
    if (this.resumeBase !== null && !(Date.parse(store.resumeUpdatedAt) > Date.parse(this.resumeBase))) return null;
    const mine = new Set(this.sessionSeed.length ? this.sessionSeed : this.queue);
    const theirs = new Set(saved.seed.length ? saved.seed : saved.queue);
    const sameSession = (this.wholeSubject !== null && saved.wholeSubject === this.wholeSubject)
      || (mine.size === theirs.size && [...mine].every(id => theirs.has(id)));
    if (!sameSession) return null;
    // 지워진 카드는 빼고, 지금 카드 앞에 남은 카드 수와 지금 카드로 위치를 비교한다.
    // 이 기기에 남은 카드가 하나도 없는 저장은 따라가지 않는다(이어 보기가 그 칸을 비우지 않게).
    const exists = (id: string) => Boolean(this.plugin.index.questionById(id));
    if (!saved.queue.some(exists)) return null;
    const position = (queue: readonly string[], index: number) =>
      `${queue.slice(0, index).filter(exists).length}:${queue.slice(index).find(exists) ?? ""}`;
    return position(saved.queue, saved.queueIndex) === position(this.queue, this.queueIndex) ? null : store;
  }

  /** 그 칸에 저장된 같은 암기의 더 나중 위치로 옮기고 알린다. */
  private async followSavedMemorization(store: StudyUiStore): Promise<void> {
    await this.resumeStudy(store);
    if (this.closed || this.route !== "study" || this.sessionMode !== "browse" || this.resumeBase !== store.resumeUpdatedAt) return;
    new Notice(`가장 최근에 저장된 암기 위치(${Math.min(this.queueIndex + 1, this.queue.length)}/${this.queue.length})로 옮겼습니다.`);
  }

  /** 색인된 과목들의 암기 칸을 다시 읽고, 1.12.7의 단일 칸에 남은 한 과목 암기는 그 과목 칸으로 옮긴다. */
  private async loadMemorizationSlots(): Promise<void> {
    const slots = this.plugin.memorizationResumes;
    if (!slots) return;
    const subjects = new Set(this.plugin.index.registered.map(question => question.subject));
    await slots.load(subjects);
    const mixed = slots.resume(null);
    if (!mixed || !this.plugin.index.isReady) return;
    const ids = mixed.seed.length ? mixed.seed : mixed.queue;
    // 색인이 모르는 카드가 있으면(iCloud에서 아직 내려받는 중인 노트 등) 실제로는 여러 과목 암기일 수 있으니 옮기지 않는다.
    if (ids.some(id => this.subjectOf(id) === undefined)) return;
    const key = memorizationSlotKey(ids, this.subjectOf);
    if (key === null) return;
    const target = slots.store(key);
    if (target.resume) return;
    await target.saveResume({ ...mixed, updatedAt: new Date().toISOString() });
    await slots.store(null).saveResume(null);
  }
  private isMutatingReview = false;
  private readonly questionList = new QuestionListState();
  private readonly pages: StudyPageContext = this.createPageContext();
  private sessionOrigin: MiaRoute = "dashboard";
  private stateRestored = false;
  private savingReviewCheckpoint: ReviewCheckpoint | undefined;
  private autoAdvance: StudyAutoAdvance | null = null;
  private answerTickGeneration = 0;
  private answerClock: AnswerClock | null = null;
  private answerClockKey = "";
  private answerTimerSuspended = false;
  private answerTimer: ReturnType<typeof setInterval> | null = null;
  private answerTimerEl: HTMLElement | null = null;
  private resultShown = false;
  private renderComponent: Component | null = null;
  private keyboardViewport: KeyboardViewportBinding | null = null;
  private unsubscribers: Array<() => void> = [];
  /** 첫 색인 중 보이는 "불러오는 중" 문구. */
  private loadingEl: HTMLElement | undefined;
  private learningTimer: number | null = null;
  private resultTimer: number | null = null;
  private resultModal: StudyResultModal | null = null;
  private closed = false;
  private studyShortcuts = new Map<string, HTMLButtonElement>();
  private renderedPosition = "";
  private gestures: StudyGestureBinding | null = null;
  private trackpadBack: StudyGestureBinding | null = null;
  private readingPosition = { key: "", scrollTop: 0, pageScrollTop: 0, conceptsOpen: false };
  private readingRenders: Promise<void>[] = [];
  private readingRestorePending = false;
  private readingTimer: number | null = null;
  private undoFeedbackTimer: number | null = null;
  private undoFeedback = "";
  private undoFeedbackEnterPending = false;
  private reviewSaveMessage = "";
  private refreshingAfterReturn = false;
  private pollingOverview = false;
  private forceOverviewRefresh = false;
  private renderedOverview = "";
  private adaptiveLayout: ReturnType<typeof bindAdaptiveLayout> | null = null;
  private ratingTapGuard: ReturnType<typeof bindRatingTapGuard> | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: MiaStudyPlugin) {
    super(leaf);
    this.navigation = true;
  }

  getViewType(): string { return MIA_VIEW_TYPE; }
  getDisplayText(): string { return "Major Study"; }
  getIcon(): string { return "brain-circuit"; }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.contentEl.tabIndex = -1;
    // Obsidian's mobile drawer recognizer skips ancestors marked with this attribute.
    if (Platform.isMobile) this.contentEl.dataset.ignoreSwipe = "true";
    // 지연 로딩된 탭이 이제 열렸으므로 휴대폰 하단 막대 숨김을 다시 맞춘다(닫힐 때는 layout-change가 맞춘다).
    this.plugin.syncPhoneNavbar?.();
    this.registerDomEvent(this.contentEl, "keydown", (event) => this.handleStudyShortcut(event));
    this.gestures = bindStudyGestures(
      this.contentEl,
      () => this.route === "study" && !this.isMutatingReview && !this.closed && !this.editingSessionQuestion && this.plugin.studyUi.appearance.swipeEnabled,
      () => this.returnToSessionOrigin(),
      () => this.plugin.studyUi.appearance.swipeSensitivity,
    );
    // 맥 트랙패드: 두 손가락을 오른쪽으로 쓸면 뒤로가기. 휴대폰 "쓸어서 뒤로가기" 설정을 함께 따른다.
    this.trackpadBack = bindTrackpadBack(
      this.contentEl,
      () => !Platform.isMobile && !this.isMutatingReview && !this.closed && !this.editingSessionQuestion && this.plugin.studyUi.appearance.swipeEnabled,
      () => this.goBack(),
      () => this.plugin.studyUi.appearance.swipeSensitivity,
    );
    this.ratingTapGuard = bindRatingTapGuard(this.contentEl);
    this.keyboardViewport = bindKeyboardViewport(this.contentEl);
    this.unsubscribers = [
      this.plugin.index.subscribe(() => { this.applyNewSubjectCards(); this.renderAfterDataChange(); this.loadNewMemorizationSlots(); }),
      // 첫 색인 중에는 화면 전체를 다시 그리지 않고 진행 문구만 바꾼다.
      this.plugin.index.subscribeProgress(() => {
        if (this.loadingEl?.isConnected) this.loadingEl.setText(loadingText(this.plugin.index.loadProgress));
      }),
      this.plugin.store.subscribe(() => {
        if (!this.isMutatingReview) {
          this.session.forgetChangedReviews(id => this.plugin.store.getReview(id));
          this.renderAfterDataChange();
        }
      }),
    ];
    this.render();
    this.loadNewMemorizationSlots();
    this.adaptiveLayout = bindAdaptiveLayout(this.contentEl);
    this.registerDomEvent(this.contentEl.ownerDocument, "visibilitychange", () => {
      if (this.contentEl.ownerDocument.hidden) {
        this.answerClock?.pause(); this.autoAdvance?.pause(); this.flushReadingPosition();
        return;
      }
      this.resumeStudyTimers();
      if (this.pollingOverview && this.isOverview) this.forceOverviewRefresh = true;
      else void this.refreshAfterReturn();
    });
    this.registerDomEvent(window, "focus", () => {
      this.resumeStudyTimers();
      void this.refreshAfterReturn(false);
    });
    this.registerDomEvent(window, "pageshow", () => this.resumeStudyTimers());
    this.registerDomEvent(window, "pagehide", () => { this.answerTimerSuspended = true; this.answerClock?.pause(); this.autoAdvance?.pause(); this.flushReadingPosition(); });
    this.registerInterval(window.setInterval(() => {
      if (!this.contentEl.ownerDocument.hidden && this.isOverview) void this.refreshAfterReturn(true, false, true);
    }, 30_000));
  }

  async onClose(): Promise<void> {
    if (this.closed) return;
    // 이 화면에서 시작한 면접만 정리한다 (다른 창의 학습 탭을 닫아도 진행 중인 면접은 유지).
    if (this.plugin.activeInterviewOwner === this) this.plugin.activeInterview?.close();
    this.flushReadingPosition();
    if (this.undoFeedbackTimer !== null) window.clearTimeout(this.undoFeedbackTimer);
    this.closed = true;
    this.navGlide.cancel();
    this.resetAnswerClock();
    this.sessionEditGeneration += 1;
    this.editingSessionQuestion = null;
    this.contentEl.setAttr("aria-busy", "false");
    this.contentEl.querySelector(".mia-save-status")?.remove();
    this.undoFeedbackTimer = null;
    this.contentEl.onscroll = null;
    delete this.contentEl.dataset.ignoreSwipe;
    this.adaptiveLayout?.destroy();
    this.adaptiveLayout = null;
    this.gestures?.destroy();
    this.gestures = null;
    this.trackpadBack?.destroy();
    this.trackpadBack = null;
    this.ratingTapGuard?.destroy();
    this.ratingTapGuard = null;
    this.clearResultPopup();
    if (this.learningTimer !== null) window.clearTimeout(this.learningTimer);
    this.learningTimer = null;
    this.keyboardViewport?.destroy();
    this.keyboardViewport = null;
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
    this.unsubscribers = [];
    this.renderComponent?.unload();
    this.renderComponent = null;
    this.readingRenders = [];
  }

  showDashboard(): void {
    this.navigate("dashboard");
  }

  startReview(questionIds?: string[], mode: MiaSessionMode = "recall", focused = false): void {
    if (this.reviewSavePending()) return;
    this.resetSessionState();
    if (this.readingTimer !== null) { window.clearTimeout(this.readingTimer); this.readingTimer = null; }
    this.editingSessionQuestion = null;
    this.sessionEditGeneration += 1;
    this.readingPosition = { key: "", scrollTop: 0, pageScrollTop: 0, conceptsOpen: false };
    this.stateRestored = true;
    const questions = this.plugin.index.registered;
    const { reviews } = this.plugin.store;
    const fsrs = this.plugin.fsrs;
    const requestedIds = questionIds ? new Set(questionIds) : null;
    const scope = requestedIds ? questions.filter((question) => requestedIds.has(question.id)) : questions;
    this.focusedReview = focused && mode === "recall" && requestedIds !== null;
    const sequential = this.focusedReview || mode === "browse" && this.plugin.studyUi.appearance.memorizationOrder === "sequential";
    const options: ReviewQueueOptions = { now: new Date() };
    if (mode === "recall" && !this.focusedReview) options.management = this.plugin.store.settings.studyManagement;
    else {
      if (!sequential) options.random = Math.random;
      options.includeFuture = true;
    }
    const selected = options.management && requestedIds?.size ? planSelectedReview(questions, requestedIds, reviews, fsrs, options) : null;
    const eligible = selected?.queue ?? buildReviewQueue(scope, reviews, fsrs, options);
    this.blockedSelection = selected && !eligible.length && requestedIds ? { ids: [...requestedIds], exclusions: selected.exclusions } : null;
    const eligibleIds = eligible.map((question) => question.id);
    if (sequential && requestedIds) {
      const found = new Set(eligibleIds);
      this.queue = [...requestedIds].filter((id) => found.has(id));
    } else this.queue = eligibleIds;
    // 「순서대로」 암기는 어느 버튼에서 시작해도 과목별 Q번호 순이다. 번호 없는 문제는 넘겨받은 순서를 지킨다.
    if (sequential && !this.focusedReview) {
      const byId = new Map(scope.map((question) => [question.id, question]));
      const listed = this.queue.flatMap((id) => { const question = byId.get(id); return question ? [question] : []; });
      if (listed.length === this.queue.length) this.queue = orderByQuestionNumber(listed).map((question) => question.id);
    }
    this.sessionSeed = [...this.queue];
    // 한 과목의 문제를 빠짐없이 골라 암기하면 과목 전체 세션으로 기억한다(표시한 문제만 등 일부만 고른 세션은 제외).
    const subjectKey = mode === "browse" && requestedIds ? memorizationSlotKey([...requestedIds], this.subjectOf) : null;
    this.wholeSubject = subjectKey !== null && requestedIds && questions.some(question => question.subject === subjectKey)
      && questions.every(question => question.subject !== subjectKey || requestedIds.has(question.id)) ? subjectKey : null;
    if (this.route !== "study") this.sessionOrigin = this.route;
    this.queueIndex = 0;
    this.sessionMode = mode;
    this.answerVisible = mode === "browse";
    this.sessionStartedAt = Date.now();
    this.resetAnswerClock();
    this.resultShown = false;
    this.rememberMemorizationBefore(mode);
    this.saveStudyPosition();
    this.navigate("study");
  }

  getState(): Record<string, unknown> {
    return this.navigationState();
  }

  private navigationState(): Record<string, unknown> {
    return {
      route: this.route,
      queue: [...this.queue],
      queueIndex: this.queueIndex,
      answerVisible: this.answerVisible,
      sessionMode: this.sessionMode,
      ...this.reviewCheckpoint(),
    };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    if (this.reviewSavePending()) return;
    const initialRestore = !this.stateRestored;
    this.resetAnswerClock();
    this.flushReadingPosition();
    const next = parseMiaNavigationState(state);
    // The weak-question page became a filter on the question list; saved workspaces may still name it.
    if (next.route === "weakness") { this.questionList.show("weak"); next.route = "questions"; }
    // Workspace navigation supersedes any editor that is still loading.
    if (this.editingSessionQuestion) {
      this.editingSessionQuestion = null;
      this.sessionEditGeneration += 1;
    }
    let recoveredRatingId: string | undefined;
    let recoveredRatingIndex = -1;
    if (!this.stateRestored && next.route === "study" && next.sessionMode === "recall") {
      const index = this.restoredQueueIndex(next.queue, next.queueIndex, next.reviewCheckpoint);
      if (index !== next.queueIndex) {
        recoveredRatingId = next.queue[next.queueIndex];
        recoveredRatingIndex = next.queueIndex;
        next.answerVisible = false;
      }
      next.queueIndex = index;
    }
    this.stateRestored = true;
    const sessionChanged = next.sessionMode !== this.sessionMode || next.queue.length !== this.queue.length
      || next.queue.some((id, index) => id !== this.queue[index]);
    if (sessionChanged) {
      this.focusedReview = false;
      this.blockedSelection = null;
      this.resetSessionState();
      this.sessionSeed = [...new Set(next.queue)];
      this.sessionStartedAt = Date.now();
      const savedStore = this.resumeStoreFor(next.sessionMode, next.queue);
      const saved = savedStore.resume;
      let positionsRestored = false;
      this.rememberMemorizationBefore(next.sessionMode, next.queue);
      this.memorizationSlotPending = next.sessionMode === "browse" && Boolean(this.plugin.memorizationResumes)
        && !next.queue.some(id => this.subjectOf(id) !== undefined);
      if (this.memorizationSlotPending) this.memorizationBefore = undefined;
      // 저장된 이어하기와 같은 세션·위치를 복원할 때만 그 이어하기를 자동 저장의 기준으로 삼는다.
      this.resumeBase = saved && !recoveredRatingId && saved.sessionMode === next.sessionMode && saved.queueIndex === next.queueIndex
        && saved.queue.length === next.queue.length && saved.queue.every((id, index) => id === next.queue[index])
        ? savedStore.resumeUpdatedAt : null;
      this.wholeSubject = null;
      if (saved?.sessionMode === next.sessionMode && saved.queue.length === next.queue.length
        && saved.queue.every((id, index) => id === next.queue[index])) {
        if (next.sessionMode === "browse") this.wholeSubject = saved.wholeSubject ?? null;
        if (next.sessionMode === "recall") {
          positionsRestored = this.restoreSessionSummary(saved);
          // 이어하기와 같이 작업 공간 복원도 집중 시험이면 첫 바퀴 동안 단기 재출제를 미룬다.
          this.focusedReview = saved.focusedReview === true;
        }
        if (initialRestore) {
          // Workspace hydration can precede the first question-index scan.
          // Keep persisted IDs until render can reconcile a ready index.
          this.sessionSeed = [...saved.seed];
          this.sessionSkipped = new Set(saved.skipped);
          if (!recoveredRatingId && saved.queueIndex === next.queueIndex) {
            this.readingPosition = { key: `study:${next.queueIndex}:${next.queue[next.queueIndex] ?? ""}`,
              scrollTop: saved.scrollTop ?? 0, pageScrollTop: saved.pageScrollTop ?? 0, conceptsOpen: saved.conceptsOpen ?? false };
          }
        }
      } else if (saved?.sessionMode === "recall" && next.sessionMode === "recall") {
        positionsRestored = this.restoreSessionSummary(saved, undefined, next);
      }
      // 평가 위치를 되살리지 못했으면 지나온 위치는 평가한 것으로 본다(틀린 문제가 반복 단계에서 빠지지 않게).
      if (next.sessionMode === "recall" && !positionsRestored) this.session.restoredFrontier = next.queueIndex;
      this.resultShown = false;
    }
    if (recoveredRatingId) this.restoreCommittedSessionGrade(recoveredRatingId, recoveredRatingIndex);
    if (next.route !== "study") this.clearResultPopup();
    result.history = next.route !== this.route;
    this.route = next.route;
    this.queue = next.queue;
    if (!this.sessionSeed.length) this.sessionSeed = [...new Set(next.queue)];
    this.queueIndex = next.queueIndex;
    this.answerVisible = next.sessionMode === "browse" || next.answerVisible;
    this.sessionMode = next.sessionMode;
    this.render();
    if (this.route === "study") this.contentEl.focus({ preventScroll: true });
  }

  /**
   * 「학습 나가기」. 암기 전용 칸에 저장하는 암기 세션이 아직 끝나지 않았으면 저장 여부를 묻는다.
   * 시험(일반복습)은 평가가 바로 저장되므로 묻지 않고 나간다.
   */
  private exitStudy(): void {
    if (!this.readOnlyBrowse || !this.plugin.memorizationResumes || this.blockedSelection || this.queueIndex >= this.queue.length) {
      this.navigate("dashboard");
      return;
    }
    this.plugin.modalOpenGuard.open(dialogKey("memorization-exit"), () => new MemorizationChoiceModal(this.app, "학습 나가기",
      ["지금 보던 위치를 저장하면 다음에 이 기기나 다른 기기에서 이어서 암기할 수 있습니다."], [
        { text: "저장 후 나가기", cta: true, run: () => this.leaveMemorization(true) },
        { text: "그냥 나가기", run: () => this.leaveMemorization(false) },
      ]));
  }

  private leaveMemorization(save: boolean): void {
    if (this.closed || this.route !== "study") return;
    const memorization = this.plugin.memorizationResumes ? this.resumeStore : null;
    if (save || !memorization || !this.readOnlyBrowse) {
      this.saveStudyPosition();
      this.navigate("dashboard");
      return;
    }
    // 이번 세션에서 넘긴 위치는 버리고, 세션을 시작하기 전의 저장 위치로 되돌린다.
    // 다른 기기가 더 최근 시각으로 보게 새 시각을 붙이고, 이 화면의 자동 저장은 멈춘다.
    const before = this.memorizationBefore ?? null;
    this.resumeBase = null;
    if (this.readingTimer !== null) { window.clearTimeout(this.readingTimer); this.readingTimer = null; }
    void memorization.saveResume(before ? { ...before, updatedAt: new Date().toISOString() } : null)
      .catch((error: unknown) => new Notice(`암기 위치 되돌리기 실패: ${errorMessage(error)}`));
    this.navigate("dashboard");
  }

  private resetSessionState(): void {
    this.clearResultPopup();
    this.session.reset();
    if (this.undoFeedbackTimer !== null) window.clearTimeout(this.undoFeedbackTimer);
    this.undoFeedbackTimer = null;
    this.undoFeedback = "";
    this.undoFeedbackEnterPending = false;
  }

  private clearResultPopup(): void {
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.resultTimer = null;
    this.resultModal?.close();
    this.resultModal = null;
  }

  private reviewSavePending(): boolean {
    if (!this.isMutatingReview) return false;
    new Notice("복습 기록을 저장 중입니다. 잠시 후 다시 이동하세요.");
    return true;
  }

  private navigate(route: MiaRoute): void {
    if (this.reviewSavePending()) return;
    if (route !== "study") this.flushReadingPosition();
    reportUiFailure(this.leaf.setViewState({
      type: MIA_VIEW_TYPE,
      active: true,
      state: { ...this.navigationState(), route },
    }));
    if (route === "dashboard") {
      void Promise.all([this.plugin.studyUi.load(), this.loadMemorizationSlots()]).then(() => {
        if (this.route === "dashboard" && !this.closed) {
          // Import the pre-update workspace only when no synced session file exists.
          // 암기 전용 칸은 새로 생긴 칸이라 옮겨 올 옛 기록이 없다(「그냥 나가기」로 비운 칸을 다시 채우지 않게).
          const store = this.resumeStore;
          if (store === this.plugin.studyUi && !store.hasResumeFile && !store.resume && this.queue.length) this.saveStudyPosition();
          // Skip the second draw when the loaded resume state changes nothing on screen.
          const overview = this.plugin.index.isReady ? readOverview(this.pages, "dashboard") : null;
          if (overviewSignature("dashboard", overview) !== this.renderedOverview) this.render(overview);
        }
      }).catch((error: unknown) => new Notice(`이어하기 정보 불러오기 실패: ${errorMessage(error)}`));
    }
  }

  private readingKey(): string { return `${this.route}:${this.queueIndex}:${this.queue[this.queueIndex] ?? ""}`; }

  private captureReadingPosition(): void {
    if (this.readingRestorePending || this.route !== "study" || this.renderedPosition !== this.readingKey()) return;
    const layout = this.contentEl.querySelector<HTMLElement>(".mia-study-layout");
    if (!layout) return;
    this.readingPosition = { key: this.readingKey(), scrollTop: layout.scrollTop, pageScrollTop: this.contentEl.scrollTop,
      conceptsOpen: this.contentEl.querySelector<HTMLDetailsElement>(".mia-study-concepts")?.open ?? false };
  }

  private flushReadingPosition(): void {
    if (this.readingTimer === null) return;
    window.clearTimeout(this.readingTimer); this.readingTimer = null;
    if (this.route !== "study" || this.isMutatingReview || this.closed) return;
    this.captureReadingPosition(); this.saveStudyPosition(undefined, undefined, true); this.app.workspace.requestSaveLayout();
  }

  private scheduleReadingSave(): void {
    if (this.readingTimer !== null) window.clearTimeout(this.readingTimer);
    this.readingTimer = window.setTimeout(() => this.flushReadingPosition(), 400);
  }

  private get isOverview(): boolean { return this.route === "dashboard" || this.route === "progress"; }

  private renderAfterDataChange(): void {
    // The interval compares the final visible values after both records and
    // resume state load. Store/index notifications are otherwise immediate.
    if (!this.pollingOverview || !this.isOverview) this.render();
  }

  private async refreshAfterReturn(refreshTime = true, notify = false, interval = false): Promise<void> {
    if (this.closed || this.refreshingAfterReturn || this.isMutatingReview) return;
    this.refreshingAfterReturn = true;
    this.pollingOverview = interval;
    const resumeSnapshot = () => JSON.stringify([this.plugin.studyUi.resume, this.plugin.memorizationResumes?.snapshot() ?? null]);
    const previousResume = resumeSnapshot();
    try {
      await this.plugin.synchronizeStudyData();
      if (this.closed) return;
      await this.plugin.studyUi.load();
      await this.loadMemorizationSlots();
      await this.plugin.reloadMemorizationMarks?.();
      if (this.closed || this.isMutatingReview || (interval && this.isOverview)) return;
      // 다른 기기가 같은 암기를 더 넘겼으면 그 위치로 옮긴다. 오래 열어 둔 화면이 넘기기·나가기로 최신 위치를 덮어쓰지 않게 한다.
      const ahead = this.savedMemorizationAhead();
      if (ahead) { await this.followSavedMemorization(ahead); return; }
      // A focus event can occur between pointerdown and click. Replacing unchanged
      // controls here drops that first tap; visibility changes still refresh timers.
      const pruned = this.route === "study" && !this.isMutatingReview && this.pruneExternallyRated(false);
      if (pruned) this.saveStudyPosition(undefined, undefined, true);
      const resumeChanged = previousResume !== resumeSnapshot();
      // Overview pages redraw only when a visible value changed, so a quick app switch does not
      // flash the page or fold its open panels. The study card still refreshes its time-based labels.
      const overviewRoute = this.route === "dashboard" || this.route === "progress" ? this.route : null;
      const overview = refreshTime && overviewRoute && !resumeChanged && this.plugin.index.isReady ? readOverview(this.pages, overviewRoute) : undefined;
      const overviewChanged = !overviewRoute || overview === undefined || overviewSignature(overviewRoute, overview) !== this.renderedOverview;
      if (!this.closed && ((pruned || refreshTime && (this.route === "study" || (overviewRoute && overviewChanged)))
        || (resumeChanged && this.route === "dashboard"))) this.render(overview);
      if (!this.closed && notify) new Notice("보관함에 도착한 학습 기록과 이어하기 위치를 확인했습니다.");
    } catch (error) { new Notice(`학습 기록 확인 실패: ${errorMessage(error)}`); }
    finally {
      this.refreshingAfterReturn = false;
      this.pollingOverview = false;
      const force = this.forceOverviewRefresh;
      this.forceOverviewRefresh = false;
      try {
        if (interval && !this.closed && (this.route === "dashboard" || this.route === "progress")) {
          const overview = this.plugin.index.isReady ? readOverview(this.pages, this.route) : null;
          if (force || overviewSignature(this.route, overview) !== this.renderedOverview) this.render(overview);
        }
      } catch (error) { new Notice(`학습 화면 표시 실패: ${errorMessage(error)}`); }
    }
  }

  private restoreReadingPosition(key: string, component: Component): void {
    if (this.closed || this.renderComponent !== component || this.readingPosition.key !== key || this.readingKey() !== key) return;
    const layout = this.contentEl.querySelector<HTMLElement>(".mia-study-layout");
    const concepts = this.contentEl.querySelector<HTMLDetailsElement>(".mia-study-concepts");
    if (concepts) concepts.open = this.readingPosition.conceptsOpen;
    if (layout) layout.scrollTop = this.readingPosition.scrollTop;
    this.contentEl.scrollTop = this.readingPosition.pageScrollTop;
  }

  private showUndoFeedback(label: string): void {
    if (this.closed) return;
    if (this.undoFeedbackTimer !== null) window.clearTimeout(this.undoFeedbackTimer);
    this.undoFeedback = `${label} 평가 저장됨`;
    this.undoFeedbackEnterPending = true;
    this.undoFeedbackTimer = window.setTimeout(() => {
      this.undoFeedback = ""; this.undoFeedbackTimer = null;
      this.undoFeedbackEnterPending = false;
      // 배너의 자리를 유지해 스크롤과 키보드 포커스가 움직이지 않게 한다.
      this.contentEl.querySelector(".mia-undo-feedback")?.addClass("mia-undo-feedback-expired");
    }, 8000);
  }

  private reviewCheckpoint(): { reviewCheckpoint?: ReviewCheckpoint } {
    if (this.readOnlyBrowse) return {};
    const id = this.queue[this.queueIndex];
    return id ? { reviewCheckpoint: this.isMutatingReview && this.savingReviewCheckpoint?.id === id
      ? this.savingReviewCheckpoint : { id, version: this.plugin.store.getReviewVersion(id) } } : {};
  }

  private restoredQueueIndex(queue: readonly string[], index: number, checkpoint?: ReviewCheckpoint): number {
    const id = queue[index];
    if (checkpoint && id === checkpoint.id && this.plugin.store.getReview(id)
      && this.plugin.store.getReviewVersion(id) !== checkpoint.version) {
      new Notice("이미 저장된 평가를 확인해 다음 학습 위치로 이어갑니다.");
      return index + 1;
    }
    return index;
  }

  /**
   * `onlyIfUnchanged`는 스크롤처럼 사용자가 고르지 않은 저장에 쓴다. 이 화면이 저장하거나 불러온 뒤
   * 다른 기기가 이어하기를 바꿨으면 저장하지 않는다(예전 화면이 최신 위치를 덮어쓰지 않게).
   */
  private saveStudyPosition(expectedResume?: string, expectedRevision?: number, onlyIfUnchanged = false): void {
    if (this.blockedSelection) return;
    const store = this.resumeStore;
    if (expectedRevision !== undefined && store.resumeRevision !== expectedRevision) return;
    if (expectedResume !== undefined && JSON.stringify(store.resume) !== expectedResume) return;
    const basedOn = onlyIfUnchanged ? this.resumeBase : undefined;
    if (basedOn === null || (basedOn !== undefined && basedOn !== store.resumeUpdatedAt)) return;
    if (!this.closed) this.captureReadingPosition();
    const reading = this.readingPosition.key === this.readingKey() ? this.readingPosition : { scrollTop: 0, pageScrollTop: 0, conceptsOpen: false };
    const plan = this.readOnlyBrowse ? null : planLearningQueue(this.queue, this.queueIndex, this.sessionSeed, this.plugin.store.reviews, this.sessionSkipped, new Date(), this.plugin.store.settings.studyManagement.learnAheadMinutes * 60_000);
    const complete = plan ? !plan.nextDue && plan.queue.length <= this.queueIndex : this.queueIndex >= this.queue.length;
    const updatedAt = new Date().toISOString();
    this.lastSavedResumeAt = complete ? null : updatedAt;
    // 평가 위치는 이어하기·Sync 파일이 아니라 기기 로컬 저장소에 둔다.
    // 암기 전용 칸에 저장하는 동안에는 시험 이어하기의 평가 위치 기록을 지우지 않는다.
    if (store === this.plugin.studyUi) this.plugin.studyUi.saveSessionPositions(complete || this.readOnlyBrowse ? null : {
      startedAt: this.sessionStartedAt, queue: [...this.queue], frontier: this.session.restoredFrontier,
      attempts: [...this.sessionAttempts].map(([index, attempt]) => ({ index, id: attempt.id, grade: attempt.grade })),
      rated: this.session.ratedIndices(), resumeUpdatedAt: updatedAt,
    });
    const resume: StudyResume | null = complete ? null : {
      queue: [...this.queue], seed: [...this.sessionSeed], skipped: [...this.sessionSkipped], queueIndex: this.queueIndex,
      answerVisible: this.answerVisible, sessionMode: this.sessionMode, updatedAt,
      scrollTop: reading.scrollTop, pageScrollTop: reading.pageScrollTop, conceptsOpen: reading.conceptsOpen,
      ...(this.focusedReview ? { focusedReview: true } : {}),
      ...(this.sessionMode === "browse" && this.wholeSubject ? { wholeSubject: this.wholeSubject } : {}),
      ...(!this.readOnlyBrowse ? { sessionSummary: { startedAt: this.sessionStartedAt, grades: [...this.sessionGrades].map(([id, grade]) => ({ id, grade })) } } : {}),
      ...this.reviewCheckpoint(),
    };
    const revisionBefore = store.resumeRevision;
    const saving = basedOn === undefined ? store.saveResume(resume) : store.saveResume(resume, { basedOn });
    // 저장소가 이 저장을 받아들였을 때만 기준을 옮긴다.
    if (store.resumeRevision !== revisionBefore) this.resumeBase = store.resumeUpdatedAt;
    void saving.catch((error: unknown) => new Notice(`이어하기 위치 저장 실패: ${errorMessage(error)}`));
  }

  /**
   * 과목 전체 암기 세션에 그 과목에서 새로 생긴 카드를 끼워 넣는다. 넣었으면 true.
   * 기준 순서는 「순서대로」 암기와 같은 Q번호 순이고, 지나간 자리에 생긴 카드는 지금 카드 바로 다음에 둔다.
   */
  private insertNewSubjectCards(): boolean {
    const subject = this.wholeSubject;
    if (!subject || this.sessionMode !== "browse" || this.blockedSelection || !this.plugin.index.isReady) return false;
    const ordered = orderByQuestionNumber(this.plugin.index.registered.filter(question => question.subject === subject)).map(question => question.id);
    const result = insertNewMemorizationCards(this.queue, this.queueIndex, this.sessionSeed, ordered);
    if (!result) return false;
    this.queue = result.queue;
    this.sessionSeed = result.seed;
    return true;
  }

  /** 암기 세션을 연 채로 문제은행에 카드가 추가되면 열린 세션에도 바로 반영하고 위치를 저장한다. */
  private applyNewSubjectCards(): boolean {
    if (this.closed || this.route !== "study" || this.isMutatingReview || !this.insertNewSubjectCards()) return false;
    this.saveStudyPosition(undefined, undefined, true);
    this.app.workspace.requestSaveLayout();
    return true;
  }

  /** 그 과목(null이면 여러 과목) 칸에 저장된 암기 위치부터 이어 본다. 암기 칸이 없으면 일반 이어하기와 같다. */
  private resumeMemorization(subject: MemorizationSlotKey): Promise<void> {
    const slots = this.plugin.memorizationResumes;
    return this.resumeStudy(slots ? slots.store(subject) : this.plugin.studyUi);
  }

  /**
   * 페이지의 시작 버튼에서 부르는 학습 시작. 암기는 같은 칸(과목)에 저장된 위치가 있으면
   * 처음부터 볼지 저장된 곳부터 볼지 묻는다. 시험(일반복습)은 바로 시작한다.
   */
  private requestReview(questionIds?: string[], mode?: MiaSessionMode): void {
    const slots = this.plugin.memorizationResumes;
    const ids = questionIds ?? this.plugin.index.registered.map(question => question.id);
    if (mode !== "browse" || !slots) { this.startReview(questionIds, mode); return; }
    const key = memorizationSlotKey(ids, this.subjectOf);
    const saved = slots.resume(key);
    if (!saved) { this.startReview(questionIds, mode); return; }
    const results = new Set(ids);
    const savedIds = new Set(saved.seed.length ? saved.seed : saved.queue);
    // 과목 전체 암기는 그 뒤 카드가 추가·삭제되기만 했으면 같은 묶음으로 본다(새 카드는 이어할 때 끼워 넣는다).
    const wholeSubject = key !== null && saved.wholeSubject === key;
    const exists = (id: string) => Boolean(this.plugin.index.questionById(id));
    const sameSet = wholeSubject ? [...savedIds].every(id => results.has(id) || !exists(id))
      : savedIds.size === results.size && [...savedIds].every(id => results.has(id));
    const added = wholeSubject && sameSet ? ids.filter(id => !savedIds.has(id)).length : 0;
    const position = Math.min(saved.queueIndex + 1, saved.queue.length);
    const lines = [`${key ?? "여러 과목"} 저장된 암기: ${position} / ${saved.queue.length} · ${new Date(saved.updatedAt).toLocaleString("ko-KR")} 저장`];
    if (added) lines.push(`저장한 뒤 새로 생긴 카드 ${added}장은 저장된 곳부터 암기할 때 순서에 맞춰 끼워 넣습니다.`);
    if (!sameSet) lines.push("저장된 암기는 지금 고른 문제와 다른 묶음입니다. 처음부터 암기하면 저장된 위치는 이번 암기로 바뀝니다.");
    this.plugin.modalOpenGuard.open(dialogKey("memorization-start"), () => new MemorizationChoiceModal(this.app, "암기 시작", lines, [
      { text: "처음부터 암기", cta: !sameSet, run: () => this.startReview(questionIds, mode) },
      { text: `저장된 곳부터 암기 (${position}/${saved.queue.length})`, cta: sameSet, run: () => void this.resumeMemorization(key) },
    ]));
  }

  private async resumeStudy(store: StudyUiStore = this.plugin.studyUi): Promise<void> {
    try {
      await store.load();
      if (this.closed || this.reviewSavePending()) return;
      const saved = store.resume;
      if (!saved) { new Notice(store === this.plugin.studyUi ? "이어갈 학습이 없습니다." : "저장된 암기 위치가 없습니다."); this.render(); return; }
      const exists = (id: string) => Boolean(this.plugin.index.questionById(id));
      const queue = saved.queue.filter(exists);
      if (!queue.length) {
        // 읽지 못한 노트가 있으면(iCloud에서 아직 내려받는 중인 문제은행 등) 문제가 지워졌는지 알 수 없으므로 저장된 학습을 남겨 둔다.
        if (this.plugin.index.diagnostics?.some(diagnostic => diagnostic.code === "read-error")) {
          new Notice("문제 노트를 아직 읽지 못해 이어갈 수 없습니다. 동기화가 끝난 뒤 다시 시도하세요."); this.render(); return;
        }
        await store.saveResume(null);
        new Notice("저장된 학습의 문제를 찾을 수 없습니다."); this.render(); return;
      }
      const originalIndex = saved.queue.slice(0, saved.queueIndex).filter(exists).length;
      const index = saved.sessionMode === "browse" ? originalIndex : this.restoredQueueIndex(queue, originalIndex, saved.reviewCheckpoint);
      const advanced = index !== originalIndex;
      const sameSession = this.queueIndex === index && this.sessionMode === saved.sessionMode
        && this.queue.length === queue.length && this.queue.every((id, position) => id === queue[position])
        && (saved.sessionMode !== "recall" || !saved.sessionSummary || this.sessionStartedAt === saved.sessionSummary.startedAt)
        // 다른 기기가 그 뒤에 이어서 저장했으면(위치가 같아도) 새로 복원해 그 기기의 평가를 반영한다.
        && (saved.sessionMode !== "recall" || this.lastSavedResumeAt === saved.updatedAt);
      this.blockedSelection = null;
      if (!sameSession) {
        // 앱을 다시 켜도 집중 시험이면 첫 바퀴 동안 단기 재출제를 계속 미룬다.
        this.focusedReview = saved.sessionMode === "recall" && saved.focusedReview === true;
        this.resetSessionState();
        this.sessionStartedAt = Date.now();
        if (saved.sessionMode === "recall" && !this.restoreSessionSummary(saved, exists)) {
          this.session.restoredFrontier = index;
          this.lockRatedWithoutPositions(queue, index, saved.sessionSummary?.startedAt);
        }
        this.sessionSkipped = new Set(saved.skipped.filter(exists));
      }
      if (advanced) this.restoreCommittedSessionGrade(queue[originalIndex], originalIndex);
      this.queue = queue; this.queueIndex = index; this.sessionSeed = saved.seed.filter(exists);
      this.sessionMode = saved.sessionMode;
      this.wholeSubject = saved.sessionMode === "browse" ? saved.wholeSubject ?? null : null;
      // 과목 전체 암기를 저장한 뒤 그 과목에 새로 생긴 카드를 순서에 맞춰 끼워 넣는다.
      const insertedNew = this.insertNewSubjectCards();
      // Cards rated on another device since this session started must not come back.
      const currentBefore = queue[index];
      const pruned = this.pruneExternallyRated(true);
      const moved = advanced || (pruned && this.queue[index] !== currentBefore);
      this.readingPosition = { key: `study:${index}:${this.queue[index] ?? ""}`, scrollTop: moved ? 0 : saved.scrollTop ?? 0, pageScrollTop: moved ? 0 : saved.pageScrollTop ?? 0, conceptsOpen: moved ? false : saved.conceptsOpen ?? false };
      this.resetAnswerClock();
      this.answerVisible = saved.sessionMode === "browse" || (!moved && saved.answerVisible); this.resultShown = false;
      this.stateRestored = true;
      this.resumeBase = store.resumeUpdatedAt;
      // 업데이트 전 일반 이어하기 칸에 남은 암기 세션은 암기 전용 칸으로 옮기고 일반 칸을 비운다.
      const migrate = store !== this.resumeStore;
      this.rememberMemorizationBefore(this.sessionMode);
      if (advanced || pruned || migrate || insertedNew) this.saveStudyPosition();
      if (migrate) void store.saveResume(null).catch((error: unknown) => new Notice(`이어하기 위치 저장 실패: ${errorMessage(error)}`));
      this.navigate("study");
    } catch (error) { new Notice(`이어하기 실패: ${errorMessage(error)}`); }
  }

  /**
   * In recall mode, drops not-yet-reached cards whose newest review came after
   * this session started and that this session did not grade itself (for example
   * a review synced in from another device). Browse mode is never changed.
   */
  private pruneExternallyRated(includeCurrent: boolean): boolean {
    if (this.sessionMode !== "recall" || !this.queue.length) return false;
    const own = new Set([...this.sessionGrades.keys(), ...[...this.sessionAttempts.values()].map((attempt) => attempt.id)]);
    // 평가한 위치(또는 다시 열기 전에 지나온 위치)를 다시 보는 중이면 그 뒤의 아직 안 나온 위치만 정리한다.
    const lastRated = Math.max(this.session.restoredFrontier - 1, ...this.session.ratedIndices());
    const from = Math.max(includeCurrent ? this.queueIndex : this.queueIndex + 1, lastRated + 1);
    const external = (id: string) => {
      if (own.has(id)) return false;
      const reviewedAt = Date.parse(this.plugin.store.getReview(id)?.history.at(-1)?.review ?? "");
      return Number.isFinite(reviewedAt) && reviewedAt > this.sessionStartedAt;
    };
    const dropped = new Set(this.queue.slice(from).filter(external));
    if (!dropped.size) return false;
    this.queue = this.queue.filter((id, position) => position < from || !dropped.has(id));
    this.sessionSeed = this.sessionSeed.filter((id) => !dropped.has(id));
    if (this.lastRated) {
      // 직전 평가를 취소해도 다른 기기에서 끝낸 문제가 큐에 되살아나지 않게 한다.
      const { queueIndex } = this.lastRated;
      this.lastRated.queueBefore = this.lastRated.queueBefore.filter((id, position) => position <= queueIndex || !dropped.has(id));
    }
    return true;
  }

  /**
   * 세션 요약과 평가 위치를 되살린다. 삭제된 문제가 있으면 남은 큐 기준으로 위치를 옮긴다.
   * 작업 공간의 큐가 다르면 공통 앞부분의 위치만 되살린다.
   */
  private restoreSessionSummary(saved: StudyResume, exists: (id: string) => boolean = () => true,
    workspace?: Pick<StudyResume, "queue" | "queueIndex">): boolean {
    const { sessionSummary: summary, queue: savedQueue } = saved;
    if (!summary) return false;
    const positions = this.plugin.studyUi.sessionPositions(summary.startedAt, savedQueue);
    let prefixLength = savedQueue.length;
    if (workspace) {
      prefixLength = 0;
      while (prefixLength < savedQueue.length && savedQueue[prefixLength] === workspace.queue[prefixLength]) prefixLength += 1;
      if (!positions || prefixLength === 0) return false;
    }
    // 요약은 결과만 복원한다. 취소와 재평가에 필요한 기준선은 기기 메모리에만 남긴다.
    this.sessionStartedAt = summary.startedAt;
    // 작업 공간 큐로 복원하면 그 큐에 있는 문제의 등급만 남긴다(큐에 없는 문제 등급이 섞이면 다음에 요약 전체가 버려진다).
    const scope = new Set((workspace?.queue ?? savedQueue).filter(exists));
    this.sessionGrades = new Map(summary.grades.filter(item => scope.has(item.id)).map(item => [item.id, item.grade]));
    if (!positions) return false;
    const moved = new Map<number, number>();
    savedQueue.slice(0, prefixLength).forEach((id, index) => { if (exists(id)) moved.set(index, moved.size); });
    for (const attempt of positions.attempts) {
      const index = moved.get(attempt.index);
      if (index === undefined) continue;
      this.sessionAttempts.set(index, { id: attempt.id, grade: attempt.grade });
    }
    for (const position of positions.rated ?? positions.attempts.map(({ index }) => index)) {
      const index = moved.get(position);
      if (index === undefined) continue;
      this.session.restoredAttempts.add(index);
      this.session.ratedPositions.add(index);
    }
    const frontier = savedQueue.slice(0, Math.min(positions.frontier, prefixLength)).filter(exists).length;
    const resumeFrontier = workspace || positions.resumeUpdatedAt === saved.updatedAt ? 0
      : savedQueue.slice(0, this.staleLockEnd(saved, positions)).filter(exists).length;
    this.session.restoredFrontier = Math.max(frontier, workspace ? workspace.queueIndex : resumeFrontier);
    return true;
  }

  /**
   * 이 기기의 위치 기록 뒤에 다른 기기가 이어서 저장한 경우, 잠가야 할 위치의 끝(저장된 큐 기준, 이 위치 앞까지 잠금).
   * 그 기기가 지나온 위치와, 이 기기가 모르는 평가 수만큼 그 문제의 다음 차례를 잠근다.
   * 이 기기에서 한 평가는 세지 않으므로 이 기기가 평가한 문제의 반복 차례는 잠그지 않는다.
   */
  private staleLockEnd(saved: StudyResume, positions: StudySessionPositions): number {
    const summary = saved.sessionSummary;
    let end = saved.queueIndex;
    if (!summary) return end;
    const recordedAt = Date.parse(positions.resumeUpdatedAt ?? "");
    // 기록 시각이 있으면 이 기기의 평가는 모두 그 전이다. 없으면(1.11.16 기록) 세션 시작 뒤 평가에서 이 기기가 아는 평가를 뺀다.
    const since = Number.isFinite(recordedAt) ? recordedAt : summary.startedAt;
    const known = new Map<string, number>();
    if (!Number.isFinite(recordedAt)) {
      const ownPositions = new Set([...(positions.rated ?? []), ...positions.attempts.map(({ index }) => index)]);
      for (let position = 0; position < positions.frontier; position += 1) ownPositions.add(position);
      for (const position of ownPositions) {
        const id = saved.queue[position];
        if (id !== undefined) known.set(id, (known.get(id) ?? 0) + 1);
      }
    }
    const covered = Math.max(positions.frontier, ...[...(positions.rated ?? []), ...positions.attempts.map(({ index }) => index)].map(index => index + 1));
    const graded = new Set(summary.grades.map(({ id }) => id));
    const unknown = new Map<string, number>();
    for (const id of graded) {
      const after = (this.plugin.store.getReview(id)?.history ?? []).filter(entry => Date.parse(entry.review) > since).length;
      const count = after - (known.get(id) ?? 0);
      if (count > 0) unknown.set(id, count);
    }
    for (let position = covered; position < saved.queue.length; position += 1) {
      const id = saved.queue[position]!;
      const count = unknown.get(id) ?? 0;
      if (count <= 0) continue;
      unknown.set(id, count - 1);
      end = Math.max(end, position + 1);
    }
    return end;
  }

  /**
   * 이 기기에 평가 위치 기록이 없는 세션(다른 기기에서 시작한 세션을 처음 이어할 때 등)에서, 지금 위치와 그 뒤 가운데
   * 이번 세션에 이미 평가한 위치를 잠근다. 문제마다 세션 시작 뒤 평가 수만큼 큐의 앞 차례부터 평가한 것으로 본다.
   * 다른 기기가 평가한 문제로 되돌아가 저장했어도 같은 평가가 두 번 쌓이지 않게 한다(앞 위치는 restoredFrontier가 잠근다).
   */
  private lockRatedWithoutPositions(queue: readonly string[], from: number, startedAt: number | undefined): void {
    if (startedAt === undefined) return;
    const remaining = new Map<string, number>();
    for (const id of new Set(queue)) {
      const count = (this.plugin.store.getReview(id)?.history ?? []).filter(entry => Date.parse(entry.review) >= startedAt).length;
      if (count > 0) remaining.set(id, count);
    }
    queue.forEach((id, position) => {
      const count = remaining.get(id) ?? 0;
      if (count <= 0) return;
      remaining.set(id, count - 1);
      if (position < from) return;
      this.session.restoredAttempts.add(position);
      this.session.ratedPositions.add(position);
    });
  }

  private restoreCommittedSessionGrade(id: string | undefined, index?: number): void {
    if (!id) return;
    const review = this.plugin.store.getReview(id);
    const reviewedAt = Date.parse(review?.history.at(-1)?.review ?? "");
    // A version change can also come from an older external/imported record.
    // Recover only result metadata from this session, never undo/regrade baselines.
    if (!Number.isFinite(reviewedAt) || reviewedAt < this.sessionStartedAt) return;
    const grade = review?.lastRating;
    if (grade === Rating.Again || grade === Rating.Hard || grade === Rating.Good || grade === Rating.Easy) {
      this.sessionGrades.set(id, grade);
      this.sessionSkipped.delete(id);
      // 저장은 됐지만 이어하기 위치가 갱신되기 전에 꺼진 평가도 그 위치의 평가로 되살린다.
      if (index !== undefined && index >= 0) {
        this.sessionAttempts.set(index, { id, grade });
        this.session.restoredAttempts.add(index);
      }
    }
  }

  /** 학습 보조 기능을 켜고 끈 경우에는 이미 그려진 버튼·입력칸이 바뀌도록 화면을 다시 그린다. */
  private applyAppearanceChange(featuresBefore: string): void {
    this.refreshAppearance();
    if (!this.closed && JSON.stringify(this.plugin.studyUi.features) !== featuresBefore) this.render();
  }

  private refreshAppearance(): void {
    this.gestures?.reset();
    this.ratingTapGuard?.reset();
    this.contentEl.dataset.readingSize = this.plugin.studyUi.appearance.size;
    this.contentEl.dataset.density = this.readOnlyBrowse ? "compact" : this.plugin.studyUi.appearance.density;
    this.contentEl.dataset.focus = String(this.plugin.studyUi.appearance.focus);
    this.contentEl.dataset.answerLayout = this.plugin.studyUi.appearance.answerLayout;
    this.contentEl.dataset.swipeEnabled = String(this.plugin.studyUi.appearance.swipeEnabled);
    if (this.closed || this.route !== "study") return;
    const id = this.queue[this.queueIndex];
    const context = this.contentEl.querySelector<HTMLElement>(".mia-card-context");
    if (!id || !context) return;
    this.clearAnswerInterval();
    context.querySelectorAll(".mia-answer-timer, .mia-auto-advance").forEach(el => el.remove());
    const contextLabel = context.querySelector(".mia-auto-context");
    if (contextLabel) contextLabel.replaceWith(...Array.from(contextLabel.childNodes));
    this.renderAnswerTimer(context, id);
  }

  private render(overview?: OverviewSnapshot | null): void {
    if (this.closed) return;
    this.clearAnswerInterval();
    if (this.route !== "study") this.resetAnswerClock();
    this.captureReadingPosition();
    this.readingRenders = [];
    this.gestures?.reset();
    this.ratingTapGuard?.reset();
    this.studyShortcuts.clear();
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.resultTimer = null;
    if (this.learningTimer !== null) window.clearTimeout(this.learningTimer);
    this.learningTimer = null;
    this.renderComponent?.unload();
    this.renderComponent = new Component();
    this.renderComponent.load();
    const root = this.contentEl;
    const sameRoute = this.renderedPosition.startsWith(`${this.route}:`);
    const routeChanged = !sameRoute && this.renderedPosition !== "";
    if (this.route !== "study") this.lastStudyCard = null;
    const filtersOpen = sameRoute ? root.querySelector<HTMLDetailsElement>(".mia-filter-panel")?.open : undefined;
    const active = root.ownerDocument?.activeElement;
    const settingsFocus = active && sameRoute ? [".mia-learning-button", ".mia-appearance-button"].find(selector => active === root.querySelector(selector)) : undefined;
    const restoreEditFocus = this.renderedPosition === this.readingKey() && active && active === root.querySelector(".mia-session-edit-actions button");
    const editing = active && root.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") ? active as HTMLInputElement | HTMLTextAreaElement : null;
    const editingLabel = sameRoute ? editing?.getAttribute("aria-label") : null;
    // A control inside the view had focus; root.empty() drops it to <body>, which silences the view's shortcuts.
    const hadFocusInside = Boolean(active && active !== root && root.contains(active));
    const selection = editing ? [editing.selectionStart, editing.selectionEnd] : null;
    root.dataset.device = Platform.isPhone ? "phone" : Platform.isTablet ? "tablet" : "desktop";
    root.dataset.readingSize = this.plugin.studyUi.appearance.size;
    root.dataset.density = this.readOnlyBrowse ? "compact" : this.plugin.studyUi.appearance.density;
    root.dataset.focus = String(this.plugin.studyUi.appearance.focus);
    root.dataset.answerLayout = this.plugin.studyUi.appearance.answerLayout;
    root.dataset.swipeEnabled = String(this.plugin.studyUi.appearance.swipeEnabled);
    root.dataset.night = String(this.plugin.studyUi.night.nightMode);
    // On the study route only a redraw of the same card keeps panels; another card starts with its own defaults.
    const keepDetails = this.route === "study" ? this.renderedPosition === this.readingKey() : sameRoute;
    const openDetails = keepDetails ? readDetailsState(root) : null;
    this.navGlide.capture(root, !sameRoute);
    this.answerEnter = this.answerRevealPending;
    this.answerRevealPending = false;
    const fromTab = activeTabIndex(root);
    root.empty();
    root.setAttr("aria-busy", String(this.isMutatingReview));
    if (this.isMutatingReview) this.renderReviewSaveStatus();
    const position = `${this.route}:${this.queueIndex}:${this.queue[this.queueIndex] ?? ""}`;
    // 다른 화면에서 들어오면 맨 위에서 시작한다. 그때만 긴 목록을 나눠 그려도 스크롤 위치가 튀지 않고,
    // 되살릴 펼침 상태도 없다(같은 화면을 다시 그릴 때는 열어 둔 패널을 되살리도록 한 번에 그린다).
    const scrollReset = position !== this.renderedPosition;
    const freshRoute = scrollReset && !sameRoute;
    if (scrollReset) root.scrollTop = 0;
    this.renderedPosition = position;
    root.removeClass("mia-route-dashboard", "mia-route-progress", "mia-route-questions", "mia-route-keywords", "mia-route-study");
    root.addClass("mia-view");
    root.addClass(`mia-route-${this.route}`);
    this.renderHeader(root);
    const toTab = activeTabIndex(root);
    this.navGlide.schedule(root);
    if (!this.plugin.index.isReady) {
      if (this.route === "dashboard" || this.route === "progress") this.renderedOverview = overviewSignature(this.route, null);
      this.loadingEl = root.createEl("p", { text: loadingText(this.plugin.index.loadProgress), cls: "mia-muted" });
      return;
    }
    if (this.route === "dashboard" || this.route === "progress") {
      const snapshot = overview ?? readOverview(this.pages, this.route);
      if ("targets" in snapshot) renderProgress(this.pages, root, snapshot);
      else renderDashboard(this.pages, root, snapshot);
      this.renderedOverview = overviewSignature(this.route, snapshot);
    }
    const renderOpenCandidates = this.route === "questions" ? this.renderQuestionsRoute(root) : undefined;
    if (this.route === "keywords") renderKeywords(this.pages, root, { progressive: freshRoute });
    if (this.route === "study") {
      this.renderStudy(root);
      const current = this.plugin.index.questionById(this.queue[this.queueIndex] ?? "");
      const announcement = root.createEl("span", { cls: "mia-sr-only", text: current ? `${this.queueIndex + 1}번 문제, ${current.heading}. ${this.answerVisible ? "정답 표시됨" : "정답 숨김"}` : this.editedSessionQuestion === this.queue[this.queueIndex] ? "원본 문제를 찾을 수 없습니다. 현재 위치는 유지됩니다." : "학습 결과" });
      announcement.setAttr("role", "status"); announcement.setAttr("aria-live", "polite"); announcement.setAttr("aria-atomic", "true");
      const component = this.renderComponent, key = this.readingKey();
      const layout = root.querySelector<HTMLElement>(".mia-study-layout");
      layout?.addEventListener("scroll", () => this.scheduleReadingSave(), { passive: true });
      root.onscroll = () => this.scheduleReadingSave();
      root.querySelector(".mia-study-concepts")?.addEventListener("toggle", () => this.scheduleReadingSave());
      // Restore before paint as well, so revealing the answer (a same-card re-render) does not show
      // the card scrolled to the top for a frame before the asynchronous restore below.
      this.restoreReadingPosition(key, component);
      this.readingRestorePending = true;
      void Promise.all(this.readingRenders).then(() => this.restoreReadingPosition(key, component))
        .catch((error: unknown) => new Notice(`학습 화면 표시 실패: ${errorMessage(error)}`))
        .finally(() => { if (this.renderComponent === component) this.readingRestorePending = false; });
    } else root.onscroll = null;
    if (openDetails) restoreDetailsState(root, openDetails);
    renderOpenCandidates?.();
    if (routeChanged) fadeInRouteContent(root, routeDirection(fromTab, toTab));
    if (routeChanged) staggerRouteItems(root);
    const filterPanel = root.querySelector<HTMLDetailsElement>(".mia-filter-panel");
    if (filterPanel && filtersOpen !== undefined) filterPanel.open = filtersOpen;
    bindDetailsReveal(root);
    if (editingLabel) {
      const replacement = [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find(input => input.getAttribute("aria-label") === editingLabel);
      replacement?.focus({ preventScroll: true });
      if (replacement && selection?.[0] !== null && selection?.[1] !== null && selection?.[0] !== undefined && selection?.[1] !== undefined) replacement.setSelectionRange(selection[0], selection[1]);
      this.keyboardViewport?.refresh();
    } else if (restoreEditFocus) {
      root.querySelector<HTMLButtonElement>(".mia-session-edit-actions button")?.focus({ preventScroll: true });
    } else if (settingsFocus) {
      this.restoreSettingsFocus(settingsFocus);
    }
    const focused = root.ownerDocument?.activeElement;
    if (hadFocusInside && focused !== undefined && (!focused || !root.contains(focused))) root.focus({ preventScroll: true });
  }

  /** 키워드 노트는 문제 색인에서 빠지므로, 키워드를 저장한 뒤에는 키워드 탭을 직접 다시 그린다. */
  refreshKeywords(): void {
    if (!this.closed && this.route === "keywords") this.render();
  }

  /** 명령 팔레트나 다른 화면에서 야간 모드를 바꾸면 다시 그리지 않고 표시만 맞춘다. */
  refreshNight(): void {
    if (this.closed) return;
    const on = this.plugin.studyUi.night.nightMode;
    this.contentEl.dataset.night = String(on);
    this.contentEl.querySelector(".mia-night-button")?.setAttribute("aria-pressed", String(on));
  }

  private restoreSettingsFocus(selector: string): void {
    if (!this.closed) this.contentEl.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
  }

  private renderHeader(root: HTMLElement): void {
    const header = root.createDiv({ cls: "mia-header" });
    const title = header.createDiv();
    // 휴대폰 본문에서는 Obsidian 상단 막대를 숨기므로(styles.css 8절), 그 막대의 두 버튼을 오늘 화면 머리줄에만 둔다.
    const hostControls = this.showsHostControls();
    if (hostControls) this.hostButton(title, "사이드바 열기", "mia-host-sidebar", "sidebar-toggle-button-icon").addEventListener("click", () => this.app.workspace.leftSplit.toggle());
    const brand = title.createEl("h2", { cls: "mia-brand" });
    const home = brand.createEl("button", { text: "Major Study", cls: "mia-home-button" });
    home.setAttr("type", "button");
    home.setAttr("aria-label", "Major Study 초기 화면으로 이동");
    home.addEventListener("click", () => this.showDashboard());
    const version = brand.createEl("span", { text: `v${this.plugin.manifest.version}`, cls: "mia-version" });
    version.setAttr("aria-label", `실행 중인 Major Study 버전 ${this.plugin.manifest.version}`);
    title.createEl("span", { text: "FSRS-6", cls: "mia-badge" });
    if (hostControls) {
      const more = this.hostButton(title, "더 보기", "mia-host-more", "lucide-more-horizontal", true);
      more.addEventListener("click", event => this.openPaneMenu(event, more));
    }
    // 하단 막대의 ≡ 메뉴와 같은 항목(왼쪽 리본 명령)을 이 버튼 아래에 직접 연다. 쓸 항목이 없으면 버튼을 만들지 않는다.
    if (hostControls && this.ribbonItems()) {
      const ribbon = this.hostButton(title, "메뉴", "mia-host-menu", "lucide-menu", true);
      ribbon.addEventListener("click", event => this.openRibbonMenu(event, ribbon));
    }
    if (this.route === "study") this.headerButton(title, "학습 나가기", "mia-focus-exit", "arrow-left").addEventListener("click", () => this.exitStudy());
    const settingsButtons = title.createDiv({ cls: "mia-settings-buttons" });
    this.headerButton(settingsButtons, "학습 설정", "mia-learning-button", "settings").addEventListener("click", () => this.openStudySettings());
    const appearance = this.headerButton(settingsButtons, "보기 설정", "mia-appearance-button", "type");
    appearance.addEventListener("click", () => this.plugin.modalOpenGuard.open(dialogKey("study-appearance-settings"), () => {
      const featuresBefore = JSON.stringify(this.plugin.studyUi.features);
      return new StudyAppearanceModal(this.app, this.plugin.studyUi, () => this.applyAppearanceChange(featuresBefore), () => this.restoreSettingsFocus(".mia-appearance-button"), patch => this.plugin.updateNightMode(patch));
    }));
    const night = this.headerButton(settingsButtons, "야간", "mia-night-button", "moon", "적색 야간 모드");
    night.setAttr("aria-pressed", String(this.plugin.studyUi.night.nightMode));
    night.addEventListener("click", () => { this.plugin.updateNightMode({ nightMode: !this.plugin.studyUi.night.nightMode }); });
    const nav = header.createDiv({ cls: "mia-nav" });
    // Weak questions live on the dashboard strip and as the 취약 filter on 문제, so there is no tab of their own.
    this.navButton(nav, "오늘", "dashboard");
    this.navButton(nav, "학습현황", "progress");
    this.navButton(nav, "문제", "questions");
    this.navButton(nav, "키워드", "keywords");
  }

  private showsHostControls(): boolean {
    return Platform.isPhone && this.route === "dashboard" && this.leaf.getRoot() === this.app.workspace.rootSplit;
  }

  private hostButton(parent: HTMLElement, label: string, cls: string, icon: string, popup = false): HTMLButtonElement {
    const button = parent.createEl("button", { cls: `mia-host-button ${cls}`, attr: { type: "button", "aria-label": label, title: label } });
    if (popup) button.setAttr("aria-haspopup", "menu");
    setIcon(button, icon);
    return button;
  }

  /** 더 보기(⋯) 메뉴 끝에 BRAT 업데이트 실행을 더한다. 휴대폰은 오늘 화면 ⋯, 데스크톱은 탭의 ⋯ 메뉴. */
  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    if (source !== "more-options") return;
    menu.addItem(item => item.setTitle("업데이트 확인").setIcon("refresh-cw").onClick(() => { requestPluginUpdate(this.app); }));
  }

  /** 숨긴 Obsidian 막대의 더 보기 메뉴와 같은 항목을 연다. */
  private openPaneMenu(event: MouseEvent, button: HTMLElement): void {
    const menu = new Menu();
    this.onPaneMenu(menu, "more-options");
    this.app.workspace.trigger("leaf-menu", menu, this.leaf);
    showMenuFor(menu, event, button);
  }

  /** Obsidian 내부 값(leftRibbon.items)이라 공개 타입에 없다. 쓸 수 있는 항목만 골라 내고, 하나도 없으면 null. */
  private ribbonItems(): RibbonMenuItem[] | null {
    const items = (this.app.workspace as unknown as { leftRibbon?: { items?: unknown } }).leftRibbon?.items;
    if (!Array.isArray(items)) return null;
    const usable = items.filter((item): item is RibbonMenuItem => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Partial<RibbonMenuItem>;
      return !candidate.hidden && typeof candidate.title === "string" && typeof candidate.icon === "string" && typeof candidate.callback === "function";
    });
    return usable.length ? usable : null;
  }

  private openRibbonMenu(event: MouseEvent, button: HTMLElement): void {
    const items = this.ribbonItems();
    if (!items) return;
    const menu = new Menu();
    for (const item of items) menu.addItem(entry => entry.setTitle(item.title).setIcon(item.icon).onClick(evt => item.callback(evt)));
    showMenuFor(menu, event, button);
  }

  private headerButton(parent: HTMLElement, text: string, cls: string, icon: string, label = text): HTMLButtonElement {
    const button = parent.createEl("button", { cls, attr: { type: "button", "aria-label": label, title: label } });
    if (this.route === "study" || Platform.isPhone) {
      setIcon(button.createSpan({ cls: "mia-button-icon", attr: { "aria-hidden": "true" } }), icon);
    }
    button.createSpan({ text, cls: "mia-button-label" });
    return button;
  }

  private navButton(parent: HTMLElement, label: string, route: MiaRoute): void {
    const button = parent.createEl("button", { text: label, cls: this.route === route ? "mod-cta" : "" });
    button.setAttr("aria-label", label);
    button.addEventListener("click", () => this.navigate(route));
  }

  private openStudySettings(): void {
    this.plugin.modalOpenGuard.open(dialogKey("study-management-settings"), () => new StudyManagementModal(this.app, this.plugin, () => this.render(), () => this.restoreSettingsFocus(".mia-learning-button")));
  }

  private showQuestions(review: ReviewFilter, subject = "all"): void {
    this.questionList.show(review, subject);
    this.navigate("questions");
  }

  private createPageContext(): StudyPageContext {
    const view = this; // The getters below need the view, not the context object.
    return {
      get app() { return view.app; },
      get plugin() { return view.plugin; },
      get doc() { return view.contentEl.ownerDocument; },
      get component() { return view.renderComponent ?? view; },
      get renders() { return view.readingRenders; },
      startReview: (questionIds, mode) => view.requestReview(questionIds, mode),
      // The target and radar buttons explicitly request an ordered, early
      // recall test. Its grades still follow the ordinary FSRS save path.
      startFocusedReview: (questionIds) => view.startReview(questionIds, "recall", true),
      openInterview: entry => {
        if (!view.closed) openInterviewSetup(view.pages, entry, view);
      },
      resumeStudy: () => view.resumeStudy(),
      resumeMemorization: subject => view.resumeMemorization(subject),
      navigate: (route) => view.navigate(route),
      showDashboard: () => view.showDashboard(),
      showQuestions: (review, subject) => view.showQuestions(review, subject),
      showKeywordQuestions: (keyword, key) => {
        view.questionList.showKeyword(keyword, key);
        view.navigate("questions");
      },
      openStudySettings: () => view.openStudySettings(),
      refreshRecords: () => view.refreshAfterReturn(true, true),
    };
  }

  private renderQuestionsRoute(root: HTMLElement): (() => void) | undefined {
    const editing = this.editingSessionQuestion;
    const editTarget = editing ? { id: editing, focus: false, returnToStudy: () => this.returnFromQuestionEditor() } : null;
    return renderQuestionsPage(this.pages, root, this.questionList, editTarget);
  }

  private renderQuestionHeading(element: HTMLElement, question: QuestionRecord): void {
    renderQuestionHeading(this.pages, element, question);
  }

  private returnFromQuestionEditor(): void {
    if (!this.editingSessionQuestion) return;
    this.editingSessionQuestion = null;
    this.sessionEditGeneration += 1;
    if (this.closed) return;
    this.route = "study";
    this.render();
    this.syncAnswerClock();
    if (!this.answerTimerSuspended) this.autoAdvance?.resume();
    const editButton = this.contentEl.querySelector<HTMLButtonElement>(".mia-session-edit-actions button");
    (editButton ?? this.contentEl).focus({ preventScroll: true });
  }

  private async editSessionQuestion(id: string): Promise<void> {
    if (this.isMutatingReview || this.editingSessionQuestion) return;
    const current = this.plugin.index.questionById(id);
    if (!current) { new Notice("원본 문제를 찾을 수 없습니다. 삭제 또는 ID 충돌 여부를 확인하세요."); return; }
    this.flushReadingPosition();
    const generation = ++this.sessionEditGeneration;
    const active = () => !this.closed && generation === this.sessionEditGeneration && this.editingSessionQuestion === id;
    this.editingSessionQuestion = id;
    this.editedSessionQuestion = id;
    // 배경은 학습 화면 그대로 두고 편집 창만 연다. 편집하는 동안 답변 시간·자동 진행·단축키·쓸어 넘기기는 멈춘다.
    this.answerClock?.pause();
    this.autoAdvance?.pause();
    try {
      await this.plugin.openManagedQuestionEditor(current, () => { if (active()) this.returnFromQuestionEditor(); }, () => {
        if (!active()) return;
        const updated = this.plugin.index.questionById(id);
        if (!this.readOnlyBrowse && updated && updated.answerMarkdown !== current.answerMarkdown && (this.plugin.store.getReview(id) || [...this.sessionAttempts.values()].some(attempt => attempt.id === id))) {
          this.changedGradedAnswers.add(id);
          new Notice("정답이 수정되었습니다. 기존 평가는 유지됩니다. 자동 재채점하지 않으므로 답안을 확인한 뒤 필요하면 직접 다시 평가하세요.");
        }
      }, active, () => {
        // 편집 창에서 직접 지운 문제는 "찾을 수 없음" 안내 대신 다음 문제로 넘긴다.
        if (this.closed || this.plugin.index.questionById(id)) return;
        if (this.editedSessionQuestion === id) this.editedSessionQuestion = null;
        if (this.route === "study") this.render();
      });
    } catch (error) {
      if (!active()) return;
      new Notice(`문제 편집 열기 실패: ${errorMessage(error)}`);
      this.returnFromQuestionEditor();
    }
  }

  private renderStudy(root: HTMLElement): void {
    const lastStudyCard = this.lastStudyCard;
    this.lastStudyCard = null;
    if (this.editedSessionQuestion === this.queue[this.queueIndex] && !this.plugin.index.questionById(this.editedSessionQuestion)) {
      const missing = root.createDiv({ cls: "mia-primary-card" });
      missing.createEl("p", { text: "편집하던 원본 문제가 삭제되었거나 찾을 수 없습니다. 현재 위치는 유지됩니다.", cls: "mia-warning" });
      missing.createEl("button", { text: "다음 문제로 이동" }).addEventListener("click", () => this.moveToQuestion(this.queueIndex + 1));
      missing.createEl("button", { text: "학습 전 화면으로" }).addEventListener("click", () => this.returnToSessionOrigin());
      return;
    }

    // A deleted current question must reach the learning check before completion.
    let skippedMissing = false;
    while (this.queueIndex < this.queue.length && !this.plugin.index.questionById(this.queue[this.queueIndex]!)) {
      this.resetAnswerClock();
      this.queueIndex += 1;
      skippedMissing = true;
    }
    // 정답 표시 여부는 실제로 보여 줄 위치를 기준으로 다시 정한다.
    if (skippedMissing) this.answerVisible = this.session.answerVisibleAt(this.queueIndex);
    if (!this.readOnlyBrowse && this.queueIndex >= this.queue.length) {
      this.resetAnswerClock();
      const nextDue = this.refreshLearningQueue();
      if (this.queueIndex >= this.queue.length && nextDue) {
        const waiting = root.createDiv({ cls: "mia-primary-card" });
        waiting.createEl("h3", { text: "다음 복습 대기 중" });
        waiting.createEl("p", { text: `다음 학습 단계까지 ${formatInterval(nextDue, 0)} · ${nextDue.toLocaleTimeString()}에 자동으로 다시 출제합니다.` });
        const actions = waiting.createDiv({ cls: "mia-inline-actions" });
        if (this.lastRated) this.renderUndoButton(actions);
        actions.createEl("button", { text: "학습 전 화면으로" }).addEventListener("click", () => this.returnToSessionOrigin());
        this.learningTimer = window.setTimeout(() => this.render(), Math.min(60_000, Math.max(1, nextDue.getTime() - Date.now())));
        return;
      }
    }
    const id = this.queue[this.queueIndex];
    if (!id) this.resetAnswerClock();
    const question = id ? this.plugin.index.questionById(id) : undefined;
    if ((!question || !question.id) && this.readOnlyBrowse) {
      const done = root.createDiv({ cls: "mia-primary-card" });
      done.createEl("h3", { text: this.queue.length ? "끝까지 봤습니다" : "학습할 문제가 없습니다" });
      const actions = done.createDiv({ cls: "mia-inline-actions" });
      if (this.queue.length) {
        const restart = actions.createEl("button", { text: "처음부터 다시", cls: "mod-cta" });
        restart.addEventListener("click", () => this.restartSession());
        if (this.plugin.memorizationMarks) this.renderMarkedRestart(actions, restart);
      }
      actions.createEl("button", { text: "학습 전 화면으로" }).addEventListener("click", () => this.returnToSessionOrigin());
      return;
    }
    if (!id || !question || !question.id) {
      const result = this.studyResult();
      const done = root.createDiv({ cls: "mia-primary-card" });
      done.createEl("h3", { text: this.queue.length ? "학습 완료" : "학습할 문제가 없습니다" });
      if (this.blockedSelection && !this.queue.length) this.renderBlockedSelection(done, this.blockedSelection);
      else done.createEl("p", { text: this.queue.length
        ? `${result.total}문제 · 못 암기 ${result.again} · 애매 ${result.hard} · 암기 ${result.good} · 너무 쉬움 ${result.easy} · 건너뜀 ${result.skipped}`
        : "문제를 등록하거나 다음 복습 시각에 다시 확인하세요." });
      const actions = done.createDiv({ cls: "mia-inline-actions" });
      if (this.lastRated) {
        this.renderUndoButton(actions);
      }
      if (this.queue.length) {
        actions.createEl("button", { text: "같은 범위 다시 학습", cls: "mod-cta" }).addEventListener("click", () => this.restartSession());
      }
      actions.createEl("button", { text: "학습 전 화면으로" }).addEventListener("click", () => this.returnToSessionOrigin());
      if (this.queue.length && !this.resultShown && !this.readOnlyBrowse) {
        this.resultTimer = window.setTimeout(() => {
          this.resultTimer = null;
          this.resultShown = true;
          this.plugin.modalOpenGuard.open(dialogKey("study-result"), () => {
            this.resultModal = new StudyResultModal(
              this.app,
              result,
              () => this.restartSession(),
              () => this.returnToSessionOrigin(),
              this.lastRated ? () => void this.undoLastRating() : undefined,
            );
            return this.resultModal;
          });
        }, 0);
      }
      return;
    }
    const navigation = root.createDiv({ cls: "mia-study-navigation" });
    const previous = navigation.createEl("button", { text: "← 이전 문제" });
    previous.disabled = this.queueIndex === 0;
    previous.addEventListener("click", () => this.moveToQuestion(this.queueIndex - 1));
    this.studyShortcuts.set("ArrowLeft", previous);
    // Split so a narrow bar can drop the subject and shorten the mode, but never the position.
    const progress = navigation.createEl("div", { cls: "mia-progress" });
    const mode = progress.createSpan({ text: this.sessionMode === "recall" ? "시험(일반복습)" : "암기 모드", cls: "mia-progress-mode" });
    // The phone bar hides this suffix so the longer recall name still fits uncut.
    if (this.sessionMode === "recall") mode.createSpan({ text: "모드", cls: "mia-progress-mode-suffix" });
    progress.createSpan({ text: ` · ${this.queueIndex + 1} / ${this.queue.length}`, cls: "mia-progress-count" });
    progress.createSpan({ text: ` · ${question.subject} · ${question.questionType}`, cls: "mia-progress-subject" });
    const next = navigation.createEl("button", { text: "다음 문제 →" });
    next.addEventListener("click", () => {
      if (this.isMutatingReview) return;
      // Walking through rated history must not cancel its upcoming learning step.
      if (!this.ratedAt(this.queueIndex)) this.sessionSkipped.add(question.id);
      this.moveToQuestion(this.queueIndex + 1);
    });
    this.studyShortcuts.set("ArrowRight", next);
    const meter = root.createDiv({ cls: "mia-session-meter" });
    meter.setAttr("role", "progressbar");
    meter.setAttr("aria-label", "학습 진행");
    meter.setAttr("aria-valuemin", "0");
    meter.setAttr("aria-valuemax", String(this.queue.length));
    meter.setAttr("aria-valuenow", String(this.queueIndex));
    const ratio = this.queueIndex / this.queue.length;
    const fill = meter.createDiv({ cls: "mia-session-meter-fill" });
    fill.style.setProperty("width", `${ratio * 100}%`);
    const direction = studyCardDirection(lastStudyCard, this.queueIndex, id);
    // 카드가 바뀔 때만 채움을 움직인다. 동기화로 대기열 길이만 바뀐 재렌더에서는 재생하지 않는다.
    if (lastStudyCard && direction) animateProgressFill(fill, lastStudyCard.ratio, ratio);
    // aria-label은 Obsidian이 마우스 툴팁으로 띄우므로, 숨긴 제목에 연결해 낭독용 이름만 준다.
    const layoutLabelId = `mia-study-layout-label-${++studyLayoutLabelSeq}`;
    root.createSpan({ text: "질문과 정답 영역", cls: "mia-sr-only", attr: { id: layoutLabelId } });
    const layout = root.createDiv({ cls: "mia-study-layout" });
    layout.tabIndex = 0;
    layout.setAttr("role", "region");
    layout.setAttr("aria-labelledby", layoutLabelId);
    const card = layout.createDiv({ cls: "mia-study-card" });
    if (direction) card.addClass(`mia-card-enter-${direction}`);
    const currentCard = { index: this.queueIndex, id, ratio };
    const cardHeader = card.createDiv({ cls: "mia-card-header" });
    const context = cardHeader.createDiv({ text: `${question.subject} / ${question.questionType}`, cls: "mia-card-context" });
    this.renderAnswerTimer(context, question.id);
    const editActions = cardHeader.createDiv({ cls: "mia-session-edit-actions" });
    const edit = editActions.createEl("button", { text: "편집" });
    edit.disabled = this.isMutatingReview;
    edit.addEventListener("click", () => void this.editSessionQuestion(question.id));
    const questionSection = card.createDiv({ cls: "mia-question-section" });
    questionSection.createDiv({ text: "질문", cls: "mia-card-label" });
    const heading = questionSection.createEl("h2");
    const headingIsPrompt = question.questionMarkdown.trim() === question.heading.trim();
    this.renderQuestionHeading(heading, question);
    if (!this.readOnlyBrowse && this.changedGradedAnswers.has(question.id)) questionSection.createEl("p", { text: "정답 수정 후에도 기존 평가는 유지됩니다. 자동 재채점되지 않습니다. 확인 후 필요하면 직접 다시 평가하세요.", cls: "mia-warning" });
    const sessionGrade = this.sessionAttempts.get(this.queueIndex)?.grade;
    if (!this.readOnlyBrowse && sessionGrade) questionSection.createEl("p", { text: this.lockedBeforeReopen(this.queueIndex)
      ? `이번 학습 평가: ${GRADE_LABELS[sessionGrade]} · 학습을 다시 열기 전에 한 평가라 바꿀 수 없습니다.`
      : `이번 학습 평가: ${GRADE_LABELS[sessionGrade]} · 다른 평가를 누르면 기존 기록을 대체합니다.`, cls: "mia-session-rating" });
    if (!headingIsPrompt) {
      const prompt = questionSection.createDiv({ cls: "mia-markdown" });
      this.readingRenders.push(MarkdownRenderer.render(this.app, withoutSourceAttribution(question.questionMarkdown), prompt, question.filePath, this.renderComponent ?? this));
    }
    const { recallDraft, foundationLadder } = this.plugin.studyUi.features;
    if (!this.answerVisible) {
      questionSection.createEl("p", { text: "답을 먼저 떠올린 뒤 정답을 확인해 보세요.", cls: "mia-recall-prompt" });
      if (!this.readOnlyBrowse && recallDraft) this.renderRecallDraft(questionSection, `${this.queueIndex}:${question.id}`);
      const dock = root.createDiv({ cls: "mia-study-dock" });
      const actions = dock.createDiv({ cls: "mia-study-actions" });
      const reveal = actions.createEl("button", { text: "정답 보기", cls: "mod-cta mia-reveal" });
      reveal.setAttr("aria-keyshortcuts", "Space");
      reveal.addEventListener("click", () => this.revealAnswer());
      this.studyShortcuts.set(" ", reveal);
      this.renderStudyUtilities(dock, previous, next, question.id);
      this.lastStudyCard = currentCard;
      return;
    }
    if (this.answerEnter) card.addClass("mia-answer-enter");
    const answerSection = card.createDiv({ cls: "mia-answer-section" });
    if (!this.readOnlyBrowse && recallDraft) this.renderRecallCoverage(answerSection, `${this.queueIndex}:${question.id}`, question);
    answerSection.createDiv({ text: "모범 답안", cls: "mia-card-label" });
    const answer = answerSection.createDiv({ cls: "mia-markdown mia-answer" });
    this.readingRenders.push(MarkdownRenderer.render(this.app, withoutSourceAttribution(question.answerMarkdown), answer, question.filePath, this.renderComponent ?? this));
    if (!this.readOnlyBrowse) {
      if (foundationLadder) this.renderFoundationLadder(card, question);
      const concepts = card.createEl("details", { cls: "mia-study-concepts" });
      concepts.createEl("summary", { text: `핵심 개념 확인 · ${question.coreKeywords.length + question.subKeywords.length}개` });
      this.renderKeywordSection(concepts, "핵심 키워드", question.coreKeywords, question.filePath);
      this.renderKeywordSection(concepts, "보조 키워드", question.subKeywords, question.filePath);
      const recommendations = recommendQuestions(question, this.plugin.index.registered, this.plugin.store.reviews, this.plugin.fsrs);
      if (recommendations.length) {
        const related = layout.createDiv({ cls: "mia-related" });
        related.createEl("h3", { text: "이어볼 문제" });
        related.createEl("p", { text: "문제 제목을 누르면 질문과 정답을 볼 수 있습니다.", cls: "mia-muted" });
        for (const item of recommendations) {
          const target = item.question;
          if (!target.id) continue;
          const registered = { ...target, id: target.id };
          const row = related.createDiv({ cls: "mia-related-item" });
          const open = row.createEl("button", { cls: "mia-related-open" });
          open.setAttr("aria-label", `${target.heading} 질문과 정답 미리보기`);
          this.renderQuestionHeading(open.createEl("strong"), target);
          open.createEl("small", { text: item.reasons.join(" · ") });
          open.addEventListener("click", () => {
            if (this.reviewSavePending()) return;
            const position = this.queueIndex;
            const layout = this.contentEl.querySelector<HTMLElement>(".mia-study-layout");
            const top = layout?.scrollTop ?? 0;
            this.plugin.openQuestionPreview(registered, () => {
              if (this.route !== "study" || this.queueIndex !== position) return;
              const currentLayout = this.contentEl.querySelector<HTMLElement>(".mia-study-layout");
              if (currentLayout) currentLayout.scrollTop = top;
            }, question);
          });
          const included = this.queue.includes(registered.id);
          const reviewingHistory = this.session.reviewingHistory();
          const add = row.createEl("button", { text: included ? "이미 학습에 포함됨" : reviewingHistory ? "학습 끝에 추가" : "다음 순서에 추가" });
          add.disabled = included;
          add.addEventListener("click", () => {
            if (this.reviewSavePending() || this.queue.includes(registered.id)) return;
            if (!this.session.insertQuestions([registered.id], reviewingHistory).length) return;
            this.app.workspace.requestSaveLayout();
            this.saveStudyPosition();
            new Notice(reviewingHistory ? "추천 문제를 현재 학습의 마지막 순서에 추가했습니다." : "추천 문제를 현재 학습의 다음 순서에 추가했습니다.");
            this.render();
          });
        }
      }
    }
    const dock = root.createDiv({ cls: "mia-study-dock" });
    if (!this.readOnlyBrowse) this.renderRatings(dock, question);
    this.renderStudyUtilities(dock, previous, next, question.id);
    this.lastStudyCard = currentCard;
  }

  private renderBlockedSelection(parent: HTMLElement, { ids, exclusions }: BlockedSelection): void {
    const reasons = [
      ["not-due", "복습 기한 전"], ["new-limit", "오늘 새 문제 한도 도달"],
      ["review-limit", "오늘 복습 한도 도달"], ["missing", "지정한 문제를 찾을 수 없음"],
    ] as const;
    for (const [reason, label] of reasons) {
      const matching = exclusions.filter(item => item.reason === reason);
      if (!matching.length) continue;
      const nextDue = matching.flatMap(item => item.reason === "not-due" ? [item.nextDue] : [])
        .sort((left, right) => left.getTime() - right.getTime())[0];
      const time = nextDue ? ` · 가장 이른 다음 복습 ${nextDue.toLocaleString("ko-KR")}` : "";
      parent.createEl("p", { text: `${label} · ${matching.length}개${time}`, cls: "mia-muted" });
    }
    const actions = parent.createDiv({ cls: "mia-inline-actions" });
    const disabled = !ids.some(id => this.plugin.index.questionById(id));
    const recall = actions.createEl("button", { text: "기한·상한 무시하고 지금 시험 보기", cls: "mod-cta" });
    recall.disabled = disabled;
    recall.addEventListener("click", () => this.startReview(ids, "recall", true));
    const browse = actions.createEl("button", { text: "암기 모드로 보기" });
    browse.disabled = disabled;
    browse.addEventListener("click", () => this.startReview(ids, "browse"));
  }

  private watchMemorizationMarks(refresh: () => void): void {
    this.renderComponent?.register?.(this.plugin.subscribeMemorizationMarks?.(refresh)
      ?? this.plugin.memorizationMarks.subscribe(refresh));
    refresh();
  }

  private renderMarkedRestart(actions: HTMLElement, restart: HTMLButtonElement): void {
    let button: HTMLButtonElement | undefined;
    const remaining = () => this.plugin.memorizationMarks.markedIds(this.sessionSeed.filter(id => this.plugin.index.questionById(id)));
    this.watchMemorizationMarks(() => {
      const count = remaining().length;
      restart.toggleClass("mod-cta", count === 0);
      if (!count) {
        if (button && actions.ownerDocument.activeElement === button) restart.focus({ preventScroll: true });
        button?.remove();
        button = undefined;
        return;
      }
      if (!button) {
        button = actions.createEl("button", { type: "button", cls: "mod-cta mia-marked-restart" });
        actions.insertBefore(button, restart);
        button.addEventListener("click", () => {
          const ids = remaining();
          if (ids.length) this.startReview(ids, "browse");
        });
      }
      button.setText(`표시한 문제만 다시 암기 (남은 ${count}개)`);
    });
  }

  private renderCardMark(parent: HTMLElement, id: string): void {
    const button = parent.createEl("button", { type: "button", attr: { "data-action": "memorization-mark" } });
    this.watchMemorizationMarks(() => {
      const marked = this.plugin.memorizationMarks.isMarked(id);
      button.setText(marked ? "표시됨 ✓" : "암기 표시");
      button.setAttr("aria-pressed", String(marked));
    });
    button.addEventListener("click", () => {
      const marks = this.plugin.memorizationMarks;
      void marks.setMarked(id, !marks.isMarked(id)).catch(error => new Notice(memorizationMarkSaveError(error)));
    });
  }

  private renderStudyUtilities(dock: HTMLElement, previous: HTMLButtonElement, next: HTMLButtonElement, id: string): void {
    if (!this.readOnlyBrowse && this.undoFeedback && this.lastRated) {
      const feedback = dock.createDiv({ cls: "mia-undo-feedback" });
      if (this.undoFeedbackEnterPending) {
        feedback.addClass("mia-undo-feedback-enter");
        this.undoFeedbackEnterPending = false;
      }
      const status = feedback.createEl("span", { text: this.undoFeedback });
      status.setAttr("role", "status"); status.setAttr("aria-live", "polite");
      // The undo button (and its U shortcut) lives once, in the utility row below.
    }
    const utility = dock.createDiv({ cls: "mia-dock-utility mia-thumb-navigation" });
    if (this.readOnlyBrowse && this.plugin.memorizationMarks) this.renderCardMark(utility, id);
    const back = utility.createEl("button", { text: "← 이전", cls: "mia-thumb-previous" });
    back.disabled = previous.disabled;
    back.addEventListener("click", () => previous.click());
    if (!this.readOnlyBrowse && this.lastRated) {
      this.renderUndoButton(utility, "mia-dock-undo");
    } else if (!this.readOnlyBrowse) {
      const help = utility.createEl("button", { text: "조작 안내", cls: "mia-controls-help" });
      help.addEventListener("click", () => this.plugin.modalOpenGuard.open(dialogKey("study-controls"), () => new StudyControlsModal(this.app)));
    }
    const forward = utility.createEl("button", { text: "다음 →", cls: "mia-thumb-next" });
    forward.setAttr("aria-label", "평가 없이 다음 문제");
    forward.addEventListener("click", () => next.click());
    dock.createEl("p", { text: this.readOnlyBrowse ? "평가 없이 보기 · ← → 이동" : "Space 정답 · 1–4 평가 · ← → 이동 · U 취소", cls: "mia-shortcut-hint" });
    dock.createEl("p", { text: "화면 왼쪽에서 오른쪽으로 쓸면 뒤로가기 · 문제 이동은 버튼으로", cls: "mia-touch-hint" });
  }

  private renderUndoButton(parent: HTMLElement, cls?: string): void {
    const undo = parent.createEl("button", { text: "직전 평가 취소", ...(cls ? { cls } : {}) });
    undo.disabled = this.isMutatingReview;
    undo.setAttr("aria-keyshortcuts", "U");
    undo.setAttr("aria-label", "직전 평가 취소. 저장 전 복습 기록으로 되돌리기");
    undo.addEventListener("click", () => void this.undoLastRating());
    this.studyShortcuts.set("u", undo);
  }

  private handleStudyShortcut(event: KeyboardEvent): void {
    if (this.route !== "study" || this.isMutatingReview || this.editingSessionQuestion || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false']), a")) return;
    // Space keeps activating a focused button or summary in every mode.
    if (event.key === " " && target?.closest?.("button, summary")) return;
    // Korean input sends "ㅕ" for U; retain the shortcut across keyboard layouts.
    const key = event.code === "KeyU" ? "u" : event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (this.readOnlyBrowse && [" ", "1", "2", "3", "4", "u"].includes(key)) { event.preventDefault(); return; }
    const button = this.studyShortcuts.get(key);
    if (!button || button.disabled) return;
    event.preventDefault();
    button.click();
  }

  private renderKeywordSection(
    parent: HTMLElement,
    title: string,
    keywords: KeywordReference[],
    sourcePath: string,
  ): void {
    const section = parent.createDiv({ cls: "mia-keyword-section" });
    section.createEl("h3", { text: title });
    const list = section.createDiv({ cls: "mia-keyword-chips" });
    if (!keywords.length) {
      list.createSpan({ text: "없음", cls: "mia-muted" });
      return;
    }
    for (const keyword of keywords) {
      const button = list.createEl("button", { text: keyword.label });
      button.setAttr("aria-label", `${keyword.label} 의미 보기`);
      button.addEventListener("click", () => this.plugin.showKeywordMeaning(keyword.target, keyword.label, sourcePath));
    }
  }

  /** 계산·응용·예외형 문제에서 같은 핵심 키워드의 정의형·원리형 문제를 다음 순서로 끼워 넣는 버튼. */
  private renderFoundationLadder(parent: HTMLElement, question: QuestionRecord & { id: string }): void {
    const foundations = foundationQuestions(question, this.plugin.index.registered);
    if (!foundations.length) return;
    const pending = foundations.filter(item => !this.queue.includes(item.id));
    const ladder = parent.createDiv({ cls: "mia-ladder" });
    const button = ladder.createEl("button", {
      text: pending.length ? `기초 정의·원리 먼저 짚기 (${pending.length}문제)` : "기초 정의·원리 문제가 이미 학습에 포함됨",
      cls: "mia-ladder-button",
    });
    button.disabled = !pending.length || this.isMutatingReview;
    button.title = foundations.map(item => `${item.questionType} · ${item.heading}`).join("\n");
    button.addEventListener("click", () => this.insertFoundationQuestions(pending.map(item => item.id)));
  }

  /** 추천 문제의 `다음 순서에 추가`와 같은 규칙으로 여러 문제를 차례대로 끼워 넣는다. */
  private insertFoundationQuestions(ids: string[]): void {
    if (this.reviewSavePending()) return;
    const existing = ids.filter(id => this.plugin.index.questionById(id));
    const reviewingHistory = this.session.reviewingHistory();
    const inserted = this.session.insertQuestions(existing, reviewingHistory);
    if (!inserted.length) return;
    this.app.workspace.requestSaveLayout();
    this.saveStudyPosition();
    new Notice(reviewingHistory
      ? `기초 문제 ${inserted.length}개를 현재 학습의 마지막 순서에 추가했습니다.`
      : `기초 문제 ${inserted.length}개를 다음 순서에 추가했습니다.`);
    this.render();
  }

  /** 정답을 보기 전에 떠오르는 핵심어·식을 적어 보는 칸. 메모리에만 두고 저장하지 않는다. */
  private renderRecallDraft(parent: HTMLElement, key: string): void {
    const details = parent.createEl("details", { cls: "mia-recall-draft" });
    details.open = this.recallDraftOpen || Boolean(this.recallDrafts.get(key));
    const summary = details.createEl("summary", { text: "생각나는 핵심어 적어 보기" });
    // 다시 그릴 때 펼침 상태가 복원되며 생기는 toggle에서는 포커스를 옮기지 않는다(휴대폰 키보드가 카드마다 뜨지 않게).
    let userToggled = false;
    summary.addEventListener("click", () => { userToggled = true; });
    const input = details.createEl("textarea", { cls: "mia-recall-draft-input" });
    input.setAttr("aria-label", "백지 인출 초안");
    input.setAttr("placeholder", "떠오르는 핵심어·식을 적고 정답을 확인하세요. 저장되지 않습니다.");
    input.setAttr("aria-keyshortcuts", "Control+Enter Meta+Enter");
    input.rows = 3;
    input.value = this.recallDrafts.get(key) ?? "";
    input.addEventListener("input", () => {
      if (input.value) this.recallDrafts.set(key, input.value);
      else this.recallDrafts.delete(key);
    });
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
      event.preventDefault();
      this.revealAnswer();
    });
    details.addEventListener("toggle", () => {
      this.recallDraftOpen = details.open;
      if (userToggled && details.open) input.focus({ preventScroll: true });
      userToggled = false;
    });
    details.createEl("p", { text: "Ctrl·⌘+Enter로 정답 보기. 정답을 열면 적은 내용을 이 문제의 키워드와 대조합니다.", cls: "mia-muted" });
  }

  /** 초안에 핵심·보조 키워드가 들어 있는지 정답 위에 보여 준다. */
  private renderRecallCoverage(parent: HTMLElement, key: string, question: QuestionRecord): void {
    const draft = this.recallDrafts.get(key) ?? "";
    const coverage = keywordCoverage(draft, question.coreKeywords, question.subKeywords);
    if (!draft.trim()) return;
    const box = parent.createDiv({ cls: "mia-recall-coverage" });
    box.setAttr("role", "group");
    box.setAttr("aria-label", "초안 키워드 대조");
    const chips = (title: string, items: KeywordCoverageItem[]) => {
      if (!items.length) return;
      const row = box.createDiv({ cls: "mia-recall-coverage-row" });
      row.createEl("strong", { text: `${title} ${items.filter(item => item.hit).length}/${items.length} 포함` });
      const list = row.createDiv({ cls: "mia-recall-coverage-chips" });
      for (const item of items) {
        list.createSpan({ text: `${item.hit ? "✓" : "✗"} ${item.label}`, cls: item.hit ? "mia-recall-hit" : "mia-recall-miss" });
      }
    };
    if (coverage) {
      chips("핵심 키워드", coverage.core);
      chips("보조 키워드", coverage.sub);
    } else box.createDiv({ text: "이 문제에는 대조할 키워드가 없습니다.", cls: "mia-muted" });
    const mine = box.createEl("details", { cls: "mia-recall-draft-view" });
    mine.createEl("summary", { text: "내 초안 보기" });
    mine.createEl("p", { text: draft, cls: "mia-recall-draft-text" });
  }

  private revealAnswer(): void {
    if (this.isMutatingReview || this.closed || this.route !== "study" || this.answerVisible) return;
    this.answerClock?.stop();
    this.answerVisible = true;
    this.answerRevealPending = true;
    this.app.workspace.requestSaveLayout();
    this.saveStudyPosition();
    this.render();
    this.contentEl.focus({ preventScroll: true });
  }

  private skipQuestion(): void {
    if (this.isMutatingReview) return;
    const id = this.queue[this.queueIndex];
    if (id && !this.ratedAt(this.queueIndex)) this.sessionSkipped.add(id);
    this.resetAnswerClock();
    this.queueIndex += 1;
    this.answerVisible = this.session.answerVisibleAt(this.queueIndex);
    this.refreshLearningQueue();
    this.app.workspace.requestSaveLayout();
    this.saveStudyPosition();
    this.render();
    this.contentEl.focus({ preventScroll: true });
  }

  private renderReviewSaveStatus(enter = false): void {
    const status = this.contentEl.createEl("p", { text: this.reviewSaveMessage, cls: "mia-muted mia-save-status" });
    if (enter) status.addClass("mia-save-status-enter");
    status.setAttr("role", "status");
    status.setAttr("aria-live", "polite");
  }

  private beginReviewSave(message: string): void {
    this.savingReviewCheckpoint = this.reviewCheckpoint().reviewCheckpoint;
    this.isMutatingReview = true;
    this.autoAdvance?.pause();
    this.reviewSaveMessage = message;
    this.contentEl.setAttr("aria-busy", "true");
    this.renderReviewSaveStatus(true);
  }

  private endReviewSave(): void {
    this.savingReviewCheckpoint = undefined;
    this.isMutatingReview = false;
    this.autoAdvance?.resume();
    this.reviewSaveMessage = "";
    if (!this.closed) {
      this.contentEl.setAttr("aria-busy", "false");
      this.contentEl.querySelector(".mia-save-status")?.remove();
    }
  }

  private renderRatings(parent: HTMLElement, question: QuestionRecord & { id: string }): void {
    const ratings = parent.createDiv({ cls: "mia-ratings" });
    if (this.answerEnter) ratings.addClass("mia-ratings-enter");
    const buttons: HTMLButtonElement[] = [];
    const renderedIndex = this.queueIndex;
    const expected = this.sessionSavedStates.has(question.id)
      ? this.sessionSavedStates.get(question.id)
      : this.plugin.store.getReview(question.id);
    const baseline = this.session.ratingBaseline(renderedIndex, this.plugin.store.getReview(question.id));
    // 다시 열기 전에 평가했거나 지나온 위치는 평가 전 상태가 없어 대체할 수 없으므로, 나중 평가가 있을 때처럼 막는다.
    const lockedBeforeReopen = this.lockedBeforeReopen(this.queueIndex);
    const hasLaterAttempt = lockedBeforeReopen
      || this.session.ratedIndices().some(index => index > this.queueIndex && this.queue[index] === question.id);
    const scheduler = this.plugin.fsrs;
    const previewAt = new Date();
    for (const preview of scheduler.preview(baseline, previewAt, question.id)) {
      const button = ratings.createEl("button");
      button.dataset.grade = String(preview.grade);
      button.setAttr("aria-keyshortcuts", String(preview.grade));
      this.studyShortcuts.set(String(preview.grade), button);
      const interval = formatInterval(preview.due, preview.scheduledDays, preview.fixedIntervalMinutes, previewAt);
      button.setAttr("aria-label", `${GRADE_LABELS[preview.grade]} · 다음 복습 ${interval} · ${GRADE_HINTS[preview.grade]}`);
      button.setAttr("title", GRADE_HINTS[preview.grade]);
      buttons.push(button);
      button.disabled = hasLaterAttempt || this.isMutatingReview;
      button.createEl("strong", { text: GRADE_LABELS[preview.grade] });
      button.createEl("small", { text: interval });
      button.createEl("kbd", { text: String(preview.grade), cls: "mia-grade-key" }).setAttr("aria-hidden", "true");
      button.addEventListener("click", async () => {
        if (this.readOnlyBrowse || this.isMutatingReview || hasLaterAttempt || this.closed
          || this.queueIndex !== renderedIndex || this.queue[this.queueIndex] !== question.id) return;
        buttons.forEach((item) => { item.disabled = true; });
        const ratedIndex = this.queueIndex;
        const queueBefore = [...this.queue];
        const expectedResume = JSON.stringify(this.plugin.studyUi.resume);
        const expectedResumeRevision = this.plugin.studyUi.resumeRevision;
        this.beginReviewSave("평가 저장 중…");
        try {
          const now = new Date();
          if (expected?.card.last_review && Date.parse(expected.card.last_review) > now.getTime()) {
            throw new Error("기기 시간이 직전 평가보다 이전입니다. 날짜와 시간을 확인한 뒤 다시 평가하세요.");
          }
          const state = this.plugin.fsrs.rate(baseline, preview.grade, now, question.id,
            this.sessionAttempts.has(ratedIndex) ? expected?.history.at(-1)?.answer_ms : this.answerClock?.stop());
          const due = new Date(state.card.due);
          const currentInterval = formatInterval(due, state.card.scheduled_days,
            preview.fixedIntervalMinutes === undefined ? undefined : (due.getTime() - now.getTime()) / 60000, now);
          if (this.plugin.fsrs === scheduler && currentInterval !== interval) {
            this.endReviewSave();
            this.render();
            new Notice("시간 경과로 다음 복습 간격이 바뀌었습니다. 새 간격을 확인한 뒤 다시 평가해 주세요.");
            return;
          }
          await this.plugin.store.setReview(question.id, state, { state: expected });
          if (!isLeech(expected) && isLeech(state)) {
            new Notice(`자주 틀리는 문제입니다(${LEECH_LAPSES}번 잊음). 문제를 나누거나 정답을 고쳐 보세요.`);
          }
          this.session.recordRating({ index: ratedIndex, id: question.id, grade: preview.grade, baseline, state, queueBefore });
          this.showUndoFeedback(GRADE_LABELS[preview.grade]);
          this.answerVisible = this.session.answerVisibleAt(this.queueIndex);
          this.endReviewSave();
          this.refreshLearningQueue();
          if (!this.closed) this.app.workspace.requestSaveLayout();
          this.saveStudyPosition(expectedResume, expectedResumeRevision);
          if (!this.closed) {
            this.render();
            this.contentEl.focus({ preventScroll: true });
          }
        } catch (error) {
          this.endReviewSave();
          new Notice(`복습 기록 저장 실패: ${errorMessage(error)}`);
          this.render();
        }
      });
    }
    if (lockedBeforeReopen && !this.sessionAttempts.has(this.queueIndex)) parent.createEl("p", { text: "학습을 다시 열기 전에 지나온 문제라 다시 평가할 수 없습니다.", cls: "mia-muted" });
    else if (hasLaterAttempt && !lockedBeforeReopen) parent.createEl("p", { text: "이 문제는 이후 학습 단계에서 다시 평가했습니다. 최신 평가를 취소한 뒤 수정할 수 있습니다.", cls: "mia-muted" });
  }

  private async undoLastRating(): Promise<void> {
    if (this.readOnlyBrowse) return;
    const target = this.session.undoTarget();
    if (!target || this.isMutatingReview || this.closed) return;
    const { snapshot, baseline } = target;
    const expectedResume = JSON.stringify(this.plugin.studyUi.resume);
    const expectedResumeRevision = this.plugin.studyUi.resumeRevision;
    this.beginReviewSave("평가 취소 중…");
    this.clearResultPopup();
    try {
      if (baseline) await this.plugin.store.setReview(snapshot.id, baseline, { state: snapshot.savedState });
      else await this.plugin.store.removeReview(snapshot.id, { state: snapshot.savedState });
      this.session.applyUndo(snapshot);
      this.answerVisible = true;
      this.undoFeedback = "";
      this.undoFeedbackEnterPending = false;
      this.resultShown = false;
      this.endReviewSave();
      if (!this.closed) this.app.workspace.requestSaveLayout();
      this.saveStudyPosition(expectedResume, expectedResumeRevision);
      new Notice("직전 평가를 취소했습니다.");
      if (!this.closed) {
        this.render();
        this.contentEl.focus({ preventScroll: true });
      }
    } catch (error) {
      this.endReviewSave();
      new Notice(`평가 취소 저장 실패: ${errorMessage(error)}`);
    }
  }

  private moveToQuestion(index: number): void {
    if (this.isMutatingReview) return;
    this.resetAnswerClock();
    const forward = index > this.queueIndex;
    this.queueIndex = Math.max(0, Math.min(index, this.queue.length));
    this.answerVisible = this.session.answerVisibleAt(this.queueIndex);
    if (forward) this.refreshLearningQueue();
    this.app.workspace.requestSaveLayout();
    this.saveStudyPosition();
    this.render();
    this.contentEl.focus({ preventScroll: true });
  }

  private refreshLearningQueue(): Date | null {
    if (this.readOnlyBrowse) return null;
    // Give every selected card its first turn in the requested order before
    // reinserting learning steps from this session.
    if (this.focusedReview && this.queueIndex < Math.min(this.sessionSeed.length, this.queue.length)) return null;
    const scope = [...new Set([...this.sessionSeed, ...this.queue])].filter((id) => this.plugin.index.questionById(id));
    const plan = planLearningQueue(this.queue, this.queueIndex, scope, this.plugin.store.reviews, this.sessionSkipped, new Date(), this.plugin.store.settings.studyManagement.learnAheadMinutes * 60_000);
    // 이전 문제를 다시 보는 동안 평가한 위치가 밀리지 않게 한다.
    if (this.queueIndex >= this.session.restoredFrontier && !this.session.ratedIndices().some(index => index >= this.queueIndex)) this.queue = plan.queue;
    return plan.nextDue;
  }

  /** 다시 열기 전에 평가했거나 지나온 위치. 평가 전 상태가 없어 다시 평가하지 않는다. */
  private lockedBeforeReopen(index: number): boolean {
    return this.session.restoredAttempts.has(index) || index < this.session.restoredFrontier;
  }

  /** 이번 세션에서 이 위치를 평가했는지. 위치 기록이 없는 옛 기록에서는 다시 열 때 지나온 위치를 평가한 것으로 본다. */
  private ratedAt(index: number): boolean {
    return this.session.isRatedPosition(index) || index < this.session.restoredFrontier;
  }

  private clearAnswerInterval(): void {
    this.answerTickGeneration += 1;
    this.autoAdvance?.detach();
    if (this.answerTimer !== null) clearInterval(this.answerTimer);
    this.answerTimer = null;
    this.answerTimerEl = null;
  }

  private resetAnswerClock(): void {
    if (this.answerTimerSuspended && !this.contentEl.ownerDocument.hidden) this.answerTimerSuspended = false;
    this.clearAnswerInterval();
    this.answerClock = null;
    this.answerClockKey = "";
    this.autoAdvance?.reset();
    this.autoAdvance = null;
  }

  private renderAnswerTimer(parent: HTMLElement, id: string): void {
    // 평가한 위치와 다시 열기 전에 지나온 위치에서는 시간을 재거나 자동 평가하지 않는다.
    if (this.readOnlyBrowse || this.ratedAt(this.queueIndex)) {
      this.resetAnswerClock();
      return;
    }
    const key = `${this.queueIndex}:${id}`;
    if (key !== this.answerClockKey) {
      this.resetAnswerClock();
      // Answer already shown (restore/undo): the recall time is unknown, so show and record nothing.
      this.answerClockKey = key;
      if (!this.answerVisible) this.answerClock = new AnswerClock(this.answerTimerSuspended || studyTimerBlocked(this.contentEl.ownerDocument));
    }
    const appearance = this.plugin.studyUi.appearance;
    if (appearance.answerTimer && this.answerClock) {
      this.answerTimerEl = parent.createSpan({ cls: "mia-answer-timer" });
      this.updateAnswerTimer();
    }
    const seconds = (this.answerVisible ? appearance.autoAnswerSeconds : appearance.autoQuestionSeconds) ?? 0;
    if (seconds > 0 && (this.answerVisible || this.answerClock)) {
      this.autoAdvance ??= new StudyAutoAdvance();
      this.autoAdvance.render(parent, `${key}:${this.answerVisible}`, seconds);
    } else {
      this.autoAdvance?.reset();
      this.autoAdvance = null;
    }
    const generation = this.answerTickGeneration;
    const answerVisible = this.answerVisible;
    if (this.autoAdvance || this.answerClock?.running) {
      this.answerTimer = setInterval(() => {
        if (generation !== this.answerTickGeneration || this.closed || this.isMutatingReview || this.editingSessionQuestion
          || this.route !== "study" || `${this.queueIndex}:${this.queue[this.queueIndex]}` !== key
          || this.answerVisible !== answerVisible) return;
        this.syncAnswerClock();
        const advance = this.autoAdvance?.tick();
        this.updateAnswerTimer();
        if (!advance) return;
        this.clearAnswerInterval();
        if (!answerVisible) this.revealAnswer();
        else if (this.plugin.studyUi.appearance.autoAnswerAction === "again") this.studyShortcuts.get("1")?.click();
        else this.skipQuestion();
      }, 1000);
    }
  }

  private syncAnswerClock(): void {
    // 학습 중 문제 편집 창이 열려 있는 동안은 답변 시간을 세지 않는다.
    if (this.answerTimerSuspended || this.editingSessionQuestion || studyTimerBlocked(this.contentEl.ownerDocument)) this.answerClock?.pause();
    else this.answerClock?.resume(false);
  }

  private resumeStudyTimers(): void {
    if (this.closed || this.contentEl.ownerDocument.hidden) return;
    this.answerTimerSuspended = false;
    if (this.editingSessionQuestion) return;
    this.syncAnswerClock();
    this.autoAdvance?.resume();
  }

  private updateAnswerTimer(): void {
    if (this.closed || !this.answerTimerEl || !this.answerClock) return;
    const seconds = Math.floor(this.answerClock.milliseconds / 1000);
    this.answerTimerEl.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}${seconds >= MAX_ANSWER_SECONDS ? "+" : ""}`);
    this.answerTimerEl.setAttr("aria-label", `떠올린 시간 ${seconds}초`);
  }

  private studyResult(): StudyResult {
    return summarizeStudySession({ queue: this.queue, grades: this.sessionGrades, skipped: this.sessionSkipped,
      startedAt: this.sessionStartedAt, now: () => Date.now(), reviewFor: id => this.plugin.store.getReview(id) });
  }

  private restartSession(): void {
    const seed = [...this.sessionSeed];
    const mode = this.sessionMode;
    this.startReview(seed, mode, this.focusedReview);
  }

  /** 학습 중에는 휴대폰 쓸기와 같이 학습을 시작한 화면으로, 그 밖에는 이 탭의 이전 화면으로 돌아간다. */
  private goBack(): void {
    if (this.route === "study") { this.returnToSessionOrigin(); return; }
    const history = (this.leaf as unknown as { history?: { back?: () => unknown; backHistory?: unknown[] } }).history;
    // Obsidian 탭 기록(비공개 API)이 없거나 비어 있으면 아무것도 하지 않는다.
    if (typeof history?.back !== "function" || (Array.isArray(history.backHistory) && history.backHistory.length === 0)) return;
    if (this.reviewSavePending()) return;
    this.flushReadingPosition();
    reportUiFailure(Promise.resolve(history.back()));
  }

  private returnToSessionOrigin(): void {
    this.navigate(this.sessionOrigin === "study" ? "dashboard" : this.sessionOrigin);
  }
}

/** Open state of every <details> keyed by its class, summary text and order, so a redraw keeps panels open. */
function detailsKeys(root: HTMLElement): Array<[string, HTMLDetailsElement]> {
  const seen = new Map<string, number>();
  return Array.from(root.querySelectorAll<HTMLDetailsElement>("details")).map(details => {
    const base = `${details.className || ""}|${details.querySelector?.(":scope > summary")?.textContent ?? ""}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return [`${base}|${count}`, details];
  });
}

function readDetailsState(root: HTMLElement): Map<string, boolean> | null {
  if (typeof root.querySelectorAll !== "function") return null;
  return new Map(detailsKeys(root).map(([key, details]) => [key, Boolean(details.open)]));
}

function restoreDetailsState(root: HTMLElement, state: Map<string, boolean>): void {
  for (const [key, details] of detailsKeys(root)) {
    const open = state.get(key);
    if (open !== undefined && details.open !== open) details.open = open;
  }
}
