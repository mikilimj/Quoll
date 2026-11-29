import type { Quiz } from "../domain/quiz";
import { en } from "../app/en";
import type { StudySettings, ReviewEntry, ReviewOperation, StoredCard } from "../domain/scheduling";
import type { AiPreferences } from "./ai";

export type Settings = StudySettings;
export type Progress = { cards: StoredCard[]; reviews: ReviewEntry[]; settings: Settings };
export type Backup = Progress & { schemaVersion: 1; quizzes: Quiz[]; aiPreferences?: AiPreferences };
export type QuizRecord = { quiz: Quiz; version: string };
export type QuizSummary = Pick<Quiz, "id" | "title" | "description" | "tags" | "createdAt" | "updatedAt"> & {
  itemCount: number;
};
export type QuizFilters = { search?: string; tag?: string; sort?: "updated" | "created" | "title" };

export interface QuizRepository {
  list(filters?: QuizFilters): Promise<QuizSummary[]>;
  get(id: string): Promise<QuizRecord | undefined>;
  save(quiz: Quiz, previous?: QuizRecord): Promise<QuizRecord>;
  remove(record: QuizRecord): Promise<void>;
}
export interface ProgressRepository {
  progress(): Promise<Progress>;
  applyReviews(record: QuizRecord, operations: ReviewOperation[]): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
}
export interface DataRepository extends QuizRepository, ProgressRepository {
  backup(): Promise<Backup>;
  restore(backup: Backup): Promise<void>;
}

export const conflict = en.progressConflict;
