import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exportQuizCsv, maxQuizCsvBytes, parseQuizCsv } from "./csv";
import { quizSchema } from "./quiz";

const now = new Date("2026-01-02T03:04:05.000Z");
const itemId = "11111111-2222-4333-8444-555555555555";

describe("quiz CSV", () => {
  it("round-trips a single-choice item through canonical Quiz JSON and a new CSV import", () => {
    const input = [
      "id,type,question,option_a,option_b,correct",
      `${itemId},single,Where is Warsaw?,Poland,France,A`,
    ].join("\n");
    const parsed = parseQuizCsv(input, "Capitals", now);
    expect(parsed.errors).toEqual([]);
    const original = quizSchema.parse(JSON.parse(JSON.stringify(parsed.quiz)));
    expect(original).toMatchObject({
      schemaVersion: 1,
      title: "Capitals",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      items: [{
        id: itemId,
        type: "single",
        question: "Where is Warsaw?",
        options: [{ id: "A", text: "Poland" }, { id: "B", text: "France" }],
        correct: ["A"],
      }],
    });
    const imported = parseQuizCsv(exportQuizCsv(original), "Capitals", now);
    expect(imported.errors).toEqual([]);
    expect(imported.quiz?.id).not.toEqual(original.id);
    expect(imported.quiz?.items).toEqual(original.items);
  });

  it("validates the shipped example and retains all five item types, IDs and tags through export", () => {
    const example = readFileSync(new URL("../../../shared/examples/quoll-example.csv", import.meta.url), "utf8");
    const json = readFileSync(new URL("../../../shared/examples/quoll-example.json", import.meta.url), "utf8");
    const canonical = quizSchema.parse(JSON.parse(json));
    const parsed = parseQuizCsv(example, canonical.title, new Date(canonical.createdAt));
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.itemCount).toBe(5);
    expect({ ...parsed.quiz, id: canonical.id }).toEqual(canonical);
    const exported = exportQuizCsv(canonical);
    expect(exported).toContain(',"A,C",');
    const imported = parseQuizCsv(exported, canonical.title, new Date(canonical.createdAt));
    expect(imported.errors).toEqual([]);
    expect({ ...imported.quiz, id: canonical.id }).toEqual(canonical);
  });

  it("preserves UTF-8 text, quoted commas, embedded quotes and multiline fields after a BOM", () => {
    const question = '  Kto powiedział "cześć", a potem\nwyjechał?  ';
    const input = '\uFEFFtype,question,back,explanation\r\nflashcard,"'
      + question.replaceAll('"', '""') + '","Żółw\r\nmorski","Widoczny, drugi wiersz"\r\n';
    const result = parseQuizCsv(input, "Polski", now);
    expect(result.errors).toEqual([]);
    const quiz = quizSchema.parse(result.quiz);
    expect(quiz.items).toMatchObject([{ question, back: "Żółw\r\nmorski", explanation: "Widoczny, drugi wiersz" }]);
    expect(parseQuizCsv(exportQuizCsv(quiz), quiz.title, now).quiz?.items).toEqual(quiz.items);
  });

  it("generates UUIDs for blank or arbitrary source IDs and preserves UUID case when supplied", () => {
    const uppercaseId = "ABCDEF12-3456-4ABC-8DEF-ABCDEF123456";
    const input = `id,type,question,back\n,flashcard,First,One\nmy-id,flashcard,Second,Two\n${uppercaseId},flashcard,Third,Three`;
    const result = parseQuizCsv(input, "Quizzes", now);
    expect(result.errors).toEqual([]);
    const quiz = quizSchema.parse(result.quiz);
    expect(quiz.items[1].id).not.toBe("my-id");
    expect(quiz.items[2].id).toBe(uppercaseId);
    const imported = parseQuizCsv(exportQuizCsv(quiz), quiz.title, now);
    expect(imported.quiz?.items.map(({ id }) => id)).toEqual(quiz.items.map(({ id }) => id));
  });

  it.each(["item-1", "ABCDEF12-3456-4ABC-8DEF-ABCDEF123456"])(
    "rejects duplicate source ID %s and reports the later record after a multiline field",
    (id) => {
      const input = `id,type,question,back\n${id},flashcard,"First\nquestion",One\n${id.toLowerCase()},flashcard,Second,Two`;
      const result = parseQuizCsv(input, "Questions", now);
      expect(result.errors).toEqual([{ row: 3, field: "id", message: "ID already used in row 2" }]);
      expect(result.quiz).toBeUndefined();
    },
  );

  it("warns about duplicate questions and previews the tag union in source order", () => {
    const input = "type,question,back,tags\nflashcard,Same?,First,space | planets\nflashcard,Same?,Second,planets|math";
    const result = parseQuizCsv(input, "Tags", now);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([{ row: 3, field: "question", message: "Question matches row 2" }]);
    expect(result.tags).toEqual(["space", "planets", "math"]);
    expect(result.quiz?.tags).toEqual(result.tags);
  });

  it("reassigns sparse option columns in display order while keeping their answers valid", () => {
    const input = 'type,question,option_a,option_b,option_d,correct\nmulti,Prime?,2,,5,"A,D"';
    const result = parseQuizCsv(input, "Math", now);
    expect(result.errors).toEqual([]);
    expect(result.quiz?.items).toMatchObject([{
      options: [{ id: "A", text: "2" }, { id: "B", text: "5" }],
      correct: ["A", "B"],
    }]);
  });

  it("defaults fill matching to exact and ignores match and option columns for true-false", () => {
    const input = "type,question,option_a,correct,match\nfill,Capital?,,Warszawa|Warsaw,\ntruefalse,Fish fly?,irrelevant,false,irrelevant";
    const result = parseQuizCsv(input, "Mixed", now);
    expect(result.errors).toEqual([]);
    expect(result.quiz?.items).toMatchObject([
      { type: "fill", accepted: ["Warszawa", "Warsaw"], match: "exact" },
      { type: "truefalse", answer: false },
    ]);
  });

  it("reports unknown, duplicate and missing headers on record 1", () => {
    const result = parseQuizCsv("type,type,queston,back\nflashcard,flashcard,Front,Back", "Headers", now);
    expect(result.errors).toEqual(expect.arrayContaining([
      { row: 1, field: "type", message: "Duplicate column" },
      { row: 1, field: "queston", message: "Unknown column" },
      { row: 1, field: "question", message: "Required column is missing" },
    ]));
    expect(result.quiz).toBeUndefined();
  });

  it.each([
    ["type", "type,question,back\nshort,Front,Back"],
    ["question", "type,question,back\nflashcard, ,Back"],
    ["option_a", "type,question,option_a,correct\nsingle,Front,One,A"],
    ["option_b", `type,question,option_a,option_b,correct\nsingle,Front,One,${"x".repeat(501)},A`],
    ["correct", "type,question,option_a,option_b,correct\nsingle,Front,One,Two,C"],
    ["correct", 'type,question,option_a,option_b,correct\nmulti,Front,One,Two,"A,A"'],
    ["correct", "type,question,option_a,option_b,correct\nmulti,Front,One,Two,A;B"],
    ["correct", "type,question,correct\ntruefalse,Front,maybe"],
    ["correct", "type,question,correct\nfill,Front,one||two"],
    ["correct", "type,question,correct,back\nflashcard,Front,A,Back"],
    ["back", "type,question,back\nflashcard,Front,"],
    ["match", "type,question,correct,match\nfill,Front,One,near"],
    ["image_url", "type,question,back,image_url\nflashcard,Front,Back,http://example.com/a.png"],
    ["image_url", "type,question,back,image_url\nflashcard,Front,Back,data:image/png"],
    ["image_url", "type,question,back,image_url\nflashcard,Front,Back,https:/broken"],
    ["explanation", `type,question,back,explanation\nflashcard,Front,Back,${"x".repeat(2_001)}`],
    ["id", `id,type,question,back\n${"x".repeat(129)},flashcard,Front,Back`],
    ["tags", `type,question,back,tags\nflashcard,Front,Back,${"x".repeat(51)}`],
  ])("blocks the whole import for an invalid %s on an item record", (field, input) => {
    const result = parseQuizCsv(input, "Malformed", now);
    expect(result.errors).toContainEqual(expect.objectContaining({ row: 2, field }));
    expect(result.quiz).toBeUndefined();
  });

  it("reports a tag union over 20 on the record where it crosses the limit", () => {
    const first = Array.from({ length: 20 }, (_, index) => `tag${index}`).join("|");
    const result = parseQuizCsv(`type,question,back,tags\nflashcard,First,One,${first}\nflashcard,Second,Two,extra`, "Tags", now);
    expect(result.errors).toContainEqual(expect.objectContaining({ row: 3, field: "tags" }));
    expect(result.quiz).toBeUndefined();
  });

  it("accepts exactly 5000 item rows and rejects the next row", () => {
    const rows = Array.from({ length: 5_000 }, (_, index) => `flashcard,Front ${index},Back`).join("\n");
    const input = `type,question,back\n${rows}`;
    const max = parseQuizCsv(input, "Card count", now);
    expect(max.errors).toEqual([]);
    expect(max.quiz?.items).toHaveLength(5_000);
    const over = parseQuizCsv(`${input}\nflashcard,Extra,Back`, "Card count", now);
    expect(over.errors).toContainEqual(expect.objectContaining({ row: 5_002, message: expect.stringContaining("5000") }));
    expect(over.quiz).toBeUndefined();
  });

  it("measures the byte limit in UTF-8 including the optional BOM", () => {
    const head = "\uFEFFtype,question,correct\nfill,Text,";
    const remaining = maxQuizCsvBytes - new TextEncoder().encode(head).length;
    const maximum = head + "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2);
    expect(parseQuizCsv(maximum, "Bytes", now).errors).toEqual([]);
    const over = parseQuizCsv(`${maximum}x`, "Bytes", now);
    expect(over.errors).toEqual([{ message: "CSV exceeds the 10 MB limit" }]);
    expect(over.quiz).toBeUndefined();
  });

  it.each([
    "",
    "type,question,back\n",
    "type,question,back\nflashcard,Front",
    "type,question,back\nflashcard,Front,Back,extra",
    'type,question,back\nflashcard,"unterminated,Back',
  ])("rejects a missing or malformed CSV record (%j)", (input) => {
    const result = parseQuizCsv(input, "Malformed", now);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.quiz).toBeUndefined();
  });

  it("returns validation results without throwing on deterministic quote and delimiter mutations", () => {
    const seed = 'type,question,back\nflashcard,"Hello, world!","Line 1\nLine 2"\nflashcard,Front,Back';
    const mutations = ["", '"', ",", "\r\n", "|", "ł", "\uFEFF"];
    for (let index = 0; index < seed.length; index++) {
      const input = seed.slice(0, index) + mutations[index % mutations.length] + seed.slice(index + 1);
      const result = parseQuizCsv(input, "Fuzz", now);
      if (result.errors.length) expect(result.quiz).toBeUndefined();
      else expect(quizSchema.safeParse(result.quiz).success).toBe(true);
    }
  });

  it("refuses to split a literal pipe in a canonical tag or accepted answer during CSV export", () => {
    const parsed = parseQuizCsv("type,question,correct\nfill,Front,Answer", "Export", now);
    const quiz = quizSchema.parse(parsed.quiz);
    expect(() => exportQuizCsv({ ...quiz, tags: ["has|pipe"] })).toThrow("CSV tags cannot contain a pipe character");
    const item = quizSchema.parse({ ...quiz, items: [{ ...quiz.items[0], accepted: ["has|pipe"] }] });
    expect(() => exportQuizCsv(item)).toThrow("CSV accepted answers cannot contain a pipe character");
  });
});
