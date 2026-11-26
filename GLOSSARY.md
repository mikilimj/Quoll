# Quoll

Quoll is a local-first quiz and spaced-repetition study app. This glossary
defines the domain language shared by the browser build and the self-hosted
server.

## Language

**Quiz**:
A named collection of items owned by a user, or by the implicit Admin when auth
is off.
_Avoid_: Deck, test (when referring to the collection)

**Item**:
One question or flashcard inside a quiz.
_Avoid_: Question (when referring to flashcards too), card (when referring to
content rather than scheduling)

**Option**:
One selectable answer choice inside a single-choice or multi-select item.
_Avoid_: Answer (when referring to a choice)

**Flashcard**:
An item with a front and a back, studied by revealing the back and self-grading.
_Avoid_: Card (when referring to the item type)

**Card**:
The FSRS scheduling state for one item and one user.
_Avoid_: Flashcard (when referring to scheduling state)

**Study**:
The FSRS review mode that presents due and new cards in their native item format.
_Avoid_: Practice, review session

**Test**:
A graded run over objective items only, with a score and per-item review.
_Avoid_: Quiz (when referring to the run), exam

**Review**:
One recorded FSRS interaction with a card, including its rating and timestamp.
_Avoid_: Attempt, answer

**Rating**:
The FSRS grade for a review: Again, Hard, Good, or Easy.
_Avoid_: Score, mark

**Due card**:
A card whose scheduled review time has arrived.
_Avoid_: Overdue card

**New card**:
A card that has never been reviewed.
_Avoid_: Unseen card

**Daily limits**:
The maximum number of new cards and reviews a user chooses to see in one local
day.
_Avoid_: Quota (reserved for storage)

**Library**:
The set of quizzes visible to a user. It is private per user when auth is on and
shared with the implicit Admin when auth is off.
_Avoid_: Collection, workspace

**User**:
An account with a private library, progress, and AI settings when auth is on.
_Avoid_: Member, student

**Admin**:
The built-in account that owns the implicit library when auth is off and manages
users when auth is on.
_Avoid_: Owner, root, superuser

**Master password**:
The current password for a user; it remains valid until a pending password is
promoted.
_Avoid_: Real password, primary password

**Pending password**:
A temporary reset password that replaces the master only if used before it
expires.
_Avoid_: Reset token, temporary password

**AUTH**:
The environment-controlled mode that decides whether login is required. Off
means the implicit Admin; on means accounts are active.
_Avoid_: Auth toggle

**Session**:
A logged-in browser's authenticated access to a user account.
_Avoid_: Login token

**Local mode**:
Quoll running entirely in the browser with no account or server.
_Avoid_: Offline mode (offline is a separate property)

**Server mode**:
Quoll running on a self-hosted server with an optional shared library and
optional accounts.
_Avoid_: Hosted mode

**Browser-local**:
Data that belongs to one browser profile on one device and is not shared.
_Avoid_: Local storage (too general)

**Import**:
Validating a CSV and creating a quiz from it as one all-or-nothing operation.
_Avoid_: Upload

**AI generation**:
Producing a quiz CSV from source material with an external chatbot or the in-app
OpenAI-compatible integration.
_Avoid_: Auto-create

**Provider**:
The external AI service that receives prompts and, when the user chooses,
images.
_Avoid_: Backend

**URL image**:
An item image referenced by an external HTTPS URL; Quoll does not store the
image bytes in v1.
_Avoid_: Uploaded image

**Tag**:
A short label on a quiz used for filtering and search.
_Avoid_: Category, folder

**Backup**:
A portable export of quizzes, tags, settings, and FSRS state for restore.
_Avoid_: Snapshot (reserved for infrastructure-level database copies)
