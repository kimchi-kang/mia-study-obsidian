import { describe, expect, it } from "vitest";
import { Rating } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import {
  buildInterviewQueue, findManualFollowUps, insertFollowUp, linkMetaFor, selectInterviewPool,
  DEFAULT_INTERVIEW_PREFERENCES, formatPlaybackRate, interviewKeyAction, levelBars,
  nextPlaybackRate, parseInterviewPreferences,
  createSilenceMonitor, extractSpeakableText, speakableMath, speakablePrompt, summarizeInterviewSession, updateSilenceMonitor,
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

describe("면접 답변 보조 기능", () => {
  it("기존 설정을 유지하면서 새 필드를 각각 검증한다", () => {
    expect(parseInterviewPreferences({ count: 10, targetSeconds: 45, speakQuestion: true })).toEqual({
      ...DEFAULT_INTERVIEW_PREFERENCES, count: 10, targetSeconds: 0, speakQuestion: true,
    });
    expect(interviewKeyAction("practicing", { code: "Space" })).toBe("skip-speech");
    expect(interviewKeyAction("reviewing", { code: "KeyM" })).toBe("toggle-retry");
  });

  it("첫 무음 틱에서 시간을 재고 음성을 한 번 감지하면 경고를 중단한다", () => {
    const initial = createSilenceMonitor();
    const silent = updateSilenceMonitor(initial, NaN, 100);
    expect(initial.silentSinceMs).toBeNull();
    expect(updateSilenceMonitor(silent, 0, 6099).warningVisible).toBe(false);
    expect(updateSilenceMonitor(silent, 0, 6100).warningVisible).toBe(true);
    const voice = updateSilenceMonitor(silent, 0.03, 6100);
    expect(updateSilenceMonitor(voice, 0, 12000)).toEqual({
      heardVoice: true, silentSinceMs: null, warningVisible: false,
    });
  });

  it("평균에서 미녹음을 제외하고 최장 동률은 먼저 나온 답변을 고른다", () => {
    expect(summarizeInterviewSession([
      { order: 1, durationMs: 30001 }, { order: 2, durationMs: null },
      { order: 3, durationMs: 30000 }, { order: 4, durationMs: 30001 },
    ], 30)).toEqual({
      totalQuestions: 4, recordedCount: 3, totalDurationMs: 90002,
      averageDurationMs: 30001, longest: { order: 1, durationMs: 30001 }, overtimeCount: 2,
    });
  });

  it("낭독에서 마크다운과 출처 줄을 정리하고 중복 질문은 한 번 읽는다", () => {
    expect(extractSpeakableText("표본은?", "> - [[통계/표본.md#정의]]의 크기 $n$\n~~~\n예시\n~~~\n원문: [[노트]]"))
      .toBe("표본은? 표본의 크기 n 코드");
    expect(extractSpeakableText("## **표본**", "표본")).toBe("표본");
    expect(extractSpeakableText("질문", "![그림](그림(1).png) [참고](노트(2).md)")).toBe("질문. 참고");
  });

  it("짧은 인라인 수식은 발음대로 읽고 복합 수식만 '수식'으로 줄인다", () => {
    expect(speakableMath("N")).toBe("N");
    expect(speakableMath("\\alpha")).toBe("알파");
    expect(speakableMath("\\sigma^2")).toBe("시그마 제곱");
    expect(speakableMath("x^{3}")).toBe("x 세제곱");
    expect(speakableMath("10\\%")).toBe("10%");
    expect(speakableMath("x_i")).toBe("x i");
    expect(speakableMath("\\hat{\\mu}")).toBe("뮤 햇");
    expect(speakableMath("\\bar{x}")).toBe("x 바");
    expect(speakableMath("A^T")).toBe("A 전치");
    expect(speakableMath("A^{-1}")).toBe("A 역");
    expect(speakableMath("e^{x}")).toBe("e 의 x 제곱");
    expect(speakableMath("10^20")).toBe("10 의 20 제곱");
    expect(speakableMath("n = 30")).toBe("n 이퀄 30");
    expect(speakableMath("p < 0.05")).toBe("p 작다 0.05");
    expect(speakableMath("a \\le b")).toBe("a 작거나 같다 b");
    expect(speakableMath("\\frac{a}{b}")).toBe("수식");
    expect(speakableMath("\\sum_{i=1}^{n} x_i")).toBe("수식");
    expect(speakableMath("\\int_0^1 f(x) dx")).toBe("수식");
    expect(speakableMath(" ")).toBe("수식");
    expect(speakablePrompt("제목", "$N$개의 표본에서 $\\mu$와 $$\\frac{1}{n}$$을 설명하세요."))
      .toBe("N 개의 표본에서 뮤 와 수식 을 설명하세요.");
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

  it("망설인 문제 범위는 암기·애매로 25초 이상 걸린 문제만 낸다", () => {
    const a = question("a"), b = question("b"), c = question("c");
    const now = new Date("2026-01-01T00:00:00Z");
    const reviews = {
      a: fsrs.rate(undefined, Rating.Good, now, "a", 30_000),
      b: fsrs.rate(undefined, Rating.Good, now, "b", 5_000),
      c: fsrs.rate(undefined, Rating.Again, now, "c", 60_000),
    };
    expect(selectInterviewPool([a, b, c], reviews, { scope: "hesitant" })).toEqual([a]);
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

describe("낭독 텍스트의 코드 블록", () => {
  it("여는 펜스보다 긴 닫는 펜스도 코드로 바꾼다", () => {
    expect(extractSpeakableText("질문", "설명\n```js\nconst a = 1;\n````\n끝")).toBe("질문. 설명 코드 끝");
  });
});

describe("실전 낭독 문장", () => {
  it("제목은 빼고 본문만 읽고, 본문이 없으면 제목을 읽는다", () => {
    expect(speakablePrompt("편서풍", "**편서풍**이 기후에 주는 영향은?\n\n원문: [[노트]]")).toBe("편서풍이 기후에 주는 영향은?");
    expect(speakablePrompt("자유도의 뜻은?", "")).toBe("자유도의 뜻은?");
    expect(speakablePrompt("자유도의 뜻은?", "원문: [[노트]]")).toBe("자유도의 뜻은?");
  });

  it("줄 앞 문제 번호는 읽지 않는다", () => {
    expect(speakablePrompt("제목", "Q1. 편서풍의 원인은?")).toBe("편서풍의 원인은?");
    expect(speakablePrompt("제목", "Q1.편서풍의 원인은?")).toBe("편서풍의 원인은?");
    expect(speakablePrompt("제목", "**Q3.** 등고선이란?")).toBe("등고선이란?");
    expect(speakablePrompt("제목", "[Q4] 축척이란?")).toBe("축척이란?");
    expect(speakablePrompt("제목", "q12) 경도란?")).toBe("경도란?");
    expect(speakablePrompt("제목", "> Q1-2: 소문항\n- Q5. 목록 질문")).toBe("소문항 목록 질문");
    expect(speakablePrompt("### Q7. 위도란?", "")).toBe("위도란?");
    expect(speakablePrompt("### Q7. 위도란?", "Q7.")).toBe("위도란?");
  });

  it("번호처럼 보이는 본문 용어는 그대로 읽는다", () => {
    expect(speakablePrompt("제목", "Q3 사분위수의 뜻은?")).toBe("Q3 사분위수의 뜻은?");
    expect(speakablePrompt("제목", "Q1 과 Q3의 차이는?")).toBe("Q1 과 Q3의 차이는?");
    expect(speakablePrompt("제목", "Q1-Q3 범위를 구하라")).toBe("Q1-Q3 범위를 구하라");
    expect(speakablePrompt("제목", "Q1과 Q3의 차이")).toBe("Q1과 Q3의 차이");
    expect(speakablePrompt("제목", "Q-learning이란?")).toBe("Q-learning이란?");
    expect(speakablePrompt("제목", "두 값 Q1. Q3를 비교하라")).toBe("두 값 Q1. Q3를 비교하라");
  });
});

describe("질문 읽기 음성 설정", () => {
  it("음성과 읽기 속도를 검증해 기억한다", () => {
    expect(parseInterviewPreferences({ voiceURI: "com.apple.voice.premium.ko-KR.Yuna", speechRate: 1.1 }))
      .toMatchObject({ voiceURI: "com.apple.voice.premium.ko-KR.Yuna", speechRate: 1.1 });
    expect(parseInterviewPreferences({ voiceURI: 3, speechRate: 1.5 })).toMatchObject({ voiceURI: "", speechRate: 1 });
    expect(parseInterviewPreferences({ voiceURI: "x".repeat(301) }).voiceURI).toBe("");
  });
});
