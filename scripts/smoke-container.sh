#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
export QUOLL_IMAGE=${1:?built image name is required}
export QUOLL_PORT=${QUOLL_DOCKER_SMOKE_PORT:-18460}
base="http://127.0.0.1:$QUOLL_PORT"
tmp=$(mktemp -d)
cp "$root/deploy/compose.yml" "$tmp/compose.yml"
compose=(docker compose --project-name "quoll-smoke-$$" -f "$tmp/compose.yml")
guard="quoll-smoke-$$-guard"
cleanup() {
  docker rm -f "$guard" >/dev/null 2>&1 || true
  "${compose[@]}" down --volumes >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

[[ $(docker image inspect --format '{{.Config.User}}' "$QUOLL_IMAGE") == '65532:65532' ]]
if timeout 15s docker run --rm --name "$guard" -e AUTH=off "$QUOLL_IMAGE" > "$tmp/guard.log" 2>&1; then
  printf '%s\n' 'Unauthenticated container bind was accepted without an override' >&2
  exit 1
fi
if [[ $(cat "$tmp/guard.log") != *'ALLOW_INSECURE_PUBLIC=1'* ]]; then
  cat "$tmp/guard.log" >&2
  exit 1
fi

printf '%s\n' 'AUTH=off' 'ALLOW_INSECURE_PUBLIC=1' > "$tmp/quoll.env"
"${compose[@]}" up --wait --wait-timeout 60
[[ $("${compose[@]}" port quoll 8080) == "127.0.0.1:$QUOLL_PORT" ]]
curl -fsS -H 'Content-Type: application/json' --data-binary "@$root/shared/examples/quoll-example.json" \
  "$base/api/quizzes" > "$tmp/created.json"
quiz_id=$(jq -er .id "$tmp/created.json")
"${compose[@]}" up --force-recreate --wait --wait-timeout 60
curl -fsS "$base/api/quizzes/$quiz_id" > "$tmp/persisted.json"
cmp "$tmp/created.json" "$tmp/persisted.json"

printf '%s\n' 'AUTH=on' > "$tmp/quoll.env"
"${compose[@]}" up --force-recreate --wait --wait-timeout 60
curl -fsS "$base/api/health" > /dev/null
[[ $(curl -sS -o /dev/null -w '%{http_code}' "$base/api/quizzes/$quiz_id") == 401 ]]

reset=$("${compose[@]}" exec -T quoll /usr/local/bin/quoll admin-reset --user Admin)
password=$(sed -n 's/^Pending password: //p' <<< "$reset")
[[ ${#password} -eq 10 ]]
curl -fsS -H 'Content-Type: application/json' --data-binary \
  "$(jq -nc --arg password "$password" '{username:"Admin",$password}')" "$base/api/auth/login" \
  | jq -e '.user.role == "admin"' >/dev/null
