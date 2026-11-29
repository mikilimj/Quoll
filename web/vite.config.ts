import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function offlineShell(pages: boolean): Plugin {
  return {
    name: "quoll-offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (!index || index.type !== "asset") this.error("Expected the built index.html");
      const template = readFileSync(new URL("./scripts/service-worker.js", import.meta.url), "utf8");
      const publicDir = new URL("./public/", import.meta.url);
      const publicFiles = readdirSync(publicDir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
      const files = [...Object.keys(bundle).sort(), ...publicFiles];
      const hash = createHash("sha256").update(index.source).update(files.join("\n")).update(template);
      for (const name of publicFiles) hash.update(readFileSync(new URL(name, publicDir)));
      const version = hash.digest("hex").slice(0, 16);
      const source = template.replace("__QUOLL_CACHE_NAME__", '`quoll:${base}:' + version + '`')
        .replace("__QUOLL_FILES__", JSON.stringify(files));
      this.emitFile({ type: "asset", fileName: "service-worker.js", source });
      if (pages) this.emitFile({ type: "asset", fileName: "404.html", source: index.source });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: mode === "pages" ? "/Quoll/" : "/",
  plugins: [react(), offlineShell(mode === "pages")],
  server: { fs: { allow: [".."] } },
}));
