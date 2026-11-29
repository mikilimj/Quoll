import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { en } from "../app/en";
import { useTask } from "../app/hooks";
import { ErrorText, Tags } from "../app/parts";
import { maxQuizCsvBytes, parseQuizCsv, type CsvImportResult, type CsvIssue } from "../domain/csv";
import type { DataRepository } from "../lib/repository";
import exampleUrl from "../../../shared/examples/quoll-example.csv?url";
import schemaUrl from "../../../shared/schema/quiz-v1.schema.json?url";
import promptUrl from "../../../shared/examples/quoll-csv-prompt.txt?url";

export function ImportQuiz({ data, generator }: {
  data: DataRepository;
  generator?: (preview: (csv: string) => void) => ReactNode;
}) {
  const [title, setTitle] = useState("");
  const currentTitle = useRef("");
  const [csv, setCsv] = useState("");
  const [result, setResult] = useState<CsvImportResult>();
  const task = useTask();
  const navigate = useNavigate();

  function updateTitle(value: string) {
    currentTitle.current = value;
    setTitle(value);
  }

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    setResult(undefined);
    setCsv("");
    await task.run(async () => {
      if (file.size > maxQuizCsvBytes) throw new Error(en.tooLarge);
      try {
        setCsv(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
      } catch {
        throw new Error(en.badEncoding);
      }
      if (!currentTitle.current) updateTitle(file.name.replace(/\.csv$/i, "").slice(0, 200));
    });
  }
  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    task.setError("");
    setResult(parseQuizCsv(csv, title.trim()));
  }
  function generated(value: string) {
    setCsv(value);
    setResult(parseQuizCsv(value, currentTitle.current.trim()));
  }
  const validQuiz = result?.quiz;

  return <section className="sections reading">
    <div className="stack">
      <h1>{en.importCsv}</h1>
      <p>{en.csvHelp}</p>
      <div className="actions">
        <a className="button" href={exampleUrl} download="quoll-example.csv">{en.example}</a>
        <a className="button" href={schemaUrl} download="quiz-v1.schema.json">{en.schema}</a>
        <a className="button" href={promptUrl} download="quoll-csv-prompt.txt">{en.instructions}</a>
      </div>
    </div>
    <form onSubmit={preview} className="surface stack">
      <label className="field">{en.title}<input required maxLength={200} value={title}
        onChange={(event) => { updateTitle(event.target.value); setResult(undefined); }} /></label>
      <label className="field">{en.chooseCsv}<input type="file" accept=".csv,text/csv"
        onChange={(event) => void read(event)} disabled={task.busy} /></label>
      <label className="field">{en.pasteCsv}<textarea rows={8} required value={csv}
        onChange={(event) => { setCsv(event.target.value); setResult(undefined); }} /></label>
      <div><button className="button primary" type="submit" disabled={task.busy}>{en.preview}</button></div>
    </form>
    {generator?.(generated)}
    <ErrorText>{task.error}</ErrorText>
    {result && <div className="surface stack" aria-live="polite">
      <h2>{result.title || en.preview}</h2>
      <p>{result.itemCount} {result.itemCount === 1 ? en.item.toLowerCase() : en.items.toLowerCase()}</p>
      <Tags values={result.tags} />
      <Issues issues={result.errors} title={en.checkImport} errors />
      <Issues issues={result.warnings} title={en.warnings} />
      {validQuiz && <div><button type="button" className="button primary" disabled={task.busy}
        onClick={() => void task.run(async () => {
          const saved = await data.save(validQuiz);
          navigate(`/quiz/${saved.quiz.id}`);
        })}>{en.importQuiz}</button></div>}
    </div>}
  </section>;
}

function Issues({ issues, title, errors }: { issues: CsvIssue[]; title: string; errors?: boolean }) {
  return issues.length ? <div className={errors ? "error" : "notice"} role={errors ? "alert" : undefined}>
    <strong>{title}</strong>
    <ul className="inline-list">{issues.map((issue, index) => <li key={index}>
      {[issue.row ? `${en.row} ${issue.row}` : "", issue.field ?? "", issue.message].filter(Boolean).join(" — ")}
    </li>)}</ul>
  </div> : null;
}
