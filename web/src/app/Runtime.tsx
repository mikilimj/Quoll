import { useCallback, useMemo, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AccountNavigation, AdminUsers, PasswordSettings, SignIn } from "../features/accounts";
import { AiGenerator, AiSettings } from "../features/ai";
import { createBrowserAiClient, createProxyAiClient, type AiClient } from "../lib/ai";
import { BrowserRepository } from "../lib/browser";
import { apiRequest, assertResponse, ServerRepository, type RuntimeConfig, type Session } from "../lib/server";
import { App } from "./App";
import { useResource } from "./hooks";
import { ReadingError } from "./parts";

const browser = new BrowserRepository();
const browserAi = createBrowserAiClient();
const request = apiRequest();
const server = new ServerRepository(request, false);

function generation(client: AiClient) {
  return (preview: (csv: string) => void) => <AiGenerator client={client} onCsv={preview} />;
}

const browserExtension = {
  settings: <AiSettings client={browserAi} />,
  generator: generation(browserAi),
};

export function Runtime() {
  if (import.meta.env.DEV || import.meta.env.VITE_APP_MODE === "browser") {
    return <App data={browser} extension={browserExtension} />;
  }
  return <ServerRuntime />;
}

function ServerRuntime() {
  const load = useCallback(async () => {
    const response = await request("/api/config");
    await assertResponse(response);
    const config = await response.json() as RuntimeConfig;
    if (!config.authEnabled || !config.user) return { config, session: null };
    const auth = await request("/api/auth/me");
    if (auth.status === 401) return { config, session: null };
    await assertResponse(auth);
    return { config, session: await auth.json() as Session };
  }, []);
  const runtime = useResource(load);
  if (!runtime.value) return <main className="wrap content">
    <ReadingError error={runtime.error} retry={runtime.retry} />
  </main>;
  return runtime.value.config.authEnabled
    ? <AccountRuntime initial={runtime.value.session} /> : <App data={server} extension={browserExtension} />;
}

function AccountRuntime({ initial }: { initial: Session | null }) {
  const [session, setSession] = useState(initial);
  const logout = useCallback(() => setSession(null), []);
  const requestWithSession = useMemo(() => apiRequest(session?.csrfToken, logout), [session?.csrfToken, logout]);
  const data = useMemo(() => new ServerRepository(requestWithSession, true), [requestWithSession]);
  const ai = useMemo(() => createProxyAiClient(requestWithSession), [requestWithSession]);

  if (!session) return <BrowserRouter>
    <Routes>
      <Route path="/login" element={<SignIn request={request} update={setSession} />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  </BrowserRouter>;

  return <App data={data} key={session.user.id} extension={{
    navigation: <AccountNavigation session={session} request={requestWithSession} logout={logout} />,
    settings: <>
      <AiSettings client={ai} />
      <PasswordSettings session={session} request={requestWithSession} update={setSession} />
    </>,
    generator: generation(ai),
    users: session.user.role === "admin" ? <AdminUsers request={requestWithSession} /> : undefined,
  }} />;
}
