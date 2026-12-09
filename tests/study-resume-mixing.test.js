import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { State } from "ts-fsrs";

const modalBoundary = vi.hoisted(() => ({ instances: [] }));


// Only Obsidian's UI boundary is replaced; the view, timers and FSRS are real.
vi.mock("obsidian", () => {
  class Element {
    children = []; handlers = new Map(); text = ""; disabled = false; scrollTop = 0; open = false;
    style = { setProperty() {} }; dataset = {}; attrs = {};
    constructor(options = {}) { this.text = options.text ?? ""; this.cls=options.cls??""; this.attrs={...options.attr}; this.validity={valid:true}; this.value=options.value??""; }
    createEl(tag, options = {}) { const child = new Element(options); child.tag = tag; child.parent=this; this.children.push(child); return child; }
    createDiv(options) { return this.createEl("div", options); }
    createSpan(options) { return this.createEl("span", options); }
    empty() { this.children = []; }
    append(...children) { for (const child of children) this.appendChild(child); }
    insertBefore(child, before) { child.remove(); child.parent=this; const i=this.children.indexOf(before); this.children.splice(i<0?this.children.length:i,0,child); return child; }
    appendChild(child) { child.remove(); child.parent=this; this.children.push(child); return child; }
    setAttribute(name,value) { this.attrs[name]=value; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    get parentElement() { return this.parent ?? null; }
    get tagName() { return this.tag?.toUpperCase(); }
    removeAttribute(name) { delete this.attrs[name]; }
    setText(text) { this.text = text; }
    addClass() {} removeClass() {} setAttr(name,value) { this.attrs[name]=value; } focus() { this.focused=true; }
    contains(element) { return this===element || this.children.some(child=>child.contains(element)); }
    querySelectorAll(selector) { const tags=selector.split(",").map(tag=>tag.trim()); return this.children.flatMap(child=>[...(tags.includes(child.tag)?[child]:[]),...child.querySelectorAll(selector)]); }
    querySelector(selector) {
      if([".mia-learning-button", ".mia-appearance-button", ".mia-study-layout", ".mia-study-concepts"].includes(selector)) { const visit=el=>el.cls.split(" ").includes(selector.slice(1))?el:el.children.map(visit).find(Boolean);return visit(this)??null; }
      if(selector===".mia-session-edit-actions button") { const find=el=>el.cls.split(" ").includes("mia-session-edit-actions")?el.children.find(child=>child.tag==="button"):el.children.map(find).find(Boolean);return find(this)??null; }
      if(selector!==".mia-save-status")return null;
      const visit=element=>{for(const child of element.children){if(child.cls.split(" ").includes("mia-save-status"))return child;const found=visit(child);if(found)return found;}return null;};return visit(this);
    }
    scrollIntoView() {}
    scrollTo() {}
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);}
    addEventListener(name, handler) { this.handlers.set(name, handler); }
    get content() { return [this.text, ...this.children.map(child => child.content)].join(" "); }
    find(text, exact = false) { return this.children.flatMap(child => [child, child.find(text, exact)]).find(child => child && child.tag === "button" && (exact ? child.content.trim() === text : child.content.trim().startsWith(text))); }
    async click() { if (!this.disabled) await (this.onclick ?? this.handlers.get("click"))?.(); }
  }
  class Control {
    constructor(root,tag) { this.inputEl=root.createEl(tag); this.selectEl=this.inputEl; this.inputEl.validity={valid:true}; }
    setValue(value) { this.inputEl.value=value; return this; }
    setPlaceholder(value) { this.inputEl.placeholder=value; return this; }
    onChange(fn) { this.inputEl.handlers.set("input", fn); return this; }
    addOption() { return this; }
  }
  class Setting {
    constructor(root) { this.settingEl=root.createDiv({cls:"setting-item"}); this.control=this.settingEl.createDiv(); this.controlEl=this.control; }
    setName(value) { this.settingEl.createEl("label",{text:value}); return this; }
    setDesc(value) { this.settingEl.createEl("p",{text:value}); return this; }
    addText(fn) { fn(new Control(this.control,"input")); return this; }
    addTextArea(fn) { fn(new Control(this.control,"textarea")); return this; }
    addDropdown(fn) { fn(new Control(this.control,"select")); return this; }
    addToggle(fn) { fn(new Control(this.control,"input")); return this; }
    addButton(fn) {
      const button=this.control.createEl("button");
      const control={setButtonText(value){button.text=value;return this;},setCta(){return this;},setDisabled(value){button.disabled=value;return this;},onClick(fn){button.handlers.set("click",fn);return this;}};
      fn(control); return this;
    }
  }
  return {
    Setting, setIcon() {},
    PluginSettingTab: class { constructor(app) { this.app=app; this.containerEl=new Element(); this.containerEl.ownerDocument={defaultView:null}; } hide() {} },
    ItemView: class { constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.contentEl = new Element(); } },
    Component: class {
      children = [];
      load() {}
      unload() { for (const child of this.children) child.unload(); this.children = []; }
      addChild(child) { this.children.push(child); child.load(); return child; }
      removeChild(child) { child.unload(); this.children = this.children.filter(item => item !== child); return child; }
    },
    Modal: class { constructor(app) { this.app=app; this.contentEl=new Element(); this.modalEl=new Element(); this.containerEl=new Element(); this.close=vi.fn(this.close.bind(this)); modalBoundary.instances.push(this); } setTitle() {} open = vi.fn(); close() {} }, Notice: class {}, Platform: { isMobile: false },
    MarkdownRenderer: { render: async (_app, text, element) => { element.text = text; } },
  };
});
import { FsrsService } from "../src/core/fsrs-service";
import { StudyUiStore } from "../src/services/study-ui-store";
import { MiaStudyView } from "../src/ui/study-view";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { studyDayStart } from "../src/core/study-management";

// Multi-day study through the real view, scheduler and queue code. Only the
// Obsidian UI boundary and storage are replaced. An independent FsrsService
// instance is the oracle for every saved rating.
function mulberry32(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

function environment({ count = 40, settingsPatch = {} } = {}) {
  const questions = Array.from({ length: count }, (_, index) => ({
    id: `mia-q-sim-${String(index).padStart(3, "0")}`, heading: `문제 ${index}`, questionMarkdown: `질문 ${index}`, answerMarkdown: `정답 ${index}`,
    subject: index % 2 ? "지리학" : "통계이론", questionType: "정의형", filePath: "bank.md", coreKeywords: [], subKeywords: [], followUpIds: [],
  }));
  const reviews = {};
  const files = new Map();
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...settingsPatch };
  // 기기 로컬 저장소는 Obsidian처럼 실제로 값을 보관한다(평가 위치 기록이 여기에 저장된다).
  const local = new Map();
  const studyApp = { loadLocalStorage: key => local.get(key) ?? null, saveLocalStorage(key, value) { local.set(key, value); }, vault: { adapter: { exists: async path => files.has(path), read: async path => files.get(path), write: async (path, data) => { files.set(path, data); } } } };
  const plugin = {
    manifest: { version: "sim" },
    studyUi: new StudyUiStore(studyApp, "ui-state.json"),
    openQuestionPreview: vi.fn(), openManagedQuestionEditor: vi.fn(), listSubjects: () => [],
    fsrs: new FsrsService(settings),
    index: { diagnostics: [], candidates: [], isReady: true, registered: questions, questionById: id => questions.find(item => item.id === id) },
    store: {
      settings, reviews, getReview: id => reviews[id],
      getReviewVersion: id => reviews[id] ? JSON.stringify(reviews[id]) : null,
      setReview: async (id, state) => { reviews[id] = state; },
      removeReview: async id => { delete reviews[id]; },
    },
  };
  let view;
  const leaf = { app: { workspace: { requestSaveLayout() {} } }, setViewState: async ({ state }) => view.setState(state, {}) };
  view = new MiaStudyView(leaf, plugin);
  return { view, plugin, questions, reviews, settings, leaf };
}
// 위 Obsidian 경계 모의와 environment는 study-simulation.test.js와 같다.

const ratingButton = (view, grade) => {
  const visit = element => element.tag === "button" && element.dataset?.grade === String(grade) ? element : element.children.map(visit).find(Boolean);
  return visit(view.contentEl);
};
async function rateCurrent(view, grade, seconds = 15) {
  const reveal = view.contentEl.find("정답 보기", true);
  if (reveal) await reveal.click();
  vi.setSystemTime(Date.now() + seconds * 1000);
  await ratingButton(view, grade).click();
}
/** 앱을 껐다 켠 것처럼 새 화면을 만들어 저장된 학습을 이어 간다. */
async function reopen(env) {
  const fresh = new MiaStudyView(env.leaf, env.plugin);
  env.leaf.setViewState = async ({ state }) => fresh.setState(state, {});
  await fresh.resumeStudy();
  return fresh;
}
const grades = [2, 1, 1, 1, 2, 3, 3, 1, 1, 3];

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout }); vi.setSystemTime(new Date(2026, 11, 9, 18, 3, 35)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("이어하기와 반복 단계 출제", () => {
  it("이어하기 뒤 이전·다음으로 오가도 평가한 문제는 건너뜀이 되지 않고, 반복 단계에 다시 나온다", async () => {
    const env = environment({ count: 30 });
    env.view.startReview(env.questions.map(q => q.id));
    for (const grade of grades) await rateCurrent(env.view, grade);
    const queueBefore = [...env.view.getState().queue];
    const failed = queueBefore.slice(0, 10).filter((id, position) => grades[position] === 1);
    const view = await reopen(env);
    for (let i = 0; i < 3; i += 1) await view.contentEl.find("← 이전 문제").click();
    for (let i = 0; i < 3; i += 1) await view.contentEl.find("다음 문제").click();
    expect(view.getState().queueIndex).toBe(10);
    // 평가한 위치의 기록을 지우거나 순서를 바꾸지 않는다.
    expect(view.getState().queue).toEqual(queueBefore);
    expect([...view.sessionSkipped]).toEqual([]);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    // 15분 뒤에는 틀린 문제가 모두 다시 나올 차례다.
    for (let i = 0; i < 12; i += 1) await rateCurrent(view, 3);
    const shownAfter = view.getState().queue.slice(10, 22);
    for (const id of failed) expect(shownAfter).toContain(id);
  });

  it("이어하기 뒤 평가한 위치는 다시 평가할 수 없고, 다음 반복 위치는 그대로 건너뛸 수 있다", async () => {
    const env = environment({ count: 1 });
    const [id] = env.questions.map(q => q.id);
    env.view.startReview([id]);
    await rateCurrent(env.view, 1);
    vi.setSystemTime(Date.now() + 120_000);
    env.view.render();
    expect(env.view.getState().queue).toEqual([id, id]);
    const view = await reopen(env);
    await view.contentEl.find("← 이전 문제").click();
    // 다시 열기 전 평가는 정답이 보인 채 평가 버튼이 막혀 있다.
    expect(view.getState().answerVisible).toBe(true);
    expect(ratingButton(view, 4).disabled).toBe(true);
    await ratingButton(view, 4).click();
    expect(env.reviews[id].history).toHaveLength(1);
    await view.contentEl.find("다음 문제").click();
    expect([...view.sessionSkipped]).toEqual([]);
    await view.contentEl.find("다음 문제").click();
    expect([...view.sessionSkipped]).toEqual([id]);
    expect(view.getState().queue).toEqual([id, id]);
  });

  it("두 번 이어해도 틀린 문제가 건너뜀이나 다른 기기 평가로 오인되어 빠지지 않는다", async () => {
    const env = environment({ count: 2 });
    const [a, b] = env.questions.map(q => q.id);
    env.view.startReview([a, b]);
    await rateCurrent(env.view, 1);
    let view = await reopen(env);
    await view.contentEl.find("← 이전 문제").click();
    await view.contentEl.find("다음 문제").click();
    view = await reopen(env);
    expect(view.getState()).toMatchObject({ queue: [a, b], queueIndex: 1 });
    await view.contentEl.find("← 이전 문제").click();
    await view.contentEl.find("다음 문제").click();
    expect([...view.sessionSkipped]).toEqual([]);
    vi.setSystemTime(Date.now() + 120_000);
    await rateCurrent(view, 3);
    // b를 평가한 뒤 시간이 된 a가 다시 나온다.
    expect(view.getState()).toMatchObject({ queue: [a, b, a], queueIndex: 2 });
    await rateCurrent(view, 3);
    expect(env.reviews[a].history).toHaveLength(2);
  });

  it("평가 위치는 이어하기 파일이 아니라 기기 로컬 저장소에만 남는다", async () => {
    const env = environment({ count: 2 });
    env.view.startReview(env.questions.map(q => q.id));
    await rateCurrent(env.view, 1);
    await env.plugin.studyUi.load();
    expect(Object.keys(env.plugin.studyUi.resume.sessionSummary).sort()).toEqual(["grades", "startedAt"]);
    const summary = env.plugin.studyUi.resume.sessionSummary;
    expect(env.plugin.studyUi.sessionPositions(summary.startedAt, env.plugin.studyUi.resume.queue))
      .toMatchObject({ attempts: [{ index: 0, grade: 1 }], frontier: 0 });
  });

  it("이어하기 뒤 평가한 문제로 돌아가도 자동 넘김이 '못 암기'를 저장하지 않는다", async () => {
    const env = environment({ count: 2 });
    const [a, b] = env.questions.map(q => q.id);
    env.view.startReview([a, b]);
    await rateCurrent(env.view, 4);
    env.plugin.studyUi.updateAppearance({ autoAnswerSeconds: 3, autoAnswerAction: "again" });
    expect(env.plugin.studyUi.appearance).toMatchObject({ autoAnswerSeconds: 3, autoAnswerAction: "again" });
    const view = await reopen(env);
    await view.contentEl.find("← 이전 문제").click();
    // 정답이 가려져 있으면 펼쳐 본다(예전에는 이때 자동 '못 암기' 타이머가 돌았다).
    const reveal = view.contentEl.find("정답 보기", true);
    if (reveal) await reveal.click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(env.reviews[a].history.map(entry => entry.rating)).toEqual([4]);
  });

  it("세션 시작 시각이 없는 이어하기 기록에서도 지나온 위치의 틀린 문제는 건너뜀이 되지 않는다", async () => {
    const env = environment({ count: 2 });
    const [a, b] = env.questions.map(q => q.id);
    env.view.startReview([a, b]);
    await rateCurrent(env.view, 1);
    // 시작 시각(sessionSummary)이 없는 옛 형식으로 저장된 기록을 흉내 낸다.
    const { sessionSummary, ...legacy } = env.plugin.studyUi.resume;
    expect(sessionSummary).toBeDefined();
    await env.plugin.studyUi.saveResume(legacy);
    vi.setSystemTime(Date.now() + 60_000);
    let view = await reopen(env);
    expect(view.getState()).toMatchObject({ queue: [a, b], queueIndex: 1 });
    await view.contentEl.find("← 이전 문제").click();
    await view.contentEl.find("다음 문제").click();
    expect([...view.sessionSkipped]).toEqual([]);
    // 지나온 위치는 다시 평가할 수 없다(평가 기록이 한 번 더 쌓이지 않게).
    await view.contentEl.find("← 이전 문제").click();
    const reveal = view.contentEl.find("정답 보기", true);
    if (reveal) await reveal.click();
    expect(ratingButton(view, 4).disabled).toBe(true);
    await ratingButton(view, 4).click();
    expect(env.reviews[a].history).toHaveLength(1);
    // 앞 위치에서 닫고 다시 열어도 지나온 경계가 줄어들지 않는다.
    view = await reopen(env);
    expect(view.getState().queueIndex).toBe(0);
    await view.contentEl.find("다음 문제").click();
    expect([...view.sessionSkipped]).toEqual([]);
    vi.setSystemTime(Date.now() + 120_000);
    // 시간이 된 a가 b보다 먼저 다시 나와 평가된다.
    await rateCurrent(view, 3);
    expect(view.getState().queue).toEqual([a, a, b]);
    expect(env.reviews[a].history).toHaveLength(2);
  });

  it("끝내지 않고 남긴 반복 단계 문제가 새 문제를 모두 밀어내지 않고 섞여 나온다", async () => {
    const env = environment({ count: 30 });
    const ids = env.questions.map(q => q.id);
    const learning = ids.slice(0, 10), fresh = ids.slice(10);
    for (const id of learning) env.reviews[id] = env.plugin.fsrs.rate(undefined, 1, new Date(2026, 11, 8, 20, 0), id);
    const seed = learning.flatMap((id, position) => [id, fresh[position * 2], fresh[position * 2 + 1]]);
    env.view.startReview(seed);
    for (const grade of grades) await rateCurrent(env.view, grade, 18);
    const shown = env.view.getState().queue.slice(0, 10);
    // 반복 단계 문제를 두 개 연달아 보여 주면 새 문제를 하나 끼운다.
    expect(shown.filter(id => fresh.includes(id))).toHaveLength(3);
    for (let position = 2; position < shown.length; position += 1) {
      expect(shown.slice(position - 2, position + 1).every(id => learning.includes(id)), `위치 ${position}`).toBe(false);
    }
  });
});
