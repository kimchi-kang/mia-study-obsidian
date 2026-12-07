import type { TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import type { ManagedQuestionDraft } from "../src/core/managed-question";
import type { QuestionRecord } from "../src/core/models";
import {
  createManagedQuestionEditorSaver,
  type ManagedQuestionEditorSaverDeps,
} from "../src/services/managed-question-editor-saver";

function question(subject: string): QuestionRecord {
  return {
    id: "mia-q-1", filePath: `MIA/${subject}/문제은행.md`, heading: "등고선", headingLevel: 3,
    questionMarkdown: "등고선은 무엇인가요?", answerMarkdown: "높이가 같은 지점을 이은 선입니다.",
    subject, deck: subject, questionType: "정의형", coreKeywords: [], subKeywords: [], followUpIds: [],
    location: {
      headingLine: 0, questionStartLine: 2, questionEndLine: 4, answerHeadingLine: 5, answerEndLine: 7,
      metadataStartLine: null, metadataEndLine: null, anchorLine: 4,
    },
  };
}

function draft(subject: string): ManagedQuestionDraft {
  return {
    subject, questionMarkdown: "[그림](assets/map.png)", answerMarkdown: "[표](tables/map.md)",
    questionType: "정의형", coreKeywords: [], subKeywords: [], keywordMeanings: [],
  };
}

function dependencies(source: QuestionRecord) {
  const file = { path: source.filePath } as TFile;
  return {
    file,
    deps: {
      create: vi.fn<ManagedQuestionEditorSaverDeps["create"]>().mockResolvedValue(undefined),
      update: vi.fn<ManagedQuestionEditorSaverDeps["update"]>().mockResolvedValue(undefined),
      containsQuestion: vi.fn<ManagedQuestionEditorSaverDeps["containsQuestion"]>().mockReturnValue(true),
      getFile: vi.fn<ManagedQuestionEditorSaverDeps["getFile"]>().mockReturnValue(file),
      refreshFile: vi.fn<ManagedQuestionEditorSaverDeps["refreshFile"]>().mockResolvedValue(undefined),
      syncSubjectNote: vi.fn<ManagedQuestionEditorSaverDeps["syncSubjectNote"]>().mockResolvedValue(undefined),
    },
  };
}

function committedMove() {
  const source = question("지리학");
  const moved = question("통계이론");
  const input = draft(moved.subject);
  const error = new Error("과목 노트 갱신 실패");
  const { deps, file } = dependencies(source);
  deps.update.mockImplementationOnce(async (_question, _draft, persist) => {
    persist(moved);
    throw error;
  });
  const saver = createManagedQuestionEditorSaver(source, deps);
  return { deps, file, source, moved, input, error, saver };
}

describe("문제 편집 저장기", () => {
  it("문제를 생성한 뒤 저장된 문제를 갱신한다", async () => {
    const saved = question("지리학");
    const input = draft(saved.subject);
    const { deps } = dependencies(saved);
    deps.create.mockImplementationOnce(async (_draft, persist) => persist(saved));
    const saver = createManagedQuestionEditorSaver(null, deps);

    expect(saver.question).toBeNull();
    expect(saver.editorPath).toBeUndefined();
    await saver.save(input);
    expect(deps.create.mock.calls[0]?.[0]).toBe(input);
    expect(deps.update).not.toHaveBeenCalled();
    expect(saver.question).toBe(saved);
    expect(saver.editorPath).toBe(saved.filePath);

    const edited = { ...input, answerMarkdown: "수정한 정답" };
    await saver.save(edited);
    expect(deps.update).toHaveBeenCalledExactlyOnceWith(saved, edited, expect.any(Function));
    expect(deps.update.mock.calls[0]?.[1]).toBe(edited);
    expect(deps.create).toHaveBeenCalledTimes(1);
  });

  it("이동 후 실패하면 재시도에서 옛 파일을 갱신하고 링크를 바꿔 저장한 뒤 옛 과목 노트를 동기화한다", async () => {
    const { deps, file, source, moved, input, error, saver } = committedMove();

    await expect(saver.save(input)).rejects.toBe(error);
    expect(saver.question).toBe(moved);
    expect(saver.editorPath).toBe(source.filePath);
    expect(deps.containsQuestion).toHaveBeenCalledExactlyOnceWith(source);
    await saver.save(input);
    expect(deps.getFile).toHaveBeenCalledExactlyOnceWith(source.filePath);
    expect(deps.refreshFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(deps.update).toHaveBeenNthCalledWith(2, moved, {
      ...input,
      questionMarkdown: `[그림](../${encodeURIComponent(source.subject)}/assets/map.png)`,
      answerMarkdown: `[표](../${encodeURIComponent(source.subject)}/tables/map.md)`,
    }, expect.any(Function));
    expect(deps.refreshFile.mock.invocationCallOrder[0]!).toBeLessThan(deps.update.mock.invocationCallOrder[1]!);
    expect(deps.update.mock.invocationCallOrder[1]!).toBeLessThan(deps.syncSubjectNote.mock.invocationCallOrder[0]!);
    expect(deps.syncSubjectNote).toHaveBeenCalledExactlyOnceWith(source.subject);

    await saver.save(input);
    expect(deps.refreshFile).toHaveBeenCalledTimes(1);
    expect(deps.syncSubjectNote).toHaveBeenCalledTimes(1);
  });

  it("이동 전 파일을 잃으면 문제를 다시 저장하지 않고 정해진 오류를 반환한다", async () => {
    const { deps, input, error, saver } = committedMove();
    deps.getFile.mockReturnValue(null);

    await expect(saver.save(input)).rejects.toBe(error);
    await expect(saver.save(input)).rejects.toThrow("이동 전 문제 파일을 찾지 못했습니다. 갱신을 다시 시도하세요.");
    expect(deps.update).toHaveBeenCalledTimes(1);
    expect(deps.refreshFile).not.toHaveBeenCalled();
    expect(deps.syncSubjectNote).not.toHaveBeenCalled();
  });

  it("같은 과목에서 저장에 실패하면 과목 노트 복구를 예약하지 않는다", async () => {
    const source = question("지리학");
    const input = draft(source.subject);
    const { deps } = dependencies(source);
    const error = new Error("저장 실패");
    deps.update.mockImplementationOnce(async (_question, _draft, persist) => {
      persist({ ...source, answerMarkdown: input.answerMarkdown });
      throw error;
    });
    const saver = createManagedQuestionEditorSaver(source, deps);

    await expect(saver.save(input)).rejects.toBe(error);
    await saver.save(input);
    expect(deps.containsQuestion).not.toHaveBeenCalled();
    expect(deps.getFile).not.toHaveBeenCalled();
    expect(deps.syncSubjectNote).not.toHaveBeenCalled();
  });

  it("옛 과목 노트에 문제가 없으면 복구를 예약하지 않는다", async () => {
    const { deps, input, error, saver } = committedMove();
    deps.containsQuestion.mockReturnValue(false);

    await expect(saver.save(input)).rejects.toBe(error);
    await saver.save(input);
    expect(deps.getFile).not.toHaveBeenCalled();
    expect(deps.syncSubjectNote).not.toHaveBeenCalled();
  });

  it("과목 노트 동기화가 실패하면 다음 저장에서 다시 시도한다", async () => {
    const { deps, source, input, error, saver } = committedMove();
    const syncError = new Error("동기화 실패");
    deps.syncSubjectNote.mockRejectedValueOnce(syncError);

    await expect(saver.save(input)).rejects.toBe(error);
    await expect(saver.save(input)).rejects.toBe(syncError);
    await saver.save(input);
    await saver.save(input);
    expect(deps.getFile).toHaveBeenCalledTimes(2);
    expect(deps.syncSubjectNote.mock.calls).toEqual([[source.subject], [source.subject]]);
  });
});
