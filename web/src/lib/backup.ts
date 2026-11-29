import { z } from "zod";
import { en } from "../app/en";
import { quizSchema } from "../domain/quiz";
import { answerSignature } from "../domain/scheduling";
import type { Backup, Settings } from "./repository";
import { aiPreferencesSchema } from "./ai";

function isTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return !/^[-+]/.test(value);
  } catch {
    return false;
  }
}
const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime();
const state = z.enum(["New", "Learning", "Review", "Relearning"]);
const uuid = z.uuidv4();

export const settingsSchema: z.ZodType<Settings> = z.strictObject({
  timeZone: z.string().refine(isTimeZone, en.invalidTimeZone),
  newLimit: count.nullable(),
  reviewLimit: count.nullable(),
});

const cardSchema = z.strictObject({
  quizId: uuid, itemId: uuid, answerSignature: z.string(),
  card: z.strictObject({
    due: timestamp, stability: z.number().nonnegative(), difficulty: z.number().nonnegative(),
    elapsed_days: z.number().nonnegative(), scheduled_days: z.number().nonnegative(),
    reps: count, lapses: count, state, learning_steps: count.optional(), last_review: timestamp.optional(),
  }),
});
const reviewSchema = z.strictObject({
  id: count.optional(), operationId: uuid, quizId: uuid, itemId: uuid,
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  source: z.enum(["study", "test", "studyAhead"]),
  reviewedAt: timestamp, elapsedMs: count, stateBefore: state, stateAfter: state,
  dueBefore: timestamp.optional(), dueAfter: timestamp.optional(), scheduledDays: z.number().nonnegative().optional(),
});

const backupSchema = z.strictObject({
  schemaVersion: z.literal(1),
  quizzes: z.array(quizSchema),
  cards: z.array(cardSchema),
  reviews: z.array(reviewSchema),
  settings: settingsSchema,
  aiPreferences: aiPreferencesSchema.optional(),
});
const unique = (values: string[]) => new Set(values).size === values.length;

export function parseBackup(input: string): Backup | undefined {
  let raw: unknown;
  try { raw = JSON.parse(input); } catch { return undefined; }
  const result = backupSchema.safeParse(raw);
  if (!result.success) return undefined;
  const backup = result.data;
  if (!unique(backup.quizzes.map(({ id }) => id))
      || !unique(backup.reviews.map(({ operationId }) => operationId))
      || !unique(backup.cards.map(({ quizId, itemId }) => `${quizId}/${itemId}`))) return undefined;
  const items = new Map(backup.quizzes.flatMap((quiz) => quiz.items.map((item) =>
    [`${quiz.id}/${item.id}`, item] as const)));
  for (const card of backup.cards) {
    const item = items.get(`${card.quizId}/${card.itemId}`);
    if (!item || answerSignature(item) !== card.answerSignature) return undefined;
  }
  if (backup.reviews.some((review) => !items.has(`${review.quizId}/${review.itemId}`))) return undefined;
  return backup;
}
