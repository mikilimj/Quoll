# Quoll

Quoll is an open-source study app for your own material. Create quizzes and
flashcards, review them with spaced repetition, and check what you remember
with graded tests.

**[Open Quoll in your browser](https://mikilimj.github.io/Quoll/)**

## Study your first quiz

1. Choose **Import CSV** and download the example from the import screen.
2. Give the quiz a title, select the file, and choose **Preview import**.
   Check the preview and choose **Import quiz**.
3. Open the quiz and choose **Study** for scheduled reviews or **Test** for a
   score and answer feedback. [Study and Test guide][study].

Use **New quiz** to write your own material. A quiz can combine flashcards
with single-choice, multiple-choice, true/false, and fill-in-the-blank
questions. You can also import questions from a spreadsheet or use an AI
provider to draft a CSV. [CSV import and export][csv] · [Optional AI][ai].
For an external chatbot, download the
[AI CSV guide](shared/examples/quoll-csv-prompt.txt).

## Use Quoll in your browser or on your own server

The browser app opens without an account. It saves your quizzes and study
progress in your browser profile for that site address. After loading the
app online, you can install it and study offline. [Installation guide][offline].

In **Settings**, choose **Download JSON backup** to keep a copy of your
quizzes and progress or move them to another browser. [Backup guide][backups].

Run Quoll on your own server for a shared quiz library or private accounts
that let learners access their own quizzes and progress across devices.
[Self-hosting guide](docs/SELF-HOSTING.md).

## Run the web app from source

Use the pinned Node.js and pnpm versions. [Set up a checkout][setup].

From the repository root, run the following commands and open the URL that
Vite prints.

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

The web app uses React and TypeScript. The self-hosted build embeds it in a Go
server backed by SQLite. [Build the self-hosted app][build] ·
[Run project checks][checks].

## Project links

- [Contributing guide](CONTRIBUTING.md)
- [Product specification](docs/QUOLL-SPEC.md) and
  [architecture decisions](docs/adr/)
- [Report a bug](https://github.com/mikilimj/Quoll/issues)
- [Report a security issue privately](SECURITY.md)
- [MIT license](LICENSE)

[study]: docs/USER-GUIDE.md#study-and-test
[csv]: docs/USER-GUIDE.md#import-and-export-csv
[ai]: docs/USER-GUIDE.md#optional-ai
[offline]: docs/USER-GUIDE.md#offline-use-and-installation
[backups]: docs/USER-GUIDE.md#back-up-and-move-your-library
[setup]: CONTRIBUTING.md#set-up-a-checkout
[build]: CONTRIBUTING.md#run-the-self-hosted-app-from-source
[checks]: CONTRIBUTING.md#checks-before-a-pull-request
