#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
image=${1:?image name is required}
version=${2:-dev}
source=https://github.com/mikilimj/Quoll
if [[ -n ${GITHUB_REPOSITORY:-} ]]; then
  source="${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY"
fi

docker build --file deploy/Dockerfile --tag "$image" \
  --build-arg "NODE_VERSION=$(cat .node-version)" \
  --build-arg "GO_VERSION=$(awk '$1 == "go" { print $2 }' server/go.mod)" \
  --build-arg "VERSION=$version" --build-arg "SOURCE=$source" .
