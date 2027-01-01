# Jiffoo Core operator guide

Jiffoo Core V1 runs on one Linux host with Docker Engine and Docker Compose v2
(2.24.4 or newer). Docker must support Linux amd64 images and Compose's `!reset`
tag. Windows is supported only by the separate local trial harness.

## Local self-hosted candidates

On `dev`, `deploy/compose/compose.yml` and `deploy/compose/Dockerfile` are the
source deployment entrypoints. Configure the Compose example with local hosts,
TLS paths and a unique project before starting it. The root shell launchers on
other repository lines are not `dev` installation entrypoints.

The release acceptance runner builds all three application images and copies
deployment files from an archive of the exact `HEAD` commit. To retain the verified
local bundle and its image tags, set `JIFFOO_KEEP_LOCAL_RELEASE=1` before running
`node scripts/verify-release.mjs` in the release verification environment. The
runner writes the bundle and test report under `e2e/test-results/jiffoo-release-*`.
The bundle needs those images in the local Docker store. Its manifest contains
local image IDs and has no CI identity; it cannot be used as an official GHCR
release or as a portable image archive.

## First deployment

Choose a release built from the exact commit with successful full verification.
Obtain its release directory, including `release.json`, `bin`, and `deploy`.
The production verifier accepts only the pinned official GHCR images in that
manifest. Do not edit its recorded deployment files or its image references.

Set up real shop and Admin domains and DNS. Supply a certificate covering both
names and a private key in regular files readable by UID 1000. Configure your
host's TLS ingress to reach the Compose edge on loopback; the stack publishes
only the edge port on `127.0.0.1`. Do not expose PostgreSQL, Redis or S3 directly.

Copy `deploy/compose/.env.example` to `deploy/compose/.env` inside the release
directory. Replace every placeholder. Generate separate cryptographically
random URL-safe secrets for JWT, database password, S3 root credentials and S3
application credentials. Generate the plugin encryption key as exactly 32 random
bytes encoded as base64. The plugin page token key, the plugin file URL key and
the plugin commerce cursor key are three separate base64 keys of at least 32
random bytes each, and none of them may repeat another secret of the
deployment: the cursor key signs the pages of the permissioned paid-order read
and is shared by every API instance. Keep the S3 application credentials separate from root
credentials: the configured bucket grants only ListBucket, GetObject and
PutObject. Use absolute TLS file paths, HTTPS origins in `STOREFRONT_URL` and
`ADMIN_URL`, the full source commit in `REVISION`, a unique project name, and an
unused edge port. Protect `.env` and the TLS private key from other host users.
Keep the fixed Compose subnet free. Secrets must never enter Git or terminal logs.

In the command examples replace the uppercase placeholders with your actual
values. `RELEASE_DIRECTORY` and all backup, target and state directories must be
absolute Linux paths. The directory containing each new destination must exist.

```sh
sh RELEASE_DIRECTORY/bin/jiffoo-host verify RELEASE_DIRECTORY SOURCE_COMMIT
docker compose --project-name PROJECT --env-file RELEASE_DIRECTORY/deploy/compose/.env -f RELEASE_DIRECTORY/deploy/compose/compose.yml -f RELEASE_DIRECTORY/deploy/compose/compose.release.yml up -d --no-build --wait --wait-timeout 600 edge
```

Open Admin and finish the first-install wizard to create your administrator.
The Admin system health page displays the image's version and short source
commit. Its version is build identity; it is not an operator setting.

## Proxy trust

Set `TRUSTED_PROXIES` independently for the API and Shop. The value is a
comma-separated list of explicit IP addresses or CIDR ranges for proxies that
connect **directly** to that service. The default is empty: no forwarding
headers are trusted. Do not put arbitrary client networks in this list.

When a reverse proxy fronts the Shop, list its connecting address in the Shop
environment. Start the Shop with `node apps/shop/server.mjs` (or `pnpm --filter
shop start` from the workspace); do not use `next start`. The Shop uses Next's
default build output and sanitizes forwarding headers before Next processes
requests.

When a reverse proxy fronts the API, list its connecting address in the API
environment. Include the Shop's connecting address in the API list so the API
can use the single sanitized `X-Forwarded-For` value sent by the Shop. For
same-machine development this may be `127.0.0.1,::1`, but a production
deployment should list only its actual connecting proxies and Shop addresses.

## Edge deadlines and limits towards Core

The Admin and Shop edges call Core over HTTP, and every call carries a
deadline. A Core that stops answering therefore fails the edge request
instead of holding it. The same four variables configure both edges; the
deployment sample `deploy/compose/.env.example` lists them, and the Compose
file passes each variable to the service that reads it.

| Variable | Read by | Default | Meaning |
| --- | --- | --- | --- |
| `CORE_EDGE_TIMEOUT_MS` | Admin, Shop | `30000` | Deadline for the headers of a Core answer. A Core that misses it makes the Admin answer `503` with `API_SERVICE_UNAVAILABLE` and the Shop answer `503` with `SHOP_TEMPORARILY_UNAVAILABLE`. |
| `CORE_EDGE_BODY_TIMEOUT_MS` | Admin, Shop | `300000` | Deadline for the body of a Core answer, counted from the arrival of its headers. It is longer than the header deadline so that a legitimate large transfer is not cut. |
| `CORE_EDGE_MAX_REQUEST_BYTES` | Admin | `33554432` | The largest request body the Admin proxy buffers. A larger body is refused with `413` and `PAYLOAD_TOO_LARGE` before it reaches Core. |
| `CORE_EDGE_MAX_RESPONSE_BYTES` | Shop | `16777216` | The largest Core answer the Shop transport buffers. A larger answer fails with the explicit code `CORE_RESPONSE_TOO_LARGE` instead of a silent truncation. |

A value that is not a positive integer falls back to the default, so a
mistyped variable cannot remove a deadline or a limit.

Raise `CORE_EDGE_TIMEOUT_MS` when the Core is slow to produce its headers.
Raise `CORE_EDGE_BODY_TIMEOUT_MS` when a legitimate export, a large plugin
asset or a large download takes longer than five minutes to transfer. Raise
`CORE_EDGE_MAX_REQUEST_BYTES` when the deployment uploads files larger than
32 MiB to the Admin, and `CORE_EDGE_MAX_RESPONSE_BYTES` when the Shop must
accept a Core answer larger than 16 MiB. Every deadline that passes writes a
structured record with the event `edge_core_degraded` to the log of the edge
process, so the degradations can be counted by their surface and their
reason.

## Processes

Both the API process and the worker process must run. Start them with
`pnpm --filter api start` and `pnpm --filter api start:worker`, respectively;
for development use `pnpm --filter api dev` and `pnpm --filter api dev:worker`.
Root `pnpm start` and `pnpm dev` include both processes alongside their existing
applications. The worker runs notification delivery, unpaid-order timeout,
payment reconciliation and event processing. The worker exits at startup if
Redis is unavailable.

## The extension marketplace

Set EXTENSION_MARKETPLACE_URL to the operator's static catalog URL. The
marketplace requires HTTPS; HTTP is allowed only on 127.0.0.1 when
EXTENSION_TEST_SIGNING_MODE=true or NODE_ENV=test. Catalog and package
requests reject redirects, package URLs must remain on the catalog origin,
and marketplace installation accepts signed plugin packages only. The variable
may be left empty: browsing is then unavailable and local package upload still
works.

EXTENSION_TEST_SIGNING_MODE defaults to false and is available in any
environment. Configure API and worker consistently. Enabling it requires
JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY to be a valid Ed25519 public key distinct
from the official root. Startup rejects invalid mode values, a root supplied
while the mode is off, and a missing, invalid or official root while it is on.
API and worker warn when enabled; authenticated Admin shows the banner and
labels test-root packages Test-signed. Official-root override inputs remain
restricted to NODE_ENV=test.

Turning the mode off blocks use of installed test-signed plugins. It does not
convert them into official packages or prevent Core startup solely because
they remain installed.

## Backup

Schedule a maintenance window. Stop every stack container except PostgreSQL;
the backup command proves this state instead of assuming traffic has drained.
Run it while the full installed stack's stopped containers still exist.

```sh
docker compose --project-name PROJECT --env-file RELEASE_DIRECTORY/deploy/compose/.env -f RELEASE_DIRECTORY/deploy/compose/compose.yml -f RELEASE_DIRECTORY/deploy/compose/compose.release.yml stop -t 45 edge shop admin api-lb worker-1 worker-2 api-1 api-2 redis silo
sh RELEASE_DIRECTORY/bin/jiffoo-host backup RELEASE_DIRECTORY PROJECT BACKUP_DIRECTORY
docker compose --project-name PROJECT --env-file RELEASE_DIRECTORY/deploy/compose/.env -f RELEASE_DIRECTORY/deploy/compose/compose.yml -f RELEASE_DIRECTORY/deploy/compose/compose.release.yml up -d --no-build --wait --wait-timeout 600 edge
```

After an update or restore, use its printed Compose configuration with `-f`
instead of the original pair of files for subsequent stop/start commands.
After any host or Docker restart, confirm that both workers are healthy as well
as the API, Admin and Shop. A responsive HTTPS edge alone does not prove that
worker jobs are running. All long-running services use Docker's
`unless-stopped` policy. It lets Docker resume
previously running containers after the engine returns and retry unexpected
process exits. An explicit `docker compose stop` holds those containers stopped
across an engine restart. The one-shot initialization services do not restart
automatically.

Engine restarts do not run Compose dependency checks, and an unhealthy
healthcheck alone does not restart a container. Verify dependency health and
both worker heartbeats after recovery.
Before explicitly resuming maintenance-stopped workers, inspect pending or
leased work and provider configuration. Use the active Compose configuration
and start the complete stack when bringing the installation back into service.
An explicit Compose start, up, or recreation can release the maintenance hold.
An installed release adopts the new policies only when the approved deployment
applies them; the release updater lists the changes in the plan and requires
confirmation of that plan digest.

### Diagnosing task progress

Use the private Worker health port from the deployment host. `/health/live`
checks whether the process responds. `/healthz` checks whether the Worker has
started and can reach its PostgreSQL and Redis dependencies. The Admin health
summary reports Redis heartbeats and queue details to authenticated operators.
A successful poll, recent heartbeat, or HTTP 200 can coexist with a stalled
queue.

Read `/health/queues` for pending plugin tasks and pending final failure hooks.
Future retries do not count as due. The sample is capped at 1,000 rows per queue
and cached for ten seconds on each Worker. A `null` sample means the queue
could not be measured; `due: 0` with `oldestDueAgeSeconds: null` means no due
row was found. `due` counts scheduled demand before scheduler eligibility and
slot checks. A due row can be legitimately waiting for capacity or recovery.

Compare `pluginTaskOutcomes` on `/healthz` across both Workers. Counters are
local to `instanceId` and reset at restart. Use these starting thresholds for
manual triage and adjust them to the installation's workload:

- **Pending queue stall:** Sample both Workers twice, at least two minutes
  apart. Investigate a nonempty queue whose oldest due age grows past two
  minutes while the relevant committed counters stay unchanged across both
  samples. Check task eligibility, slot use, active lease renewals and recent
  Worker replacements. Reestablish the baseline if an instance changes.
- **Repeated failure:** Investigate a rise of five or more retries, terminal
  failures, or expirations in a five minute window. Review the correlated task
  records to distinguish a failing handler, dependency failure, and lease
  recovery. An expiry may also schedule a retry or end the task; do not sum
  these counters as distinct failures.
- **Slow processing:** Separate time waiting to claim from handler execution
  and terminal persistence. Compare handler duration with the task's declared
  runtime and recent healthy runs. A handler completion record alone does not
  prove its result was persisted. Start with repeated durations above 80% of
  the declared runtime or a settlement with no committed outcome.

Join Worker records by task ID, claim ID and fence. A new claim or fence for
the same task indicates a separate execution. Inspect committed settlement or
recovery records before deciding whether to intervene. Expiry of final failure
hooks is reported as a committed batch; use the protected task detail for an
individual hook. Global progress can mask an installation-specific stall, so
check the oldest due work even if other tasks keep completing. The private diagnostic
surfaces are for host operators; do not publish the Worker health port or
expose detailed logs through the edge. No automatic alert delivery is wired
to these signals.

The backup includes the PostgreSQL logical dump (including roles), S3 object
archive, resolved deployment configuration, `.env`, TLS files, release manifest
and release deployment files. It does not contain Docker images: keep the
recorded immutable images available. Redis is deliberately excluded and is empty
after restore. The backup holds secrets and customer data. Protect an off-host
copy, restrict access and rehearse restoration. Keep `backup.sha256`; the command
prints the manifest SHA-256 needed to confirm restore. Do not edit backup files.

## Update

Prepare and verify the new release first. Copy the current `.env` into the target
release's `deploy/compose` directory, preserving credentials and store URLs.
Select new, distinct state and backup directories outside either release.
Supply installed plugin packages with `--plugin-packages` when their updates
are part of the plan. The current release must match the running deployment.

```sh
sh TARGET_RELEASE/bin/jiffoo-host verify TARGET_RELEASE TARGET_COMMIT
sh TARGET_RELEASE/bin/jiffoo-host update --project PROJECT --current-release CURRENT_RELEASE --target-release TARGET_RELEASE --target-commit TARGET_COMMIT --state-dir STATE_DIRECTORY --backup-dir BACKUP_DIRECTORY --actor OPERATOR --plan
sh TARGET_RELEASE/bin/jiffoo-host update --project PROJECT --current-release CURRENT_RELEASE --target-release TARGET_RELEASE --target-commit TARGET_COMMIT --state-dir STATE_DIRECTORY --backup-dir BACKUP_DIRECTORY --actor OPERATOR --confirm PLAN_SHA256
```

Read the plan, including Core and plugin migrations, release identities and
backup location. Use the exact printed plan digest as `PLAN_SHA256`; migrations
require this confirmation. The helper stops applications, proves maintenance,
creates and verifies a backup, audits Core and plugin histories before migration
writes, applies transactional Core migrations and fenced plugin migrations,
recreates the stack and waits for health.

The plan also lists any restart policy and Docker log retention changes.
Review these before confirming. A new log configuration takes effect on
container recreation. Export the incident window to protected storage before
recreation if you need to retain logs from the old containers.

The supported input is an installed release whose verified source manifest
matches its containers. Keep the existing project, data services, credentials,
URLs and TLS configuration. The applied Core migration names and checksums must
match the current release and form an exact prefix of the target history.
Review plugin package hashes and migration histories as part of the plan.
The plan can write an operator audit entry. A source checkout, a mutable tag,
deployment with a mixed set of application revisions, or an older installation
without verified release metadata needs a separate compatibility assessment.

Before any migration commits, an update failure can automatically restore the
previous application. Once any migration committed or its outcome is unknown,
application rollback is forbidden. Use the exact printed restore command and
the pre-update backup. Do not manually restart old applications over migrated
data. The durable journal records each phase; `--resume` judges interrupted state
only and does not silently repeat writes. `--restore-prior` requires proof that
no migration committed. Keep update state and backup directories for recovery.

## Restore

Stop every target stack container, including PostgreSQL. Restore requires a new
directory and the exact backup manifest SHA-256. It verifies checksums, release
identity and disk space before creating fresh named data volumes. Old volumes
are retained. Existing stopped containers are recreated against the restored
configuration, and the recorded release must become healthy.

```sh
docker compose --project-name PROJECT -f ACTIVE_CONFIG stop -t 45
sh RELEASE_DIRECTORY/bin/jiffoo-host restore BACKUP_DIRECTORY PROJECT RESTORE_DIRECTORY BACKUP_SHA256 --actor OPERATOR
docker compose --project-name PROJECT -f RESTORE_DIRECTORY/compose.restore.json ps -a
```

Use the printed restored release directory and `compose.restore.json` for future
operations. Do not reuse the old Compose configuration: it targets old volumes.
Redis starts empty. The restore directory contains secrets and customer data too.
Keep old volumes until you have independently validated the restored store.

Core update and successful restore operations write Admin audit events in the
stack's own database. Update requires `--actor`; restore requires `--actor` too.
Update entries record the operation identity, release versions and commits, plan
digest, committed migration names, final result and backup directory name only.
Restore entries record the actor, backup manifest digest and restored release.
An update audit written after its backup can disappear when that backup is
restored. The external host journal remains the update record; retain it alongside
the backup. A plan run records its run kind separately from an applied update.

## Troubleshooting and limits

Inspect `docker compose --project-name PROJECT -f ACTIVE_CONFIG ps -a` and service
logs. Check TLS file permissions, free disk space, occupied ports/subnets, image
availability and health output. On schema/history drift, stop: do not edit a
migration or force a schema push. On update failure preserve the journal, backup
and logs, then follow the printed recovery command. Do not delete retained old
volumes while investigating. Host locks prevent concurrent backup/update/restore.

Use the active Compose configuration, including all release or restore overlays.
Capture recent diagnostics with `logs --since 15m --tail 200 SERVICE` and check
the container's state, health, restart count and effective log driver with
`docker inspect`. Each container's stdout/stderr uses `json-file` rotation at
about 20 MiB per file with up to five files, including the current file. The
window depends on the log rate. Keep the log files under Docker's control and
treat exported diagnostics as sensitive. This limit does not cover volumes
or application files.

Probe `/health/live` and `/health` over HTTPS on the configured hosts, then open
the Admin login and a Shop page. Edge liveness confirms nginx responds; Edge
readiness checks Core API dependencies and can return 503 while they recover.
Neither proves that the frontend's upstream or both Workers are serving. If
Admin alone returns 502, check its container health and compare the address in
the Edge error with `docker compose ... exec -T edge getent hosts admin`.
Both Admin homepage and plugin-page routes follow Docker DNS when Admin is
replaced; an Edge reload is not part of a normal application restart.

For an isolated application fault, diagnose the dependency first. With the
other replica healthy and its work accounted for, restart the affected API or
Worker only: `docker compose ... restart -t 45 SERVICE`. For Admin or Shop,
restart that service only and check its HTTPS route. Afterward, confirm health,
fresh Worker heartbeats, and progress of already queued work. Do not replay
orders or payments to check recovery. For a shared dependency outage, check
disk and dependency health before resuming clients. On recovery, check both
replicas, both HTTPS hosts, and the queue again. Preserve the installed project,
named volumes and credentials throughout.

V1 uses single-host PostgreSQL, Redis and S3-compatible data services. Multiple
API and worker instances do not provide data-service HA. There is no automatic
off-host backup, rolling zero-downtime update, Kubernetes delivery or Admin update
UI. Production host commands are Linux-only; the Windows trial is a local harness,
not a production hosting recommendation.
# Native initialization retirement

For a locally adopted deployment, use the current verified management tooling
and the original reviewed adoption receipt. Plan the conversion with
`jiffoo-host update --retire-initializers --plan`, then apply only with the
exact confirmed plan digest and a verified native backup. On interruption use
the original invocation with `--resume`; do not restart the old Compose graph.
On rollback, restart or subsequent updates, keep the retirement state and the
new management tooling even when the application images are rolled back.
For subsequent update and backup operations pass `--retirement-state` pointing
to the protected completed conversion state. For ordinary startup of an
already converted installation, use the recorded update operation with
`--restart`, rather than the fresh-install private package entry point.
After v2 conversion, independently invoking obsolete management scripts or
manually changing the project's Docker resources is unsupported. Engine
administrators remain responsible for access to Docker and to backup data.

## Optional administrator single sign-on

Password sign-in remains available. Leave `ADMIN_OIDC_CONFIG` unset for a
standalone installation. Enabling OpenID Connect requires Redis 6.2 or later
and an existing local administrator or active staff account for every person.

Register a confidential client at the trusted issuer. Enable authorization
code flow, PKCE S256, the `openid` scope, `client_secret_basic` and signed RS256
ID tokens. Register one exact HTTPS redirect URI on the configured `ADMIN_URL`
origin. Choose a login path with locale `en`, `zh-Hans` or `zh-Hant`. The same
callback serves all languages. Disable logging of query strings, referrers,
authorization headers and request or response bodies at any external proxy.

Pass the following JSON as one secret environment variable named
`ADMIN_OIDC_CONFIG` to the API replicas. Replace every example value with
the registered settings. Keep the secret outside version control and browser
configuration. For Compose, supply the JSON as a single line.

```json
{
  "issuer": "https://id.example.org",
  "authorizationEndpoint": "https://id.example.org/authorize",
  "tokenEndpoint": "https://id.example.org/token",
  "jwksUri": "https://id.example.org/jwks",
  "redirectUri": "https://admin.example.org/en/auth/login",
  "clientId": "registered-client",
  "clientSecret": "<registered secret>",
  "mappings": [
    {
      "issuer": "https://id.example.org",
      "subject": "<exact subject for this client>",
      "adminId": "<existing local administrator ID>"
    }
  ]
}
```

Use the exact case-sensitive issuer and subject from the provider. Duplicate
subjects, inconsistent issuers, invalid URLs and empty mappings disable SSO.
No accounts are created. Email and provider roles cannot grant access.
The local account must be active, have the ADMIN role and have no removal
timestamp. Its existing permissions and session revocation rules still apply.

After restarting the API replicas, check `GET /api/v1/auth/oidc` for
`data.enabled`, then use the single sign-on button in Admin. Complete the
redirect in the same tab within five minutes. The browser posts the code
and tab binding to the API. Only a local session is returned. A failed
transaction requires a fresh attempt. Keep a tested local recovery login.

To start sign-in from a trusted launcher, link to the Admin login page with
the exact fragment `#sso`, for example `https://admin.example.org/en/auth/login#sso`.
Use no query parameters. Keep the registered callback URI free of fragments.
After session restoration, an enabled instance starts sign-in once for a
signed-out visitor. Ordinary login links keep the password form. If the
provider fails, the visitor can retry manually or sign in locally.

To disable SSO, remove the variable and restart the API replicas. Removing a
mapping blocks future sign-ins after restart. Revoke existing sessions using
local account controls when withdrawing access. Signing out of Admin does
not sign the user out of the identity provider.
