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
