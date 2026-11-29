#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
binary=$(realpath "${1:?path to the packaged binary}")
version=${2:?expected version}
tmp=$(mktemp -d)
pid=
stop() {
  if [[ -n $pid ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid"
    pid=
  fi
}
cleanup() {
  stop || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

export HOST=127.0.0.1 PORT=${QUOLL_SMOKE_PORT:-18459} AUTH=off
export ALLOW_INSECURE_PUBLIC=0 PUBLIC_URL='' TRUSTED_PROXIES=''
base="http://$HOST:$PORT"

start() {
  export DATA_DIR=$1
  "$binary" > "$tmp/quoll.log" 2>&1 &
  pid=$!
  for _ in {1..50}; do
    if kill -0 "$pid" 2>/dev/null && "$binary" healthcheck 2> "$tmp/healthcheck.log"; then
      return
    fi
    sleep 0.1
  done
  cat "$tmp/quoll.log" "$tmp/healthcheck.log" >&2
  return 1
}

if HOST=0.0.0.0 DATA_DIR="$tmp/rejected" timeout 10s "$binary" > "$tmp/guard.log" 2>&1; then
  printf '%s\n' 'Unauthenticated non-loopback bind was accepted' >&2
  exit 1
fi
if [[ $(cat "$tmp/guard.log") != *'ALLOW_INSECURE_PUBLIC=1'* ]]; then
  cat "$tmp/guard.log" >&2
  exit 1
fi

start "$tmp/original"
health=$(curl -fsS "$base/api/health")
[[ $health == *'"database":"ok"'* && $health == *'"version":"'"$version"'"'* ]]
html=$(curl -fsS "$base/quiz/example")
[[ $html == *'<title>Quoll</title>'* && $html == *'/assets/'* ]]
curl -fsS -H 'Content-Type: application/json' --data-binary "@$root/shared/examples/quoll-example.json" \
  "$base/api/quizzes" > "$tmp/created.json"
quiz_id=$(jq -er .id "$tmp/created.json")
stop

mkdir -m 700 "$tmp/restored"
cp -a "$tmp/original/." "$tmp/restored/"
start "$tmp/restored"
curl -fsS "$base/api/quizzes/$quiz_id" > "$tmp/restored.json"
cmp "$tmp/created.json" "$tmp/restored.json"

stop
export AUTH=on ADMIN_USER=Admin ADMIN_PASSWORD=''
start "$tmp/restored"
reset=$("$binary" admin-reset --user Admin)
password=$(sed -n 's/^Pending password: //p' <<< "$reset")
[[ ${#password} -eq 10 ]]
curl -fsS -H 'Content-Type: application/json' --data-binary \
  "$(jq -nc --arg password "$password" '{username:"Admin",$password}')" "$base/api/auth/login" \
  | jq -e '.user.role == "admin"' >/dev/null

stop
export ADMIN_PASSWORD=quoll-smoke-environment-password
start "$tmp/restored"
if env -u ADMIN_PASSWORD "$binary" admin-reset --user Admin > "$tmp/reset.log" 2>&1; then
  printf '%s\n' 'Admin reset bypassed ADMIN_PASSWORD' >&2
  exit 1
fi
[[ $(cat "$tmp/reset.log") == *'ADMIN_PASSWORD'* ]]
