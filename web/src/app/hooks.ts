import { useEffect, useRef, useState } from "react";
import { en } from "./en";

export function useResource<T>(load: () => Promise<T>) {
  const [resource, setResource] = useState<{ value: T } | { error: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let canceled = false;
    void load().then(
      (value) => { if (!canceled) setResource({ value }); },
      (error: unknown) => { if (!canceled) setResource({ error: message(error) }); },
    );
    return () => { canceled = true; };
  }, [load, attempt]);
  return {
    value: resource && "value" in resource ? resource.value : undefined,
    error: resource && "error" in resource ? resource.error : undefined,
    refreshing: resource === undefined,
    retry() {
      setResource(undefined);
      setAttempt((current) => current + 1);
    },
  };
}

export function useTask() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (cause) {
      setError(message(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : en.notSaved;
}
