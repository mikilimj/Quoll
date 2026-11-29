#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
version=${1:?release version is required}
arch=${2:?architecture is required}
if [[ ! $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$ || ! $arch =~ ^(amd64|arm64)$ ]]; then
  printf '%s\n' 'Usage: package-linux.sh vX.Y.Z amd64|arm64' >&2
  exit 1
fi

pnpm --dir web exec vite build --outDir ../server/internal/server/dist --emptyOutDir
archive="quoll-${version}-linux-${arch}.tar.gz"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
(
  cd server
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -tags webassets \
    -ldflags "-s -w -X main.version=$version" -o "$work/quoll" ./cmd/quoll
)
cp deploy/quoll.service deploy/quoll.env.example LICENSE "$work/"
mkdir -p release
tar -czf "release/$archive" -C "$work" quoll quoll.service quoll.env.example LICENSE
(
  cd release
  sha256sum "quoll-${version}-linux-"*.tar.gz > SHA256SUMS
)
