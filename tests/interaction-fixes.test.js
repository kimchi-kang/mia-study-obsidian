// 1.10.16 클릭·제스처 7건 회귀 테스트(스와이프 배지·행 선택·모달 오탭·막대 우클릭·면접 전환·위치 막대·스와이프 취소).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
const { JSDOM } = createRequire(import.meta.url)("jsdom");

vi.mock("obsidian", () => {
  class Component { load() {} unload() {} addChild(c) { return c; } register() {} }
  class Modal {
    constructor(app) {
      this.app = app;
      const doc = globalThis.__miaDoc;
      this.modalEl = doc.createElement("div");
      this.titleEl = doc.createElement("div");
      this.contentEl = doc.createElement("div");
      this.modalEl.append(this.titleEl, this.contentEl);
      doc.body.append(this.modalEl);
    }
    setTitle() { return this; }
    open() { return this.onOpen?.(); }
    close() { this.onClose?.(); }
  }
  return {
    Component, Modal, Setting: class {}, Notice: class {}, Menu: class {},
    Platform: { isMobile: false }, setIcon() {}, normalizePath: p => p,
    MarkdownRenderer: { render: async () => {} },
  };
});

vi.mock("../src/ui/question-detail-view", () => ({
  QuestionDetailView: class {
    async render(content) {
      const doc = content.ownerDocument;
      const ratings = doc.createElement("div");
      ratings.className = "mia-ratings";
      const button = doc.createElement("button");
      button.textContent = "알맞음";
      button.addEventListener("click", () => { globalThis.__miaRated += 1; });
      ratings.append(button);
      content.append(ratings);
    }
  },
}));

function dom() {
  const jsdom = new JSDOM("<!doctype html><body></body>");
  const win = jsdom.window;
  const proto = win.HTMLElement.prototype;
  proto.createEl = function (tag, o = {}) {
    const e = this.ownerDocument.createElement(tag);
    if (o.text !== undefined) e.textContent = o.text;
    if (o.cls) e.className = o.cls;
    for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v);
    this.append(e);
    return e;
  };
  proto.createDiv = function (o) { return this.createEl("div", o); };
  proto.createSpan = function (o) { return this.createEl("span", o); };
  proto.setAttr = function (k, v) { this.setAttribute(k, v); };
  proto.addClass = function (c) { this.classList.add(c); };
  proto.removeClass = function (c) { this.classList.remove(c); };
  proto.setText = function (t) { this.textContent = t; };
  proto.empty = function () { this.replaceChildren(); };
  globalThis.__miaDoc = win.document;
  return win;
}

function pointer(win, type, values) {
  const event = new win.Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
  return event;
}

function click(win, timeStamp) {
  const event = new win.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  return event;
}

describe("AC1 휴대폰 학습 완료·대기 화면 스와이프 배지", () => {
  it("AC1 하단 여백 ::after 규칙이 스와이프 중(data-swipe-label)에는 적용되지 않고 배지 규칙은 그대로다", () => {
    const css = readFileSync("styles.css", "utf8");
    expect(css).toContain(".mia-view[data-swipe-label]::after { content: attr(data-swipe-label);");
    expect(css).not.toContain('.mia-view[data-device="phone"]:where(:not(.mia-route-study:has(.mia-study-layout)))::after {');
    const spacer = css.split("\n").find(line => line.includes('.mia-view[data-device="phone"]') && line.includes("order: 98") && line.includes("::after"));
    expect(spacer).toBeDefined();
    expect(spacer).toContain(':not([data-swipe-label])');
    expect(spacer).toContain('content: ""');
  });
});

describe("AC2 문제 행 클릭과 글자 선택", () => {
  async function row() {
    const win = dom();
    const { renderQuestionRow } = await import("../src/ui/question-row");
    const doc = win.document;
    const other = doc.body.appendChild(doc.createElement("p"));
    other.textContent = "다른 곳의 글자";
    const parent = doc.body.appendChild(doc.createElement("div"));
    const openDetail = vi.fn();
    const ctx = { app: {}, component: {}, renders: [], plugin: { store: { getReview: () => undefined }, fsrs: { isNew: () => true, isDue: () => false } } };
    const question = { id: "q1", heading: "선상지의 형성", questionMarkdown: "선상지는 어떻게 생기나?", answerMarkdown: "답", filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [] };
    renderQuestionRow(ctx, parent, question, ctx.component, { openDetail });
    const element = parent.querySelector(".mia-row");
    const select = node => { const range = doc.createRange(); range.selectNodeContents(node); const s = doc.getSelection(); s.removeAllRanges(); s.addRange(range); };
    return { win, doc, element, other, openDetail, select };
  }
  it("AC2 선택된 글자가 없으면 행을 누를 때 상세를 연다", async () => {
    const ui = await row();
    ui.element.dispatchEvent(new ui.win.MouseEvent("click", { bubbles: true }));
    expect(ui.openDetail).toHaveBeenCalledTimes(1);
  });
  it("AC2 다른 곳에 글자가 선택돼 있어도 행을 누르면 상세를 연다", async () => {
    const ui = await row();
    ui.select(ui.other);
    ui.element.dispatchEvent(new ui.win.MouseEvent("click", { bubbles: true }));
    expect(ui.openDetail).toHaveBeenCalledTimes(1);
  });
  it("AC2 그 행 안의 글자를 선택한 클릭은 상세를 열지 않는다", async () => {
    const ui = await row();
    ui.select(ui.element.querySelector("small"));
    ui.element.dispatchEvent(new ui.win.MouseEvent("click", { bubbles: true }));
    expect(ui.openDetail).not.toHaveBeenCalled();
  });
});

describe("AC3 휴대폰 상세 모달의 평가 버튼 오탭 방지", () => {
  async function modal() {
    const win = dom();
    globalThis.__miaRated = 0;
    const { QuestionDetailModal } = await import("../src/ui/question-detail-modal");
    const question = { id: "q1", heading: "선상지", questionMarkdown: "", answerMarkdown: "", filePath: "a.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [] };
    const instance = new QuestionDetailModal({}, question, undefined, [], new Map(), {});
    await instance.onOpen();
    const button = instance.contentEl.querySelector(".mia-ratings button");
    const base = { pointerType: "touch", isPrimary: true, pointerId: 1, clientY: 100 };
    const tap = (fromX, toX, t) => {
      button.dispatchEvent(pointer(win, "pointerdown", { ...base, clientX: fromX, timeStamp: t }));
      button.dispatchEvent(pointer(win, "pointerup", { ...base, clientX: toX, timeStamp: t + 1 }));
      button.dispatchEvent(click(win, t + 2));
    };
    return { instance, tap };
  }
  it("AC3 버튼 위를 끌고 지나간 터치의 클릭은 평가하지 않는다", async () => {
    const ui = await modal();
    ui.tap(240, 130, 100);
    expect(globalThis.__miaRated).toBe(0);
    ui.instance.onClose();
  });
  it("AC3 제자리에서 누른 평범한 탭은 평가한다", async () => {
    const ui = await modal();
    ui.tap(240, 242, 100);
    expect(globalThis.__miaRated).toBe(1);
    ui.instance.onClose();
  });
});

describe("AC4 30일 복습량 막대 우클릭", () => {
  async function forecast() {
    const win = dom();
    const { renderReviewForecast } = await import("../src/ui/target-date-panels");
    const root = win.document.body.appendChild(win.document.createElement("main"));
    const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, count: i }));
    renderReviewForecast(root, days, []);
    const columns = [...root.querySelectorAll(".mia-forecast-column")];
    columns.forEach((column, i) => { column.getBoundingClientRect = () => ({ left: 10 + i * 10, right: 18 + i * 10, top: 0, bottom: 100, width: 8, height: 100 }); });
    const bars = root.querySelector(".mia-forecast-bars");
    const fire = (type, clientX, button = 0) => bars.dispatchEvent(new win.MouseEvent(type, { clientX, button, bubbles: true }));
    const state = () => [root.querySelector(".mia-forecast-readout").textContent, [...root.querySelectorAll(".mia-forecast-column.is-selected")].map(c => c.title).join("|")];
    return { columns, fire, state };
  }
  it("AC4 왼쪽 버튼으로 누르면 그 날짜를 읽는다", async () => {
    const ui = await forecast();
    ui.fire("pointerdown", 55);
    expect(ui.state()[0]).toBe(ui.columns[4].title);
  });
  it("AC4 오른쪽 버튼으로 누르거나 그 뒤 움직여도 판독과 선택이 바뀌지 않는다", async () => {
    const ui = await forecast();
    const before = ui.state();
    ui.fire("pointerdown", 55, 2);
    expect(ui.state()).toEqual(before);
    ui.fire("pointermove", 105, 2);
    expect(ui.state()).toEqual(before);
  });
});

function interview(win, recorder) {
  return import("../src/ui/interview-overlay").then(({ InterviewSession }) => {
    const doc = win.document;
    win.HTMLMediaElement.prototype.pause = () => {};
    win.HTMLMediaElement.prototype.load = () => {};
    win.HTMLMediaElement.prototype.play = () => Promise.resolve();
    const questions = ["a", "b"].map(id => ({ id, heading: `${id} 질문`, questionMarkdown: `${id} 본문`, answerMarkdown: `${id} 정답`, filePath: "지리학/문제은행.md", subject: "지리학", questionType: "정의형", coreKeywords: [], subKeywords: [] }));
    const session = new InterviewSession({
      doc, recorder, linkMode: "random", revokeObjectURL: () => {}, notify: () => {},
      questions: new Map(questions.map(q => [q.id, q])),
      queue: questions.map(q => ({ questionId: q.id, linkMeta: null, extra: false })),
      findFollowUps: () => [],
      renderMarkdown: (markdown, el) => { el.textContent = markdown; },
    });
    session.open();
    const key = code => doc.activeElement.dispatchEvent(new win.KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));
    return { session, doc, key };
  });
}

describe("AC5 면접 전환 중 버튼 표시", () => {
  it("AC5 다음 질문 처리 중에는 화면이 aria-busy이고 다음 질문 버튼이 비활성, 끝나면 풀린다", async () => {
    const win = dom();
    let release;
    const recorder = { isRecording: true, start() {}, async discard() {}, releaseStream() {}, dispose() {},
      stop: () => new Promise(resolve => { release = resolve; }) };
    const { session, doc, key } = await interview(win, recorder);
    expect(doc.querySelector(".mia-interview-question").textContent).toContain("a 본문");
    key("Enter");
    await Promise.resolve(); await Promise.resolve();
    const screen = doc.querySelector(".mia-interview-screen");
    expect(screen.getAttribute("aria-busy")).toBe("true");
    expect(screen.querySelector('[data-action="next-question"]').disabled).toBe(true);
    release({ blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/mp4", durationMs: 1000 });
    await session.whenIdle();
    expect(doc.querySelector(".mia-interview-question").textContent).toContain("b 본문");
    const after = doc.querySelector(".mia-interview-screen");
    expect(after.getAttribute("aria-busy")).not.toBe("true");
    expect(after.querySelector('[data-action="next-question"]').disabled).toBe(false);
    session.close();
  });
});

describe("AC6 녹음 위치 막대 끌기", () => {
  it("AC6 막대를 누르고 있는 동안에는 재생 시간 갱신이 막대 값을 덮어쓰지 않고, 놓으면 다시 따라간다", async () => {
    const win = dom();
    const recorder = { start() {}, async discard() {}, releaseStream() {}, dispose() {},
      async stop() { return { blob: new Blob(["x"]), url: "blob:a", mimeType: "audio/mp4", durationMs: 10000 }; } };
    const { session, doc, key } = await interview(win, recorder);
    for (let i = 0; i < 2; i += 1) { key("Enter"); await session.whenIdle(); }
    key("Enter");
    expect(session.phase).toBe("reviewing");
    const audio = doc.querySelector("audio");
    const seek = doc.querySelector(".mia-interview-seek");
    let time = 0;
    Object.defineProperty(audio, "currentTime", { configurable: true, get: () => time, set: v => { time = v; } });
    const tick = t => { time = t; audio.dispatchEvent(new win.Event("timeupdate")); };
    tick(1);
    expect(seek.value).toBe("1");
    seek.dispatchEvent(pointer(win, "pointerdown", { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0 }));
    seek.value = "5";
    seek.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(time).toBe(5);
    tick(2);
    expect(seek.value).toBe("5");
    seek.dispatchEvent(pointer(win, "pointerup", { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0 }));
    tick(6);
    expect(seek.value).toBe("6");
    session.close();
  });
});

describe("AC7 스와이프 취소 뒤 정리", () => {
  async function gestures() {
    const { bindStudyGestures } = await import("../src/ui/study-gestures");
    const listeners = new Map(); const properties = new Map(); let sets = 0;
    const card = { dataset: {}, style: { setProperty: (k, v) => { sets += 1; properties.set(k, v); }, removeProperty: k => properties.delete(k) }, getBoundingClientRect: () => ({ left: 20, right: 380, width: 360 }) };
    const target = { closest: selector => selector === ".mia-study-card" ? card : null };
    const root = { ownerDocument: { defaultView: { innerWidth: 400 }, getSelection: () => ({ isCollapsed: true }) }, dataset: card.dataset, style: card.style, getBoundingClientRect: card.getBoundingClientRect, contains: item => item === card, addEventListener: (type, cb) => listeners.set(type, cb), removeEventListener: type => listeners.delete(type) };
    const navigate = vi.fn();
    bindStudyGestures(root, () => true, navigate);
    const emit = (type, values) => listeners.get(type)?.({ pointerId: 1, pointerType: "touch", isPrimary: true, target, ...values });
    return { card, properties, navigate, emit, sets: () => sets };
  }
  it("AC7 세로로 꺾여 취소되면 배지와 진행 값을 바로 지우고 이후 움직임에는 값을 쓰지 않는다", async () => {
    const ui = await gestures();
    ui.emit("pointerdown", { clientX: 30, clientY: 200, timeStamp: 0 });
    ui.emit("pointermove", { clientX: 70, clientY: 200, timeStamp: 50 });
    expect(ui.card.dataset.swipeLabel).toBe("뒤로가기 →");
    ui.emit("pointermove", { clientX: 72, clientY: 290, timeStamp: 100 });
    expect(ui.card.dataset.swipeLabel).toBeUndefined();
    expect(ui.properties.has("--mia-swipe-progress")).toBe(false);
    const count = ui.sets();
    ui.emit("pointermove", { clientX: 74, clientY: 320, timeStamp: 150 });
    ui.emit("pointermove", { clientX: 76, clientY: 360, timeStamp: 200 });
    expect(ui.sets()).toBe(count);
    ui.emit("pointerup", { clientX: 200, clientY: 360, timeStamp: 250 });
    expect(ui.navigate).not.toHaveBeenCalled();
  });
  it("AC7 아직 문턱(16px)을 넘지 않은 작은 움직임은 획을 취소하지 않는다", async () => {
    const ui = await gestures();
    ui.emit("pointerdown", { clientX: 30, clientY: 200, timeStamp: 0 });
    ui.emit("pointermove", { clientX: 35, clientY: 201, timeStamp: 30 });
    ui.emit("pointermove", { clientX: 160, clientY: 202, timeStamp: 200 });
    expect(ui.card.dataset.swipeLabel).toBe("뒤로가기 →");
    ui.emit("pointerup", { clientX: 160, clientY: 202, timeStamp: 300 });
    expect(ui.navigate).toHaveBeenCalledExactlyOnceWith("back");
  });
});
