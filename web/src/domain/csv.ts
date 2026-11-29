import Papa from "papaparse";
import {
  itemSchema,
  maxQuizItems,
  maxQuizTags,
  newUuid,
  optionIds,
  quizTagSchema,
  quizTitleSchema,
  uuidV4Schema,
} from "./quiz";
import type { Item, OptionId, Quiz } from "./quiz";

const optionColumns = ["option_a", "option_b", "option_c", "option_d", "option_e", "option_f"] as const;
const columns = [
  "id", "type", "question", ...optionColumns, "correct", "back", "explanation", "image_url", "tags", "match",
] as const;
const knownColumns = new Set<string>(columns);
type Column = typeof columns[number];

export const maxQuizCsvBytes = 10_000_000;
const fileSizeError = "CSV exceeds the 10 MB limit";

export type CsvIssue = {
  row?: number;
  field?: string;
  message: string;
};

export type CsvImportResult = {
  title: string;
  tags: string[];
  itemCount: number;
  errors: CsvIssue[];
  warnings: CsvIssue[];
  quiz?: Quiz;
};

function exceedsCsvLimit(input: string): boolean {
  return input.length > maxQuizCsvBytes || new TextEncoder().encode(input).length > maxQuizCsvBytes;
}

export function parseQuizCsv(input: string, title: string, now = new Date()): CsvImportResult {
  const result: CsvImportResult = { title, tags: [], itemCount: 0, errors: [], warnings: [] };
  if (exceedsCsvLimit(input)) {
    result.errors.push({ message: fileSizeError });
    return result;
  }

  const checkedTitle = quizTitleSchema.safeParse(title);
  if (!checkedTitle.success) {
    result.errors.push({ field: "title", message: checkedTitle.error.issues[0].message });
  }

  const items: Item[] = [];
  const headers = new Map<string, number>();
  const ids = new Map<string, number>();
  const questions = new Map<string, number>();
  const tags = new Set<string>();
  let width = 0;
  let row = 0;
  Papa.parse<string[]>(input, {
    delimiter: ",",
    fastMode: false,
    step(record, parser) {
      row++;
      const cells = record.data;
      for (const error of record.errors) result.errors.push({ row, message: error.message });

      if (row === 1) {
        width = cells.length;
        cells.slice(0, columns.length + 1).forEach((header, index) => {
          if (!knownColumns.has(header)) {
            result.errors.push({ row, field: header, message: header ? "Unknown column" : "Column name is empty" });
          } else if (headers.has(header)) {
            result.errors.push({ row, field: header, message: "Duplicate column" });
          } else {
            headers.set(header, index);
          }
        });
        for (const field of ["type", "question"]) {
          if (!headers.has(field)) result.errors.push({ row, field, message: "Required column is missing" });
        }
        if (width > columns.length) {
          result.errors.push({ row, message: `CSV supports at most ${columns.length} columns` });
          parser.abort();
        }
        return;
      }

      if (cells.length === 1 && cells[0] === "" && record.errors.length === 0) return;
      result.itemCount++;
      if (result.itemCount > maxQuizItems) {
        result.errors.push({ row, message: "CSV may contain at most 5000 item rows" });
        parser.abort();
        return;
      }
      if (cells.length !== width) {
        result.errors.push({ row, message: `Expected ${width} columns, found ${cells.length}` });
        return;
      }
      if (record.errors.length > 0) return;

      const cell = (field: Column) => cells[headers.get(field) ?? -1] ?? "";
      const error = (field: string, message: string) => result.errors.push({ row, field, message });
      const sourceId = cell("id").trim();
      const canonicalId = uuidV4Schema.safeParse(sourceId);
      if (sourceId) {
        if (sourceId.length > 256 || [...sourceId].length > 128) error("id", "Use at most 128 characters for an ID");
        const idKey = canonicalId.success ? sourceId.toLowerCase() : sourceId;
        const previous = ids.get(idKey);
        if (previous !== undefined) error("id", `ID already used in row ${previous}`);
        else ids.set(idKey, row);
      }

      const question = cell("question");
      if (question.trim()) {
        const previous = questions.get(question);
        if (previous !== undefined) result.warnings.push({ row, field: "question", message: `Question matches row ${previous}` });
        else questions.set(question, row);
      }

      const tagCell = cell("tags").trim();
      if (tagCell) {
        const rowTags = tagCell.split("|", maxQuizTags + 1);
        if (rowTags.length > maxQuizTags) error("tags", "Use at most 20 tags per row");
        const before = tags.size;
        for (const raw of rowTags) {
          const tag = quizTagSchema.safeParse(raw.trim());
          if (tag.success) tags.add(tag.data);
          else error("tags", tag.error.issues[0].message);
        }
        if (tags.size > maxQuizTags && tags.size !== before) error("tags", "Use at most 20 quiz tags across all rows");
      }

      const type = cell("type").trim();
      const base = {
        type,
        id: canonicalId.success ? canonicalId.data : newUuid(),
        question,
        ...(cell("explanation") && { explanation: cell("explanation") }),
        ...(cell("image_url") && { imageUrl: cell("image_url") }),
      };
      const sourceOptionColumns: Column[] = [];
      const correct = cell("correct").trim();
      let missingCorrectOption = false;
      let item: unknown = base;
      switch (type) {
        case "single":
        case "multi": {
          const sourceIds = new Map<string, OptionId>();
          const options = optionColumns.flatMap((column, index) => {
            const text = cell(column);
            if (!text.trim()) return [];
            const id = optionIds[sourceOptionColumns.length];
            sourceOptionColumns.push(column);
            sourceIds.set(optionIds[index], id);
            return [{ id, text }];
          });
          const letters = type === "single" ? [correct] : correct.split(",").map((letter) => letter.trim());
          missingCorrectOption = letters.some((letter) => !sourceIds.has(letter));
          if (missingCorrectOption) error("correct", "Use letters for existing option columns");
          item = { ...base, options, correct: letters.map((letter) => sourceIds.get(letter)) };
          break;
        }
        case "truefalse":
          item = { ...base, answer: correct === "true" ? true : correct === "false" ? false : undefined };
          break;
        case "fill":
          item = { ...base, accepted: cell("correct").split("|"), match: cell("match").trim() || "exact" };
          break;
        case "flashcard":
          if (correct) error("correct", "Leave correct empty for a flashcard");
          item = { ...base, back: cell("back") };
          break;
      }

      const validated = itemSchema.safeParse(item);
      if (validated.success) {
        items.push(validated.data);
      } else {
        for (const issue of validated.error.issues) {
          const [path, index] = issue.path;
          const field = path === "options" ? sourceOptionColumns[Number(index)] ?? "option_a"
            : path === "answer" || path === "accepted" ? "correct"
            : path === "imageUrl" ? "image_url"
            : String(path);
          if (field === "correct" && missingCorrectOption) continue;
          error(field, issue.message);
        }
      }
    },
  });

  result.tags = [...tags];
  if (row === 0) result.errors.push({ row: 1, message: "CSV header is required" });
  if (row > 0 && result.itemCount === 0) result.errors.push({ message: "CSV must contain at least one item" });
  if (result.errors.length === 0) {
    const timestamp = now.toISOString();
    result.quiz = { schemaVersion: 1, id: newUuid(), title, tags: [...result.tags], items, createdAt: timestamp, updatedAt: timestamp };
  }
  return result;
}

export function exportQuizCsv(quiz: Quiz): string {
  if (quiz.tags.some((tag) => tag.includes("|"))) {
    throw new Error("CSV tags cannot contain a pipe character");
  }
  const data = quiz.items.map((item, index) => {
    const row: Partial<Record<Column, string>> = {
      id: item.id,
      type: item.type,
      question: item.question,
      explanation: item.explanation,
      image_url: item.imageUrl,
      tags: index === 0 ? quiz.tags.join("|") : "",
    };
    switch (item.type) {
      case "single":
      case "multi":
        row.correct = item.correct.join(",");
        item.options.forEach((option, index) => { row[optionColumns[index]] = option.text; });
        break;
      case "truefalse":
        row.correct = String(item.answer);
        break;
      case "fill":
        if (item.accepted.some((answer) => answer.includes("|"))) {
          throw new Error(`CSV accepted answers cannot contain a pipe character (item ${index + 1})`);
        }
        row.correct = item.accepted.join("|");
        row.match = item.match;
        break;
      case "flashcard":
        row.back = item.back;
        break;
    }
    return columns.map((column) => row[column] ?? "");
  });
  const csv = Papa.unparse({ fields: [...columns], data });
  if (exceedsCsvLimit(csv)) throw new Error(fileSizeError);
  return csv;
}
