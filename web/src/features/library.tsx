import { useCallback, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { en } from "../app/en";
import { message, useResource, useTask } from "../app/hooks";
import { Confirm, downloadFile, ErrorText, ReadingError, Tags } from "../app/parts";
import { exportQuizCsv } from "../domain/csv";
import type { DataRepository, QuizFilters, QuizRecord } from "../lib/repository";

export function Library({ data }: { data: DataRepository }) {
  const [params, setParams] = useSearchParams();
  const search = params.get("search") ?? "";
  const tag = params.get("tag") ?? "";
  const order = params.get("sort");
  const sort = order === "title" || order === "created" ? order : "updated";
  const filters = useCallback(() => data.list({ search, tag, sort }), [data, search, tag, sort]);
  const allQuizzes = useCallback(() => data.list(), [data]);
  const all = useResource(allQuizzes);
  const current = useResource(filters);
  const tags = [...new Set(all.value?.flatMap((quiz) => quiz.tags))].sort((a, b) => a.localeCompare(b));
  if (tag && !tags.includes(tag)) tags.unshift(tag);

  function filter(name: keyof QuizFilters, value: string) {
    const next = new URLSearchParams(params);
    if (value && (name !== "sort" || value !== "updated")) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  }

  return <section className="sections">
    <div className="spread title-row">
      <h1>{en.library}</h1>
      <div className="actions">
        <Link className="button" to="/import">{en.importCsv}</Link>
        <Link className="button primary" to="/quiz/new">{en.createQuiz}</Link>
      </div>
    </div>
    <div className="control-grid">
      <label className="field search">{en.search}
        <input type="search" value={search} onChange={(event) => filter("search", event.target.value)} />
      </label>
      <label className="field">{en.tags}
        <select value={tag} onChange={(event) => filter("tag", event.target.value)}>
          <option value="">{en.allTags}</option>
          {tags.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="field">{en.sort}
        <select value={sort} onChange={(event) => filter("sort", event.target.value)}>
          <option value="updated">{en.newest}</option>
          <option value="created">{en.created}</option>
          <option value="title">{en.titleSort}</option>
        </select>
      </label>
    </div>
    {current.error || !current.value ? <ReadingError error={current.error} retry={current.retry} />
      : current.value.length > 0 ? <ul className="surface library-list">{current.value.map((quiz) =>
        <li className="library-row" key={quiz.id}>
          <div className="stack">
            <Link className="quiz-link" to={`/quiz/${quiz.id}`}>{quiz.title}</Link>
            {quiz.description && <p className="muted preserved">{quiz.description}</p>}
            <Tags values={quiz.tags} />
          </div>
          <p className="muted">{quiz.itemCount} {quiz.itemCount === 1 ? en.item.toLowerCase() : en.items.toLowerCase()}</p>
        </li>)}</ul>
      : search || tag ? <p>{en.noMatches}</p>
      : <div className="surface stack empty">
          <img src={`${import.meta.env.BASE_URL}mascot.webp`} alt="" width="80" height="80" />
          <h2>{en.emptyLibrary}</h2><p className="muted">{en.firstQuiz}</p>
        </div>}
  </section>;
}

export function QuizDetail({ record, data }: { record: QuizRecord; data: DataRepository }) {
  const { quiz } = record;
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const task = useTask();
  return <section className="sections reading">
    <Link to="/">{en.library}</Link>
    <div className="stack">
      <h1>{quiz.title}</h1>
      {quiz.description && <p className="preserved">{quiz.description}</p>}
      <Tags values={quiz.tags} />
    </div>
    <div className="actions">
      <Link className="button primary" to={`/quiz/${quiz.id}/study`}>{en.study}</Link>
      {quiz.items.some((item) => item.type !== "flashcard") &&
        <Link className="button" to={`/quiz/${quiz.id}/test`}>{en.test}</Link>}
      <Link className="button" to={`/quiz/${quiz.id}/edit`}>{en.edit}</Link>
      <button className="button" type="button" onClick={() => {
        try {
          downloadFile(
            `${quiz.title.replace(/[<>:"/\\|?*]/g, "_")}.csv`, exportQuizCsv(quiz), "text/csv;charset=utf-8",
          );
        } catch (error) { task.setError(message(error)); }
      }}>{en.exportCsv}</button>
    </div>
    <div className="surface stack">
      <h2>{en.items}</h2>
      <ol className="result-list inline-list">{quiz.items.map((item) =>
        <li className="preserved" key={item.id}>{item.question}</li>)}</ol>
    </div>
    <div><button type="button" className="button danger" onClick={() => setConfirm(true)}>{en.delete}</button></div>
    <ErrorText>{!confirm && task.error}</ErrorText>
    {confirm && <Confirm title={en.deleteQuestion} action={en.delete} busy={task.busy}
      detail={<ErrorText>{task.error}</ErrorText>}
      cancel={() => setConfirm(false)} confirm={() => void task.run(async () => {
        await data.remove(record);
        navigate("/");
      })} />}
  </section>;
}
