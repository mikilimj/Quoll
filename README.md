# Quoll

Quoll helps you study with quizzes and flashcards. Create your own questions,
import a CSV, or optionally ask an AI provider to draft one. Study uses spaced
repetition to decide what to review next; Test gives you a score and explains
the answers.

**[Open Quoll in your browser](https://mikilimj.github.io/Quoll/)** — no
installation or account required. See the [user guide](docs/USER-GUIDE.md) to
get started. Your library and progress stay in your browser profile.

- Five item types: single choice, multiple choice, true/false, fill in the
  blank, and flashcards.
- Works offline in browser mode, with no account or AI subscription required.
- Export quizzes as CSV and keep your library and progress in JSON backups.
- Self-host on Linux for a shared library or private accounts across devices.
- No analytics, advertising, or telemetry. [MIT licensed](LICENSE).

> **Release candidate:** stable self-hosted downloads are not yet announced.
> Quoll is a working name; see the [release checklist](docs/RELEASING.md).

## Try it on your computer

Install Git, Node.js 26.13.1, and pnpm 12.23.0. No Go, Docker, database setup,
or AI key is needed for browser mode.

```sh
npm install --global pnpm@12.23.0
git clone https://github.com/mikilimj/Quoll.git
cd Quoll
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

Open the local address Vite prints, usually `http://localhost:5173`. Choose
**Import CSV**, download the example, give it a title, and preview and import
it. Open **Study** or **Test** to begin. You can also choose **New quiz** to
write your own questions.

The development server is for trying and changing the app. For an installable
offline build, run `pnpm --dir web build:pages`, then
`pnpm --dir web exec vite preview --mode pages --outDir dist-pages` and open
the printed address under `/Quoll/`.

Your browser-mode data stays in that browser profile and web address. Clearing
site data removes it. Download a JSON backup from **Settings** before changing
devices, browsers, addresses, or installations.

## Use and host Quoll

| I want to… | Start here |
| --- | --- |
| Learn Study, Test, CSV import, AI, and backups | [User guide](docs/USER-GUIDE.md) |
| Try a ready-made quiz | [Example CSV](shared/examples/quoll-example.csv) |
| Ask an external chatbot to write a CSV | [CSV instructions](shared/examples/quoll-csv-prompt.txt) |
| Run a shared or account-based installation | [Self-hosting guide](docs/SELF-HOSTING.md) |
| Build or change the app | [Contributing guide](CONTRIBUTING.md) |
| Report a bug or suggest an improvement | [GitHub issues](https://github.com/mikilimj/Quoll/issues) |
| Report a security problem privately | [Security policy](SECURITY.md) |

AI is optional. Browser mode connects directly to your chosen provider, which
may charge for use and must allow browser requests. Account mode uses the
self-hosted proxy. Prompts, source text, and images you attach go to that
provider. External item images also contact their original websites.

## For contributors

The web app uses React, TypeScript, Vite, IndexedDB, Zod, Papa Parse, and
`ts-fsrs`. The self-hosted app uses Go and SQLite and embeds the web build in
one binary. The [contributing guide](CONTRIBUTING.md) covers setup, the three
storage modes, where to change code, tests, and pull requests.

| Project document | Purpose |
| --- | --- |
| [Specification](docs/QUOLL-SPEC.md) | Product behavior, formats, authentication, and limits |
| [Implementation plan](docs/IMPLEMENTATION-PLAN.md) | Build phases and acceptance checks |
| [Glossary](GLOSSARY.md) | Shared names for domain concepts |
| [Architecture decisions](docs/adr/) | Decisions and their tradeoffs |
| [Quiz JSON schema](shared/schema/quiz-v1.schema.json) | Portable quiz format |
| [Release guide](docs/RELEASING.md) | Packaging, publication, and outstanding release checks |
| [Branch review](docs/REVIEW-2026-11-29.md) | Fixed findings, regression evidence, and verification limits |

[CI](.github/workflows/ci.yml) checks the web, Go server, browser flows, and
Linux packaging. See [CONTRIBUTING.md](CONTRIBUTING.md#checks-before-a-pull-request)
for the commands to run locally.
