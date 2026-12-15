import { reportUiFailure } from "./error-message";
import { Component, Notice, Platform } from "obsidian";
import { QUESTION_TYPES, type QuestionType } from "../core/models";
import { countReviewFilters, nextQuestionQueryChange, orderByQuestionNumber, type QuestionSort, type ReviewFilter, queryQuestions } from "../core/question-query";
import { memorizationMarkSaveError } from "../services/memorization-mark-store";
import { openEditorWithNotice } from "./editor-notice";
import { errorMessage } from "./error-message";
import { fadeInElement, slideInList, type ListMotion } from "./nav-glide";
import { QuestionDetailView, type RegisteredQuestion } from "./question-detail-view";
import { renderQuestionHeading, renderQuestionRow } from "./question-row";
import type { StudyPageContext } from "./study-page-context";
import { bindSearchInput } from "./search-input";
import { dialogKey } from "./modal-open-guard";
import { MemorizationChoiceModal } from "./memorization-choice-modal";

const QUESTION_PAGE_SIZE = 50;

/** Quick state filters above the list. They set the same review filter as the dropdown below. */
const STATUS_CHIPS: ReadonlyArray<{ review: ReviewFilter; label: string }> = [
  { review: "all", label: "전체" },
  { review: "due", label: "오늘 복습" },
  { review: "new", label: "학습 전" },
  { review: "weak", label: "▲ 취약" },
];

const WEAK_SORT_NOTE = "못 암기와 애매 문제를 복습 지연 시간까지 반영한 긴급도 순으로 표시합니다.";

/** Search, filter and paging choices; kept across visits to the page. */
export class QuestionListState {
  text = "";
  subject = "all";
  type: "all" | QuestionType = "all";
  review: ReviewFilter = "all";
  keyword = "";
  /** 키워드 카드에서 들어왔을 때의 키워드 묶음 키. 키워드 칸을 고치면 비워 이름 검색으로 돌아간다. */
  keywordKey = "";
  markedOnly = false;
  sort: QuestionSort = "review";
  page = 0;
  candidateLimit = 100;
  /** The question open in the side panel (wide panes only). */
  selectedId: string | null = null;
  lastRenderedPanelId: string | undefined = undefined;
  /** The panel control last used, by its `data-action` (or "title"); kept across re-renders and dialogs. */
  panelFocus: string | null = null;
  /** The panel body's scroll position for the selected question; reset when the selection changes. */
  panelScroll: { id: string; top: number } | null = null;

  /** Opens the list on one review state; clears the other filters and starts from the first page. */
  show(review: ReviewFilter, subject = "all"): void {
    this.text = "";
    this.keyword = "";
    this.keywordKey = "";
    this.markedOnly = false;
    this.type = "all";
    // Weak questions come most-urgent first, the order the former weak-question page used.
    this.sort = review === "weak" ? "weak" : "review";
    this.review = review;
    this.subject = subject;
    this.selectedId = null;
    this.page = 0;
  }

  showKeyword(keyword: string, key = ""): void {
    this.show("all");
    this.keyword = keyword;
    this.keywordKey = key;
  }
}

export interface SessionEditTarget {
  id: string;
  /** Scroll to and focus the target on this render. */
  focus: boolean;
  returnToStudy(): void;
}

/**
 * The question library page. The editing target, when present, is the
 * question the learner opened for editing from an active session.
 */
/** 동작 줄이기 설정이면 페이지 넘김 스크롤도 바로 이동한다. */
function prefersReducedMotion(element: HTMLElement): boolean {
  return Boolean(element.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function renderQuestionsPage(ctx: StudyPageContext, scroller: HTMLElement, state: QuestionListState, editTarget: SessionEditTarget | null): (() => void) | undefined {
  const updateMark = (id: string) => {
    const marks = ctx.plugin.memorizationMarks;
    void marks.setMarked(id, !marks.isMarked(id)).catch(error => new Notice(memorizationMarkSaveError(error)));
  };
  const markOptions = (id: string) => ctx.plugin.memorizationMarks
    ? { mark: { marked: ctx.plugin.memorizationMarks.isMarked(id), toggle: () => updateMark(id) } }
    : {};
  const { hesitationFilter } = ctx.plugin.studyUi.features;
  if (!hesitationFilter && state.review === "hesitant") {
    state.review = "all";
    state.page = 0;
  }
  // The list column and the detail side panel sit side by side on wide panes.
  const layout = scroller.createDiv({ cls: "mia-questions-layout" });
  const root = layout.createDiv({ cls: "mia-questions-main" });
  const panel = layout.createEl("aside", { cls: "mia-detail-panel", attr: { "aria-label": "문제 상세" } });
  if (editTarget) {
    const selected = root.createDiv({ cls: "mia-session-edit-target" });
    selected.dataset.questionId = editTarget.id;
    selected.setAttr("role", "region");
    selected.setAttr("aria-label", "학습 중인 원본 문제 편집");
    selected.createEl("p", { text: "현재 학습 문제 · 기존 검색·필터·정렬은 유지됩니다. 이 항목만 필터와 관계없이 표시합니다." });
    selected.createEl("button", { text: "진행 중인 학습으로 돌아가기" }).addEventListener("click", () => editTarget.returnToStudy());
    const current = ctx.plugin.index.questionById(editTarget.id);
    if (current) renderQuestionRow(ctx, selected, current, ctx.component, markOptions(current.id));
    else selected.createEl("p", { text: "원본 문제를 찾을 수 없습니다. 삭제 또는 ID 충돌 여부를 확인하세요.", cls: "mia-warning" });
    selected.tabIndex = -1;
    if (editTarget.focus) {
      selected.scrollIntoView({ block: "start" });
      selected.focus({ preventScroll: true });
    }
  }
  const topbar = root.createDiv({ cls: "mia-questions-topbar" });
  const statusChips = topbar.createDiv({ cls: "mia-status-chips" });
  const pageActions = topbar.createDiv({ cls: "mia-page-actions" });
  pageActions.createEl("button", { text: "질문 추가", cls: "mod-cta" }).addEventListener("click", () =>
    openEditorWithNotice("질문 추가", () => ctx.plugin.openManagedQuestionEditor()));
  const filterPanel = root.createEl("details", { cls: "mia-filter-panel" });
  filterPanel.open = !Platform.isMobile;
  filterPanel.createEl("summary", { text: "검색·필터·정렬" });
  const toolbar = filterPanel.createDiv({ cls: "mia-toolbar mia-filter-toolbar" });
  const search = toolbar.createEl("input", { type: "search", placeholder: "질문, 정답, 과목, 키워드 검색", attr: { "aria-label": "질문 검색" } });
  search.value = state.text;
  // 휴대폰 2열 격자에서 글 입력칸 두 개(전체 폭)가 붙고 선택 칸 넷이 2×2로 맞도록 키워드 필터를 검색 바로 뒤에 둔다.
  const keyword = toolbar.createEl("input", { type: "search", placeholder: "키워드만 필터", attr: { "aria-label": "키워드 필터" } });
  keyword.value = state.keyword;
  const registered = ctx.plugin.index.registered;
  const subject = toolbar.createEl("select", { attr: { "aria-label": "과목 필터" } });
  subject.createEl("option", { text: "전체 과목", value: "all" });
  const subjects = [...new Set([
    ...ctx.plugin.listSubjects(),
    ...registered.map((question) => question.subject),
  ])].sort((a, b) => a.localeCompare(b, "ko"));
  subjects.forEach((item) => subject.createEl("option", { text: item, value: item }));
  subject.value = state.subject;
  const type = toolbar.createEl("select", { attr: { "aria-label": "문제 유형 필터" } });
  type.createEl("option", { text: "전체 유형", value: "all" });
  QUESTION_TYPES.forEach((item) => type.createEl("option", { text: item, value: item }));
  type.value = state.type;
  const review = toolbar.createEl("select", { attr: { "aria-label": "복습 상태 필터" } });
  const reviewOptions: Array<[ReviewFilter, string]> = [
    ["all", "전체 상태"], ["due", "오늘 복습"], ["new", "학습 전"],
    ["again", "못 암기"], ["hard", "애매"], ["good", "암기"], ["easy", "너무 쉬움"],
    ["weak", "취약 문제"], ["leech", "자주 틀림"], ["hesitant", "떠올리기 지연"], ["stable", "기억 안정"], ["today", "오늘 평가"],
  ];
  for (const [value, label] of reviewOptions) {
    if (value !== "hesitant" || hesitationFilter) review.createEl("option", { text: label, attr: { value } });
  }
  review.value = state.review;
  const sort = toolbar.createEl("select", { attr: { "aria-label": "정렬" } });
  const sortOptions: Array<[QuestionSort, string]> = [
    ["review", "복습 우선"], ["number", "과목·Q번호순"], ["title", "문제명"], ["subject", "과목별"], ["type", "유형별"],
    ["created", "최근 생성"], ["updated", "최근 수정"], ["weak", "못 암기 우선"], ["ambiguous", "애매 우선"],
  ];
  sortOptions.forEach(([value, label]) => sort.createEl("option", { text: label, value }));
  sort.value = state.sort;

  const chips = root.createDiv({ cls: "mia-filter-chips" });
  const chipCounts = countReviewFilters(registered, ctx.plugin.store.reviews, ctx.plugin.fsrs, STATUS_CHIPS.map(({ review }) => review));
  /** One rule for the chips and the dropdown: weak reads most-urgent first, leaving it restores the default order. */
  const applyReview = (filter: ReviewFilter) => {
    state.review = filter;
    if (filter === "weak") state.sort = "weak";
    else if (state.sort === "weak") state.sort = "review";
    review.value = filter;
    sort.value = state.sort;
  };
  const setReviewFilter = (filter: ReviewFilter) => {
    applyReview(filter);
    state.page = 0;
    renderList("filter");
  };
  // Created once so a chip keeps keyboard focus (and its element) when the list re-renders.
  const statusChipButtons = STATUS_CHIPS.map(({ review: filter, label }) => {
    const chip = statusChips.createEl("button", { text: `${label} ${chipCounts.get(filter) ?? 0}`, cls: filter === "weak" ? "mia-chip-weak" : "" });
    chip.addEventListener("click", () => setReviewFilter(filter));
    return { filter, chip };
  });
  const markedChip = ctx.plugin.memorizationMarks ? statusChips.createEl("button", { type: "button", cls: "mia-marked-chip" }) : null;
  markedChip?.addEventListener("click", () => {
    state.markedOnly = !state.markedOnly;
    state.page = 0;
    renderList("filter");
  });
  const renderStatusChips = () => {
    for (const { filter, chip } of statusChipButtons) chip.setAttr("aria-pressed", String(state.review === filter));
  };
  const weakNote = root.createEl("p", { cls: "mia-muted mia-weak-note" });
  const resultBar = root.createDiv({ cls: "mia-result-bar" });
  const resultCount = resultBar.createSpan();
  if (Platform.isPhone) resultBar.appendChild(pageActions);
  const resultActions = resultBar.createDiv({ cls: "mia-inline-actions" });
  const testResults = resultActions.createEl("button", { text: "검색 결과 시험" });
  const browseResults = resultActions.createEl("button", { text: "검색 결과 암기" });
  // 보기 설정의 「암기 순서」와 같은 값이다. 순서대로면 Q번호 순으로 넘긴다.
  const browseOrder = resultActions.createEl("select", { cls: "mia-browse-order", attr: { "aria-label": "암기 순서" } });
  browseOrder.createEl("option", { text: "순서대로 (Q번호)", value: "sequential" });
  browseOrder.createEl("option", { text: "랜덤", value: "random" });
  browseOrder.value = ctx.plugin.studyUi.appearance.memorizationOrder;
  browseOrder.addEventListener("change", () => {
    if (browseOrder.value === "sequential" || browseOrder.value === "random") {
      ctx.plugin.studyUi.updateAppearance({ memorizationOrder: browseOrder.value });
    }
  });
  const interviewResults = Platform.isPhone ? null : resultActions.createEl("button", { text: "현재 목록으로 면접 연습" });
  const markedBrowse = markedChip ? resultActions.createEl("button", { type: "button", cls: "mia-mark-result" }) : null;
  const clearMarked = markedChip ? resultActions.createEl("button", { type: "button", cls: "mia-mark-result", text: "표시 해제" }) : null;
  const updateMarkActions = (ids: string[]) => {
    if (!markedChip || !markedBrowse || !clearMarked) return;
    markedChip.setText(`표시함 ${ids.length}`);
    markedChip.setAttr("aria-pressed", String(state.markedOnly));
    markedBrowse.hidden = clearMarked.hidden = ids.length === 0;
    markedBrowse.setText(`표시한 문제 암기 (${ids.length})`);
    markedBrowse.onclick = () => { if (ids.length) ctx.startReview(ids, "browse"); };
    clearMarked.onclick = () => {
      void ctx.plugin.memorizationMarks.clear(ids).catch(error => new Notice(memorizationMarkSaveError(error)));
    };
  };
  const list = root.createDiv({ cls: "mia-list" });
  const pagination = root.createDiv({ cls: "mia-pagination" });
  const renderChips = () => {
    chips.empty();
    const active: Array<[string, () => void]> = [];
    if (state.text) active.push([`검색: ${state.text}`, () => { state.text = ""; search.value = ""; }]);
    if (state.subject !== "all") active.push([`과목: ${state.subject}`, () => { state.subject = "all"; subject.value = "all"; }]);
    if (state.type !== "all") active.push([`유형: ${state.type}`, () => { state.type = "all"; type.value = "all"; }]);
    if (state.review !== "all") active.push([`상태: ${reviewOptions.find(([value]) => value === state.review)?.[1] ?? state.review}`, () => applyReview("all")]);
    if (state.markedOnly) active.push(["표시함만", () => { state.markedOnly = false; }]);
    if (state.keyword) active.push([`키워드: ${state.keyword}`, () => { state.keyword = ""; state.keywordKey = ""; keyword.value = ""; }]);
    for (const [label, clear] of active) {
      const chip = chips.createEl("button", { text: `${label} ×` });
      chip.addEventListener("click", () => { clear(); state.page = 0; renderList("filter"); (chips.querySelector<HTMLElement>("button") ?? search).focus({ preventScroll: true }); });
    }
    if (active.length > 1) {
      const reset = chips.createEl("button", { text: "필터 전체 해제", cls: "mod-warning" });
      reset.addEventListener("click", () => {
        state.text = ""; state.subject = "all"; state.type = "all";
        state.keyword = ""; state.keywordKey = ""; state.page = 0; state.markedOnly = false;
        applyReview("all");
        search.value = ""; subject.value = "all"; type.value = "all"; keyword.value = "";
        renderList("filter");
        search.focus({ preventScroll: true });
      });
    }
  };
  const listOwner = ctx.component;
  const fixedRenderCount = ctx.renders.length;
  let listComponent: Component | null = null;
  let panelComponent: Component | null = null;
  let panelRevision = 0;
  const markSelected = () => {
    for (const row of Array.from(list.children) as HTMLElement[]) {
      const selected = row.dataset.questionId === state.selectedId;
      row.toggleClass("mia-row-selected", selected);
      if (selected) row.setAttribute("aria-current", "true"); else row.removeAttribute("aria-current");
    }
  };
  const clearPanel = () => {
    panelRevision += 1;
    if (panelComponent) listOwner.removeChild(panelComponent);
    panelComponent = null;
    panel.inert = false;
    panel.empty();
  };
  const panelButtons = (): HTMLElement[] => Array.from(panel.querySelectorAll<HTMLElement>("button"));
  const actionOf = (target: EventTarget | null): string | null => {
    const element = target as HTMLElement | null;
    if (!element || !panel.contains(element)) return null;
    // 상태 변경 접기 칸의 제목(summary, data-action="status-summary")도 기억해 다시 그린 뒤 그 자리로 돌려준다.
    const summaryAction = element.closest?.<HTMLElement>("summary")?.dataset?.action;
    if (summaryAction) return summaryAction;
    return element.closest?.<HTMLElement>("button")?.dataset.action ?? "title";
  };
  /**
   * Puts focus back on the control last used, even after a re-render replaced it. A control that is
   * disabled now (a reset with nothing left to reset) hands focus to the nearest enabled one; the title is the fallback.
   */
  const restorePanelFocus = (title: HTMLElement) => {
    const wanted = state.panelFocus;
    if (wanted === null) return;
    // Never take focus from somewhere else: a dialog that is open, or an element outside this view (another pane's editor).
    const doc = panel.ownerDocument;
    const active = doc?.activeElement;
    if (doc?.querySelector?.(".modal-container")) return;
    if (active && active !== doc.body && !scroller.contains(active)) return;
    const buttons = panelButtons();
    // Still loading (no controls yet): the render that finishes will restore focus itself.
    if (!buttons.length) return;
    if (wanted === "status-summary") {
      const summary = Array.from(panel.querySelectorAll<HTMLElement>("summary")).find((element) => element.dataset?.action === wanted);
      (summary ?? title).focus({ preventScroll: true });
      return;
    }
    const target = buttons.find((button) => button.dataset.action === wanted);
    if (!target) { title.focus({ preventScroll: true }); return; }
    let control = target;
    if ((target as HTMLButtonElement).disabled) {
      const at = buttons.indexOf(target);
      control = buttons.map((button, index) => ({ button, distance: Math.abs(index - at) }))
        .filter(({ button }) => !(button as HTMLButtonElement).disabled)
        .sort((left, right) => left.distance - right.distance)[0]?.button ?? title;
    }
    // 다시 그리기 전에 사용하던 평가 버튼에 초점을 돌려줄 때만 접힌 칸을 연다.
    const statusPanel = control.closest?.<HTMLDetailsElement>(".mia-detail-status-panel");
    if (statusPanel) statusPanel.open = true;
    control.focus({ preventScroll: true });
  };
  const rememberFocus = (event: Event) => { const action = actionOf(event.target); if (action) state.panelFocus = action; };
  panel.addEventListener("focusin", rememberFocus);
  panel.addEventListener("pointerdown", rememberFocus);
  panel.addEventListener("scroll", (event: Event) => {
    const target = event.target as HTMLElement;
    if (state.selectedId && target.classList?.contains("mia-detail-scroll")) state.panelScroll = { id: state.selectedId, top: target.scrollTop };
  }, true);
  // On the page's own layout element (rebuilt every render), not the long-lived view root, so no stale listeners pile up.
  layout.addEventListener("focusin", (event: FocusEvent) => {
    if (!panel.contains(event.target as Node)) state.panelFocus = null;
  });
  /**
   * Obsidian's dialogs hand focus back to their opener when they close and the opener still exists. If the page was
   * re-rendered while a dialog was open (so the opener is gone), wait for that dialog to close, then restore once.
   */
  const restoreAfterDialog = (component: Component) => {
    const document = panel.ownerDocument;
    const view = document?.defaultView;
    if (!view?.MutationObserver || !panel.isConnected || !document.querySelector(".modal-container")) return;
    const observer = new view.MutationObserver(() => {
      if (document.querySelector(".modal-container")) return;
      observer.disconnect();
      const title = panel.querySelector<HTMLElement>(".mia-detail-title");
      if (panel.isConnected && title) restorePanelFocus(title);
    });
    observer.observe(document.body, { childList: true });
    component.register?.(() => observer.disconnect());
  };
  /** Fills the side panel with the shared detail body; the same actions and reset confirmation as the dialog. */
  const showPanel = async (question: RegisteredQuestion): Promise<void> => {
    const revision = ++panelRevision;
    if (panelComponent) listOwner.removeChild(panelComponent);
    const component = listOwner.addChild(new Component());
    panelComponent = component;
    // Local reads usually finish within a frame: keep the previous body (inert) and show the
    // loading line only if the read is slow, so switching questions does not flash the panel.
    panel.inert = true;
    const defaultView = panel.ownerDocument?.defaultView;
    const view = typeof defaultView?.setTimeout === "function" ? defaultView : null;
    const showLoading = () => {
      if (revision !== panelRevision) return;
      panel.empty();
      panel.createEl("p", { text: "상세를 불러오는 중입니다…", cls: "mia-muted" });
    };
    const loadingTimer = view ? view.setTimeout(showLoading, 150) : (showLoading(), undefined);
    if (loadingTimer !== undefined) component.register?.(() => view?.clearTimeout(loadingTimer));
    try {
      const source = await ctx.plugin.questionDetailSource(question);
      if (loadingTimer !== undefined) view?.clearTimeout(loadingTimer);
      // 읽는 동안 다른 탭으로 옮겨 이 패널이 화면에서 빠졌으면 그리지 않는다.
      if (revision !== panelRevision || !panel.isConnected) return;
      panel.inert = false;
      panel.empty();
      const questionChanged = question.id !== state.lastRenderedPanelId;
      const title = panel.createEl("h2", { cls: "mia-detail-title" });
      title.tabIndex = -1;
      const detail = new QuestionDetailView(ctx.app, source, {
        afterAction: () => {},
        // A saved rating or reset changes the store, which re-renders this page and rebuilds the panel
        // from `selectedId`; refetching here would run against the DOM that render is about to replace.
        afterMutation: () => {},
        openRelated: openRelated,
      }, ctx.plugin.modalOpenGuard);
      const rendering = detail.render(panel, title, component, () => revision === panelRevision && panel.isConnected);
      const body = panel.querySelector<HTMLElement>(".mia-detail-scroll");
      // 마크다운을 기다리기 전에 제목과 본문 진입을 시작해 깜빡임을 막는다.
      if (questionChanged) {
        fadeInElement(title);
        if (body) fadeInElement(body);
      }
      // 렌더를 기다리는 사이 동기화로 패널이 다시 그려져도 같은 문제를 새 진입으로 보지 않게 바로 기록한다.
      state.lastRenderedPanelId = question.id;
      await rendering;
      if (revision !== panelRevision || !panel.isConnected) return;
      if (questionChanged) {
        const actions = panel.querySelector<HTMLElement>(".mia-detail-actions");
        if (actions) fadeInElement(actions);
      }
      restorePanelFocus(title);
      if (body && state.panelScroll?.id === question.id) body.scrollTop = state.panelScroll.top;
      restoreAfterDialog(component);
    } catch (error) {
      if (loadingTimer !== undefined) view?.clearTimeout(loadingTimer);
      if (revision !== panelRevision) return;
      panel.inert = false;
      panel.empty();
      panel.createEl("p", { text: `상세를 열 수 없습니다: ${errorMessage(error)}`, cls: "mia-warning" });
    }
  };
  const showPanelPlaceholder = () => {
    clearPanel();
    panel.createEl("p", { text: "문제를 누르면 여기에 상세가 열립니다.", cls: "mia-detail-placeholder mia-muted" });
  };
  /** The stylesheet decides whether the panel is shown (wide pane, not a phone), so this follows it. */
  const panelVisible = (): boolean => !Platform.isPhone && panel.isConnected
    && panel.ownerDocument?.defaultView?.getComputedStyle(panel).display !== "none";
  /** Wide panes open the detail beside the list, moving focus to its title; narrow ones and phones keep the dialog. */
  const openDetail = (question: RegisteredQuestion): void => {
    if (!panelVisible()) { reportUiFailure(ctx.plugin.openQuestionDetail(question)); return; }
    state.panelFocus = "title";
    if (state.selectedId !== question.id) state.panelScroll = null;
    state.selectedId = question.id;
    markSelected();
    void showPanel(question);
  };
  let lastQuery: {
    key: string;
    version: object;
    reviews: typeof ctx.plugin.store.reviews;
    fsrs: typeof ctx.plugin.fsrs;
    queriedAt: number;
    expiresAt: number;
    offset: number;
    result: RegisteredQuestion[];
  } | undefined;
  const readQuery = (): RegisteredQuestion[] => {
    const { index, store, fsrs } = ctx.plugin;
    const reviews = store.reviews;
    const { dayStartsAt } = store.settings.studyManagement;
    const version = index.registeredVersion;
    const now = new Date();
    const query = {
      text: state.text, subject: state.subject, questionType: state.type, review: state.review,
      keyword: state.keyword, ...(state.keywordKey ? { keywordKey: state.keywordKey } : {}), sort: state.sort,
    };
    const key = JSON.stringify(query);
    const queriedAt = now.getTime();
    const offset = now.getTimezoneOffset();
    if (lastQuery?.key === key && lastQuery.version === version && lastQuery.reviews === reviews && lastQuery.fsrs === fsrs
      && lastQuery.offset === offset && queriedAt >= lastQuery.queriedAt && queriedAt < lastQuery.expiresAt) return lastQuery.result;

    const questions = index.registered;
    const result = queryQuestions(questions, reviews, fsrs, { ...query, now });
    const expiresAt = nextQuestionQueryChange(questions, reviews, { ...query, now }, dayStartsAt);
    lastQuery = { key, version, reviews, fsrs, queriedAt, expiresAt, offset, result };
    return result;
  };
  // 관련 질문이 지금 검색·필터 결과에 없으면 패널로 고른 뒤 다음 목록 갱신 때 선택이 풀린다. 그런 문제는 상세 창으로 연다.
  const openRelated = (question: RegisteredQuestion): void => {
    const visible = readQuery().some(item => item.id === question.id);
    if (visible && (!state.markedOnly || ctx.plugin.memorizationMarks.isMarked(question.id))) openDetail(question);
    else reportUiFailure(ctx.plugin.openQuestionDetail(question));
  };
  let filteredIds: string[] = [];
  const renderList = (motion?: ListMotion) => {
    // Results own their Markdown resources; replacing a page must release the old ones.
    if (listComponent) listOwner.removeChild(listComponent);
    listComponent = listOwner.addChild(new Component());
    ctx.renders.length = fixedRenderCount;
    list.empty();
    pagination.empty();
    const filtered = readQuery();
    filteredIds = filtered.map(question => question.id);
    const marked = ctx.plugin.memorizationMarks?.markedIds(filteredIds) ?? [];
    const markedSet = new Set(marked);
    const questions = state.markedOnly ? filtered.filter(question => markedSet.has(question.id)) : filtered;
    updateMarkActions(marked);
    resultCount.setText(`${questions.length}개`);
    // 검색·필터로 선택한 문제가 결과에서 빠지면, 다른 문제를 평가·삭제하지 않게 오른쪽 상세도 비운다.
    if (state.selectedId && !questions.some((question) => question.id === state.selectedId)) {
      state.selectedId = null;
      state.panelScroll = null;
      state.panelFocus = null;
      showPanelPlaceholder();
    }
    renderStatusChips();
    weakNote.setText(state.review === "weak" && state.sort === "weak" ? WEAK_SORT_NOTE : "");
    testResults.disabled = questions.length === 0;
    browseResults.disabled = questions.length === 0;
    testResults.onclick = () => ctx.startReview(questions.map((question) => question.id));
    browseResults.onclick = () => {
      const ordered = ctx.plugin.studyUi.appearance.memorizationOrder === "sequential" ? orderByQuestionNumber(questions) : questions;
      const ids = ordered.map((question) => question.id);
      const saved = ctx.plugin.memorizationResume?.resume;
      if (!saved) { ctx.startReview(ids, "browse"); return; }
      // 저장된 암기 위치가 있으면 처음부터 볼지, 저장된 곳부터 이어 볼지 고른다.
      const results = new Set(ids);
      const savedIds = new Set(saved.seed.length ? saved.seed : saved.queue);
      const sameSet = savedIds.size === results.size && [...savedIds].every((id) => results.has(id));
      const position = Math.min(saved.queueIndex + 1, saved.queue.length);
      const lines = [`저장된 암기: ${position} / ${saved.queue.length} · ${new Date(saved.updatedAt).toLocaleString("ko-KR")} 저장`];
      if (!sameSet) lines.push("저장된 암기는 지금 검색 결과와 다른 문제 묶음입니다. 처음부터 암기하면 저장된 위치는 이번 암기로 바뀝니다.");
      ctx.plugin.modalOpenGuard.open(dialogKey("memorization-start"), () => new MemorizationChoiceModal(ctx.app, "검색 결과 암기", lines, [
        { text: "처음부터 암기", cta: !sameSet, run: () => ctx.startReview(ids, "browse") },
        { text: `저장된 곳부터 암기 (${position}/${saved.queue.length})`, cta: sameSet, run: () => void ctx.resumeMemorization() },
      ]));
    };
    if (interviewResults) {
      interviewResults.disabled = questions.length === 0;
      interviewResults.onclick = () => ctx.openInterview({
        scope: "filtered", questionIds: questions.map(question => question.id),
      });
    }
    const pageCount = Math.max(1, Math.ceil(questions.length / QUESTION_PAGE_SIZE));
    state.page = Math.min(state.page, pageCount - 1);
    const visible = questions.slice(state.page * QUESTION_PAGE_SIZE, (state.page + 1) * QUESTION_PAGE_SIZE);
    for (const question of visible) {
      renderQuestionRow(ctx, list, question, listComponent, { openDetail, selected: question.id === state.selectedId, showWeakness: state.review === "weak", ...markOptions(question.id) });
    }
    if (pageCount > 1) {
      const previous = pagination.createEl("button", { text: `이전 ${QUESTION_PAGE_SIZE}개` });
      previous.disabled = state.page === 0;
      previous.addEventListener("click", () => { state.page -= 1; renderList("prev"); scroller.scrollTo({ top: 0, behavior: prefersReducedMotion(scroller) ? "auto" : "smooth" }); pagination.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true }); });
      pagination.createSpan({ text: `${state.page + 1} / ${pageCount}` });
      const next = pagination.createEl("button", { text: `다음 ${QUESTION_PAGE_SIZE}개` });
      next.disabled = state.page >= pageCount - 1;
      next.addEventListener("click", () => { state.page += 1; renderList("next"); scroller.scrollTo({ top: 0, behavior: prefersReducedMotion(scroller) ? "auto" : "smooth" }); pagination.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true }); });
    }
    if (!questions.length) list.createEl("p", {
      text: ctx.plugin.index.registered.length ? "검색·필터 조건에 맞는 문제가 없습니다." : "등록된 문제가 없습니다.",
      cls: "mia-empty",
    });
    renderChips();
    // 검색 입력 등 모션 없는 다시 그리기는 이전 페이지·필터 모션을 이어받지 않게 멈춘다.
    if (!motion) for (const animation of list.getAnimations?.() ?? []) animation.cancel();
    if (motion) slideInList(list, motion);
  };
  // 칩은 renderList() 안에서 다시 그리므로 여기서는 상태만 바꾼다.
  bindSearchInput(search, value => { state.text = value; state.page = 0; }, () => renderList());
  bindSearchInput(keyword, value => { state.keyword = value; state.keywordKey = ""; state.page = 0; }, () => renderList());
  subject.addEventListener("change", () => { state.subject = subject.value; state.page = 0; renderList("filter"); });
  type.addEventListener("change", () => { state.type = type.value as QuestionListState["type"]; state.page = 0; renderList("filter"); });
  review.addEventListener("change", () => setReviewFilter(review.value as ReviewFilter));
  sort.addEventListener("change", () => { state.sort = sort.value as QuestionSort; state.page = 0; renderList("filter"); });
  renderList();
  if (markedChip) {
    const refreshMarks = () => {
      if (state.markedOnly) {
        const active = root.ownerDocument.activeElement;
        const focusedRow = active?.closest<HTMLElement>(".mia-row");
        const focusedInList = focusedRow && list.contains(focusedRow);
        renderList();
        if (focusedInList) {
          const replacement = Array.from(list.children).find(row => (row as HTMLElement).dataset.questionId === focusedRow.dataset.questionId);
          const control = active?.classList.contains("mia-row-mark") ? ".mia-row-mark" : "[role=button]";
          (replacement?.querySelector<HTMLElement>(control) ?? markedChip).focus({ preventScroll: true });
        }
      } else {
        updateMarkActions(ctx.plugin.memorizationMarks.markedIds(filteredIds));
      }
      for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>(".mia-row-mark"))) {
        const id = button.closest<HTMLElement>(".mia-row")?.dataset.questionId;
        if (!id) continue;
        const marked = ctx.plugin.memorizationMarks.isMarked(id);
        button.setAttr("aria-pressed", String(marked));
        button.setText(marked ? "★" : "☆");
      }
    };
    listOwner.register?.(ctx.plugin.subscribeMemorizationMarks?.(refreshMarks)
      ?? ctx.plugin.memorizationMarks.subscribe(refreshMarks));
  }
  const selected = state.selectedId ? ctx.plugin.index.questionById(state.selectedId) : undefined;
  if (selected) void showPanel(selected);
  else { state.selectedId = null; showPanelPlaceholder(); }

  const diagnostics = ctx.plugin.index.diagnostics;
  if (diagnostics.length) {
    const details = root.createEl("details", { cls: "mia-candidates" });
    details.createEl("summary", { text: `검사 필요 ${diagnostics.length}건` });
    for (const diagnostic of diagnostics) {
      const row = details.createDiv({ cls: "mia-candidate" });
      row.createSpan({ text: `${diagnostic.message} · ${diagnostic.filePath}:${diagnostic.line + 1}` });
      row.createEl("button", { text: "원문" }).addEventListener("click", () => {
        reportUiFailure(ctx.plugin.openLocation(diagnostic.filePath, diagnostic.line));
      });
    }
  }
  const candidateCount = ctx.plugin.index.candidates.length;
  if (candidateCount) {
    const details = root.createEl("details", { cls: "mia-candidates" });
    details.createEl("summary", { text: `등록하지 않은 문제 후보 ${candidateCount}개` });
    const candidateSearch = details.createEl("input", { type: "search", placeholder: "등록 후보 검색", attr: { "aria-label": "등록 후보 검색" }, cls: "mia-candidate-search" });
    const candidateList = details.createDiv();
    const renderCandidates = () => {
      candidateList.empty();
      const candidateQuery = candidateSearch.value.trim().toLocaleLowerCase("ko");
      const matches = ctx.plugin.index.candidates.filter((question) =>
        !candidateQuery || [question.heading, question.questionMarkdown, question.filePath]
          .join("\n").toLocaleLowerCase("ko").includes(candidateQuery),
      );
      for (const question of matches.slice(0, state.candidateLimit)) {
        const row = candidateList.createDiv({ cls: "mia-candidate" });
        const label = row.createDiv({ cls: "mia-candidate-label" });
        renderQuestionHeading(ctx, label.createEl("strong"), question, listOwner);
        label.createEl("small", { text: question.filePath });
        const candidateActions = row.createDiv({ cls: "mia-inline-actions" });
        candidateActions.createEl("button", { text: "등록" }).addEventListener("click", () => ctx.plugin.editMetadata(question));
        candidateActions.createEl("button", { text: "원문" }).addEventListener("click", () => reportUiFailure(ctx.plugin.openQuestion(question)));
      }
      if (matches.length > state.candidateLimit) {
        const more = candidateList.createEl("button", { text: `${Math.min(100, matches.length - state.candidateLimit)}개 더 보기`, cls: "mia-load-more" });
        more.addEventListener("click", () => { state.candidateLimit += 100; renderCandidates(); });
      }
      if (!matches.length) candidateList.createEl("p", { text: "검색 조건에 맞는 후보가 없습니다.", cls: "mia-empty" });
    };
    let rendered = false;
    const renderWhenFirstOpened = () => {
      if (!details.open || rendered) return;
      rendered = true;
      renderCandidates();
    };
    bindSearchInput(candidateSearch, () => { state.candidateLimit = 100; }, () => {
      if (rendered) renderCandidates();
    });
    details.addEventListener("toggle", renderWhenFirstOpened);
    listOwner.register?.(() => details.removeEventListener("toggle", renderWhenFirstOpened));
    return renderWhenFirstOpened;
  }
  return undefined;
}
