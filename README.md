# Quoll

Quoll is a local-first, AI-assisted quiz and flashcard study app. It runs as a
static PWA on GitHub Pages with browser storage, or as a self-hosted Go binary
with a shared SQLite library and optional multi-user accounts.

There is no live multiplayer, no real-time play, and no gamification. Quoll is a
focused study tool: CSV import, AI-assisted authoring, FSRS spaced repetition,
and simple graded tests.

> **Status:** design agreed, implementation not started.  
> **Name:** Quoll is a working name and is not yet legally cleared.

## Planned features

- Single-choice, multi-select, true/false, fill-in-the-blank, and flashcard
  questions.
- One wide CSV format with a downloadable example for AI-assisted authoring.
- FSRS scheduling for every item; daily new/review limits.
- Study mode with auto-graded objective items and self-graded flashcards.
- Test mode over objective items, with score and per-item review.
- Tags, search, and sort; per-quiz CSV export and full JSON backup.
- GitHub Pages build with IndexedDB and offline PWA support.
- Self-hosted Go + SQLite binary with Docker, Compose, and systemd.
- Optional multi-user accounts with admin-created, private libraries.
- Optional in-app AI using an OpenAI-compatible endpoint.
- MIT licence.

## Documentation

| Document | Purpose |
|---|---|
| [Product & technical specification](docs/QUOLL-SPEC.md) | The complete design: architecture, schema, auth, deployment, testing, phases. |
| [Implementation plan](docs/IMPLEMENTATION-PLAN.md) | Build order, acceptance checks, and decisions to settle before each phase. |
| [Glossary](GLOSSARY.md) | Canonical domain language. |
| [Architecture decision records](docs/adr/) | Hard-to-reverse decisions and why they were made. |
| [Example quiz CSV](shared/examples/quoll-example.csv) | The schema AI should imitate. |

## Stack

- **Web:** React + Vite + TypeScript, Tailwind CSS + Radix, `ts-fsrs`, Papa Parse,
  Zod, IndexedDB.
- **Server:** Go + SQLite, embedded SPA, Argon2id auth, AES-GCM AI credential
  storage.
- **Deploy:** GitHub Pages, Docker/GHCR, systemd install script, Caddy/Tailscale/
  Cloudflare Tunnel docs.

## Repository status

The repository currently contains the design documentation, implementation plan,
and example CSV. Each implementation phase ends with a tested commit.

## Licence

[MIT](LICENSE)
