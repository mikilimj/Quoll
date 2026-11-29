import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useResource, useTask } from "../app/hooks";
import { ErrorText, ReadingError } from "../app/parts";
import { aiImageTypes, aiLimits, type AiClient, type AiSettings as SettingsValues } from "../lib/ai";

export function AiSettings({ client }: { client: AiClient }) {
  const load = useCallback(() => client.getSettings(), [client]);
  const resource = useResource(load);

  return <section className="surface stack">
    <h2>AI provider</h2>
    {resource.value ? <AiSettingsForm client={client} initial={resource.value} />
      : <ReadingError error={resource.error} retry={resource.retry} />}
  </section>;
}

function AiSettingsForm({ client, initial }: { client: AiClient; initial: SettingsValues }) {
  const [settings, setSettings] = useState(initial);
  const [key, setKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const task = useTask();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    void task.run(async () => {
      const { baseUrl, model, sendImages } = settings;
      setSettings(await client.saveSettings({ baseUrl, model, sendImages, key: removeKey ? "" : key.trim() || undefined }));
      setKey("");
      setRemoveKey(false);
      setSaved(true);
    });
  }

  return <form className="stack" autoComplete="off" onSubmit={submit} onChange={() => setSaved(false)}>
    <p className="notice">When you generate a quiz, your prompt, source text, and selected images are sent to your configured provider.</p>
    <label className="field">Provider base URL
      <input type="url" placeholder="https://api.openai.com/v1" maxLength={aiLimits.baseUrlChars} value={settings.baseUrl}
        disabled={task.busy} onChange={(event) => setSettings({ ...settings, baseUrl: event.target.value })} />
    </label>
    <label className="field">Model
      <input maxLength={aiLimits.modelChars} value={settings.model} disabled={task.busy}
        onChange={(event) => setSettings({ ...settings, model: event.target.value })} />
    </label>
    <label className="field">API key
      <input type="password" autoComplete="new-password" maxLength={aiLimits.keyChars} value={key}
        disabled={task.busy || removeKey} onChange={(event) => setKey(event.target.value)} />
      <span className="hint">{settings.hasKey ? "An API key is saved. Leave this field empty to keep it for the same provider. " : ""}
        {client.mode === "browser" ? "The key is saved in this browser profile." : "The server stores the key encrypted for your account."}</span>
    </label>
    {settings.hasKey && <label className="choice"><input type="checkbox" checked={removeKey} disabled={task.busy}
      onChange={(event) => { setRemoveKey(event.target.checked); setKey(""); }} /> Remove saved API key</label>}
    <label className="choice"><input type="checkbox" checked={settings.sendImages} disabled={task.busy}
      onChange={(event) => setSettings({ ...settings, sendImages: event.target.checked })} /> Send images to the AI provider</label>
    <ErrorText>{task.error}</ErrorText>
    {saved && <p role="status">AI settings saved.</p>}
    <div><button className="button primary" type="submit" disabled={task.busy}>Save AI settings</button></div>
  </form>;
}

export function AiGenerator({ client, onCsv }: { client: AiClient; onCsv: (csv: string) => void }) {
  const load = useCallback(() => client.getSettings(), [client]);
  const resource = useResource(load);
  const settings = resource.value;

  return <section className="surface stack">
    <h2>Generate with AI</h2>
    {settings ? settings.baseUrl && settings.model
      ? <GenerationForm client={client} settings={settings} onCsv={onCsv} />
      : <p>Set your provider base URL and model in <Link to="/settings">Settings</Link> to generate a quiz here.</p>
      : <ReadingError error={resource.error} retry={resource.retry} />}
  </section>;
}

function GenerationForm({ client, settings, onCsv }: { client: AiClient; settings: SettingsValues; onCsv: (csv: string) => void }) {
  const task = useTask();
  const active = useRef<AbortController | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const [attachmentCount, setAttachmentCount] = useState(0);
  const [status, setStatus] = useState("");
  useEffect(() => () => active.current?.abort(), [client]);

  function clearImages() {
    if (files.current) files.current.value = "";
    setAttachmentCount(0);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const prompt = String(values.get("prompt") ?? "");
    const source = String(values.get("source") ?? "");
    const images = settings.sendImages ? Array.from(files.current?.files ?? []) : [];
    void task.run(async () => {
      const controller = new AbortController();
      active.current = controller;
      setStatus("");
      try {
        const csv = await client.generate({ prompt, source, images }, controller.signal);
        if (controller.signal.aborted) return;
        onCsv(csv);
        clearImages();
        setStatus("CSV ready for preview.");
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        active.current = null;
      }
    });
  }

  return <form className="stack" autoComplete="off" onSubmit={submit}>
    <p className="notice">Generation sends your prompt, source text{settings.sendImages ? ", and any selected images" : ""} to <strong>{settings.baseUrl}</strong>.</p>
    <label className="field">Prompt
      <textarea name="prompt" required rows={3} maxLength={aiLimits.promptBytes} disabled={task.busy} />
    </label>
    <label className="field">Source text (optional)
      <textarea name="source" rows={5} maxLength={aiLimits.sourceBytes} disabled={task.busy} />
    </label>
    {settings.sendImages ? <>
      <label className="field">Source images (optional)
        <input ref={files} type="file" accept={aiImageTypes.join(",")} multiple disabled={task.busy}
          onChange={(event) => setAttachmentCount(event.target.files?.length ?? 0)} />
        <span className="hint">Choose up to 8 JPEG, PNG, WebP, or GIF images with a combined size of 20 MiB or less.</span>
      </label>
      {attachmentCount > 0 && <div><button className="button" type="button" disabled={task.busy} onClick={clearImages}>Clear images</button></div>}
    </> : <p className="hint">Sending images is off in <Link to="/settings">Settings</Link>.</p>}
    <ErrorText>{task.error}</ErrorText>
    {(task.busy || status) && <p role="status">{task.busy ? "Generating a quiz…" : status}</p>}
    <div className="actions">
      <button className="button primary" type="submit" disabled={task.busy}>Generate CSV</button>
      {task.busy && <button className="button" type="button" onClick={() => active.current?.abort()}>Cancel</button>}
    </div>
  </form>;
}
