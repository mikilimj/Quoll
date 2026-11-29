import process from "node:process";
import console from "node:console";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const [port, auth] = process.argv.slice(2);
const directory = await mkdtemp(join(tmpdir(), "quoll-e2e-"));
const server = spawn(fileURLToPath(new URL("../../server/bin/quoll", import.meta.url)), [], {
  env: {
    ...process.env,
    AUTH: auth,
    HOST: "127.0.0.1",
    PORT: port,
    PUBLIC_URL: "",
    DATA_DIR: directory,
    // Test-only credentials for the disposable database.
    ADMIN_PASSWORD: "quoll-test-administrator",
  },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill("SIGTERM"));
server.once("error", (error) => { console.error(error.message); process.exitCode = 1; });
server.once("close", async (code) => {
  await rm(directory, { recursive: true, force: true });
  process.exitCode = code ?? 1;
});
