# Quoll — Product & Technical Specification

**Status:** Agreed design, pre-implementation  
**Date:** 2026-11-26  
**License:** MIT  
**Working name:** Quoll — not yet legally cleared (see [Risks](#26-risks-and-mitigations))

Quoll is a local-first, AI-assisted quiz and flashcard study app. It runs as a
static SPA on GitHub Pages with browser storage, or as a self-hosted Go binary
with a shared SQLite library and optional multi-user accounts. There is no live
multiplayer, no real-time play, and no gamification layer.

---

## Table of contents

1. [Summary](#1-summary)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [Users and use cases](#3-users-and-use-cases)
4. [Terminology](#4-terminology)
5. [Product principles](#5-product-principles)
6. [Decision log](#6-decision-log)
7. [Architecture overview](#7-architecture-overview)
8. [Deployment modes and storage matrix](#8-deployment-modes-and-storage-matrix)
9. [Domain model](#9-domain-model)
10. [Quiz JSON schema](#10-quiz-json-schema)
11. [CSV format](#11-csv-format)
12. [AI generation](#12-ai-generation)
13. [Study, Test, and Review](#13-study-test-and-review)
14. [Accounts and authentication](#14-accounts-and-authentication)
15. [Data model](#15-data-model)
16. [HTTP API](#16-http-api)
17. [Frontend architecture](#17-frontend-architecture)
18. [Backend architecture](#18-backend-architecture)
19. [Deployment](#19-deployment)
20. [PWA and mobile](#20-pwa-and-mobile)
21. [Security and privacy](#21-security-and-privacy)
22. [Testing](#22-testing)
23. [CI/CD and releases](#23-cicd-and-releases)
24. [Repository layout](#24-repository-layout)
25. [Implementation phases and commits](#25-implementation-phases-and-commits)
26. [Risks and mitigations](#26-risks-and-mitigations)
27. [Deferred and open questions](#27-deferred-and-open-questions)
28. [Appendix A — Example CSV](#appendix-a--example-csv)
29. [Appendix B — Example AI prompt](#appendix-b--example-ai-prompt)
30. [Appendix C — Environment variables](#appendix-c--environment-variables)
31. [Appendix D — FSRS state and rating mapping](#appendix-d--fsrs-state-and-rating-mapping)

---

## 1. Summary

Quoll lets a learner or small self-hosted group:

- Create quizzes manually, import them from a CSV, or generate the CSV with an AI.
- Study with FSRS spaced repetition across every question type.
- Take graded tests over objective question types.
- Keep everything local by default, or self-host a shared library with optional
  accounts.
- Install the Pages build as a PWA on iPhone and Android.

The application is deliberately a study tool, not a game. There are no timers,
streaks, points, power-ups, avatars, leaderboards, or live rooms.

## 2. Goals and non-goals

### Goals

- **Local-first by default.** No account or cloud service is required to use the
  app.
- **Free public hosting.** The SPA runs on GitHub Pages with IndexedDB storage.
- **Credible self-hosting.** One prebuilt Docker image or a single Linux binary
  serves the same app with a shared SQLite library.
- **Simple install.** `docker run`, `docker compose up`, or a Linux install
  script; no build toolchain on the user's machine.
- **AI-assisted authoring.** A documented CSV format and an optional
  OpenAI-compatible in-app integration.
- **Adaptive study.** FSRS prioritises weak material and deprioritises known
  material.
- **Open source.** MIT licence, public repository, reproducible builds.
- **Mobile-quality PWA.** Installable, offline-capable on Pages, usable on a
  phone.

### Non-goals for v1

- Live multiplayer, 1v1 challenges, lobbies, join codes, or real-time
  leaderboards. These are not planned.
- Timers, points, streaks, power-ups, avatars, memes, or classroom game modes.
- Local image uploads or image storage. Quiz images are external URLs only.
- Cloud sync on GitHub Pages.
- Email delivery, self-registration, OIDC/SAML, or multi-admin roles.
- Ordering, matching, hotspot, drawing, or open-ended manual-grading question
  types.
- Native mobile apps.
- Analytics or tracking.

## 3. Users and use cases

### Solo learner on GitHub Pages

Downloads or opens the Pages app, creates a quiz or imports a CSV, studies on
one device, installs the PWA, and exports a JSON backup. No account, no server.

### Solo self-hoster with a private server

Runs the Docker image on a home server or VPS with `AUTH=off`. Quizzes live in
SQLite and are shared across the devices they use; FSRS progress stays
browser-local per device. Uses Tailscale or a reverse proxy for private access.

### Small study group with accounts

Runs the Docker image with `AUTH=on`. The Admin creates a user for each person.
Each user has a private quiz library, private FSRS progress, and an encrypted
per-account AI key. The Admin can manage accounts but cannot read other users'
quizzes.

### Teacher/author with AI

Writes source notes and instructions, attaches source images to ChatGPT/Claude
or the in-app AI, asks for a CSV in the Quoll schema, then imports the result
with a validation preview.

## 4. Terminology

The canonical domain language lives in [`GLOSSARY.md`](../GLOSSARY.md). The most
important distinctions:

- **Quiz** is the collection; **item** is one question or flashcard; **card** is
  the FSRS scheduling unit for an item.
- **Study** is the FSRS review mode. **Test** is the graded objective-only mode.
- **Local mode** means the GitHub Pages build with IndexedDB. **Server mode**
  means the self-hosted Go build with SQLite.
- **Master password** is the current password; **pending password** is a
  temporary reset password that replaces it only when used before expiry.

## 5. Product principles

1. **Plain text in, plain text out.** Questions, answers, and explanations are
   plain text with line breaks. No HTML or embedded scripts.
2. **No silent data loss.** CSV import is preview + all-or-nothing. Invalid rows
   block the import and show exactly what is wrong.
3. **Local by default, explicit when shared.** Nothing leaves the device unless
   the user configures AI or exposes a self-hosted instance.
4. **Boring, dependable infrastructure.** SQLite, HTTP, a single binary, a
   volume, and a JSON backup.
5. **Quiet interface.** Focused typography, generous spacing, one clear action
   per screen. The Quoll mascot appears in empty states, onboarding, and
   results — not as decoration everywhere.

## 6. Decision log

| # | Decision | Rationale |
|---|---|---|
| D1 | Product name **Quoll** | Short, one syllable, real marsupial mascot. Existing software collisions (Quoll Writer, Quoll Intelligence) must be checked before a public launch. |
| D2 | Solo study only; no multiplayer ever | Removes real-time infrastructure, accounts-driven game state, and anti-cheat. |
| D3 | Hybrid storage: IndexedDB on Pages, SQLite on self-hosted | Pages has no backend; self-hosting needs a shared library. |
| D4 | React + Vite + TypeScript frontend; Go + SQLite backend in one binary | Best memory footprint and easiest systemd artifact; React is the most universal frontend. |
| D5 | Question types: single-choice, multi-select, true/false, fill-in, flashcard | Covers the requested study modes without extra interaction complexity. |
| D6 | Images are external HTTPS URLs only in v1 | Avoids storage, quota, compression, backup, and export complexity. Local uploads deferred. |
| D7 | Two study modes: **Study** (FSRS) and **Test** (graded objective only) | Clear separation; flashcards remain a study tool. |
| D8 | FSRS for all item types; objective auto-grade, flashcards self-grade; Test updates FSRS | Directly implements "prioritise what I don't know". |
| D9 | Default daily limits: 20 new, 200 reviews; configurable | Standard SRS pacing without overwhelming the learner. |
| D10 | One wide CSV, one row per question, all-or-nothing import | Spreadsheet- and AI-friendly; prevents partial imports. |
| D11 | Fill-in `match` column: `exact` (default) or `loose` | Per-question control over diacritics; `exact` keeps `żółw` distinct from `zolw`. |
| D12 | Library organisation: tags, search, sort; no folders | Simple and scalable; tags come from the CSV. |
| D13 | Multi-user accounts, off by default, admin-created, private libraries | Supports a small group without public registration or a cloud dependency. |
| D14 | `AUTH` is environment-only; Admin always exists | No confusing in-app toggle; predictable startup and recovery. |
| D15 | Pending-password reset model: old password survives until the new one is used | Prevents reset-button spam and lockout. |
| D16 | Progress: server-side per user when auth is on; browser-local when off/Pages | Matches the identity model and keeps auth-off mode simple. |
| D17 | AI: client-side keys when auth is off/Pages; encrypted per-account keys and server proxy when auth is on | No backend on Pages; encrypted at rest for accounts. |
| D18 | AI images: explicit attachment, global setting default on, never stored by Quoll | Images go directly to the provider (or pass through the proxy); no local media lifecycle. |
| D19 | External AI is always supported via the example CSV; in-app AI is optional | No key or provider is mandatory. |
| D20 | Backup: per-quiz CSV + full JSON (quizzes, tags, settings, FSRS state) | Portable interchange plus complete restore. |
| D21 | PWA for the Pages build; installable on iPhone/Android | Requested, and the local-first model fits offline use. |
| D22 | English UI, i18n-ready | Open-source default; Polish can be added later. |
| D23 | Focused study UI with Quoll mascot accents | Playful brand without edtech clutter. |
| D24 | Private-by-default self-hosting; refuse public + `AUTH=off` unless overridden | Safe default for a home server. |
| D25 | MIT licence | Maximum adoption and simplicity. |
| D26 | Phased implementation with tested commit gates | Reviewable history and recoverable milestones. |

## 7. Architecture overview

```mermaid
flowchart LR
  subgraph Browser
    SPA[React SPA]
    IDB[(IndexedDB)]
  end
  subgraph Server["Self-hosted Go binary"]
    API[HTTP API]
    DB[(SQLite)]
    FS[Embedded web assets]
  end
  Provider[OpenAI-compatible AI provider]

  SPA -->|Pages mode| IDB
  SPA -->|Server mode| API
  API --> DB
  API --> FS
  SPA -->|auth off: direct, key in browser| Provider
  API -->|auth on: proxy, encrypted key| Provider
```

### Browser build (GitHub Pages)

- Static React SPA.
- Quizzes and FSRS progress in IndexedDB.
- No accounts, no server, no server-side AI key.
- In-app AI calls the provider directly from the browser; the key stays in the
  browser's `localStorage`.
- PWA service worker caches the app shell for offline use.

### Self-hosted build (Docker or systemd)

- Go HTTP server with the SPA embedded in the binary.
- SQLite database in a persistent data directory.
- `AUTH=off`: implicit Admin, shared quiz library, browser-local progress,
  client-side AI.
- `AUTH=on`: login required, multiple users, private libraries, server-side
  progress, server-proxied AI with encrypted per-account keys.
- Reverse-proxy-friendly; no proxy bundled by default.

## 8. Deployment modes and storage matrix

| Capability | GitHub Pages | Self-hosted, `AUTH=off` | Self-hosted, `AUTH=on` |
|---|---|---|---|
| Quiz library | IndexedDB per browser | SQLite, shared | SQLite, private per user |
| FSRS progress | IndexedDB per browser | IndexedDB per browser/device | SQLite, per user |
| Accounts | None | None; implicit Admin | Login required; admin-created users |
| User management | Disabled | Disabled | Admin UI/API |
| Quiz images | External HTTPS URL | External HTTPS URL | External HTTPS URL |
| AI requests | Browser → provider | Browser → provider | Browser → Quoll server → provider |
| AI key at rest | Browser `localStorage` | Browser `localStorage` | Encrypted in SQLite per account |
| AI images | Browser → provider | Browser → provider | Browser → server → provider; not stored |
| Backup | JSON export | JSON export + SQLite file | JSON export per user + SQLite file |
| Public exposure | Public by definition | Refused unless override | Allowed; TLS strongly recommended |

### Mode selection

- The Pages build is compiled with `VITE_APP_MODE=browser` and embeds a runtime
  config: `{ mode: "browser", authEnabled: false }`.
- The Go server exposes `GET /api/config`, which returns the runtime mode,
  whether auth is enabled, the current user (if any), feature flags, and the
  server version. The SPA chooses its repositories from that response.
- The same SPA bundle is used in both modes; no separate codebase.

## 9. Domain model

### Quiz

A named collection of items, owned by a user (or by the implicit Admin when auth
is off). A quiz has a title, optional description, tags, and timestamps.

### Item

A single question or flashcard. Five types:

| Type | Interaction | Grading |
|---|---|---|
| `single` | Choose one option | Correct option = Good, else Again |
| `multi` | Choose one or more options | All-or-nothing; correct set = Good, else Again |
| `truefalse` | Choose true or false | Correct = Good, else Again |
| `fill` | Type an answer | Accepted answer = Good, else Again |
| `flashcard` | Reveal the back, self-assess | Again/Hard/Good/Easy |

Every item has a stable `id`, a prompt (`question`), an optional explanation, and
an optional external image URL. Flashcard items also have `back`.

### Card

The FSRS scheduling state for one item for one user. A card exists once the item
has been reviewed or introduced. Cards are stored separately from quiz content so
that editing a quiz does not destroy progress.

### Review

One FSRS interaction: a rating, timestamp, elapsed time, and the card state
before/after. Reviews form the audit trail used for scheduling and daily limits.

### Test

A graded run over the objective items in a quiz. Tests update FSRS when
submitted. Flashcards are excluded from Test mode.

## 10. Quiz JSON schema

The JSON schema is the canonical internal and backup format. The CSV is a
human/AI-friendly interchange format that maps onto it.

The [Quiz v1 JSON Schema](../shared/schema/quiz-v1.schema.json) describes the
portable structure. The [canonical example](../shared/examples/quoll-example.json)
contains all five item types. Validators also check the item ID and option
relationships described below.

```ts
type Quiz = {
  schemaVersion: 1;
  id: string;                 // UUID v4
  title: string;              // 1–200 chars
  description?: string;       // 0–2000 chars
  tags: string[];             // up to 20, each 1–50 chars
  items: Item[];              // 1–5000
  createdAt: string;          // ISO 8601 UTC
  updatedAt: string;          // ISO 8601 UTC
};

type Option = {
  id: string;                 // "A".."F"
  text: string;               // 1–500 chars
};

type BaseItem = {
  id: string;                 // UUID v4
  question: string;           // 1–2000 chars; flashcard front
  explanation?: string;       // 0–2000 chars
  imageUrl?: string;          // https:// only, max 2048
};

type SingleItem = BaseItem & {
  type: "single";
  options: Option[];          // 2–6
  correct: [string];          // exactly one option id
};

type MultiItem = BaseItem & {
  type: "multi";
  options: Option[];          // 2–6
  correct: string[];          // 2+ option ids
};

type TrueFalseItem = BaseItem & {
  type: "truefalse";
  answer: boolean;
};

type FillItem = BaseItem & {
  type: "fill";
  accepted: string[];         // 1+ accepted answers
  match: "exact" | "loose";   // default exact
};

type FlashcardItem = BaseItem & {
  type: "flashcard";
  back: string;               // 1–2000 chars
};

type Item =
  | SingleItem
  | MultiItem
  | TrueFalseItem
  | FillItem
  | FlashcardItem;
```

Rules:

- IDs are UUID v4 generated by the app when missing. Item IDs are unique within
  a quiz, ignoring case.
- Items are ordered as authored; the editor can reorder them.
- Option IDs are `A`–`F`, assigned consecutively in display order. Correct
  options must exist on the item and may appear only once in `correct`.
- `imageUrl` must be `https://`; no `data:` or `http:` URLs in v1.
- Text is plain text. Newlines are preserved; HTML is not rendered.
- Editing an item keeps its ID so progress survives. Changing an item's type or
  correct-answer shape resets that item's card for affected users.
- Deleting an item deletes its cards and review entries.
- Tags are unique and case-sensitive. They apply to the whole quiz.

## 11. CSV format

### 11.1 Columns

One header row, one row per item.

| Column | Required | Applies to | Rules |
|---|---|---|---|
| `id` | no | all | 1–128 chars when supplied and unique within the file. A UUID v4 is preserved. A blank or other ID gets a new UUID v4. |
| `type` | yes | all | `single`, `multi`, `truefalse`, `fill`, `flashcard`. |
| `question` | yes | all | 1–2000 chars; flashcard front. |
| `option_a`…`option_f` | conditional | `single`, `multi` | 2–6 non-empty options; each 1–500 chars. |
| `correct` | conditional | `single`, `multi`, `truefalse`, `fill` | See type rules below. |
| `back` | conditional | `flashcard` | 1–2000 chars. |
| `explanation` | no | all | 0–2000 chars. |
| `image_url` | no | all | `https://` URL, max 2048 chars. |
| `tags` | no | all | Pipe-separated; max 20; each 1–50 chars. Unioned to quiz tags. |
| `match` | no | `fill` | `exact` (default) or `loose`; ignored for other types. |

### 11.2 Type rules

| Type | `correct` value | Other requirements |
|---|---|---|
| `single` | One option letter, e.g. `A` | 2–6 options; exactly one correct. |
| `multi` | Two or more option letters in a quoted comma list, e.g. `"A,C"` | 2–6 options; all correct options listed; all-or-nothing scoring. |
| `truefalse` | `true` or `false` | Option columns ignored. |
| `fill` | Accepted answers separated by a pipe, e.g. `Warszawa\|Warsaw` | 1+ accepted answers; `match` controls diacritics. |
| `flashcard` | Empty | `back` is required; options ignored. |

When option columns have gaps, `correct` refers to the CSV column letters. The
importer compacts the options in column order and updates their IDs and answers
together. Tags are trimmed around `|` and combined in first-seen order.

### 11.3 Fill-in matching

- `exact` (default): trim, collapse internal whitespace, case-insensitive;
  diacritics are significant. `Żółw` matches `żółw` but not `zolw`.
- `loose`: also strips diacritics, so `zolw` matches `żółw`.
- Accepted variants are always available via the `|` separator.
- Matching uses Unicode NFC normalisation before comparison.

### 11.4 Encoding and limits

- UTF-8, optional BOM; comma-delimited; RFC 4180 quoting; quoted newlines
  allowed.
- Header row required; unknown columns are errors (catches typos).
- Maximum 5,000 item rows and 10,000,000 UTF-8 bytes per file, including any BOM.
- Duplicate `id` values inside a file are errors after trimming whitespace. UUID
  v4 comparison ignores case.
- Duplicate question text is a warning, not an error.
- The importer always creates a **new quiz**. Replacing or merging an existing
  quiz is deferred.

### 11.5 Import flow

1. Parse with a robust CSV library (Papa Parse).
2. Validate every row and build a preview: title, tags, item count, per-row
   errors, warnings.
3. If any row has an error, block the import and show the row number and field.
4. If all rows are valid, create the quiz as one transaction.
5. After import, show the new quiz; do not auto-start a test.

### 11.6 Export flow

- Per-quiz CSV uses the same columns and preserves item IDs. A later CSV import
  gets a new quiz ID and timestamps.
- Tags are joined with `|`; `match` is included for fill items.
- CSV cannot represent a literal `|` within a tag or accepted answer. Use a
  JSON backup to preserve those values.
- The full JSON backup is the canonical restore format and includes quizzes,
  tags, settings, FSRS card state, and review log.
- A version 1 backup contains the complete active library and progress. The
  restore screen previews the totals and asks for confirmation. Restore
  replaces the current library, settings, cards, and reviews after validating
  the complete file, including IDs and item references. AI credentials are
  excluded.
- The optional top-level `aiPreferences` contains `baseUrl`, `model`, and
  `sendImages`, without a key or key-presence metadata. Older backups without
  this field preserve current AI preferences. Existing keys remain bound to
  their provider origin when preferences are restored.

## 12. AI generation

Two paths, both producing a CSV that goes through the same preview and
all-or-nothing import.

### 12.1 External AI (always available)

- The app offers a downloadable example CSV
  ([`shared/examples/quoll-example.csv`](../shared/examples/quoll-example.csv))
  and the schema section above.
- The user writes their own prompt, attaches source material and pictures, and
  asks the AI to return only CSV.
- The user pastes/uploads the output into Quoll's import preview.
- This path works without a Quoll account, API key, or server.

### 12.2 In-app AI (optional, OpenAI-compatible)

Settings:

- Base URL (API root, e.g. `https://api.openai.com/v1`).
- Model name.
- API key.
- "Send images to the AI provider" global per-user setting, default **on**,
  with a clear privacy notice.

Behaviour:

- The user supplies a prompt, optional source text, and optional images.
- Quoll appends the CSV schema/example and asks for CSV-only output.
- The result is parsed and shown in the same import preview.
- No prompt, source, image, or response is stored by Quoll.
- `auth off` / Pages: the browser calls the provider directly. The key lives in
  `localStorage`; the Quoll server never sees it.
- `auth on` self-hosted: the server proxies the request. The key is stored
  encrypted per account and is never returned to the browser. Images pass
  through the proxy but are not written to disk or logs.

### 12.3 Provider compatibility

- OpenAI-compatible `POST {baseUrl}/chat/completions`.
- The proxy supports OpenAI-compatible cloud providers such as OpenAI,
  OpenRouter, and Groq. Browser-direct requests require the provider to accept
  the app's origin through CORS. The browser can also connect to a loopback
  provider such as Ollama or LM Studio. The external AI flow is available when
  provider capabilities or CORS settings prevent in-app generation.
- The authenticated server proxy requires HTTPS and an exact host listed in
  `AI_ALLOWED_HOSTS`. Every resolved address must be public. The proxy rejects
  private, link-local, and metadata destinations and pins the vetted address
  at connection time. It forbids redirects and limits request and response
  sizes and provider timeouts.

## 13. Study, Test, and Review

### 13.1 Study mode (FSRS review)

- Opening Study builds a fresh queue from saved per-item FSRS progress. The
  oldest eligible due card takes priority. Each visit shuffles the items once
  and uses that order for new cards and ties between equally due cards.
- During a visit, an automatic repeat requires the due time to have arrived
  and three other distinct items in the quiz to have been answered since the
  last review. Opening Study seeds this rule with up to three of the quiz's
  most recently reviewed items whose last review was less than ten minutes ago.
- If all remaining due items are waiting for that gap and no more new items
  are available, **Retry a due item** offers the oldest due item for an
  explicit review within the daily review limit. Show the next scheduled
  review time if another item is due later. An active Study ahead pass can
  finish its remaining future items before showing the retry action.
- Objective items (`single`, `multi`, `truefalse`, `fill`): the user answers, the
  app auto-grades, reveals the explanation, and maps `correct → Good`,
  `wrong → Again`.
- Flashcards: the user reveals the back and self-assesses with
  `Again / Hard / Good / Easy`.
- The card and a review-log entry are saved immediately.
- When nothing is due: show a calm "all caught up" state with the next due time
  and an optional "study ahead" action for cards with a future due time.
  Study ahead updates the card and records the review without using either
  daily limit.
- Daily limits are per user and default to 20 new / 200 reviews; both are
  configurable in Settings and can be disabled. The limits apply independently
  across the whole library. An item’s first review uses the new-card limit.
  Later reviews use the review limit. Both limits include reviews made in Test.

### 13.2 Test mode

- Includes only objective items: `single`, `multi`, `truefalse`, `fill`.
- No timer, no points, no streaks. Score is correct / total objective items,
  including unanswered items in the total.
- Answers can be changed before submission; no feedback during the test.
- On submit:
  - Show score and a per-item review with the user's answer, correct answer,
    and explanation.
  - Update FSRS for each answered item (`correct → Good`, `wrong → Again`) at
    one submission timestamp. Unanswered items produce no reviews.
  - Save the cards and their review entries in one operation. Retrying the same
    submission reuses the original review operation IDs. A concurrent change
    to an item’s answer or card requires starting a fresh submission.
  - Test attempt history is deferred.
- Abandoned tests do not affect FSRS.
- Flashcards are excluded; a quiz containing only flashcards has no Test mode.

### 13.3 FSRS implementation

- Use `ts-fsrs` in the frontend, pinned to a known version.
- Default parameters; desired retention 0.9 (UI for tuning is deferred).
- Timestamps are stored in UTC; daily limits are calculated in the user's local
  timezone (IANA timezone stored per user/device).
- Browser sign-in supplies its IANA timezone to initialize an account's study
  settings once. Later sign-ins preserve the account's saved timezone and limits.
- Card state and review log shapes are in [Appendix D](#appendix-d--fsrs-state-and-rating-mapping).
- Editing an item keeps its card. A type or correct-answer change resets the
  card and preserves its review log. Deleting an item clears both.

## 14. Accounts and authentication

### 14.1 Mode

`AUTH` is read **only from the environment**:

- `AUTH=off` (default): no login. Every request acts as the implicit Admin. The
  quiz library is shared. User-management and reset endpoints are disabled.
  Progress is browser-local. AI is client-side.
- `AUTH=on`: login required. Users are admin-created with private libraries.
  Progress is server-side per user. AI is proxied with encrypted per-account
  keys.

The UI may display the mode but cannot toggle it. Switching requires editing the
environment and restarting.

### 14.2 Admin

- The Admin user always exists.
- Default username: `Admin`, overridable with `ADMIN_USER`.
- `ADMIN_PASSWORD`, when set, always wins: it is applied on startup, the UI is
  read-only for that account while the env var is present, and reset is
  disabled for it.
- When `AUTH=off`, the Admin password is unused; no password is generated or
  printed.
- When `AUTH` changes from `off` to `on`, generate a new 10-character password
  (unless `ADMIN_PASSWORD` is set), make it the master immediately, print it
  once to the host console, and clear sessions.
- On a normal restart with `AUTH=on`, keep the existing Admin password.
- Normal users are preserved across auth transitions.

### 14.3 Users

- Admin-created only. No public registration.
- Username: 3–32 characters, letters/numbers/`.`/`_`/`-`, case-insensitive
  unique.
- New user: generate a 24-hour pending password, show it once in the admin UI
  and print it to the console. The user's first successful login promotes it to
  master.
- One Admin role in v1; all other users are regular users. Multi-admin is
  deferred.
- Admin capabilities: create, disable/enable, delete (with confirmation),
  reset password. The Admin cannot read another user's quizzes, progress, or AI
  key through the API.
- Disabling a user revokes their sessions immediately.

### 14.4 Sessions

- Random 256-bit token; stored as a SHA-256 hash in SQLite.
- Cookie: `quoll_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Secure` when the public URL is HTTPS; 30-day expiry.
- Session rotation on login, password change, and pending-password promotion.
- CSRF token bound to the session; required in `X-CSRF-Token` on state-changing
  requests.
- Logout deletes the session.

### 14.5 Password reset state machine

Each user has at most one `pending` password in addition to the `master`
password.

```text
                 reset (generate 10 chars)
   master ─────────────────────────────────► master + pending
      ▲                                          │
      │  pending expires                         │ login with pending
      └──────────────────────────────────────────┘
                                                 │
                                                 ▼
                                     pending promoted to master
                                     pending cleared
                                     other sessions revoked
```

Rules:

- Reset keeps the master password valid.
- Using the pending password to log in promotes it: the master is replaced, the
  pending record is deleted, and all other sessions are revoked.
- Expiry: Admin reset 5 minutes; normal-user reset 24 hours; quick regenerate
  5 minutes.
- "Regenerate quicker" replaces the existing pending password immediately; the
  old pending value stops working even if it has not expired.
- One pending per user; a new reset replaces it.
- Plaintext is shown once in the admin UI and printed once to the host console.
  Only Argon2id hashes are stored.
- Passwords are generated from an unambiguous 56-character alphabet; 10 chars.
- Rate limits prevent reset spam; the pending replacement and expiry bound the
  damage.
- When `AUTH=off`, reset and user-management endpoints are disabled.
- When the Admin is env-managed, reset is disabled; change `ADMIN_PASSWORD`
  instead.

### 14.6 Self-service password change

- Available to every logged-in user when `AUTH=on`.
- Requires the current master password.
- New password: 10–128 characters (no arbitrary complexity rules beyond length).
- Sets the new master, clears any pending password, revokes other sessions, and
  rotates the current session.
- Env-managed Admin: disabled in the UI; API returns `409`.

### 14.7 Lockout recovery

A host-shell command is the recovery path:

```bash
quoll admin-reset --user Admin [--quick]
```

It connects to the SQLite database, generates a pending password with the same
expiry rules, prints it once, and exits. If the Admin is env-managed, it refuses
and points at `ADMIN_PASSWORD`. The command requires local access to the data
directory.

### 14.8 Auth transitions and progress

- `off → on`: generate/print Admin master unless env-managed; preserve normal
  users; clear sessions; server-side progress becomes active; shared quizzes
  become the Admin's library; other users' libraries reappear.
- `on → off`: disable login and user management; clear sessions; the Admin's
  library becomes the shared library; other users' libraries and all server-side
  progress remain in SQLite but are inactive. Browser-local progress is used
  while off.
- Re-enabling auth restores the stored libraries and progress. Browser-local
  progress from the auth-off period is separate and is not merged automatically.
- AI keys: auth-on keys are retained but inactive while off; auth-off uses the
  browser key.

### 14.9 Public exposure guard

- Default bind: `HOST=127.0.0.1`.
- If `AUTH=off` and `HOST` is not a loopback address, the server refuses to start
  unless `ALLOW_INSECURE_PUBLIC=1`.
- This is a safety default, not a security boundary. The host port mapping and
  reverse proxy decide real exposure. Docker's official compose file publishes
  only `127.0.0.1`; its container bind is documented explicitly.
- Public deployments should use HTTPS via Caddy/Cloudflare Tunnel and either
  `AUTH=on` or a reverse-proxy auth layer.

## 15. Data model

### 15.1 Browser (IndexedDB)

Database `quoll`, versioned with migrations:

| Store | Key | Contents |
|---|---|---|
| `quizzes` | `id` | Quiz JSON |
| `progress` | `[quizId, itemId]` | FSRS card state |
| `reviewLog` | auto-increment | Review entries |
| `settings` | key | AI settings, FSRS limits, locale, theme, timezone |

The browser store is the source of truth on Pages and for progress when
self-hosted with `AUTH=off`.

### 15.2 Server (SQLite)

WAL mode, foreign keys on, busy timeout, embedded migrations.

```sql
CREATE TABLE schema_migrations (
  version    INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash        TEXT NOT NULL DEFAULT '',
  pending_hash         TEXT,
  pending_expires_at   INTEGER,
  role                 TEXT NOT NULL DEFAULT 'user', -- 'admin' | 'user'
  disabled             INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  csrf_hash     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  user_agent    TEXT,
  ip            TEXT
);

CREATE TABLE quizzes (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  tags_json     TEXT NOT NULL DEFAULT '[]',
  data_json     TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE progress (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quiz_id       TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  item_id       TEXT NOT NULL,
  fsrs_json     TEXT NOT NULL,
  due_at        INTEGER,
  last_review_at INTEGER,
  PRIMARY KEY (user_id, quiz_id, item_id)
);

CREATE TABLE review_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quiz_id       TEXT NOT NULL,
  item_id       TEXT NOT NULL,
  rating        INTEGER NOT NULL,
  reviewed_at   INTEGER NOT NULL,
  elapsed_ms    INTEGER NOT NULL,
  state_before  TEXT NOT NULL,
  state_after   TEXT NOT NULL,
  due_before    INTEGER,
  due_after     INTEGER,
  scheduled_days REAL,
  UNIQUE (user_id, quiz_id, item_id, reviewed_at)
);

CREATE TABLE ai_credentials (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  base_url      TEXT NOT NULL DEFAULT '',
  model         TEXT NOT NULL DEFAULT '',
  key_ciphertext BLOB,
  key_nonce     BLOB,
  key_version   INTEGER NOT NULL DEFAULT 1,
  send_images   INTEGER NOT NULL DEFAULT 1,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

Notes:

- `settings.auth_mode` records the last seen `AUTH` value so off→on transitions
  can be detected.
- Quiz items live inside `data_json`; metadata columns exist for listing/search.
- IDs are UUID v4; timestamps are Unix milliseconds in SQLite and ISO strings in
  JSON.
- Deleting a user cascades quizzes, progress, review log, sessions, and AI
  credentials. The UI requires confirmation and prefers disable for normal use.
- Editing an item keeps its ID; removed items cascade their progress on save.

## 16. HTTP API

Base path: `/api`. JSON in/out. Errors:

```json
{ "error": { "code": "validation_failed", "message": "…", "details": {} } }
```

### 16.1 Public endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Liveness/readiness, version, DB check. |
| `GET` | `/api/config` | Runtime mode, auth enabled, current user, feature flags, version. |
| `POST` | `/api/auth/login` | Log in; may promote a pending password. |
| `POST` | `/api/auth/logout` | Log out. |

### 16.2 Authenticated endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/auth/me` | Current user, CSRF token, env-managed flag. |
| `POST` | `/api/auth/password` | Self-service password change. |
| `GET` | `/api/quizzes` | List own quizzes (metadata, search/tag/sort). |
| `POST` | `/api/quizzes` | Create a quiz from validated JSON. |
| `GET` | `/api/quizzes/:id` | Full quiz JSON. |
| `PUT` | `/api/quizzes/:id` | Replace a quiz. |
| `DELETE` | `/api/quizzes/:id` | Delete a quiz. |
| `GET` | `/api/progress` | Own card states; optional `quizId`. |
| `PUT` | `/api/progress/settings` | Change the account’s daily limits and IANA time zone. |
| `PUT` | `/api/progress/:quizId/:itemId` | Upsert one card + review entry. |
| `POST` | `/api/progress/batch` | Submit a test's reviews atomically. |
| `GET` | `/api/ai/settings` | AI config without the key. |
| `PUT` | `/api/ai/settings` | Update base URL/model/key/send-images. |
| `POST` | `/api/ai/generate` | Proxy a provider request; returns CSV text. |
| `GET` | `/api/backup` | Full JSON backup for the current user. |
| `PUT` | `/api/backup` | Replace the active library and applicable server-side progress. |

Quiz detail and backup responses include an `ETag`. The editor and restore flow
use `If-Match` to avoid overwriting a newer revision. With `AUTH=off`, the
backup endpoint reads and replaces only the shared library. Quoll merges it
with the active browser’s progress on download. Restore saves browser progress
in one transaction before writing the shared library. Quoll rolls back the
browser changes after a server rejection or an unconfirmed server response,
provided the browser’s progress still matches the imported state. Quoll reports
an unconfirmed outcome and preserves concurrent browser changes.

### 16.3 Admin endpoints (`AUTH=on` only)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/admin/users` | List users. |
| `POST` | `/api/admin/users` | Create a user; returns a 24 h pending password once. |
| `PATCH` | `/api/admin/users/:id` | Disable/enable or rename. |
| `DELETE` | `/api/admin/users/:id` | Delete with confirmation. |
| `POST` | `/api/admin/users/:id/reset` | Generate a pending password; `quick=true` gives 5 min. |

When `AUTH=off`, `/api/admin/*` and reset endpoints return `404` or `403`; the
UI does not render them.

### 16.4 Mode-specific behaviour

- `auth off`: the server maps every request to the Admin; progress and AI
  endpoints return `404`/`409` and the SPA uses browser implementations.
- `auth on`: all endpoints except health/config/login require a session.
- CSRF token required on all `POST`/`PUT`/`PATCH`/`DELETE` except login.

## 17. Frontend architecture

### Stack

- React 19 + Vite + TypeScript.
- React Router for routes.
- React hooks for asynchronous data and local UI/session state.
- Shared CSS and semantic HTML controls, including accessible native dialogs.
- `ts-fsrs` for scheduling.
- Papa Parse for CSV; Zod for schema validation; native forms.
- `idb` for IndexedDB.
- Typed English resources in `web/src/app/en.ts`; user-facing interface text
  and custom validation messages belong in those resources. A translation
  runtime can be introduced when another locale is supported.

### Routes

| Route | Screen |
|---|---|
| `/` | Library: search, tag filter, sort, create/import. |
| `/quiz/:id` | Quiz detail and start actions. |
| `/quiz/:id/edit` | Item editor. |
| `/quiz/:id/study` | FSRS review session. |
| `/quiz/:id/test` | Test session. |
| `/import` | CSV preview and AI generation. |
| `/settings` | AI, FSRS limits, locale, backup. |
| `/admin/users` | Admin user management (`AUTH=on`). |
| `/login` | Login (`AUTH=on`). |

### Adapters

The SPA depends on interfaces, not direct storage:

- `QuizRepository`: `BrowserQuizRepository` (IndexedDB) or
  `ServerQuizRepository` (API).
- `ProgressRepository`: browser or server.
- `AiClient`: browser-direct or server-proxy.
- `AuthClient`: no-op or session-based.

The runtime config selects the implementations. Domain logic (CSV, FSRS,
validation) is pure TypeScript and shared by both.

### Design direction

- Focused study UI: warm off-white background, deep ink text, one calm accent
  (teal) plus a warm highlight for correct/attention states.
- Generous typography; question text is the largest element on the screen.
- Quoll mascot in empty states, onboarding, and result screens; not on every
  card.
- No timers, points, or streak counters.
- Mobile-first layouts; safe-area insets; thumb-reachable primary actions.
- WCAG 2.2 AA: keyboard navigation, visible focus, contrast, reduced motion.
- Dark mode is deferred but the token structure should allow it.

## 18. Backend architecture

- Go (current stable) with the standard `net/http` router and middleware.
- SQLite via `modernc.org/sqlite` (pure Go, no CGO) for a static binary.
- Embedded migrations.
- `embed.FS` serves the built SPA from the binary.
- Argon2id password hashing (`golang.org/x/crypto/argon2`).
- AES-256-GCM for AI keys.
- `log/slog` structured logs; request bodies for auth/AI are never logged.
- Security headers: CSP, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy`, `frame-ancestors 'none'`;
  HSTS when HTTPS.
- Health endpoint checks the DB.
- Graceful shutdown; WAL checkpoint on close.
- Static caching: hashed assets immutable; `index.html` and `sw.js` no-cache.
- SPA fallback to `index.html` for client routes.
- Single-process deployment; SQLite WAL + busy timeout is sufficient for a
  classroom-sized instance.

## 19. Deployment

### 19.1 GitHub Pages

- Workflow builds `web/` with `VITE_APP_MODE=browser` and the repository base
  path.
- Copies `index.html` to `404.html` for SPA routing.
- Deploys with `actions/deploy-pages`.
- PWA manifest and service worker scope match the base path.
- Public repository required on the free plan (or a Pro plan for private).

### 19.2 Docker

- Multi-stage build: pnpm web build → Go build with embedded assets → minimal
  runtime.
- Runtime: static/distroless, non-root, CA certificates, `/data` volume.
- `docker run` one-liner:

```bash
docker run -d --name quoll \
  -p 127.0.0.1:8080:8080 \
  -v quoll-data:/data \
  -e AUTH=on \
  ghcr.io/OWNER/quoll:latest
```

- The generated Admin password appears in `docker logs quoll`.
- `compose.yml` mirrors the one-liner and adds a healthcheck and
  `restart: unless-stopped`.
- The official compose publishes only `127.0.0.1`. The container binds
  `0.0.0.0`; auth-off local use requires `ALLOW_INSECURE_PUBLIC=1` and is
  documented explicitly.
- Multi-arch image: `linux/amd64`, `linux/arm64`.
- Healthcheck via `quoll healthcheck`.

### 19.3 systemd

- Install script downloads the release tarball, verifies the checksum, creates
  the `quoll` system user, `/var/lib/quoll`, and `/etc/quoll/quoll.env`, installs
  the unit, enables and starts it.
- Unit hardening: `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=strict`,
  `ProtectHome`, `ReadWritePaths=/var/lib/quoll`, `StateDirectory=quoll`.
- The generated Admin password is read with `journalctl -u quoll`.
- The script is downloadable and inspectable; no hidden `curl | bash` magic is
  required.

### 19.4 Reverse proxy

- The app supports `PUBLIC_URL` and trusted forwarded headers from configured
  proxies.
- Secure cookies when `PUBLIC_URL` is HTTPS.
- Documentation includes:
  - Caddy reverse proxy with HTTPS and optional basic auth.
  - Cloudflare Tunnel + Access for a home server without port forwarding.
  - Tailscale for private access.
- No reverse proxy is bundled by default. The app merely makes room for one.

### 19.5 Backups and upgrades

- User-level JSON backup from Settings.
- Admin/ops backup: stop the container or use SQLite `VACUUM INTO`; copy the
  data directory. Document the consistency command.
- Migrations run at startup. Back up before upgrading.
- `/api/health` exposes the app version for monitoring.

## 20. PWA and mobile

- `manifest.webmanifest`: name/short name Quoll, standalone display, theme and
  background colours, 192/512 icons, maskable icon, `start_url` and `scope`
  relative to the base path.
- iOS: `apple-touch-icon`, `apple-mobile-web-app-capable`, status bar style,
  `viewport-fit=cover`, safe-area insets.
- Android: `beforeinstallprompt` drives an install button; a fallback
  instructions sheet is shown.
- Service worker: precache the app shell; runtime cache for hashed assets;
  navigation fallback to `index.html`; explicit update prompt.
- Offline: Pages library, quizzes, progress, and review log work offline.
  Self-hosted mode caches the shell; API calls show an offline banner.
- Storage: request `navigator.storage.persist()` after the first quiz; warn about
  iOS eviction and recommend JSON backups.
- Touch targets ≥ 44 px; no hover-only controls; bottom-safe primary actions.
- Test with Playwright mobile emulation; real-device iOS/Android verification is
  a manual release check.

## 21. Security and privacy

### Threat model

- Public self-hosted instances are reachable by untrusted networks.
- Accounts can be compromised through weak or reused passwords.
- AI providers are external; prompts and images leave the device when the user
  chooses to use AI.
- Browser storage is not encrypted at rest beyond the OS/browser profile.

### Controls

- **Passwords:** Argon2id (64 MiB, 3 iterations, 2 lanes, 16-byte salt,
  32-byte key); PHC string storage.
- **Generated passwords:** 10 chars from an unambiguous alphabet; shown once;
  only hashes stored.
- **Sessions:** random 256-bit tokens, hashed at rest; HttpOnly, SameSite=Lax,
  Secure under HTTPS; 30 days; rotation and revocation.
- **CSRF:** session-bound token required on mutations; SameSite Lax; origin
  checks.
- **Rate limits:** 40 login attempts per IP and 10 per IP and username every
  15 minutes; reset per Admin; AI proxy per user; CSV/AI body size limits.
- **Public guard:** refuse `AUTH=off` on non-loopback bind without
  `ALLOW_INSECURE_PUBLIC=1`; document the Docker bind nuance.
- **AI keys:** AES-256-GCM at rest; master key from `QUOLL_SECRET_KEY` or a
  generated `data/secret.key` (0600). Losing the master key makes stored keys
  unrecoverable; users re-enter them.
- **AI proxy:** allowlisted hosts; deny private/link-local/metadata addresses;
  no redirects; timeouts; request/response caps; no body logging; no image
  persistence.
- **Rendering:** React text escaping; no `dangerouslySetInnerHTML`; plain text
  only; HTTPS-only image URLs; CSP restricts scripts/images/connect.
- **SQL:** prepared statements only.
- **Logs:** generated passwords are the only intentional secret in logs, printed
  once. AI bodies and passwords are otherwise never logged.
- **No analytics, no third-party scripts, no telemetry.**
- **External images** can track; the UI warns and uses
  `referrerpolicy="no-referrer"`.
- **Backups** contain quiz content and progress; protect the files and document
  storage permissions.

## 22. Testing

### Unit — web

- CSV parser/validator: all types, quoting, newlines, BOM, unknown columns,
  duplicate IDs, limits.
- Fill-in matcher: case, whitespace, NFC, Polish diacritics, `exact` vs `loose`,
  accepted variants.
- FSRS wrapper: grade mapping, daily-limit counts, card reset on type change.
- Quiz schema, tags aggregation, URL validation, import all-or-nothing.
- Backup export/import round-trip.

### Unit — server

- Password hashing/verification, generated password alphabet/length.
- Pending password state machine: expiry, replacement, promotion, session
  revocation, env-managed refusal.
- Auth transitions: off→on regeneration, on→off preservation, session clearing.
- Public guard; env precedence; config parsing.
- Session/CSRF/rate-limit middleware.
- AI key encryption/decryption; SSRF host validation; body limits.
- SQLite migrations and queries.

### Integration — server

- `httptest` with a temporary SQLite database.
- Auth off: shared library, browser-progress endpoints disabled.
- Auth on: login, private libraries, ownership checks, progress isolation,
  admin user management, pending reset flows.
- AI proxy against a mock provider; no image persistence; timeout/limit errors.
- Backup endpoint.

### E2E — Playwright

- Pages mode: create, import, study, test, backup, offline reload, PWA manifest.
- Server auth off: shared library, browser progress, no admin UI.
- Server auth on: admin creates user, pending password login/promotion, expiry
  (short env-configurable expiry in tests), private libraries, progress sync,
  password change, reset quick-regenerate.
- Public guard startup test.
- Mobile viewport and accessibility (axe).

### Non-functional

- Docker: build, run, volume persistence, restart, healthcheck, non-root,
  auth off/on, public guard, image size budget.
- systemd: `systemd-analyze verify`; install script in a temp prefix; rootless
  `systemd-run --user` when available.
- PWA: manifest/service-worker validation, offline, update prompt.
- Performance budgets: initial JS < 250 kB gzip (target), API p95 < 100 ms local,
  cold start < 2 s.
- CSV fuzz/property tests.

## 23. CI/CD and releases

### Pull requests

- Web: install, lint, typecheck, unit tests, build.
- Server: `go vet`, `go test ./...`, build.
- E2E: browser mode and server modes.
- Docker: build + smoke.
- Security: Dependabot/CodeQL optional but recommended.

### Main

- Deploy Pages.
- Publish an `edge` image (optional).
- Keep the full test suite green.

### Tags (`v*`)

- Build linux `amd64`/`arm64` binaries with checksums and a release notes entry.
- Publish multi-arch GHCR image tags (`latest`, `vX.Y.Z`, `sha-…`).
- Build provenance/SBOM if practical.

### Commit style

- Conventional commits.
- One commit per tested phase (see §25).
- No commit with failing tests.

## 24. Repository layout

```text
.
├── README.md
├── LICENSE
├── GLOSSARY.md
├── docs/
│   ├── QUOLL-SPEC.md
│   └── adr/
│       ├── 0001-hybrid-local-first-storage.md
│       ├── 0002-go-sqlite-single-binary.md
│       ├── 0003-fsrs-for-all-items.md
│       ├── 0004-optional-multi-user-auth.md
│       ├── 0005-ai-key-handling.md
│       └── 0006-wide-csv-schema.md
├── web/
│   ├── public/
│   ├── src/
│   │   ├── app/
│   │   ├── components/
│   │   ├── domain/
│   │   ├── features/
│   │   ├── lib/
│   │   ├── routes/
│   │   ├── stores/
│   │   └── styles/
│   ├── index.html
│   ├── package.json
│   └── vite.config.ts
├── server/
│   ├── cmd/quoll/
│   ├── internal/
│   │   ├── api/
│   │   ├── auth/
│   │   ├── config/
│   │   ├── db/
│   │   ├── server/
│   │   └── store/
│   ├── migrations/
│   └── go.mod
├── shared/
│   ├── schema/
│   └── examples/
│       └── quoll-example.csv
├── deploy/
│   ├── compose.yml
│   ├── quoll.service
│   ├── install.sh
│   └── Caddyfile.example
├── scripts/
└── .github/workflows/
```

Proposed stack details are implementation choices; the product decisions above
are the contract.

## 25. Implementation phases and commits

Every phase ends with its tests green and a commit.

| Phase | Deliverable | Test gate | Commit |
|---|---|---|---|
| 0 | Docs, repo scaffold, MIT, CI skeleton, toolchains | Markdown/CSV validation, build/lint smoke | `docs: add Quoll specification and repository scaffold` |
| 1 | Quiz schema, CSV parse/validate/export, fill matcher, FSRS wrapper | Web unit tests; CSV fixtures; fuzz smoke | `feat(domain): quiz schema, CSV import/export, and FSRS core` |
| 2 | Browser app: library, editor, import preview, Study/Test, backup, i18n, design, PWA | Web unit + Playwright browser mode; axe | `feat(web): local-first quiz library, study modes, and PWA` |
| 3 | Go server: config, SQLite, quiz API, embedded SPA, server adapters | Go unit/integration; Playwright auth-off | `feat(server): Go API, SQLite library, and server-mode SPA` |
| 4 | Auth: AUTH transitions, Admin, users, sessions, pending passwords, CLI, guard | Go tests; Playwright auth-on; lockout/reset tests | `feat(auth): optional multi-user accounts and pending password resets` |
| 5 | Docker, compose, systemd, install script, Caddy docs, GHCR/release CI | Docker smoke; systemd-analyze; install dry run | `feat(deploy): Docker, systemd, and release automation` |
| 6 | In-app AI: client and proxy, encrypted keys, image passthrough, SSRF guards | Mock-provider tests; E2E; size/SSRF tests | `feat(ai): external and in-app AI quiz generation` |
| 7 | Polish: accessibility, mobile PWA, performance, docs, security review | Full suite; Lighthouse/axe; manual mobile checklist | `docs: finalize self-hosting, AI, and backup guides` |

Phase 0 started with the documentation scaffold and ends with the build and CI
baseline.

## 26. Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Quoll name collision/trademark** | Check USPTO/EUIPO/UPRP and web/SEO before launch; fallback names: Quollin, Dunlin, Dunnock. Repo slug can be `quoll-app`. |
| Reset passwords in logs | Intentional one-time console + UI display; protect logs; CLI recovery; env override for the Admin. |
| AI master key loss | Document that stored API keys become unrecoverable and must be re-entered; back up the key with the data directory. |
| AI proxy SSRF | Host allowlist, private-IP denial, no redirects, timeouts, body caps, no auth-off proxy. |
| Malformed AI CSV | One documented schema, example file, preview, all-or-nothing import, row-level errors. |
| PWA storage eviction (iOS) | Request persistence, warn, JSON backup, keep exports simple. |
| SQLite backup inconsistency | Use `VACUUM INTO`/stop-and-copy; document; test restore. |
| Public self-host exposure | Private default, guard, TLS/reverse-proxy docs, strong Admin password, rate limits. |
| CORS/provider differences for client-side AI | Document supported providers; external-AI fallback always works; server proxy when auth is on. |
| Auth transition confusion | Explicit docs: server progress inactive while auth is off; browser progress separate; libraries hidden then restored. |
| Scope creep | Local images, folders, sharing, email/OIDC, multi-admin, attempts, live rooms are deferred. |
| Docker bind/public guard mismatch | Document the container bind vs host port mapping; official compose publishes loopback only. |
| Fill-in false negatives | Per-question accepted variants, `loose` mode, clear preview of matching rules. |
| External image link rot | URL-only accepted for v1; local image hosting deferred. |

## 27. Deferred and open questions

- Replacing or merging an existing quiz during import; v1 always creates a new
  quiz.
- Local image uploads: ~50 MB/account, heavy compression, filesystem or SQLite
  BLOB, ZIP export/import. Deferred to v2.
- Folder organisation; per-item tags.
- Sharing quizzes between users; read-only links.
- Test attempt history and "retry missed" convenience.
- FSRS desired-retention UI, parameter optimisation, and stats.
- Email delivery, self-registration, OIDC/SAML, multi-admin roles.
- Cloud sync on Pages.
- Markdown/rich text in questions; additional question types
  (ordering, matching, hotspot, open-ended).
- Polish translation; other locales.
- Dark mode.
- Automated backup scheduling.
- Account deletion/GDPR export (JSON export covers export; deletion UI is
  deferred).
- Formal trademark clearance for Quoll.
- GitHub owner/slug and custom domain.
- Final mascot/logo assets and colour tokens.

## Appendix A — Example CSV

The [example CSV](../shared/examples/quoll-example.csv) contains one row of each
item type and preserves their UUIDs on reimport. The multi-select row uses
`"A,C"` in `correct` and the flashcard row uses `Paris` in `back`.

## Appendix B — Example AI prompt

The [example AI prompt](../shared/examples/quoll-csv-prompt.txt) provides the
header and rules for every item type. Edit the source material, number of items,
difficulty, and topics before sending it to a provider.

## Appendix C — Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind address. |
| `PORT` | `8080` | HTTP port. |
| `DATA_DIR` | `/data` in Docker; `/var/lib/quoll` for systemd | SQLite + secret key. |
| `AUTH` | `off` | `off` or `on`; environment-only. |
| `ADMIN_USER` | `Admin` | Admin username; env-managed. |
| `ADMIN_PASSWORD` | unset | Admin master password; overrides DB and makes UI read-only. |
| `ALLOW_INSECURE_PUBLIC` | `0` | Permit `AUTH=off` on a non-loopback bind. |
| `QUOLL_SECRET_KEY` | generated `data/secret.key` | Base64 32-byte AES key for AI credentials. |
| `PUBLIC_URL` | unset | Canonical HTTPS URL; controls secure cookies. |
| `TRUSTED_PROXIES` | unset | CIDRs allowed to set forwarded headers. |
| `AI_ALLOWED_HOSTS` | `api.openai.com,openrouter.ai,api.groq.com` | Proxy allowlist. |
| `AI_MAX_IMAGE_MB` | `20` | Combined decoded image cap (1–20 MiB). |
| `AI_TIMEOUT_SECONDS` | `120` | Provider timeout (1–120 seconds). |
| `SESSION_DAYS` | `30` | Session lifetime. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |

## Appendix D — FSRS state and rating mapping

`ts-fsrs` card state stored in JSON:

```ts
type CardState = {
  due: string;            // ISO 8601 UTC
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps?: number;
  state: "New" | "Learning" | "Review" | "Relearning";
  last_review?: string;   // ISO 8601 UTC
};
```

Review log:

```ts
type ReviewEntry = {
  id?: number;
  operationId: string;   // UUID v4, stable across retries
  quizId: string;
  itemId: string;
  rating: 1 | 2 | 3 | 4;  // Again, Hard, Good, Easy
  source: "study" | "test" | "studyAhead";
  reviewedAt: string;
  elapsedMs: number;
  stateBefore: CardState["state"];
  stateAfter: CardState["state"];
  dueBefore?: string;
  dueAfter?: string;
  scheduledDays?: number;
};
```

The adapter applies the card and review together. It uses the prior review
timestamp to detect concurrent writes and the operation ID to recognise retries.
The stored answer signature lets a browser recognise shared-library edits that
invalidate its card.

```ts
type StoredCard = {
  quizId: string;
  itemId: string;
  answerSignature: string;
  card: CardState;
};

type ReviewOperation = {
  card: StoredCard;
  review: ReviewEntry;
  expectedLastReviewAt: string | null;
};
```

Mapping:

| Event | Rating |
|---|---|
| Objective correct | Good (3) |
| Objective wrong | Again (1) |
| Flashcard self-grade | Again/Hard/Good/Easy (1–4) |
| Test correct | Good (3) at submission |
| Test wrong | Again (1) at submission |

Review log entries are the source of truth for both daily limits. The current
local day is determined in the configured IANA time zone.

---

*This document is the shared understanding from the design interview. Changes to
the product contract should update this file and, for hard-to-reverse decisions,
add an ADR in [`docs/adr/`](adr/).*
