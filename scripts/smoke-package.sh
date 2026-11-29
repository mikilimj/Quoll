#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
version=${1:?release version is required}
arch=${2:?architecture is required}
archive="quoll-${version}-linux-${arch}.tar.gz"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

deploy/install.sh --version "$version" --from-dir release --dry-run
cp "release/$archive" release/SHA256SUMS "$work/"
printf 'corrupted\n' >> "$work/$archive"
if deploy/install.sh --version "$version" --from-dir "$work" --dry-run > "$work/rejection.log" 2>&1; then
  printf '%s\n' 'The installer accepted a corrupted archive' >&2
  exit 1
fi
if [[ $(cat "$work/rejection.log") != *'FAILED'* ]]; then
  cat "$work/rejection.log" >&2
  exit 1
fi

tar -xzf "release/$archive" -C "$work" quoll quoll.service
# Verify the shipped unit against the packaged executable without installing it.
sed -i "s|^ExecStart=/usr/local/bin/quoll$|ExecStart=$work/quoll|" "$work/quoll.service"
systemd-analyze verify --man=no "$work/quoll.service"
scripts/smoke-release.sh "$work/quoll" "$version"
