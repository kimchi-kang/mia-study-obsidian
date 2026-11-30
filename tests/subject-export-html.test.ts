import { describe, expect, it, vi } from "vitest";
import { renderManagedQuestion } from "../src/core/managed-question";
import { parseQuestionFile } from "../src/core/question-parser";
import { exportSubjectHtml } from "../src/core/subject-export-html";

function question(file: string, answer: string) {
  return parseQuestionFile(file, renderManagedQuestion({
    questionMarkdown: "예제 질문", answerMarkdown: answer, questionType: "정의형", coreKeywords: [], subKeywords: [],
  }, "mia-q-example"), { subject: "지리학" }).questions;
}

describe("subject print HTML", () => {
  it("uses note order and preserves wiki labels, Markdown formatting and literal formulas", async () => {
    const formulas = ["$x_1$", "$$x_2$$", String.raw`\(x_3\)`, String.raw`\[x_4\]`];
    const answer = ["[[지도|지도 보기]]와 [**강조**](https://example.invalid)", ...formulas,
      "| 지형 | 분류 |\n| --- | --- |\n| 하구 | 하천 |", "- 첫째\n- 둘째", "```text\n^mia-q-keep\n```", "^mia-q-hide"].join("\n\n");
    const result = await exportSubjectHtml("지리학", [
      ...question("지리학/10.md", answer), ...question("지리학/2.md", "앞선 노트의 답변"),
    ]);
    expect(result.count).toBe(2);
    expect(result.html.indexOf("앞선 노트의 답변")).toBeLessThan(result.html.indexOf("지도 보기"));
    for (const fragment of [...formulas, "<strong>강조</strong>", "<table>", "<ul>", "<pre>", "^mia-q-keep"]) {
      expect(result.html).toContain(fragment);
    }
    expect(result.html).not.toMatch(/<a\b|href=|\^mia-q-hide|\[\[지도/u);
    expect(result.warnings).toEqual(["수식은 PDF 수식으로 변환하지 않고 원문 LaTeX 표기로 저장했습니다."]);
  });

  it("embeds original vault image paths and skips remote resources and unreadable images", async () => {
    const bytes = new Uint8Array(24_580).fill(42);
    const readImage = vi.fn(async (target: string) => {
      if (target === "손상.png") throw new Error("읽을 수 없는 파일");
      return { type: "jpg" as const, data: bytes.buffer, width: 1, height: 1 };
    });
    const result = await exportSubjectHtml("지리학", question("지리학/예제.md", [
      '![<그림>](<예제 지도.jpg>)', "![[손상.png|손상된 그림]]", "![원격](https://example.invalid/x.png)",
      "![[%2F%2Fexample.invalid/x.png|원격 위키 이미지]]",
    ].join("\n\n")), readImage);
    expect(readImage.mock.calls).toEqual([["예제 지도.jpg", "지리학/예제.md"], ["손상.png", "지리학/예제.md"]]);
    expect(result.html).toContain(`src="data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}" alt="&lt;그림&gt;"`);
    expect(result.html).toContain("[이미지: 손상된 그림]");
    expect(result.html).toContain("[이미지: 원격 위키 이미지]");
    expect(result.warnings).toEqual(["첨부 이미지를 넣지 못했습니다: 손상.png", "첨부 이미지를 넣지 못했습니다: https://example.invalid/x.png",
      "첨부 이미지를 넣지 못했습니다: %2F%2Fexample.invalid/x.png"]);
  });

  it("escapes presentation text and keeps the supplied question order", async () => {
    const questions = [...question("지리학/2.md", "둘째 답변"), ...question("지리학/1.md", "첫째 답변")];
    const { html } = await exportSubjectHtml("지리학 <시험>", questions, undefined, {
      titleSuffix: " & 인쇄", summary: "<요약>", statusLines: ["<상태>", "학습 전"],
    });
    expect(html).toContain("<title>지리학 &lt;시험&gt; 질문 답변 정리 &amp; 인쇄</title>");
    expect(html).toContain("&lt;요약&gt;");
    expect(html.indexOf("&lt;상태&gt;")).toBeLessThan(html.indexOf("둘째 답변"));
    expect(html.indexOf("둘째 답변")).toBeLessThan(html.indexOf("첫째 답변"));
    await expect(exportSubjectHtml("지리학", [])).rejects.toThrow("출력할 질문이 없습니다.");
  });
});
