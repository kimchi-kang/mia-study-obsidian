import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { InterviewSession } from "../src/ui/interview-overlay";

const windows = [];
const sessions = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  for (const window of windows.splice(0)) window.close();
});

const question = (id, overrides = {}) => ({
  id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`,
  filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [], ...overrides,
});

function fixture({ recorder = null, questions = [question("a"), question("b")] } = {}) {
  const { window } = new JSDOM("<button>시작</button>");
  windows.push(window);
  const doc = window.document;
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
  const notify = vi.fn();
  const session = new InterviewSession({
    doc, recorder, linkMode: "random", revokeObjectURL: vi.fn(), notify,
    questions: new Map(questions.map(item => [item.id, item])),
    queue: questions.map(item => ({ questionId: item.id, linkMeta: null, extra: false })),
    findFollowUps: () => [],
    renderMarkdown: (markdown, el) => { el.textContent = markdown; },
  });
  sessions.push(session);
  const key = code => doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));
  session.open();
  return { session, doc, key, notify };
}

it("제목과 본문이 같으면 본문을 한 번만 보여 주고 출처 줄은 숨긴다", async () => {
  const same = question("a", {
    heading: "편서풍의 영향은?", questionMarkdown: "편서풍의 영향은?",
    answerMarkdown: "서안 해양성 기후를 만든다.\n\n원문: [[지리학 노트]]",
  });
  const { session, doc, key } = fixture({ questions: [same] });
  expect(doc.querySelector(".mia-interview-question").textContent.match(/편서풍의 영향은\?/g)).toHaveLength(1);
  key("Enter");
  await session.whenIdle();
  key("Enter");
  const answer = doc.querySelector(".mia-interview-answer").textContent;
  expect(answer).toContain("서안 해양성 기후");
  expect(answer).not.toContain("원문");
});

it("마이크가 끊긴 뒤 질문은 알림 없이 '녹음 없음'으로 넘어간다", async () => {
  let live = true;
  const recorder = {
    get isRecording() { return live; },
    start() {}, async discard() {}, releaseStream() {}, dispose() {},
    async stop() { return null; },
  };
  const { session, key, notify } = fixture({ recorder });
  live = false;                 // 첫 질문 도중 끊김 (녹음기가 이미 끊김을 알림)
  key("Enter");
  await session.whenIdle();
  key("Enter");                 // 두 번째 질문은 녹음이 시작조차 안 됨
  await session.whenIdle();
  expect(session.items.map(item => item.recordingStatus)).toEqual(["failed", "skipped"]);
  expect(notify).not.toHaveBeenCalled();
});

it("저장 실패 알림은 세션에 한 번만 띄운다", async () => {
  const recorder = { isRecording: true, start() {}, async discard() {}, releaseStream() {}, dispose() {}, async stop() { return null; } };
  const { session, key, notify } = fixture({ recorder });
  key("Enter");
  await session.whenIdle();
  key("Enter");
  await session.whenIdle();
  expect(session.items.map(item => item.recordingStatus)).toEqual(["failed", "failed"]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("녹음이 없을 때와 완료 화면의 확인창 문구가 상황에 맞다", async () => {
  const recorder = { start() {}, async discard() {}, releaseStream() {}, dispose() {},
    async stop() { return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/webm", durationMs: 1000 }; } };
  const { session, doc, key } = fixture({ recorder });
  key("Escape");
  let confirm = doc.querySelector(".mia-interview-confirm").textContent;
  expect(confirm).toContain("면접을 종료할까요?");
  expect(confirm).toContain("아직 저장된 녹음이 없습니다");
  expect(confirm).not.toContain("녹음 0개");
  doc.querySelector('[data-action="confirm-continue"]').click();
  key("Enter");
  await session.whenIdle();
  key("Enter");
  await session.whenIdle();
  expect(session.phase).toBe("completed");
  key("Escape");
  confirm = doc.querySelector(".mia-interview-confirm").textContent;
  expect(confirm).toContain("면접을 종료할까요?");
  expect(confirm).toContain("녹음 2개");
});

it("리뷰 마지막 문제에서 Enter를 누르면 끝내기 확인창이 뜬다", async () => {
  const recorder = { start() {}, async discard() {}, releaseStream() {}, dispose() {},
    async stop() { return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/webm", durationMs: 1000 }; } };
  const { session, doc, key } = fixture({ recorder });
  for (let i = 0; i < 2; i += 1) { key("Enter"); await session.whenIdle(); }
  key("Enter");
  expect(session.phase).toBe("reviewing");
  key("Enter");
  expect(session.reviewIndex).toBe(1);
  expect(doc.querySelector(".mia-interview-confirm")).toBeNull();
  key("Enter");
  expect(doc.querySelector(".mia-interview-confirm").textContent).toContain("리뷰를 끝낼까요?");
});

it("키보드 없이 터치 버튼으로 다시 녹음하고 다음 질문·마치기로 진행한다", async () => {
  const log = [];
  const recorder = {
    start() { log.push("start"); }, async discard() { log.push("discard"); }, releaseStream() {}, dispose() {},
    async stop() { log.push("stop"); return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/webm", durationMs: 1000 }; },
  };
  const { session, doc } = fixture({ recorder });
  doc.querySelector('[data-action="rerecord"]').click();
  await session.whenIdle();
  expect(log).toEqual(["start", "discard", "start"]);
  const next = doc.querySelector('[data-action="next-question"]');
  expect(next.textContent).toBe("다음 질문");
  next.click();
  await session.whenIdle();
  expect(session.currentIndex).toBe(1);
  const finish = doc.querySelector('[data-action="next-question"]');
  expect(finish.textContent).toBe("마치기");
  finish.click();
  await session.whenIdle();
  expect(session.phase).toBe("completed");
});

it("녹음 없이 진행하면 다시 녹음 버튼은 없다", () => {
  const { doc } = fixture();
  expect(doc.querySelector('[data-action="rerecord"]')).toBeNull();
  expect(doc.querySelector('[data-action="next-question"]')).not.toBeNull();
});

it("전체화면을 지원하지 않는 기기에서는 전체화면 버튼·힌트를 감추고 F를 무시한다", async () => {
  const { session, doc, key, notify } = fixture();
  expect(doc.querySelector('[data-action="fullscreen"]')).toBeNull();
  expect(doc.querySelector(".mia-interview-hint").textContent).not.toContain("전체화면");
  key("KeyF");
  await Promise.resolve();
  expect(notify).not.toHaveBeenCalled();
  expect(session.isOpen).toBe(true);
});

it("WebM 길이 보정 이벤트가 오지 않아도 1.5초 뒤 재생·탐색이 풀린다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const recorder = { start() {}, async discard() {}, releaseStream() {}, dispose() {},
      async stop() { return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/webm", durationMs: 10_000 }; } };
    const { session, doc, key } = fixture({ recorder, questions: [question("a")] });
    key("Enter");
    await vi.runAllTimersAsync();
    await session.whenIdle();
    key("Enter");
    expect(session.phase).toBe("reviewing");
    const audio = doc.querySelector(".mia-interview-player audio");
    const play = vi.fn(() => Promise.resolve());
    audio.play = play;
    Object.defineProperty(audio, "duration", { configurable: true, value: Number.POSITIVE_INFINITY });
    audio.dispatchEvent(new doc.defaultView.Event("loadedmetadata"));
    key("Space");
    expect(play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(audio.currentTime).toBe(0);
    // 보정 중에 누른 재생은 예약되어, 보정이 풀리는 순간 한 번 재생된다.
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("실전에서는 제목(큰 주제) 없이 질문 본문만 보여 주고, 리뷰에서는 제목도 보여 준다", async () => {
  const { session, doc, key } = fixture({ questions: [question("a", { heading: "편서풍", questionMarkdown: "편서풍이 기후에 주는 영향을 설명하시오." }), question("b", { heading: "자유도의 뜻은?", questionMarkdown: "자유도의 뜻은?" })] });
  let card = doc.querySelector(".mia-interview-question").textContent;
  expect(card).toBe("편서풍이 기후에 주는 영향을 설명하시오.");
  key("Enter");
  await session.whenIdle();
  card = doc.querySelector(".mia-interview-question").textContent;
  expect(card).toBe("자유도의 뜻은?");
  key("Enter");
  await session.whenIdle();
  key("Enter");
  expect(doc.querySelector(".mia-interview-question").textContent).toContain("편서풍이 기후에 주는 영향을 설명하시오.");
  expect(doc.querySelector(".mia-interview-question h2").textContent).toBe("편서풍");
});

it("문제 번호는 제목 앞에 따로 보이고 질문·모범답안 글에서는 빠진다", async () => {
  const numbered = question("a", { heading: "Q12. 편서풍의 영향은?", questionMarkdown: "Q12. 편서풍의 영향은?", answerMarkdown: "A12. 서안 해양성 기후를 만든다." });
  const { session, doc, key } = fixture({ questions: [numbered] });
  expect(doc.querySelector(".mia-interview-question h2").textContent).toBe("Q12 편서풍의 영향은?");
  key("Enter");
  await session.whenIdle();
  key("Enter");
  expect(doc.querySelector(".mia-interview-answer").textContent).not.toContain("A12");
});
