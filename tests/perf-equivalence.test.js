import { afterEach, describe, expect, it, vi } from "vitest";
import { Rating, State } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS } from "../src/core/models";
import { parseQuestionFile } from "../src/core/question-parser";
import * as questionQuery from "../src/core/question-query";
import { buildReviewQueue, countReviewQueue } from "../src/core/recommendation-engine";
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

const now = new Date(2026, 6, 10, 12);
const fsrs = new FsrsService(DEFAULT_SETTINGS);
const baseQuery = { text: "", subject: "all", questionType: "all", review: "all", keyword: "", sort: "title", now };

function question(id, keyword = "하천") {
  const parsed = parseQuestionFile("지리학/문제은행.md", [
    "## 하천 지형", "> [!question]", "> 지형은 어떻게 만들어지는가?", `^mia-q-${id}`,
    "> [!mia]-", `> 핵심: [[${keyword}]]`, "### 정답", "침식과 퇴적이 지형을 바꾼다.",
  ].join("\n"));
  return parsed.questions[0];
}

it("향후 카드 포함은 관리 설정이 없을 때만 적용하고 미등록 문제는 건너뛴다", () => {
  const questions = [question("future"), question("new"), { ...question("candidate"), id: null }];
  const review = fsrs.rate(undefined, Rating.Easy, now);
  const reviews = { "mia-q-future": review };
  const options = { now, includeFuture: true };
  expect(countReviewQueue(questions, reviews, fsrs, options)).toEqual({ fresh: 1, due: 1 });
  const managed = { ...options, management: DEFAULT_SETTINGS.studyManagement, dailyCounts: { fresh: 0, review: 0 } };
  expect(buildReviewQueue(questions, reviews, fsrs, managed).map(q => q.id)).toEqual(["mia-q-new"]);
  expect(countReviewQueue(questions, reviews, fsrs, managed)).toEqual({ fresh: 1, due: 0 });
});

it("색인에서 교체된 문제의 검색 문자열을 다시 만든다", () => {
  const original = question("search", "침식");
  const updated = question("search", "퇴적");
  const query = { ...baseQuery, text: "침식", keyword: "침식" };
  expect(questionQuery.queryQuestions([original], {}, fsrs, query)).toEqual([original]);
  expect(questionQuery.queryQuestions([updated], {}, fsrs, query)).toEqual([]);
  expect(questionQuery.queryQuestions([updated], {}, fsrs, { ...query, text: "퇴적", keyword: "퇴적" })).toEqual([updated]);
});

it("학습 단계 기한이 되는 순간 조회 결과를 다시 계산할 수 있다", () => {
  const card = question("due");
  const due = new Date(now.getTime() + 2_000);
  const review = fsrs.rate(undefined, Rating.Again, now);
  const reviews = { [card.id]: { ...review, card: { ...review.card, due: due.toISOString(), state: State.Learning, scheduled_days: 0 } } };
  const query = { ...baseQuery, review: "due" };
  expect(questionQuery.queryQuestions([card], reviews, fsrs, query)).toEqual([]);
  expect(questionQuery.nextQuestionQueryChange([card], reviews, query, DEFAULT_SETTINGS.studyManagement.dayStartsAt)).toBe(due.getTime());
  expect(questionQuery.queryQuestions([card], reviews, fsrs, { ...query, now: due })).toEqual([card]);
});

describe("검색과 후보 목록", () => {
  let dom;
  async function open(route) {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    dom = createLayoutDom();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    window.HTMLElement.prototype.scrollTo = () => {};
    return renderLayoutCase({ route });
  }
  function search(root, label, value) {
    const input = root.querySelector(`input[aria-label="${label}"]`);
    input.value = value;
    input.dispatchEvent(new window.Event("input"));
    return input;
  }
  afterEach(() => {
    dom?.window.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("질문 검색은 입력 즉시 목록에 반영한다", async () => {
    const { root, view } = await open("questions");
    search(root, "질문 검색", "지리학");
    expect(root.querySelectorAll(".mia-row")).toHaveLength(8);
    search(root, "키워드 필터", "일치하지 않는 키워드");
    expect(root.querySelectorAll(".mia-row")).toHaveLength(0);
    await view.onClose();
  });

  it("키워드 검색은 입력 즉시 목록에 반영한다", async () => {
    const { root, view } = await open("keywords");
    expect(root.querySelectorAll(".mia-keyword")).toHaveLength(12);
    search(root, "키워드 검색", "일치하지 않는 키워드");
    expect(root.querySelectorAll(".mia-keyword")).toHaveLength(0);
    await view.onClose();
  });

  it("페이지를 넘길 때 직전 조회를 재사용하고 처음 연 후보만 그린다", async () => {
    const { root, view } = await open("questions");
    const { index } = view.plugin;
    index.registered.push(...index.registered.slice(0, 4).map(record => ({ ...record, id: `${record.id}-extra` })));
    index.registeredVersion = {};
    index.candidates.push({ ...question("candidate"), id: null });
    const query = vi.spyOn(questionQuery, "queryQuestions");
    view.render();
    const details = root.querySelector(".mia-candidates");
    expect(details.querySelectorAll(".mia-candidate")).toHaveLength(0);
    details.open = true;
    details.dispatchEvent(new window.Event("toggle"));
    expect(details.querySelectorAll(".mia-candidate")).toHaveLength(1);
    query.mockClear();
    root.querySelector(".mia-pagination button:last-child").click();
    expect(root.querySelectorAll(".mia-row")).toHaveLength(2);
    expect(query).not.toHaveBeenCalled();
    index.registeredVersion = {};
    root.querySelector(".mia-pagination button:first-child").click();
    expect(root.querySelectorAll(".mia-row")).toHaveLength(50);
    expect(query).toHaveBeenCalledOnce();
    view.render();
    const restored = root.querySelector(".mia-candidates");
    expect(restored.open).toBe(true);
    expect(restored.querySelectorAll(".mia-candidate")).toHaveLength(1);
    await view.onClose();
  });
});
