# Quoll implementation plan

Quoll’s first working slice is a learner importing a quiz in the browser,
studying an item, and seeing their progress after reload. Build on that flow
until the same app supports offline use on GitHub Pages and self-hosting with
either a shared library or private accounts.

The repository contains the specification, glossary, six architecture decision
records, and an example CSV. Phase 0 still needs its toolchain and CI setup.
The product contract, terminology, and original phase numbering come from the
[specification](QUOLL-SPEC.md), [glossary](../GLOSSARY.md), and [ADRs](adr/).

## Build order

| Phase | Demonstrable outcome | Blocked by |
| --- | --- | --- |
| 0 | A fresh clone can run the initial build and CI checks | None |
| 1 | The example CSV validates and round-trips, and objective grading feeds FSRS | 0 |
| 2 | A browser learner can author, import, study, test, and restore a backup offline | 1 |
| 3 | Two browsers can use one SQLite library with independent progress under `AUTH=off` | 2 |
| 4 | Admin-created users can log in, recover access, and keep private libraries and progress | 3 |
| 5 | A self-hoster can install, upgrade, back up, and restore Quoll from release artifacts | 4 |
| 6 | AI-generated CSV reaches the existing import preview through either credential path | 4 |
| 7 | The Pages app and Linux releases meet the v1 acceptance checks | 5, 6 |

Phase 5 and Phase 6 can proceed in parallel after Phase 4. Within each phase,
land the smallest complete user flow first and extend it with the remaining
behaviors. For each phase commit, run its gate below and rerun the existing
checks for affected modes. Use the conventional commit style in the
[specification](QUOLL-SPEC.md#25-implementation-phases-and-commits).

## Phase 0 · Build and CI baseline

- Pin Node, pnpm, and Go toolchains. Add a minimal React/Vite/TypeScript app
  and Go module following the repository layout in the spec. Commit lockfiles
  as dependencies are introduced. Document install, build, and test commands.
- Start CI with checks the scaffold can run. Add web lint, typecheck, tests, and
  build, plus Go vet, tests, and build. Verify the Pages build with `/Quoll/` as
  its base path and the self-hosted build from root.

**Gate.** The documented commands work from a fresh clone. CI runs those checks
on a pull request. The example CSV has the expected header and row widths.

## Phase 1 · Quiz format, grading, and scheduling

- Start with one single-choice item that round-trips through canonical Quiz JSON
  and the wide CSV. Extend the schema and fixtures to all five item types.
  Keep CSV, rating, and scheduling logic in TypeScript for both builds. Reuse
  the schema and fixtures to check Go API validation when it lands.
- Parse with Papa Parse and validate with Zod. Return row and field errors,
  duplicate-question warnings, and quiz tags for preview. Cover UTF-8/BOM,
  quoting and multiline fields, unknown headers, duplicate IDs, HTTPS image
  URLs, and the 5,000-row and 10 MB limits. Export through the same format.
- Implement exact set grading for multi-select and normalized fill-in matching
  with accepted variants. Exercise NFC, case, whitespace, and Polish `ł`/`Ł`
  alongside decomposable diacritics. Wrap pinned `ts-fsrs` with a controllable
  clock, UTC review timestamps, IANA time zones, and library-wide daily limits.
- Define the card reset on type or answer-shape changes and the cleanup of
  cards and review entries on item deletion. Make card and review persistence
  one operation so adapters can apply it atomically.

**Gate.** Unit tests cover the five types, CSV export/import, limits and rating
mapping. The shipped example passes the same validator as a user file. A CSV
fuzz smoke test and fixed-clock cases cover malformed input, midnight and DST.

## Phase 2 · Browser library, Study, Test, and offline backup

- Wire IndexedDB to the library, import preview, and Study with a single
  objective item first. Confirm that an invalid row blocks the entire import,
  a valid import opens the new quiz, and a review survives reload. Put the
  shipped example and schema on the import screen for external AI authoring.
- Add manual editing and reordering for all item types, quiz search, tag filter,
  sort, and per-quiz CSV export. Keep IDs stable across ordinary edits. Render
  quiz text literally and show the external image privacy notice.
- Extend Study to due and new cards, objective feedback, flashcard reveal and
  four ratings, configurable limits (20 new and 200 reviews by default), and
  the caught-up and study-ahead states. Build Test with editable answers,
  feedback on submission, a score and per-item review, and an atomic update
  of answered items. Hide Test for a quiz containing only flashcards.
- Add Settings and versioned JSON backup and restore for quizzes, settings,
  cards, and reviews. Validate the entire backup before writing. Use English
  translation resources and keyboard-accessible controls throughout.
- Add the Pages manifest, install affordance, scoped service worker and update
  prompt. Verify deep links under `/Quoll/`, use the storage persistence API
  after the first quiz, and explain storage eviction in the backup UI.

**Gate.** Playwright covers create, the five-type import, row error and no write,
Study, Test, and backup restore into a fresh browser profile. After an offline
reload the learner can open a quiz and record progress. An abandoned Test
leaves the review log untouched. Run axe and mobile viewport checks.

## Phase 3 · Shared self-hosted library

- Serve the SPA from an embedded Go build with `GET /api/config` and
  `GET /api/health`. Add SQLite migrations, foreign keys, WAL, busy timeout,
  and the implicit Admin. Scope quiz reads and writes by owner from the start.
  Keep API errors distinct from the SPA’s navigation fallback.
- Switch quiz CRUD, search, tag filtering, and sorting to the HTTP repository
  while retaining browser-local cards and reviews. Route the existing editor
  and CSV preview through server validation and a single create transaction.
  Reconcile browser progress when shared quiz content changes on another device.
- Wire auth-off backup to the shared library and the active browser’s progress.
  Apply the non-loopback bind guard and show an offline banner when the shell
  can load but the API is unreachable.

**Gate.** Go integration tests use a temporary SQLite database for migrations,
validation, restart persistence, and mode-specific endpoint availability. In
Playwright, two browser profiles see the same quiz edits and independent review
logs. Removing an item in one browser invalidates its progress in the other.
Startup refuses an auth-off non-loopback bind without the explicit override.

## Phase 4 · Private accounts and server-side progress

- Add `AUTH=on` login using Argon2id, hashed session tokens, secure cookie
  settings, CSRF and origin checks, and rate limits. Deliver a first end-to-end
  slice from Admin account creation through user login and private quiz access.
- Add Admin user management, pending-password promotion and expiry, quick
  regeneration, password change, and `quoll admin-reset`. Honor `ADMIN_PASSWORD`
  precedence. Promote a pending password and revoke other sessions in one DB
  transaction. Show generated passwords once at the documented surfaces.
- Store cards, review logs, limits, and time zone per account. Add single and
  batch review writes and account-scoped backup and restore. Resolve retries
  and concurrent writes so they cannot duplicate reviews or silently overwrite
  a newer card. Clear sessions on auth transitions. Preserve the inactive user
  libraries, progress, and credentials across a switch to `AUTH=off` and back.

**Gate.** Go and Playwright tests cover two accounts and separate devices,
progress synchronization, account isolation including Admin access, CSRF,
session revocation, pending expiry and replacement, CLI recovery, and the
full `off → on → off → on` sequence against the same database.

## Phase 5 · Deploy, upgrade, and restore

- Build non-root Docker images for Linux amd64 and arm64 with a persistent data
  volume and a binary healthcheck. Publish Compose on host loopback and explain
  the container bind and auth-off override. Document Caddy, Cloudflare Tunnel
  and Tailscale, including HTTPS, `PUBLIC_URL` and trusted proxies.
- Package checksum-verified Linux binaries and add a systemd unit and
  inspectable installer. Document upgrading after a consistent SQLite backup
  and restoring the data directory. Include the AI master key with operator
  backups once Phase 6 adds it.
- Wire the Pages build and tag workflows for GitHub Releases and GHCR. Build
  and smoke-test artifacts before enabling public app deployment and tagging
  v1 in Phase 7.

**Gate.** Verify Docker health, volume persistence, both auth modes, the bind
guard, systemd unit validation, installer dry run and checksum rejection.
Restore a consistent SQLite backup into a fresh data directory and run the
app against it. Verify built artifacts for both target architectures.

## Phase 6 · Optional in-app AI

- Connect browser-direct OpenAI-compatible generation for Pages and `AUTH=off`
  to the existing CSV preview. Keep the key browser-local. Provide the provider
  privacy notice, an attachment control, and the image setting. Keep the
  external AI flow available if browser CORS or provider capabilities differ.
- Add the authenticated proxy and encrypted per-account keys for `AUTH=on`.
  Apply the host and destination policy, forbid redirects, enforce request and
  response caps and timeouts, and redact auth and AI data from logs. Expose
  key presence in Settings and keep key values out of responses and user
  backups. Pass prompt, source, response and attachment data transiently.

**Gate.** A mock provider drives both paths through the same preview and manual
confirmation. Tests cover malformed CSV, blocked destinations, redirect
handling, size and timeout errors, image opt-out, credential isolation and
absence of secrets or images in logs and persisted data.

## Phase 7 · v1 release

- Run the full web, Go, Playwright, Docker, and restore suites across the three
  modes. Check keyboard navigation, visible focus, contrast, reduced motion,
  text scaling, and 44 px touch targets. Verify install, offline launch, and
  service worker updates on real iOS and Android devices.
- Measure the spec’s performance targets on documented hardware and fixtures.
  Aim for initial JS under 250 kB gzip, local API p95 under 100 ms, and cold
  start under two seconds. Record results and resolve release blockers.
- Verify installation, backups, credential recovery, and upgrade docs from a
  clean environment. Settle the public app name and release assets, deploy
  Pages, and verify the tagged downloads and GHCR images.

**Gate.** All preceding gates pass on the release revision. The Pages deep
link and offline Study flow work on the deployed base path. The checksummed
binary and container start successfully from the published artifacts.

## Decisions to settle before the affected work

These proposals clarify implementation details where the existing documents
leave choices open. Record the agreed behavior in the specification and fixtures
before it becomes part of a stored format or endpoint.

| Before | Decision | Proposed direction |
| --- | --- | --- |
| Phase 1 | CSV multi-select delimiter and row IDs | Use the quoted comma list `"A,C"` from §11.2 and align the example and prompt. Decide how arbitrary CSV row IDs and ID-preserving export map to canonical UUIDs. Add an ID round-trip fixture before publishing the importer. |
| Phase 2 | Test scoring, daily limits and retries | Specify how unanswered items affect the score, how Test reviews and study-ahead count toward subsequent queues, and how limit exhaustion interacts with new cards. Keep review logging for each answered item. Test double submission, midnight, and an item edited while a session is open. |
| Phase 2, then 3–4 | Backup restore and shared edits | Define replace/merge and collision behavior with a confirmation preview. Add the missing server restore contract for the active library. Decide how to recover from a failed auth-off restore across SQLite and IndexedDB, and how to reconcile browser-local cards with shared edits and deletions. Scope auth-on settings by account. |
| Phase 6 | Private provider endpoints | §12.3 describes an allowlist exception for private destinations. §21 and ADR 0005 say to deny them. Keep the auth-on proxy’s private-destination denial until the policy is resolved. Test against the agreed rule and document provider support by mode. |
| Phase 7 | Public app name and visuals | Use Quoll as the repository name. Resolve the working-name clearance, logo and PWA icons before the public app launch. |
