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
    await alice.getByLabel("Current password").fill(alicePassword);
    await alice.getByLabel("New password").fill("a-new-study-password");
    await alice.getByRole("button", { name: "Change password", exact: true }).click();
    await expect(alice.getByText("Password changed.")).toBeVisible();
    await secondDevice.reload();
    await expect(secondDevice.getByRole("heading", { name: "Sign in" })).toBeVisible();
  } finally {
    await Promise.all(devices.map((device) => device.close()));
  }
});
