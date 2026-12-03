# Using Quoll

Quoll is a study app for your own material. You can write questions, import a
spreadsheet, or use optional AI to draft a CSV. An account and AI key are not
required for browser mode.

## Start with an example

1. Open Quoll and choose **Import CSV**.
2. Choose **Download example CSV** and save the file.
3. Enter a title, choose the downloaded file, and select **Preview import**.
4. Check the preview, then choose **Import quiz**.
5. Open **Study** to review items or **Test** for a graded run.

For your own quiz, choose **New quiz**, fill in the title and first item, and
mark the correct answer. Use **Add item** for more questions. Choose **Save
quiz** when finished. **Edit quiz** lets you change or reorder items later.

## Study and Test

**Study** shows due and new items within your daily limits. Answer an objective
item and choose **Check answer**. Quoll saves the review, shows feedback, and
offers **Continue**. For flashcards, choose **Reveal answer**, then rate how
well you remembered it: Again, Hard, Good, or Easy. Spaced repetition schedules
future reviews based on those results.

When you reopen Study, Quoll uses the saved progress for each item. It starts
with the oldest eligible review and shuffles new items once per visit. Before
an item repeats automatically, its review must be due and you must have
reviewed three other distinct items in that quiz. Reopening Study carries
over up to three items you reviewed in the last ten minutes for this spacing.
If only recently reviewed items are due, you can finish or choose **Retry a due
item**. If a review is scheduled for later, Quoll shows its due time.

The defaults are 20 new items and 200 reviews per day across the whole library.
Change them and your timezone in **Settings**. A blank limit means unlimited;
zero disables that category. When caught up, **Study ahead** lets you review
available material early.

**Test** includes objective items and leaves out flashcards. You can change
answers until **Submit test**. Unanswered items count as incorrect in the
score but do not create a review. Submitting saves reviews for answered items
and shows the score, your answers, and correct answers. Leaving before
submission does not change study progress.

## Import and export CSV

Download the example and **CSV instructions** from the import screen for the
current column names and rules. Save files as UTF-8 CSV, up to 10 MB and 5,000
items. A spreadsheet can export CSV; an external chatbot can produce it too.

Each row describes one item. Quote values containing commas or line breaks.
Use `|` between tags or accepted fill-in answers. Multiple-choice correct
options use a quoted comma list, such as `"A,C"`. Image URLs must use HTTPS.
The preview reports errors by row and field. Any invalid row blocks the
whole import; nothing is partially saved.

Every import creates a new quiz. It does not replace an existing quiz or
merge progress. **Export CSV** on a quiz preserves its item IDs. CSV cannot
preserve a literal `|` inside a tag or accepted answer; use a JSON backup for
lossless transfer.

## Optional AI

The external workflow works without configuring Quoll: download **CSV
instructions** and the example, give them and your source material to a
chatbot, then paste or import its CSV. Always check the preview and answers.

For in-app generation, configure the **Provider base URL**, **Model**, and
**API key** in Settings. Your provider may charge for generation. In browser
mode it must accept direct browser requests; a CORS error means that it may
not support that workflow. An authenticated self-hosted installation uses a
server proxy with an operator-controlled list of allowed providers.

Generating sends the prompt and source text to the provider. Images you
explicitly attach are also sent when **Send images to the AI provider** is
enabled. Turn it off to prevent attachments being sent. Quoll does not store
source images. Generated CSV still goes through preview and needs your
confirmation before it becomes a quiz.

Browser-mode keys are kept in that browser profile. Account keys are
encrypted on the self-hosted server. JSON backups exclude keys; after moving
to a new browser or account, enter the key again. Protect the key according
to your provider's instructions.

## Back up and move your library

In **Settings**, choose **Download JSON backup** regularly. This portable
file contains quizzes, study settings, progress, review history, and
non-secret AI preferences. It contains your study material, so keep it private.

To restore, choose the JSON backup, check the totals, then confirm **Restore
backup**. Restore replaces the current library, study settings, and progress;
it does not merge them. Download a backup of the destination first if you
need to keep its data. Old backups without AI preferences leave those
preferences unchanged.

After an interrupted restore, check the library and AI settings before retrying.

Per-quiz CSV exports contain quiz content, without study progress. A JSON
backup is the format to use when moving everything.

## Where your data lives

- **Browser mode:** data stays in the current browser profile and site
  address. There is no automatic sync to another browser or device.
- **Self-hosted shared library (`AUTH=off`):** everyone using the server sees
  the same quizzes; study progress belongs to each browser. A restore replaces
  the shared library for everyone and progress only in the restoring browser.
- **Self-hosted accounts (`AUTH=on`):** your library and progress follow your
  account across devices. The Admin creates accounts and helps reset access;
  the Admin cannot browse another user's library.

Browsers can evict local data under storage pressure. Clearing site data or
using a private window can remove it too. Keep downloaded backups even when
the app is installed. If a library seems empty, check the address, browser
profile, and signed-in account before restoring anything.

## Offline use and installation

In the built browser app, visit once online so the app can cache its files.
Choose **Install Quoll** in Settings or your browser's **Install** / **Add to
Home Screen** command. Browser-mode study and progress then work offline.
AI and external images still need a connection. Offline support is available
in built apps, including Pages, rather than the development server.

Self-hosted mode needs a connection to its server to read or save data, even
when its app shell was cached. Reconnect and choose **Try again** if the
server is unreachable. When **Update available** appears, finish your current
work before choosing **Reload to update**.

## Get help

For installation and account recovery, see [self-hosting](SELF-HOSTING.md).
For a bug, open a [GitHub issue](https://github.com/mikilimj/Quoll/issues) with
steps and your browser, app revision, and storage mode. Share a small sanitized
example rather than a personal backup. See [the security policy](../SECURITY.md)
for private reports involving credentials or access to another user's data.
