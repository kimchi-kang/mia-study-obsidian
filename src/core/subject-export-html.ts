import type { Token } from "markdown-it";
import { compareExportNoteOrder } from "./export-priority";
import type { QuestionRecord } from "./models";
import { cleanExportMarkdown, parser, type ExportImageReader, type SubjectExportPresentation } from "./subject-export";

export interface SubjectExportHtmlResult { html: string; count: number; warnings: string[] }

const printStyles = `
@page { size: A4; margin: 18mm 16mm; }
body { margin: 0; background: #fff; color: #000; font: 10.5pt/1.5 "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6, .answer-label { break-after: avoid; }
h1 { font-size: 18pt; }
.question-title { font-size: 13pt; margin: 1.2em 0 .35em; }
.export-note { color: #444; margin: .35em 0; break-after: avoid; }
.answer-label { font-weight: bold; }
.math, pre { white-space: pre-wrap; }
table { border-collapse: collapse; margin: .75em 0; }
th, td { border: .5pt solid #888; padding: .25em .6em; }
th { background: #eee; -webkit-print-color-adjust: exact; }
tr, img, pre { break-inside: avoid; }
img { max-width: 100%; max-height: 240mm; width: auto; height: auto; object-fit: contain; }
`;

const externalTarget = /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/iu;

/** 내보내기에서 읽지 않을 외부 이미지 링크(URL 스킴, //·\\ 네트워크 경로)인지. 퍼센트 인코딩과 앞뒤 공백도 따진다. */
export function isExternalExportImage(target: string): boolean {
  if (externalTarget.test(target.trim())) return true;
  try { return externalTarget.test(decodeURIComponent(target).trim()); }
  catch (error) { if (error instanceof URIError) return false; throw error; }
}

function encodeImage(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  // 세 바이트 단위로 나누어 중간 패딩과 함수 인자 개수 제한을 피한다.
  const chunkSize = 24_576;
  let encoded = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return encoded;
}

export async function exportSubjectHtml(
  subject: string, questions: readonly QuestionRecord[], readImage?: ExportImageReader,
  presentation?: SubjectExportPresentation,
): Promise<SubjectExportHtmlResult> {
  const selected = presentation ? questions : questions.filter((question) => question.subject === subject).sort(compareExportNoteOrder);
  if (!selected.length) throw new Error("출력할 질문이 없습니다.");

  const md = parser();
  const escape = md.utils.escapeHtml;
  const warnings = new Set<string>();
  const images = new WeakMap<Token, string>();
  // 링크는 렌더러에서 없애고, 이미지 경로는 보관함에서 찾을 때만 사용한다.
  md.normalizeLink = (target) => target;
  md.validateLink = () => true;
  md.renderer.rules.link_open = md.renderer.rules.link_close = () => "";
  md.renderer.rules.mia_math = (tokens, index) => {
    warnings.add("수식은 PDF 수식으로 변환하지 않고 원문 LaTeX 표기로 저장했습니다.");
    return `<span class="math">${escape(tokens[index]!.content)}</span>`;
  };
  md.renderer.rules.image = (tokens, index) => images.get(tokens[index]!) ?? "";

  const renderMarkdown = async (markdown: string, sourcePath: string) => {
    const env = {};
    const tokens = md.parse(cleanExportMarkdown(markdown), env);
    for (const block of tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== "image") continue;
        const target = String(token.attrGet("src") ?? "");
        const label = token.children ? md.renderer.renderInlineAsText(token.children, md.options, env) : token.content;
        const image = !isExternalExportImage(target) && await readImage?.(target, sourcePath).catch(() => null);
        if (image) {
          const type = image.type === "jpg" ? "jpeg" : image.type;
          images.set(token, `<img src="data:image/${type};base64,${encodeImage(image.data)}" alt="${escape(label)}">`);
        } else {
          warnings.add(`첨부 이미지를 넣지 못했습니다: ${target}`);
          images.set(token, `[이미지: ${escape(label || target)}]`);
        }
      }
    }
    return md.renderer.render(tokens, md.options, env);
  };

  const title = escape(`${subject} 질문 답변 정리${presentation?.titleSuffix ?? ""}`);
  const note = (value: string) => `<p class="export-note">${escape(value)}</p>`;
  const body = [`<h1>${title}</h1>`];
  if (presentation) body.push(note(presentation.summary));
  for (const [index, question] of selected.entries()) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    body.push(`<section><h2 class="question-title">질문 ${index + 1}</h2>`);
    const status = presentation?.statusLines[index];
    if (status) body.push(note(status));
    body.push(await renderMarkdown(question.questionMarkdown, question.filePath));
    body.push('<p class="answer-label">답변</p>');
    body.push(await renderMarkdown(question.answerMarkdown, question.filePath), "</section>");
  }
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title><style>${printStyles}</style></head><body>${body.join("\n")}</body></html>`;
  return { html, count: selected.length, warnings: [...warnings] };
}
