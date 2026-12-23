# Windows workstation asset register

Snapshot: 2026-12-23, Docker context `desktop-linux`. This is the local
Jiffoo operating index. The detailed resource, Git, disk and environment
inventories are in the owner-restricted
`%LOCALAPPDATA%\JiffooAssetGovernance\2026-12-23`. The reports contain
metadata, not environment values, credentials, signing-key contents or
customer records. The dated inventory is the pre-cleanup snapshot; exact
retirement operations and live verification are in its
`cleanup-execution` subdirectory.

## Protected deployment and environments

**jiffoo-local-use on 127.0.0.1:18447 is the sole active Self-Hosted deployment.**
[Admin](https://admin.local-use.localhost:18447/) and
[Shop](https://shop.local-use.localhost:18447/en); site root
`%LOCALAPPDATA%\JiffooLocalUse`. Use the local restricted access handoff
for credentials. Product: `1.0.154` from
`569c313a546516d079ef82718e86d80e638dc398`. Its exact local Docker image
IDs, Compose sources, published ports and mount/network references are
in `docker-inventory.json` and were rechecked against the live project
after cleanup; do not treat them as registry digests.

| Port / project | Observed runtime | Data and decision |
| --- | --- | --- |
| 18447 / `jiffoo-local-use` | 11 healthy residents, three successful init containers, two Worker heartbeats. Subnet `172.30.70.0/24`. PostgreSQL, Redis, Silo and Workers use `unless-stopped`; edge, proxies and serving apps use `no`. | `jiffoo_core`, system ID `7722405392913641513`, Redis default DB. Owner's private deployment; retain its complete resource graph. |
| 18446 / `jiffoo-plugin-life-1222` | Retired. No remaining project containers, volumes, network or published edge binding. | Former PostgreSQL ID `7722027383203594280`. Read-only preflight found zero orders, payment provider accounts or outstanding jobs. Acceptance records remain; no runtime restart or restore path is kept. |
| 18445 / `jiffoo-sh-dev-1222` | Retired. No remaining project containers, volumes, network or published edge binding. Its stopped Workers were never started. | Former PostgreSQL ID `7721990093387530280`. Stripe requests all matched terminal Sandbox attempts; the two unpaid QA orders had closed expired manual attempts. No outstanding payment, refund, job or callback consumer was found. No provider was contacted. |

The 18447 ledger still matches 52 finished migrations, zero rollbacks and
ordered name/raw SQL checksum manifest SHA-256
`d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`.
Its Core public DDL, PostgreSQL system ID, three volume identities and all
14 container IDs, images and start times match the pre-cleanup snapshot.
Both Worker heartbeats are live and Admin, Shop and Store Context return
HTTPS 200 using the existing local certificate. The accepted test order
is paid/shipped with stock 7; the installed QA plugin remains enabled.
Retain `jiffoo-local-use_postgres-data`, `jiffoo-local-use_redis-data`
and `jiffoo-local-use_silo-data`. The separate shared verification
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
records the earlier full member verification. No new backup was made for
either retired environment, as the owner explicitly waived retention.
A CI fixture, trial-host volume or application image bundle is not a
backup of either retired database.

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
| Docker Desktop | Before → after: containers 147 → 117 (36 → 16 running), images 56 → 53, volumes 130 → 124, networks 16 → 14. Daemon image size 40.18 → 37.41 GB, writable layers 7.805 GB → 1.982 MB, volumes 7.887 → 7.664 GB. Build cache remains 447 records / 43.33 GB; global reclaimable estimates shift as shared layers lose references. |
| Host disk | C: free bytes 1,001,675,059,200 → 1,002,400,301,056, an observed increase of 725,241,856 bytes, not an isolated benchmark. Docker's shared `docker_data.vhdx` still measures 106,537,418,752 bytes; no compaction or daemon restart. Engine usage reductions are not additional Windows free space. |
| Ports | The sole active Self-Hosted edge is loopback 18447, with the separate shared gate ports 55432/56379 retained. Managed Core's separate `jiffoo-core-api-test-db` / `jiffoo-core-api-test-redis` publish 5498 / 6398 on IPv4/IPv6 wildcard. Flag for the managed owner, do not modify. Workbench proxy loopback 27570, PAAS lifecycle data and unattributed database/broker containers are no-touch. |
| Acceptance files | The audit measured Core test results at 1,547,857,860 bytes before deleting one 740,895,744-byte validation extraction. Keep logs, release manifests, fixtures, independent `e2e-evidence` and `jiffoo-sh-closure` assets. |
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

## Cleanup executed and retained assets

The owner approved permanent retirement without new backups. The local
preflight checked open/review payments, refunds, job/notification queues,
plugin tasks, migration operations, leases, provider mode, and Stripe
request linkage before stopping ingress, and repeated the database risk
checks before stopping storage. The two unpaid QA orders on 18445 had
closed expired manual attempts; the paid processing fixtures were
terminal Stripe Sandbox captures, not live shipments. The known Stripe
listener was not active locally. Nothing was replayed or redirected.

| Completed operation | Exact scope |
| --- | --- |
| Retire historical environments | Removed all 14 containers of each of `jiffoo-sh-dev-1222` and `jiffoo-plugin-life-1222`, the project networks `jiffoo-sh-dev-1222_core` and `jiffoo-plugin-life-1222_core`, and only their six named volumes: each exact project prefix plus `_postgres-data`, `_redis-data`, and `_silo-data`. Ownership labels, recorded IDs and every running/stopped consumer were rechecked immediately before deletion. |
| Remove stopped Pages validation containers | `jiffoo-pages-fix-regression` and `jiffoo-pages-fix-local`; removed 7,802,335,232 measured writable bytes with no volume mounts. Retained their tooling image, the source bind, and existing acceptance documents and evidence. |
| Remove only the extracted duplicate | `e2e/test-results/jiffoo-private-569c313a/package/validation/jiffoo-private-1.0.154-569c313a5465-linux-amd64/images.tar`, 740,895,744 bytes, SHA-256 `db2a02a031e23d81223a0bd66f849b4bebf95f0ff59d761ec0d109ed9132e800`. Verified exact file identity and zero remaining bind consumers after removing the Pages containers. The original verified compressed archive and installed images.tar remain. |
| Remove exclusive former runtime images | Admin `baa438de8f59` tagged `jiffoo-sh-dev-1222-admin:latest` and `jiffoo-sh-dev-1222-admin:market-b1718e025`; Shop `dab4d3f6c2bf` tagged `jiffoo-sh-dev-1222-shop:latest` and `jiffoo-sh-dev-1222-shop:account-b068b432`; Backend `b59d6469de88` tagged `jiffoo-sh-dev-1222-backend:latest`. Before removal each ID belonged only to the retired services and had no remaining container or child image consumer. Shared layers and the owner's image IDs were preserved. |

Full names and IDs, safety checks and measured results are recorded in
`cleanup-execution/operations.jsonl`, `risk-preflight.json`,
`image-attribution.json`, and `verified-after.json`. Before/after disk
figures are recorded above. The retained transfer archive is 728,951,285
bytes, SHA-256
`b7379a92facb333d78b1810e52ec9726f6a20853685028d1787fa3ce2133698d`,
and its sidecar still matches.

Remaining stopped or partially created projects `jiffoo-sh-close`
(18444), `jiffoo-sh-1222` (18443), `jiffoo-trial` (8443) and
`jiffoo-trial-imager` (8444) are outside this cleanup authorization.
Preserve their config, volume and image relationships pending a separate
decision. Keep previous QA image aliases, the ambiguous old build snapshot
`%LOCALAPPDATA%\JiffooCanonicalAcceptance\old-next-bkSwjj`, and shared
managed Core, pnpm and BuildKit caches. The old governance approval
candidate file remains a dated audit record, not a set of pending actions.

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
