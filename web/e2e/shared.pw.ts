import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const example = new URL("../../shared/examples/quoll-example.csv", import.meta.url);

async function chooseEmptyBackup(page: Page) {
  await page.getByLabel("Choose a JSON backup").setInputFiles({
    name: "empty-backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      schemaVersion: 1, quizzes: [], cards: [], reviews: [],
      settings: { newLimit: 0, reviewLimit: 0, timeZone: "UTC" },
    })),
  });
}

async function browserBackup(page: Page) {
  await page.getByRole("link", { name: "Settings" }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON backup" }).click();
  const path = await (await downloaded).path();
  return JSON.parse(await readFile(path!, "utf8")) as { cards: unknown[]; reviews: unknown[]; quizzes: { title: string }[]; settings: { newLimit: number } };
}

test("two browsers share quiz edits and keep independent study progress", async ({ browser, page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.storage, "persist", { value: async () => {
      document.documentElement.dataset.quollPersistenceRequested = "true";
      return true;
    } });
  });
  await page.goto("/import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Shared facts");
  await page.getByLabel("Or paste CSV").fill(await readFile(example, "utf8"));
  await page.getByRole("button", { name: "Preview import" }).click();
  await page.getByRole("button", { name: "Import quiz" }).click();
  await expect(page.getByRole("heading", { name: "Shared facts", level: 1 })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-quoll-persistence-requested", "true");

  const detail = page.url();
  const secondBrowser = await browser.newContext({ baseURL });
  try {
    const second = await secondBrowser.newPage();
    await second.goto(detail);
    await expect(second.getByRole("heading", { name: "Shared facts" })).toBeVisible();
    await page.getByRole("link", { name: "Study", exact: true }).click();
    await page.getByRole("radio", { name: "Mars" }).check();
    await page.getByRole("button", { name: "Check answer" }).click();
    await expect(page.getByText("Correct", { exact: true })).toBeVisible();
    expect((await browserBackup(page)).reviews).toHaveLength(1);
    expect((await browserBackup(second)).reviews).toHaveLength(0);

    await second.goto(detail);
    await second.getByRole("link", { name: "Edit quiz" }).click();
    await second.getByRole("textbox", { name: "Title", exact: true }).fill("Revised facts");
    await second.getByRole("region", { name: "Item 1", exact: true }).getByRole("button", { name: "Remove", exact: true }).click();
    await second.getByRole("button", { name: "Save quiz" }).click();
    await expect(second.getByRole("heading", { name: "Revised facts" })).toBeVisible();

    await page.goto(detail);
    await expect(page.getByRole("heading", { name: "Revised facts" })).toBeVisible();
    const next = await browserBackup(page);
    expect(next.reviews).toHaveLength(0);
    expect(next.quizzes).toContainEqual(expect.objectContaining({ title: "Revised facts" }));
  } finally {
    await secondBrowser.close();
  }
});

test("the cached self-hosted shell explains when the API is unreachable", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBeTruthy();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("The Quoll server is unreachable");
  await context.setOffline(false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
});

test("a browser storage error leaves the shared library and local progress intact", async ({ page, request }) => {
  const quiz = await readFile(new URL("../../shared/examples/quoll-example.json", import.meta.url), "utf8");
  const created = await request.post("/api/quizzes", { data: JSON.parse(quiz) });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json() as { id: string };
  await page.goto(`/quiz/${id}`);
  await page.getByRole("link", { name: "Study", exact: true }).click();
  await page.getByRole("radio", { name: "Mars" }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await expect(page.getByText("Correct", { exact: true })).toBeVisible();
  const before = await browserBackup(page);
  expect(before.cards).toHaveLength(1);
  expect(before.reviews).toHaveLength(1);

  await chooseEmptyBackup(page);
  const writes: string[] = [];
  page.on("request", (outgoing) => {
    if (new URL(outgoing.url()).pathname === "/api/backup" && outgoing.method() === "PUT") writes.push(outgoing.url());
  });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
      if (this.name === "settings") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Simulated browser storage error", "DataError");
      }
      return put.apply(this, args);
    };
  });
  await page.getByRole("button", { name: "Restore backup" }).click();
  await expect(page.getByRole("alert")).toHaveText("Simulated browser storage error");
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await browserBackup(page)).toEqual(before);
  expect(writes).toEqual([]);
});

test("an unconfirmed shared restore keeps the previous browser progress", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("New items").fill("12");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await chooseEmptyBackup(page);
  await page.route("**/api/backup", (route) => route.request().method() === "PUT" ? route.abort() : route.continue());
  await page.getByRole("button", { name: "Restore backup" }).click();
  await expect(page.getByRole("alert")).toContainText("The shared library may have changed");
  await page.getByRole("button", { name: "Cancel" }).click();
  expect((await browserBackup(page)).settings.newLimit).toBe(12);
});

test("roll back after a stale shared restore preserves another tab’s settings", async ({ page, context }) => {
  await page.goto("/settings");
  await chooseEmptyBackup(page);
  let rejectWrite!: () => void;
  const waitToReject = new Promise<void>((resolve) => { rejectWrite = resolve; });
  await page.route("**/api/backup", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await waitToReject;
    await route.fulfill({ status: 412 });
  });
  const sending = page.waitForRequest((outgoing) =>
    new URL(outgoing.url()).pathname === "/api/backup" && outgoing.method() === "PUT");
  const other = await context.newPage();
  try {
    await page.getByRole("button", { name: "Restore backup" }).click();
    expect((await sending).headers()["if-match"]).toBeTruthy();
    await other.goto("/settings");
    await expect(other.getByLabel("New items")).toHaveValue("0");
    await other.getByLabel("New items").fill("7");
    await other.getByRole("button", { name: "Save settings" }).click();
    await expect(other.getByText("Settings saved.")).toBeVisible();
  } finally {
    rejectWrite();
  }
  await expect(page.getByRole("alert")).toContainText("could not safely roll back");
  await page.getByRole("button", { name: "Cancel" }).click();
  expect((await browserBackup(page)).settings.newLimit).toBe(7);
});
