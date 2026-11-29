# Self-host Quoll

Quoll runs on Linux amd64 and arm64. Use Docker Compose or install the release
binary as a systemd service. The default examples publish only on host
loopback. Open `http://127.0.0.1:8080` on the host or use the HTTPS setup below
for access from other devices.

## Docker Compose

Download `compose.yml` from the [Quoll release][releases] you want to run. Put it
in a dedicated directory and run these commands there with Docker Compose
v2.24 or later. Set `QUOLL_IMAGE` to the matching version tag in a `.env` file
for predictable upgrades. Set `QUOLL_PORT` there to change the host port.

```dotenv
QUOLL_IMAGE=ghcr.io/mikilimj/quoll:v1.0.0
QUOLL_PORT=8080
```

```sh
docker compose pull
docker compose up --wait
docker compose logs quoll
curl --fail http://127.0.0.1:8080/api/health
```

The image runs as UID/GID `65532:65532`. The named volume mounted at `/data`
holds SQLite and the generated AI master key, if present. Keep the volume
when stopping or replacing the container. The default `AUTH=on` enables private
accounts. Find the initial Admin password in the host's Compose logs.

Docker publishes only on `127.0.0.1` on the host. Quoll binds `0.0.0.0` inside
the container so Docker can reach it. For a shared library on a trusted host,
create `quoll.env` beside `compose.yml` and recreate the container.

```dotenv
AUTH=off
ALLOW_INSECURE_PUBLIC=1
```

The override permits the container bind. Every client that can reach this port
can read or modify the shared library. Keep the host mapping on loopback and
restrict access to the Docker network. Put any Quoll settings and secrets in
`quoll.env` and protect it with `chmod 600 quoll.env`.

You can also run the image directly with the same host mapping and a volume.

```sh
docker run -d --name quoll --restart unless-stopped \
  -p 127.0.0.1:8080:8080 -v quoll-data:/data \
  -e AUTH=on ghcr.io/mikilimj/quoll:v1.0.0
```

## systemd

Download `install.sh` from the [Quoll release][releases]. Read it, replace
`v1.0.0` with your chosen release, then verify and install it.

```sh
bash install.sh --version v1.0.0 --dry-run
sudo bash install.sh --version v1.0.0
sudo journalctl -u quoll.service -n 30 --no-pager
curl --fail http://127.0.0.1:8080/api/health
```

The installer selects your architecture and verifies the archive against the
release's `SHA256SUMS` before installing the binary and unit. For an offline
install, download both assets from the same release into one directory and pass
`--from-dir /path/to/assets`.

The unit runs as the `quoll` system user. It stores its data in
`/var/lib/quoll` and reads `/etc/quoll/quoll.env`. The unit's writable service
state is confined to `/var/lib/quoll` and its private temporary directory.
The supplied environment starts with `AUTH=off` on loopback. Edit the file and
restart the unit to enable accounts. Retrieve the initial Admin password from
the journal and restrict access to the service logs.

```sh
sudoedit /etc/quoll/quoll.env
sudo systemctl restart quoll.service
sudo journalctl -u quoll.service -n 30 --no-pager
```

## Recover Admin access

Run the recovery command against a service already started with `AUTH=on`.
It prints a pending password that expires after five minutes. Sign in with it
to replace the current password. Use the configured username after `--user`
if it differs from `Admin`.

With Docker Compose, run this in the directory that contains `compose.yml`.
The container already has the correct account and `DATA_DIR=/data`.

```sh
docker compose exec quoll /usr/local/bin/quoll admin-reset --user Admin
```

With the supplied systemd service, run Quoll as the service account with
`DATA_DIR=/var/lib/quoll`.

```sh
sudo -u quoll env AUTH=on DATA_DIR=/var/lib/quoll \
  /usr/local/bin/quoll admin-reset --user Admin
```

If `ADMIN_PASSWORD` manages the Admin account, change its value in
`quoll.env` for Compose or `/etc/quoll/quoll.env` for systemd. Recreate the
container with `docker compose up --force-recreate --wait` or restart the
service with `sudo systemctl restart quoll.service` to apply it. The configured
password takes precedence over CLI recovery.

## HTTPS and reverse proxies

Keep the application on loopback on the host and terminate HTTPS at the proxy.
Set `PUBLIC_URL` to the exact HTTPS origin that users open, for example
`https://quiz.example.com`. An HTTPS `PUBLIC_URL` enables Secure session cookies
and establishes the expected origin for authenticated writes. Use this URL for
browser access after configuring it. Keep `AUTH=on` for public access unless the
proxy authenticates everyone who can reach Quoll.

`TRUSTED_PROXIES` accepts a comma-separated list of CIDRs. Quoll uses those CIDRs
to decide whether to accept forwarded client identity and protocol headers.
Trust only the actual proxy source address as seen by the app. For a proxy on
the same host as a systemd installation, use `127.0.0.1/32` if it connects over
IPv4. Docker's published port can show up inside Quoll as a bridge gateway.
Check its actual address before trusting it. Leave `TRUSTED_PROXIES` unset if
you rely on `PUBLIC_URL` for HTTPS and the proxy address for rate limiting.

- **Caddy.** Point your domain's DNS at the host, allow HTTPS and HTTP for
  Caddy, and adapt the [example Caddyfile](../deploy/Caddyfile.example). To put
  Basic Auth in front of a shared library, generate a bcrypt hash with
  `caddy hash-password` and enable the `basic_auth` block. Quoll's port stays
  on loopback. [Caddy HTTPS][caddy-https], [Caddy Basic Auth][caddy-auth].
- **Cloudflare Tunnel and Access.** Create an Access application with an
  explicit allow policy for your hostname. Install `cloudflared` on the host
  and point a named tunnel's published application route at
  `http://127.0.0.1:8080`. Enable **Protect with Access** so `cloudflared`
  validates the Access token. Set `PUBLIC_URL` to the tunnel's HTTPS hostname.
  [Cloudflare setup][cloudflare-access].
- **Tailscale.** Run `sudo tailscale serve --bg 8080` on the host and set
  `PUBLIC_URL` to the HTTPS URL it prints. Use your tailnet policy to limit who
  can reach the machine. Tailscale Serve keeps the service within the tailnet.
  [Tailscale Serve][tailscale-serve].

## Backup and restore

Use the Settings backup for portable quiz and progress data. A complete server
snapshot also preserves accounts, settings, and credentials encrypted in
SQLite. Keep your operator snapshots and environment files private. Preserve
`secret.key` when it was generated in the data directory. If `QUOLL_SECRET_KEY`
is set externally, back up that exact value through your secret store and
provide it again on restore. SQLite can be recovered without this value, but
users will have to re-enter any previously encrypted AI credentials.

### Docker Compose snapshot

Stop Quoll before copying the data directory. The commands below save the
volume contents and an optional copy of `quoll.env` to a private local path.

```sh
umask 077
backup=$(mktemp -d "$PWD/quoll-snapshot.XXXXXXXX")
mkdir "$backup/data"
docker compose stop quoll
container=$(docker compose ps --all --quiet quoll)
docker cp "$container:/data/." "$backup/data/"
if test -f quoll.env; then cp quoll.env "$backup/"; fi
docker compose up --wait
```

To test a restore, use a fresh Compose project and a separate host port. Use
the version that created the snapshot, and make its saved environment and
external secrets available to the new project before starting it. This
example assumes `backup` still points to the snapshot above.

```sh
mkdir -m 700 quoll-restored
cp compose.yml quoll-restored/
if test -f .env; then cp .env quoll-restored/; fi
if test -f "$backup/quoll.env"; then cp "$backup/quoll.env" quoll-restored/; fi
cd quoll-restored
export QUOLL_PORT=8081
docker compose --project-name quoll-restored create quoll
container=$(docker compose --project-name quoll-restored ps --all --quiet quoll)
docker run --rm --volumes-from "$container" \
  -v "$backup/data:/backup:ro" alpine:3 \
  sh -ec 'cp -a /backup/. /data/; chown -R 65532:65532 /data'
docker compose --project-name quoll-restored up --wait
curl --fail http://127.0.0.1:8081/api/health
```

Open the restored app and check the expected library. If `PUBLIC_URL` is set
to an HTTPS origin, use a distinct HTTPS proxy URL for the restore test and
set it in the restored environment.

### systemd snapshot

Run this against a stopped service. Save the snapshot to private storage.

```sh
umask 077
backup=$(mktemp -d "$PWD/quoll-snapshot.XXXXXXXX")
sudo systemctl stop quoll.service
sudo cp -a /var/lib/quoll "$backup/data"
sudo cp -a /etc/quoll/quoll.env "$backup/"
sudo systemctl start quoll.service
```

For an online database copy, use SQLite's `VACUUM INTO` on a fresh filename.
The following command creates a consistent database file while Quoll is
running. Back up the matching environment and key alongside it, with no
credential-key change between copies. Keep the staging directory private.

```sh
sudo install -d -m 0700 -o quoll -g quoll /var/lib/quoll-snapshot
sudo -u quoll sqlite3 /var/lib/quoll/quoll.db \
  '.timeout 5000' "VACUUM INTO '/var/lib/quoll-snapshot/quoll.db';"
```

To restore systemd data, stop the service. Move `/var/lib/quoll` aside to an
unused name, create it fresh, and copy the complete saved data into it. The
same procedure can test a restore on a fresh host. Review the saved
`quoll.env` and make any externally supplied key available before starting.

```sh
sudo systemctl stop quoll.service
sudo mv -T /var/lib/quoll /var/lib/quoll.pre-restore
sudo install -d -m 0700 -o quoll -g quoll /var/lib/quoll
sudo cp -a "$backup/data/." /var/lib/quoll/
sudo chown -R quoll:quoll /var/lib/quoll
sudo install -m 0600 "$backup/quoll.env" /etc/quoll/quoll.env
sudo systemctl start quoll.service
curl --fail http://127.0.0.1:8080/api/health
```

### Upgrades

Take a snapshot before switching versions. For Compose, change `QUOLL_IMAGE`
to the new version and run `docker compose pull` and `docker compose up --wait`.
For systemd, run the installer for the new version. It preserves the service
configuration and database and restarts the unit. SQLite migrations run at
startup. Check the version in `/api/health` and open your library after the
upgrade. To roll back an upgrade that migrated the database, use the older
version together with its pre-upgrade snapshot.

## Build a local image

Install Docker with BuildKit enabled, then run from a source checkout. The
command uses the repository's Node, pnpm and Go pins.

```sh
scripts/build-image.sh quoll:local
QUOLL_IMAGE=quoll:local docker compose -f deploy/compose.yml up --wait
```

[releases]: https://github.com/mikilimj/Quoll/releases
[caddy-https]: https://caddyserver.com/docs/automatic-https
[caddy-auth]: https://caddyserver.com/docs/caddyfile/directives/basic_auth
[cloudflare-access]: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/
[tailscale-serve]: https://tailscale.com/docs/reference/tailscale-cli/serve
