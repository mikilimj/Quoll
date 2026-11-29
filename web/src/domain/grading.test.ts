import { expect, test } from "vitest";
import { gradeObjective, gradeTest } from "./grading";
import type { Item, Quiz } from "./quiz";

const options = [
  { id: "A", text: "Mercury" },
  { id: "B", text: "Venus" },
  { id: "C", text: "Earth" },
] as const;
const single: Item = {
  id: "single",
  type: "single",
  question: "Which is closest to the Sun?",
  options: [...options],
  correct: ["A"],
};
const multi: Item = {
  id: "multi",
  type: "multi",
  question: "Which come before Earth?",
  options: [...options],
  correct: ["A", "B"],
};
const truefalse: Item = {
  id: "truefalse",
  type: "truefalse",
  question: "Is Mars closer to the Sun than Earth?",
  answer: false,
};
const fill: Item = {
  id: "fill",
  type: "fill",
  question: "Name one Polish term for this animal.",
  accepted: ["Żółw", "Żółw lądowy"],
  match: "exact",
};

test("objective answers map a correct answer to Good and a wrong answer to Again", () => {
  expect(gradeObjective(single, "A")).toEqual({ correct: true, rating: 3 });
  expect(gradeObjective(single, "B")).toEqual({ correct: false, rating: 1 });
  expect(gradeObjective(truefalse, false)).toEqual({ correct: true, rating: 3 });
  expect(gradeObjective(truefalse, "false")).toEqual({ correct: false, rating: 1 });
});

test("multi-select grades the exact set of option IDs regardless of selection order", () => {
  expect(gradeObjective(multi, ["B", "A"]).rating).toBe(3);
  expect(gradeObjective(multi, ["A", "B", "A"]).rating).toBe(3);
  expect(gradeObjective(multi, ["A"]).rating).toBe(1);
  expect(gradeObjective(multi, ["A", "B", "C"]).rating).toBe(1);
  expect(gradeObjective(multi, ["A", "unknown"]).rating).toBe(1);
});

test("exact fill matching uses accepted variants, NFC, case, and collapsed whitespace", () => {
  expect(gradeObjective(fill, "  Z\u0307O\u0301ŁW\n LĄDOWY \t").rating).toBe(3);
  expect(gradeObjective(fill, "żółw").rating).toBe(3);
  expect(gradeObjective(fill, "zolw").rating).toBe(1);
});

test("loose fill matching strips decomposable diacritics and Polish ł in either case", () => {
  const loose = { ...fill, match: "loose" } as const;
  expect(gradeObjective(loose, "  ZOLW ladowy  ").rating).toBe(3);
  expect(gradeObjective({ ...loose, accepted: ["lodz"] }, "ŁÓDŹ").rating).toBe(3);
  expect(gradeObjective(loose, "żaba").rating).toBe(1);
});

test("Test scores unanswered objective items against the total without grading them", () => {
  const quiz: Quiz = {
    schemaVersion: 1,
    id: "quiz",
    title: "Example",
    tags: [],
    items: [single, multi, truefalse, fill, { id: "flashcard", type: "flashcard", question: "Front", back: "Back" }],
    createdAt: "2026-11-29T10:00:00.000Z",
    updatedAt: "2026-11-29T10:00:00.000Z",
  };
  const result = gradeTest(quiz, new Map<string, string | string[] | boolean>([
    [single.id, "B"],
    [multi.id, []],
    [truefalse.id, false],
    [fill.id, "  \n "],
  ]));

  expect(result).toMatchObject({ correct: 1, total: 4 });
  expect(result.items.map(({ item, answer, correct, rating }) => [item.id, answer, correct, rating])).toEqual([
    [single.id, "B", false, 1],
    [multi.id, undefined, false, undefined],
    [truefalse.id, false, true, 3],
    [fill.id, undefined, false, undefined],
  ]);
});
