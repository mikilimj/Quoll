# Contributing to Quoll

Bug reports, documentation improvements, accessibility fixes, and code are
welcome. For a substantial behavior change, open an issue first so we can
agree on the problem and scope. Small fixes can go straight to a pull request.

## Set up a checkout

Use the versions pinned by the project:

| Tool | Version | Source of truth |
| --- | --- | --- |
| Node.js | 26.13.1 | [`.node-version`](.node-version) |
| pnpm | 12.23.0 | [`web/package.json`](web/package.json) |
| Go | 1.27.4 | [`server/go.mod`](server/go.mod) |

Node and pnpm are sufficient for browser-mode changes. Install Go for server
changes and self-hosted browser tests. Docker is only needed for container
checks. Packaging scripts use Bash and Linux tools including `curl`, `jq`,
`tar`, `sha256sum`, and `systemd-analyze`.

Create a branch from `main` for your changes.

```sh
git clone https://github.com/mikilimj/Quoll.git
cd Quoll
npm install --global pnpm@12.23.0
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

Open the URL printed by Vite. Development mode always uses browser storage;
starting the Go server separately does not switch Vite into server mode.

## Understand the three modes

| Mode | Quiz library | Study progress | AI credentials |
| --- | --- | --- | --- |
| Browser / Pages | IndexedDB | IndexedDB | Browser profile |
| Server, `AUTH=off` | Shared SQLite library | Each browser's IndexedDB | Browser profile |
| Server, `AUTH=on` | Private SQLite library per account | SQLite per account | Encrypted in SQLite |

Browser storage belongs to an origin, including its port. A library on
`localhost:5173` is separate from one on `localhost:4173`. Accounts are
admin-created; there is no public registration. See the [glossary](GLOSSARY.md)
and [storage decision](docs/adr/0001-hybrid-local-first-storage.md) before
changing persistence. Never assume that server mode means server-side progress.

## Find the code to change

| Location | Responsibility |
| --- | --- |
| `web/src/domain/` | Quiz validation, wide CSV, grading, FSRS and daily limits |
| `web/src/lib/repository.ts` | Data repository interface used by screens |
| `web/src/lib/browser.ts` | IndexedDB transactions, conflicts, browser progress |
| `web/src/lib/server.ts` | HTTP adapter and shared-mode coordination |
| `web/src/lib/backup.ts` | Portable backup validation and item references |
| `web/src/lib/ai.ts` | Browser-direct and account-proxy AI clients |
| `web/src/features/` | Library, editing, importing, Study, Test, settings, accounts |
| `web/src/app/` | Runtime mode, routes, English resources, common controls, PWA |
| `web/src/styles/app.css` | Shared visual styles and responsive behavior |
| `web/e2e/` | Playwright tests for all three modes |
| `server/cmd/quoll/` | Server entry point, healthcheck and Admin recovery |
| `server/internal/server/` | HTTP, authentication, SQLite, AI, backup and progress |
| `server/internal/server/migrations/` | Ordered database schema changes |
| `shared/` | Public JSON schema, examples and external AI instructions |
| `deploy/`, `scripts/`, `.github/workflows/` | Installation, packaging, CI and release |

Read the [specification](docs/QUOLL-SPEC.md) for the behavior you are changing
and the relevant [architecture decision](docs/adr/) before designing a fix.
The directory layout in the specification is illustrative; the table above
describes the current implementation.

## Run the self-hosted app from source

Build the web assets into the server's embedded directory, then build and run
the binary. Run these commands from the repository root:

```sh
pnpm --dir web exec vite build --outDir ../server/internal/server/dist --emptyOutDir
(cd server && CGO_ENABLED=0 go build -tags webassets -o bin/quoll ./cmd/quoll)
DATA_DIR="$PWD/.tmp/quoll-shared" AUTH=off server/bin/quoll
```

Open `http://127.0.0.1:8080`. Stop it with Ctrl+C. To test accounts instead,
use a separate disposable directory:

```sh
DATA_DIR="$PWD/.tmp/quoll-accounts" AUTH=on server/bin/quoll
```

The first start prints an Admin password once in the terminal. Sign in as
`Admin`, open **Users**, and create a learner account. Protect any saved logs.
Each restart preserves that directory's database and credentials. Read
[self-hosting](docs/SELF-HOSTING.md) for real deployments, recovery, and auth
transitions. Avoid using a personal library for development or restore tests.

Rebuild both web assets and the embedded binary after web changes. A plain
`go build` produces an API-only binary; it will not serve the app.

## Checks before a pull request

Run from the repository root:

```sh
pnpm --dir web lint
pnpm --dir web lint:docs
pnpm --dir web typecheck
pnpm --dir web test
(cd server && go vet ./... && go test ./...)
```

`pnpm test` builds both `/` and `/Quoll/` targets before running the unit and
build-path tests. For a focused domain test during development, use:

```sh
pnpm --dir web exec vitest run src/domain/scheduling.test.ts
```

Install Chromium once, then run browser flows:

```sh
pnpm --dir web exec playwright install chromium
pnpm --dir web test:e2e
pnpm --dir web exec vite build --outDir ../server/internal/server/dist --emptyOutDir
(cd server && CGO_ENABLED=0 go build -tags webassets -o bin/quoll ./cmd/quoll)
QUOLL_E2E_SERVER=1 pnpm --dir web test:e2e
```

Linux CI installs browser system libraries with
`pnpm --dir web exec playwright install --with-deps chromium`. Playwright
starts its own servers on ports 4173, 4174, and 4175 and creates disposable
server databases. Keep those ports free. To narrow a self-hosted test, add
`--project=auth-on --grep 'test name'`. Failure traces and results are written
under `web/test-results/`; inspect traces with
`pnpm --dir web exec playwright show-trace path/to/trace.zip`.

Self-hosted tests run with one worker because restore cases replace the same
shared library. Keep these cases serialized when adding test files.

For deployment changes, also run the package/container checks in the
[release guide](docs/RELEASING.md). CI runs those on Linux amd64 and arm64.
Physical iOS/Android install and update checks remain release checks; browser
emulation does not replace them.

## Make a dependable change

- For a bug, reproduce it before editing and add a regression test through
  the actual caller. Use a fixed clock for scheduling, isolated databases for
  storage, and mock providers for AI. Tests must not require a real API key.
- Keep quiz, card, and review writes atomic. Preserve operation IDs **and
  their complete payloads** across uncertain network retries. Preserve
  conflict detection when editing content or restoring a backup.
- Browser AI preferences use localStorage while quizzes and progress use
  IndexedDB. Restore validates first and conditionally rolls preferences back
  on failure. Those stores cannot commit atomically; a process interruption
  can leave preferences changed while the library is still unchanged.
- Keep the browser validator, Go validator, public JSON schema, CSV format,
  and examples compatible. Exercise both storage adapters when changing a
  stored format. Old backups must keep working when adding optional fields.
- Keep quiz text as plain text, validate external URLs, scope every account
  query by owner, and keep credentials out of responses, backups and logs.
  The documented one-time generated-password display is an intentional
  exception for host logs. See [SECURITY.md](SECURITY.md).
- Put English interface text in `web/src/app/en.ts`. Preserve semantic HTML,
  keyboard navigation, visible focus, mobile layouts, and reduced motion.
- Add a new numbered migration rather than editing a released migration.
  Test against a disposable existing database as well as a fresh one.
- Update user documentation for visible behavior changes. Update the
  specification for contract changes and an ADR for a lasting design choice.
  Keep changes focused; avoid unrelated renames or dependency updates.

## Report a bug or submit a pull request

In a bug report, include the revision, mode (`browser`, `AUTH=off`, or
`AUTH=on`), operating system/browser, minimal steps, expected result, and
actual result. Include a small sanitized CSV if it helps. Never attach a real
backup, AI key, password, session cookie, or raw network trace publicly.

For a pull request, explain the problem and resulting behavior, link the
issue when there is one, list the checks run, and include a screenshot for a
visible interface change. Describe any migration or compatibility concern.
Use a short conventional commit title, such as `fix: retain Study retries` or
`docs: clarify browser backups`.

## Common setup problems

- **No web page from the Go server:** build with `-tags webassets` after
  generating the embedded assets, as shown above.
- **A quiz seems missing:** check the origin, browser profile, runtime mode,
  account, and `DATA_DIR`. Each can select a different library.
- **The self-hosted tests cannot start:** stop any server on ports 4174/4175,
  check `server/bin/quoll` exists, and rebuild it after changes.
- **Browser AI fails:** providers need compatible request formats and CORS.
  Use the external chatbot CSV workflow or an authenticated self-hosted proxy.
- **A shared restore is unconfirmed:** a network failure can leave its server
  outcome unknown. Check the library and browser progress before retrying;
  keep the original backup.
