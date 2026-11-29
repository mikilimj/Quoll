import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useParams } from "react-router";
import { QuizEditor } from "../features/editor";
import { ImportQuiz } from "../features/import";
import { Library, QuizDetail } from "../features/library";
import { Settings } from "../features/settings";
import { Study, TestQuiz } from "../features/study";
import type { DataRepository, QuizRecord } from "../lib/repository";
import { en } from "./en";
import { useResource } from "./hooks";
import { ReadingError } from "./parts";
import { Install, Update } from "./pwa";

export type Extension = {
  settings?: ReactNode;
  generator?: (preview: (csv: string) => void) => ReactNode;
  navigation?: ReactNode;
  users?: ReactNode;
};

export function App({ data, extension }: { data: DataRepository; extension?: Extension }) {
  const basename = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";
  return <BrowserRouter basename={basename}>
    <Shell navigation={extension?.navigation}>
      <Routes>
        <Route path="/" element={<Library data={data} />} />
        <Route path="/import" element={<ImportQuiz data={data} generator={extension?.generator} />} />
        <Route path="/quiz/new" element={<QuizEditor data={data} />} />
        <Route path="/quiz/:id" element={<QuizRoute data={data} render={(record) => <QuizDetail data={data} record={record} />} />} />
        <Route path="/quiz/:id/edit" element={<QuizRoute data={data} render={(record) => <QuizEditor data={data} record={record} />} />} />
        <Route path="/quiz/:id/study" element={<QuizRoute data={data} render={(record) => <Study data={data} record={record} />} />} />
        <Route path="/quiz/:id/test" element={<QuizRoute data={data} render={(record) => <TestQuiz data={data} record={record} />} />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/settings" element={<Settings data={data} additional={<>{extension?.settings}<Install /></>} />} />
        {extension?.users && <Route path="/admin/users" element={extension.users} />}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Shell>
  </BrowserRouter>;
}

export function Shell({ children, navigation }: { children: ReactNode; navigation?: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  const location = useLocation();
  const loadedPath = useRef(location.pathname);
  useEffect(() => {
    if (loadedPath.current === location.pathname) return;
    loadedPath.current = location.pathname;
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);
  return <>
    <a className="button skip" href="#content">{en.skip}</a>
    <header className="header">
      <div className="wrap header-inner">
        <Link className="brand" to="/"><img src={`${import.meta.env.BASE_URL}mascot.webp`} alt="" width="32" height="32" />{en.quoll}</Link>
        <nav className="nav">
          <NavLink to="/" end>{en.library}</NavLink>
          <NavLink to="/settings">{en.settings}</NavLink>
          {navigation}
        </nav>
      </div>
    </header>
    <main id="content" tabIndex={-1} className="wrap content" ref={main}>
      <Update />
      {children}
    </main>
  </>;
}

function QuizRoute({ data, render }: { data: DataRepository; render: (record: QuizRecord) => ReactNode }) {
  const { id } = useParams();
  const { pathname } = useLocation();
  return id ? <QuizLoader key={pathname} id={id} data={data} render={render} /> : <NotFound />;
}

function QuizLoader({ id, data, render }: { id: string; data: DataRepository; render: (record: QuizRecord) => ReactNode }) {
  const load = useCallback(() => data.get(id), [data, id]);
  const resource = useResource(load);
  return resource.value ? render(resource.value)
    : !resource.error && !resource.refreshing ? <NotFound message={en.missingQuiz} />
    : <ReadingError error={resource.error} retry={resource.retry} />;
}

function NotFound({ message = en.invalidRoute }: { message?: string }) {
  return <section className="stack"><h1>{message}</h1><div><Link className="button" to="/">{en.library}</Link></div></section>;
}
