import { defineConfig, devices } from "@playwright/test";

const selfHosted = process.env.QUOLL_E2E_SERVER === "1";
const chromium = devices["Desktop Chrome"];

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  use: { trace: "retain-on-failure" },
  projects: selfHosted
    ? [{ name: "auth-off", testMatch: "**/shared.pw.ts", use: { ...chromium, baseURL: "http://127.0.0.1:4174/" } }]
    : [{ name: "pages", testMatch: "**/browser.pw.ts", use: { ...chromium, baseURL: "http://127.0.0.1:4173/Quoll/" } }],
  webServer: selfHosted ? [{
    command: "node e2e/run-server.mjs 4174 off",
    url: "http://127.0.0.1:4174/api/health",
    gracefulShutdown: { signal: "SIGTERM", timeout: 3000 },
  }] : [{
    command: "pnpm build:pages && pnpm exec vite preview --mode pages --outDir dist-pages --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173/Quoll/",
  }],
});
