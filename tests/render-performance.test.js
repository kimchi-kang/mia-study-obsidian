import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLayoutDom, renderLayoutCase } from "./fixtures/study-layout-render";

vi.mock("obsidian", async () => {
  const { obsidianLayoutBoundary } = await import("./fixtures/study-layout-obsidian");
  const boundary = obsidianLayoutBoundary();
  return {
    ...boundary,
    Component: class extends boundary.Component {
      cleanups = [];
      register(cleanup) { this.cleanups.push(cleanup); }
      unload() {
        for (const cleanup of this.cleanups) cleanup();
        super.unload();
      }
    },
  };
});

import { NavGlideScheduler, staggerRouteItems } from "../src/ui/nav-glide";
import { FIRST_KEYWORD_CARDS } from "../src/ui/keywords-page";

let dom;
afterEach(() => {
  dom?.window.close();
  dom = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 4칸 탭 막대. 위치를 읽은 횟수를 센다. */
function navDom() {
  dom = new JSDOM(`<div class="mia-view"><div class="mia-nav">${["오늘", "학습현황", "문제", "키워드"].map(text => `<button>${text}</button>`).join("")}</div></div>`);
  const { window } = dom;
  window.matchMedia = () => ({ matches: false });
  window.requestAnimationFrame = () => 1;
  window.cancelAnimationFrame = () => {};
  window.HTMLElement.prototype.animate = function () { return {}; };
  const root = window.document.querySelector(".mia-view");
  const nav = root.querySelector(".mia-nav");
  const buttons = [...nav.querySelectorAll("button")];
  const reads = { count: 0 };
  nav.getBoundingClientRect = () => { reads.count += 1; return { left: 0, top: 0, width: 400, height: 52 }; };
  buttons.forEach((button, index) => { button.getBoundingClientRect = () => { reads.count += 1; return { left: index * 100, top: 4, width: 100, height: 44 }; }; });
  buttons[0].classList.add("mod-cta");
  return { window, root, nav, reads };
}

describe("탭 전환 모션이 화면 그리기를 늦추지 않게 한다", () => {
  it("같은 탭을 다시 그릴 때는 선택 탭 위치를 재지 않는다(지울 화면의 배치 계산을 강제하지 않는다)", () => {
    const { root, reads } = navDom();
    const scheduler = new NavGlideScheduler();
    scheduler.capture(root, false);
    expect(reads.count).toBe(0);
    scheduler.capture(root);
    expect(reads.count).toBeGreaterThan(0);
  });

  it("같은 탭을 다시 그려도 선택 표시가 미끄러지는 중이면 그 위치를 재서 이어 간다", () => {
    const { window, root, nav, reads } = navDom();
    const glide = window.document.createElement("span");
    glide.className = "mia-nav-glide";
    glide.getBoundingClientRect = () => { reads.count += 1; return { left: 150, top: 4, width: 100, height: 44 }; };
    nav.prepend(glide);
    new NavGlideScheduler().capture(root, false);
    expect(reads.count).toBeGreaterThan(0);
  });

  it("화면에 보이는 항목을 고를 때 위치를 모두 읽은 뒤에 애니메이션을 붙인다", () => {
    dom = new JSDOM(`<div class="mia-view"><section class="mia-list">${'<div class="mia-row"></div>'.repeat(20)}</section></div>`);
    const { window } = dom;
    window.matchMedia = () => ({ matches: false });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const log = [];
    window.HTMLElement.prototype.animate = function () { log.push("animate"); return {}; };
    const root = window.document.querySelector(".mia-view");
    [...root.querySelectorAll(".mia-row")].forEach((row, index) => {
      row.getBoundingClientRect = () => { log.push("read"); return { top: index * 80, bottom: index * 80 + 80 }; };
    });
    staggerRouteItems(root);
    expect(log.lastIndexOf("read")).toBeLessThan(log.indexOf("animate"));
    // 0~9번째가 화면 안(한 줄 80px, 화면 800px)이라 처음 8개와 8·9번째, 모두 10개에 붙는다.
    expect(log.filter(entry => entry === "animate")).toHaveLength(10);
  });
});

describe("목록 화면 처음 그리기", () => {
  async function open(route, setup) {
    dom = createLayoutDom();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    window.HTMLElement.prototype.scrollTo = () => {};
    setup?.(dom.window);
    return renderLayoutCase({ route });
  }
  /** 키워드 노트 count개를 더한다. withQuestions면 노트마다 연결 문제를 하나씩 붙인다. */
  function addPlaceNotes(view, count, { withQuestions = false } = {}) {
    const notes = Array.from({ length: count }, (_, i) => ({ name: `지명 ${i + 1}`, target: `지명 ${i + 1}`, filePath: `키워드/지명 ${i + 1}.md` }));
    view.plugin.listKeywordNotes = () => notes;
    if (withQuestions) {
      const registered = view.plugin.index.registered;
      const base = registered[0];
      for (const note of notes) registered.push({
        ...base, id: `q-${note.name}`, heading: `${note.name}의 위치는?`,
        coreKeywords: [{ target: note.target, label: note.name }], subKeywords: [], followUpIds: [],
      });
    }
    return notes;
  }
  const waitFor = async (check) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => dom.window.setTimeout(resolve, 10));
    return check();
  };

  it("문제 목록을 처음 그릴 때는 애니메이션 목록을 묻지 않고, 검색으로 다시 그릴 때는 이전 모션을 멈춘다", async () => {
    const getAnimations = vi.fn(() => []);
    const { root, view } = await open("questions", (window) => { window.HTMLElement.prototype.getAnimations = getAnimations; });
    expect(getAnimations).not.toHaveBeenCalled();
    const input = root.querySelector('input[aria-label="질문 검색"]');
    input.value = "지리학";
    input.dispatchEvent(new window.Event("input"));
    expect(getAnimations).toHaveBeenCalledTimes(1);
    await view.onClose();
  });

  it("다른 탭에서 키워드 탭으로 들어오면 처음 카드만 바로 그리고 나머지는 이어서 빠짐없이 한 번씩 그린다", async () => {
    const { root, view } = await open("dashboard");
    addPlaceNotes(view, 150);
    await view.setState({ route: "keywords" }, {});
    const cards = () => root.querySelectorAll(".mia-keyword-grid > .mia-keyword");
    expect(cards()).toHaveLength(FIRST_KEYWORD_CARDS);
    const total = 150 + 12;
    expect(await waitFor(() => cards().length === total)).toBe(true);
    const labels = [...cards()].map(card => card.querySelector("strong").textContent);
    expect(new Set(labels).size).toBe(total);
    await view.onClose();
  });

  it("나중에 그린 카드의 「연결 문제 보기」도 처음 그린 카드처럼 열 때 내용이 떠오른다", async () => {
    const { root, view } = await open("dashboard");
    addPlaceNotes(view, 150, { withQuestions: true });
    await view.setState({ route: "keywords" }, {});
    const cards = () => [...root.querySelectorAll(".mia-keyword-grid > .mia-keyword")];
    expect(await waitFor(() => cards().length === 150 + 12)).toBe(true);
    const late = cards().at(-1);
    expect(cards().indexOf(late)).toBeGreaterThanOrEqual(FIRST_KEYWORD_CARDS);
    const details = late.querySelector("details");
    expect(details).not.toBeNull();
    const animate = vi.fn(() => ({}));
    window.HTMLElement.prototype.animate = animate;
    window.matchMedia = () => ({ matches: false });
    details.querySelector("summary").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    details.open = true;
    details.dispatchEvent(new window.Event("toggle"));
    // 연결 문제 목록이 그려지고, 그 내용에 떠오르는 모션이 붙는다.
    expect(details.querySelector(".mia-keyword-question-link")).not.toBeNull();
    expect(animate).toHaveBeenCalled();
    await view.onClose();
  });

  it("같은 키워드 탭을 다시 그리면(아래로 내려 본 채일 수 있으므로) 예전처럼 한 번에 모두 그린다", async () => {
    const { root, view } = await open("dashboard");
    addPlaceNotes(view, 150);
    await view.setState({ route: "keywords" }, {});
    view.render();
    expect(root.querySelectorAll(".mia-keyword-grid > .mia-keyword")).toHaveLength(150 + 12);
    await view.onClose();
  });

  it("같은 키워드 탭을 다시 그릴 때 위치 표시가 바뀌어도 한 번에 그려, 아래쪽 카드의 펼친 「연결 문제 보기」를 되살린다", async () => {
    const { root, view } = await open("dashboard");
    addPlaceNotes(view, 150, { withQuestions: true });
    await view.setState({ route: "keywords" }, {});
    const cards = () => [...root.querySelectorAll(".mia-keyword-grid > .mia-keyword")];
    expect(await waitFor(() => cards().length === 150 + 12)).toBe(true);
    cards().at(-1).querySelector("details").open = true;
    // 학습 대기열이 바뀌면 같은 탭이어도 위치 표시가 달라진다.
    view.queue = ["q"];
    view.queueIndex = 0;
    view.render();
    expect(cards()).toHaveLength(150 + 12);
    expect(cards().at(-1).querySelector("details").open).toBe(true);
    await view.onClose();
  });

  it("이어 그리는 중에 검색하면 이전 카드는 멈추고 검색 결과만 남는다", async () => {
    const { root, view } = await open("dashboard");
    const notes = addPlaceNotes(view, 300);
    await view.setState({ route: "keywords" }, {});
    const input = root.querySelector('input[aria-label="키워드 검색"]');
    input.value = "지명 1";
    input.dispatchEvent(new window.Event("input"));
    const expected = notes.filter(note => note.name.includes("지명 1")).length;
    const cards = () => root.querySelectorAll(".mia-keyword-grid > .mia-keyword");
    expect(await waitFor(() => cards().length === expected)).toBe(true);
    await new Promise(resolve => dom.window.setTimeout(resolve, 100));
    expect(cards()).toHaveLength(expected);
    expect([...cards()].every(card => card.querySelector("strong").textContent.includes("지명 1"))).toBe(true);
    await view.onClose();
  });
});
