import type { TFile } from "obsidian";
import type { ManagedQuestionDraft } from "../core/managed-question";
import type { QuestionRecord } from "../core/models";
import { rebaseMarkdownLinks } from "../core/markdown-links";

export interface ManagedQuestionEditorSaverDeps {
  update(question: QuestionRecord, draft: ManagedQuestionDraft, onPersisted: (question: QuestionRecord) => void): Promise<void>;
  create(draft: ManagedQuestionDraft, onPersisted: (question: QuestionRecord) => void): Promise<void>;
  /** 이 문제가 자동 생성 과목 노트에 들어가 있는지 */
  containsQuestion(question: QuestionRecord): boolean;
  /** 보관함 경로의 파일. 파일이 아니거나 없으면 null */
  getFile(path: string): TFile | null;
  refreshFile(file: TFile): Promise<void>;
  /** 과목 폴더의 모든 문제로 과목 노트를 다시 쓴다 */
  syncSubjectNote(subject: string): Promise<void>;
}

export interface ManagedQuestionEditorSaver {
  /** 현재 편집 기준 문제 (새 문제는 저장 전 null) */
  readonly question: QuestionRecord | null;
  /** 편집 창이 처음 열릴 때의 문제 파일 경로. 새 문제는 첫 저장 뒤 정해진다 */
  readonly editorPath: string | undefined;
  save(draft: ManagedQuestionDraft): Promise<void>;
}

export function createManagedQuestionEditorSaver(
  initial: QuestionRecord | null, deps: ManagedQuestionEditorSaverDeps,
): ManagedQuestionEditorSaver {
  let question = initial;
  let editorPath = initial?.filePath;
  const pendingSubjectNotes = new Map<string, string>();
  const persisted = (savedQuestion: QuestionRecord) => {
    question = savedQuestion;
    editorPath ??= savedQuestion.filePath;
  };

  return {
    get question() { return question; },
    get editorPath() { return editorPath; },
    async save(draft) {
      // 이동이 먼저 반영돼도 열린 편집 창의 상대 링크는 처음 경로를 기준으로 한다.
      const input = question && editorPath && editorPath !== question.filePath ? {
        ...draft,
        questionMarkdown: rebaseMarkdownLinks(draft.questionMarkdown, editorPath, question.filePath),
        answerMarkdown: rebaseMarkdownLinks(draft.answerMarkdown, editorPath, question.filePath),
      } : draft;
      // 들어오는 링크를 해석하기 전에 이동 전 파일의 인덱스를 갱신한다.
      for (const path of pendingSubjectNotes.values()) {
        const file = deps.getFile(path);
        if (file === null) throw new Error("이동 전 문제 파일을 찾지 못했습니다. 갱신을 다시 시도하세요.");
        await deps.refreshFile(file);
      }
      const previousQuestion = question;
      try {
        if (question) await deps.update(question, input, persisted);
        else await deps.create(input, persisted);
      } catch (error) {
        if (previousQuestion && question?.subject !== previousQuestion.subject && deps.containsQuestion(previousQuestion)) {
          pendingSubjectNotes.set(previousQuestion.subject, previousQuestion.filePath);
        }
        throw error;
      }
      for (const subject of pendingSubjectNotes.keys()) {
        await deps.syncSubjectNote(subject);
        pendingSubjectNotes.delete(subject);
      }
    },
  };
}
