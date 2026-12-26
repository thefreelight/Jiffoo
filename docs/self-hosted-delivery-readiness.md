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

## Release control follow-up — 2026-12-23

This review starts at documentation-only `a911019fb82afa61475bd4ebd67ea3cced30350e`.
The shared branch advanced independently to `ed7a4be10948474db10195de792226fe47bd783c`
with an official distribution acceptance document only. The local commit gate
was run on that newer baseline with the release changes.
The accepted local artifact remains the one built at
`2067d10b6058e36a30c420f8e228e966922c1c38`; see the
[acceptance register](self-hosted-acceptance-register.md). This follow-up changes
release workflow definitions and the backend image's bundled release identity
helper. It does not change Core business code, Admin, Shop, extensions, Compose
runtime configuration or migration bytes. Rebuild the eventual exact release
SHA; the old artifact retains its original acceptance and must not be relabeled.

### Actual GitHub topology and proposed main changes

Read-only remote snapshot: `main` is default at
`d490b4200cf0da8083350b389f65f2ad45ae6f35`; `dev` is
`b107f26591538d420efd8d2850720388e684c1fc`; merge base
`7522a4f6d4f9be9195d277feb3c8fe013ebcc903`. There are 837 main-only and
449 dev-only commits. Dev CI is registered as Build, workflow ID
`364004242` at `.github/workflows/ci.yml`; the proposed dev workflow still
triggers on pushes to `dev` and `codex/lane-*`. Neither
`release.yml` nor `update-full.yml` is present on current main or registered
under those paths (HTTP 404). `imager-full-update-check.yml` (ID `410344140`)
is a separate, unrelated registered workflow. At this snapshot only the
`development` environment was visible; Actions default permissions were
not readable with the current identity (HTTP 403). No branch rules were
returned by the public branch-rule endpoint; that is not a confirmation
of effective restrictions. The package endpoints did not expose the
three Core GHCR packages to the current identity (404); verify actual
creation rights/visibility and repository association before publishing.

Propose exactly six YAML changes on main. A reviewable patch generated against
the above main SHA is retained locally at
`e2e/test-results/self-hosted-release-path-20261223/proposed-main-workflows.patch`
(SHA-256 `88cf771bcbc2fd87fba5295a7ff5374c13ee72a0116ebfcb552958ba6f0bfce7`);
`git apply --cached --check` succeeded against a temporary index populated
from the main tree. Nothing was applied to the actual main branch or index.

| Main workflow | Exact change and reason |
| --- | --- |
| `release.yml` | Add the audited dev file byte for byte. Run only from main in the OSS repository, and require the protected `self-hosted-release` environment and its explicit enable switch. It builds checked-out dev bytes and creates only a draft after verification. |
| `update-full.yml` | Add the audited dev file byte for byte for default-branch registration. Dispatch it on the frozen **dev** ref, with the same full SHA as the input. Its entry guard rejects main, other refs, forks or a differing run SHA. The publisher requires its dev blob to equal the reviewed main blob. |
| `publish-oss-release-images.yml` | Gate its `prepare` job with `!startsWith(github.event.release.tag_name || inputs.release_tag, 'core-v')`. Both automatic release events and manual dispatch otherwise reach the legacy ACR publisher. |
| `publish-self-hosted-update-feed.yml` | Put the same exclusion on `publish-update-feed` so the legacy feed rejects the new namespace before any side effect. |
| `oss-release-draft.yml` | Replace the unfiltered previous-release lookup with the paginated first published, non-prerelease tag outside `core-v`; reject a `core-v` override. The legacy weekly version baseline cannot be a Docker/PostgreSQL artifact. |
| `oss-release-convergence-monitor.yml` | Paginate both release queries and exclude `core-v` from the latest stable and stale draft selectors. The legacy monitor must only compare its own releases to the legacy feed. |

Retain all existing main source and workflows outside this patch. The legacy
repair path takes versions and constructs legacy tags; do not use it for the
new namespace. Do not import dev CI into main or merge the branches. The
release manager should confirm no other integrations subscribe to release
events before a first public release. See
[GitHub dispatch rules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch).

### Identity and exact execution sequence

1. **Approval 1: workflow and channel ownership.** Review the above patch
   against current main and authorize a workflow-only change. Protect
   `main` and the release handoff on `dev`, and restrict creation and
   mutation of `core-v*` tags. Precreate `self-hosted-release`, allow
   deployments only from main, require an independent reviewer and disable
   bypass and self-review as supported. Confirm Actions permissions and OSS
   repository access to the three GHCR packages, and verify GitHub immutable
   release settings with an admin. Keep environment variable
   `SELF_HOSTED_RELEASE_ENABLED` unset until these checks and the legacy
   guards are in place. The publisher requests `actions: read`,
   `contents: write` and `packages: write` in that job only; the full update
   workflow is read-only. See [GitHub environment controls](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
2. **Approve and freeze the product SHA.** After authorized dev integration,
   freeze the remote dev tip, run a fresh push-triggered CI and verify all
   12 expected jobs for that commit. Dispatch `update-full.yml` on `dev`
   with that exact SHA. Recording an input SHA alone is insufficient:
   GitHub attributes the run to the ref tip. Require dev head SHA,
   checkout SHA and full-update artifact commit to be identical. Require a
   successful attempt, its exact job inventory, and the attempt-specific
   artifact `update-full-summary-N`. Rerun the full workflow or all CI
   jobs if a new attempt is needed; missing jobs and expired evidence
   block publication. If dev moves, stop and select a new exact target
   rather than attaching evidence from another commit.
3. **Approval 2: package and draft.** Dispatch `release.yml` on `main`
   with the frozen dev SHA after reviewing both run IDs and attempts. The
   workflow's execution head is the reviewed main control SHA and is
   recorded separately. The dev tip, CI/update heads, checkout, Git
   archive, version labels, manifest source and draft target are all the
   same product SHA. The workflow matches the candidate's update workflow
   blob to main, derives images from the archive, checks the role, version
   and revision labels, and rejects incomplete or wrong-attempt evidence
   before pushing. Registry references come from the push result; the
   digest-pinned pull must give the identical built image ID. Capture both
   the registry index (or single manifest) and selected amd64 platform
   digest for all roles. Verify the bundle through `jiffoo-host verify`
   and compare its rendered Compose pins and deployment checksums.
4. **Approval 3: independently verify and publish.** The draft contains the
   bundle, `release.json` and `release-evidence.json` with control SHA,
   dev SHA, run/attempt identities and SHA-256 of both release files. A
   second operator should download the draft assets and pull the pinned
   references from an independent Linux host with the intended reader
   permissions. Match all digests, labels, assets, CI and update IDs, and
   confirm the namespace guards. Confirm the tag is absent or points to
   the exact approved SHA; publish as a separate **non-Latest** release.
   Verify the resulting tag resolves to that SHA and the public assets
   hash to the reviewed draft. Keep the draft unpublished on any failure.
   Use an attempt-specific registry tag on retry; do not overwrite an
   existing release or promote partially uploaded packages. Unexpected
   registry or tag conflicts require owner review. First confirm package
   visibility and external pulls without assuming repository access means
   package access.
5. **Approval 4: adoption.** Keep the legacy update feed and installer on
   their existing channel. Announce the new bundle entry separately only
   after clean-host and approved upgrade-origin verification. Official
   extension distribution and any public endpoint change have independent
   approvals and are not part of this workflow.

### Upgrade origin and public installer transition

The observed [public installer](https://get.jiffoo.com/) returned 200 as
shell script; it defaults to `main`, `current/.env.production.local` and
`docker-compose.prod.yml`, chooses manifest images or a source archive,
and starts legacy API/Admin/Shop/updater services. The [public stable feed](https://get.jiffoo.com/releases/core/manifest.json)
still advertises `1.0.192` / `v1.0.192-opensource`, image-first ACR
references, a source archive and checksum, no signature URL, and a legacy
minimum auto-upgrade version of `1.0.0`. The checksum endpoint agreed with
the SHA in the source URL; archive bytes were not independently downloaded.
The advertised tag resolves to `04c93a1951bbbe6a967997bd99a7aeff809fb41b`.
That source uses PostgreSQL 15, `jiffoo_oss` by installer default and local
uploads, and its 16 migration names have no intersection with the dev
candidate's 52. This is a static cross-product comparison; do not attach a
legacy database to the new updater or try to fix the mismatch by editing
its ledger. The feed's minimum version is not a compatibility claim for
this new manifest format.

The host updater admits only a verified installed release whose containers
match its manifest, whose completed ledger equals the source migration
inventory and is an exact checksum prefix of the target, and whose
deployment configuration, installed plugins and maintenance state satisfy
the target checks. It does not establish a published range of origin
versions. `verify-update --profile=full` uses images from one checkout and
builds synthetic version and migration variants, including real backup,
fresh-volume restore, startup failure, partial/unknown migration outcomes
and crash recovery. It proves those mechanisms, not a real legacy version
upgrade. No independently released old origin has yet been certified for
this candidate. The prior [Build run 50720189334](https://github.com/thefreelight/Jiffoo/actions/runs/50720189334)
at `b107f26591538d420efd8d2850720388e684c1fc` reported backup/restore 32,
no-migration update 22 and migration update 18 checks passed. It did not
run the separate full profile. Local full/backup harnesses allocate new
Compose projects, databases and restore volumes; they were not executed
or repointed at the acceptance environments.

For a new merchant, start from the verified release directory using the
[operator guide](operator-guide.md#first-deployment). For an existing
verified Docker/PostgreSQL release, qualify the exact source and target
pair in authorized CI or a dedicated rehearsal, including an independently
tested off-host backup, restored Core and extension data, object bytes,
credentials and Worker/recovery behavior. An update plan can write an
operator audit record; it was not run against the present mixed/source
acceptance deployments.

For a legacy installation, first authorize a separate migration design.
Inventory database/extension histories, data owners, account identifiers,
orders/payments, provider and callback bindings, and filesystem uploads.
Capture quiesced database and file backups with exact images, env and
installer refs; prove restoration on the old stack. Develop an explicit
export/import mapping with reconciliation before any cutover, translating
supported data and objects without moving old database files or rewriting
migration history. Rehearse the transfer and restore on separately approved
resources. For a cutover, freeze writes and payment callbacks under a
maintenance plan, preserve the legacy stack and volumes, reconcile the
final delta, then flip ingress only after parity and health are confirmed.
Before accepting writes on the new stack, rollback can restore ingress to
the untouched legacy stack. After writes or external payments, hold traffic
and reconcile those effects before any rollback; do not silently lose them
or automatically replay them.

On the verified native updater path, before any committed migration,
use the recorded prior release only with journal and ledger proof. With
any committed or unknown migration, keep maintenance active and use the
printed verified backup restore to fresh volumes, retaining old volumes
for investigation. Restore Redis starts empty; reconcile durable queues
and providers before resuming Workers. A database restore does not undo
external payment effects.

### Local closure and limits

Locked read-only verification matched all 52 raw SQL fingerprints and
finished records across the existing dedicated and both runtime databases.
Prisma reported no difference, normalized Core public DDL matched, and
the Redis DB 15 occupancy check passed. Ports 18445 and 18446 were inspected
only; 18445 Workers remain stopped. No replay, schema write, new service
instance, Compose environment, database, branch or worktree was used.
The previously accepted local artifact was kept as evidence and was not
rebuilt in this follow-up.

The historical untracked plugin approval packet describes pre-execution
state and includes a user-specific path and internal runtime identifiers.
Preserve it locally. Its completed, tracked disposition is already in the
[plugin lifecycle closure](self-hosted-plugin-lifecycle-acceptance.md#approved-browser-upgrade-closure--2026-12-22);
there is no reason to publish a stale approval or duplicate its scope.

Local checks: parsed workflow YAML, checked Bash syntax for the proposed
steps, exercised dispatch/ref mismatch rejection, and verified the proposed
main patch against the exact main tree. The pre-commit
`pnpm verify:quick --test-files=scripts/release-identity.test.mjs,scripts/backup.test.mjs,scripts/maintenance-proof.test.mjs,scripts/verify-compose.test.mjs,scripts/compose-volumes.test.mjs`
selects the evidence validator and the audited database-free host/update
proofs. Its verbatim output is retained locally in
`e2e/test-results/self-hosted-release-path-20261223/verify-summary.txt`.
These checks exercise the local changes; they do not establish GitHub
registration, remote permissions, actual GHCR publication, the new exact
release's full CI, or a legacy migration rehearsal.

## Authorized remote readiness preflight — 2026-12-23

The approved channel is independent of the existing public installer and
update feed. The remote readiness scope at that time still required official
Marketplace acceptance. The final delivery scope below supersedes that
decision. A legacy-to-new in-place migration remains a separate project.

GitHub checks on the previous main and dev tips show Git-integrated
Cloudflare Pages activity for Admin and Shop. The workflow-only main
commit and the frozen dev push use Cloudflare's documented
`[CF-Pages-Skip]` commit prefix to suppress those external deployments
without skipping GitHub verification. Each push is followed by a check
of its exact commit's Actions runs and external checks.

The current GitHub identity has push but not repository administrator
access. The protected `self-hosted-release` environment is not configured;
the Actions default permissions endpoint returned 403. This blocks
configuration and later publication, not read-only verification. Keep
the publisher disabled and require a repository administrator to set and
verify the main-only environment, independent review, and least privilege.

### Remote execution and approval handoff

The initial main control commit `adefd3ffcec639ad5ec8bc93d19ded69bc54a3a0`
fast-forwarded `d490b4200cf0da8083350b389f65f2ad45ae6f35` with seven
workflow files and no product files. In addition to the six-file proposal,
the legacy repair entry refuses the reserved `core-v` version and tooling
ref. The executed patch is
`e2e/test-results/self-hosted-release-path-20261223/authorized-main-workflows.patch`,
SHA-256 `183ef3d64f6e135d2ebd4841b94ae9161d675d4395fb6204bda617c5eeb5e8c8`.
GitHub registered `release.yml` (465016751) and `update-full.yml` (465016755).
The main push ran only [Verify Theme Client Contracts](https://github.com/thefreelight/Jiffoo/actions/runs/51266303148),
which passed. The observed push results did not include Cloudflare Pages
checks or GitHub Deployment records.

The current main control SHA is `40222823eacf14bae4897ecac900ce06f9cee297`.
Read-only execution exposed an incompatible GitHub CLI combination:
`gh api --slurp` rejects its own `--jq` flag. The main follow-up routes
raw paginated responses to independent `jq` in the two legacy selectors
and future publisher. The same raw command returned the legacy stable
`v1.0.192-opensource` and all 12 jobs for the completed first CI attempt.
The fix changed three workflow files and passed
[main push checks](https://github.com/thefreelight/Jiffoo/actions/runs/51270079637)
with no external application check. It intentionally changes only the
registered main publisher; the dev publisher cannot run on dev.
The main and dev `update-full.yml` blobs remain identical.

The first dev push froze `50942692e4b7105743541297e2c85d1ac2ae6193`. Its
[full CI](https://github.com/thefreelight/Jiffoo/actions/runs/51266072722)
failed at the obsolete Chinese Shop login locator and at a renewal test
that counted attempts for unrelated event deliveries. The migration drift
step passed; the two failures were in acceptance tests. The replacement
`569c313a546516d079ef82718e86d80e638dc398` changes only those two tests.
The local shared branch retains a separate extension document commit
`6268abc84095a5b1154f13b6a412fe1e6d0b1ce6` via
`272671c7c5bb5cd37c1ca2aebe05558df1e2a6ef`; neither commit was pushed.
All evidence for the old dev SHA is historical, including its
[full update run](https://github.com/thefreelight/Jiffoo/actions/runs/51266411389).

Selected product SHA: `569c313a546516d079ef82718e86d80e638dc398`.
The qualifying runs are the push
[full CI](https://github.com/thefreelight/Jiffoo/actions/runs/51267993556)
and the dev dispatch
[full update](https://github.com/thefreelight/Jiffoo/actions/runs/51267999879)
at that exact SHA. No independent release build replaces either gate.

CI attempt 1 completed with exactly 12 successful jobs and 12 matching,
nonempty and unexpired artifacts. The catalogue reconciled 252 API files
and 3,088 tests across four shards; all four showed a clean migration
drift check. Admin passed 761 tests, Shop passed 388 and Playwright
passed 114 with no failures or skips. Compose passed 56, release
verification 13, backup/restore 32, no-migration update 22 and migration
update 18. The backup proof includes a fresh-volume restore and equality
of restored rows, plugin privileges and object bytes. The hosted runner
proved cleanup of owned resources.

The exact-SHA full update attempt 1 passed all 31 checks, with no failures
or skips. The `update-full-summary-1` artifact (ID `17636875048`) matched
the run head and checkout and contained the successful result, complete
checks, migration baseline, crash outcomes and before/after inventories.
All 52 migration names and raw checksums matched independently
(`d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`);
the clean schema comparison found no difference. A pre-migration crash
could restore the prior application; a committed or unknown mutation
refused application rollback and recovered through the verified backup.
The fixture proved no repeated SQL, recovery of data and object bytes,
and no remaining owned containers, networks, volumes, image tags or
listeners. Foreign resources matched. This remains a synthetic verified
native upgrade and does not certify an old public image or legacy migration.

The release artifact evidence identifies source `569c313a...` and
version `1.0.154`. Its manifest SHA-256 is
`1983d79da9b72528e4a43fed38e8c82d0ff6751359af29c0ebba58f9d8e32918`.
An independent check matched 15 deployment files to the Git bytes,
the generated Compose override to the manifest image references, and
all seven inspected local images to the manifest. The backend, Admin
and Shop labels match the exact source, version and roles. Evidence is
under `e2e/test-results/self-hosted-release-path-20261223/remote-51267993556`.
The local image IDs in that evidence are from the hosted runner and
cannot substitute for the future GHCR manifest and platform digests.

Before and after the authorized pushes, the legacy installer SHA-256
was `04e0ca3d1555a3bb4b9b8b0198544f392ecfa3c09f44ecd347aff8eb93e68466`
and the legacy manifest SHA-256 was
`1a228c1c6aa6db01d050170b9ca6821fa1d7e2ab08fbaafe921e9a2e96bf1b62`.
The manifest still advertised `1.0.192`. Both existing local acceptance
projects retained all 14 container identities, image IDs, start times,
states and volume mounts. The canonical Workers still showed exited 255.

Keep the enable switch off until an administrator verifies environment
protection and package permissions. `self-hosted-release` returned 404;
the current collaborator has push access and `admin: false`; the
repository workflow-permissions API returned 403. Only `development`
was listed, with no observed approval rules. Do not reuse it. The
administrator must create `self-hosted-release`, explicitly allow
`main` only, select an independent required reviewer, prevent self-review
and administrator bypass, and verify real repository/package permissions.
Keep ordinary verification read-only and give the gated publisher only
Actions read, contents write and packages write. No GHCR upload, tag,
draft, release dispatch or policy weakening was performed.

For the next approval, use `release.yml` on the reviewed main control
commit and provide only the qualified product SHA. The expected draft
namespace is `core-v1.0.154-569c313a5465`; review the bundle, release
manifest, evidence JSON, exact version labels, immutable GHCR references
and amd64 digest mappings independently. Do not promote the draft until
final delivery acceptance on the exact release images is recorded. The
[distribution pilot record](self-hosted-official-distribution-acceptance.md)
remains history for a separate Marketplace rollout.

The local `e2e/test-results/self-hosted-release-path-20261223/publication-approval-package.json`
records the exact control and product SHAs, remote run and artifact IDs,
acceptance image identities, proposed draft assets and pending approvals.
The documentation closeout is local so the remote dev tip remains the
tested product SHA for the publishing guard.

The independent channel initially uses the verified bundle and the
operator's explicit install/update command. A future independent catalog
of Core releases should list only approved signed-off native release
origins and the exact manifest, bundle and image identities; the owner
must approve its address and public activation. It must not point a
legacy updater at `release.json`, reuse the legacy feed, or advertise
its legacy minimum version as an upgrade origin. Withdraw the independent
listing or hold the draft on failure and leave the verified legacy
channel untouched. No in-place migration from legacy is in this package.

## Final delivery acceptance preflight — 2026-12-23

The approved first release distributes compatible plugin and theme ZIPs
for manual installation. Marketplace is out of scope, not advertised, and
does not block this release. Leave Marketplace configuration empty, test
signing disabled and the existing production trust rules intact. The
[independent installation entry](self-hosted-install.md) is a draft guide
for the new bundle, not a live URL or a legacy updater change.

Product `569c313a546516d079ef82718e86d80e638dc398` / `1.0.154` and control
`40222823eacf14bae4897ecac900ce06f9cee297` still match remote dev and main.
[CI 51267993556](https://github.com/thefreelight/Jiffoo/actions/runs/51267993556)
and [full update 51267999879](https://github.com/thefreelight/Jiffoo/actions/runs/51267999879)
remain successful on attempt 1 for the exact source; the matching artifacts
are still reported unexpired.

### Protected operation and draft verification

The current GitHub identity can push but has no administrator access.
GitHub returned 404 for `self-hosted-release` and the repository enable
variable, listed only the unprotected `development` environment, and
returned 403 for repository default Actions permissions. The publisher
`release.yml` is active as workflow 465016751 and has no runs. The intended
`core-v1.0.154-569c313a5465` Git ref is absent, the release lookup returned
404, and no matching draft appeared in the visible release list. GHCR
package lookups returned 404 with the current identity; no accessibility
or publication is inferred from that.

1. The repository owner opens [Settings → Environments](https://github.com/thefreelight/Jiffoo/settings/environments)
   and creates `self-hosted-release`. Under deployment branches/tags,
   select custom rules and add only branch `main`, no tags. Add the
   designated independent reviewer, turn on prevention of self-review,
   and disable administrator bypass. Save and verify these settings.
   Do not dispatch first: GitHub may otherwise create an environment
   without those protections.
2. Confirm the workflow repository can publish the three
   `ghcr.io/thefreelight/jiffoo-core-{backend,admin,shop}` packages with
   the job's built-in token. The job already declares Actions read,
   contents write and packages write. If a package already exists, confirm
   that this repository is granted its Actions access; do not raise global
   workflow permissions. Use the package reader access intended for the
   acceptance host and record the actual visibility separately.
3. Once protections are verified, set the environment-only variable
   `SELF_HOSTED_RELEASE_ENABLED=true`. Dispatch **Publish Core release**
   from main with the exact product SHA above. A different human approves
   the waiting deployment after checking both SHAs and the run identity.
   Remove or disable the variable when the one authorized attempt ends.
   This prepares a draft only. The workflow refuses an existing tag or
   release, so do not create the tag ahead of it. Verify the draft
   `target_commitish` and check the remote tag separately; if the tag is
   absent while the draft is unpublished, record pending rather than
   forcing a tag or publishing the draft.
4. Download the three actual draft assets with a reviewer account.
   Confirm the expected tag, version, product and control SHAs, attempt
   IDs, and independently hash the manifest and archive against
   `release-evidence.json`. On a clean consumer host, independently pull
   all pinned immutable references, check registry and selected platform
   digests, and run `jiffoo-host verify`. Check actual reader access,
   source revision, role, version and checksum identities. If any part of
   an attempt is incomplete, retain the evidence and do not overwrite or
   promote an existing release.

### Final-image acceptance sequence

The frozen publisher builds and verifies the bundle but does not run a
fresh installed stack or Browser Use. The existing verified CI Compose
job builds local fixture images; it is not a published-bundle job. Use a
repository-owner authorized, read-only GitHub-hosted acceptance job for
the fresh Compose installation above (download the exact private draft
using scoped access and pull by digest). Obtain an approved runner
entrypoint before claiming this pass; do not alter either frozen ref or
substitute a local project for the required hosted fresh install.

1. Verify the three draft assets as a consumer. Use a unique runner-owned
   Compose project, disposable volumes, loopback-only ingress and
   non-production TLS and credentials. Confirm the three initialization
   tasks exit zero and all 52 Core migration names, raw SQL checksums and
   applied states match the source; require no schema difference. Check
   both APIs, both Workers, Admin, Shop and the edge, and keep startup
   and teardown evidence.
2. In a real browser, complete first Admin setup and normal login, open
   Shop on its HTTPS origin, and record visible version and UI evidence
   with the exact runtime image IDs. Use Browser Use on the existing
   18446 only if needed for additional final-image checks, using the
   approved update path and preserving its database, volumes, assets
   and safe non-production provider state. Leave 18445 unchanged.
3. Select a reviewed QA plugin ZIP with no external provider access. The
   existing `regular-v2.zip` (Lifecycle QA 1.1.0) was rehashed to
   `966b0c947c835e9b88fef7fd4dd1d5ac3bc791e25ff4d79a3a460354a97024b7`.
   On 18446 its historical namespace is already provisioned. Use only
   a non-destructive upload/lifecycle path whose preview shows no new
   database changes. If a fresh plugin install would provision a
   namespace or apply SQL, stop that step and obtain specific authorization
   under the database boundary. Keep signing overrides off; capture the
   actual trust/preview, configuration, activation and invalid-package
   refusal. Do not replay payment or purge operations.
4. Reuse the [approved schema-2 theme fixture](self-hosted-theme-acceptance.md#approved-unsigned-qa-package-follow-up)
   and known invalid variant. Record actual ZIP fingerprints; if bytes
   must be regenerated from the audited fixture builder, confirm the
   approved payload and record the new ZIP metadata separately. Use the
   normal upload and unsigned confirmation, activate it, verify the image
   or text in Shop, and reject the invalid package without altering the
   active state. Confirm plugin configuration, theme and Admin access
   persist across a supervised restart of the ephemeral stack. Restore
   any changed theme pointer on 18446 if used and verify it before close.
5. Remove only runner-owned resources. Record zero remaining containers,
   networks, volumes and listeners, and retain non-secret logs, manifest
   identities, health output and browser evidence. Preserve all existing
   local volumes and historical assets.

None of these final-image runtime steps ran: the protected-environment
permission blocker precedes publication. Earlier CI and Browser Use are
retained with their original identities. The two local 14-container
inventories still match their baseline, including both stopped 18445
Workers; the legacy installer and update manifest bytes remain unchanged.
Do not publish the draft or activate an independent endpoint without the
owner's separate public-release approval after final-image acceptance.

## Portable private deployment — 2026-12-23

The private delivery supersedes public release preparation as the current
objective. It does not need GHCR, GitHub environment setup, Marketplace,
or signing. The frozen product stays `569c313a546516d079ef82718e86d80e638dc398`,
version `1.0.154`. All application build contexts came from that exact Git
archive. The four dependency images were selected by the upstream pins
in its Compose file and verified for Linux amd64. The archive contains no
live environment, credentials, TLS key, database, source checkout or business
fixture.

Private build and packing tools live under `deploy/private`. To reproduce,
run `node deploy/private/build.mjs SOURCE_SHA NEW_BUILD_EVIDENCE_DIRECTORY`
and then `node deploy/private/pack.mjs IMAGE_BUILD_JSON OUTPUT_DIRECTORY`.
The producer records the Git archive hash, verifies it again when packing,
and refuses to overwrite the portable artifact. The stock local image
format (`mode: acceptance`) and Linux verifier/maintenance commands are
reused. A generated, checksummed Compose overlay binds every service to
its local image ID and disables pulls and builds. The GHCR verifier and
published digest rules are unchanged.

Transfer `jiffoo-private-1.0.154-569c313a5465-linux-amd64.tar.gz` and its
`.sha256` sidecar from
`e2e/test-results/jiffoo-private-569c313a/package`. The package SHA-256 is
`b7379a92facb333d78b1810e52ec9726f6a20853685028d1787fa3ce2133698d`;
the packaged deployment manifest SHA-256 is
`6f6f40d47004011a38f7384136590a4f57935c151c8e12867b5cea8fac1e58f2`.
The bundle's `INSTALL.md` is the same
[private server guide](self-hosted-private-install.md) maintained here.

The archive was extracted, all member checksums were verified, and Docker
loaded all seven tags after their removal. The app images' version, source
and role were verified, and all 14 Compose services resolved offline to
the expected local identities. An invalid test signing override was
rejected. The existing isolated 18446 project started the exact delivered
API, Worker, Admin and Shop images and served four certificate-verified
HTTP 200 responses. Its database, storage, initialization containers and
volumes were preserved. A locked read-only check before and after the
rollout confirmed migration and schema parity across the dedicated gate,
18445 and 18446. No one-shot init job, business transaction or plugin/theme
install was replayed, and canonical Workers remained stopped.

The target is a fresh private Linux server unless an existing verified
native installation is explicitly identified. Bare-server install and
maintenance on the actual target are still pending target details and
authorization. Prior GitHub-hosted fixture backup/update results at this
exact source are inherited; there is no certified legacy conversion.
Leave the existing legacy installer and update URLs unchanged.
## Runtime recovery and diagnostics contract

- Canonical Compose applies `unless-stopped` to both API replicas, API LB, and Edge.
  The host tools retain their explicit maintenance stops and bounded drain. Adoption
  during an update is limited to the named services and requires exact plan confirmation.
- API `/health/live` is process liveness. API `/health/ready` returns 503 when
  PostgreSQL or Redis request protection is unavailable. API LB and Edge use
  `/health` for readiness and `/health/live` for their own process liveness.
- Worker `/health/live` is liveness; `/healthz` combines dependency readiness
  with process-local stage progress. A successful empty poll is proof of a
  completed poll, not a completed delivery. The internal Worker `/health/queues`
  reports due depth up to 1,000 and age. `capped: true` denotes a lower bound;
  a null queue denotes a failed or timed-out sample. Payment depth is sampled
  before applying the configurable minimum age filter. Keep these ports internal.
- `prisma_operation_wall` includes client overhead, and may include pool and
  server waits. `prisma_transaction_entry_wall` ends when the interactive
  callback starts; it includes pool admission and transaction setup and cannot
  isolate pool time. P2024 identifies a pool timeout. Use PostgreSQL wait samples
  and statement deltas to separate server execution and lock contention.
- Request correlation is established before response headers are sent. Central
  integration point: persist the selected correlation context through the
  architecture-owned Order/Outbox boundary and restore it during delivery.
  This package does not change that composition or event payloads.
- Payment `attempts` counts claims in the current reconciliation sequence, not
  provider dispatch or provider failures. An accepted success observation
  resets it. Known skips are reported per round without changing the ledger.
  A separate durable dispatch or failure budget needs a central decision on
  the counting event, historical interpretation, and how a crash between its
  persistence and remote dispatch is accounted for under the lease fence.

Use `node scripts/backend-baseline.mjs --plan` for the reproducible fixture and
workload matrix, `node scripts/backend-baseline.mjs --overhead` for the local
histogram microbenchmark, and `scripts/backend-baseline-postgres.sql` with
`psql` at approved benchmark window boundaries. PostgreSQL statement totals
require the optional extension already provisioned in the approved target;
never enable it or reset counters on a shared service. Collect process CPU,
RSS, GC and the Node event loop histogram alongside API route histograms.
Submit the fixture seed, route mix, origins, duration, abort budgets, and
approval for any provider or dependency fault before executing the live matrix.

## Self-Hosted security and supply-chain baseline — 2026-12-24

This is a passive review of A, `jiffoo-local-use:18447`, on deployed source
`e4f6d88c6d58a914967c5c6b1a50e9abf9e40813`. Shared `dev` was
`482edf5d62cc3c8ef4b343de5269f00ca9e640e3` when inspected; the reviewed
lockfile, application manifests, build, and deployment inputs matched that
deployed source. This review is not a release or penetration test. Evidence
without secret values is under
`%LOCALAPPDATA%/JiffooLocalUse/inspection/security-baseline-ZRhjSt`.

### Verified controls and limits

- The private builder feeds Docker a Git archive of the selected commit.
  Packing rechecks its fingerprint, pins base-image upstream references,
  verifies app revision/role and Linux architecture, and writes immutable
  local image IDs plus inner and outer checksums. The original A bundle's
  outer digest matched its sidecar. Running Backend, Admin and Shop image
  IDs matched the accepted deployment. Local IDs and self-consistent hashes
  bind bytes to expected evidence; they do not identify an independent
  signer or authenticate a bundle and sidecar received together.
- `deploy/compose/Dockerfile` pins the Node base by digest and pnpm to 9.0.0.
  Both dependency installations use `--frozen-lockfile`; the runtime copies
  the production installation and built assets. The reviewed npm resolutions
  carry integrity hashes. All 38 remote action uses in the reviewed workflow
  files were commit-pinned. CI has lint, type, contract, SDK, backup, update
  and artifact checks. These controls do not make builds bit-reproducible:
  the apt index is live and dependency lifecycle scripts can run. No
  repository-host security setting or unpublished provenance was assumed.
- A exposes only loopback HTTPS. Its services are on one non-internal
  Docker bridge, with no Docker socket mounts or privileged containers.
  Sampled main processes ran as UID 1000 or 999 with zero effective
  capabilities and seccomp filtering. API, Worker, Admin and Shop had a
  read-only root filesystem. Edge and API LB additionally dropped all
  capabilities and used `no-new-privileges`; the application processes did
  not have that last control. Storage ports were not published. Single-bridge
  isolation does not equal a per-service ingress or outbound policy.
- Secret inspection emitted only metadata and counts. Tracked high-confidence
  credential-format matches were test/fixture material and marker strings
  in the owner helper, not an identified live key. The tracked npm config
  had no credential directives. A sample of up to 200 recent lines per
  selected service and application image history had no matches for the
  sampled credential formats; this is not a general secret scan. The 35
  unique saved application image layers contained no matching app
  environment/key-file paths outside dependencies; a base npm config was
  present. Deployment credentials are injected at runtime and should still
  be protected from Docker daemon and backup readers.

### Advisory scope and prioritized disposition

The [npm registry bulk advisory service](https://docs.npmjs.com/cli/audit.html)
received only public package names and versions extracted from the exact
lockfile. It returned 215 matching advisory/package pairs across 1,047
versions; 170 intersected at least one application production closure.
The checked production graphs contained 463 API, 275 Admin and 227 Shop
package/version entries, with no unresolved lock references. The remaining
45 findings are outside those three production closures; some are
development-only and others belong to non-runtime workspace consumers.
These are matching versions and dependency paths, not confirmed exploits.
Selected paths and versions were corroborated with installed image metadata.

| Priority | Finding and evidence | Practical impact and approval-ready next step |
| --- | --- | --- |
| P1 | **Next.js 16.2.10** is direct in Admin/Shop, with Sharp 0.34.5 present. Effective image optimization is enabled; AVIF output is not configured and SVG allowance is off. Admin allows several remote origins and Shop uses local patterns. [AVIF](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4), [SVG](https://github.com/advisories/GHSA-2464-fhr4-w9xw) and [image-fetch SSRF](https://github.com/advisories/GHSA-cjq9-62q9-8jv4) apply to the version with feature/input conditions. | The Edge routes reach the frontends; loopback and patterns narrow the surface. Output format alone does not exclude decoding a supported input. No live trigger was attempted. Neither deployed frontend showed registered Server Actions, and no app use of `next/og` or `use cache` was located. Do not count those feature-specific matches as demonstrated reachable. Review Next 16.5.3 as an advisory-filtered candidate, not a blanket latest upgrade. Change only the relevant app/shared manifests, overrides and lock entries after approval; verify image policy, App Router proxy/auth, the Shop custom server, Admin standalone, assets and rollback. |
| P1 | **Fastify 5.6.2** is a direct API runtime dependency. Multipart 9.3.0 loads **Busboy 3.2.0**; Fastify registers the parser. [Busboy advisory](https://github.com/advisories/GHSA-xjh9-v7x6-24jw) lists 3.2.1. [Fastify validation advisory](https://github.com/advisories/GHSA-247c-9743-5963) lists 5.8.5 for one issue; later findings have higher floors, e.g. [5.12.2](https://github.com/fastify/fastify/security/advisories/GHSA-667r-xxjv-c9mm). | API routing and multipart registration are confirmed; endpoint authorization, edge limits and each advisory's exact affected code path still matter. Swagger UI, the audited static-file consumer, is registered only outside production; do not equate its package presence to an exposed production route. Propose a compatible Fastify 5.x and Busboy resolution, recheck related plugin peer ranges and avoid unnecessary major bumps. Validate authenticated uploads, file limits, schema guards, webhooks and API response parity. A catalog-wide advisory scan must pass again against proposed exact versions. |
| P1 | **Node v24.13.1** in all three application images predates the [Node 24.24.0 security release](https://nodejs.org/en/blog/release/v24.24.0). Backend Debian sample: libc6 2.36-9+deb12u13, ca-certificates 20250419~deb12u2, openssl/libssl3 3.0.22-1~deb12u2. | This is a runtime refresh need, not a demonstrated A exploit. Confirm current LTS patch and the matching Linux digest, and review support for native Sharp/Prisma and SDK tests. Review Debian/vendor status for the actual OS packages and pinned service images; test a cold install, existing-volume upgrade/rollback and readiness before promoting. |
| P2 | **Axios 1.13.2** is linked through shared code and resolvable in images. The shared client imports it; the reviewed Admin/Shop proxy routes use Fetch. [Axios HTTP-adapter advisory](https://github.com/advisories/GHSA-q8qp-cvcw-x6jj) lists 1.15.2 for that issue. | Package presence and use of the shared client do not establish the server-side precondition. Review client vs Node call paths and input provenance, then validate authentication refresh, headers and redirects on an approved fixed resolution. **Vite 7.3.0/Vitest 4.0.15** are tooling, not deployed listeners; [Vite](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) concerns exposed development service. [Cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) has a Windows-specific condition even though the matching package is present in Linux images. Keep dev tooling isolated and review Windows test/CLI inputs and compatible fixed tooling separately. |
| P2 | **Secret scope and containment:** the stopped DB and Silo-volume initializers inherit Backend credentials through the shared Compose anchor. The supplied Console email implementation records recipient, subject and content to its logger; absence of matching markers in the recent A sample does not prove past or other deployments are safe. | Propose role-specific init environment allowlists in `deploy/compose/compose.yml` and corresponding example/runbook changes; keep operator initialization, backup, restore and updates interoperable. Restrict live Console mail to synthetic or specifically approved use; decide log access, content masking and retention before changing defaults. Separately validate application `no-new-privileges` and capability/bridge isolation with plugin, TLS, S3, DB and Redis connectivity checks; do not change A from this audit. |
| P2 | **Provenance vs reproducibility:** commit-bound local archives and frozen npm installs exist, but the base build executes an apt update and installs from a moving repository. Private bundles have integrity checks without an independent signature. | Review a dated package-index policy or pinned snapshot, installation script restrictions tested against Prisma/Sharp/SDK, application and OS SBOMs, and attestations tied to exact image digests. A compatible bind/verification plan and trusted expected archive digests belong in the separate centrally approved delivery work; do not add a signing service or alter release workflows in this review. |

Registry metadata confirmed candidate tags including Next 16.5.3,
Fastify 5.12.10 and Busboy 3.2.7 at the time of the query. Their versions
fall outside the respective ranges returned for the **currently pinned
versions**, not necessarily their own complete advisory sets. No candidate
was installed. Re-query proposed versions and fresh resolved graphs before
approval. A full Debian/OS, native dependency, host kernel, plugin payload,
or historical log advisory/secret census was not made.

### Independent check and closure

`scripts/check-private-bundle-inventory.mjs` optionally checks an already
extracted, clean private bundle. The normal checksum command verifies listed
members; the independent check also rejects extra members such as an
omitted `.env`, duplicate/incomplete checksum lists and non-regular members,
then verifies the exact expected commit and deployment hashes. It does not
run a loader, extract untrusted archives, authenticate provenance or contain
an installation requirement. The existing release-identity test suite
covers the positive package, omitted member, invalid checksum inventory,
modified content and wrong revision cases. The actual A source bundle also
passed all 23 checksum members. No deployment was rebuilt or changed.

Before closing the security baseline, review the P1 version plan and run a
fresh advisory match on each candidate's exact committed lockfile and image
inventory. Record feature/configuration predicates or a justified exception
with a responsible owner; verify trusted build inputs and a clean bundle,
and confirm the scope and expiry of any credential or privilege exception.
Require an exact-source certification and persistent-data smoke/rollback
check before a separately approved upgrade. Preserve findings that could
not be resolved with the available metadata; zero advisory count is not a
closure criterion.

## Targeted P1 dependency and runtime remediation

Source baseline: shared `dev` at `5e82a939a0b147d276ac127c27dcad079aca4fe3`.
The rejected Worker scheduler change is reverted at this baseline; the
recorded Environment B observation window had closed before dependency edits.

- Admin and Shop use Next 16.5.3. The Shared workspace's compatible Next peer
  is also resolved to 16.5.3; its declared peer range is unchanged. This is
  above both required fixes and was checked against later npm advisories.
  Next's native Sharp resolves to 0.35.6. API upload Sharp remains on its
  existing 0.34 line as a separate production issue.
- Fastify resolves to 5.12.10 and Multipart to 9.4.0. The lockfile pins
  Busboy 3.2.7 only under Multipart 9.4.0, inside its declared `^3.0.0`
  range; no unrelated consumer or incompatible major is forced.
- The official Node 24.24.0 Bookworm Slim index is pinned in the application
  Dockerfile. The Linux amd64 child manifest is
  `sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0`.
  The Windows test binary is checked against the official release checksum
  independently of the Linux image.

The evidence directory is
`%LOCALAPPDATA%/JiffooLocalUse/inspection/security-p1-iDmoLo`. Installed
native libraries, lockfile and actual image advisory coverage, certifying
results, Browser Use, data integrity and rollback checks belong to their
recorded evidence in that directory, not the version list alone. Retain
the previous accepted image set. Do not use downgrade as a recovery method
if any migration or operation has an unknown commit outcome.
