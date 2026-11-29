import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
}

async function createUser(page: Page, username: string) {
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByRole("button", { name: "Create user", exact: true }).click();
  const pending = page.getByRole("region", { name: "Pending password" });
  await expect(pending).toBeVisible();
  const password = (await pending.locator("code").textContent())!;
  await pending.getByRole("button", { name: "Close" }).click();
  return password;
}

test("accounts have private libraries and signed-in progress follows the account", async ({ page, browser, baseURL }) => {
  await signIn(page, "Admin", "quoll-test-administrator");
  await page.getByRole("link", { name: "Users" }).click();
  const alicePassword = await createUser(page, "Alice");
  const bobPassword = await createUser(page, "Bobby");

  const devices = await Promise.all([1, 2, 3].map(() => browser.newContext({ baseURL })));
  try {
    const [alice, secondDevice, bob] = await Promise.all(devices.map((device) => device.newPage()));
    await signIn(alice, "Alice", alicePassword);
    await alice.getByRole("link", { name: "New quiz" }).click();
    await alice.getByRole("textbox", { name: "Title", exact: true }).fill("Alice’s planets");
    await alice.getByLabel("Question or flashcard front").fill("Which planet is red?");
    await alice.getByLabel("Option A", { exact: true }).fill("Mars");
    await alice.getByLabel("Option B", { exact: true }).fill("Venus");
    await alice.getByRole("button", { name: "Save quiz" }).click();
    await expect(alice.getByRole("heading", { name: "Alice’s planets" })).toBeVisible();
    const quizUrl = alice.url();
    await alice.getByRole("link", { name: "Test", exact: true }).click();
    await alice.getByRole("button", { name: "Submit test" }).click();
    await expect(alice.getByRole("status")).toContainText("0 of 1 correct");
    await expect(alice.getByText("Unanswered", { exact: true })).toBeVisible();
    const untouched = await alice.request.get("/api/progress");
    expect(untouched.ok()).toBeTruthy();
    expect(await untouched.json()).toMatchObject({ cards: [], reviews: [] });
    await alice.goto(quizUrl);
    await alice.getByRole("link", { name: "Study", exact: true }).click();
    await alice.getByRole("radio", { name: "Mars" }).check();
    await alice.getByRole("button", { name: "Check answer" }).click();
    await expect(alice.getByText("Correct", { exact: true })).toBeVisible();

    await signIn(secondDevice, "Alice", alicePassword);
    await secondDevice.getByRole("link", { name: "Alice’s planets" }).click();
    await secondDevice.getByRole("link", { name: "Study", exact: true }).click();
    await expect(secondDevice.getByRole("heading", { name: "You’re all caught up" })).toBeVisible();

    await signIn(bob, "Bobby", bobPassword);
    await expect(bob.getByRole("link", { name: "Users" })).toHaveCount(0);
    await bob.goto(quizUrl);
    await expect(bob.getByRole("heading", { name: "This quiz is no longer in your library." })).toBeVisible();
    await page.goto(quizUrl);
    await expect(page.getByRole("heading", { name: "This quiz is no longer in your library." })).toBeVisible();

    await alice.getByRole("link", { name: "Settings" }).click();
    await alice.getByLabel("Current password").fill("a-wrong-study-password");
    await alice.getByLabel("New password").fill("a-new-study-password");
    await alice.getByRole("button", { name: "Change password", exact: true }).click();
    await expect(alice.getByRole("alert")).toContainText("Incorrect current password");
    await expect(alice.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await alice.getByLabel("Current password").fill(alicePassword);
    await alice.getByRole("button", { name: "Change password", exact: true }).click();
    await expect(alice.getByText("Password changed.")).toBeVisible();
    await secondDevice.reload();
    await expect(secondDevice.getByRole("heading", { name: "Sign in" })).toBeVisible();
  } finally {
    await Promise.all(devices.map((device) => device.close()));
  }
});

test("a new account uses the browser time zone and preserves a chosen time zone on sign-in", async ({ page, browser, baseURL }) => {
  await signIn(page, "Admin", "quoll-test-administrator");
  await page.getByRole("link", { name: "Users" }).click();
  const username = `TimeZone-${Date.now()}`;
  const password = await createUser(page, username);
  const device = await browser.newContext({ baseURL, timezoneId: "Europe/Warsaw" });
  try {
    const learner = await device.newPage();
    await signIn(learner, username, password);
    const initial = await learner.request.get("/api/progress");
    expect(initial.ok()).toBeTruthy();
    expect((await initial.json()).settings.timeZone).toBe("Europe/Warsaw");
    await learner.getByRole("link", { name: "Settings", exact: true }).click();
    await learner.getByLabel("Time zone").fill("America/New_York");
    await learner.getByRole("button", { name: "Save settings", exact: true }).click();
    await expect(learner.getByRole("status")).toContainText("Settings saved.");
    await learner.getByRole("button", { name: "Sign out", exact: true }).click();
    await signIn(learner, username, password);
    const updated = await learner.request.get("/api/progress");
    expect(updated.ok()).toBeTruthy();
    expect((await updated.json()).settings.timeZone).toBe("America/New_York");
  } finally {
    await device.close();
  }
});

for (const scenario of [
  { type: "truefalse", failure: "save response" },
  { type: "flashcard", failure: "save response" },
  { type: "flashcard", failure: "progress refresh" },
] as const) {
  test(`Study retries the original ${scenario.type} review after a failed ${scenario.failure}`, async ({ page }) => {
    await signIn(page, "Admin", "quoll-test-administrator");
    await page.getByRole("link", { name: "Import CSV" }).click();
    const title = `Retry ${scenario.type} ${scenario.failure}`;
    await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
    await page.getByLabel("Or paste CSV").fill(scenario.type === "truefalse"
      ? "type,question,correct\ntruefalse,Quolls are marsupials,true"
      : "type,question,back\nflashcard,Where are quolls native?,Australasia");
    await page.getByRole("button", { name: "Preview import" }).click();
    await page.getByRole("button", { name: "Import quiz" }).click();
    await expect(page).toHaveURL(/\/quiz\/[0-9a-f-]+$/i);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    const quizId = page.url().split("/").at(-1)!;
    await page.getByRole("link", { name: "Study", exact: true }).click();
    if (scenario.type === "flashcard") await page.getByRole("button", { name: "Reveal answer" }).click();
    else await page.getByRole("radio", { name: "True", exact: true }).check();

    const attempts: unknown[] = [];
    await page.route("**/api/progress/batch", async (route) => {
      attempts.push(route.request().postDataJSON());
      if (scenario.failure === "save response" && attempts.length === 1) {
        expect((await route.fetch()).status()).toBe(204);
        await route.abort();
      } else await route.continue();
    });
    if (scenario.failure === "progress refresh") {
      let failed = false;
      await page.route("**/api/progress", (route) => {
        if (failed) return route.continue();
        failed = true;
        return route.fulfill({ status: 503, json: { error: { message: "Progress refresh failed" } } });
      });
    }

    const submit = () => page.getByRole("button", {
      name: scenario.type === "flashcard" ? "Good" : "Check answer", exact: true,
    }).click();
    await submit();
    await expect(page.getByRole("alert")).toContainText(scenario.failure === "save response"
      ? "The Quoll server is unreachable" : "Progress refresh failed");
    if (scenario.type === "flashcard") {
      await expect(page.getByRole("button", { name: "Again", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Easy", exact: true })).toBeDisabled();
    } else await expect(page.getByRole("radio", { name: "False", exact: true })).toBeDisabled();
    await submit();
    if (scenario.type === "truefalse") {
      await expect(page.getByText("Correct", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
    }
    await expect(page.getByRole("heading", { name: "You’re all caught up" })).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    const progress = await (await page.request.get(`/api/progress?quizId=${quizId}`)).json();
    expect(progress.reviews).toHaveLength(1);
    expect(progress.reviews[0].rating).toBe(3);
  });
}

test("signed-in AI streams through the account API and confirms import manually", async ({ page }) => {
  let generated = false;
  await page.route("**/api/ai/settings", (route) => route.fulfill({ json: {
    baseUrl: "https://provider.example/v1", model: "quiz-model", hasKey: true, sendImages: false,
  } }));
  await page.route("**/api/ai/generate", (route) => {
    const request = route.request();
    expect(request.headers()["x-csrf-token"]).toBeTruthy();
    expect(request.headers().authorization).toBeUndefined();
    expect(request.postDataJSON()).toEqual({ prompt: "Make a quiz about quolls.", source: "", images: [] });
    generated = true;
    return route.fulfill({ json: { csv: "type,question,back\nflashcard,Where are quolls native?,Australasia" } });
  });

  await signIn(page, "Admin", "quoll-test-administrator");
  await page.getByRole("link", { name: "Import CSV" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Generated by account AI");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Make a quiz about quolls.");
  await page.getByRole("button", { name: "Generate CSV" }).click();
  await expect(page.getByText("1 item", { exact: true })).toBeVisible();
  expect(generated).toBeTruthy();
  await expect(page.getByRole("heading", { name: "Generated by account AI", level: 1 })).toHaveCount(0);
  await page.getByRole("button", { name: "Import quiz" }).click();
  await expect(page.getByRole("heading", { name: "Generated by account AI", level: 1 })).toBeVisible();
});
