# Hybrid local-first storage

Quoll stores quizzes and FSRS progress in IndexedDB on GitHub Pages, and in
SQLite on a self-hosted server. A self-hosted instance with `AUTH=off` keeps one
shared quiz library but browser-local progress; with `AUTH=on`, libraries and
progress are server-side per user. This keeps the Pages build genuinely useful
with no backend while making self-hosting a real shared library, and it avoids a
cloud storage dependency. The cost is two repository adapters that must stay
schema-compatible, split progress in auth-off mode, and server data that becomes
inactive when auth is turned off (and reappears when it is turned back on).

**Considered options:** browser-only everywhere (simplest, but self-hosting
would only serve files); server-first with a read-only Pages demo (matches the
reference project but makes Pages second-class); cloud sync via Supabase or
Firebase (adds accounts, vendor lock-in, and configuration).

**Consequences:** the same quiz JSON schema is used in both stores; full JSON
backup is required; auth transitions must be documented because progress does
not merge automatically.
