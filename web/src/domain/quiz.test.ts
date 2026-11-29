import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { itemSchema, quizSchema } from "./quiz";

const exampleUrl = new URL("../../../shared/examples/quoll-example.json", import.meta.url);
const example = quizSchema.parse(JSON.parse(readFileSync(exampleUrl, "utf8")));

describe("canonical quiz v1", () => {
  it("ships a JSON Schema generated from the public Zod schema", () => {
    const file = new URL("../../../shared/schema/quiz-v1.schema.json", import.meta.url);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(z.toJSONSchema(quizSchema, { reused: "ref" }));
  });

  it("counts Unicode code points and requires a non-blank title", () => {
    expect(quizSchema.safeParse({ ...example, title: "🐢".repeat(200) }).success).toBe(true);
    expect(quizSchema.safeParse({ ...example, title: "🐢".repeat(201) }).success).toBe(false);
    expect(quizSchema.safeParse({ ...example, title: "\t\n" }).success).toBe(false);
  });

  it.each([
    { schemaVersion: 2 },
    { id: "b5987f80-3724-1c39-88be-9ef21b830000" },
    { description: null },
    { tags: ["repeat", "repeat"] },
    { tags: ["x".repeat(51)] },
    { tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`) },
    { items: [] },
    { items: [example.items[0], { ...example.items[1], id: example.items[0].id.toUpperCase() }] },
    { createdAt: "2026-02-29T03:04:05Z" },
    { createdAt: "2026-01-02T03:04:05+00:00" },
    { updatedAt: "2026-01-02T03:04Z" },
    { extra: "unknown property" },
  ])("rejects invalid quiz data (%j)", (changed) => {
    expect(quizSchema.safeParse({ ...example, ...changed }).success).toBe(false);
  });

  it.each([
    { ...example.items[0], correct: ["A", "B"] },
    { ...example.items[0], correct: ["F"] },
    { ...example.items[0], options: [{ id: "B", text: "First" }, { id: "C", text: "Second" }], correct: ["B"] },
    { ...example.items[1], correct: ["A", "A"] },
    { ...example.items[2], answer: "false" },
    { ...example.items[2], imageUrl: "https://" },
    { ...example.items[2], imageUrl: "http://example.com/a.png" },
    { ...example.items[3], match: undefined },
    { ...example.items[3], accepted: ["  "] },
    { ...example.items[4], back: "" },
    { ...example.items[4], answer: true },
  ])("rejects invalid canonical item data (%j)", (item) => {
    expect(itemSchema.safeParse(item).success).toBe(false);
  });
});
