# Windows workstation asset register

Snapshot: 2026-12-23, Docker context `desktop-linux`. This is the local
Jiffoo operating index. The detailed resource, Git, disk and environment
inventories are in the owner-restricted
`%LOCALAPPDATA%\JiffooAssetGovernance\2026-12-23`. The reports contain
metadata, not environment values, credentials, signing-key contents or
customer records. This audit did not delete, stop, migrate or deploy anything.

## Protected deployment and environments

**Retain jiffoo-local-use on 127.0.0.1:18447.**
[Admin](https://admin.local-use.localhost:18447/) and
[Shop](https://shop.local-use.localhost:18447/en); site root
`%LOCALAPPDATA%\JiffooLocalUse`. Use the local restricted access handoff
for credentials. Product: `1.0.154` from
`569c313a546516d079ef82718e86d80e638dc398`. Its exact local Docker image
IDs, Compose sources, published ports and mount/network references are
in `docker-inventory.json`; do not treat them as registry digests.

| Port / project | Observed runtime | Data and decision |
| --- | --- | --- |
| 18447 / `jiffoo-local-use` | 11 healthy residents, three successful init containers, two Worker heartbeats. Subnet `172.30.70.0/24`. PostgreSQL, Redis, Silo and Workers use `unless-stopped`; edge, proxies and serving apps use `no`. | `jiffoo_core`, system ID `7722405392913641513`, Redis default DB. Owner's private deployment; retain its complete resource graph. |
| 18446 / `jiffoo-plugin-life-1222` | 11 healthy residents, two Worker heartbeats. Serving and Worker images at `569c313a5465`; older init backend `24451927d298`. Subnet `172.30.69.0/24`; same selective restart policy. | `jiffoo_core_test`, ID `7722027383203594280`, Redis default DB. Historical isolated plugin/theme/Worker acceptance; zero orders, payments or provider accounts. Keep as comparison until its archive and recovery record is approved; then consider a separate stop. |
| 18445 / `jiffoo-sh-dev-1222` | Nine healthy residents; two stopped Workers and no heartbeats. Admin `b1718e02533a`, API/Worker `24451927d298`, Shop `b068b43234c4`, subnet `172.30.68.0/24`. Restart policy `no`. | `jiffoo_core_test`, ID `7721990093387530280`, Redis default DB. Historical canonical acceptance, Stripe enabled with two provider-account rows in total. Plan archive and controlled stop separately; do not start the Workers, redirect a listener or treat this mixed-image stack as a native update source. |

All three ledgers matched 52 finished migrations, zero rollbacks and ordered
name/raw SQL checksum manifest SHA-256
`d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`.
For each project retain the exact project prefix plus `_postgres-data`,
`_redis-data` and `_silo-data`. Docker reports respectively:
18447 **72.64 MB / 5.71 MB / 27.93 kB**, 18446
**71.88 MB / 60.29 MB / 25.71 kB**, 18445
**73.19 MB / 15.67 MB / 25.71 kB**. The separate shared verification
containers `jiffoo-sh-dev-gate-pg` (55432) and
`jiffoo-sh-dev-gate-redis` (56379) are not personal deployment stores;
retain them and the exclusive verification locks.

Under `JiffooLocalUse\backups`, rehashed against the sidecars:
`bootstrap-verified.tar.gz` is 87,507 bytes, SHA-256
`e67ee9b2e7f5f50e750910823e0a3bc30306471b7576a0d1ba4f422425dc0652`;
`functional-verified.tar.gz` is 96,485 bytes, SHA-256
`508da04530fdc9adc653d79dc040fea80821bb26cc22ceb5e71d47c3278e7cd7`,
stock manifest hash
`235f38e07c611cdb95fee4238cc99eadb726554199d363e2bbe6b3ad38d481b6`.
The [acceptance record](self-hosted-acceptance-register.md#final-local-functional-acceptance)
records the earlier full member verification. No independent, verified
backup of the actual 18445 or 18446 volumes was established in the
reviewed locations. A CI fixture, a trial-host volume or an application
image bundle is not such a backup.

For fresh installation use the [private install guide](self-hosted-private-install.md)
and the original transfer bundle. Daily health checks: 11 residents
healthy, both Worker heartbeats, Admin and Shop over HTTPS. On Windows,
manage the existing project with the same pinned Linux Docker CLI helper
used during acceptance and the Linux-visible site path under
`/run/desktop/mnt/host/c/Users/11948/AppData/Local/JiffooLocalUse`.
Always select `-p jiffoo-local-use` and use the site `.env`, `compose.yml`
and `compose.release.yml`. Start with
`up -d --no-build --pull never --wait --wait-timeout 600 edge`;
shut down using `stop -t 45` with the same config. Keep all named
volumes and do not assume a daemon restart recovers the entire site.

For backup, quiesce the owner's edge, frontend, API proxy, APIs, Workers,
Redis and Silo; leave working PostgreSQL running. Use the stock
`jiffoo-host backup CURRENT_RELEASE jiffoo-local-use NEW_BACKUP_DIR --acceptance`
through the pinned Linux helper with daemon-visible scratch storage.
Protect the verified backup off host and restart with the active
Compose config. The prior [owner acceptance](self-hosted-acceptance-register.md#final-local-functional-acceptance)
records the Windows helper pattern. Only perform a separately approved
recovery using matching local image IDs, the exact backup manifest hash,
fresh volumes and the generated restore configuration. Keep the prior
volumes. Adopt the updater's plan guard before attempting native updates;
do not repoint a legacy installation at this bundle.

## Repository ownership

Counts refer to cached tracking refs, not a fresh fetch. Full Git
metadata includes exact HEAD, branch/detached status, remotes, per-file
tracked/untracked status, refs, upstream divergence, head commits absent
from all cached remotes and git-common-dir identity. Nothing was
switched, synced, stashed or rewritten; the snapshot predates this
register's own documentation change.

| Checkout | Verified status and purpose |
| --- | --- |
| `C:\Personal Develop\jiffoo\Jiffoo` | Core, bundle builder and runtime: `dev` at `6a345a0f21b618327cef859ff541a60e1e5651db`, origin `thefreelight/Jiffoo`, upstream +8, one untracked historical approval packet. SDK/library sources are `packages/plugin-sdk`, `plugin-bridge`, `plugin-ui`, `shared` here. |
| `C:\Personal Develop\jiffoo\jiffoo-extensions-official` | Official extensions: `dev` at `86116fb195833eb67009a2983ca1dfb68ae743ee`, origin `thefreelight/jiffoo-extensions-official`, upstream -1, 80 tracked status entries and 25 untracked. Preserve three `refs/jiffoo-local/self-hosted-distribution/*` refs and both official-extension worktrees. |
| `C:\Personal Develop\jiffoo\jiffoo-mall-core` | Separate managed Core: `dev` at `dffe38635975bf6de8b6170bd76fa2ffd24a09d8`, origin `thefreelight/jiffoo-mall-core`, clean and even with cached upstream. Owns Docker project `api`. |
| `C:\Personal Develop\jiffoo-workspace` | Coordination checkout: `main` `6a79f38a222cb22282e3748f670750c53658ec4d`, origin `thefreelight/jiffoo-workspace`, +2/-630, 1 tracked and 1 untracked change. |
| `C:\Personal Develop\jiffoo\jiffoo-workspace` | Independent checkout of the same coordination remote: `main` `599145100def94c6fd76eeb25749007e3ff79f27`, -630, 4 tracked changes. Preserve, including the organization worktree and detached comparison. |
| `C:\Personal Develop\imager-core` and `C:\Personal Develop\jiffoo\worktrees\imager-deployment` | Imager history and trial lineage. HEADs `6908539b40e4428b4366a3be7988f287a35d746e` and `5f30acbc2ab527ba7ffe4212ba54f18fc0f9bb5c`, with 17 and 19 head commits absent from cached remotes. Preserve. Neighboring `imagerAI` and `super_boss` are separate and excluded from cleanup. |

Do not touch Core worktrees: `jiffoo-core-extension-boundary`
(3 tracked/8 untracked), `jiffoo-lane-orders`, `jiffoo-lane-plugins`,
detached `affiliate-verification/Jiffoo` (38 tracked/16 untracked),
`g1-uiux-closeout/jiffoo-core-extension-boundary` (53 tracked), and
`jiffoo-self-hosted-orders/Jiffoo` (one local-only head commit). All 19
checkouts/worktrees and exact refs are in `git-inventory.json`.

## Disk and security observations

| Scope | Measurement and interpretation |
| --- | --- |
| Docker Desktop | 147 containers (36 running), 56 images (27 referenced), 130 volumes (66 referenced), 16 networks and 447 cache records. Daemon reports images 40.18 GB, containers 7.805 GB, volumes 7.882 GB and cache 43.33 GB. Corresponding reclaimable displays 13.84 / 7.804 / 2.855 / 21.34 GB are global, overlap, and are not an approved Jiffoo cleanup amount. |
| Host disk | Docker's `docker_data.vhdx` is 106,537,418,752 bytes; Windows allocation query returned the same value. It holds unrelated assets too. Docker layer deletion is not a promise of equivalent host free space or VHDX shrink. No compaction or Docker restart proposed. |
| Ports | The three Self-Hosted ports and both shared gate ports are loopback. Managed Core's separate `jiffoo-core-api-test-db` / `jiffoo-core-api-test-redis` publish 5498 / 6398 on IPv4/IPv6 wildcard. Flag for the managed owner, do not modify. Workbench proxy loopback 27570, PAAS lifecycle data and unattributed database/broker containers are no-touch. Active and configured stopped ports are recorded separately. |
| Acceptance files | Core test results total 1,547,857,860 bytes, including 1,490,587,082 bytes for private delivery. Separate `e2e-evidence` is 504,938,894 bytes and `jiffoo-sh-closure` 375,052,110 bytes. Retain logs, release manifests and fixtures. |
| Reproducible storage | Managed `.turbo\cache`: 2,708,356,951 bytes/608 files, Git-ignored. Shared pnpm v3 store: 11,500,668,516 bytes/213,416 files. Managed/Core/official root dependency trees: 2.132 / 1.230 / 0.655 GB. These are counted file lengths; not additive reclaimed space when links or caches overlap. Live Node/Turbo/Next processes exist with some roots unproven. |

`C:\Personal Develop\jiffoo-owner-keys` is the separate signing authority,
outside deployments, repos and backups. Inspected ACL metadata only:
the directory inherits broad Users read and Authenticated Users modify
grants, and a direct regular file also shows a broad Allow ACL with
inheritance enabled. This demonstrates permissions, not evidence of
access or compromise. No key names, contents, fingerprints or copies
were collected; no ACL or key was changed. Owner should separately
review access and the intended least-privilege ACL. The owner's runtime
access JSON, TLS key and backup directory showed only owner,
Administrators and SYSTEM allowed. The new dated governance inventory
directory is also owner-restricted. Never put QA access files in Git or
copy signing material into a backup or cleanup archive.

## Cleanup proposal for central approval

| Class | Exact asset and proposed operation | Reclaim and recovery conditions |
| --- | --- | --- |
| Retain | 18447 and its complete dependency graph, 18445/18446 pending specific retirement approval, the verification pair, original archive and sidecar, every database volume, repository, local ref, backup, credential and accepted artifact. | No cleanup. Do not infer a volume is disposable from zero current mounts. Keep historical release image IDs even when no container uses them, until their acceptance/rollback provenance is reviewed and archived. |
| Archive, not delete | `jiffoo-sh-close` (18444), `jiffoo-sh-1222` (18443), `jiffoo-trial` (8443) and `jiffoo-trial-imager` (8444) are already exited or partially created. Preserve exact Docker/config/data relationships. `%LOCALAPPDATA%\JiffooCanonicalAcceptance\old-next-bkSwjj` is an older build snapshot, 1,291,522,613 bytes. | Preserve unique evidence. A separately approved hash-verified archive can relocate older build material later; four old projects' writable layers total only 995,328 bytes. Historical DB/host-data volumes are not part of any removal batch. |
| A: archive before approving removal | Exited `jiffoo-pages-fix-regression` (ID `4664782fb4121ff35e316a48550f1a73c0b15f2e1ef1778bff12841360befb02`) and `jiffoo-pages-fix-local` (ID `a5a6fa769df467da7f8659743ccecaa605349781189d19b642691ba56c04f0b2`). Both only mount the Core checkout read-only, have no publishes or named volumes, and use bridge. | **7,802,335,232 Docker writable bytes** (2,244,399,104 + 5,557,936,128). They generated accepted Pages artifacts; read-only diff showed substantial `/app` outputs, so preserve unique worker build/HTTP evidence before removing them. Review only known artifact paths, not a broad root export or credentials. Verify no dependent container/workstream. Retain their shared image tag, network and all binds. |
| B: safe only after A and reference check | Single scratch file `C:\Personal Develop\jiffoo\Jiffoo\e2e\test-results\jiffoo-private-569c313a\package\validation\jiffoo-private-1.0.154-569c313a5465-linux-amd64\images.tar`. A's stopped containers cover this path through their checkout bind. | **740,895,744 Windows file bytes**, single hardlink, SHA-256 `db2a02a031e23d81223a0bd66f849b4bebf95f0ff59d761ec0d109ed9132e800`. Same as the separately retained compressed archive's member and installed copy. Recheck all live and stopped binds after A and verify the delivery archive and hashes; delete only the literal validation file. Retain validation records; re-extract the verified transfer archive to recover a complete inspection tree. Never delete the installed copy. |
| Further decision | Managed `C:\Personal Develop\jiffoo\jiffoo-mall-core\.turbo\cache` and Core `apps\admin\.next` (63,925,182 bytes; covered by A's binds); shared pnpm store, historical verification containers and BuildKit cache. | Resolve process/owner dependencies, then approve individual generated files if still warranted. Cache records: 306 shared and only four with explicit Jiffoo hints; no reliable Jiffoo-only cache reclaim amount. No global prune or volume deletion. |

The retained transfer archive is 728,951,285 bytes; its SHA-256 was
rechecked as
`b7379a92facb333d78b1810e52ec9726f6a20853685028d1787fa3ce2133698d`.
For A, the exact command after evidence preservation and approval is
`docker container rm jiffoo-pages-fix-regression jiffoo-pages-fix-local`
(no force or volume removal). B is a separate literal file operation
after the mount/ref rescan. Do not add image deletion, Docker compact,
recursive clean, Git cleanup, key handling or other projects to A/B.
Keep the host-file reclaim and daemon-layer reclaim separate in reporting.

## Recommended layout

Keep owning source repositories and worktrees in place; use the active
coordination checkout for project planning, Core docs for operations,
and the owner-only dated inventory directory for audits and any later
archive index. The durable local site, credentials/TLS and backups stay
under `JiffooLocalUse`. Keep the current original transfer package and
sidecar until a separately approved relocation updates every reference;
maintain a verified off-host copy. Separate accepted evidence from
reproducible build output. Keep the key authority at its current
independent path, outside deployment, repository and QA directories.
