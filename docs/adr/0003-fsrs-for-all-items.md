# FSRS for all item types

Every item type is scheduled with FSRS via `ts-fsrs`. Objective items auto-grade
to `Good` or `Again`; flashcards use four-level self-grading. Test submissions
also update FSRS at submit time, and the default daily limits are 20 new / 200
reviews, configurable per user. The requirement was to deprioritise material the
learner knows, which fixed Leitner intervals cannot express. FSRS models
difficulty and stability and is the modern standard.

**Considered options:** fixed Leitner boxes (simple but not adaptive); SM-2
(adaptive but less accurate); custom streak-based intervals (simple but
hand-tuned). FSRS was chosen because the scheduling library is mature and the
product specifically needs weak-item prioritisation.

**Consequences:** card state and review-log schemas are part of the data model;
daily limits must be computed in the user's local timezone; editing an item's
type or answer shape resets its card; test mode becomes part of the scheduling
loop rather than a separate quiz-only feature.
