# Security policy

Quoll is currently a release candidate. Security fixes target `main`.
There is no stable-version support window yet.

## Report a vulnerability privately

Use GitHub's **Report a vulnerability** option in this repository's
**Security** tab if it is available. Do not put exploit details, credentials,
personal backups, session cookies, or raw authenticated traces in a public
issue. If private reporting is unavailable, open an issue asking the
maintainer to enable private vulnerability reporting without including the
sensitive details.

Include the revision, affected mode, minimal reproduction, expected impact,
and a sanitized example. Use disposable accounts and fake provider keys when
demonstrating a problem. Ordinary non-security bugs can use GitHub issues.

## Deployment and data

- Browser data and browser AI credentials rely on the browser profile's
  protection. Keep regular JSON backups and protect their contents.
- Public self-hosted installations should use HTTPS and accounts, or a proxy
  that authenticates every client. Shared mode allows every reachable client
  to edit the shared library.
- Generated passwords intentionally appear once in host logs and, where
  applicable, the Admin interface. Restrict access to those logs.
- Protect the data directory, environment files, and AI master key. Back up
  the master key with SQLite to retain access to encrypted credentials.
- Prompts and attached images go to the configured AI provider. External
  item images contact their original websites.

See [the self-hosting guide](docs/SELF-HOSTING.md) for supported installation,
proxy, backup, restore, and recovery procedures, and the
[specification](docs/QUOLL-SPEC.md#21-security-and-privacy) for the threat model.
