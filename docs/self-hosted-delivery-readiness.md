# Self-hosted delivery readiness — 2026-12-23

Repository: `Jiffoo`, self-hosted `dev` line. Candidate source:
`37c19ccdef7a3d95e4626e2e5f93968ce98c700e`. Scope: local release preparation.

| Capability | Evidence and boundary |
| --- | --- |
| Source installation | `deploy/compose/compose.yml`, `.env.example` and the Compose Dockerfile are the `dev` entrypoints. Inherited SH-DEPLOY-01 and SH-ADMIN-01 cover fresh startup and the browser installer. Root shell launchers on other lines do not certify this path. |
| Local release package | All 13 release-runner checks passed. The acceptance bundle has 16 deployment files, seven images, Linux amd64 and no CI identity. Rendered Compose resolved all seven unique image references to the IDs in the manifest. No candidate containers were started with Compose. |
| Published release | The Linux host verifier accepts the official GHCR format with pinned registry and platform digests. No new GHCR artifact, signature, public installer, or marketplace entry was produced. |
| Backup and recovery | Inherited backup artifact: 32 passed. It checks restricted permissions, checksums, missing or changed files, restores into fresh volumes and compares database rows, plugin privileges and object bytes. The current mixed-revision trial is not an eligible backup/update source for this candidate. No live backup or restore was run in this preparation. |
| Core update and rollback | Inherited no-migration profile: 22 passed; migration profile: 18 passed. It covers prior application recovery before migration, refusal to roll applications back after a commit, and recovery using the printed backup restore command. Current exact-source full update profile remains outstanding. |
| Migration parity | Under both verification port locks, the dedicated PostgreSQL system `7721988844829777961` matched 52 names, raw-byte checksums and finished statuses, and read-only Prisma diff reported no difference. Raw SQL inventory runs from `20260922000000_baseline` to `20261220161137_order_attribution`; the sorted LF `<directory> <sha256>` manifest is `d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`. No migration was executed. |

Local evidence directory: `e2e/test-results/jiffoo-release-e1dec483-145a-418d-8548-d888c9862d87`.
Version `1.0.154`; `bundle/release.json` SHA-256
`727aa8a6b43941b1422923da8f31b63925808e70c7eb4d8b2a602750a60efcc8`.
The application labels match the full candidate SHA, version and role.
These are local Docker image IDs; they are not published distribution digests.

| Role | Local SHA-256 image ID |
| --- | --- |
| Backend (API, worker and initialization) | `22732f09fd0b76fb1129529e714a166a08c443fad074137e696a6dbd690e959e` |
| Admin | `5e9672e261eb0e5e247e94299661d1785d230f632085319436647446bd896d18` |
| Shop | `8a8c552ac1003432b65bae6378459122a59d7f677387f5b7d3c51bd759894ff9` |
| PostgreSQL | `a688ae5c99f86c1424e046ace0de890608cc0ddb5ec8ef72a6ff8305fdc8f4d2` |
| Redis | `46f15cf64fdef63e483dcda99e74e3d51c017b1175547b6bb874152ee2391aad` |
| Silo | `635197cb9f36d01bee221d34d1c7d7960f6a95c48b0b6c01d99cd13bdae51a46` |
| Nginx | `5b4900b042ccfa8b0a73df622c3a60f2322faeb2be800cbee5aa7b44d241649e` |

The verifier refused a wrong digest, commit, architecture and altered deployment
file. It retained the verified bundle and three candidate tags; no verification
containers, networks or volumes remained. The earlier runner read from the
mutable working directory while labeling the output with `HEAD`. The fixed
runner builds from one Git archive and takes deployment bytes and version from
that same archive. This excludes the concurrent Admin edits and untracked drafts.

The local commit gate selects the audited release identity, backup, maintenance
proof and Compose verification scripts with `verify:quick --test-files`. The
final gate runs after the separate Admin acceptance commit
`bcf1e37004cd71765b901ac60551eb13deb6ba88` advanced the shared tree.
That commit is outside the original candidate SHA. This gate does not reset
or replay the verification database.

## Inherited acceptance and remaining decisions

[CI run 50720189334](https://github.com/thefreelight/Jiffoo/actions/runs/50720189334)
has 12 successful jobs for `b107f26591538d420efd8d2850720388e684c1fc`.
Its backup and both update artifacts were read again. They do not certify the
candidate SHA. [Canonical runtime acceptance](canonical-self-hosted-acceptance.md)
and the separate order, plugin lifecycle, notification and theme records cover
their declared runtime revisions. Transactions, installer, plugin changes and
browser acceptance were not replayed. The separate Admin acceptance commit and
the existing plugin approval draft are outside this delivery commit.

The running trial still had healthy API, Admin, Shop and edge containers, but
both workers were exited with code 255 and no restart policy. The roles run
different source revisions (backend `24451927`, Admin `0bab2549`, Shop
`b068b432`). This observation does not establish the cause of the worker exits.
The trial was left untouched. Confirm full worker recovery separately before
using that instance to claim complete runtime availability.

2026-12-23 Worker follow-up: Windows System records 167321, 167358 and
167359 place the requested host restart, shutdown and boot at 03:30:12,
03:31:00 and 03:31:18 UTC. Docker Desktop's WSL VM started at 03:32:21 UTC.
The Docker Engine recorded both canonical Workers as exited with 255 at
03:32:24.181Z and 03:32:24.187Z, alongside containers across separate
projects, including API and storage. Neither Worker reported OOM, a fatal
startup error or a graceful shutdown at the boundary. The canonical API
resumed around 03:38 UTC. Both Workers had restart policy `no` and zero
automatic restarts. The host reboot interrupted both processes; the absent
policy explains why they stayed stopped while the serving stack recovered.

The canonical Workers on HTTPS port 18445 were left stopped. Their database
has configured payment provider accounts and pending orders. No tasks were
replayed. On the existing isolated project at 18446, both restored Workers
were healthy with two Redis heartbeat keys; PostgreSQL retained one
`SENT` local Console email task and marked both old Worker boots
`DEAD_CONFIRMED`. The running backend image ID was
`sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae`
(source revision `24451927d29809951feecad5cc5873fbe6f1798b`). Both databases
matched all 52 source migration names and SHA-256 checksums, and their public
schema dumps matched the pinned verification database. See the existing
[isolated acceptance](self-hosted-admin-acceptance.md) for the original safe
task and recovery evidence.

The candidate now sets `unless-stopped` for the Worker replicas and their
PostgreSQL, Redis and Silo dependencies. An update must explicitly confirm
the plan listing this policy change. Neither existing project was changed
to the candidate policy, and no Docker Engine or host restart was repeated.

Isolated runtime acceptance of `81bea1e75b5182dc8e6bccaa0cf27c61dec085cb`
was completed on 2026-12-23 in the existing `jiffoo-plugin-life-1222`
project (HTTPS 18446). The active Compose files are `compose.json`,
`admin-workspace.json` and the final override `worker-restart-policy.json`
in the project's local acceptance directory. The rendered configuration
changed exactly five restart fields. Both Workers and PostgreSQL, Redis and
Silo were recreated without a build, pull or volume replacement; Docker
inspection confirmed `unless-stopped` on all five. API, Admin, Shop, ingress
and initialization containers retained their IDs and original policies. The
Worker image was unchanged: `sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae`.

| Check | Observed evidence |
| --- | --- |
| Unexpected exit | At 05:13:59 UTC the Node child of Worker 1 received SIGKILL inside the running container. Docker recorded exit 137 followed by start about 181 ms later. Container `c355d09735b061eeee8ac78298b6c2f8a42f8d42588fcf7fa5644ce7e6d1112f` stayed the same, restart count rose from 0 to 1, and health recovered automatically. |
| Intentional stop | Compose stopped Worker 2 cleanly with exit 0. Its state, ID and restart count remained unchanged during Worker 1 recovery and the PostgreSQL interruption. It returned to healthy only after explicit Compose start. That start also reran the existing idempotent initialization containers; they exited 0 and the migration ledger did not change. |
| Dependency recovery and safe work | Worker 1 could reach PostgreSQL before the intentional database stop, timed out while it was stopped, and reconnected after PostgreSQL restarted, with no further Worker restart. It claimed the synthetic outbox delivery `qa-worker-policy-81bea1e75-valid-delivery` once and recorded `SKIPPED / no_core_subscriber` at 05:16:02.892 UTC: a valid product event explicitly routed to Core, with no product, notification or payment operation. The first probe used an unregistered event type, was rejected by payload validation, and its two synthetic rows were removed before creating the valid probe. |
| End state and persistence | Both Worker health endpoints returned HTTP 200 with two distinct live Redis heartbeats. All three named volumes kept their creation timestamps and mount targets; PostgreSQL system ID stayed `7722027383203594280`. All 52 source migration names, raw SHA-256 checksums and applied statuses matched again; live Prisma schema diff was empty. The previously accepted local Console notification remained SENT, no jobs were pending, Stripe remained disabled, and order, payment, refund and provider account counts remained zero. |

These checks certify controlled container and PostgreSQL recovery within the
isolated project. Windows and the shared Docker Engine were not restarted.
The canonical project on 18445 was left untouched, and no accepted notification
or payment workflow was repeated.

For installed releases, follow the [operator guide](operator-guide.md): prove the
installed release identity and migration prefix, preserve environment and volumes,
review the exact plan and backup digest, then apply during a maintenance window.
A legacy or source-only installation needs a separate compatibility assessment;
no in-place legacy conversion path was certified here. After any committed or
unknown migration, restore the verified pre-update backup into fresh volumes and
retain the old volumes for investigation.

Formal release requires exact-SHA complete CI and the separately dispatched full
update workflow with all checks successful. The workflow lookup on GitHub's
default branch returned 404 in this session; make the approved workflow available
through the release line before relying on dispatch. The local acceptance mode
cannot supply the official GHCR index/platform identities. Publishing, signing,
public endpoint changes and production operations require explicit authorization
and the repository's `main` release process. A new migration, restore over an
existing instance, downgrade or production maintenance is outside this task.
