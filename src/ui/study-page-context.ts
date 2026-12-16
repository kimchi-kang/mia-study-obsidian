import type { App, Component } from "obsidian";
import type MiaStudyPlugin from "../main";
import type { MiaRoute, MiaSessionMode } from "../core/navigation";
import type { ReviewFilter } from "../core/question-query";
import type { InterviewEntry } from "./interview-setup-modal";

/**
 * What the read-only pages (dashboard, progress, questions,
 * keywords) need from the study view. Every member reads the view's current
 * state when used, so a page never holds a stale component or render list.
 */
export interface StudyPageContext {
  readonly app: App;
  readonly plugin: MiaStudyPlugin;
  readonly doc: Document;
  /** Owner of this render's Markdown resources. */
  readonly component: Component;
  /** Markdown renders the view waits for before restoring the reading position. */
  readonly renders: Promise<void>[];
  startReview(questionIds?: string[], mode?: MiaSessionMode): void;
  startFocusedReview(questionIds: string[]): void;
  openInterview(entry: InterviewEntry): void;
  resumeStudy(): Promise<void>;
  /** 그 과목(null이면 여러 과목) 칸에 저장된 위치부터 암기를 이어 본다. */
  resumeMemorization(subject: string | null): Promise<void>;
  navigate(route: MiaRoute): void;
  showDashboard(): void;
  showQuestions(review: ReviewFilter, subject?: string): void;
  /** key가 있으면 그 키워드 묶음에 연결된 문제만, 없으면 이름이 들어간 문제를 보여 준다. */
  showKeywordQuestions(keyword: string, key?: string): void;
  openStudySettings(): void;
  /** Pull review records and the resume point that other devices synced into this vault. */
  refreshRecords(): Promise<void>;
}
