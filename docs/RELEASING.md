# Build and release Quoll

CI builds the static site and tests Linux packages and containers natively on
amd64 and arm64. Run the following on either Linux architecture using the
[pinned toolchains](../CONTRIBUTING.md#set-up-a-checkout), Docker, Compose,
`curl`, `jq`, and `systemd-analyze`.

```sh
pnpm --dir web install --frozen-lockfile
arch=$(go env GOHOSTARCH)
scripts/package-linux.sh v0.0.0-ci "$arch"
scripts/smoke-package.sh v0.0.0-ci "$arch"
scripts/build-image.sh quoll:smoke v0.0.0-ci
scripts/smoke-container.sh quoll:smoke
```

The release workflow runs the web and Go checks on version tags such as
`v1.0.0`. It publishes the verified Linux archives, `SHA256SUMS`, the systemd
installer, and Compose file to GitHub Releases with generated release notes.
It publishes the tested container manifests to GHCR under the version and
commit-SHA tags. Stable versions also update `latest`.

GHCR creates the package as private on its first upload. After the workflow
uploads its first image, open the package’s **Package settings**, choose
**Change visibility → Public**, and rerun any failed jobs. The workflow
verifies that both architectures can pull and start the commit-SHA image
without credentials before publishing version tags or GitHub Release assets.
[GitHub package visibility settings][ghcr-visibility].

## GitHub Pages

The [public Pages app](https://mikilimj.github.io/Quoll/) is a release-candidate
browser build. It uses the `/Quoll/` base and runs in browser-local mode. The
workflow copies `index.html` to `404.html` for direct links to app routes.
Pushes to `main` build an artifact and deploy it when `QUOLL_ENABLE_PAGES` is
`true` (enabled for this repository).

To configure publication in another repository, choose **GitHub Actions** as the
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
[development commands][source-build]. Run
`node scripts/benchmark.mjs` from the repository root. The script measures
initial JavaScript gzip size, five cold starts against fresh SQLite directories,
and p95 for 100 serial quiz-list requests following five warm-ups. It seeds
100 quizzes of 20 items each, based on the [example quiz](../shared/examples/quoll-example.json).

The 2026-11-29 candidate run used CachyOS Linux on an AMD Ryzen 5 7600X with
32 GB RAM, Node.js 26.13.1, and Go 1.27.4. The initial JavaScript was 145 kB
gzip for Pages and 147 kB for self-hosting.

| Server mode | Quiz-list p95 | Slowest cold start |
| --- | --- | --- |
| Shared library | 2.6 ms | 23.1 ms |
| Private accounts | 2.3 ms | 67.0 ms |

[ghcr-visibility]: https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility
[source-build]: ../CONTRIBUTING.md#run-the-self-hosted-app-from-source
