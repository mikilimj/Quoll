import { createEmptyCard, fsrs, State } from "ts-fsrs";
import { normalizeFillAnswer } from "./grading";
import type { Item, Quiz } from "./quiz";

const stateNames = {
  [State.New]: "New",
  [State.Learning]: "Learning",
  [State.Review]: "Review",
  [State.Relearning]: "Relearning",
} as const;

const scheduler = fsrs({ request_retention: 0.9 });

export const DEFAULT_DAILY_LIMITS = { newLimit: 20, reviewLimit: 200 } as const;
export const STUDY_REPEAT_GAP = 3;
const recentReviewWindowMs = 10 * 60 * 1000;

export type StudySettings = {
  timeZone: string;
  newLimit: number | null;
  reviewLimit: number | null;
};

export type Rating = 1 | 2 | 3 | 4;
export type ReviewSource = "study" | "test" | "studyAhead";

export type CardState = {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps?: number;
  state: (typeof stateNames)[State];
  last_review?: string;
};

export type StoredCard = {
  quizId: string;
  itemId: string;
  answerSignature: string;
  card: CardState;
};

export type ReviewEntry = {
  id?: number;
  operationId: string;
  quizId: string;
  itemId: string;
  rating: Rating;
  source: ReviewSource;
  reviewedAt: string;
  elapsedMs: number;
  stateBefore: CardState["state"];
  stateAfter: CardState["state"];
  dueBefore?: string;
  dueAfter?: string;
  scheduledDays?: number;
};

export type ReviewOperation = {
  card: StoredCard;
  review: ReviewEntry;
  expectedLastReviewAt: string | null;
};

type ReviewInput = {
  quizId: string;
  item: Item;
  rating: Rating;
  source: ReviewSource;
  operationId: string;
  elapsedMs: number;
  previous?: StoredCard;
};

export function reviewCard(input: ReviewInput, now: Date): ReviewOperation {
  const { quizId, item, rating, source, operationId, elapsedMs, previous } = input;
  if (previous && (previous.quizId !== quizId || previous.itemId !== item.id)) {
    throw new RangeError("The previous card belongs to another item");
  }
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) {
    throw new RangeError("Elapsed time must be a nonnegative integer in milliseconds");
  }

  const reviewedAt = now.toISOString();
  const expectedLastReviewAt = previous?.card.last_review ?? null;
  if (expectedLastReviewAt && Date.parse(expectedLastReviewAt) >= now.getTime()) {
    throw new RangeError("The review time must be later than the last review");
  }

  const signature = answerSignature(item);
  const before = previous?.answerSignature === signature ? previous.card : undefined;
  const priorCard = before ? {
    ...before,
    state: State[before.state],
    due: new Date(before.due),
    last_review: before.last_review ? new Date(before.last_review) : undefined,
    learning_steps: before.learning_steps ?? 0,
  } : createEmptyCard(now);
  const result = scheduler.next(priorCard, now, rating).card;
  const card: CardState = {
    ...result,
    state: stateNames[result.state],
    due: result.due.toISOString(),
    last_review: reviewedAt,
  };

  return {
    card: { quizId, itemId: item.id, answerSignature: signature, card },
    review: {
      operationId,
      quizId,
      itemId: item.id,
      rating,
      source,
      reviewedAt,
      elapsedMs,
      stateBefore: before?.state ?? "New",
      stateAfter: card.state,
      ...(before && { dueBefore: before.due }),
      dueAfter: card.due,
      scheduledDays: card.scheduled_days,
    },
    expectedLastReviewAt,
  };
}

export function answerSignature(item: Item): string {
  switch (item.type) {
    case "single":
    case "multi": {
      const correct = new Set<string>(item.correct);
      const texts = item.options.filter(({ id }) => correct.has(id)).map(({ text }) => text.normalize("NFC"));
      return JSON.stringify([item.type, ...texts.sort()]);
    }
    case "truefalse":
      return JSON.stringify([item.type, item.answer]);
    case "fill": {
      const accepted = new Set(item.accepted.map((answer) => normalizeFillAnswer(answer, item.match)));
      return JSON.stringify([item.type, item.match, ...[...accepted].sort()]);
    }
    case "flashcard":
      return JSON.stringify([item.type, item.back.normalize("NFC")]);
  }
}

export function progressInvalidations(previous: Quiz, next?: Quiz) {
  if (next && previous.id !== next.id) throw new RangeError("The quizzes have different IDs");
  const surviving = new Map(next?.items.map((item) => [item.id, item]));
  const resetCardIds: string[] = [];
  const deleteProgressIds: string[] = [];

  for (const item of previous.items) {
    const updated = surviving.get(item.id);
    if (!updated) deleteProgressIds.push(item.id);
    else if (answerSignature(item) !== answerSignature(updated)) resetCardIds.push(item.id);
  }

  return { resetCardIds, deleteProgressIds };
}

export function countDailyReviews(entries: readonly ReviewEntry[], timeZone: string, now: Date) {
  const { format } = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = format(now);
  const cutoff = now.getTime();
  let newCards = 0;
  let reviews = 0;

  for (const entry of entries) {
    if (entry.source === "studyAhead") continue;
    const reviewed = Date.parse(entry.reviewedAt);
    if (reviewed > cutoff || format(reviewed) !== today) continue;
    if (entry.stateBefore === "New") newCards += 1;
    else reviews += 1;
  }

  return { newCards, reviews };
}

export function recentStudyItems(quizId: string, cards: readonly StoredCard[], now: Date) {
  const cutoff = now.getTime();
  return cards
    .filter((card) => card.quizId === quizId)
    .map(({ itemId, card }) => ({ itemId, reviewed: Date.parse(card.last_review ?? "") }))
    .filter(({ reviewed }) => reviewed <= cutoff && cutoff - reviewed < recentReviewWindowMs)
    .sort((a, b) => b.reviewed - a.reviewed)
    .slice(0, STUDY_REPEAT_GAP)
    .map(({ itemId }) => itemId);
}

export function getStudyQueue(
  quiz: Quiz,
  cards: readonly StoredCard[],
  reviews: readonly ReviewEntry[],
  settings: StudySettings,
  now: Date,
  recentItems: readonly string[] = [],
) {
  const lookup = new Map(cards.filter(({ quizId }) => quizId === quiz.id).map((card) => [card.itemId, card]));
  const newItems: Item[] = [];
  const scheduled: { item: Item; due: string; dueTime: number }[] = [];
  for (const item of quiz.items) {
    const stored = lookup.get(item.id);
    if (!stored || stored.card.state === "New" || stored.answerSignature !== answerSignature(item)) {
      newItems.push(item);
      continue;
    }
    scheduled.push({ item, due: stored.card.due, dueTime: Date.parse(stored.card.due) });
  }

  scheduled.sort((a, b) => a.dueTime - b.dueTime);
  const cutoff = now.getTime();
  const future = scheduled.filter(({ dueTime }) => dueTime > cutoff);
  const counts = countDailyReviews(reviews, settings.timeZone, now);
  const reviewSlots = remaining(settings.reviewLimit, counts.reviews);
  const dueNow = scheduled.filter(({ dueTime }) => dueTime <= cutoff);
  const due = dueNow.filter(({ item }) => !recentItems.includes(item.id))
    .slice(0, reviewSlots)
    .map(({ item }) => item);
  const allowedNew = newItems.slice(0, remaining(settings.newLimit, counts.newCards));
  const passComplete = due.length === 0 && allowedNew.length === 0;
  const retryDue = passComplete && reviewSlots !== 0 ? dueNow[0]?.item : undefined;

  return {
    due,
    newItems: allowedNew,
    retryDue,
    studyAhead: passComplete && !retryDue ? future.map(({ item }) => item) : [],
    nextDueAt: future[0]?.due ?? null,
  };
}

function remaining(limit: number | null, count: number) {
  return limit === null ? undefined : Math.max(0, limit - count);
}
