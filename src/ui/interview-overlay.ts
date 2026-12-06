import {
  buildInterviewQueue, DEFAULT_INTERVIEW_COUNT, DEFAULT_MAX_CHAIN_LENGTH, findManualFollowUps,
  formatClock, formatPlaybackRate, formatTotalDuration, insertFollowUp, INTERVIEW_LEVEL_BARS, INTERVIEW_SPEECH_RATES, INTERVIEW_TARGET_SECONDS,
  interviewKeyAction, levelBars, linkMetaFor, nextPlaybackRate, parseInterviewPreferences, selectInterviewPool,
  createSilenceMonitor, speakablePrompt, summarizeInterviewSession, updateSilenceMonitor,
  type InterviewPreferences,
  type InterviewKeyAction, type InterviewLinkMeta, type InterviewLinkMode, type InterviewPhase,
  type InterviewQuestion, type InterviewQueueItem, type InterviewScope,
} from "../core/interview-queue";
import { readKeywordMeaning } from "../core/keyword-note";
import { keywordLinkPath } from "../core/keyword-path";
import type { QuestionRecommendation } from "../core/recommendation-engine";
import { withoutSourceAttribution } from "../core/source-attribution";
import { InterviewMicError, InterviewRecorder, isInterviewRecordingSupported, type InterviewRecording } from "./interview-recorder";
import { InterviewSpeaker, isInterviewSpeechSupported, listKoreanVoices } from "./interview-speaker";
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
  retry: boolean;
  mentioned?: string[];
  mentionTouched?: boolean;
}

export interface InterviewRecorderLike {
  start(): void;
  stop(): Promise<InterviewRecording | null>;
  discard(): Promise<void>;
  releaseStream(): void;
  dispose(): void;
  getLevel?(): number;
}

export interface InterviewKeywordContent {
  title: string;
  filePath: string;
  markdown: string | null;
  warning?: string;
}

export interface InterviewSpeakerLike {
  speak(text: string): Promise<void>;
  cancel(): void;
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
  targetSeconds?: number;
  blindMode?: boolean;
  keywordCheck?: boolean;
  reviewAutoPlay?: boolean;
  onReviewAutoPlayChange?: (on: boolean) => void;
  onRetry?: (questionIds: string[]) => void;
  loadKeywordMeaning?: (target: string, label: string, sourcePath: string) => Promise<InterviewKeywordContent>;
  speaker?: InterviewSpeakerLike | null;
  hidePromptWhileSpeaking?: boolean;
}

export class InterviewSession {
  private root: HTMLDivElement | null = null;
  private screen: HTMLDivElement | null = null;
  private confirm: HTMLDivElement | null = null;
  private keywordSheet: HTMLDivElement | null = null;
  private keywordTrigger: HTMLButtonElement | null = null;
  private keywordRevision = 0;
  private previousFocus: Element | null = null;
  private wasFullscreen = false;
  private fullscreenExitedAt = -Infinity;
  private audio: HTMLAudioElement | null = null;
  private probingDuration = false;
  private effectiveDurationSec = 0;
  private autoPlayPending = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private silenceMonitor = createSilenceMonitor();
  private recordedMs = 0;
  private speechRevision = 0;
  private readingQuestion = false;
  private speechDelay: ReturnType<typeof setTimeout> | null = null;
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
  private reviewAutoPlay: boolean;
  private readonly targetMs: number;
  private followUps: QuestionRecommendation[] = [];

  constructor(private readonly options: InterviewSessionOptions) {
    this.queued = [...options.queue];
    const { playbackRate, targetSeconds } = parseInterviewPreferences(options);
    this.playbackRate = playbackRate;
    this.targetMs = targetSeconds * 1000;
    this.reviewAutoPlay = options.reviewAutoPlay ?? false;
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
    this.presentQuestion();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const { doc, recorder, onClosed } = this.options;
    this.cancelQuestionSpeech();
    this.dismissKeywordSheet(false);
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
    if (this.options.speaker) hints.push("Space 바로 답하기 · L 다시 듣기");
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
    const container = this.keywordSheet ?? this.confirm ?? this.root;
    if (container && !event.composedPath().includes(container)) container.focus();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const action = interviewKeyAction(this.phase, event);
    if (this.keywordSheet) {
      event.stopPropagation();
      // 시트 안 버튼(닫기)에 포커스가 있으면 Enter·Space는 버튼 클릭으로 넘긴다.
      const active = this.options.doc.activeElement;
      // 별도 창(팝아웃)·테스트 창에서도 맞게 instanceof 대신 tagName으로 판별한다.
      if (isActivationKey(event.code) && !event.isComposing && active?.tagName === "BUTTON"
        && this.keywordSheet.contains(active)) return;
      event.preventDefault();
      if (action === "escape") this.dismissKeywordSheet();
      return;
    }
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
    else if (action === "skip-speech") this.skipSpeech();
    else if (action === "replay-question" && this.options.speaker) this.transition(() => this.replayQuestion());
    else if (action === "followup") this.advanceFollowUp();
    else if (action === "next" && this.phase === "practicing") this.transition(() => this.advance());
    // 리뷰 마지막 문제에서 다음으로 가면 끝내기 확인을 띄워 키보드만으로 마칠 수 있게 한다.
    else if (action === "next") {
      if (this.reviewIndex + 1 < this.completedItems.length) this.goToReview(this.reviewIndex + 1);
      else this.requestClose();
    }
    else if (action === "prev") this.goToReview(this.reviewIndex - 1);
    else if (action === "toggle-play") this.togglePlayback();
    else if (action === "toggle-retry") this.toggleRetry();
    else if (action === "toggle-autoplay") this.toggleAutoPlay();
    else if (action === "back5") this.seekBy(-5);
    else if (action === "forward5") this.seekBy(5);
    else if (action === "rate") this.screen?.querySelector<HTMLButtonElement>('.mia-interview-player button[data-action="rate"]')?.click();
    else if (action.startsWith("mention-")) {
      // 숫자 N은 화면에 보이는 N번째 핵심 키워드의 「언급?」 버튼과 같다. 없으면 조용히 무시한다.
      const index = Number(action.slice("mention-".length)) - 1;
      this.screen?.querySelectorAll<HTMLButtonElement>('button[data-action="mention"]')[index]?.click();
    }
  }

  private transition(run: () => Promise<void>): void {
    if (this.pending || !this.root) return;
    const screen = this.screen;
    const buttons = screen?.querySelectorAll<HTMLButtonElement>(
      'button:is([data-action="next-question"], [data-action="rerecord"], [data-action="replay-question"]):enabled',
    );
    const focused = screen?.ownerDocument.activeElement ?? null;
    screen?.setAttribute("aria-busy", "true");
    buttons?.forEach(button => { button.disabled = true; });
    this.pending = Promise.resolve().then(() => {
      if (this.isOpen) return run();
    }).catch(() => {
      if (this.isOpen) this.notify("면접 화면을 전환하지 못했습니다.");
    }).finally(() => {
      this.pending = null;
      if (!screen?.isConnected) return;
      screen.removeAttribute("aria-busy");
      buttons?.forEach(button => { button.disabled = false; });
      // 같은 화면이 남는 전환(다시 녹음 등)에서는 비활성화로 잃은 키보드 포커스를 돌려준다.
      const doc = screen.ownerDocument;
      if (focused instanceof doc.defaultView!.HTMLElement && focused.isConnected
        && [...(buttons ?? [])].includes(focused as HTMLButtonElement)
        && (doc.activeElement === null || doc.activeElement === doc.body)) focused.focus();
    });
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

  /** 무음 시간은 질문(녹음)마다 새로 잰다. 한 번 목소리를 들은 뒤 다시 알리지 않는 것(heardVoice)은 면접 전체에 유지한다. */
  private resetSilenceWarning(): void {
    this.silenceMonitor = { ...this.silenceMonitor, silentSinceMs: null, warningVisible: false };
    const warning = this.screen?.querySelector<HTMLElement>(".mia-interview-silence");
    if (warning) warning.hidden = true;
  }

  private presentQuestion(): void {
    // 질문을 읽어 주는 동안 앞 질문의 무음 경고가 남지 않게 한다.
    this.resetSilenceWarning();
    const question = this.options.questions.get(this.queued[this.currentIndex]!.questionId);
    const { speaker } = this.options;
    if (speaker && question) void this.readQuestion(speaker, question);
    else this.startRecording();
  }

  private async readQuestion(speaker: InterviewSpeakerLike, question: InterviewQuestion): Promise<void> {
    const revision = ++this.speechRevision;
    this.readingQuestion = true;
    this.updateSpeechControls(true);
    try {
      await speaker.speak(speakablePrompt(question.heading, question.questionMarkdown));
    } catch {
      // 음성 재생에 실패해도 질문을 보여 주고 답변을 진행한다.
    }
    if (revision !== this.speechRevision) return;
    this.readingQuestion = false;
    this.updateSpeechControls(false);
    if (!this.options.recorder) return;
    this.speechDelay = setTimeout(() => {
      this.speechDelay = null;
      if (revision === this.speechRevision && this.isOpen && !this.recordingStarted) this.startRecording();
    }, 200);
  }

  private updateSpeechControls(reading: boolean): void {
    const speaking = this.screen?.querySelector<HTMLElement>(".mia-interview-speaking");
    const prompt = this.screen?.querySelector<HTMLElement>(".mia-interview-question");
    const reveal = speaking?.querySelector<HTMLButtonElement>('button[data-action="show-prompt"]');
    if (speaking) speaking.hidden = !reading;
    if (prompt) prompt.hidden = reading && this.options.hidePromptWhileSpeaking === true;
    if (reveal) reveal.hidden = !prompt?.hidden;
  }

  private cancelQuestionSpeech(): void {
    if (!this.options.speaker) return;
    this.speechRevision++;
    this.readingQuestion = false;
    if (this.speechDelay !== null) clearTimeout(this.speechDelay);
    this.speechDelay = null;
    this.options.speaker.cancel();
    this.updateSpeechControls(false);
  }

  private skipSpeech(): void {
    if (!this.readingQuestion) return;
    this.cancelQuestionSpeech();
    this.startRecording();
  }

  private async replayQuestion(): Promise<void> {
    this.cancelQuestionSpeech();
    if (this.recordingStarted && !await this.discardRecording()) return;
    if (this.isOpen) this.presentQuestion();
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
      if (recording) {
        const elapsed = Date.now() - start;
        status.textContent = this.targetMs ? `${formatClock(elapsed)} / ${formatClock(this.targetMs)}` : formatClock(elapsed);
        if (this.targetMs && elapsed >= this.targetMs) status.dataset.overtime = "true";
        else delete status.dataset.overtime;
      }
      else this.clearTimer();
    };
    this.timer = setInterval(update, 1000);
    update();
    if (!status.hidden) this.startLevelMeter(recorder);
  }

  private startLevelMeter(recorder: InterviewRecorderLike): void {
    const bars = this.screen?.querySelectorAll(".mia-interview-level span");
    const warning = this.screen?.querySelector<HTMLElement>(".mia-interview-silence");
    if (!bars?.length || typeof recorder.getLevel !== "function") return;
    this.resetSilenceWarning();
    this.levelTimer = setInterval(() => {
      if ("isRecording" in recorder && recorder.isRecording !== true) {
        this.clearTimer();
        const status = this.screen?.querySelector<HTMLElement>(".mia-interview-rec");
        if (status) status.hidden = true;
        return;
      }
      let level = 0;
      try { level = recorder.getLevel!(); } catch { /* 입력을 읽지 못한 동안 무음으로 처리한다. */ }
      const lit = levelBars(level);
      this.recordedMs += 100;
      this.silenceMonitor = updateSilenceMonitor(this.silenceMonitor, level, this.recordedMs);
      if (warning) warning.hidden = !this.silenceMonitor.warningVisible;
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
    this.cancelQuestionSpeech();
    this.clearTimer();
    const started = this.recordingStarted;
    this.recordingStarted = false;
    // 질문 도중 마이크가 끊긴 경우 녹음기가 이미 끊김을 알렸으므로 여기서 다시 알리지 않는다.
    const lostMidway = started && recorder !== null && "isRecording" in recorder && recorder.isRecording !== true;
    let recording: InterviewRecording | null = null;
    try {
      if (started && recorder) recording = await recorder.stop();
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
      ...entry, order: this.currentIndex + 1, recording, recordingStatus, reviewed: false, retry: false,
    });
    if (this.currentIndex + 1 < this.queued.length) {
      this.practiceIndex++;
      this.render();
      this.presentQuestion();
    } else {
      recorder?.releaseStream();
      this.currentPhase = "completed";
      this.render();
    }
  }

  private async rerecord(): Promise<void> {
    if (!this.options.recorder) return;
    this.cancelQuestionSpeech();
    if (this.recordingStarted && !await this.discardRecording()) return;
    if (this.isOpen) this.startRecording();
  }

  private async discardRecording(): Promise<boolean> {
    this.clearTimer();
    try {
      await this.options.recorder?.discard();
      this.recordingStarted = false;
      return true;
    } catch {
      if (this.isOpen) {
        this.notify("이전 녹음을 버리지 못했습니다.");
        // 녹음기를 안전하게 비우지 못했으므로 낭독을 시작하지 않는다.
      }
      return false;
    }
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
      this.cancelQuestionSpeech();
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
    if (!item || (item.reviewed && index === this.reviewIndex)) return;
    this.reviewingIndex = index;
    item.reviewed = true;
    this.render();
    const selected = this.screen?.querySelector<HTMLElement>('button[aria-current="step"]');
    selected?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private get recordingCount(): number {
    return this.items.filter(item => item.recordingStatus === "recorded").length;
  }

  private checkedQuestions(): string[] {
    return this.completedItems.filter(item => item.retry).map(item => item.questionId);
  }

  private retryChecked(): void {
    const ids = this.checkedQuestions();
    if (!ids.length || !this.options.onRetry) return;
    this.close();
    this.options.onRetry(ids);
  }

  private updateRetryAction(actions: HTMLElement): void {
    const count = this.checkedQuestions().length;
    const existing = actions.querySelector<HTMLButtonElement>('button[data-action="retry-checked"]');
    if (!count || !this.options.onRetry) {
      existing?.remove();
      return;
    }
    const label = `체크한 ${count}문제 다시 연습`;
    if (existing) existing.textContent = label;
    else actions.prepend(this.button("retry-checked", label, () => this.retryChecked()));
  }

  private toggleRetry(): void {
    const item = this.completedItems[this.reviewIndex];
    if (!item || !this.screen) return;
    item.retry = !item.retry;
    this.screen.querySelector('button[data-action="toggle-retry"]')?.setAttribute("aria-pressed", String(item.retry));
    const navButton = this.screen.querySelector<HTMLButtonElement>(`.mia-interview-nav button[data-index="${this.reviewIndex}"]`);
    if (navButton) {
      if (item.retry) navButton.dataset.retry = "true";
      else delete navButton.dataset.retry;
    }
    const actions = this.screen.querySelector<HTMLElement>(".mia-interview-bar .mia-interview-actions");
    if (actions) this.updateRetryAction(actions);
  }

  private requestClose(): void {
    const retryCount = this.phase === "reviewing" && this.options.onRetry ? this.checkedQuestions().length : 0;
    if (this.phase !== "practicing" && !this.recordingCount && !retryCount) {
      this.close();
      return;
    }
    if (!this.root || this.confirm || this.keywordSheet) return;
    const confirm = this.element("div", "mia-interview-confirm");
    confirm.setAttribute("role", "alertdialog");
    confirm.setAttribute("aria-modal", "true");
    confirm.setAttribute("aria-label", "면접 종료 확인");
    confirm.tabIndex = -1;
    const card = this.element("div", "mia-interview-confirm-card");
    const practicing = this.phase === "practicing";
    const reviewing = this.phase === "reviewing";
    const count = this.recordingCount;
    // 녹음 없이 리뷰하다 「다시 연습」만 체크한 경우에는 녹음 삭제 대신 체크한 문제를 안내한다.
    const retryOnly = reviewing && !count && retryCount > 0;
    card.append(this.element("h2", "", reviewing ? "리뷰를 끝낼까요?" : "면접을 종료할까요?"),
      this.element("p", "", count
        ? `${reviewing ? "리뷰를 끝내면 이번 세션의" : "종료하면"} 녹음 ${count}개가 모두 삭제됩니다.`
        : retryOnly
          ? `체크한 ${retryCount}문제를 다시 연습하지 않고 리뷰를 끝낼까요?`
          : "아직 저장된 녹음이 없습니다. 지금 질문의 답변은 저장되지 않습니다."));
    const actions = this.element("div", "mia-interview-actions");
    // 「지금까지로 리뷰하기」는 실전 중에만 의미가 있다 (완료·리뷰 화면에서는 이미 리뷰할 수 있음).
    if (practicing && this.items.length) {
      actions.append(this.button("confirm-review", `지금까지 녹음한 ${this.items.length}문제로 리뷰하기`,
        () => this.transition(() => this.finishEarly())));
    }
    if (retryCount) {
      actions.append(this.button("confirm-retry", `체크한 ${retryCount}문제 다시 면접 보기`, () => this.retryChecked()));
    }
    actions.append(
      this.button("confirm-discard", retryOnly ? "그냥 종료" : "녹음 버리고 종료", () => this.close(), "mod-warning"),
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
      if (this.keywordSheet && !this.keywordSheet.contains(button) && action !== "keyword") return;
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
    this.renderMarkdownInto(body, text, sourcePath);
  }

  private renderMarkdownInto(body: HTMLElement, text: string, sourcePath: string): void {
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
    this.dismissKeywordSheet(false);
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
    const prompt = withoutSourceAttribution(question.questionMarkdown);
    const hasPrompt = prompt.trim() !== "" && question.questionMarkdown.trim() !== question.heading.trim();
    // 실전에서는 제목(큰 주제)을 빼고 질문 본문만 보여 준다. 리뷰에서는 맥락을 위해 제목도 함께 보여 준다.
    // 본문이 없거나 제목과 같은 문제는 제목만 보여 준다 (출처 표시 줄은 숨김).
    if (review || !hasPrompt) card.append(this.title(question.heading, question.filePath));
    if (hasPrompt) this.markdown(card, prompt, question.filePath);
    return card;
  }

  private renderPractice(screen: HTMLElement): void {
    const item = this.queued[this.currentIndex]!;
    const blindMode = this.options.blindMode === true;
    const extra = this.queued.filter(entry => entry.extra).length;
    const progress = blindMode ? "진행 중" : `${this.currentIndex + 1} / ${this.queued.length - extra}${extra ? ` (+${extra})` : ""}`;
    const bar = this.element("header", "mia-interview-bar");
    bar.append(this.element("span", "mia-interview-progress", progress));
    if (!blindMode && item.linkMeta) bar.append(this.element("span", "mia-interview-link-badge", "↳ 연계 질문"));
    const actions = this.element("div", "mia-interview-actions");
    const finish = this.button("finish-early", "여기까지 하고 리뷰", () => this.transition(() => this.finishEarly()));
    finish.disabled = !this.items.length;
    actions.append(finish, ...this.fullscreenButtons(), this.button("close", "닫기 (Esc)", () => this.requestClose()));
    bar.append(actions);
    const body = this.element("main", "mia-interview-practice");
    const question = this.options.questions.get(item.questionId);
    if (question) body.append(this.questionCard(question));
    if (this.options.speaker) {
      const speaking = this.element("div", "mia-interview-speaking");
      speaking.hidden = true;
      const status = this.element("span", "", "질문 읽는 중…");
      status.setAttribute("role", "status");
      speaking.append(status, this.button("skip-speech", "바로 답하기", () => this.skipSpeech()));
      if (this.options.hidePromptWhileSpeaking) {
        const reveal = this.button("show-prompt", "질문 보기", () => {
          const prompt = body.querySelector<HTMLElement>(".mia-interview-question");
          if (prompt) prompt.hidden = false;
          reveal.hidden = true;
        });
        speaking.append(reveal);
      }
      body.prepend(speaking);
    }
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
        const warning = this.element("p", "mia-interview-silence", "마이크 소리가 들리지 않습니다. 음소거 또는 입력 장치를 확인하세요.");
        warning.setAttribute("role", "status");
        warning.setAttribute("aria-live", "polite");
        warning.hidden = !this.silenceMonitor.warningVisible;
        screen.append(warning);
        const level = this.element("span", "mia-interview-level");
        level.setAttribute("aria-hidden", "true");
        for (let index = 0; index < INTERVIEW_LEVEL_BARS; index++) level.append(this.element("span"));
        footer.append(level);
      }
    }
    footer.append(this.element("span", "mia-interview-hint"));
    if (this.followUps.length) {
      const label = blindMode ? "연계 질문 이어받기" : `연계 질문 이어받기 (${this.followUps.length})`;
      footer.append(this.button("followup", label,
        () => this.handleKeyAction("followup"), "mia-interview-followup"));
    }
    // 키보드 없이(태블릿 터치) 진행할 수 있는 버튼. 단축키와 같은 동작을 부른다.
    const touch = this.element("div", "mia-interview-touch");
    if (this.options.recorder) touch.append(this.button("rerecord", "다시 녹음", () => this.handleKeyAction("rerecord")));
    const last = this.currentIndex + 1 >= this.queued.length;
    touch.append(this.button("next-question", last && !blindMode ? "마치기" : "다음 질문", () => this.handleKeyAction("next"), "mod-cta"));
    footer.append(touch);
    screen.append(footer);
  }

  private renderCompleted(screen: HTMLElement): void {
    const card = this.element("section", "mia-interview-completed");
    const stats = summarizeInterviewSession(this.items.map(({ order, recording }) => ({
      order, durationMs: recording?.durationMs ?? null,
    })), this.targetMs / 1000);
    const summary = `${stats.totalQuestions}문제 완료 · 녹음 ${stats.recordedCount}개 · 총 답변 시간 ${formatTotalDuration(stats.totalDurationMs)}`;
    card.append(this.element("h2", "", "면접 연습 완료"), this.element("p", "mia-interview-summary", summary));
    if (stats.averageDurationMs !== null && stats.longest) {
      const description = `평균 ${formatTotalDuration(stats.averageDurationMs)} · 최장 ${stats.longest.order}번 (${formatClock(stats.longest.durationMs)})`;
      const overtime = this.targetMs ? ` · 목표 초과 ${stats.overtimeCount}문제` : "";
      card.append(this.element("p", "mia-interview-stats", description + overtime));
    }
    const actions = this.element("div", "mia-interview-actions");
    actions.append(
      this.button("enter-review", "리뷰 모드로 들어가기", () => this.handleKeyAction("enter-review"), "mod-cta"),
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
      if (item.retry) button.dataset.retry = "true";
      if (this.options.keywordCheck === true && item.mentionTouched) {
        const question = this.options.questions.get(item.questionId);
        if (question) this.updateMissedMarker(button, item, this.missedKeywords(question, item).length);
      }
      if (item.recording && this.isOvertime(item.recording.durationMs)) button.dataset.overtime = "true";
      if (index === this.reviewIndex) button.setAttribute("aria-current", "step");
      nav.append(button);
    });
    const actions = this.element("div", "mia-interview-actions");
    actions.append(...this.fullscreenButtons(), this.button("end-review", "리뷰 끝내기", () => this.requestClose()));
    this.updateRetryAction(actions);
    bar.append(nav, actions);
    screen.append(bar);

    const item = this.completedItems[this.reviewIndex]!;
    const question = this.options.questions.get(item.questionId);
    const body = this.element("main", "mia-interview-review");
    const retry = this.button("toggle-retry", "다시 연습 (M)", () => this.toggleRetry());
    retry.setAttribute("aria-pressed", String(item.retry));
    // 재생 막대와 다시 연습 토글은 맨 위 한 줄에 고정해, 문제를 넘기거나 답안을 내려 읽어도 같은 자리에 있게 한다.
    const controls = this.element("div", "mia-interview-review-controls");
    controls.append(this.player(item.recording), retry);
    body.append(controls);
    if (question) body.append(this.questionCard(question, item), this.answerCard(question, item));
    screen.append(body);
  }

  private missedKeywords(question: InterviewQuestion, item: InterviewSessionItem) {
    return question.coreKeywords.filter(({ target }) => !item.mentioned?.includes(target));
  }

  private updateMissedMarker(button: HTMLButtonElement, item: InterviewSessionItem, missed: number): void {
    // 테두리 색만으로는 화면 낭독기가 알 수 없어 설명(aria-description·title)에도 남긴다.
    if (item.mentionTouched && missed > 0) {
      button.dataset.missed = "true";
      button.setAttribute("aria-description", `빠뜨린 핵심 키워드 ${missed}개`);
      button.title = `빠뜨린 핵심 키워드 ${missed}개`;
    } else {
      delete button.dataset.missed;
      button.removeAttribute("aria-description");
      button.removeAttribute("title");
    }
  }

  private answerCard(question: InterviewQuestion, item: InterviewSessionItem): HTMLElement {
    const card = this.element("article", "mia-interview-answer");
    card.append(this.element("h2", "", "모범답안"));
    this.markdown(card, withoutSourceAttribution(question.answerMarkdown), question.filePath);
    const groups = [
      { label: "핵심 키워드", keywords: question.coreKeywords, check: this.options.keywordCheck === true },
      { label: "보조 키워드", keywords: question.subKeywords },
    ];
    for (const { label, keywords, check } of groups) {
      if (!keywords.length) continue;
      const row = this.element("div", "mia-interview-keywords");
      row.append(this.element("span", "mia-interview-meta", label));
      const summary = check ? this.element("p", "mia-interview-mention-summary") : null;
      const toggles: Array<{ target: string; button: HTMLButtonElement }> = [];
      const updateMentions = () => {
        if (!summary) return;
        for (const { target, button } of toggles) {
          const pressed = item.mentioned?.includes(target) ?? false;
          button.setAttribute("aria-pressed", String(pressed));
          button.textContent = pressed ? "언급 ✓" : "언급?";
        }
        const missed = this.missedKeywords(question, item);
        summary.textContent = `핵심 키워드 ${keywords.length - missed.length}/${keywords.length} 언급`;
        if (item.mentionTouched && missed.length) {
          const labels = missed.map(({ target, label }) => label || target);
          summary.textContent += ` · 빠뜨린 키워드: ${labels.join(", ")} — M으로 다시 연습에 넣을 수 있습니다`;
        }
        const navButton = this.screen?.querySelector<HTMLButtonElement>(`.mia-interview-nav button[data-index="${this.reviewIndex}"]`);
        if (navButton) this.updateMissedMarker(navButton, item, missed.length);
      };
      for (const { target, label: alias } of keywords) {
        const label = alias || target;
        // 언급 체크가 있으면 칩과 체크 버튼을 한 덩어리로 묶어, 좁은 화면에서 서로 다른 줄로 갈라지지 않게 한다.
        const holder = summary ? this.element("span", "mia-interview-mention-pair") : row;
        if (holder !== row) row.append(holder);
        if (!this.options.loadKeywordMeaning) {
          holder.append(this.element("span", "mia-interview-chip", label));
        } else {
          const chip = this.button("keyword", label,
            () => { void this.openKeywordSheet(chip, target, label, question.filePath); }, "mia-interview-chip");
          chip.setAttribute("aria-label", `${label} 의미 보기`);
          holder.append(chip);
        }
        if (summary) {
          const button = this.button("mention", "언급?", () => {
            const mentioned = item.mentioned ?? [];
            item.mentioned = mentioned.includes(target) ? mentioned.filter(entry => entry !== target) : [...mentioned, target];
            item.mentionTouched = true;
            updateMentions();
          }, "mia-interview-mention");
          // 숫자 키 단축키는 1~9번째 핵심 키워드까지만 있다.
          const shortcut = toggles.length < 9 ? String(toggles.length + 1) : null;
          button.setAttribute("aria-label", `${label} 언급함`);
          if (shortcut) {
            button.setAttribute("aria-keyshortcuts", shortcut);
            button.title = `언급 체크 (${shortcut})`;
          }
          toggles.push({ target, button });
          holder.append(button);
        }
      }
      card.append(row);
      if (summary) {
        updateMentions();
        card.append(summary);
      }
    }
    return card;
  }

  private async openKeywordSheet(trigger: HTMLButtonElement, target: string, label: string, sourcePath: string): Promise<void> {
    const { loadKeywordMeaning } = this.options;
    if (!this.root || !this.screen || !loadKeywordMeaning) return;
    this.dismissKeywordSheet(false);
    const revision = ++this.keywordRevision;
    const sheet = this.element("div", "mia-interview-keyword-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", `${label} 의미 보기`);
    sheet.tabIndex = -1;
    const body = this.element("div", "mia-interview-keyword-body markdown-rendered", "불러오는 중…");
    const card = this.element("div", "mia-interview-confirm-card");
    const close = this.button("close-keyword", "닫기", () => this.dismissKeywordSheet());
    card.append(this.element("h2", "", label), body, close);
    sheet.append(card);
    sheet.addEventListener("click", event => { if (event.target === sheet) this.dismissKeywordSheet(); });
    this.keywordSheet = sheet;
    this.keywordTrigger = trigger;
    this.screen.inert = true;
    this.root.append(sheet);
    close.focus();
    try {
      const content = await loadKeywordMeaning(target, label, sourcePath);
      if (revision !== this.keywordRevision) return;
      body.textContent = "";
      if (content.markdown?.trim()) this.renderMarkdownInto(body, content.markdown, content.filePath);
      // 노트가 없을 때는 경고 한 줄만 보여 준다.
      else if (!content.warning) body.textContent = "아직 의미가 적혀 있지 않습니다.";
      if (content.warning) body.after(this.element("p", "mia-warning", content.warning));
    } catch {
      if (revision === this.keywordRevision) body.textContent = "의미를 불러오지 못했습니다.";
    }
  }

  private dismissKeywordSheet(restoreFocus = true): void {
    if (!this.keywordSheet) return;
    this.keywordRevision++;
    this.keywordSheet.remove();
    this.keywordSheet = null;
    if (this.screen) this.screen.inert = false;
    const trigger = this.keywordTrigger;
    this.keywordTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }

  private player(recording: InterviewRecording | null): HTMLElement {
    const player = this.element("section", "mia-interview-player");
    if (!recording) {
      player.textContent = "녹음 없음";
      return player;
    }
    const audio = this.element("audio");
    this.audio = audio;
    this.autoPlayPending = this.reviewAutoPlay;
    this.effectiveDurationSec = recording.durationMs / 1000;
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
    const autoPlay = this.button("toggle-autoplay", "자동 재생", () => this.toggleAutoPlay());
    autoPlay.setAttribute("aria-pressed", String(this.reviewAutoPlay));
    autoPlay.title = "문제 넘길 때 자동 재생 (A)";
    const seek = this.element("input", "mia-interview-seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = String(this.effectiveDurationSec);
    seek.step = "any";
    seek.value = "0";
    seek.setAttribute("aria-label", "녹음 재생 위치");
    const time = this.element("span", "mia-interview-time");
    if (this.isOvertime(recording.durationMs)) time.dataset.overtime = "true";
    let draggingSeek = false;
    const updateTime = () => {
      if (this.audio !== audio || this.probingDuration) return;
      const seconds = draggingSeek ? Number(seek.value) : Math.min(this.effectiveDurationSec, audio.currentTime);
      if (!draggingSeek) seek.value = String(seconds);
      time.textContent = `${formatClock(seconds * 1000)} / ${formatClock(this.effectiveDurationSec * 1000)}`;
    };
    const updateDuration = () => {
      if (this.audio !== audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      this.effectiveDurationSec = audio.duration;
      seek.max = String(audio.duration);
      updateTime();
    };
    const updateToggle = () => {
      toggle.textContent = this.autoPlayPending || (!audio.paused && !audio.ended) ? "일시정지" : "내 녹음 듣기";
    };
    // 막대를 끄는 동안에는 재생 시간 갱신이 손잡이를 되돌리지 않게 한다. 주 버튼일 때만 시작하고,
    // 막대 밖에서 손을 떼도 풀리도록 문서에서 놓기를 한 번 받는다.
    const stopDragging = () => { draggingSeek = false; };
    seek.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== undefined && event.button !== 0) return;
      draggingSeek = true;
      for (const type of ["pointerup", "pointercancel"] as const) {
        seek.ownerDocument.addEventListener(type, stopDragging, { capture: true, once: true });
      }
    });
    for (const type of ["change", "lostpointercapture"] as const) seek.addEventListener(type, stopDragging);
    seek.addEventListener("input", () => this.seekTo(Number(seek.value)));
    audio.addEventListener("timeupdate", updateTime);
    audio.addEventListener("durationchange", updateDuration);
    audio.addEventListener("loadedmetadata", updateDuration);
    audio.addEventListener("play", updateToggle);
    audio.addEventListener("pause", () => {
      if (this.audio === audio) this.autoPlayPending = false;
      updateToggle();
    });
    audio.addEventListener("ended", updateToggle);
    this.prepareWebmDuration(audio, ready => {
      updateTime();
      if (!this.autoPlayPending) return;
      this.autoPlayPending = false;
      updateToggle();
      if (ready) this.playAudio(audio);
    });
    updateTime();
    updateToggle();
    audio.src = recording.url;
    this.applyPlaybackRate(audio);
    player.append(audio, toggle, this.button("back5", "−5초", () => this.handleKeyAction("back5")),
      this.button("forward5", "+5초", () => this.handleKeyAction("forward5")), rate, autoPlay, seek, time);
    return player;
  }

  private isOvertime(durationMs: number): boolean {
    return this.targetMs > 0 && durationMs > this.targetMs;
  }

  private applyPlaybackRate(audio: HTMLAudioElement): void {
    try { audio.defaultPlaybackRate = this.playbackRate; } catch { /* 현재 재생 배속은 계속 적용한다. */ }
    audio.playbackRate = this.playbackRate;
  }

  private prepareWebmDuration(audio: HTMLAudioElement, onReady: (ready: boolean) => void): void {
    audio.addEventListener("loadedmetadata", () => {
      if (this.audio !== audio) return;
      if (Number.isFinite(audio.duration)) {
        onReady(true);
        return;
      }
      let done = false;
      let fallback: ReturnType<typeof setTimeout> | null = null;
      const reset = () => {
        if (done) return;
        done = true;
        if (fallback !== null) clearTimeout(fallback);
        audio.removeEventListener("durationchange", reset);
        audio.removeEventListener("timeupdate", reset);
        if (this.audio !== audio) return;
        const resetSucceeded = this.setAudioTime(audio, 0);
        this.probingDuration = false;
        onReady(resetSucceeded);
      };
      audio.addEventListener("durationchange", reset, { once: true });
      audio.addEventListener("timeupdate", reset, { once: true });
      this.probingDuration = true;
      if (!this.setAudioTime(audio, 1e9)) reset();
      // 보정 이벤트가 끝내 오지 않아도 재생·탐색이 막히지 않도록 일정 시간 뒤 보정을 끝낸다.
      else fallback = setTimeout(reset, WEBM_PROBE_TIMEOUT_MS);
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
    if (!this.audio || this.probingDuration) return;
    this.setAudioTime(this.audio, Math.max(0, Math.min(seconds, this.effectiveDurationSec)));
  }

  private seekBy(seconds: number): void {
    if (this.audio) this.seekTo(this.audio.currentTime + seconds);
  }

  private togglePlayback(): void {
    const audio = this.audio;
    if (!audio) return;
    const pending = this.autoPlayPending;
    this.cancelAutoPlay();
    try {
      if (pending || !audio.paused) audio.pause();
      else if (this.probingDuration) {
        // 길이 보정 중에 누르면 보정이 끝나는 대로 재생하도록 예약한다.
        this.autoPlayPending = true;
        const toggle = this.screen?.querySelector('button[data-action="toggle-play"]');
        if (toggle) toggle.textContent = "일시정지";
      } else this.playAudio(audio);
    } catch {
      // 브라우저가 재생을 거절해도 리뷰는 계속할 수 있다.
    }
  }

  private playAudio(audio: HTMLAudioElement): void {
    try { void audio.play()?.catch(() => {}); } catch { /* 브라우저가 재생을 거절해도 리뷰를 유지한다. */ }
  }

  private cancelAutoPlay(): void {
    if (!this.autoPlayPending) return;
    this.autoPlayPending = false;
    const toggle = this.screen?.querySelector('button[data-action="toggle-play"]');
    if (toggle && this.audio?.paused) toggle.textContent = "내 녹음 듣기";
  }

  private toggleAutoPlay(): void {
    this.reviewAutoPlay = !this.reviewAutoPlay;
    if (!this.reviewAutoPlay) this.cancelAutoPlay();
    this.screen?.querySelector('button[data-action="toggle-autoplay"]')?.setAttribute("aria-pressed", String(this.reviewAutoPlay));
    this.options.onReviewAutoPlayChange?.(this.reviewAutoPlay);
  }

  private clearAudio(): void {
    this.autoPlayPending = false;
    this.probingDuration = false;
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
const targetOptions = INTERVIEW_TARGET_SECONDS.map(seconds => [
  seconds, { 0: "없음", 30: "30초", 60: "1분", 90: "1분 30초" }[seconds],
] as const);
const speechRateOptions = INTERVIEW_SPEECH_RATES.map(rate => [rate, `${rate === 1 ? "보통" : `${rate}배`}`] as const);

/** WebM 길이 보정 이벤트를 기다리는 최대 시간(ms). */
const WEBM_PROBE_TIMEOUT_MS = 1500;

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
  const { hesitationFilter } = ctx.plugin.studyUi.features;
  const subjects = [...new Set([
    ...ctx.plugin.listSubjects(),
    ...ctx.plugin.index.registered.map(question => question.subject),
  ])].sort((a, b) => a.localeCompare(b, "ko"));
  const subjectOptions = subjects.map(subject => [subject, subject] as const);

  class InterviewSetupModal extends Modal {
    private readonly scopeOptions: Array<readonly [InterviewScope, string]> = [
      ["all", "전체"], ["weak", "취약만 (못 암기·애매)"], ["leech", "자주 틀리는 문제"],
    ];
    private selectedScope: InterviewScope = (entry.scope === "subject" && !subjects.length)
      || (entry.scope === "hesitant" && !hesitationFilter) ? "all" : entry.scope;
    private subject = entry.subject && subjects.includes(entry.subject) ? entry.subject : subjects[0];
    private readonly supported = isInterviewRecordingSupported();
    private readonly speechSupported = isInterviewSpeechSupported();
    private readonly latest: InterviewPreferences = { ...ctx.plugin.studyUi.interviewPreferences };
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
      if (hesitationFilter) this.scopeOptions.push(["hesitant", "망설인 문제 (25초 이상)"]);
      if (subjects.length) this.scopeOptions.push(["subject", "특정 과목"]);
      if (entry.scope === "filtered") this.scopeOptions.push(["filtered", "현재 목록"]);
      if (!this.speechSupported) this.latest.speakQuestion = false;
    }

    /** 음성 선택·읽기 속도·미리 듣기. 음성 목록이 늦게 오면(voiceschanged) 목록을 다시 채운다. */
    private renderVoiceSettings(): HTMLElement[] {
      const latest = this.latest;
      let select: HTMLSelectElement | null = null;
      const fill = () => {
        if (!select) return;
        const voices = listKoreanVoices();
        select.replaceChildren();
        const add = (value: string, label: string) => {
          const option = select!.ownerDocument.createElement("option");
          option.value = value;
          option.textContent = label;
          select!.append(option);
        };
        add("", voices[0] ? `자동 (${voices[0].name})` : "자동");
        for (const voice of voices) add(voice.voiceURI ?? voice.name, voice.name);
        // 저장된 음성이 이 기기에 없으면 자동으로 둔다.
        select.value = [...select.options].some(option => option.value === latest.voiceURI) ? latest.voiceURI : "";
      };
      const voiceSetting = new Setting(this.controls).setName("음성")
        .setDesc("자연스러운 목소리는 시스템 설정의 손쉬운 사용 → 읽기 및 말하기에서 한국어 Yuna(프리미엄) 음성을 받으면 쓸 수 있습니다.")
        .addDropdown(dropdown => {
          select = dropdown.selectEl;
          fill();
          dropdown.onChange(value => { latest.voiceURI = value; });
        })
        .addButton(button => button.setButtonText("미리 듣기").onClick(() => {
          this.previewSpeaker?.dispose();
          this.previewSpeaker = new InterviewSpeaker(undefined, { voiceURI: latest.voiceURI, rate: latest.speechRate });
          void this.previewSpeaker.speak("안녕하세요. 면접을 시작하겠습니다. 편서풍이 중위도 기후에 미치는 영향을 설명해 주세요.");
        }));
      const synthesis = (globalThis as { speechSynthesis?: EventTarget }).speechSynthesis;
      if (synthesis && typeof synthesis.addEventListener === "function") {
        synthesis.addEventListener("voiceschanged", fill);
        this.detachVoices = () => synthesis.removeEventListener("voiceschanged", fill);
      }
      const rateSetting = this.choice("읽기 속도", speechRateOptions, latest.speechRate, value => { latest.speechRate = value; });
      return [voiceSetting.settingEl, rateSetting.settingEl];
    }

    private previewSpeaker: InterviewSpeaker | null = null;
    private detachVoices: (() => void) | null = null;

    onOpen(): void {
      this.doc.defaultView?.addEventListener("pagehide", this.onPageHide);
      this.setTitle("면접 연습");
      this.modalEl.addClass("mia-setting-controls");
      this.controls = this.contentEl.createEl("fieldset", { cls: "mia-interview-setup-controls" });
      const latest = this.latest;
      this.choice("출제 범위", this.scopeOptions, this.selectedScope, value => {
        this.selectedScope = value;
        if (subjectSetting) subjectSetting.settingEl.hidden = value !== "subject";
        this.updatePreview();
      });
      const subjectSetting = this.subject === undefined ? null : this.choice("과목", subjectOptions, this.subject, value => {
        this.subject = value;
        this.updatePreview();
      });
      if (subjectSetting) subjectSetting.settingEl.hidden = this.selectedScope !== "subject";
      this.choice("문제 수", countOptions, latest.count, value => { latest.count = value; this.updatePreview(); });
      this.choice("연계 방식", linkOptions, latest.linkMode, value => { latest.linkMode = value; });
      this.choice("목표 답변 시간", targetOptions, latest.targetSeconds, value => { latest.targetSeconds = value; });
      new Setting(this.controls).setName("블라인드 압박 모드")
        .setDesc("남은 문항 수와 연계 질문 표시를 숨겨 실제 면접처럼 진행합니다.")
        .addToggle(toggle => toggle.setValue(latest.blindMode === true).onChange(value => { if (value) latest.blindMode = true; else delete latest.blindMode; }));
      new Setting(this.controls).setName("자동 녹음")
        .setDesc(this.supported ? "질문을 열 때마다 마이크 녹음을 시작합니다." : "이 환경에서는 마이크 녹음을 지원하지 않습니다.")
        .addToggle(toggle => toggle.setValue(this.supported && latest.autoRecord).setDisabled(!this.supported).onChange(value => {
          latest.autoRecord = value;
          this.clearMicStatus();
        }));
      const speech = new Setting(this.controls).setName("면접관 음성으로 질문 읽기");
      if (!this.speechSupported) speech.setDesc("이 환경에서는 음성으로 질문을 읽을 수 없습니다.");
      // 음성 읽기를 끄면 그에 딸린 설정(질문 숨기기·음성·속도)은 숨겨 모달을 짧게 유지한다.
      const speechDependents: HTMLElement[] = [];
      const syncSpeechDependents = () => {
        for (const el of speechDependents) el.hidden = !(this.speechSupported && latest.speakQuestion);
      };
      speech.addToggle(toggle => toggle.setValue(latest.speakQuestion).setDisabled(!this.speechSupported).onChange(value => {
        latest.speakQuestion = value;
        syncSpeechDependents();
      }));
      const hidePrompt = new Setting(this.controls).setName("읽는 동안 질문 숨기기").addToggle(toggle => {
        toggle.setValue(latest.hidePromptWhileSpeaking).onChange(value => { latest.hidePromptWhileSpeaking = value; });
      });
      speechDependents.push(hidePrompt.settingEl);
      if (this.speechSupported) speechDependents.push(...this.renderVoiceSettings());
      syncSpeechDependents();
      this.preview = this.contentEl.createEl("p", { cls: "mia-muted", attr: { role: "status" } });
      this.micStatus = this.contentEl.createEl("p", { cls: "mia-warning", attr: { role: "status" } });
      this.micStatus.hidden = true;
      new Setting(this.contentEl)
        .addButton(button => {
          this.skipButton = button.setButtonText("녹음 없이 시작").onClick(() => { void this.start(false); }).buttonEl;
          this.skipButton.hidden = true;
        })
        .addButton(button => {
          this.startButton = button.setButtonText("면접 시작").setCta()
            .onClick(() => { void this.start(this.supported && latest.autoRecord); }).buttonEl;
        });
      this.updatePreview();
    }

    onClose(): void {
      this.doc.defaultView?.removeEventListener("pagehide", this.onPageHide);
      this.previewSpeaker?.dispose();
      this.previewSpeaker = null;
      this.detachVoices?.();
      this.detachVoices = null;
      this.pendingRecorder?.dispose();
      this.pendingRecorder = null;
      if (ctx.plugin.activeInterview === this) { ctx.plugin.activeInterview = null; ctx.plugin.activeInterviewOwner = null; }
      this.contentEl.empty();
    }

    private choice<T extends string | number>(
      label: string, options: ReadonlyArray<readonly [T, string]>, current: T, onChange: (value: T) => void,
    ): import("obsidian").Setting {
      return new Setting(this.controls).setName(label).addDropdown(dropdown => {
        dropdown.selectEl.setAttribute("aria-label", label);
        for (const [value, text] of options) dropdown.addOption(String(value), text);
        dropdown.setValue(String(current)).onChange(value => {
          const option = options.find(([key]) => String(key) === value);
          if (option) onChange(option[0]);
        });
      });
    }

    private pool(): InterviewQuestion[] {
      return selectInterviewPool(ctx.plugin.index.registered, ctx.plugin.store.reviews, {
        ...entry, scope: this.selectedScope, ...(this.subject === undefined ? {} : { subject: this.subject }),
      });
    }

    private clearMicStatus(): void {
      this.micStatus.hidden = this.skipButton.hidden = true;
    }

    private updatePreview(): void {
      const size = this.pool().length;
      const shortage = this.latest.count !== "all" && size > 0 && size < this.latest.count;
      this.preview.textContent = shortage ? `대상 문제가 ${size}개뿐이라 ${size}문제만 출제합니다.` : `대상 문제 ${size}개`;
      this.startButton.disabled = this.skipButton.disabled = this.starting || !size;
    }

    private async start(recordAudio: boolean): Promise<void> {
      if (this.starting || ctx.plugin.activeInterview !== this || !this.pool().length) return;
      this.starting = this.controls.disabled = true;
      this.clearMicStatus();
      this.updatePreview();
      const recorder = recordAudio ? this.createRecorder() : null;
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
          if (pool.length) {
            const queue = buildInterviewQueue(pool, ctx.plugin.store.reviews, ctx.plugin.fsrs, {
              count: this.latest.count, linkMode: this.latest.linkMode, maxChainLength: DEFAULT_MAX_CHAIN_LENGTH,
            });
            this.openSession(pool, queue, recorder);
          } else recorder?.dispose();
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

    private createRecorder(): InterviewRecorder {
      return new InterviewRecorder(undefined, () => {
        new Notice("녹음이 끊겼습니다. 이 질문은 녹음 없음으로 진행합니다.");
      });
    }

    private async retry(pool: InterviewQuestion[], ids: string[]): Promise<void> {
      const { plugin } = ctx;
      if (plugin.activeInterview || !ids.length) return;
      const queue = ids.map(questionId => ({ questionId, linkMeta: null, extra: false }));
      let recorder = this.supported && this.latest.autoRecord ? this.createRecorder() : null;
      const view = this.doc.defaultView;
      const acquiring = { close: () => {
        view?.removeEventListener("pagehide", acquiring.close);
        recorder?.dispose();
        recorder = null;
        if (plugin.activeInterview === acquiring) {
          plugin.activeInterview = null;
          plugin.activeInterviewOwner = null;
        }
      } };
      plugin.activeInterview = acquiring;
      plugin.activeInterviewOwner = owner;
      view?.addEventListener("pagehide", acquiring.close);
      try {
        try {
          await recorder?.acquire();
        } catch {
          recorder?.dispose();
          recorder = null;
          if (plugin.activeInterview !== acquiring) return;
          new Notice("마이크를 다시 열지 못해 녹음 없이 시작합니다.");
        }
        if (plugin.activeInterview === acquiring) {
          this.openSession(pool, queue, recorder);
          recorder = null;
        }
      } catch {
        new Notice("면접을 시작하지 못했습니다.");
      } finally {
        acquiring.close();
      }
    }

    private async loadKeywordMeaning(target: string, label: string, sourcePath: string): Promise<InterviewKeywordContent> {
      const { app } = ctx;
      const file = app.metadataCache.getFirstLinkpathDest(keywordLinkPath(target), sourcePath);
      if (!file) return { title: label, filePath: sourcePath, markdown: null, warning: "키워드 노트가 없습니다." };
      if (file.extension !== "md") {
        return { title: label, filePath: file.path, markdown: null, warning: "이 링크는 노트가 아닌 파일을 가리킵니다." };
      }
      const markdown = await app.vault.cachedRead(file);
      const meaning = /^ {0,3}##\s+의미\s*$/m.test(markdown)
        ? readKeywordMeaning(markdown)
        : markdown.replace(/^\uFEFF?\s*# [^\n]*\n?/, "").trim();
      return { title: label, filePath: file.path, markdown: meaning || null };
    }

    private openSession(pool: InterviewQuestion[], queue: readonly InterviewQueueItem[], recorder: InterviewRecorder | null): void {
      const { app, plugin } = ctx;
      const { reviews } = plugin.store;
      const { fsrs } = plugin;
      const latest = this.latest;
      const questions = new Map(pool.map(question => [question.id, question]));
      const component = new Component();
      const speaker = latest.speakQuestion && this.speechSupported
        ? new InterviewSpeaker(undefined, { voiceURI: latest.voiceURI, rate: latest.speechRate }) : null;
      const session = new InterviewSession({
        doc: this.doc, questions, queue, recorder, linkMode: latest.linkMode,
        playbackRate: latest.playbackRate, targetSeconds: latest.targetSeconds, reviewAutoPlay: latest.reviewAutoPlay,
        speaker, hidePromptWhileSpeaking: latest.hidePromptWhileSpeaking,
        blindMode: latest.blindMode === true,
        keywordCheck: ctx.plugin.studyUi.features.interviewKeywordCheck,
        loadKeywordMeaning: (target, label, path) => this.loadKeywordMeaning(target, label, path),
        onRetry: ids => { void this.retry(pool, ids); },
        onReviewAutoPlayChange: reviewAutoPlay => {
          latest.reviewAutoPlay = reviewAutoPlay;
          this.savePreferences({ ...latest });
        },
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
          speaker?.dispose();
          component.unload();
        },
      });
      const fromSetup = plugin.activeInterview === this;
      this.pendingRecorder = null;
      plugin.activeInterview = session;
      plugin.activeInterviewOwner = owner;
      try {
        if (fromSetup) {
          this.close();
          if (this.origin?.isConnected && "focus" in this.origin && typeof this.origin.focus === "function") this.origin.focus();
        }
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
