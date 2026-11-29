import { access, readFile } from "node:fs/promises";
import { assert, expect, test } from "vitest";

test.each([
  { directory: "dist", base: "/" },
  { directory: "dist-pages", base: "/Quoll/" },
])("the $directory build loads its entry point from $base", async ({ directory, base }) => {
  const index = new URL(`./${directory}/index.html`, import.meta.url);
  const html = await readFile(index, "utf8");
  const entry = html.match(/<script\b[^>]*\bsrc="([^"]+\.js)"/)?.[1];

  assert(entry, "Expected a JavaScript entry point");
  expect(entry).toMatch(new RegExp(`^${base}assets/`));
  await access(new URL(entry.slice(base.length), index));
});
