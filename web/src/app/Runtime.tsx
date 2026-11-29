import { useCallback } from "react";
import { BrowserRepository } from "../lib/browser";
import { apiRequest, assertResponse, ServerRepository, type RuntimeConfig } from "../lib/server";
import { App } from "./App";
import { useResource } from "./hooks";
import { ReadingError } from "./parts";

const browser = new BrowserRepository();
const request = apiRequest();
const server = new ServerRepository(request, false);

export function Runtime() {
  if (import.meta.env.DEV || import.meta.env.VITE_APP_MODE === "browser") return <App data={browser} />;
  return <ServerRuntime />;
}

function ServerRuntime() {
  const load = useCallback(async () => {
    const response = await request("/api/config");
    await assertResponse(response);
    return response.json() as Promise<RuntimeConfig>;
  }, []);
  const runtime = useResource(load);
  if (!runtime.value) return <main className="wrap content">
    <ReadingError error={runtime.error} retry={runtime.retry} />
  </main>;
  return <App data={server} />;
}
