import { Rating } from "ts-fsrs";
import { describe, expect, it } from "vitest";
import { FsrsService } from "../src/core/fsrs-service";
import { StudySessionState } from "../src/core/study-session-state";

const fsrs = new FsrsService({ targetRetention: 0.9, maximumIntervalDays: 36500 });
const savedState = fsrs.createState(new Date("2026-10-15T00:00:00Z"));

describe("StudySessionState", () => {
  it("initializes a new recall session with an injected clock", () => {
    const session = new StudySessionState(() => 1234);
    expect(session).toMatchObject({
      queue: [],
      queueIndex: 0,
      sessionMode: "recall",
      focusedReview: false,
      sessionSeed: [],
      sessionStartedAt: 1234,
      sessionBaselines: new Map(),
      sessionAttempts: new Map(),
      sessionGrades: new Map(),
      sessionSkipped: new Set(),
      sessionSavedStates: new Map(),
      recallDrafts: new Map(),
      changedGradedAnswers: new Set(),
      editedSessionQuestion: null,
      lastRated: null,
    });
  });

  it("clears session records in place while preserving the queue and session settings", () => {
    const session = new StudySessionState(() => 1234);
    const queue = ["a", "b"];
    const seed = ["a"];
    session.queue = queue;
    session.queueIndex = 1;
    session.sessionMode = "browse";
    session.focusedReview = true;
    session.sessionSeed = seed;
    session.sessionBaselines.set(0, savedState);
    session.sessionAttempts.set(0, { id: "a", grade: Rating.Good });
    session.sessionGrades.set("a", Rating.Good);
    session.sessionSkipped.add("b");
    session.sessionSavedStates.set("a", savedState);
    session.recallDrafts.set("0:a", "초안");
    session.changedGradedAnswers.add("a");
    session.editedSessionQuestion = "b";
    session.lastRated = { id: "a", queueIndex: 0, queueBefore: [...queue], savedState };
    const clearedFields = [
      "sessionBaselines", "sessionAttempts", "sessionGrades", "sessionSkipped",
      "sessionSavedStates", "recallDrafts", "changedGradedAnswers",
    ] as const;
    const collections = clearedFields.map(field => [field, session[field]] as const);

    session.reset();

    for (const [field, collection] of collections) {
      expect(session[field]).toBe(collection);
      expect(collection.size).toBe(0);
    }
    expect(session.editedSessionQuestion).toBeNull();
    expect(session.lastRated).toBeNull();
    expect(session.queue).toBe(queue);
    expect(session.sessionSeed).toBe(seed);
    expect(session).toMatchObject({
      queueIndex: 1,
      sessionMode: "browse",
      focusedReview: true,
      sessionStartedAt: 1234,
    });
  });

  it("inserts in order before the next card shared with the undo snapshot", () => {
    const session = new StudySessionState();
    session.queue = ["a", "repeat", "b"];
    session.sessionSeed = ["a", "b", "y"];
    const queueBefore = ["a", "b", "removed"];
    session.lastRated = { id: "a", queueIndex: 0, queueBefore, savedState };

    expect(session.insertQuestions(["x", "y"])).toEqual(["x", "y"]);
    expect(session.queue).toEqual(["a", "x", "y", "repeat", "b"]);
    expect(queueBefore).toEqual(["a", "x", "y", "b", "removed"]);
    expect(session.sessionSeed).toEqual(["a", "b", "y", "x"]);
  });

  it("appends unique new questions and extends the undo snapshot while reviewing history", () => {
    const session = new StudySessionState();
    session.queue = ["a", "b"];
    session.sessionAttempts.set(1, { id: "b", grade: Rating.Good });
    const queueBefore = ["a", "b", "removed"];
    session.lastRated = { id: "b", queueIndex: 1, queueBefore, savedState };

    expect(session.insertQuestions(["b", "x", "x", "y"])).toEqual(["x", "y"]);
    expect(session.queue).toEqual(["a", "b", "x", "y"]);
    expect(queueBefore).toEqual(["a", "b", "removed", "x", "y"]);
  });

  it("honors an explicit insertion position even when history would pick the other position", () => {
    const session = new StudySessionState();
    session.queue = ["a", "b"];
    session.insertQuestions(["x"], true);
    expect(session.queue).toEqual(["a", "b", "x"]);

    session.sessionAttempts.set(1, { id: "b", grade: Rating.Good });
    session.insertQuestions(["y"], false);
    expect(session.queue).toEqual(["a", "y", "b", "x"]);
  });

  it("leaves existing state untouched when every input is already queued", () => {
    const session = new StudySessionState();
    const queue = ["a"];
    const seed = ["a", "a"];
    const queueBefore = ["a"];
    session.queue = queue;
    session.sessionSeed = seed;
    session.lastRated = { id: "a", queueIndex: 0, queueBefore, savedState };

    expect(session.insertQuestions(["a", "a"])).toEqual([]);
    expect(session.queue).toBe(queue);
    expect(session.queue).toEqual(["a"]);
    expect(session.sessionSeed).toBe(seed);
    expect(session.sessionSeed).toEqual(["a", "a"]);
    expect(queueBefore).toEqual(["a"]);
  });

  it("detects history only when an attempt follows the current position", () => {
    const session = new StudySessionState();
    session.queueIndex = 1;
    session.sessionAttempts.set(0, { id: "a", grade: Rating.Good });
    session.sessionAttempts.set(1, { id: "b", grade: Rating.Good });
    expect(session.reviewingHistory()).toBe(false);

    session.sessionAttempts.set(2, { id: "c", grade: Rating.Again });
    expect(session.reviewingHistory()).toBe(true);
  });

  it("shows answers by attempt position in recall mode and at all positions in browse mode", () => {
    const session = new StudySessionState();
    session.queue = ["a", "a"];
    session.sessionAttempts.set(0, { id: "a", grade: Rating.Again });
    expect(session.answerVisibleAt(0)).toBe(true);
    expect(session.answerVisibleAt(1)).toBe(false);

    session.sessionMode = "browse";
    expect(session.answerVisibleAt(1)).toBe(true);
  });
});
