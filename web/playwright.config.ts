import { defineConfig, devices } from "@playwright/test";

const selfHosted = process.env.QUOLL_E2E_SERVER === "1";
const chromium = devices["Desktop Chrome"];

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  // Shared-mode restore tests replace the same server library used by other files.
  workers: selfHosted ? 1 : undefined,
  use: { trace: "retain-on-failure" },
  projects: selfHosted
    ? [
      { name: "auth-off", testMatch: ["**/shared.pw.ts", "**/ai.pw.ts"], use: { ...chromium, baseURL: "http://127.0.0.1:4174/" } },
      { name: "auth-on", testMatch: "**/accounts.pw.ts", use: { ...chromium, baseURL: "http://127.0.0.1:4175/" } },
    ]
    : [{ name: "pages", testMatch: ["**/browser.pw.ts", "**/ai.pw.ts"], use: { ...chromium, baseURL: "http://127.0.0.1:4173/Quoll/" } }],
  webServer: selfHosted ? [4174, 4175].map((port) => ({
    command: `node e2e/run-server.mjs ${port} ${port === 4174 ? "off" : "on"}`,
    url: `http://127.0.0.1:${port}/api/health`,
    gracefulShutdown: { signal: "SIGTERM" as const, timeout: 3000 },
  })) : [{
    command: "pnpm build:pages && pnpm exec vite preview --mode pages --outDir dist-pages --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173/Quoll/",
  }],
});
