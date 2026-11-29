# Build and release Quoll

CI builds the static site and tests Linux packages and containers natively on
amd64 and arm64. Run the following on either Linux architecture using the
[pinned toolchains](../README.md#development), Docker, Compose, `curl`, `jq`,
and `systemd-analyze`.

```sh
pnpm --dir web install --frozen-lockfile
arch=$(go env GOHOSTARCH)
scripts/package-linux.sh v0.0.0-ci "$arch"
scripts/smoke-package.sh v0.0.0-ci "$arch"
scripts/build-image.sh quoll:smoke v0.0.0-ci
scripts/smoke-container.sh quoll:smoke
```

The release workflow runs on version tags such as `v1.0.0`. It publishes the
verified Linux archives, `SHA256SUMS`, the systemd installer, and Compose file
to GitHub Releases with generated release notes. It publishes the tested
container manifests to GHCR under the version and commit-SHA tags. Stable
versions also update `latest`.

## GitHub Pages

The Pages build uses the `/Quoll/` base and runs in browser-local mode. The
workflow copies `index.html` to `404.html` for direct links to app routes. It
builds an artifact on `main` while publication is disabled.

To publish after the release checks pass, choose **GitHub Actions** as the
source in **Settings → Pages**. Set the repository Actions variable
`QUOLL_ENABLE_PAGES` to `true` and run the **GitHub Pages** workflow on `main`.
The deployed app should open at `/Quoll/`, including a direct visit to an app
route. Verify offline launch and offline Study from the deployed origin. If
using a fork under another repository name, update the Pages base and its test
before deploying.

## Release checks

- Pick and clear the public name before publishing. Quoll remains the working
  name. [Quoll-IT](https://quoll-it.com/apps/) already publishes educational
  and quiz apps under a similar name.
- On a physical iPhone and Android device, open the candidate in Safari and
  Chrome. Install it, reopen it from the home screen, go offline, and review an
  item. Reconnect, deliver an updated build, and confirm that the update prompt
  preserves the library and the review after reload.
- After publication, open a deep link under `/Quoll/` and repeat offline Study.
  On amd64 and arm64, verify the published checksum and start the downloaded
  binary and the GHCR image. Confirm readiness with `quoll healthcheck`.

## Performance

Build the Pages and root web artifacts and the embedded binary using the
[development commands](../README.md#development). Run
`node scripts/benchmark.mjs` from the repository root. The script measures
initial JavaScript gzip size, five cold starts against fresh SQLite directories,
and p95 for 100 serial quiz-list requests following five warm-ups. It seeds
100 quizzes of 20 items each, based on the [example quiz](../shared/examples/quoll-example.json).

The 2026-11-29 candidate run used CachyOS Linux on an AMD Ryzen 5 7600X with
32 GB RAM, Node.js 26.13.1, and Go 1.27.4. The initial JavaScript was 145 kB
gzip for Pages and 147 kB for self-hosting.

| Server mode | Quiz-list p95 | Slowest cold start |
| --- | --- | --- |
| Shared library | 2.3 ms | 19.7 ms |
| Private accounts | 2.4 ms | 56.7 ms |
