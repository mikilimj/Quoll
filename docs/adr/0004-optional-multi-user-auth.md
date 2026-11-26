# Optional multi-user auth with pending passwords

Accounts are available only in self-hosted mode and are off by default.
`AUTH` is environment-only. An Admin user always exists; when auth is off it is
implicit and user management is disabled. When auth is on, the Admin creates
users with private libraries, and each user has server-side progress. Password
resets create a pending password in addition to the master: using the pending
password promotes it and revokes other sessions. Admin resets expire in 5
minutes; normal-user resets expire in 24 hours; a quick regenerate replaces the
pending password with a 5-minute one. Env-provided Admin credentials always win
and make that account read-only in the UI.

This keeps solo self-hosting simple while supporting a small study group, and
the "pending over existing" model prevents reset-button spam from locking out an
account. The cost is a non-trivial auth state machine, one-time secrets in the
host console, and a CLI recovery path.

**Considered options:** no accounts with a single instance password (simpler,
but no private libraries); full accounts in v1 with email and self-registration
(more surface, spam risk); reverse-proxy auth only (more setup, no per-user
data). The chosen model is the smallest one that supports private libraries and
flat-out lockout recovery.

**Consequences:** auth transitions hide and restore server data; progress is
server-side only with auth on; the Admin cannot read user libraries; passwords
appear once in logs and the admin UI; `ALLOW_INSECURE_PUBLIC` is required to run
public without auth.
