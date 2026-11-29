import { en } from "../app/en";
import type { Quiz } from "../domain/quiz";
import { answerSignature, type ReviewOperation } from "../domain/scheduling";
import { BrowserRepository } from "./browser";
import { createBrowserAiClient } from "./ai";
import { parseBackup } from "./backup";
import {
  conflict, type Backup, type DataRepository, type Progress, type QuizFilters, type QuizRecord,
  type QuizSummary, type Settings,
} from "./repository";

export type User = { id: string; username: string; role: "admin" | "user" };
export type RuntimeConfig = { mode: "server"; authEnabled: boolean; user: User | null; version: string };
export type Session = { user: User; csrfToken: string; envManaged: boolean };
export type RequestApi = (path: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function apiRequest(csrfToken?: string, expired?: () => void): RequestApi {
  return async (path, init) => {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    if (csrfToken && init?.method && init.method !== "GET") headers.set("X-CSRF-Token", csrfToken);
    let response: Response;
    try {
      response = await fetch(path, {
        ...init, headers, credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: init?.signal ?? AbortSignal.timeout(15_000),
      });
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      throw new Error(en.offline, { cause: error });
    }
    if (response.status === 401 && csrfToken) expired?.();
    return response;
  };
}

export async function assertResponse(response: Response) {
  if (response.ok) return;
  if (response.status === 412) throw new ApiError(response.status, conflict);
  const data = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  const message = data?.error?.message;
  throw new ApiError(response.status, typeof message === "string" ? message : en.notSaved);
}

const encoded = encodeURIComponent;
const quizPath = (id: string) => `/api/quizzes/${encoded(id)}`;
const body = (value: unknown) => JSON.stringify(value);
const match = (etag: string) => ({ "If-Match": etag });
function revision(response: Response) {
  const tag = response.headers.get("ETag");
  if (!tag) throw new Error(en.notSaved);
  return tag;
}

export class ServerRepository implements DataRepository {
  private readonly browser = new BrowserRepository();

  constructor(private readonly request: RequestApi, private readonly signedIn: boolean) {}

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.request(path, init);
    await assertResponse(response);
    return response.json() as Promise<T>;
  }

  async list(filters: QuizFilters = {}) {
    const query = new URLSearchParams();
    if (filters.search) query.set("search", filters.search);
    if (filters.tag) query.set("tag", filters.tag);
    if (filters.sort) query.set("sort", filters.sort);
    const suffix = query.size ? `?${query}` : "";
    return this.json<QuizSummary[]>(`/api/quizzes${suffix}`);
  }

  async get(id: string): Promise<QuizRecord | undefined> {
    const response = await this.request(quizPath(id));
    if (response.status === 404) {
      if (!this.signedIn) await this.browser.reconcile(id, []);
      return undefined;
    }
    await assertResponse(response);
    const quiz = await response.json() as Quiz;
    if (!this.signedIn) await this.browser.reconcile(quiz.id, quiz.items);
    return { quiz, version: revision(response) };
  }

  async save(quiz: Quiz, previous?: QuizRecord): Promise<QuizRecord> {
    const response = await this.request(previous ? quizPath(quiz.id) : "/api/quizzes", {
      method: previous ? "PUT" : "POST",
      body: body(quiz),
      ...(previous && { headers: match(previous.version) }),
    });
    await assertResponse(response);
    const saved = await response.json() as Quiz;
    if (!this.signedIn) {
      await this.browser.reconcile(saved.id, saved.items);
      if (!previous) void navigator.storage?.persist?.().catch(() => false);
    }
    return { quiz: saved, version: revision(response) };
  }

  async remove(record: QuizRecord) {
    await assertResponse(await this.request(quizPath(record.quiz.id), {
      method: "DELETE", headers: match(record.version),
    }));
    if (!this.signedIn) await this.browser.reconcile(record.quiz.id, []);
  }

  async progress(): Promise<Progress> {
    if (this.signedIn) return this.json<Progress>("/api/progress");
    const progress = await this.browser.progress();
    const ids = new Set([...progress.cards, ...progress.reviews].map(({ quizId }) => quizId));
    if (ids.size) {
      await Promise.all([...ids].map((id) => this.get(id)));
      return this.browser.progress();
    }
    return progress;
  }

  async applyReviews(record: QuizRecord, operations: ReviewOperation[]) {
    if (this.signedIn) {
      await assertResponse(await this.request("/api/progress/batch", { method: "POST", body: body({
        quizId: record.quiz.id, version: record.version, operations,
      }) }));
    } else {
      const current = await this.get(record.quiz.id);
      if (!current || current.version !== record.version) throw new Error(conflict);
      await this.browser.writeReviews(record, operations, false);
    }
  }

  async saveSettings(settings: Settings) {
    if (this.signedIn) {
      await assertResponse(await this.request("/api/progress/settings", { method: "PUT", body: body(settings) }));
    } else await this.browser.saveSettings(settings);
  }

  async backup(): Promise<Backup> {
    if (this.signedIn) return this.json<Backup>("/api/backup");
    const { quizzes } = await this.json<{ quizzes: Quiz[] }>("/api/backup");
    const progress = await this.browser.progress();
    const items = new Map(quizzes.flatMap((quiz) => quiz.items.map((item) =>
      [`${quiz.id}/${item.id}`, answerSignature(item)] as const)));
    return {
      schemaVersion: 1, quizzes, settings: progress.settings, aiPreferences: createBrowserAiClient().backupPreferences(),
      cards: progress.cards.filter((card) => items.get(`${card.quizId}/${card.itemId}`) === card.answerSignature),
      reviews: progress.reviews.filter((review) => items.has(`${review.quizId}/${review.itemId}`)),
    };
  }

  async restore(backup: Backup) {
    const checked = parseBackup(JSON.stringify(backup));
    if (!checked) throw new Error(en.backupInvalid);
    backup = checked;
    const before = await this.request("/api/backup");
    await assertResponse(before);
    const request: RequestInit = {
      method: "PUT", body: body(this.signedIn ? backup : { quizzes: backup.quizzes }), headers: match(revision(before)),
    };
    if (this.signedIn) {
      await assertResponse(await this.request("/api/backup", request));
      return;
    }
    const rollback = await this.browser.replaceProgress(backup);
    const result = await this.request("/api/backup", request).catch(() => undefined);
    if (result?.ok) return;
    const rejected = result && result.status >= 400 && result.status < 500 && result.status !== 408;
    try {
      await rollback();
    } catch (error) {
      throw new Error(rejected ? en.restoreConflict : en.restoreUnconfirmedConflict, { cause: error });
    }
    if (!rejected) throw new Error(en.restoreUnconfirmed);
    await assertResponse(result);
  }
}
