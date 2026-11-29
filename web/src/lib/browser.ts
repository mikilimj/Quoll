import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Item, Quiz } from "../domain/quiz";
import { en } from "../app/en";
import { createBrowserAiClient, type AiPreferences } from "./ai";
import { parseBackup } from "./backup";
import {
  answerSignature, DEFAULT_DAILY_LIMITS, progressInvalidations,
  type ReviewEntry, type ReviewOperation, type StoredCard,
} from "../domain/scheduling";
import {
  conflict, type Backup, type DataRepository, type Progress, type QuizFilters,
  type QuizRecord, type Settings,
} from "./repository";

interface QuollDB extends DBSchema {
  quizzes: { key: string; value: Quiz };
  progress: { key: [string, string]; value: StoredCard; indexes: { quiz: string } };
  reviewLog: {
    key: number; value: ReviewEntry; indexes: { operation: string; quiz: string };
  };
  settings: { key: string; value: Settings };
}

type StoredProgress = Omit<Progress, "settings"> & { settings: Settings | undefined };

const settingsKey = "study";
const stores = ["quizzes", "progress", "reviewLog", "settings"] as const;
const defaultSettings = (): Settings => ({
  ...DEFAULT_DAILY_LIMITS,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
});
const makeRecord = (quiz: Quiz): QuizRecord => ({ quiz, version: JSON.stringify(quiz) });
const cardKey = (quizId: string, itemId: string): [string, string] => [quizId, itemId];

export class BrowserRepository implements DataRepository {
  private database?: Promise<IDBPDatabase<QuollDB>>;
  private readonly ai = createBrowserAiClient();

  private db() {
    this.database ??= openDB<QuollDB>("quoll", 1, {
      upgrade(db) {
        db.createObjectStore("quizzes", { keyPath: "id" });
        db.createObjectStore("progress", { keyPath: ["quizId", "itemId"] }).createIndex("quiz", "quizId");
        const reviews = db.createObjectStore("reviewLog", { autoIncrement: true });
        reviews.createIndex("operation", "operationId", { unique: true });
        reviews.createIndex("quiz", "quizId");
        db.createObjectStore("settings");
      },
      blocking: () => {
        void this.database?.then((db) => db.close());
        this.database = undefined;
      },
    }).catch((error: unknown) => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  async list({ search = "", tag, sort = "updated" }: QuizFilters = {}) {
    const quizzes = await (await this.db()).getAll("quizzes");
    const words = search.trim().toLocaleLowerCase();
    return quizzes
      .filter((quiz) => (!tag || quiz.tags.includes(tag)) && [quiz.title, quiz.description ?? "", ...quiz.tags]
        .some((value) => value.toLocaleLowerCase().includes(words)))
      .sort((a, b) => {
        if (sort === "title") return a.title.localeCompare(b.title);
        if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map(({ items, ...quiz }) => ({ ...quiz, itemCount: items.length }));
  }

  async get(id: string) {
    const quiz = await (await this.db()).get("quizzes", id);
    return quiz && makeRecord(quiz);
  }

  async save(quiz: Quiz, previous?: QuizRecord) {
    const db = await this.db();
    const tx = db.transaction(["quizzes", "progress", "reviewLog"], "readwrite");
    const quizzes = tx.objectStore("quizzes");
    const current = await quizzes.get(quiz.id);
    if ((current && makeRecord(current).version) !== previous?.version) {
      await tx.done;
      throw new Error(conflict);
    }
    const first = !current && await quizzes.count() === 0;
    if (current) {
      const { resetCardIds, deleteProgressIds } = progressInvalidations(current, quiz);
      for (const itemId of [...resetCardIds, ...deleteProgressIds]) {
        await tx.objectStore("progress").delete(cardKey(quiz.id, itemId));
      }
      const removed = new Set(deleteProgressIds);
      if (removed.size) {
        for await (const cursor of tx.objectStore("reviewLog").index("quiz").iterate(quiz.id)) {
          if (removed.has(cursor.value.itemId)) await cursor.delete();
        }
      }
    }
    await quizzes.put(quiz);
    await tx.done;
    if (first) void navigator.storage?.persist?.().catch(() => false);
    return makeRecord(quiz);
  }

  async remove(record: QuizRecord) {
    const tx = (await this.db()).transaction(["quizzes", "progress", "reviewLog"], "readwrite");
    const id = record.quiz.id;
    const current = await tx.objectStore("quizzes").get(id);
    if (!current || makeRecord(current).version !== record.version) {
      await tx.done;
      throw new Error(conflict);
    }
    await tx.objectStore("quizzes").delete(id);
    for (const store of ["progress", "reviewLog"] as const) {
      for await (const cursor of tx.objectStore(store).index("quiz").iterate(id)) await cursor.delete();
    }
    await tx.done;
  }

  async reconcile(quizId: string, items: Item[]) {
    const tx = (await this.db()).transaction(["progress", "reviewLog"], "readwrite");
    const signatures = new Map(items.map((item) => [item.id, answerSignature(item)]));
    for await (const cursor of tx.objectStore("progress").index("quiz").iterate(quizId)) {
      if (signatures.get(cursor.value.itemId) !== cursor.value.answerSignature) await cursor.delete();
    }
    for await (const cursor of tx.objectStore("reviewLog").index("quiz").iterate(quizId)) {
      if (!signatures.has(cursor.value.itemId)) await cursor.delete();
    }
    await tx.done;
  }

  async progress(): Promise<Progress> {
    const tx = (await this.db()).transaction(["progress", "reviewLog", "settings"]);
    const [cards, reviews, settings] = await Promise.all([
      tx.objectStore("progress").getAll(), tx.objectStore("reviewLog").getAll(),
      tx.objectStore("settings").get(settingsKey),
    ]);
    await tx.done;
    return { cards, reviews, settings: settings ?? defaultSettings() };
  }

  async applyReviews(record: QuizRecord, operations: ReviewOperation[]) {
    await this.writeReviews(record, operations, true);
  }

  async writeReviews(record: QuizRecord, operations: ReviewOperation[], checkLocalQuiz: boolean) {
    const tx = (await this.db()).transaction(["quizzes", "progress", "reviewLog"], "readwrite");
    const cards = tx.objectStore("progress");
    const reviews = tx.objectStore("reviewLog");
    try {
      if (checkLocalQuiz) {
        const actual = await tx.objectStore("quizzes").get(record.quiz.id);
        if (!actual || makeRecord(actual).version !== record.version) throw new Error(conflict);
      }
      for (const { card, review, expectedLastReviewAt } of operations) {
        if (await reviews.index("operation").getKey(review.operationId) !== undefined) continue;
        const key = cardKey(card.quizId, card.itemId);
        const current = await cards.get(key);
        if ((current?.card.last_review ?? null) !== expectedLastReviewAt) throw new Error(conflict);
        await cards.put(card);
        await reviews.add(review);
      }
    } catch (error) {
      try { tx.abort(); } catch { /* The request may already have aborted the transaction. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
    await tx.done;
  }

  async saveSettings(settings: Settings) {
    await (await this.db()).put("settings", settings, settingsKey);
  }

  async backup(): Promise<Backup> {
    const tx = (await this.db()).transaction(stores);
    const [quizzes, cards, reviews, settings] = await Promise.all([
      tx.objectStore("quizzes").getAll(), tx.objectStore("progress").getAll(),
      tx.objectStore("reviewLog").getAll(), tx.objectStore("settings").get(settingsKey),
    ]);
    await tx.done;
    return { schemaVersion: 1, quizzes, cards, reviews, settings: settings ?? defaultSettings(), aiPreferences: this.ai.backupPreferences() };
  }

  async restore(backup: Backup) {
    const checked = parseBackup(JSON.stringify(backup));
    if (!checked) throw new Error(en.backupInvalid);
    await this.replace(checked, { quizzes: checked.quizzes, aiPreferences: checked.aiPreferences });
  }

  async replaceProgress(progress: Progress & { aiPreferences?: AiPreferences }) {
    const rollback = await this.replace(progress, { capture: true, aiPreferences: progress.aiPreferences });
    return async () => {
      if (!rollback) throw new Error(conflict);
      await this.replace(rollback.previous, { ifCurrent: rollback.current });
      rollback.rollbackAi?.();
    };
  }

  private async replace(progress: StoredProgress, options: { quizzes?: Quiz[]; capture?: boolean; ifCurrent?: string; aiPreferences?: AiPreferences }) {
    const tx = (await this.db()).transaction(stores, "readwrite");
    const quizzes = tx.objectStore("quizzes");
    const cards = tx.objectStore("progress");
    const reviews = tx.objectStore("reviewLog");
    const settings = tx.objectStore("settings");
    const snapshot = async (): Promise<StoredProgress> => {
      const [savedCards, savedReviews, savedSettings] = await Promise.all([
        cards.getAll(), reviews.getAll(), settings.get(settingsKey),
      ]);
      return { cards: savedCards, reviews: savedReviews, settings: savedSettings };
    };
    const jobs: Promise<unknown>[] = [tx.done];
    let rollbackAi: (() => void) | undefined;
    try {
      const previous = options.capture || options.ifCurrent !== undefined ? await snapshot() : undefined;
      if (options.ifCurrent !== undefined && JSON.stringify(previous) !== options.ifCurrent) throw new Error(conflict);
      if (options.aiPreferences) rollbackAi = this.ai.restorePreferences(options.aiPreferences);
      if (options.quizzes) {
        jobs.push(quizzes.clear());
        for (const quiz of options.quizzes) jobs.push(quizzes.add(quiz));
      }
      jobs.push(cards.clear());
      for (const card of progress.cards) jobs.push(cards.add(card));
      jobs.push(reviews.clear());
      for (const review of progress.reviews) jobs.push(reviews.add(review));
      jobs.push(progress.settings ? settings.put(progress.settings, settingsKey) : settings.delete(settingsKey));
      if (options.capture && previous) {
        const [, current] = await Promise.all([Promise.all(jobs), snapshot()]);
        return { previous, current: JSON.stringify(current), rollbackAi };
      }
      await Promise.all(jobs);
    } catch (error) {
      try { tx.abort(); } catch { /* The request may already have aborted the transaction. */ }
      await Promise.allSettled(jobs);
      rollbackAi?.();
      throw error;
    }
  }
}
