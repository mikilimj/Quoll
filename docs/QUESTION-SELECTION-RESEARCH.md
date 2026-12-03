# Question selection in Study mode

Keep FSRS due times and give recently answered questions a short gap before
they can appear again in Study. Start with three distinct intervening questions
when the quiz can supply them. If the remaining questions are all too recent,
finish the automatic pass and let the learner explicitly retry a due question.
Three is a starting point for Quoll to try.

## Why questions repeated in the original queue

The original Study selector recalculated the queue on Continue and took the
first due question, falling back to the first new question in quiz order.
[Original Study session](https://github.com/mikilimj/Quoll/blob/c4ff6c394ac552f53cbcbd683b99ea0f3f64d260/web/src/features/study.tsx#L92-L119)

The graded answer was saved before Continue. A browser test waited two
minutes on feedback after a miss, then answered the same question again while
new questions were available. Quoll's pinned
`ts-fsrs` version has default learning steps of one and ten minutes, and a
ten-minute relearning step. Even a correct answer can advance a new question
to another same-day learning step.
[Original browser test](https://github.com/mikilimj/Quoll/blob/c4ff6c394ac552f53cbcbd683b99ea0f3f64d260/web/e2e/browser.pw.ts#L60-L73),
[Scheduler setup](../web/src/domain/scheduling.ts#L1-L12),
[Dependency version](../web/package.json#L22),
[Pinned step defaults](https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/bb71e35/packages/fsrs/src/constant.ts),
[Quoll rating tests](../web/src/domain/scheduling.test.ts#L56-L73)

## How similar projects choose the next question

- **Anki** generally prioritizes a due intraday learning step ahead of ordinary
  reviews and new cards. Its display settings allow new cards before, mixed
  with, or after ordinary reviews. Its default review sort uses due date with
  randomized ties, and it offers an FSRS retrievability sort for backlogs.
  When only learning cards remain, its Learn Ahead setting determines whether
  they come up early or wait for their scheduled time. This gives Quoll a
  precedent for keeping learning times, review order, and early review as
  separate decisions. [Deck options](https://docs.ankiweb.net/manual/deck-options#display-order),
  [Learning steps](https://docs.ankiweb.net/manual/deck-options#day-boundaries),
  [Learn Ahead](https://docs.ankiweb.net/manual/preferences#scheduler)
- **RemNote** uses short, configurable learning and relearning steps with
  FSRS. In document practice, due cards come before new cards waiting in its
  import or generation queue. Learners can explicitly start with those new
  cards. This supports a review-first default while accounting for learners
  who open a quiz specifically to cover new material.
  [FSRS scheduler](https://help.remnote.com/en/articles/9124137-the-fsrs-spaced-repetition-algorithm),
  [Managing new cards](https://help.remnote.com/en/articles/16213222-managing-new-cards)
- **Mnemosyne** starts with scheduled reviews, then brings missed reviews into
  relearning. Its SM-2 selector avoids asking the same card twice in succession
  when it can find another card and has a fallback when only the same card
  remains. The skip rule transfers directly to Quoll's selector.
  [Queue stages](https://github.com/mnemosyne-proj/mnemosyne/blob/master/mnemosyne/libmnemosyne/schedulers/SM2_mnemosyne.py#L148-L181),
  [Next-card selection](https://github.com/mnemosyne-proj/mnemosyne/blob/master/mnemosyne/libmnemosyne/schedulers/SM2_mnemosyne.py#L310-L331)
- **Mochi** moves forgotten scheduled cards into a re-review queue. The outcome
  of that retry determines how Mochi handles the interval. Its explicit retry
  queue is a useful interaction model for Quoll, where each graded answer
  already updates FSRS immediately. [Mochi re-reviews](https://www.mochi.cards/docs/getting-started/reviewing-cards/#re-reviews),
  [Quoll Study spec](QUOLL-SPEC.md#131-study-mode-fsrs-review)
- **Quizlet Write** gives every question one appearance in its first round,
  then focuses the second round on misses. This is the closest example for
  written quiz practice. Its round structure prioritizes coverage and can make
  a learner wait through a long question set before attempting a miss again.
  [Quizlet Write mode](https://help.quizlet.com/hc/en-us/articles/360030990531-Studying-with-Write-mode)

In a controlled vocabulary-recall experiment, greater spacing between repeated
retrieval trials improved long-term retention compared with back-to-back
practice. The participants had already successfully recalled each item before
the spaced repetitions. Quoll's mix of question formats and retries after a
miss calls for evaluating the gap in Study itself.
[Karpicke and Bauernschmidt, 2011](https://learninglab.psych.purdue.edu/downloads/2011/2011_Karpicke_Bauernschmidt_JEPLMC.pdf)

## Recommended selector

1. Treat the FSRS due timestamp as the earliest automatic repeat. During a
   Study session, a question seen earlier in that session also needs three
   distinct other completed questions since its last appearance. Apply the gap
   after every rating, because a correct answer can also create a short step.
2. Choose the oldest due question that passes the gap, then an eligible new
   question. Shuffle new questions once per visit so reopening Study can give
   a learner a different starting question. New questions can fill the gap.
   An overdue question that passes the gap can return during a long session.
   Apply each daily limit to its own eligible candidates. For example, with
   one review remaining, a recently seen due question should leave room for
   the next eligible due question.
3. If all the due questions are waiting for a gap and new questions are
   exhausted, show that the pass is complete and offer an explicit retry of a
   due question within the review limit. If a repeat is due later, show when
   it is due. Keep Study ahead as the existing opt-in for future reviews.

For example, after a miss on A, the session can offer B, C, and D even if A
becomes due while its feedback is open. If A is due after D, it can return.
On a one-question quiz, the pass ends after A and a due retry is available by
choice. If several questions come due during the same session, they still
compete by due time once each question's gap is satisfied.

This changes presentation order and keeps answer grading, stored FSRS dates,
and the independent library-wide daily limits. It also lets a failed question
wait longer than its FSRS minimum when eligible alternatives are available.
Quoll can evaluate the change by checking how often a question repeats after
zero to two other prompts, how much of a quiz learners see, and how often
short quizzes reach the explicit retry state.
[Quoll Study and Test spec](QUOLL-SPEC.md#13-study-test-and-review)

## Reopening Study

The learner wanted a fresh order on each visit and continuity for each
question's progress. Study uses the saved FSRS cards to rebuild the queue.
The Study specification records how recent reviews carry over and when a
learner can retry a due question. [Study mode](QUOLL-SPEC.md#131-study-mode-fsrs-review)
