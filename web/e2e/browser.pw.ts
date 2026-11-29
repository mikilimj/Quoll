import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

const example = new URL("../../shared/examples/quoll-example.csv", import.meta.url);

async function importExample(page: Page) {
  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("World facts");
  await page.getByLabel("Or paste CSV").fill(await readFile(example, "utf8"));
  await page.getByRole("button", { name: "Preview import" }).click();
  await expect(page.getByText("5 items")).toBeVisible();
  await page.getByRole("button", { name: "Import quiz" }).click();
  await expect(page.getByRole("heading", { name: "World facts", level: 1 })).toBeVisible();
}

async function backup(page: Page) {
  await page.getByRole("link", { name: "Settings" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON backup" }).click();
  const path = (await (await download).path())!;
  return readFile(path);
}

test("create, find and edit a quiz from a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  await page.getByRole("link", { name: "New quiz" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Planets");
  await page.getByLabel("Question or flashcard front").fill("Which planet is red?");
  await page.getByLabel("Option A", { exact: true }).fill("Mars");
  await page.getByLabel("Option B", { exact: true }).fill("Venus");
  await page.getByRole("button", { name: "Save quiz" }).click();
  await expect(page.getByRole("heading", { name: "Planets" })).toBeVisible();
  await page.getByRole("link", { name: "Edit quiz" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Solar system");
  await page.getByRole("button", { name: "Save quiz" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Library" }).click();
  await page.getByLabel("Search quizzes").fill("solar");
  await expect(page.getByRole("link", { name: "Solar system" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a title edit preserves multiline accepted answers and tags", async ({ page }) => {
  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Literature");
  await page.getByLabel("Or paste CSV").fill('type,question,correct,tags\nfill,Quote the line,"Line one\nLine two|Another answer","Poetry\nand prose"');
  await page.getByRole("button", { name: "Preview import" }).click();
  await page.getByRole("button", { name: "Import quiz" }).click();
  await page.getByRole("link", { name: "Edit quiz" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Poems");
  await page.getByRole("button", { name: "Save quiz" }).click();
  await expect(page.getByRole("heading", { name: "Poems" })).toBeVisible();
  expect(JSON.parse((await backup(page)).toString())).toMatchObject({
    quizzes: [{ title: "Poems", tags: ["Poetry\nand prose"], items: [{ accepted: ["Line one\nLine two", "Another answer"] }] }],
  });
});

test("a Study item due again while feedback is open records a fresh review", async ({ page }) => {
  await page.clock.install();
  await importExample(page);
  await page.getByRole("link", { name: "Study", exact: true }).click();
  await page.getByRole("radio", { name: "Venus" }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await expect(page.getByText("Incorrect", { exact: true })).toBeVisible();
  await page.clock.fastForward("02:00");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "Mars" }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await expect(page.getByText("Correct", { exact: true })).toBeVisible();
  expect(JSON.parse((await backup(page)).toString()).reviews).toHaveLength(2);
});

test("invalid rows block writes and the shipped five-type quiz imports", async ({ page }) => {
  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Malformed");
  await page.getByLabel("Or paste CSV").fill("type,question,correct\r\ntruefalse,Quiz question,neither");
  await page.getByRole("button", { name: "Preview import" }).click();
  await expect(page.getByRole("alert")).toContainText("Row 2");
  await expect(page.getByRole("button", { name: "Import quiz" })).toHaveCount(0);
  await page.getByRole("navigation").getByRole("link", { name: "Library" }).click();
  await expect(page.getByRole("heading", { name: "Your library is empty" })).toBeVisible();
  await importExample(page);
});

test("offline study persists and a backup restores quizzes and reviews into a fresh browser", async ({ page, context, browser }) => {
  await importExample(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
    });
  });
  const detailUrl = page.url();
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("link", { name: "Study", exact: true }).click();
  await page.getByRole("radio", { name: "Mars" }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await expect(page.getByText("Correct", { exact: true })).toBeVisible();
  await page.goto(detailUrl);
  await expect(page.getByRole("heading", { name: "World facts", level: 1 })).toBeVisible();
  const contents = await backup(page);
  const document = JSON.parse(contents.toString()) as { cards: unknown[]; reviews: unknown[] };
  expect(document.cards).toHaveLength(1);
  expect(document.reviews).toHaveLength(1);

  const restored = await browser.newContext();
  try {
    const other = await restored.newPage();
    await other.goto(new URL("./settings", detailUrl.replace(/quiz\/.+$/, "")).href);
    await other.getByLabel("Choose a JSON backup").setInputFiles({
      name: "backup.json", mimeType: "application/json", buffer: contents,
    });
    await other.getByRole("button", { name: "Restore backup" }).click();
    await expect(other.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
    await other.goto(detailUrl);
    await expect(other.getByRole("heading", { name: "World facts", level: 1 })).toBeVisible();
    await other.getByRole("link", { name: "Study", exact: true }).click();
    await expect(other.getByRole("heading", { name: /Which of these are prime/ })).toBeVisible();
  } finally {
    await restored.close();
  }
});

test("only submitting a Test saves answered items and unanswered items affect the score", async ({ page }) => {
  await importExample(page);
  await page.getByRole("link", { name: "Test", exact: true }).click();
  await page.getByRole("radio", { name: "Mars" }).check();
  const before = JSON.parse((await backup(page)).toString()) as { reviews: unknown[] };
  expect(before.reviews).toHaveLength(0);

  await page.getByRole("navigation").getByRole("link", { name: "Library" }).click();
  await page.getByRole("link", { name: "World facts" }).click();
  await page.getByRole("link", { name: "Test", exact: true }).click();
  await page.getByRole("radio", { name: "Mars" }).check();
  await page.getByRole("radio", { name: "Venus" }).check();
  await page.getByRole("radio", { name: "Mars" }).check();
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByRole("status")).toContainText("1 of 4 correct");
  const after = JSON.parse((await backup(page)).toString()) as { reviews: unknown[] };
  expect(after.reviews).toHaveLength(1);
});

test("keyboard focus, touch targets and scaled text work at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./");

  const skip = page.getByRole("link", { name: "Skip to content" });
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  expect(await skip.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  for (const name of ["Import CSV", "New quiz"]) {
    const size = await page.getByRole("link", { name }).boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
  }

  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const search = await page.getByRole("searchbox").boundingBox();
  expect(search?.x).toBeGreaterThanOrEqual(0);
  expect(search && search.x + search.width).toBeLessThanOrEqual(320);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("an updated app shell waits for explicit confirmation before reloading", async ({ page, context }) => {
  const worker = new URL("../dist-pages/service-worker.js", import.meta.url);
  const initial = await readFile(worker, "utf8");
  const second = await context.newPage();
  await Promise.all([page.goto("./"), second.goto("./")]);
  for (const tab of [page, second]) {
    await expect.poll(() => tab.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBeTruthy();
  }
  try {
    await writeFile(worker, initial + "\n// Playwright update candidate\n");
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    await expect(page.getByText("Update available", { exact: true })).toBeVisible();
    await expect(second.getByText("Update available", { exact: true })).toBeVisible();
    expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).waiting))).toBeTruthy();

    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reload to update" }).click();
    await reloaded;
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(page.getByText("Update available", { exact: true })).toHaveCount(0);

    await expect(second.getByText("Update available", { exact: true })).toBeVisible();
    const secondReloaded = second.waitForEvent("load");
    await second.getByRole("button", { name: "Reload to update" }).click();
    await secondReloaded;
    await expect(second.getByText("Update available", { exact: true })).toHaveCount(0);
  } finally {
    await writeFile(worker, initial);
  }
});
