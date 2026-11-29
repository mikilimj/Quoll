import { useCallback, useState, type ReactNode } from "react";
import { en } from "../app/en";
import { useResource, useTask } from "../app/hooks";
import { Confirm, downloadFile, ErrorText, ReadingError } from "../app/parts";
import { parseBackup, settingsSchema } from "../lib/backup";
import type { Backup, DataRepository, Settings as SettingsValues } from "../lib/repository";

export function Settings({ data, additional }: { data: DataRepository; additional?: ReactNode }) {
  const [restoredVersion, setRestoredVersion] = useState(0);
  const load = useCallback(() => data.progress(), [data]);
  const resource = useResource(load);
  return <section className="sections reading">
    <h1>{en.settings}</h1>
    {resource.value ? <Limits data={data} settings={resource.value.settings} />
      : <ReadingError error={resource.error} retry={resource.retry} />}
    <Backups data={data} restored={() => {
      resource.retry();
      setRestoredVersion((version) => version + 1);
    }} />
    <div className="sections" key={restoredVersion}>{additional}</div>
  </section>;
}

function Limits({ data, settings }: { data: DataRepository; settings: SettingsValues }) {
  const [timeZone, setTimeZone] = useState(settings.timeZone);
  const [newLimit, setNewLimit] = useState(String(settings.newLimit ?? ""));
  const [reviewLimit, setReviewLimit] = useState(String(settings.reviewLimit ?? ""));
  const [saved, setSaved] = useState(false);
  const task = useTask();
  return <form className="surface stack" onSubmit={(event) => {
    event.preventDefault();
    setSaved(false);
    const result = settingsSchema.safeParse({
      timeZone: timeZone.trim(),
      newLimit: newLimit === "" ? null : Number(newLimit),
      reviewLimit: reviewLimit === "" ? null : Number(reviewLimit),
    });
    if (!result.success) {
      task.setError(result.error.issues[0]?.message ?? en.notSaved);
      return;
    }
    void task.run(async () => { await data.saveSettings(result.data); setSaved(true); });
  }}>
    <h2>{en.limits}</h2>
    <div className="control-grid two">
      <label className="field">{en.newLimit}
        <input type="number" min="0" step="1" value={newLimit} onChange={(event) => {
          setNewLimit(event.target.value); setSaved(false);
        }} />
      </label>
      <label className="field">{en.reviewLimit}
        <input type="number" min="0" step="1" value={reviewLimit} onChange={(event) => {
          setReviewLimit(event.target.value); setSaved(false);
        }} />
      </label>
    </div>
    <p className="hint">{en.noLimit}</p>
    <label className="field">{en.timeZone}<input value={timeZone} required onChange={(event) => {
      setTimeZone(event.target.value); setSaved(false);
    }} /><span className="hint">{en.timeZoneHint}</span></label>
    <ErrorText>{task.error}</ErrorText>
    {saved && <p role="status">{en.saved}</p>}
    <div><button className="button primary" type="submit" disabled={task.busy}>{en.settingsSave}</button></div>
  </form>;
}

function Backups({ data, restored }: { data: DataRepository; restored: () => void }) {
  const [backup, setBackup] = useState<Backup>();
  const [fileKey, setFileKey] = useState(0);
  const [success, setSuccess] = useState(false);
  const task = useTask();
  return <section className="surface stack">
    <h2>{en.backup}</h2>
    <p>{en.storage}</p>
    <div><button className="button" type="button" disabled={task.busy} onClick={() => void task.run(async () => {
      downloadFile(`quoll-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(await data.backup(), null, 2), "application/json;charset=utf-8");
    })}>{en.downloadBackup}</button></div>
    <label className="field">{en.restoreFile}
      <input key={fileKey} type="file" accept=".json,application/json" disabled={task.busy}
        onChange={(event) => {
          setSuccess(false);
          const file = event.currentTarget.files?.[0];
          if (file) void task.run(async () => {
            const value = parseBackup(await file.text());
            if (!value) {
              setFileKey((key) => key + 1);
              throw new Error(en.backupInvalid);
            }
            setBackup(value);
          });
        }} />
    </label>
    {success && <p role="status">{en.restored}</p>}
    <ErrorText>{!backup && task.error}</ErrorText>
    {backup && <Confirm title={en.restoreConfirm} action={en.restore} busy={task.busy}
      detail={<div className="stack">
        <p>{en.backupSummary(backup.quizzes.length, backup.cards.length, backup.reviews.length)}</p>
        <ErrorText>{task.error}</ErrorText>
      </div>}
      cancel={() => { task.setError(""); setBackup(undefined); setFileKey((key) => key + 1); }}
      confirm={() => void task.run(async () => {
        await data.restore(backup);
        setBackup(undefined);
        setFileKey((key) => key + 1);
        restored();
        setSuccess(true);
      })} />}
  </section>;
}
