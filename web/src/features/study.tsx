import { useCallback, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { en } from "../app/en";
import { useResource, useTask } from "../app/hooks";
import { ErrorText, QuizBack, ReadingError } from "../app/parts";
import { gradeObjective, gradeTest, type ObjectiveAnswer, type ObjectiveItem } from "../domain/grading";
import { newUuid, type Item } from "../domain/quiz";
import {
  answerSignature, getStudyQueue, recentStudyItems, reviewCard, STUDY_REPEAT_GAP,
  type Rating, type ReviewOperation, type ReviewSource,
} from "../domain/scheduling";
import type { DataRepository, Progress, QuizRecord } from "../lib/repository";

type Screen = { record: QuizRecord; data: DataRepository };

function ItemPrompt({ item, heading, deferImage }: { item: Item; heading?: "h2" | "h3"; deferImage?: boolean }) {
  const Heading = heading ?? "h2";
  return <>
    <Heading className="review-prompt">{item.question}</Heading>
    {item.imageUrl && <>
      <p className="hint">{en.externalImage}</p>
      <img className="quiz-image" src={item.imageUrl} alt="" referrerPolicy="no-referrer" loading={deferImage ? "lazy" : "eager"} fetchPriority={deferImage ? "auto" : "high"} />
    </>}
  </>;
}

function AnswerControl({ item, answer, change, disabled = false }: {
  item: ObjectiveItem; answer?: ObjectiveAnswer; change: (answer: ObjectiveAnswer) => void; disabled?: boolean;
}) {
  const name = useId();
  if (item.type === "fill") return <label className="field">{en.answer}
    <input value={typeof answer === "string" ? answer : ""} disabled={disabled}
      onChange={(event) => change(event.target.value)} autoComplete="off" /></label>;

  return <fieldset disabled={disabled} className="choice-list">
    <legend>{en.answer}</legend>
    {item.type === "truefalse" ? [true, false].map((option) => <label className="choice" key={String(option)}>
      <input type="radio" name={name} checked={answer === option} onChange={() => change(option)} />
      {option ? en.yes : en.no}
    </label>) : item.options.map((option) => {
      const selected = Array.isArray(answer) ? answer as readonly string[] : [];
      return <label className="choice" key={option.id}>
        <input type={item.type === "multi" ? "checkbox" : "radio"} name={name}
          checked={item.type === "multi" ? selected.includes(option.id) : answer === option.id}
          onChange={(event) => change(item.type === "single" ? option.id : event.target.checked
            ? [...selected, option.id] : selected.filter((id) => id !== option.id))} />{option.text}
      </label>;
    })}
  </fieldset>;
}

function hasAnswer(answer: ObjectiveAnswer | undefined): answer is ObjectiveAnswer {
  if (typeof answer === "string") return Boolean(answer.trim());
  if (Array.isArray(answer)) return answer.length > 0;
  return typeof answer === "boolean";
}

function answerText(item: ObjectiveItem, answer: ObjectiveAnswer | undefined): string {
  if (!hasAnswer(answer)) return en.unanswered;
  if (typeof answer === "boolean") return answer ? en.yes : en.no;
  if (item.type === "fill") return String(answer);
  if (item.type === "truefalse") return String(answer);
  const ids = typeof answer === "string" ? [answer] : answer;
  return item.options.filter((option) => ids.includes(option.id)).map((option) => option.text).join(", ");
}

function correctText(item: ObjectiveItem) {
  if (item.type === "fill") return item.accepted.join(", ");
  if (item.type === "truefalse") return item.answer ? en.yes : en.no;
  return answerText(item, item.correct);
}

function operation(record: QuizRecord, progress: Progress, item: Item, rating: Rating, source: ReviewSource,
  operationId: string, started: number, now = new Date()) {
  return reviewCard({
    quizId: record.quiz.id, item, rating, source, operationId, elapsedMs: Math.max(0, now.getTime() - started),
    previous: progress.cards.find((card) => card.quizId === record.quiz.id && card.itemId === item.id
      && card.answerSignature === answerSignature(item)),
  }, now);
}

export function Study(screen: Screen) {
  const load = useCallback(() => screen.data.progress(), [screen.data]);
  const resource = useResource(load);
  const { quiz } = screen.record;
  return <section className="sections reading">
    <QuizBack id={quiz.id} title={quiz.title} /><h1>{en.study}</h1>
    {resource.value ? <StudySession {...screen} initial={resource.value} />
      : <ReadingError error={resource.error} retry={resource.retry} />}
  </section>;
}

function shuffledItems(items: Item[]) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

function StudySession({ record, data, initial }: Screen & { initial: Progress }) {
  const [progress, setProgress] = useState(initial);
  const [studyQuiz] = useState(() => ({ ...record.quiz, items: shuffledItems(record.quiz.items) }));
  const [recent, setRecent] = useState(() => recentStudyItems(record.quiz.id, initial.cards, new Date()));
  const [mode, setMode] = useState<"study" | "ahead" | "retry">("study");
  const [visited, setVisited] = useState<string[]>([]);
  const queue = getStudyQueue(studyQuiz, progress.cards, progress.reviews, progress.settings, new Date(), recent);
  const aheadItem = mode === "ahead" ? queue.studyAhead.find((item) => !visited.includes(item.id)) : undefined;
  const item = queue.due[0] ?? queue.newItems[0] ?? (mode === "retry" ? queue.retryDue : undefined) ?? aheadItem;

  if (!item) return <div className="surface stack empty">
    <img src={`${import.meta.env.BASE_URL}mascot.webp`} alt="" width="80" height="80" />
    <h2>{queue.retryDue ? en.recentQuestionsDue : en.caughtUp}</h2>
    {queue.retryDue
      ? <div><button type="button" className="button" onClick={() => setMode("retry")}>{en.studyRetry}</button></div>
      : <p>{en.noDue}</p>}
    {!queue.retryDue && queue.nextDueAt && <p className="muted">{en.nextDue} <time dateTime={queue.nextDueAt}>
      {new Intl.DateTimeFormat("en", {
        dateStyle: "medium", timeStyle: "short", timeZone: progress.settings.timeZone,
      }).format(new Date(queue.nextDueAt))}
    </time></p>}
    {mode !== "ahead" && queue.studyAhead.length > 0 && <div><button type="button" className="button" onClick={() => {
      setVisited([]);
      setMode("ahead");
    }}>
      {en.ahead}</button></div>}
  </div>;

  const lastReview = progress.cards.find((card) => card.quizId === record.quiz.id && card.itemId === item.id)?.card.last_review;
  return <StudyItem key={[item.id, lastReview].join(":")} item={item}
    prepare={(rating, operationId, started) =>
      operation(record, progress, item, rating, aheadItem ? "studyAhead" : "study", operationId, started)}
    save={(review) => data.applyReviews(record, [review])}
    next={async () => {
      setProgress(await data.progress());
      setRecent((current) => [item.id, ...current.filter((id) => id !== item.id)].slice(0, STUDY_REPEAT_GAP));
      if (aheadItem) setVisited((current) => [...current, item.id]);
      else setMode("study");
    }} />;
}

function StudyItem({ item, prepare, save, next }: {
  item: Item;
  prepare: (rating: Rating, operationId: string, started: number) => ReviewOperation;
  save: (review: ReviewOperation) => Promise<void>;
  next: () => Promise<void>;
}) {
  const [answer, setAnswer] = useState<ObjectiveAnswer>();
  const [shown, setShown] = useState(false);
  const [feedback, setFeedback] = useState<boolean>();
  const [operationId] = useState(() => newUuid());
  const [started] = useState(() => Date.now());
  const [pendingReview, setPendingReview] = useState<ReviewOperation>();
  const task = useTask();

  async function saveReview(rating: Rating) {
    const review = pendingReview ?? prepare(rating, operationId, started);
    setPendingReview(review);
    await save(review);
  }

  return <article className="surface sections">
    <ItemPrompt item={item} />
    {item.type === "flashcard" ? <>
      {!shown ? <div><button className="button primary" type="button" onClick={() => setShown(true)}>{en.reveal}</button></div>
        : <>
          <p className="feedback preserved">{item.back}</p>
          {item.explanation && <p className="preserved">{item.explanation}</p>}
          <div className="actions">
            {([1, 2, 3, 4] as const).map((rating) => <button className="button" key={rating} type="button"
              disabled={task.busy || (pendingReview !== undefined && pendingReview.review.rating !== rating)}
              onClick={() => void task.run(async () => {
                await saveReview(rating);
                await next();
              })}>{en.ratings[rating]}</button>)}
          </div>
        </>}
    </> : <>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!hasAnswer(answer) || feedback !== undefined) return;
        const grade = gradeObjective(item, answer);
        void task.run(async () => {
          await saveReview(grade.rating);
          setFeedback(grade.correct);
        });
      }}>
        <AnswerControl item={item} answer={answer} change={setAnswer}
          disabled={pendingReview !== undefined || feedback !== undefined || task.busy} />
        {feedback === undefined && <div><button className="button primary" type="submit"
          disabled={!hasAnswer(answer) || task.busy}>{en.submitAnswer}</button></div>}
      </form>
      {feedback !== undefined && <>
        <div className={`feedback stack ${feedback ? "good" : ""}`} aria-live="polite">
          <strong>{feedback ? en.correct : en.incorrect}</strong>
          {!feedback && <p>{en.correctAnswer} <span className="preserved">{correctText(item)}</span></p>}
          {item.explanation && <p className="preserved">{item.explanation}</p>}
        </div>
        <div><button className="button primary" type="button" disabled={task.busy}
          onClick={() => void task.run(next)}>{en.continue}</button></div>
      </>}
    </>}
    <ErrorText>{task.error}</ErrorText>
  </article>;
}

export function TestQuiz({ record, data }: Screen) {
  const [answers, setAnswers] = useState(new Map<string, ObjectiveAnswer>());
  const [submitted, setSubmitted] = useState<ReturnType<typeof gradeTest>>();
  const [started] = useState(() => Date.now());
  const [attempted, setAttempted] = useState(false);
  const operations = useRef<ReviewOperation[] | undefined>(undefined);
  const task = useTask();
  const { quiz } = record;
  const items = quiz.items.filter((item): item is ObjectiveItem => item.type !== "flashcard");
  if (!items.length) return <QuizBack id={quiz.id} title={quiz.title} />;

  function submit() {
    void task.run(async () => {
      setAttempted(true);
      const grade = gradeTest(quiz, new Map([...answers].filter(([, answer]) => hasAnswer(answer))));
      if (!operations.current && grade.items.some(({ rating }) => rating !== undefined)) {
        const progress = await data.progress();
        const now = new Date();
        operations.current = grade.items.flatMap(({ item, rating }) =>
          rating === undefined ? [] : [operation(record, progress, item, rating, "test", newUuid(), started, now)]);
      }
      if (operations.current?.length) await data.applyReviews(record, operations.current);
      setSubmitted(grade);
    });
  }

  return <section className="sections reading">
    <QuizBack id={quiz.id} title={quiz.title} /><h1>{submitted ? en.testResults : en.test}</h1>
    {submitted ? <>
      <p className="feedback good" role="status">{en.score(submitted.correct, submitted.total)}</p>
      <ol className="result-list">
        {submitted.items.map(({ item, answer, correct }) => <li key={item.id}>
          <article className="surface stack">
            <ItemPrompt item={item} deferImage />
            <strong>{correct ? en.correct : en.incorrect}</strong>
            <p>{en.yourAnswer} <span className="preserved">{answerText(item, answer)}</span></p>
            <p>{en.correctAnswer} <span className="preserved">{correctText(item)}</span></p>
            {item.explanation && <p className="preserved">{item.explanation}</p>}
          </article>
        </li>)}
      </ol>
      <div><Link className="button primary" to={`/quiz/${quiz.id}`}>{quiz.title}</Link></div>
    </> : <form className="sections" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <ol className="result-list inline-list">{items.map((item) => <li key={item.id}>
        <article className="surface stack">
          <ItemPrompt item={item} deferImage />
          <AnswerControl item={item} answer={answers.get(item.id)} disabled={attempted}
            change={(value) => setAnswers((current) => new Map(current).set(item.id, value))} />
        </article>
      </li>)}</ol>
      <ErrorText>{task.error}</ErrorText>
      <div><button className="button primary" type="submit" disabled={task.busy}>{en.submitTest}</button></div>
    </form>}
  </section>;
}
