import type { Item, Quiz } from "./quiz";

export type ObjectiveItem = Exclude<Item, { type: "flashcard" }>;
export type ObjectiveAnswer = string | readonly string[] | boolean;
export type ObjectiveRating = 1 | 3;

export function normalizeFillAnswer(answer: string, match: "exact" | "loose") {
  const normalized = answer.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFC");
  if (match === "exact") return normalized;
  return normalized.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").normalize("NFC");
}

export function gradeObjective(item: ObjectiveItem, answer: ObjectiveAnswer) {
  const correct = matchesAnswer(item, answer);
  const rating: ObjectiveRating = correct ? 3 : 1;
  return { correct, rating };
}

export function gradeTest(quiz: Quiz, answers: ReadonlyMap<string, ObjectiveAnswer>) {
  const items = [];
  let correct = 0;

  for (const item of quiz.items) {
    if (item.type === "flashcard") continue;
    const answer = answers.get(item.id);
    if (answer === undefined || (Array.isArray(answer) && answer.length === 0) ||
        (typeof answer === "string" && answer.trim() === "")) {
      items.push({ item, answer: undefined, correct: false, rating: undefined });
      continue;
    }
    const grade = gradeObjective(item, answer);
    if (grade.correct) correct += 1;
    items.push({ item, answer, ...grade });
  }

  return { correct, total: items.length, items };
}

function matchesAnswer(item: ObjectiveItem, answer: ObjectiveAnswer): boolean {
  switch (item.type) {
    case "single":
      return answer === item.correct[0];
    case "multi": {
      if (!Array.isArray(answer)) return false;
      const selected = new Set(answer);
      return selected.size === item.correct.length && item.correct.every((id) => selected.has(id));
    }
    case "truefalse":
      return answer === item.answer;
    case "fill": {
      if (typeof answer !== "string") return false;
      const normalized = normalizeFillAnswer(answer, item.match);
      return item.accepted.some((variant) => normalizeFillAnswer(variant, item.match) === normalized);
    }
  }
}
