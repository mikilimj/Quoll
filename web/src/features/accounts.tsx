import { useCallback, useState } from "react";
import { NavLink } from "react-router";
import { en } from "../app/en";
import { useResource, useTask } from "../app/hooks";
import { Confirm, ErrorText, ReadingError } from "../app/parts";
import { assertResponse, type RequestApi, type Session, type User } from "../lib/server";

const usersPath = "/api/admin/users";
const usernamePattern = "[A-Za-z0-9._\\-]{3,32}";
const accountText = {
  add: "Create user",
  title: "Users",
  current: "Current password",
  next: "New password",
  change: "Change password",
  changed: "Password changed.",
  managed: "The host manages the Admin password through ADMIN_PASSWORD.",
  status: "Account status",
  enabled: "Enabled",
  disabled: "Disabled",
  enable: "Enable",
  disable: "Disable",
  rename: "Rename",
  reset: "Reset password",
  quick: "Regenerate for 5 minutes",
  delete: "Delete user",
  deleteConfirm: "Delete this user and their private library and progress?",
  pending: "Pending password",
  pendingHint: "Give this password to the user securely. It is shown once and becomes their password after the first login.",
  expiry: "Expires",
} as const;

type AdminUser = User & { disabled: boolean; envManaged: boolean };
type Pending = { user: AdminUser; pendingPassword: string; expiresAt: string };

async function json<T>(request: RequestApi, route: string, init?: RequestInit): Promise<T> {
  const response = await request(route, init);
  await assertResponse(response);
  return response.json() as Promise<T>;
}

export function SignIn({ request, update }: { request: RequestApi; update: (session: Session) => void }) {
  const task = useTask();
  return <main id="content" className="wrap content">
    <div className="reading sections">
      <h1>{en.quoll}</h1>
      <form className="surface stack" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void task.run(async () => {
          update(await json<Session>(request, "/api/auth/login", {
            method: "POST", body: JSON.stringify({ username: values.get("username"), password: values.get("password") }),
          }));
        });
      }}>
        <h2>{en.signIn}</h2>
        <label className="field">{en.user}<input name="username" autoComplete="username" required /></label>
        <label className="field">{en.password}<input name="password" type="password" autoComplete="current-password" required /></label>
        <ErrorText>{task.error}</ErrorText>
        <div><button className="button primary" type="submit" disabled={task.busy}>{en.signIn}</button></div>
      </form>
    </div>
  </main>;
}

export function AccountNavigation({ session, request, logout }: {
  session: Session; request: RequestApi; logout: () => void;
}) {
  const task = useTask();
  return <>
    {session.user.role === "admin" && <NavLink to="/admin/users">{en.manageUsers}</NavLink>}
    <button type="button" className="button" disabled={task.busy} onClick={() => void task.run(async () => {
      await assertResponse(await request("/api/auth/logout", { method: "POST" }));
      logout();
    })}>{en.signOut}</button>
    <ErrorText>{task.error}</ErrorText>
  </>;
}

export function PasswordSettings({ session, request, update }: {
  session: Session; request: RequestApi; update: (session: Session) => void;
}) {
  const task = useTask();
  const [saved, setSaved] = useState(false);

  if (session.envManaged) return <section className="surface stack">
    <h2>{accountText.change}</h2><p>{accountText.managed}</p>
  </section>;

  return <form className="surface stack" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setSaved(false);
    void task.run(async () => {
      const next = await json<Session>(request, "/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: values.get("current"), newPassword: values.get("next") }),
      });
      form.reset();
      setSaved(true);
      update(next);
    });
  }}>
    <h2>{accountText.change}</h2>
    <label className="field">{accountText.current}
      <input name="current" type="password" autoComplete="current-password" required />
    </label>
    <label className="field">{accountText.next}
      <input name="next" type="password" autoComplete="new-password" minLength={10} maxLength={128} required />
    </label>
    <ErrorText>{task.error}</ErrorText>
    {saved && <p role="status">{accountText.changed}</p>}
    <div><button type="submit" className="button" disabled={task.busy}>{accountText.change}</button></div>
  </form>;
}

export function AdminUsers({ request }: { request: RequestApi }) {
  const load = useCallback(() => json<AdminUser[]>(request, usersPath), [request]);
  const users = useResource(load);
  const [pending, setPending] = useState<Pending>();
  const task = useTask();
  function create(form: HTMLFormElement) {
    const username = new FormData(form).get("username");
    void task.run(async () => {
      setPending(await json<Pending>(request, usersPath, {
        method: "POST", body: JSON.stringify({ username }),
      }));
      form.reset();
      users.retry();
    });
  }

  return <section className="sections reading">
    <h1>{accountText.title}</h1>
    <form className="surface stack" onSubmit={(event) => { event.preventDefault(); create(event.currentTarget); }}>
      <h2>{accountText.add}</h2>
      <label className="field">{en.user}<input name="username" pattern={usernamePattern} required /></label>
      <ErrorText>{task.error}</ErrorText>
      <div><button type="submit" className="button primary" disabled={task.busy}>{accountText.add}</button></div>
    </form>
    {pending && <section className="surface stack" aria-label={accountText.pending}>
      <h2>{accountText.pending}</h2>
      <p>{pending.user.username} <code>{pending.pendingPassword}</code></p>
      <p>{accountText.expiry} <time dateTime={pending.expiresAt}>{new Date(pending.expiresAt).toLocaleString()}</time></p>
      <p>{accountText.pendingHint}</p>
      <div><button type="button" className="button" onClick={() => setPending(undefined)}>{en.close}</button></div>
    </section>}
    {users.value
      ? <div className="stack">{users.value.map((user) =>
        <UserRow key={user.id} user={user} request={request} onChange={users.retry} showPassword={setPending} />)}</div>
      : <ReadingError error={users.error} retry={users.retry} />}
  </section>;
}

function UserRow({ user, request, onChange, showPassword }: {
  user: AdminUser; request: RequestApi; onChange: () => void; showPassword: (pending: Pending) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const task = useTask();
  const path = `${usersPath}/${encodeURIComponent(user.id)}`;
  function patch(value: { username?: FormDataEntryValue | null; disabled?: boolean }) {
    void task.run(async () => {
      await json<AdminUser>(request, path, { method: "PATCH", body: JSON.stringify(value) });
      setEditing(false);
      onChange();
    });
  }
  function reset(quick: boolean) {
    void task.run(async () => {
      showPassword(await json<Pending>(request, `${path}/reset${quick ? "?quick=true" : ""}`, { method: "POST" }));
    });
  }
  return <section className="surface stack" aria-label={user.username}>
    <div className="spread">
      <h2>{user.username}</h2>
      <span className="muted">{user.disabled ? accountText.disabled : accountText.enabled}</span>
    </div>
    {user.envManaged ? <p className="muted">{accountText.managed}</p> : <div className="actions">
      <button type="button" className="button" disabled={task.busy} onClick={() => reset(false)}>{accountText.reset}</button>
      <button type="button" className="button" disabled={task.busy} onClick={() => reset(true)}>{accountText.quick}</button>
      {user.role === "user" && <>
        <button type="button" className="button" disabled={task.busy} onClick={() => setEditing(!editing)}>{accountText.rename}</button>
        <button type="button" className="button" disabled={task.busy} onClick={() => patch({ disabled: !user.disabled })}>
          {user.disabled ? accountText.enable : accountText.disable}
        </button>
        <button type="button" className="button danger" disabled={task.busy} onClick={() => setConfirm(true)}>{accountText.delete}</button>
      </>}
    </div>}
    {editing && <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      patch({ username: new FormData(event.currentTarget).get("username") });
    }}>
      <label className="field">{en.user}<input name="username" defaultValue={user.username} pattern={usernamePattern} required /></label>
      <div><button type="submit" className="button primary" disabled={task.busy}>{accountText.rename}</button></div>
    </form>}
    <ErrorText>{!confirm && task.error}</ErrorText>
    {confirm && <Confirm title={accountText.deleteConfirm} action={accountText.delete} busy={task.busy}
      cancel={() => setConfirm(false)} detail={<ErrorText>{task.error}</ErrorText>} confirm={() => void task.run(async () => {
        await assertResponse(await request(path, { method: "DELETE" }));
        onChange();
      })} />}
  </section>;
}
