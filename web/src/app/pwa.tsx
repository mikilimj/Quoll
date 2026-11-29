import { useSyncExternalStore } from "react";
import { en } from "./en";

interface InstallPrompt extends Event { prompt(): Promise<unknown> }
let prompt: InstallPrompt | null = null;
let installed = false;
let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

if (import.meta.env.PROD) {
  installed = window.matchMedia("(display-mode: standalone)").matches;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event as InstallPrompt;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    installed = true;
    notify();
  });
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}service-worker.js`, {
      updateViaCache: "none",
    }).then((registration) => {
      function offer(worker: ServiceWorker) {
        if (!navigator.serviceWorker.controller || worker.state !== "installed") return;
        waiting = worker;
        notify();
      }
      function watchInstallation() {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => offer(installing));
        offer(installing);
      }
      if (registration.waiting) offer(registration.waiting);
      watchInstallation();
      registration.addEventListener("updatefound", watchInstallation);
    }).catch(() => {});
  }
}

export function Update() {
  const worker = useSyncExternalStore(subscribe, () => waiting);
  return worker && <aside className="notice spread" aria-live="polite">
    <p>{en.update}</p>
    <button type="button" className="button" onClick={() => {
      const serviceWorkers = navigator.serviceWorker;
      const reload = () => {
        serviceWorkers.removeEventListener("controllerchange", reload);
        window.location.reload();
      };
      serviceWorkers.addEventListener("controllerchange", reload, { once: true });
      if (serviceWorkers.controller === worker || worker.state === "activated" || worker.state === "redundant") reload();
      else if (worker.state === "installed") worker.postMessage("activate");
    }}>{en.reload}</button>
  </aside>;
}

export function Install() {
  const installPrompt = useSyncExternalStore(subscribe, () => prompt);
  const alreadyInstalled = useSyncExternalStore(subscribe, () => installed);
  if (alreadyInstalled || !import.meta.env.PROD) return null;
  return <section className="surface stack">
    <h2>{en.install}</h2>
    {installPrompt ? <div><button type="button" className="button" onClick={() => {
      void installPrompt.prompt().catch(() => undefined).finally(() => { prompt = null; notify(); });
    }}>{en.install}</button></div> : <p>{en.installHelp}</p>}
  </section>;
}
