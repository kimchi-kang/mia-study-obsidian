import { describe, expect, it } from "vitest";
import { Rating } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import {
  buildInterviewQueue, findManualFollowUps, insertFollowUp, linkMetaFor, selectInterviewPool,
  DEFAULT_INTERVIEW_PREFERENCES, formatPlaybackRate, interviewKeyAction, levelBars,
  nextPlaybackRate, parseInterviewPreferences,
  type InterviewQuestion,
} from "../src/core/interview-queue";
import { LEECH_LAPSES } from "../src/core/study-automation";

const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });
const keepOrder = () => 0.9999;

describe("면접 조작과 설정", () => {
  it("실전과 리뷰에서만 전체화면 키를 처리한다", () => {
    expect(interviewKeyAction("practicing", { code: "KeyF" })).toBe("fullscreen");
    expect(interviewKeyAction("reviewing", { code: "KeyF" })).toBe("fullscreen");
    expect(interviewKeyAction("completed", { code: "KeyF" })).toBeNull();
    expect(interviewKeyAction("reviewing", { code: "KeyF", isComposing: true })).toBeNull();
  });

  it("입력 레벨을 막대로 바꾸고 재생 배속을 순환한다", () => {
    expect([NaN, -1, 0.25, 2].map(level => levelBars(level))).toEqual([0, 0, 4, 7]);
    expect([1, 1.25, 1.5, 2].map(nextPlaybackRate)).toEqual([1.25, 1.5, 1, 1]);
    expect([1, 1.25, 1.5].map(formatPlaybackRate)).toEqual(["1.0x", "1.25x", "1.5x"]);
  });

  it("잘못된 저장값만 기본값으로 교체하고 출제 범위는 제외한다", () => {
    expect(parseInterviewPreferences(null)).toEqual(DEFAULT_INTERVIEW_PREFERENCES);
    expect(parseInterviewPreferences(null)).not.toBe(DEFAULT_INTERVIEW_PREFERENCES);
    expect(parseInterviewPreferences({ count: "all", autoRecord: false, linkMode: "?", playbackRate: 2, scope: "weak" }))
      .toEqual({ ...DEFAULT_INTERVIEW_PREFERENCES, count: "all", autoRecord: false });
  });
});

function question(id: string, overrides: Partial<InterviewQuestion> = {}): InterviewQuestion {
  return {
    id,
    filePath: "지리학/문제은행.md",
    heading: id,
    headingLevel: 3,
    questionMarkdown: "질문",
    answerMarkdown: "정답",
    subject: "지리학",
    deck: "지리학",
    questionType: "정의형",
    coreKeywords: [],
    subKeywords: [],
    followUpIds: [],
    location: {
      headingLine: 0, questionStartLine: 1, questionEndLine: 2, answerHeadingLine: 3,
      answerEndLine: 4, metadataStartLine: null, metadataEndLine: null, anchorLine: 2,
    },
    ...overrides,
  };
}

describe("면접 출제 큐", () => {
  it("취약도와 과목을 구분하고 현재 목록의 순서를 유지한다", () => {
    const a = question("a"), b = question("b", { subject: "통계이론" }), c = question("c");
    const pool = [a, b, c];
    const now = new Date("2026-01-01T00:00:00Z");
    const weak = fsrs.rate(undefined, Rating.Hard, now);
    const good = fsrs.rate(undefined, Rating.Good, now);
    const reviews = { a: weak, b: { ...good, card: { ...good.card, lapses: LEECH_LAPSES } } };

    expect(selectInterviewPool(pool, reviews, { scope: "weak" })).toEqual([a]);
    expect(selectInterviewPool(pool, reviews, { scope: "leech" })).toEqual([b]);
    expect(selectInterviewPool(pool, reviews, { scope: "subject", subject: "지리학" })).toEqual([a, c]);
    expect(selectInterviewPool(pool, reviews, { scope: "filtered", questionIds: ["c", "a", "c", "missing"] })).toEqual([c, a]);
  });

  it("직접 연결을 우선하고 마지막 질문의 키워드로 최대 묶음 길이까지 연계한다", () => {
    const keyword = { target: "노트/해안선.md#정의", label: "해안선", raw: "[[해안선]]" };
    const a = question("a", { followUpIds: ["b", "outside"], coreKeywords: [keyword] });
    const c = question("c", { coreKeywords: [keyword] });
    const b = question("b", { coreKeywords: [keyword] });
    const d = question("d", { coreKeywords: [keyword] });
    const config = { count: 20, linkMode: "auto-chain", maxChainLength: 3 } as const;
    const queue = buildInterviewQueue([a, c, b, d, b], {}, fsrs, config, keepOrder);

    expect(queue.map(item => item.questionId)).toEqual(["a", "b", "c", "d"]);
    expect(queue[1]?.linkMeta?.reasons).toContain("직접 연결");
    expect(queue[2]?.linkMeta).toMatchObject({ fromQuestionId: "b", matchedKeywords: ["해안선"] });
    expect(queue[3]?.linkMeta).toBeNull();
    expect(buildInterviewQueue([], {}, fsrs, config, keepOrder)).toEqual([]);
  });

  it("지난 질문을 후보에서 빼고, 당겨온 항목과 새로 삽입한 항목을 구분한다", () => {
    const a = question("a", { followUpIds: ["b", "c", "past"] });
    const b = question("b"), c = question("c"), past = question("past");
    const pool = [a, past, b, c];
    expect(findManualFollowUps(a, pool, {}, fsrs, ["past"]).map(item => item.question.id)).toEqual(["b", "c"]);
    const queue = buildInterviewQueue([a, b], {}, fsrs, {
      count: "all", linkMode: "manual-followup", maxChainLength: 3,
    }, keepOrder);
    const inserted = insertFollowUp(queue, 0, "c", null);
    const moved = insertFollowUp(inserted.queue, 0, "b", null);
    expect(inserted.extra).toBe(true);
    expect(moved.extra).toBe(false);
    expect(moved.queue.map(item => [item.questionId, item.extra])).toEqual([["a", false], ["b", false], ["c", true]]);
    expect(insertFollowUp(moved.queue, 1, "a", null).queue).toEqual(moved.queue);
    expect(queue).toHaveLength(2);
  });

  it("당겨 온 질문을 원본으로 삼던 다음 항목은 연계 표시를 지운다", () => {
    const meta = (from: string) => ({ fromQuestionId: from, reasons: ["직접 연결"], matchedKeywords: [] });
    const queue = [
      { questionId: "x", linkMeta: null, extra: false },
      { questionId: "a", linkMeta: null, extra: false },
      { questionId: "b", linkMeta: meta("a"), extra: false },
      { questionId: "c", linkMeta: meta("b"), extra: false },
    ];
    const result = insertFollowUp(queue, 0, "b", meta("x"));
    expect(result.queue.map(item => [item.questionId, item.linkMeta?.fromQuestionId ?? null]))
      .toEqual([["x", null], ["b", "x"], ["a", null], ["c", null]]);
    expect(queue[3]!.linkMeta?.fromQuestionId).toBe("b");
  });
});

describe("연계 사유의 일치 키워드", () => {
  it("추천 점수처럼 일반어(개념·정의 등)는 일치 키워드로 보여 주지 않는다", () => {
    const base = question("x", { coreKeywords: [{ target: "개념", label: "개념", raw: "" }, { target: "편서풍", label: "편서풍", raw: "" }] });
    const other = question("y", { coreKeywords: [{ target: "개념", label: "개념", raw: "" }, { target: "편서풍", label: "편서풍", raw: "" }] });
    expect(linkMetaFor(base, { question: other, score: 7, reasons: [] }).matchedKeywords).toEqual(["편서풍"]);
  });
});
