import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { en } from "./en";

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? <p className="error" role="alert">{children}</p> : null;
}

export function ReadingError({ error, retry }: { error?: string; retry: () => void }) {
  return error
    ? <div className="stack"><ErrorText>{error}</ErrorText><div>
        <button type="button" className="button" onClick={retry}>{en.retry}</button>
      </div></div>
    : <p role="status">{en.loading}</p>;
}

export function Tags({ values }: { values: string[] }) {
  return values.length ? <ul className="pill-list" aria-label={en.tags}>
    {values.map((value) => <li key={value}>{value}</li>)}
  </ul> : null;
}

export function QuizBack({ id, title }: { id: string; title: string }) {
  return <div><Link to={`/quiz/${id}`}>{title}</Link></div>;
}

export function Confirm({ title, detail, action, busy, cancel, confirm }: {
  title: string;
  detail?: ReactNode;
  action: string;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog className="dialog" ref={ref} aria-label={title}
    onCancel={(event) => { event.preventDefault(); if (!busy) cancel(); }}>
    <div className="stack">
      <h2>{title}</h2>
      {detail}
      <div className="actions">
        <button type="button" className="button" onClick={cancel} disabled={busy}>{en.cancel}</button>
        <button type="button" className="button danger" onClick={confirm} disabled={busy}>{action}</button>
      </div>
    </div>
  </dialog>;
}

export function downloadFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
