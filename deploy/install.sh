#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf '%s\n' 'Usage: install.sh --version vX.Y.Z [--from-dir DIRECTORY] [--dry-run]'
}
fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

version='' from='' dry_run=0
while (( $# )); do
  case $1 in
    --version) version=${2:?release version is required}; shift 2 ;;
    --from-dir) from=${2:?asset directory is required}; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$ ]] || fail 'Specify a release with --version vX.Y.Z.'
[[ $(uname -s) == Linux ]] || fail 'The systemd installer requires Linux.'
case $(uname -m) in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) fail 'Quoll releases support Linux amd64 and arm64.' ;;
esac
(( dry_run || EUID == 0 )) || fail 'Run the installer as root or pass --dry-run.'

archive="quoll-${version}-linux-${arch}.tar.gz"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ -n $from ]]; then
  cp -- "$from/$archive" "$from/SHA256SUMS" "$work/"
else
  for asset in "$archive" SHA256SUMS; do
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --retry 2 --output "$work/$asset" \
      "https://github.com/mikilimj/Quoll/releases/download/$version/$asset"
  done
fi
(
  cd -- "$work"
  awk -v archive="$archive" '$2 == archive { print }' SHA256SUMS > selected.sha256
  [[ $(wc -l < selected.sha256) == 1 ]] || fail "Expected one checksum for $archive."
  sha256sum --strict --check selected.sha256
  mkdir payload
  for member in quoll quoll.service quoll.env.example; do
    tar -xOzf "$archive" -- "$member" > "payload/$member"
    [[ -s payload/$member ]] || fail "Release asset is missing a nonempty $member."
  done
)

if (( dry_run )); then
  printf '%s\n' "Verified $archive. Would install /usr/local/bin/quoll and quoll.service," \
    'create the quoll service account and /var/lib/quoll if needed, preserve existing settings,' \
    'then enable and restart quoll.service.'
  exit 0
fi

exec 9>/run/lock/quoll-install.lock
flock -x 9
if ! getent group quoll > /dev/null; then
  groupadd --system quoll
fi
if ! id -u quoll > /dev/null 2>&1; then
  useradd --system --gid quoll --home-dir /var/lib/quoll --shell "$(command -v nologin)" quoll
fi
[[ $(id -u quoll) != 0 ]] || fail 'The quoll service account must be non-root.'
install -d -m 0700 -o quoll -g quoll /var/lib/quoll
install -d -m 0700 /etc/quoll
install -d /usr/local/bin /etc/systemd/system
if [[ ! -e /etc/quoll/quoll.env ]]; then
  install -m 0600 "$work/payload/quoll.env.example" /etc/quoll/quoll.env.new
  mv -fT /etc/quoll/quoll.env.new /etc/quoll/quoll.env
fi
install -m 0755 "$work/payload/quoll" /usr/local/bin/quoll.new
mv -fT /usr/local/bin/quoll.new /usr/local/bin/quoll
install -m 0644 "$work/payload/quoll.service" /etc/systemd/system/quoll.service.new
mv -fT /etc/systemd/system/quoll.service.new /etc/systemd/system/quoll.service
systemctl daemon-reload
systemctl enable quoll.service
systemctl restart quoll.service
printf '%s\n' 'Quoll started. Read startup logs with journalctl -u quoll.service.'
