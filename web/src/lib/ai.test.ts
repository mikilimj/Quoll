import { describe, expect, it, vi } from "vitest";
import { createBrowserAiClient, createProxyAiClient } from "./ai";
import { parseQuizCsv } from "../domain/csv";
import { parseBackup } from "./backup";

function browserStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const settings = {
  baseUrl: "https://provider.example/v1",
  model: "quiz-model",
  sendImages: true,
};
const prompt = "Generate one flashcard";
const source = "Venus is the second planet from the Sun.";
const csv = "type,question,back\nflashcard,What is the second planet?,Venus";

describe("backup AI preferences", () => {
  const backup = { schemaVersion: 1, quizzes: [], cards: [], reviews: [], settings: { timeZone: "UTC", newLimit: 20, reviewLimit: 200 } };
  it("accepts old backups and portable preferences without credential metadata", () => {
    expect(parseBackup(JSON.stringify(backup))).toEqual(backup);
    expect(parseBackup(JSON.stringify({ ...backup, aiPreferences: { ...settings, sendImages: false } }))?.aiPreferences)
      .toEqual({ ...settings, sendImages: false });
  });
  it.each([
    { ...settings, key: "must-not-import" },
    { ...settings, hasKey: true },
    { ...settings, sendImages: "false" },
    { ...settings, baseUrl: "http://remote.example/v1" },
    { ...settings, model: "m".repeat(257) },
  ])("rejects invalid or credential-bearing preferences %#", (aiPreferences) => {
    expect(parseBackup(JSON.stringify({ ...backup, aiPreferences }))).toBeUndefined();
  });
});

describe("browser-direct AI", () => {
  it("backs up and restores preferences without exposing or forwarding another provider's credential", async () => {
    const storage = browserStorage();
    const provider = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      return Response.json({ choices: [{ message: { content: csv } }] });
    });
    const client = createBrowserAiClient(storage, provider);
    await client.saveSettings({ ...settings, sendImages: false, key: "existing-key" });
    const backup = client.backupPreferences();
    expect(backup).toEqual({ ...settings, sendImages: false });
    await client.saveSettings({ ...settings, model: "changed", sendImages: true });
    client.restorePreferences(backup);
    expect(await client.getSettings()).toEqual({ ...settings, sendImages: false, hasKey: true });
    client.restorePreferences({ ...backup, baseUrl: "https://other.example/v1" });
    expect((await client.getSettings()).hasKey).toBe(false);
    await client.generate({ prompt, source });
    client.restorePreferences(backup);
    expect((await client.getSettings()).hasKey).toBe(true);
  });

  it("rolls preferences back after a failed restore and preserves concurrent changes", async () => {
    const client = createBrowserAiClient(browserStorage());
    await client.saveSettings({ ...settings, key: "existing-key" });
    const rollback = client.restorePreferences({ ...settings, model: "restored-model", sendImages: false });
    rollback();
    expect(await client.getSettings()).toEqual({ ...settings, hasKey: true });
    const concurrentRollback = client.restorePreferences({ ...settings, sendImages: false });
    await client.saveSettings({ ...settings, model: "changed-in-another-tab" });
    expect(concurrentRollback).toThrow();
    expect((await client.getSettings()).model).toBe("changed-in-another-tab");
  });

  it("uses saved settings for a direct request and keeps generation data transient", async () => {
    const storage = browserStorage();
    const provider = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://provider.example/v1/chat/completions");
      expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer browser-key");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("quiz-model");
      expect(body.messages).toEqual([
        { role: "system", content: expect.stringContaining("id,type,question,option_a") },
        { role: "user", content: expect.stringContaining(prompt) },
      ]);
      expect(body.messages[0].content).toContain("Which planet is known as the Red Planet?");
      expect(body.messages[1].content).toContain(source);
      return Response.json({ choices: [{ message: { content: csv } }] });
    });
    await createBrowserAiClient(storage, provider).saveSettings({ ...settings, key: "browser-key" });
    const client = createBrowserAiClient(storage, provider);
    expect(await client.getSettings()).toEqual({ ...settings, hasKey: true });
    const save = vi.spyOn(storage, "setItem");
    await expect(client.generate({ prompt, source })).resolves.toBe(csv);
    expect(provider).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it("sends only explicitly selected supported images when the image setting is on", async () => {
    const image = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "notes.jpg", { type: "image/jpeg" });
    const provider = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
      return Response.json({ choices: [{ message: { content: csv } }] });
    });
    const client = createBrowserAiClient(browserStorage(), provider);
    await client.saveSettings(settings);
    await client.generate({ prompt, source: "", images: [image] });
    const sentWithImages = JSON.parse(String(provider.mock.calls[0][1]?.body));
    expect(sentWithImages.messages[1].content).toEqual([
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/2Q==" } },
    ]);
    await client.saveSettings({ ...settings, sendImages: false });
    await client.generate({ prompt, source: "", images: [image] });
    const sentWithOptOut = JSON.parse(String(provider.mock.calls[1][1]?.body));
    expect(sentWithOptOut.messages[1].content).toBe(prompt);
  });

  it("allows a keyless loopback provider without forwarding the previous provider's key", async () => {
    const provider = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("http://127.0.0.1:11434/v1/chat/completions");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      return Response.json({ choices: [{ message: { content: csv } }] });
    });
    const client = createBrowserAiClient(browserStorage(), provider);
    await client.saveSettings({ ...settings, key: "remote-key" });
    const local = await client.saveSettings({ ...settings, baseUrl: "http://127.0.0.1:11434/v1/" });
    expect(local.hasKey).toBe(false);
    await expect(client.generate({ prompt, source })).resolves.toBe(csv);
  });

  it.each([
    "http://provider.example/v1",
    "https://secret@provider.example/v1",
    "https://provider.example/v1?x=1",
    "https://provider.example/v1#example",
  ])("rejects unsafe provider URL %s before a request", async (baseUrl) => {
    const provider = vi.fn();
    const client = createBrowserAiClient(browserStorage(), provider);
    await expect(client.saveSettings({ ...settings, baseUrl })).rejects.toThrow("Use an HTTPS provider base URL");
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects oversized UTF-8 source text and mislabeled images before sending anything", async () => {
    const provider = vi.fn();
    const client = createBrowserAiClient(browserStorage(), provider);
    await client.saveSettings(settings);
    await expect(client.generate({ prompt, source: "ą".repeat(131_073) })).rejects.toThrow("source text exceeds");
    const image = new File(["<svg/>"], "notes.png", { type: "image/png" });
    await expect(client.generate({ prompt, source, images: [image] })).rejects.toThrow("does not match its file type");
    const largeImage = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.png", { type: "image/png" });
    await expect(client.generate({ prompt, source, images: [largeImage] })).rejects.toThrow("combined size of 20 MiB");
    expect(provider).not.toHaveBeenCalled();
  });

  it("cancels an oversized streamed response and handles redirects and timeouts", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
      cancel,
    });
    const provider = vi.fn()
      .mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(Response.redirect("https://different.example/v1"))
      .mockResolvedValueOnce(new Response(null, { status: 504 }));
    const client = createBrowserAiClient(browserStorage(), provider);
    await client.saveSettings(settings);
    await expect(client.generate({ prompt, source })).rejects.toThrow("response is too large");
    expect(cancel).toHaveBeenCalledOnce();
    await expect(client.generate({ prompt, source })).rejects.toThrow("external AI flow");
    await expect(client.generate({ prompt, source })).rejects.toThrow("timed out");
  });

  it("passes malformed CSV to the existing preview for validation", async () => {
    const malformed = "type,question,back\nflashcard,What is the second planet?,";
    const provider = vi.fn(async () => Response.json({ choices: [{ message: { content: malformed } }] }));
    const client = createBrowserAiClient(browserStorage(), provider);
    await client.saveSettings(settings);
    const generated = await client.generate({ prompt, source });
    expect(generated).toBe(malformed);
    const preview = parseQuizCsv(generated, "Planets");
    expect(preview.quiz).toBeUndefined();
    expect(preview.errors).not.toHaveLength(0);
  });
});

describe("account AI proxy", () => {
  it("loads and saves public settings through authenticated routes and submits generation to the preview caller", async () => {
    const publicSettings = { ...settings, hasKey: true };
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/ai/settings") {
        if (init?.method === "PUT") {
          expect(JSON.parse(String(init.body))).toEqual({ ...settings, key: "account-key" });
          return new Response(null, { status: 204 });
        }
        return Response.json({ ...publicSettings, key: "server-must-omit-this-key" });
      }
      expect(path).toBe("/api/ai/generate");
      expect(init).toMatchObject({ method: "POST", credentials: "same-origin", redirect: "error" });
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      expect(JSON.parse(String(init?.body))).toEqual({ prompt, source, images: [] });
      return Response.json({ csv });
    });
    const client = createProxyAiClient(request);
    await expect(client.saveSettings({ ...settings, key: "account-key" })).resolves.toEqual(publicSettings);
    await expect(client.generate({ prompt, source })).resolves.toBe(csv);
  });

  it("drops attachments when the account opts out and keeps provider error bodies private", async () => {
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/settings")) return Response.json({ ...settings, hasKey: true, sendImages: false });
      expect(JSON.parse(String(init?.body))).toEqual({ prompt, source, images: [] });
      return new Response("private-provider-error", { status: 502 });
    });
    const client = createProxyAiClient(request);
    const image = new File(["do not send"], "secret.png", { type: "image/png" });
    await expect(client.generate({ prompt, source, images: [image] })).rejects.toThrow("The server could not generate a quiz.");
  });
});
