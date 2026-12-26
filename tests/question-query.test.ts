import { describe, expect, it } from "vitest";
import { Rating } from "ts-fsrs";
import { FsrsService } from "../src/core/fsrs-service";
import { QuestionRecord } from "../src/core/models";
import { HESITATION_MS, isHesitant, orderByQuestionNumber, queryQuestions, questionNumber } from "../src/core/question-query";

const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });

function question(id: string, overrides: Partial<Omit<QuestionRecord, "id">> = {}): QuestionRecord & { id: string } {
  return {
    id,
    filePath: `지리학/${id}.md`,
    heading: `${id} 제목`,
    headingLevel: 3,
    questionMarkdown: `${id} 질문`,
    answerMarkdown: `${id} 정답`,
    subject: "지리학",
    deck: "지형학",
    questionType: "정의형",
    coreKeywords: [],
    subKeywords: [],
    followUpIds: [],
    location: {
      headingLine: 0,
      questionStartLine: 1,
      questionEndLine: 2,
      answerHeadingLine: 3,
      answerEndLine: 4,
      metadataStartLine: null,
      metadataEndLine: null,
      anchorLine: 2,
    },
    ...overrides,
  };
}

describe("question query", () => {
  it("searches answers and sub-keywords, not only headings", () => {
    const target = question("target", {
      answerMarkdown: "경계조건으로 계산한다",
      subKeywords: [{ target: "MIA/키워드/폐곡면", label: "폐곡면", raw: "[[MIA/키워드/폐곡면|폐곡면]]" }],
    });
    const other = question("other");
    const base = { subject: "all", questionType: "all" as const, review: "all" as const, keyword: "", sort: "title" as const };
    expect(queryQuestions([other, target], {}, fsrs, { ...base, text: "경계조건" }).map((item) => item.id)).toEqual(["target"]);
    expect(queryQuestions([other, target], {}, fsrs, { ...base, text: "", keyword: "폐곡면" }).map((item) => item.id)).toEqual(["target"]);
  });

  it("filters by FSRS rating and puts due cards before new cards", () => {
    const now = new Date("2026-08-16T00:00:00.000Z");
    const due = question("due");
    const fresh = question("fresh");
    let review = fsrs.rate(undefined, Rating.Hard, new Date("2026-07-01T00:00:00.000Z"));
    review = { ...review, card: { ...review.card, due: "2026-08-01T00:00:00.000Z" } };
    const base = { text: "", subject: "all", questionType: "all" as const, keyword: "", sort: "review" as const, now };
    expect(queryQuestions([fresh, due], { due: review }, fsrs, { ...base, review: "all" }).map((item) => item.id))
      .toEqual(["due", "fresh"]);
    expect(queryQuestions([fresh, due], { due: review }, fsrs, { ...base, review: "hard" }).map((item) => item.id))
      .toEqual(["due"]);
  });
});

it("selects leeches independently of last grade, without changing other review filters", () => {
  const leech = fsrs.rate(undefined, Rating.Easy);leech.card.lapses=8;
  const weak = fsrs.rate(undefined, Rating.Again);weak.card.lapses=7;
  const questions=[question("leech"),question("weak"),question("new")];
  const base={text:"",subject:"all",questionType:"all" as const,keyword:"",sort:"title" as const};
  expect(queryQuestions(questions,{leech,weak},fsrs,{...base,review:"leech"}).map(q=>q.id)).toEqual(["leech"]);
  expect(queryQuestions(questions,{leech,weak},fsrs,{...base,review:"weak"}).map(q=>q.id)).toEqual(["weak"]);
});

describe("망설임(떠올리기 지연) 판정", () => {
  const at = new Date("2026-08-01T00:00:00.000Z");
  const rated = (grade: Rating, answerMs?: number) => fsrs.rate(undefined, grade as never, at, "", answerMs);

  it("암기·애매이면서 25초 이상 걸린 마지막 평가만 망설임으로 본다", () => {
    expect(isHesitant(rated(Rating.Good, HESITATION_MS))).toBe(true);
    expect(isHesitant(rated(Rating.Hard, 40_000))).toBe(true);
    expect(isHesitant(rated(Rating.Good, HESITATION_MS - 1))).toBe(false);
    expect(isHesitant(rated(Rating.Again, 60_000))).toBe(false);
    expect(isHesitant(rated(Rating.Easy, 60_000))).toBe(false);
    expect(isHesitant(rated(Rating.Good))).toBe(false);
    expect(isHesitant(undefined)).toBe(false);
  });

  it("이전 평가가 느렸어도 마지막 평가가 빠르면 제외한다", () => {
    const slow = rated(Rating.Good, 50_000);
    const fast = fsrs.rate(slow, Rating.Good as never, new Date("2026-08-05T00:00:00.000Z"), "", 3_000);
    expect(isHesitant(fast)).toBe(false);
  });

  it("문제 목록 필터 hesitant로 고른다", () => {
    const base = { text: "", subject: "all", questionType: "all" as const, keyword: "", sort: "title" as const, review: "hesitant" as const };
    const reviews = { slow: rated(Rating.Good, 30_000), quick: rated(Rating.Good, 4_000) };
    expect(queryQuestions([question("quick"), question("slow"), question("fresh")], reviews, fsrs, base).map(item => item.id))
      .toEqual(["slow"]);
  });
});

describe("과목·Q번호순 정렬", () => {
  it("제목 앞 Q번호를 기호·공백·대소문자와 상관없이 읽는다", () => {
    expect(questionNumber("Q1. 위도란?")).toEqual([1]);
    expect(questionNumber("q 12 경도")).toEqual([12]);
    expect(questionNumber("**Q3.** 등고선")).toEqual([3]);
    expect(questionNumber("[Q4] 축척")).toEqual([4]);
    expect(questionNumber("Q1-2. 위도선")).toEqual([1, 2]);
    expect(questionNumber("Q2. 2월 평균 기온")).toEqual([2]);
    expect(questionNumber("Q3-3. 74번 국도")).toEqual([3, 3]);
    expect(questionNumber("위도와 Q5")).toBeNull();
    expect(questionNumber("Quiz 1")).toBeNull();
  });

  it("과목끼리 묶고 그 안에서 Q번호를 숫자 크기대로, 번호 없는 문제는 뒤에 둔다", () => {
    const geo = (id: string, heading: string) => question(id, { heading });
    const stat = (id: string, heading: string) => question(id, { heading, subject: "통계이론" });
    const questions = [
      geo("g10", "Q10. 축척"), geo("g2", "Q2. 경도"), stat("s1", "Q1. 평균"), geo("plain", "지도 투영"),
      geo("g1", "Q1. 위도"), stat("s3", "Q3. 분산"), geo("g1b", "Q1-2. 위도선"), geo("g1c", "Q1-10. 극"),
    ];
    const base = { text: "", subject: "all", questionType: "all" as const, review: "all" as const, keyword: "", sort: "number" as const };
    expect(queryQuestions(questions, {}, fsrs, base).map(item => item.id))
      .toEqual(["g1", "g1b", "g1c", "g2", "g10", "plain", "s1", "s3"]);
    expect(queryQuestions(questions, {}, fsrs, { ...base, subject: "통계이론" }).map(item => item.id)).toEqual(["s1", "s3"]);
  });
});

describe("순서대로 암기 순서", () => {
  it("Q번호가 있으면 과목별 번호 순, 번호 없는 문제는 과목 뒤에 원래 순서대로 둔다", () => {
    const item = (id: string, heading: string, subject = "지리학") => ({ id, heading, subject });
    const listed = [item("plain-b", "지도 투영"), item("q10", "Q10. 축척"), item("s2", "Q2. 분산", "통계이론"),
      item("q2", "Q2. 경도"), item("plain-a", "등고선"), item("q1", "Q1. 위도")];
    expect(orderByQuestionNumber(listed).map(question => question.id)).toEqual(["q1", "q2", "q10", "plain-b", "plain-a", "s2"]);
  });

  it("Q번호가 하나도 없으면 목록 순서를 그대로 둔다", () => {
    const listed = [{ id: "b", heading: "지형: 평원", subject: "통계이론" }, { id: "a", heading: "지형: 강", subject: "지리학" }];
    expect(orderByQuestionNumber(listed).map(question => question.id)).toEqual(["b", "a"]);
  });
});

describe("heading tie-break", () => {
  it("orders tied questions by Q number instead of text, as when opening a subject from the progress page", () => {
    const listed = ["Q12. 축척", "Q2. 경도", "Q11. 등고선", "Q1-1. ↳ 위도선", "Q1. 위도"].map((heading, index) => question(`q${index}`, { heading }));
    const order = (sort: "review" | "title") => queryQuestions(listed, {}, fsrs, { text: "", subject: "all", questionType: "all", review: "all", keyword: "", sort })
      .map(item => item.heading.split(".")[0]);
    expect(order("review")).toEqual(["Q1", "Q1-1", "Q2", "Q11", "Q12"]);
    expect(order("title")).toEqual(["Q1", "Q1-1", "Q2", "Q11", "Q12"]);
  });
});
