#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const repository = new URL("../", import.meta.url);
const binary = process.argv[2] ?? fileURLToPath(new URL("server/bin/quoll", repository));
const fixture = JSON.parse(await readFile(new URL("shared/examples/quoll-example.json", repository), "utf8"));
const password = "benchmark-test-password";
const rounded = (ms) => Math.round(ms * 10) / 10;
const p95 = (samples) => samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1];

async function unusedPort() {
  const socket = createServer();
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close((error) => { if (error) reject(error); else resolve(port); });
    });
  });
}

async function instance(auth, measure) {
  const dataDir = await mkdtemp(join(tmpdir(), "quoll-benchmark-"));
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const started = performance.now();
  const app = spawn(binary, [], {
    env: {
      ...process.env, HOST: "127.0.0.1", PORT: String(port), AUTH: auth,
      DATA_DIR: dataDir, ADMIN_USER: "Admin", ADMIN_PASSWORD: password, PUBLIC_URL: "",
    },
    stdio: "ignore",
  });
  let startError;
  app.once("error", (error) => { startError = error; });
  const exited = new Promise((resolve) => app.once("close", resolve));
  try {
    for (;;) {
      if (app.exitCode !== null || !app.pid || performance.now() - started > 5000) {
        throw new Error(`Benchmark server failed to start in AUTH=${auth}`, { cause: startError });
      }
      const ready = await fetch(origin + "/api/health").catch(() => null);
      if (ready?.ok) break;
      await setTimeout(10);
    }
    return await measure(origin, rounded(performance.now() - started));
  } finally {
    app.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function fetchJSON(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`Unexpected HTTP ${response.status} for ${new URL(url).pathname}`);
  return { response, value: await response.json() };
}

async function api(origin, auth) {
  const headers = { "Content-Type": "application/json" };
  if (auth === "on") {
    const login = await fetchJSON(origin + "/api/auth/login", {
      method: "POST", headers, body: JSON.stringify({ username: "Admin", password }),
    });
    headers.Cookie = login.response.headers.get("Set-Cookie").split(";")[0];
    headers["X-CSRF-Token"] = login.value.csrfToken;
  }
  const now = new Date().toISOString();
  for (let index = 0; index < 100; index++) {
    const items = Array.from({ length: 20 }, (_, slot) => {
      const item = fixture.items[slot % fixture.items.length];
      return { ...item, id: randomUUID(), question: `${item.question} (item ${slot + 1})` };
    });
    await fetchJSON(origin + "/api/quizzes", {
      method: "POST", headers, body: JSON.stringify({
        ...fixture, id: randomUUID(), title: `World facts ${index + 1}`, createdAt: now, updatedAt: now, items,
      }),
    });
  }
  const samples = [];
  for (let index = 0; index < 105; index++) {
    const started = performance.now();
    const { value } = await fetchJSON(origin + "/api/quizzes", { headers });
    if (value.length !== 100) throw new Error("Benchmark fixture is incomplete");
    if (index >= 5) samples.push(performance.now() - started);
  }
  return rounded(p95(samples));
}

async function entryGzip(directory, prefix) {
  const output = new URL(`web/${directory}/`, repository);
  const html = await readFile(new URL("index.html", output), "utf8");
  const entry = html.match(/<script\b[^>]*\bsrc="([^"]+\.js)"/)?.[1];
  if (!entry?.startsWith(prefix)) throw new Error(`Missing entry point for ${directory}`);
  return gzipSync(await readFile(new URL(entry.slice(prefix.length), output))).byteLength;
}

const gzip = { pages: await entryGzip("dist-pages", "/Quoll/"), selfHosted: await entryGzip("dist", "/") };
const modes = {};
for (const auth of ["off", "on"]) {
  const starts = [];
  for (let trial = 0; trial < 5; trial++) {
    starts.push(await instance(auth, (_origin, elapsed) => elapsed));
  }
  modes[auth] = { coldStartsMs: starts, quizListP95Ms: await instance(auth, (origin) => api(origin, auth)) };
}
console.log(JSON.stringify({ gzipBytes: gzip, modes }, null, 2));
