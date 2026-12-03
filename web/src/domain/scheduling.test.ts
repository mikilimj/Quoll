import { expect, test } from "vitest";
import { countDailyReviews, getStudyQueue, progressInvalidations, recentStudyItems, reviewCard } from "./scheduling";
import type { ReviewEntry } from "./scheduling";
import type { Item, Quiz } from "./quiz";

const flashcard: Item = {
  id: "flashcard",
  type: "flashcard",
  question: "Front",
  back: "Back",
};
const reviewedAt = new Date("2026-11-29T10:00:00.000Z");
const operationId = "d2f51340-343c-43ee-9d7e-0c7da151ff9e";

test("a review packages the updated card and its audit record as one operation", () => {
  const operation = reviewCard({
    quizId: "quiz",
    item: flashcard,
    rating: 3,
    source: "study",
    operationId,
    elapsedMs: 1234,
  }, reviewedAt);

  expect(operation).toMatchObject({
    expectedLastReviewAt: null,
    card: {
      quizId: "quiz",
      itemId: "flashcard",
      card: {
        state: "Learning",
        last_review: "2026-11-29T10:00:00.000Z",
        due: "2026-11-29T10:10:00.000Z",
        learning_steps: 1,
        reps: 1,
      },
    },
    review: {
      quizId: "quiz",
      itemId: "flashcard",
      operationId,
      source: "study",
      rating: 3,
      reviewedAt: "2026-11-29T10:00:00.000Z",
      elapsedMs: 1234,
      stateBefore: "New",
      stateAfter: "Learning",
      dueAfter: "2026-11-29T10:10:00.000Z",
      scheduledDays: 0,
    },
  });
  expect(operation.review).not.toHaveProperty("dueBefore");
  expect(JSON.parse(JSON.stringify(operation))).toEqual(operation);
});

test.each([
  [1, "Learning", "2026-11-29T10:01:00.000Z"],
  [2, "Learning", "2026-11-29T10:06:00.000Z"],
  [3, "Learning", "2026-11-29T10:10:00.000Z"],
  [4, "Review", "2026-12-07T10:00:00.000Z"],
] as const)("flashcard rating %d schedules %s at %s", (rating, state, due) => {
  const { card, review } = reviewCard({
    quizId: "quiz",
    item: flashcard,
    rating,
    source: "study",
    operationId,
    elapsedMs: 0,
  }, reviewedAt);

  expect(card.card).toMatchObject({ state, due });
  expect(review.rating).toBe(rating);
});

test("study ahead resumes a saved learning step and records a normal review", () => {
  const original = firstReview(flashcard, "2026-11-29T09:55:00.000Z");
  const previous: typeof original.card = JSON.parse(JSON.stringify(original.card));
  const next = reviewCard({
    quizId: previous.quizId,
    item: flashcard,
    rating: 3,
    source: "studyAhead",
    operationId,
    elapsedMs: 200,
    previous,
  }, reviewedAt);

  expect(next.expectedLastReviewAt).toBe("2026-11-29T09:55:00.000Z");
  expect(next.card.card).toMatchObject({ state: "Review", reps: 2 });
  expect(next.review).toMatchObject({
    source: "studyAhead",
    stateBefore: "Learning",
    stateAfter: "Review",
    dueBefore: "2026-11-29T10:05:00.000Z",
    dueAfter: next.card.card.due,
  });
  expect(countDailyReviews([original.review, next.review], "UTC", reviewedAt)).toEqual({ newCards: 1, reviews: 0 });
});

function log(reviewedAt: string, fields: Partial<ReviewEntry> = {}): ReviewEntry {
  return {
    operationId: crypto.randomUUID(),
    quizId: "another-quiz",
    itemId: "another-item",
    rating: 3,
    source: "study",
    reviewedAt,
    elapsedMs: 1000,
    stateBefore: "Review",
    stateAfter: "Review",
    ...fields,
  };
}

test("library limits count Test, separate new interactions, and exclude study ahead", () => {
  const now = new Date("2026-11-29T08:00:00.000Z");
  const reviews = [
    log("2026-11-28T22:59:59.999Z"),
    log("2026-11-28T23:00:00.000Z", { source: "test", stateBefore: "New" }),
    log("2026-11-29T01:00:00.000Z", { source: "test" }),
    log("2026-11-29T02:00:00.000Z", { source: "studyAhead", stateBefore: "New" }),
    log("2026-11-29T03:00:00.000Z", { source: "studyAhead" }),
    log("2026-11-29T08:00:00.001Z"),
  ];

  expect(countDailyReviews(reviews, "Europe/Warsaw", now)).toEqual({ newCards: 1, reviews: 1 });
  expect(countDailyReviews(reviews, "UTC", now)).toEqual({ newCards: 0, reviews: 1 });
});

test("local days start at midnight through short and long DST days", () => {
  const spring = [log("2026-03-29T21:59:59.999Z"), log("2026-03-29T22:00:00.000Z")];
  expect(countDailyReviews(spring, "Europe/Warsaw", new Date("2026-03-29T22:01:00Z"))).toEqual({
    newCards: 0,
    reviews: 1,
  });

  const autumn = [
    log("2026-10-24T21:59:59.999Z"),
    log("2026-10-24T22:00:00.000Z"),
    log("2026-10-25T00:30:00.000Z"),
    log("2026-10-25T01:30:00.000Z"),
  ];
  expect(countDailyReviews(autumn, "Europe/Warsaw", new Date("2026-10-25T22:59:59Z"))).toEqual({
    newCards: 0,
    reviews: 3,
  });
  expect(countDailyReviews(autumn, "Europe/Warsaw", new Date("2026-10-25T23:00:00Z"))).toEqual({
    newCards: 0,
    reviews: 0,
  });
});

function makeQuiz(items: Item[]): Quiz {
  return {
    schemaVersion: 1,
    id: "quiz",
    title: "Test quiz",
    tags: [],
    items,
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
  };
}

function firstReview(item: Item, at: string) {
  return reviewCard({
    quizId: "quiz",
    item,
    rating: 3,
    source: "study",
    operationId: crypto.randomUUID(),
    elapsedMs: 1000,
  }, new Date(at));
}

test("reopening Study restores the three most recently reviewed items in this quiz within ten minutes", () => {
  const cards = ["57", "56", "59", "58"].map((minute) =>
    firstReview({ ...flashcard, id: minute }, `2026-11-29T09:${minute}:00.000Z`).card);
  const otherQuiz = { ...firstReview(flashcard, "2026-11-29T10:00:00.000Z").card, quizId: "other" };

  expect(recentStudyItems("quiz", [...cards, otherQuiz], reviewedAt)).toEqual(["59", "58", "57"]);
  expect(recentStudyItems("quiz", cards, new Date("2026-11-29T10:08:00Z"))).toEqual(["59"]);
});

test("the Study queue limits due and new items independently across the library", () => {
  const earlier = { ...flashcard, id: "earlier" };
  const later = { ...flashcard, id: "later" };
  const newItem = { ...flashcard, id: "new" };
  const future = { ...flashcard, id: "future" };
  const quiz = makeQuiz([later, newItem, earlier, future]);
  const cards = [
    firstReview(earlier, "2026-11-29T09:40:00.000Z").card,
    firstReview(later, "2026-11-29T09:50:00.000Z").card,
    firstReview(future, "2026-11-29T09:51:00.000Z").card,
  ];
  const reviews = [log("2026-11-29T09:30:00.000Z", { source: "test" })];
  const timeZone = "Europe/Warsaw";

  const limited = getStudyQueue(quiz, cards, reviews, { timeZone, newLimit: 1, reviewLimit: 1 }, reviewedAt);
  expect(limited).toEqual({ due: [], newItems: [newItem], studyAhead: [], nextDueAt: "2026-11-29T10:01:00.000Z" });

  const unlimited = getStudyQueue(quiz, cards, reviews, { timeZone, newLimit: null, reviewLimit: null }, reviewedAt);
  expect(unlimited.due).toEqual([earlier, later]);
  expect(unlimited.newItems).toEqual([newItem]);

  const oneSlotLeft = getStudyQueue(quiz, cards, reviews, { timeZone, newLimit: 1, reviewLimit: 2 },
    reviewedAt, [earlier.id]);
  expect(oneSlotLeft.due).toEqual([later]);

  const caughtUp = getStudyQueue(quiz, cards, reviews, { timeZone, newLimit: 0, reviewLimit: 1 }, reviewedAt);
  expect(caughtUp).toEqual({ due: [], newItems: [], studyAhead: [future], nextDueAt: "2026-11-29T10:01:00.000Z" });
});

test("an explicit retry needs a due card, a review slot and no other available items", () => {
  const newItem = { ...flashcard, id: "new" };
  const quiz = makeQuiz([flashcard, newItem]);
  const cards = [firstReview(flashcard, "2026-11-29T09:50:00.000Z").card];
  const recent = [flashcard.id];
  const settings = { timeZone: "UTC", newLimit: 0, reviewLimit: 1 };

  const queue = getStudyQueue(quiz, cards, [], settings, reviewedAt, recent);
  expect(queue).toMatchObject({ due: [], newItems: [], retryDue: flashcard, studyAhead: [] });

  const withNew = getStudyQueue(quiz, cards, [], { ...settings, newLimit: 1 }, reviewedAt, recent);
  expect(withNew.newItems).toEqual([newItem]);
  expect(withNew.retryDue).toBeUndefined();

  const full = getStudyQueue(quiz, cards, [log(reviewedAt.toISOString())], settings, reviewedAt, recent);
  expect(full.due).toEqual([]);
  expect(full.retryDue).toBeUndefined();

  const early = getStudyQueue(quiz, cards, [], settings, new Date("2026-11-29T09:59:00Z"), recent);
  expect(early.retryDue).toBeUndefined();
  expect(early.studyAhead).toEqual([flashcard]);
});

test("progress survives cosmetic edits and option reordering, while answer changes reset cards", () => {
  const choice = {
    id: "choice",
    type: "single",
    question: "Which is closest to the Sun?",
    options: [{ id: "A", text: "Mercury" }, { id: "B", text: "Venus" }],
    correct: ["A"],
  } satisfies Item;
  const fill = {
    id: "fill",
    type: "fill",
    question: "Name one Polish term for this animal.",
    accepted: ["ŻÓŁW", "Żółw lądowy"],
    match: "loose",
  } satisfies Item;
  const removed = { ...flashcard, id: "removed" };
  const retyped = { ...flashcard, id: "retyped" };
  const previous = makeQuiz([choice, fill, flashcard, removed, retyped]);
  const next = makeQuiz([
    fill,
    { ...choice, question: "Which planet orbits nearest to the Sun?", explanation: "Distances vary.",
      options: [{ id: "A", text: "Earth" }, { id: "B", text: "Mercury" }], correct: ["B"] },
    { ...flashcard, back: "Changed" },
    { id: retyped.id, type: "truefalse", question: retyped.question, answer: false },
  ]);

  expect(progressInvalidations(previous, next)).toEqual({
    resetCardIds: [flashcard.id, retyped.id],
    deleteProgressIds: [removed.id],
  });
  expect(progressInvalidations(makeQuiz([fill]), makeQuiz([{ ...fill, accepted: [" zolw LADowy ", "zolw"] }]))).toEqual({
    resetCardIds: [],
    deleteProgressIds: [],
  });
  expect(progressInvalidations(makeQuiz([fill]), makeQuiz([{ ...fill, match: "exact" }])).resetCardIds).toEqual([fill.id]);
  expect(progressInvalidations(makeQuiz([choice]), makeQuiz([{ ...choice, correct: ["B"] }])).resetCardIds).toEqual([choice.id]);
  expect(progressInvalidations(previous)).toEqual({
    resetCardIds: [],
    deleteProgressIds: previous.items.map(({ id }) => id),
  });
});

test("an outdated stored answer does not influence scheduling for a changed answer", () => {
  const previous = firstReview(flashcard, "2026-11-29T09:00:00.000Z").card;
  const edited = { ...flashcard, back: "New answer" };
  const settings = { timeZone: "UTC", newLimit: 1, reviewLimit: 1 };

  expect(getStudyQueue(makeQuiz([edited]), [previous], [], settings, reviewedAt)).toEqual({
    due: [], newItems: [edited], studyAhead: [], nextDueAt: null,
  });
  const review = reviewCard({
    quizId: previous.quizId,
    item: edited,
    rating: 3,
    source: "study",
    operationId,
    elapsedMs: 0,
    previous,
  }, reviewedAt);
  expect(review.expectedLastReviewAt).toBe("2026-11-29T09:00:00.000Z");
  expect(review.review.stateBefore).toBe("New");
  expect(review.card.card.reps).toBe(1);
});
