import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { en } from "../app/en";
import { useResource, useTask } from "../app/hooks";
import { ErrorText, ReadingError } from "../app/parts";
import { aiImageTypes, aiLimits, type AiClient, type AiSettings as SettingsValues } from "../lib/ai";

export function AiSettings({ client }: { client: AiClient }) {
  const load = useCallback(() => client.getSettings(), [client]);
  const resource = useResource(load);

  return <section className="surface stack">
    <h2>{en.ai.provider}</h2>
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
    <p className="notice">{en.ai.privacy}</p>
    <label className="field">{en.ai.baseUrl}
      <input type="url" placeholder={en.ai.baseUrlExample} maxLength={aiLimits.baseUrlChars} value={settings.baseUrl}
        disabled={task.busy} onChange={(event) => setSettings({ ...settings, baseUrl: event.target.value })} />
    </label>
    <label className="field">{en.ai.model}
      <input maxLength={aiLimits.modelChars} value={settings.model} disabled={task.busy}
        onChange={(event) => setSettings({ ...settings, model: event.target.value })} />
    </label>
    <label className="field">{en.ai.key}
      <input type="password" autoComplete="new-password" maxLength={aiLimits.keyChars} value={key}
        disabled={task.busy || removeKey} onChange={(event) => setKey(event.target.value)} />
      <span className="hint">{settings.hasKey ? en.ai.savedKey : ""}
        {client.mode === "browser" ? en.ai.browserKey : en.ai.serverKey}</span>
    </label>
    {settings.hasKey && <label className="choice"><input type="checkbox" checked={removeKey} disabled={task.busy}
      onChange={(event) => { setRemoveKey(event.target.checked); setKey(""); }} /> {en.ai.removeKey}</label>}
    <label className="choice"><input type="checkbox" checked={settings.sendImages} disabled={task.busy}
      onChange={(event) => setSettings({ ...settings, sendImages: event.target.checked })} /> {en.ai.sendImages}</label>
    <ErrorText>{task.error}</ErrorText>
    {saved && <p role="status">{en.ai.saved}</p>}
    <div><button className="button primary" type="submit" disabled={task.busy}>{en.ai.save}</button></div>
  </form>;
}

export function AiGenerator({ client, onCsv }: { client: AiClient; onCsv: (csv: string) => void }) {
  const load = useCallback(() => client.getSettings(), [client]);
  const resource = useResource(load);
  const settings = resource.value;

  return <section className="surface stack">
    <h2>{en.ai.generate}</h2>
    {settings ? settings.baseUrl && settings.model
      ? <GenerationForm client={client} settings={settings} onCsv={onCsv} />
      : <p>{en.ai.configureStart}<Link to="/settings">{en.settings}</Link>{en.ai.configureEnd}</p>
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
        setStatus(en.ai.ready);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        active.current = null;
      }
    });
  }

  return <form className="stack" autoComplete="off" onSubmit={submit}>
    <p className="notice">{en.ai.noticeStart}{settings.sendImages ? en.ai.noticeImages : ""}{en.ai.noticeProvider}<strong>{settings.baseUrl}</strong>{en.ai.noticeEnd}</p>
    <label className="field">{en.ai.prompt}
      <textarea name="prompt" required rows={3} maxLength={aiLimits.promptBytes} disabled={task.busy} />
    </label>
    <label className="field">{en.ai.source}
      <textarea name="source" rows={5} maxLength={aiLimits.sourceBytes} disabled={task.busy} />
    </label>
    {settings.sendImages ? <>
      <label className="field">{en.ai.images}
        <input ref={files} type="file" accept={aiImageTypes.join(",")} multiple disabled={task.busy}
          onChange={(event) => setAttachmentCount(event.target.files?.length ?? 0)} />
        <span className="hint">{en.ai.imageHint}</span>
      </label>
      {attachmentCount > 0 && <div><button className="button" type="button" disabled={task.busy} onClick={clearImages}>{en.ai.clearImages}</button></div>}
    </> : <p className="hint">{en.ai.imagesOff}<Link to="/settings">{en.settings}</Link>{en.ai.noticeEnd}</p>}
    <ErrorText>{task.error}</ErrorText>
    {(task.busy || status) && <p role="status">{task.busy ? en.ai.generating : status}</p>}
    <div className="actions">
      <button className="button primary" type="submit" disabled={task.busy}>{en.ai.generateCsv}</button>
      {task.busy && <button className="button" type="button" onClick={() => active.current?.abort()}>{en.cancel}</button>}
    </div>
  </form>;
}
