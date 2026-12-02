import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { InterviewSession } from "../src/ui/interview-overlay";

const cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

const question = (id) => ({
  id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`,
  filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [],
});

it("앞 질문의 무음 시간이 다음 질문으로 이어지지 않는다", async () => {
  vi.useFakeTimers();
  const { window } = new JSDOM("<button>시작</button>");
  const doc = window.document;
  const recorder = {
    isRecording: true, getLevel: () => 0,
    start() {}, async discard() {}, releaseStream() {}, dispose() {}, async stop() { return null; },
  };
  const questions = [question("a"), question("b")];
  const session = new InterviewSession({
    doc, recorder, linkMode: "random", revokeObjectURL: vi.fn(), notify: vi.fn(),
    questions: new Map(questions.map(item => [item.id, item])),
    queue: questions.map(item => ({ questionId: item.id, linkMeta: null, extra: false })),
    findFollowUps: () => [],
    renderMarkdown: (markdown, el) => { el.textContent = markdown; },
  });
  cleanups.push(() => { session.close(); window.close(); });
  session.open();
  const warning = () => doc.querySelector(".mia-interview-silence");

  vi.advanceTimersByTime(4000);          // 첫 질문: 4초 무음 뒤 다음 질문으로
  expect(warning().hidden).toBe(true);
  doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(doc.querySelector(".mia-interview-question").textContent).toContain("b 본문"));

  vi.advanceTimersByTime(3000);          // 둘째 질문 3초: 아직 6초가 안 됐으므로 경고하지 않는다
  expect(warning().hidden).toBe(true);
  vi.advanceTimersByTime(3500);          // 6초를 넘기면 경고한다
  expect(warning().hidden).toBe(false);
});

it("질문을 읽어 주는 동안 앞 질문의 무음 경고를 숨긴다", async () => {
  vi.useFakeTimers();
  const { window } = new JSDOM("<button>시작</button>");
  const doc = window.document;
  const recorder = {
    isRecording: true, getLevel: () => 0,
    start() {}, async discard() {}, releaseStream() {}, dispose() {}, async stop() { return null; },
  };
  let calls = 0;
  const speaker = { speak: () => (++calls === 1 ? Promise.resolve() : new Promise(() => {})), cancel() {} };
  const questions = [question("a"), question("b")];
  const session = new InterviewSession({
    doc, recorder, speaker, linkMode: "random", revokeObjectURL: vi.fn(), notify: vi.fn(),
    questions: new Map(questions.map(item => [item.id, item])),
    queue: questions.map(item => ({ questionId: item.id, linkMeta: null, extra: false })),
    findFollowUps: () => [],
    renderMarkdown: (markdown, el) => { el.textContent = markdown; },
  });
  cleanups.push(() => { session.close(); window.close(); });
  session.open();
  const warning = () => doc.querySelector(".mia-interview-silence");

  await vi.advanceTimersByTimeAsync(7000);  // 첫 질문 낭독 뒤 녹음 7초 무음 → 경고
  expect(warning().hidden).toBe(false);
  doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { code: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(doc.querySelector(".mia-interview-question").textContent).toContain("b 본문"));
  expect(warning().hidden).toBe(true);      // 둘째 질문을 읽는 동안에는 경고가 없다
});
