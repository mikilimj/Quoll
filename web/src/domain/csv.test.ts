import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exportQuizCsv, parseQuizCsv } from "./csv";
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
});
