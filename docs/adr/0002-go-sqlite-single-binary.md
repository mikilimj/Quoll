# Go + SQLite single binary

The frontend is a React + Vite + TypeScript SPA. The self-hosted backend is Go
with SQLite, and the built SPA is embedded in the server binary. This gives the
smallest practical runtime footprint, a static binary with no Node dependency,
and the simplest systemd and Docker artifacts, while React keeps the frontend
universal. The cost is a second language in the repository.

**Considered options:** Bun + Hono + SQLite (one language and a compiled binary,
but a younger runtime and a larger memory/image footprint); Node + Express +
SQLite (most familiar, heaviest, and no easy single binary); SvelteKit with an
adapter (lean frontend, but no single-binary server and a fiddly static/server
split).

**Consequences:** domain logic stays in TypeScript and the Go server is a thin
API/storage layer; SQLite uses a pure-Go driver so cross-compilation and static
binaries remain possible; Go must be installed in the development environment.
