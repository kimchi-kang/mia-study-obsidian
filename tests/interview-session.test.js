import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InterviewSession } from "../src/ui/interview-overlay";

const windows = [];
const sessions = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  for (const window of windows.splice(0)) window.close();
});

function fixture(recorder = null, { linkMode = "random", followUps = [], ...options } = {}) {
  const { window } = new JSDOM("<button>시작</button>");
  windows.push(window);
  const doc = window.document;
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
  // jsdom에는 Fullscreen API가 없어, 지원하는 기기처럼 보이게 한다.
  window.HTMLElement.prototype.requestFullscreen = async () => {};
  const entry = doc.querySelector("button");
  entry.focus();
  const question = id => ({
    id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`,
    filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [],
  });
  const questions = new Map(["a", "b", "c"].map(id => [id, question(id)]));
  const revokeObjectURL = vi.fn();
  const session = new InterviewSession({
    doc, recorder, questions, linkMode, revokeObjectURL, ...options,
    queue: ["a", "b"].map(questionId => ({ questionId, linkMeta: null, extra: false })),
    findFollowUps: (_, excluded) => followUps
      .filter(id => !excluded.includes(id))
      .map(id => ({ question: questions.get(id), reasons: ["직접 연결"] })),
    renderMarkdown: (markdown, el) => { el.textContent = markdown; },
    notify: vi.fn(),
  });
  sessions.push(session);
  const key = code => doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", {
    code, bubbles: true, cancelable: true,
  }));
  session.open();
  return { session, window, doc, entry, key, revokeObjectURL };
}

describe("면접 세션", () => {
  it("녹음 없이 체크한 질문도 리뷰 종료 확인창에서 다시 출제한다", async () => {
    const onRetry = vi.fn();
    const { session, doc, key } = fixture(null, { onRetry });
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    key("Enter");
    key("ArrowRight");
    key("KeyM");
    key("Escape");
    doc.querySelector('[data-action="confirm-retry"]').click();
    expect(onRetry).toHaveBeenCalledExactlyOnceWith(["b"]);
    expect(session.isOpen).toBe(false);
  });

  it("WebM 보정 중 일시정지하면 대기 중인 자동 재생을 취소한다", async () => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(async () => ({ url: "blob:면접", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 12000 })),
      discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn(),
    };
    const { session, doc, key, window } = fixture(recorder, { reviewAutoPlay: true });
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    key("Enter");
    const audio = doc.querySelector("audio");
    audio.play = vi.fn(async () => {});
    Object.defineProperty(audio, "duration", { value: Infinity });
    audio.dispatchEvent(new window.Event("loadedmetadata"));
    key("Space");
    audio.dispatchEvent(new window.Event("timeupdate"));
    expect(audio.currentTime).toBe(0);
    expect(audio.pause).toHaveBeenCalledOnce();
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("낭독 뒤 대기 중 Tab으로 연계 질문을 열면 이전 질문의 녹음 예약을 취소한다", async () => {
    vi.useFakeTimers();
    try {
      const recorder = { start: vi.fn(), stop: vi.fn(async () => null), discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn() };
      const speaker = { speak: vi.fn(() => new Promise(() => {})), cancel: vi.fn() };
      speaker.speak.mockResolvedValueOnce();
      const { session, key } = fixture(recorder, { speaker, linkMode: "manual-followup", followUps: ["c"] });
      await Promise.resolve();
      key("Tab");
      await session.whenIdle();
      vi.advanceTimersByTime(200);
      expect(speaker.speak.mock.calls[1][0]).toBe("c 본문");
      expect(recorder.start).not.toHaveBeenCalled();
      expect(recorder.stop).not.toHaveBeenCalled();
      expect(session.items[0].recordingStatus).toBe("skipped");
    } finally {
      vi.useRealTimers();
    }
  });

  it("전체화면 해제 직후의 Esc를 무시하고 이후에는 종료 확인을 표시한다", () => {
    const { doc, window, key } = fixture();
    const root = doc.querySelector(".mia-interview-overlay");
    const changeFullscreen = element => {
      Object.defineProperty(doc, "fullscreenElement", { configurable: true, value: element });
      doc.dispatchEvent(new window.Event("fullscreenchange"));
    };
    const button = root.querySelector('[data-action="fullscreen"]');
    root.requestFullscreen = async () => changeFullscreen(root);
    doc.exitFullscreen = vi.fn(async () => changeFullscreen(null));
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      key("KeyF");
      expect(button.textContent).toBe("전체화면 해제");
      key("Escape");
      expect(doc.exitFullscreen).toHaveBeenCalledTimes(1);
      expect(button.textContent).toBe("전체화면 (F)");
      now.mockReturnValue(1400);
      key("Escape");
      expect(doc.querySelector(".mia-interview-confirm")).toBeNull();
      now.mockReturnValue(1401);
      key("Escape");
      expect(doc.querySelector(".mia-interview-confirm")).not.toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it("리뷰는 맨 위 고정 줄에 재생 막대와 다시 연습을 두고, 그 아래 질문과 모범답안을 놓는다", async () => {
    const { session, doc, key } = fixture(null);
    await session.whenIdle();
    key("Enter"); await session.whenIdle();
    key("Enter"); await session.whenIdle();
    key("Enter");
    const body = doc.querySelector(".mia-interview-review");
    const children = [...body.children].map(child => child.className);
    expect(children).toEqual(["mia-interview-review-controls", "mia-interview-question", "mia-interview-answer"]);
    const controls = body.querySelector(".mia-interview-review-controls");
    expect(controls.querySelector(".mia-interview-player")).not.toBeNull();
    expect(controls.querySelector('button[data-action="toggle-retry"]')).not.toBeNull();
  });

  it("실전에는 정답을 숨기고 추가 질문을 출제한 뒤 첫 질문부터 리뷰한다", async () => {
    const { session, doc, key } = fixture(null, { linkMode: "manual-followup", followUps: ["c"] });
    expect(doc.querySelector(".mia-interview-overlay").textContent).not.toContain("정답");
    expect(key("Tab")).toBe(false);
    await session.whenIdle();
    expect(doc.querySelector(".mia-interview-progress").textContent).toBe("2 / 2 (+1)");
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    expect(session.items.map(item => item.questionId)).toEqual(["a", "c", "b"]);
    expect(session.phase).toBe("completed");
    key("Enter");
    expect(doc.querySelector(".mia-interview-answer").textContent).toContain("a 정답");
    expect(doc.querySelector(".mia-interview-player").textContent).toBe("녹음 없음");
    key("ArrowRight");
    expect(session.items[1].reviewed).toBe(true);
    expect(doc.querySelector(".mia-interview-answer").textContent).toContain("c 정답");
  });

  it("녹음 정지 중 중복 전환을 막고 창을 닫은 뒤 도착한 URL을 정리한다", async () => {
    let resolveStop;
    const stop = vi.fn(() => new Promise(resolve => { resolveStop = resolve; }));
    const recorder = { start: vi.fn(), stop, discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn() };
    const { session, window, doc, entry, key, revokeObjectURL } = fixture(recorder);
    key("Enter");
    await Promise.resolve();
    key("Enter");
    expect(stop).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new window.Event("pagehide"));
    expect(recorder.dispose).toHaveBeenCalledTimes(1);
    resolveStop({ url: "blob:면접", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 1000 });
    await session.whenIdle();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:면접");
    expect(session.items).toHaveLength(0);
    expect(session.isOpen).toBe(false);
    expect(doc.activeElement).toBe(entry);
  });

  it("재녹음과 조기 리뷰에서 기존 마이크 레벨 갱신을 정리한다", async () => {
    vi.useFakeTimers();
    try {
      const recorder = {
        start: vi.fn(), stop: vi.fn(async () => null), discard: vi.fn(async () => {}),
        getLevel: vi.fn(() => 0.25), releaseStream: vi.fn(), dispose: vi.fn(),
      };
      const { session, doc, key } = fixture(recorder);
      vi.advanceTimersByTime(100);
      expect(doc.querySelectorAll('.mia-interview-level [data-on="true"]')).toHaveLength(4);
      key("KeyR");
      await session.whenIdle();
      expect(doc.querySelectorAll(".mia-interview-level [data-on]")).toHaveLength(0);
      vi.advanceTimersByTime(100);
      expect(recorder.getLevel).toHaveBeenCalledTimes(2);
      key("Enter");
      await session.whenIdle();
      doc.querySelector('[data-action="finish-early"]').click();
      await session.whenIdle();
      expect(doc.querySelector(".mia-interview-level")).toBeNull();
      vi.advanceTimersByTime(500);
      expect(recorder.getLevel).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("일찍 리뷰하면 지금 녹음은 버리고 이미 끝낸 질문만 남긴다", async () => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(async () => ({ url: "blob:완료", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 1500 })),
      discard: vi.fn(async () => {}),
      releaseStream: vi.fn(),
      dispose: vi.fn(),
    };
    const { session, doc, key, revokeObjectURL } = fixture(recorder);
    key("Enter");
    await session.whenIdle();
    key("Escape");
    expect(doc.querySelector(".mia-interview-confirm").textContent).toContain("녹음 1개");
    doc.querySelector('[data-action="confirm-review"]').click();
    await session.whenIdle();
    expect(recorder.discard).toHaveBeenCalledTimes(1);
    expect(recorder.releaseStream).toHaveBeenCalledTimes(1);
    expect(session.phase).toBe("reviewing");
    expect(session.items.map(item => item.questionId)).toEqual(["a"]);
    // 「리뷰 끝내기」는 녹음이 남아 있으면 확인을 먼저 받는다.
    doc.querySelector('[data-action="end-review"]').click();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(doc.querySelector(".mia-interview-confirm").textContent).toContain("녹음 1개");
    doc.querySelector('[data-action="confirm-discard"]').click();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:완료");
  });

  it("길이 정보가 없는 webm을 보정하고 측정한 녹음 시간 안에서 탐색한다", async () => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(async () => ({ url: "blob:길이", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 12_000 })),
      discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn(),
    };
    const { session, doc, window, key } = fixture(recorder);
    for (let index = 0; index < 2; index++) {
      key("Enter");
      await session.whenIdle();
    }
    key("Enter");
    const audio = doc.querySelector("audio");
    Object.defineProperty(audio, "duration", { value: Infinity });
    audio.dispatchEvent(new window.Event("loadedmetadata"));
    expect(audio.currentTime).toBe(1e9);
    audio.dispatchEvent(new window.Event("durationchange"));
    expect(audio.currentTime).toBe(0);
    audio.currentTime = 10;
    key("BracketRight");
    expect(audio.currentTime).toBe(12);
    audio.currentTime = 2;
    key("BracketLeft");
    expect(audio.currentTime).toBe(0);
    audio.dispatchEvent(new window.Event("timeupdate"));
    expect(doc.querySelector(".mia-interview-time").textContent).toBe("0:00 / 0:12");
  });

  it("저장된 배속에서 시작해 다음 녹음에도 변경한 배속을 적용한다", async () => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(async () => ({ url: "blob:배속", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 1000 })),
      discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn(),
    };
    const onPlaybackRateChange = vi.fn();
    const { session, doc, key } = fixture(recorder, { playbackRate: 1.25, onPlaybackRateChange });
    for (let index = 0; index < 2; index++) {
      key("Enter");
      await session.whenIdle();
    }
    key("Enter");
    expect(doc.querySelector("audio").playbackRate).toBe(1.25);
    doc.querySelector('[data-action="rate"]').click();
    expect(onPlaybackRateChange).toHaveBeenCalledExactlyOnceWith(1.5);
    key("ArrowRight");
    expect(doc.querySelector('[data-action="rate"]').textContent).toBe("1.5x");
    expect(doc.querySelector("audio").playbackRate).toBe(1.5);
    expect(doc.querySelector("audio").defaultPlaybackRate).toBe(1.5);
  });

  it("확인창은 키보드만으로 버튼을 고르고 실행할 수 있다", async () => {
    const { session, doc, window, key } = fixture(null);
    key("Enter");
    await session.whenIdle();
    key("Escape");
    expect(doc.activeElement.dataset.action).toBe("confirm-continue");
    key("Tab");
    expect(doc.activeElement.dataset.action).toBe("confirm-review");
    doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(doc.activeElement.dataset.action).toBe("confirm-continue");
    key("Tab");
    key("Tab");
    expect(doc.activeElement.dataset.action).toBe("confirm-discard");
    const enter = new window.KeyboardEvent("keydown", { code: "Enter", bubbles: true, cancelable: true });
    expect(doc.activeElement.dispatchEvent(enter)).toBe(true);
    doc.activeElement.click();
    expect(session.isOpen).toBe(false);
  });

  it("Enter를 길게 눌러 생기는 반복 입력은 질문을 건너뛰지 않는다", async () => {
    const { session, doc, window } = fixture(null);
    for (let i = 0; i < 5; i += 1) {
      doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code: "Enter", repeat: i > 0, bubbles: true, cancelable: true }));
      await session.whenIdle();
    }
    expect(session.phase).toBe("practicing");
    expect(session.currentIndex).toBe(1);
  });

  it("녹음 없이 리뷰하다 다시 연습만 체크하면 종료 확인창이 체크한 문제를 안내한다", async () => {
    const { session, doc, key } = fixture(null, { onRetry: vi.fn() });
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    key("Enter");
    key("KeyM");
    key("Escape");
    expect(doc.querySelector(".mia-interview-confirm p").textContent)
      .toBe("체크한 1문제를 다시 연습하지 않고 리뷰를 끝낼까요?");
    expect(doc.querySelector('[data-action="confirm-discard"]').textContent).toBe("그냥 종료");
  });

  it("WebM 보정 중 재생을 누르면 보정이 끝나는 대로 재생한다", async () => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(async () => ({ url: "blob:예약", blob: new Blob(["녹음"]), mimeType: "audio/webm", durationMs: 8000 })),
      discard: vi.fn(), releaseStream: vi.fn(), dispose: vi.fn(),
    };
    const { session, doc, key, window } = fixture(recorder);
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    key("Enter");
    const audio = doc.querySelector("audio");
    audio.play = vi.fn(async () => {});
    Object.defineProperty(audio, "duration", { value: Infinity });
    audio.dispatchEvent(new window.Event("loadedmetadata"));
    key("Space");
    expect(audio.play).not.toHaveBeenCalled();
    expect(doc.querySelector('[data-action="toggle-play"]').textContent).toBe("일시정지");
    audio.dispatchEvent(new window.Event("durationchange"));
    expect(audio.play).toHaveBeenCalledOnce();
  });

  it("키워드 노트가 없으면 시트에 경고 한 줄만 보여 준다", async () => {
    const question = id => ({
      id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`,
      filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형",
      coreKeywords: [{ target: "편서풍", label: "" }], subKeywords: [],
    });
    const loadKeywordMeaning = vi.fn(async () => ({
      title: "편서풍", filePath: "지리학/문제은행.md", markdown: null, warning: "키워드 노트가 없습니다.",
    }));
    const { session, doc, key } = fixture(null, {
      questions: new Map(["a", "b"].map(id => [id, question(id)])), loadKeywordMeaning,
    });
    key("Enter");
    await session.whenIdle();
    key("Enter");
    await session.whenIdle();
    key("Enter");
    doc.querySelector('[data-action="keyword"]').click();
    await vi.waitFor(() => expect(loadKeywordMeaning).toHaveBeenCalled());
    await Promise.resolve();
    expect(doc.querySelector(".mia-interview-keyword-body").textContent).toBe("");
    expect([...doc.querySelectorAll(".mia-interview-confirm-card .mia-warning")].map(el => el.textContent))
      .toEqual(["키워드 노트가 없습니다."]);
  });
});
