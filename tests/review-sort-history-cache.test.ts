import { describe, expect, it } from "vitest";
import { FsrsService } from "../src/core/fsrs-service";
import { DEFAULT_SETTINGS, DEFAULT_STUDY_MANAGEMENT, type QuestionRecord, type QuestionReviewState } from "../src/core/models";
import { buildReviewQueue } from "../src/core/recommendation-engine";
import { studyStreak, summarizeStudyHistory } from "../src/core/study-history";
import { dailyStudyCounts } from "../src/core/study-management";

// 1.11.24 최적화(복습 큐 정렬의 회상 확률 공유, 평가 기록 시각·학습일 캐시)가
// 결과를 바꾸지 않는지 확인한다. 캐시가 없는 새 사본으로 계산한 값을 기준으로 삼는다.

function rng(seed: number): () => number {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const now = new Date("2026-09-15T05:00:00Z");
const settings = structuredClone(DEFAULT_SETTINGS);
const fsrs = new FsrsService(settings);
const HEADINGS = ["기후", "기후", "Apple", "apple", "사과 2", "사과 10", "Á", "a", "통계"];

function dataset(seed: number, count: number) {
  const random = rng(seed);
  const questions: Array<QuestionRecord & { id: string }> = [];
  const reviews: Record<string, QuestionReviewState> = {};
  let previous: QuestionReviewState | undefined;
  for (let index = 0; index < count; index += 1) {
    const id = `mia-q-cache-${seed}-${index}`;
    questions.push({
      id, heading: HEADINGS[index % HEADINGS.length]!, filePath: `bank-${index % 3}.md`, subject: "지리학", questionType: "정의형",
      questionMarkdown: "", answerMarkdown: "", coreKeywords: [], subKeywords: [], followUpIds: [],
    } as unknown as QuestionRecord & { id: string });
    if (random() < 0.1) continue;
    // 같은 기록을 여러 문제에 두어 회상 확률이 같은 경우(제목으로 정렬)도 만든다.
    if (previous && random() < 0.15) { reviews[id] = structuredClone(previous); continue; }
    let state: QuestionReviewState | undefined;
    let time = now.getTime() - Math.floor(random() * 120 * 86_400_000);
    for (let step = 0; step < 6 && time < now.getTime(); step += 1) {
      state = fsrs.rate(state, ([1, 2, 3, 3, 4] as const)[Math.floor(random() * 5)]!, new Date(time), id, Math.floor(random() * 30_000));
      time += Math.floor(random() * (random() < 0.5 ? 3_600_000 : 15 * 86_400_000));
    }
    if (state && random() < 0.1) state.history.push({ ...state.history.at(-1)!, review: "읽을 수 없는 날짜" });
    if (state && random() < 0.1) state.history.push({ ...state.history.at(-1)!, review: new Date(now.getTime() + 3_600_000).toISOString() });
    if (state) { reviews[id] = state; previous = state; }
  }
  return { questions, reviews };
}

describe("복습 큐 정렬의 회상 확률 공유", () => {
  it("dueComparator는 모든 쌍에서 compareDue와 같은 부호를 낸다", () => {
    const { reviews } = dataset(7, 60);
    const states: Array<QuestionReviewState | undefined> = [...Object.values(reviews), undefined];
    const compare = fsrs.dueComparator(now);
    for (const left of states) for (const right of states) {
      expect(Math.sign(compare(left, right))).toBe(Math.sign(fsrs.compareDue(left, right, now)));
    }
  });

  it("복습 큐 순서가 compareDue와 localeCompare로 정렬한 순서와 같다", () => {
    for (const seed of [1, 2, 3]) {
      const { questions, reviews } = dataset(seed, 80);
      const queue = buildReviewQueue(questions, reviews, fsrs, { now }).map(question => question.id);
      const due = questions.filter(question => fsrs.isDue(reviews[question.id], now))
        .sort((left, right) => fsrs.compareDue(reviews[left.id], reviews[right.id], now) || left.heading.localeCompare(right.heading, "ko"));
      const fresh = questions.filter(question => fsrs.isNew(reviews[question.id]));
      expect(queue).toEqual([...due, ...fresh].map(question => question.id));
    }
  });

  it("하루 상한을 쓰는 관리 큐도 같은 무작위 값이면 매번 같은 순서다", () => {
    const { questions, reviews } = dataset(4, 80);
    const management = { ...structuredClone(DEFAULT_STUDY_MANAGEMENT), reviewOrder: "retrievability-descending" as const, reviewsPerDay: 20 };
    const first = buildReviewQueue(questions, reviews, fsrs, { now, management, random: rng(9) }).map(question => question.id);
    const again = buildReviewQueue(questions, structuredClone(reviews), fsrs, { now, management, random: rng(9) }).map(question => question.id);
    expect(first).toEqual(again);
  });
});

describe("평가 기록 시각·학습일 캐시", () => {
  const summarize = (reviews: Record<string, QuestionReviewState>, dayStartsAt: number, at: Date) => ({
    history: summarizeStudyHistory(reviews, dayStartsAt, at),
    streak: studyStreak(reviews, dayStartsAt, at),
    daily: dailyStudyCounts(reviews, { ...DEFAULT_STUDY_MANAGEMENT, dayStartsAt }, at),
  });

  it("같은 기록을 다시 계산해도 캐시 없는 사본과 결과가 같다", () => {
    const { reviews } = dataset(11, 50);
    for (const dayStartsAt of [4, 0, 23]) {
      for (const at of [now, new Date(now.getTime() - 3 * 86_400_000)]) {
        const cachedOnce = summarize(reviews, dayStartsAt, at);
        expect(summarize(reviews, dayStartsAt, at)).toEqual(cachedOnce);
        expect(cachedOnce).toEqual(summarize(structuredClone(reviews), dayStartsAt, at));
      }
    }
  });

  it("기록 배열에 평가가 더해지면 같은 하루 시작에서도 다시 센다", () => {
    const { reviews } = dataset(12, 30);
    const target = Object.values(reviews)[0]!;
    const before = summarize(reviews, 4, now);
    target.history.push({ ...target.history.at(-1)!, rating: 3, state: 0, review: new Date(now.getTime() - 60_000).toISOString() });
    const after = summarize(reviews, 4, now);
    expect(after).toEqual(summarize(structuredClone(reviews), 4, now));
    expect(after.history.today.count).toBe(before.history.today.count + 1);
  });

  it("하루 시작 시각이 바뀌면 학습일을 다시 나눈다", () => {
    const { reviews } = dataset(13, 40);
    for (const dayStartsAt of [4, 12, 4, 0]) {
      expect(summarize(reviews, dayStartsAt, now)).toEqual(summarize(structuredClone(reviews), dayStartsAt, now));
    }
  });
});
