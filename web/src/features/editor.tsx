import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { en } from "../app/en";
import { useTask } from "../app/hooks";
import { ErrorText } from "../app/parts";
import { quizSchema, newUuid, type Item, type OptionId } from "../domain/quiz";
import type { DataRepository, QuizRecord } from "../lib/repository";

const letters: OptionId[] = ["A", "B", "C", "D", "E", "F"];
const types = Object.keys(en.types) as Item["type"][];
type ListInput = string | string[];
const listText = (value: ListInput) => Array.isArray(value) ? value.join("\n") : value;
const listValues = (value: ListInput) => Array.isArray(value) ? value : value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
type Draft = {
  id: string; type: Item["type"]; question: string; explanation: string; imageUrl: string;
  options: string[]; correct: OptionId[]; answer: boolean; accepted: ListInput; match: "exact" | "loose"; back: string;
};
function newItem(): Draft {
  return {
    id: newUuid(), type: "single", question: "", explanation: "", imageUrl: "",
    options: ["", ""], correct: ["A"], answer: true, accepted: "", match: "exact", back: "",
  };
}
function draft(item: Item): Draft {
  const defaults = {
    ...newItem(), id: item.id, type: item.type, question: item.question,
    explanation: item.explanation ?? "", imageUrl: item.imageUrl ?? "",
  };
  switch (item.type) {
    case "single":
    case "multi": return { ...defaults, options: item.options.map((option) => option.text), correct: item.correct };
    case "truefalse": return { ...defaults, answer: item.answer };
    case "fill": return { ...defaults, accepted: item.accepted, match: item.match };
    case "flashcard": return { ...defaults, back: item.back };
  }
}
function canonical(item: Draft) {
  const base = {
    id: item.id, type: item.type, question: item.question,
    ...(item.explanation ? { explanation: item.explanation } : {}),
    ...(item.imageUrl.trim() ? { imageUrl: item.imageUrl.trim() } : {}),
  };
  switch (item.type) {
    case "single":
    case "multi": return { ...base,
      options: item.options.map((text, index) => ({ id: letters[index], text })), correct: item.correct,
    };
    case "truefalse": return { ...base, answer: item.answer };
    case "fill": return { ...base, accepted: listValues(item.accepted), match: item.match };
    case "flashcard": return { ...base, back: item.back };
  }
}

export function QuizEditor({ data, record }: { data: DataRepository; record?: QuizRecord }) {
  const quiz = record?.quiz;
  const [title, setTitle] = useState(quiz?.title ?? "");
  const [description, setDescription] = useState(quiz?.description ?? "");
  const [tags, setTags] = useState<ListInput>(quiz?.tags ?? "");
  const [items, setItems] = useState(() => quiz?.items.map(draft) ?? [newItem()]);
  const [problems, setProblems] = useState<string[]>([]);
  const task = useTask();
  const navigate = useNavigate();

  function move(index: number, target: number) {
    setItems((list) => {
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const now = new Date().toISOString();
    const result = quizSchema.safeParse({
      schemaVersion: 1, id: quiz?.id ?? newUuid(), title: title.trim(),
      description: description || undefined, tags: listValues(tags), items: items.map(canonical),
      createdAt: quiz?.createdAt ?? now, updatedAt: now,
    });
    if (!result.success) {
      setProblems(result.error.issues.map(({ path, message }) => {
        const field = path.map((part) => typeof part === "number" ? part + 1 : String(part)).join(" ");
        return field ? `${field}: ${message}` : message;
      }));
      return;
    }
    setProblems([]);
    void task.run(async () => {
      const saved = await data.save(result.data, record);
      navigate(`/quiz/${saved.quiz.id}`, { replace: true });
    });
  }

  return <section className="sections reading">
    <Link to={quiz ? `/quiz/${quiz.id}` : "/"}>{quiz?.title ?? en.library}</Link>
    <h1>{quiz ? en.edit : en.createQuiz}</h1>
    <form onSubmit={submit} className="sections">
      <div className="surface stack">
        <label className="field">{en.title}<input maxLength={200} required value={title}
          onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="field">{en.description}<textarea maxLength={2000} value={description}
          onChange={(event) => setDescription(event.target.value)} /></label>
        <label className="field">{en.tags}<textarea value={listText(tags)} onChange={(event) => setTags(event.target.value)} />
          <span className="hint">{en.separateTags}</span></label>
      </div>
      {items.map((item, index) => <ItemEditor key={item.id} item={item} index={index} count={items.length}
        update={(change) => setItems((list) => list.map((entry) =>
          entry.id === item.id ? { ...entry, ...change } : entry))}
        move={(offset) => move(index, index + offset)}
        remove={() => setItems((list) => list.filter((entry) => entry.id !== item.id))} />)}
      {problems.length > 0 && <div className="error" role="alert">
        {en.beforeSave}<ul>{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
      </div>}
      <ErrorText>{task.error}</ErrorText>
      <div className="actions">
        <button type="button" className="button" disabled={items.length >= 5000}
          onClick={() => setItems((list) => [...list, newItem()])}>{en.addItem}</button>
        <button type="submit" className="button primary" disabled={task.busy}>{en.save}</button>
      </div>
    </form>
  </section>;
}

function ItemEditor({ item, index, count, update, move, remove }: {
  item: Draft; index: number; count: number; update: (change: Partial<Draft>) => void;
  move: (offset: number) => void; remove: () => void;
}) {
  function changeType(type: Item["type"]) {
    update({ type, correct: type === "multi" ? ["A", "B"] : ["A"] });
  }
  return <section className="surface stack" aria-labelledby={`item-${item.id}`}>
    <div className="spread">
      <h2 id={`item-${item.id}`}>{en.item} {index + 1}</h2>
      <div className="actions">
        <button type="button" className="button" disabled={!index} onClick={() => move(-1)}>{en.up}</button>
        <button type="button" className="button" disabled={index + 1 >= count} onClick={() => move(1)}>{en.down}</button>
        <button type="button" className="button danger" disabled={count <= 1} onClick={remove}>{en.remove}</button>
      </div>
    </div>
    <label className="field">{en.type}
      <select value={item.type} onChange={(event) => changeType(event.target.value as Item["type"])}>
        {types.map((type) => <option key={type} value={type}>{en.types[type]}</option>)}
      </select>
    </label>
    <label className="field">{en.question}<textarea required maxLength={2000} value={item.question}
      onChange={(event) => update({ question: event.target.value })} /></label>
    {(item.type === "single" || item.type === "multi") && <>
      {item.options.map((option, optionIndex) => {
        const id = letters[optionIndex];
        return <div className="stack" key={id}>
          <label className="field">{en.option} {id}<input required maxLength={500} value={option}
            onChange={(event) => update({ options: item.options.map((text, i) =>
              i === optionIndex ? event.target.value : text) })} /></label>
          <label className="choice"><input type={item.type === "single" ? "radio" : "checkbox"}
            name={`correct-${item.id}`} checked={item.correct.includes(id)}
            onChange={(event) => update({ correct: item.type === "single" ? [id]
              : event.target.checked ? [...item.correct, id] : item.correct.filter((entry) => entry !== id) })} />
            {en.correctOption} {id}</label>
        </div>;
      })}
      <div className="actions">
        <button type="button" className="button" disabled={item.options.length >= 6}
          onClick={() => update({ options: [...item.options, ""] })}>{en.addOption}</button>
        <button type="button" className="button" disabled={item.options.length <= 2} onClick={() => {
          const options = item.options.slice(0, -1);
          update({ options, correct: item.correct.filter((option) => letters.indexOf(option) < options.length) });
        }}>{en.removeOption}</button>
      </div>
    </>}
    {item.type === "truefalse" && <label className="field">{en.correctAnswer}
      <select value={String(item.answer)} onChange={(event) => update({ answer: event.target.value === "true" })}>
        <option value="true">{en.yes}</option><option value="false">{en.no}</option>
      </select>
    </label>}
    {item.type === "fill" && <>
      <label className="field">{en.acceptedAnswers}<textarea required value={listText(item.accepted)}
        onChange={(event) => update({ accepted: event.target.value })} /><span className="hint">{en.separateAnswers}</span></label>
      <label className="field">{en.match}<select value={item.match}
        onChange={(event) => update({ match: event.target.value === "loose" ? "loose" : "exact" })}>
        <option value="exact">{en.matching.exact}</option><option value="loose">{en.matching.loose}</option>
      </select></label>
    </>}
    {item.type === "flashcard" && <label className="field">{en.back}<textarea required maxLength={2000} value={item.back}
      onChange={(event) => update({ back: event.target.value })} /></label>}
    <label className="field">{en.explanation}<textarea maxLength={2000} value={item.explanation}
      onChange={(event) => update({ explanation: event.target.value })} /></label>
    <label className="field">{en.imageUrl}<input type="url" maxLength={2048} value={item.imageUrl}
      onChange={(event) => update({ imageUrl: event.target.value })} />
      <span className="hint">{en.externalImage}</span></label>
  </section>;
}
