# AI key handling and image passthrough

AI generation has two paths. In the Pages build and in self-hosted `AUTH=off`
mode, the browser calls an OpenAI-compatible provider directly and keeps the API
key in `localStorage`. In self-hosted `AUTH=on` mode, the key is encrypted per
account in SQLite and the server proxies requests, so the key is never returned
to the browser. Images may be attached explicitly and are sent to the provider;
Quoll never stores or logs them. The proxy uses an allowlisted host set, denies
private and link-local addresses, does not follow redirects, and caps request
sizes and timeouts.

This is the only design that keeps the Pages build backend-free while providing
at-rest protection for account keys on a server. It also preserves the
requirement that Quoll itself does not host images. The cost is a server master
key lifecycle, an SSRF surface, and provider-specific CORS differences in
client-side mode.

**Considered options:** client-side keys everywhere (simplest, but no encrypted
per-account storage); server-side keys everywhere (requires a server on Pages and
makes the server see every request); no in-app AI (external only). The split
model was chosen because the external-AI path always remains available.

**Consequences:** losing the server master key makes stored keys unrecoverable;
the AI proxy must be allowlisted and audited; the privacy notice must be explicit
because images leave the device when the user attaches them.
