import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("JSON backup restores AI preferences into a fresh browser and preserves an existing key", async ({ page, browser }) => {
  const preferences = { baseUrl: "https://provider.example/v1", model: "backup-model", sendImages: false };
  await page.goto("./settings");
  await page.getByLabel("Provider base URL").fill(preferences.baseUrl);
  await page.getByLabel("Model", { exact: true }).fill(preferences.model);
  await page.getByLabel("API key").fill("existing-browser-key");
  await page.getByRole("checkbox", { name: "Send images to the AI provider" }).uncheck();
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("AI settings saved.")).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON backup" }).click();
  const contents = await readFile((await (await downloaded).path())!, "utf8");
  expect(JSON.parse(contents).aiPreferences).toEqual(preferences);
  expect(contents).not.toContain("existing-browser-key");
  expect(contents).not.toContain("hasKey");

  const fresh = await browser.newContext();
  try {
    const destination = await fresh.newPage();
    await destination.goto(page.url());
    await destination.getByLabel("Choose a JSON backup").setInputFiles({
      name: "backup.json", mimeType: "application/json", buffer: Buffer.from(contents),
    });
    await destination.getByRole("button", { name: "Restore backup", exact: true }).click();
    await expect(destination.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
    await expect(destination.getByLabel("Provider base URL")).toHaveValue(preferences.baseUrl);
    await expect(destination.getByLabel("Model", { exact: true })).toHaveValue(preferences.model);
    await expect(destination.getByRole("checkbox", { name: "Send images to the AI provider" })).not.toBeChecked();
    await expect(destination.getByText("An API key is saved.", { exact: false })).toHaveCount(0);
  } finally {
    await fresh.close();
  }

  await page.getByLabel("Model", { exact: true }).fill("changed-model");
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("AI settings saved.")).toBeVisible();
  await page.getByLabel("Choose a JSON backup").setInputFiles({
    name: "backup.json", mimeType: "application/json", buffer: Buffer.from(contents),
  });
  await page.getByRole("button", { name: "Restore backup", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue(preferences.model);
  await expect(page.getByText("An API key is saved.", { exact: false })).toBeVisible();

  await page.getByLabel("Model", { exact: true }).fill("keep-for-legacy-backup");
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("AI settings saved.")).toBeVisible();
  const legacy = JSON.parse(contents);
  delete legacy.aiPreferences;
  await page.getByLabel("Choose a JSON backup").setInputFiles({
    name: "old-backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacy)),
  });
  await page.getByRole("button", { name: "Restore backup", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Backup restored" })).toBeVisible();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("keep-for-legacy-backup");
  await expect(page.getByText("An API key is saved.", { exact: false })).toBeVisible();
});

test("a failed AI preference storage write leaves the current library intact", async ({ page }) => {
  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Keep this library");
  await page.getByLabel("Or paste CSV").fill("type,question,back\nflashcard,Keep this item,Keep this answer");
  await page.getByRole("button", { name: "Preview import", exact: true }).click();
  await page.getByRole("button", { name: "Import quiz" }).click();
  await expect(page.getByRole("heading", { name: "Keep this library", exact: true, level: 1 })).toBeVisible();
  await page.goto("./settings");
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key: string, value: string) {
      if (key === "quoll.ai.settings") throw new Error("AI preference storage unavailable");
      write.call(this, key, value);
    };
  });
  await page.getByLabel("Choose a JSON backup").setInputFiles({
    name: "replacement.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      schemaVersion: 1, quizzes: [], cards: [], reviews: [],
      settings: { timeZone: "UTC", newLimit: 20, reviewLimit: 200 },
      aiPreferences: { baseUrl: "https://provider.example/v1", model: "restore-model", sendImages: false },
    })),
  });
  await page.getByRole("button", { name: "Restore backup", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("AI preference storage unavailable");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("link", { name: "Keep this library", exact: true })).toBeVisible();
});

test("browser AI previews generated rows, respects image opt-out, and keeps the key out of backups", async ({ page }) => {
  const calls: { authorization: string | null; content: unknown }[] = [];
  const accountRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/ai/")) accountRequests.push(request.url());
  });
  await page.route("https://provider.example/v1/chat/completions", async (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "Authorization, Content-Type",
      "access-control-allow-methods": "POST",
    };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    calls.push({ authorization: await request.headerValue("Authorization"), content: request.postDataJSON().messages[1].content });
    const csv = calls.length === 1
      ? "type,question,back\nflashcard,What is the second planet?,"
      : "type,question,back\nflashcard,What is the second planet?,Venus";
    await route.fulfill({ headers, json: { choices: [{ message: { content: csv } }] } });
  });

  await page.goto("./settings");
  await page.getByLabel("Provider base URL").fill("https://provider.example/v1");
  await page.getByLabel("Model", { exact: true }).fill("mock-quiz-model");
  await page.getByLabel("API key").fill("mock-browser-api-key");
  await expect(page.getByRole("checkbox", { name: "Send images to the AI provider" })).toBeChecked();
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("AI settings saved.")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON backup" }).click();
  const backup = await readFile((await (await download).path())!, "utf8");
  expect(backup).not.toContain("mock-browser-api-key");

  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Malformed generation");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Make a flashcard.");
  await page.getByLabel("Source images (optional)").setInputFiles({
    name: "planet.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2FQAAAABJRU5ErkJggg==", "base64"),
  });
  await page.getByRole("button", { name: "Generate CSV" }).click();
  await expect(page.getByRole("alert")).toContainText("Row 2");
  await expect(page.getByRole("button", { name: "Import quiz" })).toHaveCount(0);
  expect(calls[0]).toEqual({ authorization: "Bearer mock-browser-api-key", content: [
    { type: "text", text: "Make a flashcard." },
    { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
  ] });

  await page.getByRole("navigation").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("checkbox", { name: "Send images to the AI provider" }).uncheck();
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("AI settings saved.")).toBeVisible();

  await page.goto("./import");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Generated planet quiz");
  await expect(page.getByText("Sending images is off in")).toBeVisible();
  await expect(page.getByLabel("Source images (optional)")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Make a flashcard about Venus.");
  await page.getByRole("button", { name: "Generate CSV" }).click();
  await expect(page.getByText("1 item", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Generated planet quiz", level: 1 })).toHaveCount(0);
  await page.getByRole("button", { name: "Import quiz" }).click();
  await expect(page.getByRole("heading", { name: "Generated planet quiz", level: 1 })).toBeVisible();
  expect(calls[1]).toEqual({ authorization: "Bearer mock-browser-api-key", content: "Make a flashcard about Venus." });
  expect(accountRequests).toEqual([]);
});
