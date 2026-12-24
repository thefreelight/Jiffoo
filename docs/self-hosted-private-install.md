# Jiffoo Self-Hosted private server installation

This portable bundle installs Jiffoo `1.0.154` from
`569c313a546516d079ef82718e86d80e638dc398`. It contains seven prebuilt
Linux amd64 images, deployment files, an environment template and a host
helper. Installation requires no Git checkout, package build, GHCR account,
or public release channel. Get the archive and its SHA-256 sidecar from
your delivery operator over an authenticated channel and confirm the hash
independently.

The release manifest uses the existing `acceptance` local-image identity
mode. It verifies Docker image IDs, platform, application revision/version
labels and deployment bytes. These identities are not registry manifest
digests. The normal GHCR verification path remains unchanged.

## Prepare the server

- Use a Linux amd64 host, Docker Engine, Docker Compose v2.24.4 or newer
  (`!reset`, `--wait`), and standard `sh`, `tar`, `sha256sum` and
  `mktemp`. Test on the actual Engine before opening traffic. The host needs
  space for the extracted image archive, installed layers, persistent data
  and temporary backup/restore copies; budget at least 10 GiB free before
  adding merchant data or retained backups. Size CPU and RAM for the workload.
- Choose a unique project name, an unused loopback HTTPS port, and an
  available `172.30.65.0/24` subnet. Use distinct Admin and Shop DNS hosts.
  The edge certificate must cover both hosts; the key must be readable by
  container UID 1000 through the read-only mount. Keep key and environment
  files protected. Storage, PostgreSQL and Redis are private to Compose.

## Install on a fresh server

From the directory containing the two transferred files, run:

```sh
set -eu
umask 077
bundle=jiffoo-private-1.0.154-569c313a5465-linux-amd64
sha256sum --check --strict "$bundle.tar.gz.sha256"
tar -xzf "$bundle.tar.gz"
cd "$bundle"
sh private-host.sh load
cp -n private.env.example release/deploy/compose/.env
chmod 600 release/deploy/compose/.env
```

Use a new installation directory: do not extract over an installed release.
`load` checks each file, restores the Docker image archive, sets the
edge startup script's executable bit and runs the stock local verifier.

For an engineering review from a trusted source checkout, the optional
read-only `node scripts/check-private-bundle-inventory.mjs CLEAN_EXTRACTED_DIR FULL_SOURCE_SHA`
also checks for extra, unlisted files before site configuration is added.
Use it on the untouched extraction, not the installed release containing
`.env` or site overlays. It does not load images, replace the existing
installer, or authenticate the source of the archive.

Edit `release/deploy/compose/.env` locally. Replace the sample project
name, edge port, bucket, DNS origins and absolute TLS paths. Supply
independent secrets for JWT, the URL-safe PostgreSQL password, S3 root and
application credentials, and the four plugin-related keys. The plugin
encryption key is exactly 32 random bytes encoded as base64; the page,
file and commerce cursor keys are distinct base64 keys of at least 32
random bytes each. Keep the pinned revision, leave Marketplace URL empty,
set `EXTENSION_TEST_SIGNING_MODE=false`, and omit the test signing root.
Never include the filled environment or private TLS key in the delivery
archive. Prepare HTTPS ingress before exposing the project.

```sh
project=jiffoo-store
sh private-host.sh check "$project"
sh private-host.sh start "$project"
docker compose -p "$project" --env-file release/deploy/compose/.env \
  -f release/deploy/compose/compose.yml -f release/deploy/compose/compose.release.yml ps -a
```

Use the name in `COMPOSE_PROJECT_NAME`. `start` validates the manifest and
resolved Compose config again and uses no pulls or builds. On first startup,
check that the one-shot Silo/Pg initialization tasks exited zero and both
APIs, both Workers, Admin and Shop are healthy. Open Admin over HTTPS,
complete the first-owner wizard, and open Shop. The Admin System health
page should show version `1.0.154`, the expected revision and working
background tasks. An edge `/health` response alone does not prove the APIs
and Workers are healthy; also check the Shop host's
`/api/v1/store/context` and the two Worker health states.

### HTTPS reverse proxy

The edge serves HTTPS only on `127.0.0.1:EDGE_PORT`. Configure the host
proxy to route each public or private DNS host to the loopback edge while
preserving the external Host and port. For an Nginx HTTPS frontend, use an
equivalent location in each already configured TLS virtual host; replace
the example port and CA path:

```nginx
location / {
    proxy_pass https://127.0.0.1:18447;
    proxy_set_header Host $http_host;
    proxy_ssl_server_name on;
    proxy_ssl_name $host;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /etc/nginx/jiffoo-edge-ca.pem;
}
```

Set the two configured origins to the exact external HTTPS URLs. The
frontend must reject unrelated hosts. Do not broaden application proxy
trust or accept arbitrary forwarding headers to recover client IPs:
this topology presents the immediate proxy address to the stack.

## Install local extension ZIPs

- In **Appearance & extensions → Plugins → Upload plugin**, select the
  compatible publisher-supplied `.zip` and **Check package**. Review its
  version, publisher or unsigned status, permissions, and database plan.
  Confirm only what you intend to authorize. Install, save configuration
  and enable in the plugin details. Local admission of an unsigned ZIP
  does not authenticate its publisher. Keep test signing disabled and
  leave the prior installation in place when Core rejects a package.
- In **Appearance & extensions → Themes → Upload theme**, choose a
  compatible declarative theme ZIP for Shop or Admin, review the trust
  confirmation, install and explicitly activate it. Verify the result on
  that surface and keep the prior theme available. Do not put executable
  files into a theme ZIP. This delivery uses manual ZIPs and does not
  provide a Marketplace channel.

## Persistence, backup, restore and upgrades

Retain the project name, release directory and the named
`postgres-data`, `redis-data` and `silo-data` volumes. Never use
`down -v` to restart. Keep the original delivery archive off host;
release backups do not include Docker images.

**Back up:** Schedule downtime and stop edge, Shop, Admin, API proxy,
Workers, APIs, Redis and Silo using the active Compose config. Leave
healthy PostgreSQL running and keep all installed containers defined.
Run the native local identity backup with a new destination:

```sh
sh /absolute/current/release/bin/jiffoo-host backup \
  /absolute/current/release jiffoo-store /absolute/backups/backup-001 --acceptance
```

Record the printed manifest SHA-256 and protect the backup off host.
Keep the original image archive, restore instructions and backup together.
Restart with the active Compose config and check both Workers after
maintenance. Do not use the fresh-install wrapper's original Compose
config to replace a generated update or restore config.

**Restore:** Load the backup's recorded images from the matching private
bundle. Stop the entire target project, including PostgreSQL. Use a new
restore directory and the recorded checksum:

```sh
sh /absolute/current/release/bin/jiffoo-host restore \
  /absolute/backups/backup-001 jiffoo-store /absolute/restore-001 \
  BACKUP_MANIFEST_SHA256 --actor OPERATOR --acceptance
```

Use the printed `compose.restore.json` afterward. The restore makes
fresh named volumes and retains the old ones. Redis starts empty.
Reconcile durable jobs and external provider state before resuming
business traffic; restoring a database does not undo external effects.

**Upgrade:** Use a separately verified private target bundle, both
release directories and both sets of local app images. Preserve the
project, TLS, URLs, environment, volumes, network and the exact base
service image IDs (PostgreSQL, Redis, Silo and Nginx). Load the target
with its own `private-host.sh load`, copy the current environment to the
target release without changing live settings, and verify that the current
Core history is an exact checksum prefix of the target. Keep distinct new
state and backup paths outside the releases. Run the updater with
`--acceptance --plan`; review its exact plan, then use the same command
with `--confirm PLAN_SHA256` in place of `--plan`:

```sh
sh /absolute/target/release/bin/jiffoo-host update --acceptance \
  --project jiffoo-store --current-release /absolute/current/release \
  --target-release /absolute/target/release --target-commit TARGET_SOURCE_SHA \
  --state-dir /absolute/update-001 --backup-dir /absolute/backups/update-001 \
  --actor OPERATOR --plan
```

An update plan can record an audit entry. If the installed release, image
IDs or data/migration inventory fail to match, stop and investigate.
The updater can restore prior applications only with proof that no
migration committed. Use the recorded journal for `--resume` or
`--restore-prior` where permitted. After any committed or unknown
migration, keep the system in maintenance and use the verified backup
restore command it prints. Preserve the failed volumes and journal.
There is no certified in-place path from the legacy Jiffoo channel, a
source-only installation or a mixed-image trial. Leave legacy URLs and
updates independent.
