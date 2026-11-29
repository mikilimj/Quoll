# Quoll

Quoll is a local-first, AI-assisted quiz and flashcard study app. It runs as a
static PWA on GitHub Pages with browser storage, or as a self-hosted Go binary
with a shared SQLite library and optional multi-user accounts.

There is no live multiplayer, no real-time play, and no gamification. Quoll is a
focused study tool: CSV import, AI-assisted authoring, FSRS spaced repetition,
and simple graded tests.

> Release candidate. Public launch is tracked in the release checklist.
>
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
| [Self-hosting guide](docs/SELF-HOSTING.md) | Install with Docker Compose or systemd, manage accounts, upgrade, and restore. |
| [Release guide](docs/RELEASING.md) | Build, verify, and publish release artifacts. |

## Stack

- **Web:** React + Vite + TypeScript, Tailwind CSS + Radix, `ts-fsrs`, Papa Parse,
  Zod, IndexedDB.
- **Server:** Go + SQLite, embedded SPA, Argon2id auth, AES-GCM AI credential
  storage.
- **Deploy:** GitHub Pages, Docker/GHCR, systemd install script, Caddy/Tailscale/
  Cloudflare Tunnel docs.

## Development

Use Node.js 26.13.1 ([`.node-version`](.node-version)), pnpm 12.23.0
([`web/package.json`](web/package.json)), and Go 1.27.4
([`server/go.mod`](server/go.mod)). With Node installed, install pnpm with
`npm install --global pnpm@12.23.0`.

From the repository root, install the web dependencies and run the web checks.

```sh
cd web
pnpm install --frozen-lockfile
pnpm lint
pnpm lint:docs
pnpm typecheck
pnpm test
```

Run `pnpm dev` from `web/` to start Quoll in local mode. `pnpm test`
runs both build commands and checks their asset paths. Run `pnpm build`
to build for `/` in `web/dist/`, or `pnpm build:pages` to build for `/Quoll/`
in `web/dist-pages/`.

From the repository root, run the Go checks and build the API-only binary.
The Go tests include the example CSV's header and row widths.

```sh
cd server
go vet ./...
go test ./...
go build -o bin/quoll ./cmd/quoll
```

Build the self-hosted app with embedded web assets and run the browser suites
from the repository root.

```sh
pnpm --dir web exec playwright install chromium
pnpm --dir web test:e2e
pnpm --dir web exec vite build --outDir ../server/internal/server/dist --emptyOutDir
(cd server && CGO_ENABLED=0 go build -tags webassets -o bin/quoll ./cmd/quoll)
QUOLL_E2E_SERVER=1 pnpm --dir web test:e2e
```

[CI](.github/workflows/ci.yml) runs the web, server, browser, and packaging
checks.

## Licence

[MIT](LICENSE)
