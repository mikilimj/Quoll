import { z } from "zod";

export const maxQuizItems = 5_000;
export const maxQuizTags = 20;
export const optionIds = ["A", "B", "C", "D", "E", "F"] as const;

export const uuidV4Schema = z.uuidv4();
const optionIdSchema = z.enum(optionIds);

export function newUuid(): string {
  // getRandomValues is available to self-hosted browsers over HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function textWithin(maxLength: number, required = true) {
  const text = required ? z.string().regex(/\S/, "Enter a non-blank value") : z.string();
  // JSON Schema and the Go validator measure characters as Unicode code points.
  return text.refine(
    (value) => value.length <= maxLength || (value.length <= maxLength * 2 && [...value].length <= maxLength),
    `Use at most ${maxLength} characters`,
  ).meta({ minLength: required ? 1 : 0, maxLength });
}

export const quizTitleSchema = textWithin(200);
export const quizTagSchema = textWithin(50);

const baseItemSchema = z.strictObject({
  id: uuidV4Schema,
  question: textWithin(2_000),
  explanation: textWithin(2_000, false).optional(),
  imageUrl: z.url()
    .regex(/^[Hh][Tt][Tt][Pp][Ss]:\/\/[^/?#\\\s]+[^\\\s]*$/, "Use an absolute HTTPS image URL")
    .refine((value) => [...value].length <= 2_048, "Use at most 2048 characters")
    .meta({ maxLength: 2_048 })
    .optional(),
});

const optionSchema = z.strictObject({ id: optionIdSchema, text: textWithin(500) });
const optionsSchema = z.array(optionSchema).min(2).max(optionIds.length).superRefine((options, ctx) => {
  options.forEach(({ id }, index) => {
    if (id !== optionIds[index]) {
      ctx.addIssue({ code: "custom", path: [index, "id"], message: "Assign option IDs in display order starting at A" });
    }
  });
}).meta({ description: "Option IDs are contiguous from A in display order." });

function validateCorrectOptions({ options, correct }: { options: Option[]; correct: OptionId[] }, ctx: z.RefinementCtx) {
  const ids = new Set(options.map(({ id }) => id));
  if (correct.some((id) => !ids.has(id))) {
    ctx.addIssue({ code: "custom", path: ["correct"], message: "Correct answers must refer to existing options" });
  }
}

const singleItemSchema = baseItemSchema.extend({
  type: z.literal("single"),
  options: optionsSchema,
  correct: z.tuple([optionIdSchema]).meta({ description: "The ID of an existing option." }),
}).superRefine(validateCorrectOptions);

const multiItemSchema = baseItemSchema.extend({
  type: z.literal("multi"),
  options: optionsSchema,
  correct: z.array(optionIdSchema).min(2).max(optionIds.length)
    .refine((correct) => new Set(correct).size === correct.length, "List each correct option once")
    .meta({ uniqueItems: true, description: "The IDs of existing options." }),
}).superRefine(validateCorrectOptions);

const trueFalseItemSchema = baseItemSchema.extend({ type: z.literal("truefalse"), answer: z.boolean("Use true or false") });
const fillItemSchema = baseItemSchema.extend({
  type: z.literal("fill"),
  accepted: z.array(z.string().regex(/\S/, "Enter a non-blank accepted answer")).min(1),
  match: z.enum(["exact", "loose"]),
});
const flashcardItemSchema = baseItemSchema.extend({ type: z.literal("flashcard"), back: textWithin(2_000) });

export const itemSchema = z.discriminatedUnion("type", [
  singleItemSchema,
  multiItemSchema,
  trueFalseItemSchema,
  fillItemSchema,
  flashcardItemSchema,
]);

export const quizSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: uuidV4Schema,
  title: quizTitleSchema,
  description: textWithin(2_000, false).optional(),
  tags: z.array(quizTagSchema).max(maxQuizTags)
    .refine((tags) => new Set(tags).size === tags.length, "List each tag once")
    .meta({ uniqueItems: true }),
  items: z.array(itemSchema).min(1).max(maxQuizItems)
    .meta({ description: "Item UUIDs are unique within the quiz regardless of case." }),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).superRefine(({ items }, ctx) => {
  const itemIds = new Set<string>();
  items.forEach(({ id }, index) => {
    const key = id.toLowerCase();
    if (itemIds.has(key)) {
      ctx.addIssue({ code: "custom", path: ["items", index, "id"], message: "Use a unique ID for each item" });
    }
    itemIds.add(key);
  });
});

export type OptionId = z.infer<typeof optionIdSchema>;
export type Option = z.infer<typeof optionSchema>;
export type BaseItem = z.infer<typeof baseItemSchema>;
export type SingleItem = z.infer<typeof singleItemSchema>;
export type MultiItem = z.infer<typeof multiItemSchema>;
export type TrueFalseItem = z.infer<typeof trueFalseItemSchema>;
export type FillItem = z.infer<typeof fillItemSchema>;
export type FlashcardItem = z.infer<typeof flashcardItemSchema>;
export type Item = z.infer<typeof itemSchema>;
export type Quiz = z.infer<typeof quizSchema>;
