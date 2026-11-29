import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  use: { baseURL: "http://127.0.0.1:4173/Quoll/", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: {
    command: "pnpm build:pages && pnpm exec vite preview --mode pages --outDir dist-pages --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173/Quoll/",
  },
});
