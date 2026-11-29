import { z } from "zod";
import example from "../../../shared/examples/quoll-example.csv?raw";
import promptTemplate from "../../../shared/examples/quoll-csv-prompt.txt?raw";

const settingsSchema = z.object({
  baseUrl: z.string(),
  model: z.string(),
  sendImages: z.boolean(),
});
const publicSettingsSchema = settingsSchema.extend({ hasKey: z.boolean() });
const savedSettingsSchema = settingsSchema.extend({ key: z.string() });
const completionsSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const generationSchema = z.object({ csv: z.string() });

export type AiSettings = z.infer<typeof publicSettingsSchema>;
export type AiSettingsUpdate = z.infer<typeof settingsSchema> & { key?: string };
type AiRequest = (path: string, init?: RequestInit) => Promise<Response>;
type AiStorage = Pick<Storage, "getItem" | "setItem">;
type SavedSettings = z.infer<typeof savedSettingsSchema>;
type Generation = { prompt: string; source: string; images?: File[] };

export interface AiClient {
  mode: "browser" | "proxy";
  getSettings(): Promise<AiSettings>;
  saveSettings(settings: AiSettingsUpdate): Promise<AiSettings>;
  generate(input: Generation, signal?: AbortSignal): Promise<string>;
}

const storageKey = "quoll.ai.settings";
const defaults = { baseUrl: "", model: "", sendImages: true, key: "" };
const providerInstructions = `${promptTemplate.split("\nSource material and instructions:")[0].trim()}

Example CSV (use blank IDs in your output):
${example.trim()}`;
const providerJsonLimit = 2 * 1024 * 1024;
const settingsJsonLimit = 16 * 1024;
const timeoutMilliseconds = 120_000;
export const aiLimits = {
  baseUrlChars: 2048, modelChars: 256, keyChars: 4096,
  promptBytes: 16 * 1024, sourceBytes: 256 * 1024, images: 8, imageBytes: 20 * 1024 * 1024,
};
export const aiImageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const jsonHeaders = { "Content-Type": "application/json" };

class AiRequestError extends Error {}

function providerUrl(baseUrl: string) {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Enter a valid AI provider base URL.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || url.hostname.startsWith("127.")
    && /^(\d+\.){3}\d+$/.test(url.hostname);
  if (url.username || url.password || url.search || url.hash
    || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    throw new Error("Use an HTTPS provider base URL without credentials, a query, or a fragment. HTTP is available on loopback.");
  }
  return url;
}

function publicSettings({ baseUrl, model, sendImages, key }: SavedSettings): AiSettings {
  return { baseUrl, model, sendImages, hasKey: key.length > 0 };
}

function cleanSettings({ baseUrl, model, key, sendImages }: AiSettingsUpdate): AiSettingsUpdate {
  baseUrl = baseUrl.trim();
  model = model.trim();
  key = key?.trim();
  if (baseUrl.length > aiLimits.baseUrlChars || model.length > aiLimits.modelChars || (key?.length ?? 0) > aiLimits.keyChars) {
    throw new Error("An AI setting exceeds its length limit.");
  }
  if (key && !/^[\x21-\x7e]+$/.test(key)) throw new Error("Enter an API key without spaces or special formatting.");
  return { baseUrl, model, sendImages, key };
}

function validateText(prompt: string, source: string) {
  if (!prompt.trim()) throw new Error("Enter a prompt for the quiz.");
  const encoder = new TextEncoder();
  if (prompt.length > aiLimits.promptBytes || encoder.encode(prompt).length > aiLimits.promptBytes) {
    throw new Error("The prompt exceeds 16 KiB.");
  }
  if (source.length > aiLimits.sourceBytes || encoder.encode(source).length > aiLimits.sourceBytes) {
    throw new Error("The source text exceeds 256 KiB.");
  }
}

function matchesImage(bytes: Uint8Array, type: string) {
  const startsWith = (pattern: number[]) => pattern.every((byte, index) => bytes[index] === byte);
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  switch (type) {
    case "image/jpeg": return startsWith([0xff, 0xd8, 0xff]);
    case "image/png": return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/webp": return header.startsWith("RIFF") && header.endsWith("WEBP");
    case "image/gif": return header.startsWith("GIF87a") || header.startsWith("GIF89a");
    default: return false;
  }
}

async function encodeImages(images: File[], signal?: AbortSignal) {
  if (images.length > aiLimits.images || images.reduce((total, image) => total + image.size, 0) > aiLimits.imageBytes) {
    throw new Error("Choose up to 8 images with a combined size of 20 MiB or less.");
  }
  const encoded: string[] = [];
  for (const image of images) {
    signal?.throwIfAborted();
    if (!aiImageTypes.includes(image.type)) throw new Error("Use JPEG, PNG, WebP, or GIF images.");
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await image.arrayBuffer());
    } catch {
      throw new Error("An attached image could not be read.");
    }
    signal?.throwIfAborted();
    if (!matchesImage(bytes, image.type)) throw new Error("An attached image does not match its file type.");
    let base64 = "";
    const chunkSize = 12 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      base64 += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
    }
    encoded.push(`data:${image.type};base64,${base64}`);
  }
  return encoded;
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  if (Number(response.headers.get("Content-Length")) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new AiRequestError("The AI response is too large.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AiRequestError("The AI returned an empty response.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new AiRequestError("The AI response is too large.");
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new AiRequestError("The AI returned an invalid response.");
  }
}

async function requestJson(request: AiRequest, path: string, init: RequestInit, failure: string, limit = providerJsonLimit) {
  const timed = AbortSignal.timeout(timeoutMilliseconds);
  const signal = init.signal ? AbortSignal.any([init.signal, timed]) : timed;
  let rejected: AiRequestError | undefined;
  try {
    signal.throwIfAborted();
    const response = await request(path, { redirect: "error", cache: "no-store", ...init, signal });
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {});
      switch (response.status) {
        case 413: throw new AiRequestError("The AI request is too large.");
        case 429: throw new AiRequestError("Too many AI requests. Wait and try again.");
        case 408:
        case 504: throw new AiRequestError("The AI request timed out.");
        default: throw new AiRequestError(failure);
      }
    }
    const body = response.status === 204 ? undefined : await readJson(response, limit);
    signal.throwIfAborted();
    return body;
  } catch (error) {
    if (error instanceof AiRequestError) rejected = error;
  }
  if (timed.aborted) throw new Error("The AI request timed out.");
  if (init.signal?.aborted) throw new Error("AI request canceled.");
  throw rejected ?? new Error(failure);
}

function checkedSettings(value: unknown) {
  const settings = publicSettingsSchema.safeParse(value);
  if (!settings.success) throw new Error("The server returned invalid AI settings.");
  return settings.data;
}

export function createBrowserAiClient(storage?: AiStorage, request: AiRequest = fetch): AiClient {
  function readSettings(): SavedSettings {
    let raw: string | null;
    try {
      raw = (storage ?? localStorage).getItem(storageKey);
    } catch {
      throw new Error("This browser could not read your AI settings.");
    }
    if (raw === null) return defaults;
    try {
      const saved = savedSettingsSchema.parse(JSON.parse(raw));
      if (saved.baseUrl) providerUrl(saved.baseUrl);
      return saved;
    } catch {
      return defaults;
    }
  }

  return {
    mode: "browser",
    async getSettings() {
      return publicSettings(readSettings());
    },
    async saveSettings(input) {
      const { baseUrl, model, sendImages, key: updatedKey } = cleanSettings(input);
      const previous = readSettings();
      const nextUrl = baseUrl ? providerUrl(baseUrl) : undefined;
      const previousUrl = previous.baseUrl ? providerUrl(previous.baseUrl) : undefined;
      const key = updatedKey ?? (nextUrl?.origin === previousUrl?.origin ? previous.key : "");
      const settings = { baseUrl, model, sendImages, key };
      try {
        (storage ?? localStorage).setItem(storageKey, JSON.stringify(settings));
      } catch {
        throw new Error("This browser could not save your AI settings.");
      }
      return publicSettings(settings);
    },
    async generate({ prompt, source, images = [] }, signal) {
      const { baseUrl, model, key, sendImages } = readSettings();
      if (!baseUrl || !model) throw new Error("Set an AI provider base URL and model in Settings.");
      validateText(prompt, source);
      const url = providerUrl(baseUrl);
      url.pathname = `${url.pathname.replace(/\/+$/, "")}/chat/completions`;
      const attachments = sendImages ? await encodeImages(images, signal) : [];
      const text = source ? `${prompt}\n\nSource material:\n${source}` : prompt;
      const content = attachments.length ? [
        { type: "text", text },
        ...attachments.map((url) => ({ type: "image_url", image_url: { url } })),
      ] : text;
      const response = await requestJson(request, url.href, {
        method: "POST",
        headers: { ...jsonHeaders, ...(key && { Authorization: `Bearer ${key}` }) },
        body: JSON.stringify({ model, messages: [{ role: "system", content: providerInstructions }, { role: "user", content }] }),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal,
      }, "The AI request failed. Check your provider settings and whether it accepts requests from this browser. You can use the external AI flow instead.");
      const result = completionsSchema.safeParse(response);
      const csv = result.success ? result.data.choices[0].message.content : "";
      if (!csv.trim()) throw new Error("The AI returned no CSV.");
      return csv;
    },
  };
}

export function createProxyAiClient(request: AiRequest): AiClient {
  const settingsPath = "/api/ai/settings";
  async function getSettings(signal?: AbortSignal) {
    return checkedSettings(await requestJson(request, settingsPath, { credentials: "same-origin", signal },
      "The server could not load your AI settings.", settingsJsonLimit));
  }

  return {
    mode: "proxy",
    getSettings,
    async saveSettings(input) {
      const settings = cleanSettings(input);
      const response = await requestJson(request, settingsPath, {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify(settings),
        credentials: "same-origin",
      }, "The server could not save your AI settings. Check the provider base URL, model, and API key.", settingsJsonLimit);
      return response === undefined ? getSettings() : checkedSettings(response);
    },
    async generate({ prompt, source, images = [] }, signal) {
      validateText(prompt, source);
      const attachments = images.length && (await getSettings(signal)).sendImages ? await encodeImages(images, signal) : [];
      const response = await requestJson(request, "/api/ai/generate", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ prompt, source, images: attachments }),
        credentials: "same-origin",
        signal,
      }, "The server could not generate a quiz. Check your AI provider settings or use the external AI flow.");
      const result = generationSchema.safeParse(response);
      if (!result.success || !result.data.csv.trim()) throw new Error("The AI returned no CSV.");
      return result.data.csv;
    },
  };
}
