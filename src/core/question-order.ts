import { fencedCodeLines } from "./markdown-structure";
import type { QuestionRecord } from "./models";
import { splitAnswerLabel, splitQuestionLabel, visibleAnswer, visibleQuestion } from "./question-label";
import { parseQuestionFile } from "./question-parser";
import { questionNumber } from "./question-query";

export const ORDER_CHANGED_ERROR = "그 사이 문제은행의 문제나 번호가 바뀌었습니다. 창을 닫고 다시 열어 주세요.";

/** 순서를 옮길 때 함께 움직이는 묶음. Q12를 옮기면 Q12-1, Q12-2가 따라간다. */
export interface QuestionOrderUnit {
  /** 번호순(같으면 파일순). 첫 문제가 묶음을 대표한다. */
  records: QuestionRecord[];
}

/** 번호의 한 자리만 바꾼다. 예: from [12, 1], depth 0, value 13이면 Q12-1 → Q13-1 */
interface NumberChange {
  from: readonly number[];
  depth: number;
  value: number;
}

const compareNumbers = (left: readonly number[], right: readonly number[]): number => {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
};

/**
 * 같은 파일에서 `target`과 자리를 바꿀 수 있는 묶음을 지금 순서대로 돌려준다.
 * 번호 카드는 같은 윗번호 안(Q12는 Q12끼리, Q12-1은 Q12의 꼬리끼리), 번호 없는 카드는 번호 없는 카드끼리다.
 */
export function questionOrderUnits(records: readonly QuestionRecord[], target: QuestionRecord): { units: QuestionOrderUnit[]; index: number } {
  const number = questionNumber(target.heading);
  const depth = number ? number.length - 1 : 0;
  const groups = new Map<number, Array<{ record: QuestionRecord; number: number[] }>>();
  records.forEach((record, position) => {
    const own = questionNumber(record.heading);
    if (!number || !own) {
      if (!number && !own) groups.set(position, [{ record, number: [] }]);
      return;
    }
    if (own.length <= depth || number.slice(0, depth).some((value, index) => own[index] !== value)) return;
    const group = groups.get(own[depth]!) ?? [];
    group.push({ record, number: own });
    groups.set(own[depth]!, group);
  });
  const units = [...groups].sort(([left], [right]) => left - right)
    .map(([, group]) => ({ records: group.sort((left, right) => compareNumbers(left.number, right.number)).map(({ record }) => record) }));
  return { units, index: units.findIndex((unit) => unit.records.includes(target)) };
}

/** 창을 연 뒤 문제 목록이나 번호가 바뀌었는지 확인하는 값 */
export function questionOrderSignature(records: readonly QuestionRecord[]): string {
  return JSON.stringify(records.map(({ id, heading }) => [id, heading]));
}

export function movedOrder<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** 새 순서의 각 자리에 지금 쓰는 번호를 앞에서부터 다시 나눠 준다. 비어 있던 번호는 비운 채로 둔다. */
export function plannedNumbers(units: readonly QuestionOrderUnit[], from: number, to: number): Map<QuestionRecord, NumberChange> {
  const changes = new Map<QuestionRecord, NumberChange>();
  const lead = questionNumber(units[from]!.records[0]!.heading);
  if (!lead) return changes;
  // 묶음 대표가 꼬리뿐일 수 있어(Q3 없이 Q3-1만) 자리 깊이는 묶음끼리 처음 달라지는 자리로 정한다.
  const numbers = units.map((unit) => questionNumber(unit.records[0]!.heading)!);
  let depth = 0;
  while (numbers.length > 1 && numbers.every((number) => number[depth] === lead[depth])) depth += 1;
  const slots = numbers.map((number) => number[depth]!);
  movedOrder(units, from, to).forEach((unit, position) => {
    for (const record of unit.records) {
      const number = questionNumber(record.heading)!;
      if (number[depth] !== slots[position]) changes.set(record, { from: number, depth, value: slots[position]! });
    }
  });
  return changes;
}

export function changedNumber(change: NumberChange): string {
  return change.from.map((value, index) => index === change.depth ? change.value : value).join("-");
}

/** `head` 뒤에 오는 번호가 바뀌기 전 번호와 같을 때만, 구분 기호 모양은 두고 해당 자리만 바꾼다. */
function renumber(text: string, head: RegExp, change: NumberChange): string {
  const start = head.exec(text)?.[0].length;
  if (start === undefined) return text;
  const written = /^\d+(?:[-.]\d+)*/u.exec(text.slice(start))?.[0];
  if (written === undefined) return text;
  const parts = written.split(/([-.])/u);
  if (compareNumbers(parts.filter((_, index) => index % 2 === 0).map(Number), change.from) !== 0) return text;
  parts[change.depth * 2] = String(change.value);
  return text.slice(0, start) + parts.join("") + text.slice(start + written.length);
}
const QUESTION_HEAD = /^[^\p{L}\p{N}]*Q\s*/iu;
const ANSWER_HEAD = /^[^\p{L}\p{N}]*A\s*/iu;

function renumberLines(lines: string[], record: QuestionRecord, change: NumberChange): void {
  const { headingLine, questionStartLine, questionEndLine, answerHeadingLine, answerEndLine } = record.location;
  const edit = (index: number, head: RegExp) => { lines[index] = renumber(lines[index]!, head, change); };
  edit(headingLine, QUESTION_HEAD);
  let prompt = questionStartLine + 1;
  while (prompt < questionEndLine && !lines[prompt]!.replace(/^>\s?/u, "").trim()) prompt += 1;
  if (prompt < questionEndLine && lines[prompt]!.startsWith(">")) edit(prompt, QUESTION_HEAD);
  const label = (splitQuestionLabel(record.questionMarkdown) ?? splitQuestionLabel(record.heading))?.number;
  if (answerHeadingLine === null || !splitAnswerLabel(record.answerMarkdown, label)) return;
  let answer = answerHeadingLine + 1;
  while (answer < answerEndLine && !lines[answer]!.trim()) answer += 1;
  if (answer < answerEndLine) edit(answer, ANSWER_HEAD);
}

/** 이어보기 링크 글자(`[[문제은행#^ID|Q12. 제목]]`)의 번호를 새 번호로 맞춘다. 코드 블록 안은 건드리지 않는다. */
export function renumberLinkLabels(content: string, changes: ReadonlyMap<string, NumberChange>): string {
  if (!changes.size) return content;
  const lines = content.split("\n");
  const fenced = fencedCodeLines(lines);
  return lines.map((line, index) => fenced[index] ? line
    : line.replace(/(#\^(mia-q-[A-Za-z0-9-]+)\|)([^\]]*)/gu, (whole, target: string, id: string, label: string) => {
      const change = changes.get(id);
      return change ? target + renumber(label, QUESTION_HEAD, change) : whole;
    })).join("\n");
}

/** 묶음 대표와 파일에서 바로 붙어 있는 같은 묶음 문제들의 줄 범위. 떨어져 있는 꼬리는 자리를 옮기지 않는다. */
function unitRange(records: readonly QuestionRecord[], unit: QuestionOrderUnit): { start: number; end: number } {
  const members = new Set(unit.records);
  const joined = (left: QuestionRecord | undefined, right: QuestionRecord | undefined): boolean =>
    !!left && !!right && members.has(left) && members.has(right) && left.location.answerEndLine === right.location.headingLine;
  let first = records.indexOf(unit.records[0]!);
  let last = first;
  while (joined(records[first - 1], records[first])) first -= 1;
  while (joined(records[last], records[last + 1])) last += 1;
  return { start: records[first]!.location.headingLine, end: records[last]!.location.answerEndLine };
}

const recordText = ({ id, heading, questionMarkdown, answerMarkdown, followUpIds }: QuestionRecord): string =>
  JSON.stringify([id, heading, questionMarkdown, answerMarkdown, followUpIds]);

/**
 * 문제 묶음을 `toIndex` 자리로 옮긴 새 파일 내용. 번호와 파일 안 위치만 바꾸고 나머지 글·복습 ID는 그대로 둔다.
 * 옮긴 뒤 다시 읽어 모든 문제가 그대로인지 확인하고, 하나라도 다르면 저장하지 않도록 오류를 낸다.
 */
export function moveQuestion(
  content: string, question: QuestionRecord & { id: string }, toIndex: number, signature: string,
): { content: string; changes: Map<string, NumberChange> } {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const source = content.replaceAll("\r\n", "\n");
  const read = (text: string) => parseQuestionFile(question.filePath, text).questions;
  const records = read(source);
  const targets = records.filter(({ id }) => id === question.id);
  if (targets.length !== 1 || questionOrderSignature(records) !== signature) throw new Error(ORDER_CHANGED_ERROR);
  const { units, index } = questionOrderUnits(records, targets[0]!);
  if (!units[toIndex]) throw new Error(ORDER_CHANGED_ERROR);
  if (toIndex === index) return { content, changes: new Map() };

  const planned = plannedNumbers(units, index, toIndex);
  const lines = source.split("\n");
  for (const [record, change] of planned) renumberLines(lines, record, change);
  const renumbered = read(lines.join("\n"));
  const numbersMatch = renumbered.length === records.length && records.every((record, position) => {
    const next = renumbered[position]!;
    const change = planned.get(record);
    if (next.id !== record.id || visibleQuestion(next) !== visibleQuestion(record) || visibleAnswer(next) !== visibleAnswer(record)) return false;
    if (!change) return next.heading === record.heading;
    const inBody = questionNumber(next.questionMarkdown);
    return questionNumber(next.heading)?.join("-") === changedNumber(change)
      && (!splitQuestionLabel(record.questionMarkdown) || inBody?.join("-") === changedNumber(change));
  });
  if (!numbersMatch) throw new Error("문제 번호를 안전하게 바꾸지 못해 옮기지 않았습니다. 원문의 번호 표기를 확인해 주세요.");

  // 줄 수는 그대로라 처음 읽은 줄 위치를 계속 쓴다.
  const moving = unitRange(records, units[index]!);
  const anchor = unitRange(records, units[toIndex]!);
  const at = toIndex < index ? anchor.start : anchor.end;
  const block = lines.slice(moving.start, moving.end);
  while (block.length && !block.at(-1)!.trim()) block.pop();
  const insertion = [...(at > 0 && lines[at - 1]!.trim() ? [""] : []), ...block, ""];
  const cut = () => lines.splice(moving.start, moving.end - moving.start);
  const insert = () => lines.splice(at, 0, ...insertion);
  // 뒤쪽부터 고쳐야 앞쪽 줄 위치가 밀리지 않는다.
  if (at <= moving.start) { cut(); insert(); } else { insert(); cut(); }

  const inMoving = (record: QuestionRecord) => record.location.headingLine >= moving.start && record.location.headingLine < moving.end;
  const moved = renumbered.filter(inMoving);
  const others = renumbered.filter((record) => !inMoving(record));
  const position = others.findIndex((record) => record.location.headingLine >= at);
  others.splice(position < 0 ? others.length : position, 0, ...moved);
  const result = lines.join("\n");
  const after = read(result);
  if (after.length !== others.length || after.some((record, order) => recordText(record) !== recordText(others[order]!))) {
    throw new Error("옮기면 다른 문제의 범위와 겹쳐 옮기지 않았습니다. 원문에서 문제 제목 수준(###)을 맞춘 뒤 다시 시도하세요.");
  }
  const changes = new Map([...planned].flatMap(([record, change]) => record.id ? [[record.id, change] as const] : []));
  return { content: renumberLinkLabels(result, changes).replaceAll("\n", newline), changes };
}
