import {
  buildInterviewQueue, DEFAULT_INTERVIEW_COUNT, DEFAULT_MAX_CHAIN_LENGTH, findManualFollowUps,
  formatClock, formatPlaybackRate, formatTotalDuration, insertFollowUp, INTERVIEW_LEVEL_BARS,
  interviewKeyAction, levelBars, linkMetaFor, nextPlaybackRate, parseInterviewPreferences, selectInterviewPool,
  type InterviewCountChoice, type InterviewPreferences,
  type InterviewKeyAction, type InterviewLinkMeta, type InterviewLinkMode, type InterviewPhase,
  type InterviewQuestion, type InterviewQueueItem, type InterviewScope,
} from "../core/interview-queue";
import type { QuestionRecommendation } from "../core/recommendation-engine";
import { withoutSourceAttribution } from "../core/source-attribution";
import { InterviewMicError, InterviewRecorder, isInterviewRecordingSupported, type InterviewRecording } from "./interview-recorder";
import type { StudyPageContext } from "./study-page-context";

// 표준 DOM 세션을 Obsidian 런타임 없이 불러올 수 있게 실제 API는 사용 시점에 가져온다.
function obsidianApi(): typeof import("obsidian") {
  return require("obsidian");
}

export type { InterviewRecording } from "./interview-recorder";
export type InterviewRecordingStatus = "recorded" | "skipped" | "failed";

export interface InterviewSessionItem {
  questionId: string;
  order: number;
  linkMeta: InterviewLinkMeta | null;
  extra: boolean;
  recording: InterviewRecording | null;
  recordingStatus: InterviewRecordingStatus;
  reviewed: boolean;
}

export interface InterviewRecorderLike {
  start(): void;
  stop(): Promise<InterviewRecording | null>;
  discard(): Promise<void>;
  releaseStream(): void;
  dispose(): void;
  getLevel?(): number;
}

export interface InterviewSessionOptions {
  doc: Document;
  questions: ReadonlyMap<string, InterviewQuestion>;
  queue: readonly InterviewQueueItem[];
  linkMode: InterviewLinkMode;
  recorder: InterviewRecorderLike | null;
  findFollowUps: (currentId: string, excludeIds: string[]) => QuestionRecommendation[];
  renderMarkdown: (markdown: string, el: HTMLElement, sourcePath: string) => Promise<void> | void;
  revokeObjectURL?: (url: string) => void;
  notify?: (message: string) => void;
  onClosed?: () => void;
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
}

export class InterviewSession {
  private root: HTMLDivElement | null = null;
  private screen: HTMLDivElement | null = null;
  private confirm: HTMLDivElement | null = null;
  private previousFocus: Element | null = null;
  private wasFullscreen = false;
  private fullscreenExitedAt = -Infinity;
  private audio: HTMLAudioElement | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  /** 현재 질문에서 녹음이 실제로 시작됐는지 (마이크가 끊긴 뒤에는 false). */
  private recordingStarted = false;
  /** 녹음 실패 알림은 세션에 한 번만 띄운다. */
  private failureNotified = false;
  private pending: Promise<void> | null = null;
  private closed = false;
  private practiceIndex = 0;
  private reviewingIndex = 0;
  private currentPhase: InterviewPhase = "practicing";
  private readonly completedItems: InterviewSessionItem[] = [];
  private queued: InterviewQueueItem[];
  private playbackRate: number;
  private followUps: QuestionRecommendation[] = [];

  constructor(private readonly options: InterviewSessionOptions) {
    this.queued = [...options.queue];
    this.playbackRate = parseInterviewPreferences({ playbackRate: options.playbackRate }).playbackRate;
  }

  get phase(): InterviewPhase { return this.currentPhase; }
  get isOpen(): boolean { return this.root !== null; }
  get currentIndex(): number { return this.practiceIndex; }
  get reviewIndex(): number { return this.reviewingIndex; }
  get items(): readonly InterviewSessionItem[] { return this.completedItems; }
  get queue(): readonly InterviewQueueItem[] { return this.queued; }

  open(): void {
    if (this.root || this.closed) return;
    if (!this.queued.length) {
      this.notify("출제할 문제가 없습니다.");
      return;
    }
    const { doc } = this.options;
    this.previousFocus = doc.activeElement;
    this.root = this.element("div", "mia-interview-overlay mia-view");
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-label", "면접 연습");
    this.root.tabIndex = -1;
    doc.body.append(this.root);
    doc.addEventListener("keydown", this.onKeyDown, true);
    doc.addEventListener("focusin", this.keepFocus, true);
    doc.addEventListener("fullscreenchange", this.onFullscreenChange);
    doc.defaultView?.addEventListener("pagehide", this.onPageHide);
    this.render();
    this.startRecording();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const { doc, recorder, onClosed } = this.options;
    this.clearAudio();
    recorder?.dispose();
    const urls = new Set<string>();
    for (const item of this.completedItems) {
      if (item.recording) urls.add(item.recording.url);
      item.recording = null;
    }
    for (const url of urls) this.revoke(url);
    this.completedItems.length = 0;
    this.clearTimer();
    doc.removeEventListener("keydown", this.onKeyDown, true);
    doc.removeEventListener("focusin", this.keepFocus, true);
    doc.removeEventListener("fullscreenchange", this.onFullscreenChange);
    doc.defaultView?.removeEventListener("pagehide", this.onPageHide);
    if (this.isFullscreen) void this.toggleFullscreen();
    this.root?.remove();
    this.root = this.screen = this.confirm = null;
    const focus = this.previousFocus;
    if (focus?.isConnected && "focus" in focus && typeof focus.focus === "function") focus.focus();
    this.previousFocus = null;
    onClosed?.();
  }

  whenIdle(): Promise<void> {
    return this.pending ?? Promise.resolve();
  }

  private readonly onPageHide = (): void => this.close();

  private get isFullscreen(): boolean {
    return this.root !== null && this.options.doc.fullscreenElement === this.root;
  }

  private async toggleFullscreen(): Promise<void> {
    const root = this.root;
    if (!root) return;
    const { doc } = this.options;
    // 지원하지 않는 기기에서 F를 누르면 조용히 무시한다 (나가는 경우는 항상 허용).
    if (!this.isFullscreen && !this.fullscreenSupported) return;
    try {
      if (this.isFullscreen) await doc.exitFullscreen();
      else await root.requestFullscreen();
    } catch {
      if (!this.closed) this.notify("전체화면으로 전환하지 못했습니다.");
    }
  }

  private readonly onFullscreenChange = (): void => {
    const fullscreen = this.isFullscreen;
    if (this.wasFullscreen && !fullscreen) this.fullscreenExitedAt = Date.now();
    this.wasFullscreen = fullscreen;
    this.updateFullscreenControls();
  };

  private updateFullscreenControls(): void {
    const fullscreen = this.isFullscreen;
    const button = this.screen?.querySelector('button[data-action="fullscreen"]');
    if (button) button.textContent = fullscreen ? "전체화면 해제" : "전체화면 (F)";
    const hint = this.screen?.querySelector(".mia-interview-hint");
    if (!hint) return;
    const hints = [this.options.recorder ? "Enter 녹음 종료 후 다음 질문 · R 다시 녹음" : "Enter 다음 질문"];
    if (this.followUps.length) hints.push("Tab 연계 질문");
    if (this.fullscreenSupported) hints.push("F 전체화면");
    if (fullscreen) hints.push("Esc 전체화면 해제");
    hint.textContent = hints.join(" · ");
  }

  /** 이 기기(창)가 요소 전체화면을 지원하는지. iPadOS 등 미지원 환경에서는 버튼·힌트·F 키를 감춘다. */
  private get fullscreenSupported(): boolean {
    const { doc } = this.options;
    const probe = this.root ?? doc.body;
    return doc.fullscreenEnabled !== false && typeof probe?.requestFullscreen === "function";
  }

  private fullscreenButtons(): HTMLButtonElement[] {
    if (!this.fullscreenSupported) return [];
    return [this.button("fullscreen", "", () => { void this.toggleFullscreen(); })];
  }

  private readonly keepFocus = (event: FocusEvent): void => {
    const container = this.confirm ?? this.root;
    if (container && !event.composedPath().includes(container)) container.focus();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const action = interviewKeyAction(this.phase, event);
    if (this.confirm) {
      event.stopPropagation();
      // 확인창 버튼에 포커스가 있으면 Enter·Space는 버튼의 기본 동작(클릭)으로 넘긴다.
      if (isActivationKey(event.code) && !event.isComposing && this.confirmButtonFocused()) return;
      event.preventDefault();
      if (action === "escape") this.dismissConfirm();
      else if (event.code === "Tab") this.cycleConfirmFocus(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.code === "Tab" || action) {
      event.preventDefault();
      event.stopPropagation();
    }
    // 키를 누르고 있을 때 생기는 자동 반복 입력은 전환을 여러 번 일으키지 않도록 무시한다 (탐색 키는 예외).
    if (event.repeat && action !== "back5" && action !== "forward5") return;
    if (action) this.handleKeyAction(action);
  };

  private handleKeyAction(action: InterviewKeyAction): void {
    if (action === "fullscreen" || (action === "escape" && this.isFullscreen)) {
      void this.toggleFullscreen();
      return;
    }
    // 브라우저가 Esc로 전체화면을 이미 풀었지만 fullscreenchange가 아직 오지 않은 경우:
    // 이 Esc는 전체화면 해제용이었으므로 확인창을 열지 않고 해제 시각만 기록한다.
    if (action === "escape" && this.wasFullscreen) {
      this.wasFullscreen = false;
      this.fullscreenExitedAt = Date.now();
      this.updateFullscreenControls();
      return;
    }
    if (this.pending) return;
    if (action === "escape") {
      if (Date.now() - this.fullscreenExitedAt > 400) this.requestClose();
    }
    else if (action === "enter-review") this.enterReview();
    else if (action === "rerecord") this.transition(() => this.rerecord());
    else if (action === "followup") this.advanceFollowUp();
    else if (action === "next" && this.phase === "practicing") this.transition(() => this.advance());
    // 리뷰 마지막 문제에서 다음으로 가면 끝내기 확인을 띄워 키보드만으로 마칠 수 있게 한다.
    else if (action === "next") {
      if (this.reviewIndex + 1 < this.completedItems.length) this.goToReview(this.reviewIndex + 1);
      else this.requestClose();
    }
    else if (action === "prev") this.goToReview(this.reviewIndex - 1);
    else if (action === "toggle-play") this.togglePlayback();
    else if (action === "back5") this.seekBy(-5);
    else if (action === "forward5") this.seekBy(5);
    else if (action === "rate") this.screen?.querySelector<HTMLButtonElement>('.mia-interview-player button[data-action="rate"]')?.click();
  }

  private transition(run: () => Promise<void>): void {
    if (this.pending || !this.root) return;
    this.pending = Promise.resolve().then(() => {
      if (this.isOpen) return run();
    }).catch(() => {
      if (this.isOpen) this.notify("면접 화면을 전환하지 못했습니다.");
    }).finally(() => { this.pending = null; });
  }

  private notify(message: string): void {
    if (this.options.notify) this.options.notify(message);
    else {
      const { Notice } = obsidianApi();
      new Notice(message);
    }
  }

  private revoke(url: string): void {
    if (this.options.revokeObjectURL) this.options.revokeObjectURL(url);
    else globalThis.URL.revokeObjectURL?.(url);
  }

  private startRecording(): void {
    const { recorder } = this.options;
    this.recordingStarted = false;
    if (!recorder || !this.screen) return;
    try {
      recorder.start();
    } catch {
      this.notify("녹음을 시작하지 못했습니다.");
      return;
    }
    // 마이크가 이미 끊겨 녹음기가 시작하지 못했으면, 이 질문은 '녹음 없음'으로 넘어간다.
    this.recordingStarted = !("isRecording" in recorder) || recorder.isRecording === true;
    const status = this.screen.querySelector<HTMLElement>(".mia-interview-rec");
    if (!status) return;
    const start = Date.now();
    const update = () => {
      const recording = !("isRecording" in recorder) || recorder.isRecording === true;
      status.hidden = !recording;
      if (recording) status.textContent = formatClock(Date.now() - start);
      else this.clearTimer();
    };
    this.timer = setInterval(update, 1000);
    update();
    if (!status.hidden) this.startLevelMeter(recorder);
  }

  private startLevelMeter(recorder: InterviewRecorderLike): void {
    const bars = this.screen?.querySelectorAll(".mia-interview-level span");
    if (!bars?.length || typeof recorder.getLevel !== "function") return;
    this.levelTimer = setInterval(() => {
      if ("isRecording" in recorder && recorder.isRecording !== true) {
        this.clearTimer();
        const status = this.screen?.querySelector<HTMLElement>(".mia-interview-rec");
        if (status) status.hidden = true;
        return;
      }
      let lit = 0;
      try { lit = levelBars(recorder.getLevel!()); } catch { /* 입력을 읽지 못한 동안 막대를 끈다. */ }
      bars.forEach((bar, index) => {
        if (index < lit) bar.setAttribute("data-on", "true");
        else bar.removeAttribute("data-on");
      });
    }, 100);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    if (this.levelTimer !== null) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
      this.screen?.querySelectorAll(".mia-interview-level [data-on]").forEach(bar => bar.removeAttribute("data-on"));
    }
  }

  private async advance(): Promise<void> {
    const entry = this.queued[this.currentIndex];
    if (!entry) return;
    const { recorder } = this.options;
    this.clearTimer();
    const started = this.recordingStarted;
    this.recordingStarted = false;
    // 질문 도중 마이크가 끊긴 경우 녹음기가 이미 끊김을 알렸으므로 여기서 다시 알리지 않는다.
    const lostMidway = started && recorder !== null && "isRecording" in recorder && recorder.isRecording !== true;
    let recording: InterviewRecording | null = null;
    try {
      recording = await recorder?.stop() ?? null;
    } catch {
      // 녹음 실패 항목도 출제 순서대로 리뷰에 남긴다.
    }
    if (!this.isOpen) {
      if (recording) this.revoke(recording.url);
      return;
    }
    const recordingStatus = recording ? "recorded" : recorder && started ? "failed" : "skipped";
    if (recordingStatus === "failed" && !lostMidway && !this.failureNotified) {
      this.failureNotified = true;
      this.notify("이 질문의 녹음을 저장하지 못했습니다.");
    }
    this.completedItems.push({
      ...entry, order: this.currentIndex + 1, recording, recordingStatus, reviewed: false,
    });
    if (this.currentIndex + 1 < this.queued.length) {
      this.practiceIndex++;
      this.render();
      this.startRecording();
    } else {
      recorder?.releaseStream();
      this.currentPhase = "completed";
      this.render();
    }
  }

  private async rerecord(): Promise<void> {
    if (!this.options.recorder) return;
    this.clearTimer();
    try {
      await this.options.recorder.discard();
    } catch {
      if (this.isOpen) this.notify("이전 녹음을 버리지 못했습니다.");
    }
    if (this.isOpen) this.startRecording();
  }

  private advanceFollowUp(): void {
    const candidate = this.followUps[0];
    const entry = this.queued[this.currentIndex];
    if (!entry || !candidate?.question.id) return;
    const current = this.options.questions.get(entry.questionId);
    if (!current) return;
    const id = candidate.question.id;
    this.transition(() => {
      this.queued = insertFollowUp(this.queued, this.currentIndex, id, linkMetaFor(current, candidate)).queue;
      return this.advance();
    });
  }

  private async finishEarly(): Promise<void> {
    if (!this.items.length) return;
    if (this.phase === "practicing") {
      this.clearTimer();
      const { recorder } = this.options;
      try {
        await recorder?.discard();
      } catch {
        if (this.isOpen) this.notify("진행 중인 녹음을 정리하지 못했습니다.");
      }
      if (!this.isOpen) return;
      recorder?.releaseStream();
    }
    this.enterReview();
  }

  private enterReview(): void {
    if (!this.items.length) return;
    this.currentPhase = "reviewing";
    this.goToReview(0);
  }

  private goToReview(index: number): void {
    const item = this.completedItems[index];
    if (!item) return;
    this.reviewingIndex = index;
    item.reviewed = true;
    this.render();
    const selected = this.screen?.querySelector<HTMLElement>('button[aria-current="step"]');
    selected?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private get recordingCount(): number {
    return this.items.filter(item => item.recordingStatus === "recorded").length;
  }

  private requestClose(): void {
    if (this.phase !== "practicing" && !this.recordingCount) {
      this.close();
      return;
    }
    if (!this.root || this.confirm) return;
    const confirm = this.element("div", "mia-interview-confirm");
    confirm.setAttribute("role", "alertdialog");
    confirm.setAttribute("aria-modal", "true");
    confirm.setAttribute("aria-label", "면접 종료 확인");
    confirm.tabIndex = -1;
    const card = this.element("div", "mia-interview-confirm-card");
    const practicing = this.phase === "practicing";
    const reviewing = this.phase === "reviewing";
    const count = this.recordingCount;
    card.append(this.element("h2", "", reviewing ? "리뷰를 끝낼까요?" : "면접을 종료할까요?"),
      this.element("p", "", count
        ? `${reviewing ? "리뷰를 끝내면 이번 세션의" : "종료하면"} 녹음 ${count}개가 모두 삭제됩니다.`
        : "아직 저장된 녹음이 없습니다. 지금 질문의 답변은 저장되지 않습니다."));
    const actions = this.element("div", "mia-interview-actions");
    // 「지금까지로 리뷰하기」는 실전 중에만 의미가 있다 (완료·리뷰 화면에서는 이미 리뷰할 수 있음).
    if (practicing && this.items.length) {
      actions.append(this.button("confirm-review", `지금까지 녹음한 ${this.items.length}문제로 리뷰하기`,
        () => this.transition(() => this.finishEarly())));
    }
    actions.append(
      this.button("confirm-discard", "녹음 버리고 종료", () => this.close()),
      this.button("confirm-continue", "계속 진행", () => this.dismissConfirm()),
    );
    card.append(actions);
    confirm.append(card);
    this.confirm = confirm;
    if (this.screen) this.screen.inert = true;
    this.root.append(confirm);
    // 키보드만으로도 고를 수 있도록 가장 안전한 「계속 진행」에 포커스를 둔다.
    const safe = confirm.querySelector<HTMLButtonElement>('button[data-action="confirm-continue"]');
    (safe ?? confirm).focus();
  }

  private confirmButtons(): HTMLButtonElement[] {
    return this.confirm ? [...this.confirm.querySelectorAll<HTMLButtonElement>("button[data-action]")] : [];
  }

  private confirmButtonFocused(): boolean {
    const active = this.options.doc.activeElement;
    return this.confirmButtons().some(button => button === active);
  }

  private cycleConfirmFocus(step: 1 | -1): void {
    const buttons = this.confirmButtons();
    if (!buttons.length) return;
    const current = buttons.findIndex(button => button === this.options.doc.activeElement);
    const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  private dismissConfirm(): void {
    if (this.pending) return;
    this.confirm?.remove();
    this.confirm = null;
    if (this.screen) this.screen.inert = false;
    this.root?.focus();
  }

  private element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
    const el = this.options.doc.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  private button(action: string, label: string, run: () => void, cls = ""): HTMLButtonElement {
    const button = this.element("button", cls, label);
    button.type = "button";
    button.dataset.action = action;
    button.addEventListener("click", () => {
      if (!this.root || this.pending || !button.isConnected) return;
      if (this.confirm && !this.confirm.contains(button)) return;
      run();
    });
    return button;
  }

  /** 질문 제목: 평범한 제목은 글자 그대로, 수식(`$`)이 있으면 기존 문제 화면처럼 Markdown 렌더러로 그린다. */
  private title(text: string, sourcePath: string): HTMLElement {
    if (text.trim() === "$$") return this.element("h2", "", "수식 질문");
    if (!text.includes("$")) return this.element("h2", "", text);
    const heading = this.element("h2", "mia-question-heading");
    // 번호·목록 기호로 시작하는 제목이 Markdown 목록으로 바뀌지 않게 막는다 (question-title.ts와 같은 규칙).
    const markdown = text.replace(/^( {0,3})(\d{1,9})([.)])(?=\s)/u, "$1$2\\$3")
      .replace(/^( {0,3})([#>*+-])(?=\s)/u, "$1\\$2");
    this.markdown(heading, markdown, sourcePath);
    return heading;
  }

  private markdown(parent: HTMLElement, text: string, sourcePath: string): void {
    const body = this.element("div", "mia-interview-markdown markdown-rendered");
    parent.append(body);
    const onError = () => {
      if (body.isConnected) this.notify("마크다운을 표시하지 못했습니다.");
    };
    try {
      void Promise.resolve(this.options.renderMarkdown(text, body, sourcePath)).catch(onError);
    } catch {
      onError();
    }
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    this.clearAudio();
    this.confirm = null;
    this.screen = this.element("div", "mia-interview-screen");
    root.dataset.phase = this.phase;
    if (this.phase === "reviewing") root.dataset.reviewIndex = String(this.reviewIndex);
    else delete root.dataset.reviewIndex;
    root.replaceChildren(this.screen);
    if (this.phase === "practicing") this.renderPractice(this.screen);
    else if (this.phase === "completed") this.renderCompleted(this.screen);
    else this.renderReview(this.screen);
    this.updateFullscreenControls();
    root.focus();
  }

  private questionCard(question: InterviewQuestion, review?: InterviewSessionItem): HTMLElement {
    const card = this.element("article", "mia-interview-question");
    if (review) {
      card.append(this.element("p", "mia-interview-meta", `${question.subject} · ${question.questionType}`));
      if (review.linkMeta) {
        const { reasons, matchedKeywords } = review.linkMeta;
        const details = ["↳ 이전 질문과 연계", ...reasons];
        if (matchedKeywords.length) details.push(`일치 키워드 ${matchedKeywords.join(", ")}`);
        card.append(this.element("p", "mia-interview-meta", details.join(" · ")));
      }
    }
    card.append(this.title(question.heading, question.filePath));
    // 기존 학습 화면과 같게: 제목과 본문이 같으면 본문을 생략하고, 출처 표시 줄은 숨긴다.
    if (question.questionMarkdown.trim() !== question.heading.trim()) {
      this.markdown(card, withoutSourceAttribution(question.questionMarkdown), question.filePath);
    }
    return card;
  }

  private renderPractice(screen: HTMLElement): void {
    const item = this.queued[this.currentIndex]!;
    const extra = this.queued.filter(entry => entry.extra).length;
    const progress = `${this.currentIndex + 1} / ${this.queued.length - extra}${extra ? ` (+${extra})` : ""}`;
    const bar = this.element("header", "mia-interview-bar");
    bar.append(this.element("span", "mia-interview-progress", progress));
    if (item.linkMeta) bar.append(this.element("span", "mia-interview-link-badge", "↳ 연계 질문"));
    const actions = this.element("div", "mia-interview-actions");
    const finish = this.button("finish-early", "여기까지 하고 리뷰", () => this.transition(() => this.finishEarly()));
    finish.disabled = !this.items.length;
    actions.append(finish, ...this.fullscreenButtons(), this.button("close", "닫기 (Esc)", () => this.requestClose()));
    bar.append(actions);
    const body = this.element("main", "mia-interview-practice");
    const question = this.options.questions.get(item.questionId);
    if (question) body.append(this.questionCard(question));
    screen.append(bar, body);

    const footer = this.element("footer", "mia-interview-footer");
    this.followUps = [];
    const next = this.queued[this.currentIndex + 1];
    if (this.options.linkMode === "manual-followup" || (this.options.linkMode === "auto-chain" && !next?.linkMeta)) {
      const exclude = this.queued.slice(0, this.currentIndex + 1).map(entry => entry.questionId);
      this.followUps = this.options.findFollowUps(item.questionId, exclude);
    }
    if (this.options.recorder) {
      const rec = this.element("span", "mia-interview-rec", "0:00");
      rec.setAttribute("aria-label", "녹음 경과 시간");
      rec.hidden = true;
      footer.append(rec);
      if (typeof this.options.recorder.getLevel === "function") {
        const level = this.element("span", "mia-interview-level");
        level.setAttribute("aria-hidden", "true");
        for (let index = 0; index < INTERVIEW_LEVEL_BARS; index++) level.append(this.element("span"));
        footer.append(level);
      }
    }
    footer.append(this.element("span", "mia-interview-hint"));
    if (this.followUps.length) {
      footer.append(this.button("followup", `연계 질문 이어받기 (${this.followUps.length})`,
        () => this.handleKeyAction("followup"), "mia-interview-followup"));
    }
    // 키보드 없이(태블릿 터치) 진행할 수 있는 버튼. 단축키와 같은 동작을 부른다.
    const touch = this.element("div", "mia-interview-touch");
    if (this.options.recorder) touch.append(this.button("rerecord", "다시 녹음", () => this.handleKeyAction("rerecord")));
    const last = this.currentIndex + 1 >= this.queued.length;
    touch.append(this.button("next-question", last ? "마치기" : "다음 질문", () => this.handleKeyAction("next"), "mod-cta"));
    footer.append(touch);
    screen.append(footer);
  }

  private renderCompleted(screen: HTMLElement): void {
    const card = this.element("section", "mia-interview-completed");
    const duration = this.items.reduce((total, item) => total + (item.recording?.durationMs ?? 0), 0);
    const summary = `${this.items.length}문제 완료 · 녹음 ${this.recordingCount}개 · 총 답변 시간 ${formatTotalDuration(duration)}`;
    card.append(this.element("h2", "", "면접 연습 완료"), this.element("p", "mia-interview-summary", summary));
    const actions = this.element("div", "mia-interview-actions");
    actions.append(
      this.button("enter-review", "리뷰 모드로 들어가기", () => this.handleKeyAction("enter-review")),
      this.button("exit", "리뷰 없이 종료 (녹음 삭제)", () => this.close()),
    );
    card.append(actions);
    screen.append(card);
  }

  private renderReview(screen: HTMLElement): void {
    const bar = this.element("header", "mia-interview-bar");
    const nav = this.element("nav", "mia-interview-nav");
    nav.setAttribute("aria-label", "리뷰 문제 선택");
    this.items.forEach((item, index) => {
      const label = item.recording ? `${item.order} · ${formatClock(item.recording.durationMs)}` : String(item.order);
      const button = this.button("review-item", label, () => this.goToReview(index));
      button.dataset.index = String(index);
      if (item.linkMeta) button.dataset.linked = "true";
      if (item.reviewed) button.dataset.reviewed = "true";
      if (index === this.reviewIndex) button.setAttribute("aria-current", "step");
      nav.append(button);
    });
    const actions = this.element("div", "mia-interview-actions");
    actions.append(...this.fullscreenButtons(), this.button("end-review", "리뷰 끝내기", () => this.requestClose()));
    bar.append(nav, actions);
    screen.append(bar);

    const item = this.completedItems[this.reviewIndex]!;
    const question = this.options.questions.get(item.questionId);
    const body = this.element("main", "mia-interview-review");
    if (question) body.append(this.questionCard(question, item));
    body.append(this.player(item.recording));
    if (question) body.append(this.answerCard(question));
    screen.append(body);
  }

  private answerCard(question: InterviewQuestion): HTMLElement {
    const card = this.element("article", "mia-interview-answer");
    card.append(this.element("h2", "", "모범답안"));
    this.markdown(card, withoutSourceAttribution(question.answerMarkdown), question.filePath);
    const groups = [
      { label: "핵심 키워드", keywords: question.coreKeywords },
      { label: "보조 키워드", keywords: question.subKeywords },
    ];
    for (const { label, keywords } of groups) {
      if (!keywords.length) continue;
      const row = this.element("div", "mia-interview-keywords");
      row.append(this.element("span", "mia-interview-meta", label));
      for (const keyword of keywords) row.append(this.element("span", "mia-interview-chip", keyword.label || keyword.target));
      card.append(row);
    }
    return card;
  }

  private player(recording: InterviewRecording | null): HTMLElement {
    const player = this.element("section", "mia-interview-player");
    if (!recording) {
      player.textContent = "녹음 없음";
      return player;
    }
    const audio = this.element("audio");
    this.audio = audio;
    audio.preload = "metadata";
    const toggle = this.button("toggle-play", "내 녹음 듣기", () => this.handleKeyAction("toggle-play"));
    const rate = this.button("rate", formatPlaybackRate(this.playbackRate), () => {
      this.playbackRate = nextPlaybackRate(this.playbackRate);
      this.applyPlaybackRate(audio);
      rate.textContent = formatPlaybackRate(this.playbackRate);
      this.options.onPlaybackRateChange?.(this.playbackRate);
    });
    rate.title = "배속 바꾸기 (S)";
    rate.setAttribute("aria-label", "재생 배속 바꾸기 (S)");
    const seek = this.element("input", "mia-interview-seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = String(recording.durationMs / 1000);
    seek.step = "any";
    seek.value = "0";
    seek.setAttribute("aria-label", "녹음 재생 위치");
    const time = this.element("span", "mia-interview-time");
    const updateTime = () => {
      const seconds = Math.min(Number(seek.max), audio.currentTime);
      seek.value = String(seconds);
      time.textContent = `${formatClock(seconds * 1000)} / ${formatClock(recording.durationMs)}`;
    };
    const updateToggle = () => { toggle.textContent = audio.paused || audio.ended ? "내 녹음 듣기" : "일시정지"; };
    seek.addEventListener("input", () => this.seekTo(Number(seek.value)));
    audio.addEventListener("timeupdate", updateTime);
    audio.addEventListener("play", updateToggle);
    audio.addEventListener("pause", updateToggle);
    audio.addEventListener("ended", updateToggle);
    this.prepareWebmDuration(audio);
    updateTime();
    audio.src = recording.url;
    this.applyPlaybackRate(audio);
    player.append(audio, toggle, this.button("back5", "−5초", () => this.handleKeyAction("back5")),
      this.button("forward5", "+5초", () => this.handleKeyAction("forward5")), rate, seek, time);
    return player;
  }

  private applyPlaybackRate(audio: HTMLAudioElement): void {
    try { audio.defaultPlaybackRate = this.playbackRate; } catch { /* 현재 재생 배속은 계속 적용한다. */ }
    audio.playbackRate = this.playbackRate;
  }

  private prepareWebmDuration(audio: HTMLAudioElement): void {
    audio.addEventListener("loadedmetadata", () => {
      if (this.audio !== audio || Number.isFinite(audio.duration)) return;
      const reset = () => {
        audio.removeEventListener("durationchange", reset);
        audio.removeEventListener("timeupdate", reset);
        if (this.audio === audio) this.setAudioTime(audio, 0);
      };
      audio.addEventListener("durationchange", reset, { once: true });
      audio.addEventListener("timeupdate", reset, { once: true });
      if (!this.setAudioTime(audio, 1e9)) {
        audio.removeEventListener("durationchange", reset);
        audio.removeEventListener("timeupdate", reset);
      }
    }, { once: true });
  }

  private setAudioTime(audio: HTMLAudioElement, seconds: number): boolean {
    try {
      audio.currentTime = seconds;
      return true;
    } catch {
      return false;
    }
  }

  private seekTo(seconds: number): void {
    const recording = this.items[this.reviewIndex]?.recording;
    if (!this.audio || !recording) return;
    this.setAudioTime(this.audio, Math.max(0, Math.min(seconds, recording.durationMs / 1000)));
  }

  private seekBy(seconds: number): void {
    if (this.audio) this.seekTo(this.audio.currentTime + seconds);
  }

  private togglePlayback(): void {
    const audio = this.audio;
    if (!audio) return;
    try {
      if (audio.paused) void audio.play()?.catch(() => {});
      else audio.pause();
    } catch {
      // 브라우저가 재생을 거절해도 리뷰는 계속할 수 있다.
    }
  }

  private clearAudio(): void {
    const audio = this.audio;
    if (!audio) return;
    this.audio = null;
    try { audio.pause(); } catch { /* 오디오 소스는 계속 제거한다. */ }
    audio.removeAttribute("src");
    try { audio.load(); } catch { /* URL은 세션이 닫힐 때 해제한다. */ }
  }
}

export interface InterviewEntry {
  scope: InterviewScope;
  subject?: string;
  questionIds?: string[];
}

const countOptions = [[10, "10"], [DEFAULT_INTERVIEW_COUNT, "20"], [30, "30"], ["all", "전체"]] as const;
const linkOptions: ReadonlyArray<readonly [InterviewLinkMode, string]> = [
  ["auto-chain", "자동 연계"], ["manual-followup", "수동 꼬리질문"], ["random", "일반 랜덤"],
];

function isActivationKey(code: string): boolean {
  return code === "Enter" || code === "NumpadEnter" || code === "Space";
}

function microphoneMessage(error: unknown): string {
  const kind = error instanceof InterviewMicError ? error.kind : "other";
  if (kind === "denied") return "마이크 권한이 거부됐습니다. 시스템 설정 → 개인정보 보호 및 보안 → 마이크 → Obsidian에서 허용할 수 있습니다.";
  if (kind === "not-found") return "마이크를 찾을 수 없습니다.";
  return "마이크를 열 수 없습니다.";
}

export function openInterviewSetup(ctx: StudyPageContext, entry: InterviewEntry, owner: object | null = null): void {
  const { Component, MarkdownRenderer, Modal, Notice, Platform, Setting } = obsidianApi();
  if (Platform.isPhone || ctx.plugin.activeInterview) return;

  class InterviewSetupModal extends Modal {
    private readonly scopeOptions: Array<readonly [InterviewScope, string]> = [
      ["all", "전체"], ["weak", "취약만 (못 암기·애매)"], ["leech", "자주 틀리는 문제"],
    ];
    private selectedScope: InterviewScope = entry.scope;
    private readonly remembered = ctx.plugin.studyUi.interviewPreferences;
    private count: InterviewCountChoice = this.remembered.count;
    private linkMode = this.remembered.linkMode;
    private readonly supported = isInterviewRecordingSupported();
    private autoRecord = this.supported && this.remembered.autoRecord;
    private starting = false;
    private pendingRecorder: InterviewRecorder | null = null;
    private controls!: HTMLFieldSetElement;
    private preview!: HTMLElement;
    private micStatus!: HTMLElement;
    private startButton!: HTMLButtonElement;
    private skipButton!: HTMLButtonElement;
    private readonly doc = ctx.doc;
    private readonly origin = this.doc.activeElement;
    private readonly onPageHide = () => this.close();

    constructor() {
      super(ctx.app);
      if (entry.subject !== undefined) this.scopeOptions.push(["subject", entry.subject]);
      if (entry.scope === "filtered") this.scopeOptions.push(["filtered", "현재 목록"]);
    }

    onOpen(): void {
      this.doc.defaultView?.addEventListener("pagehide", this.onPageHide);
      this.setTitle("면접 연습");
      this.modalEl.addClass("mia-setting-controls");
      this.controls = this.contentEl.createEl("fieldset", { cls: "mia-interview-setup-controls" });
      this.choice("출제 범위", this.scopeOptions, this.selectedScope, value => { this.selectedScope = value; this.updatePreview(); });
      this.choice("문제 수", countOptions, this.count, value => { this.count = value; this.updatePreview(); });
      this.choice("연계 방식", linkOptions, this.linkMode, value => { this.linkMode = value; });
      new Setting(this.controls).setName("자동 녹음")
        .setDesc(this.supported ? "질문을 열 때마다 마이크 녹음을 시작합니다." : "이 환경에서는 마이크 녹음을 지원하지 않습니다.")
        .addToggle(toggle => toggle.setValue(this.autoRecord).setDisabled(!this.supported).onChange(value => {
          this.autoRecord = value;
          this.clearMicStatus();
        }));
      this.preview = this.contentEl.createEl("p", { cls: "mia-muted", attr: { role: "status" } });
      this.micStatus = this.contentEl.createEl("p", { cls: "mia-warning", attr: { role: "status" } });
      this.micStatus.hidden = true;
      new Setting(this.contentEl)
        .addButton(button => {
          this.skipButton = button.setButtonText("녹음 없이 시작").onClick(() => { void this.start(false); }).buttonEl;
          this.skipButton.hidden = true;
        })
        .addButton(button => {
          this.startButton = button.setButtonText("면접 시작").setCta().onClick(() => { void this.start(this.autoRecord); }).buttonEl;
        });
      this.updatePreview();
    }

    onClose(): void {
      this.doc.defaultView?.removeEventListener("pagehide", this.onPageHide);
      this.pendingRecorder?.dispose();
      this.pendingRecorder = null;
      if (ctx.plugin.activeInterview === this) { ctx.plugin.activeInterview = null; ctx.plugin.activeInterviewOwner = null; }
      this.contentEl.empty();
    }

    private choice<T extends string | number>(
      label: string, options: ReadonlyArray<readonly [T, string]>, current: T, onChange: (value: T) => void,
    ): void {
      new Setting(this.controls).setName(label).addDropdown(dropdown => {
        dropdown.selectEl.setAttribute("aria-label", label);
        for (const [value, text] of options) dropdown.addOption(String(value), text);
        dropdown.setValue(String(current)).onChange(value => {
          const option = options.find(([key]) => String(key) === value);
          if (option) onChange(option[0]);
        });
      });
    }

    private pool(): InterviewQuestion[] {
      return selectInterviewPool(ctx.plugin.index.registered, ctx.plugin.store.reviews, { ...entry, scope: this.selectedScope });
    }

    private clearMicStatus(): void {
      this.micStatus.hidden = this.skipButton.hidden = true;
    }

    private updatePreview(): void {
      const size = this.pool().length;
      const shortage = (this.selectedScope === "weak" || this.selectedScope === "leech")
        && this.count !== "all" && size > 0 && size < this.count;
      this.preview.textContent = shortage ? `대상 문제가 ${size}개뿐이라 ${size}문제만 출제합니다.` : `대상 문제 ${size}개`;
      this.startButton.disabled = this.skipButton.disabled = this.starting || !size;
    }

    private async start(recordAudio: boolean): Promise<void> {
      if (this.starting || ctx.plugin.activeInterview !== this || !this.pool().length) return;
      this.starting = this.controls.disabled = true;
      this.clearMicStatus();
      this.updatePreview();
      const recorder = recordAudio ? new InterviewRecorder(undefined, () => {
        new Notice("녹음이 끊겼습니다. 이 질문은 녹음 없음으로 진행합니다.");
      }) : null;
      this.pendingRecorder = recorder;
      try {
        try {
          await recorder?.acquire();
        } catch (error) {
          recorder?.dispose();
          if (ctx.plugin.activeInterview !== this) return;
          this.micStatus.textContent = microphoneMessage(error);
          this.micStatus.hidden = this.skipButton.hidden = false;
          return;
        }
        if (ctx.plugin.activeInterview === this) {
          const pool = this.pool();
          if (pool.length) this.openSession(pool, recorder);
          else recorder?.dispose();
        }
      } catch {
        recorder?.dispose();
        new Notice("면접을 시작하지 못했습니다.");
      } finally {
        this.pendingRecorder = null;
        if (ctx.plugin.activeInterview === this) {
          this.starting = this.controls.disabled = false;
          this.updatePreview();
        }
      }
    }

    private openSession(pool: InterviewQuestion[], recorder: InterviewRecorder | null): void {
      const { app, plugin } = ctx;
      const { reviews } = plugin.store;
      const { fsrs, studyUi } = plugin;
      const saved = studyUi.interviewPreferences;
      // 이번 세션에서 정한 설정. 배속을 바꿀 때 저장소를 다시 읽지 않고 이 값을 함께 저장한다
      // (다시 읽다 실패해 기본값이 돌아오면 사용자의 문제 수·연계 방식 설정을 덮어쓰게 되므로).
      const latest: InterviewPreferences = {
        count: this.count, linkMode: this.linkMode, playbackRate: saved.playbackRate,
        autoRecord: this.supported ? this.autoRecord : saved.autoRecord,
      };
      const questions = new Map(pool.map(question => [question.id, question]));
      const queue = buildInterviewQueue(pool, reviews, fsrs, {
        count: this.count, linkMode: this.linkMode, maxChainLength: DEFAULT_MAX_CHAIN_LENGTH,
      });
      const component = new Component();
      const session = new InterviewSession({
        doc: this.doc, questions, queue, recorder, linkMode: this.linkMode,
        playbackRate: saved.playbackRate,
        onPlaybackRateChange: playbackRate => {
          latest.playbackRate = playbackRate;
          this.savePreferences({ ...latest });
        },
        findFollowUps: (id, excluded) => {
          const question = questions.get(id);
          return question ? findManualFollowUps(question, pool, reviews, fsrs, excluded) : [];
        },
        renderMarkdown: (md, el, path) => MarkdownRenderer.render(app, md, el, path, component),
        onClosed: () => {
          if (plugin.activeInterview === session) { plugin.activeInterview = null; plugin.activeInterviewOwner = null; }
          component.unload();
        },
      });
      this.pendingRecorder = null;
      plugin.activeInterview = session;
      try {
        this.close();
        if (this.origin?.isConnected && "focus" in this.origin && typeof this.origin.focus === "function") this.origin.focus();
        component.load();
        session.open();
        if (session.isOpen) {
          this.savePreferences({ ...latest });
        }
      } catch (error) {
        session.close();
        throw error;
      }
    }

    private savePreferences(preferences: InterviewPreferences): void {
      try { ctx.plugin.studyUi.saveInterviewPreferences(preferences); } catch { /* 면접 진행을 유지한다. */ }
    }
  }

  const modal = new InterviewSetupModal();
  ctx.plugin.activeInterview = modal;
  ctx.plugin.activeInterviewOwner = owner;
  modal.open();
}
