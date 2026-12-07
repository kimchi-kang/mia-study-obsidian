import { Component, MarkdownRenderer, Modal, Notice, Platform, Setting } from "obsidian";
import {
  buildInterviewQueue, DEFAULT_INTERVIEW_COUNT, DEFAULT_MAX_CHAIN_LENGTH, findManualFollowUps,
  INTERVIEW_SPEECH_RATES, INTERVIEW_TARGET_SECONDS, selectInterviewPool,
  type InterviewLinkMode, type InterviewPreferences, type InterviewQuestion, type InterviewQueueItem,
  type InterviewScope,
} from "../core/interview-queue";
import { readKeywordDisplayMeaning } from "../core/keyword-note";
import { keywordLinkPath } from "../core/keyword-path";
import { InterviewSession, type InterviewKeywordContent } from "./interview-overlay";
import { InterviewMicError, InterviewRecorder, isInterviewRecordingSupported } from "./interview-recorder";
import { InterviewSpeaker, isInterviewSpeechSupported, listKoreanVoices } from "./interview-speaker";
import type { StudyPageContext } from "./study-page-context";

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

function microphoneMessage(error: unknown): string {
  const kind = error instanceof InterviewMicError ? error.kind : "other";
  if (kind === "denied") return "마이크 권한이 거부됐습니다. 시스템 설정 → 개인정보 보호 및 보안 → 마이크 → Obsidian에서 허용할 수 있습니다.";
  if (kind === "not-found") return "마이크를 찾을 수 없습니다.";
  return "마이크를 열 수 없습니다.";
}

export function openInterviewSetup(ctx: StudyPageContext, entry: InterviewEntry, owner: object | null = null): void {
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
    ): Setting {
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
      const meaning = readKeywordDisplayMeaning(markdown);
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
