import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { interviewKeyAction } from "../src/core/interview-queue";
import { InterviewSession } from "../src/ui/interview-overlay";

const windows = [];
const sessions = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  for (const window of windows.splice(0)) window.close();
});

function fixture({ recorder, coreKeywords = [], keywordCheck } = {}) {
  const { window } = new JSDOM("<button>시작</button>");
  windows.push(window);
  const doc = window.document;
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
  // jsdom에는 Fullscreen API가 없어 흉내 낸다.
  let fullscreen = null;
  Object.defineProperty(doc, "fullscreenElement", { configurable: true, get: () => fullscreen });
  doc.exitFullscreen = vi.fn(async () => { fullscreen = null; doc.dispatchEvent(new window.Event("fullscreenchange")); });
  window.HTMLElement.prototype.requestFullscreen = vi.fn(async function () { fullscreen = this; doc.dispatchEvent(new window.Event("fullscreenchange")); });
  const question = id => ({
    id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`,
    filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords, subKeywords: [],
  });
  const onPlaybackRateChange = vi.fn();
  const session = new InterviewSession({
    doc, recorder: recorder ?? null, linkMode: "random", revokeObjectURL: vi.fn(), notify: vi.fn(),
    questions: new Map([["a", question("a")]]),
    queue: [{ questionId: "a", linkMeta: null, extra: false }],
    findFollowUps: () => [],
    renderMarkdown: (markdown, el) => { el.textContent = markdown; },
    onPlaybackRateChange,
    ...(keywordCheck === undefined ? {} : { keywordCheck }),
  });
  sessions.push(session);
  const key = code => doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));
  session.open();
  return { session, doc, key, onPlaybackRateChange, setSilentExit: () => { fullscreen = null; } };
}

it("리뷰에서 S는 배속 단축키다", () => {
  expect(interviewKeyAction("reviewing", { code: "KeyS" })).toBe("rate");
  expect(interviewKeyAction("practicing", { code: "KeyS" })).toBeNull();
});

it("S를 누르면 리뷰 배속 버튼이 바뀐다", async () => {
  const recorder = {
    start() {}, async discard() {}, releaseStream() {}, dispose() {},
    async stop() { return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/webm", durationMs: 5000 }; },
  };
  const { session, doc, key, onPlaybackRateChange } = fixture({ recorder });
  key("Enter");
  await session.whenIdle();
  key("Enter");
  expect(session.phase).toBe("reviewing");
  key("KeyS");
  expect(doc.querySelector('button[data-action="rate"]').textContent).toBe("1.25x");
  expect(onPlaybackRateChange).toHaveBeenCalledWith(1.25);
});

it("전체화면이 이미 풀렸지만 변경 이벤트가 오기 전에 들어온 Esc는 확인창을 열지 않는다", async () => {
  const { doc, key, setSilentExit } = fixture();
  key("KeyF");
  await Promise.resolve();
  expect(doc.fullscreenElement).not.toBeNull();
  setSilentExit();          // 브라우저가 먼저 상태만 바꾼 상황
  key("Escape");
  expect(doc.querySelector(".mia-interview-confirm")).toBeNull();
  expect(doc.querySelector('button[data-action="fullscreen"]').textContent).toContain("전체화면 (F)");
});

it("리뷰에서 숫자 키 1~9는 N번째 핵심 키워드 언급 단축키다", () => {
  expect(interviewKeyAction("reviewing", { code: "Digit1" })).toBe("mention-1");
  expect(interviewKeyAction("reviewing", { code: "Numpad9" })).toBe("mention-9");
  expect(interviewKeyAction("reviewing", { code: "Digit0" })).toBeNull();
  expect(interviewKeyAction("practicing", { code: "Digit1" })).toBeNull();
  expect(interviewKeyAction("completed", { code: "Digit1" })).toBeNull();
});

it("숫자 키로 리뷰의 핵심 키워드 언급 체크를 켜고 끈다", async () => {
  const coreKeywords = [{ target: "위도", label: "" }, { target: "경도", label: "" }];
  const { doc, key, session } = fixture({ coreKeywords, keywordCheck: true });
  key("Enter");
  await session.whenIdle();
  key("Enter");
  expect(session.phase).toBe("reviewing");
  const buttons = () => [...doc.querySelectorAll('button[data-action="mention"]')];
  expect(buttons().map(button => button.getAttribute("aria-keyshortcuts"))).toEqual(["1", "2"]);
  key("Digit2");
  expect(buttons().map(button => button.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  expect(doc.querySelector(".mia-interview-mention-summary").textContent).toContain("1/2 언급");
  key("Digit2");
  expect(buttons()[1].getAttribute("aria-pressed")).toBe("false");
  key("Digit3");
  expect(buttons().map(button => button.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
});

it("언급 체크를 끈 설정에서는 숫자 키가 아무것도 바꾸지 않는다", async () => {
  const { doc, key, session } = fixture({ coreKeywords: [{ target: "위도", label: "" }] });
  key("Enter");
  await session.whenIdle();
  key("Enter");
  expect(session.phase).toBe("reviewing");
  expect(doc.querySelector('button[data-action="mention"]')).toBeNull();
  expect(() => key("Digit1")).not.toThrow();
});
