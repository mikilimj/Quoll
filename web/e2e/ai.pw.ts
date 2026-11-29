import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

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
