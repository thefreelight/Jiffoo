# Jiffoo Self-Hosted acceptance register

For current local ownership, startup paths, and retirement status, use the
[Windows workstation asset register](local-workstation-assets.md).
This acceptance register preserves the evidence at its original checkpoint.
The 18445 and 18446 project references below are historical: both
environments were permanently retired after the owner's approval. Only
18447 is an active Self-Hosted deployment.

This is the integration sign-off index for the Docker/PostgreSQL product on
`C:/Personal Develop/jiffoo/Jiffoo`, shared `dev`. The detailed records linked
below retain their original case IDs, image IDs and scope. A prior business
pass applies to its recorded runtime; a candidate smoke test does not replay it.

## Environment B backend performance — 2026-12-24

This checkpoint is scoped to `jiffoo-performance` on loopback 18448. It does not
change the Environment A business acceptance above or below. The persistent
Golden v1 data, exact `performance-worker-qa@1.2.0` package and existing QA
namespace are reused. The protected evidence lives under
`%LOCALAPPDATA%/JiffooPerformance/evidence`; `provenance.json` records the
running source, image IDs and volume identities.

- The 75-second paired Worker windows used identical scheduled 1, 6 and 10 task/s
  profiles on retained `5971f541d3087cac9e6937bbce72ef5829720efd` and `f0ed57bf1a1b89123d644debd4bb8375096e9154` image sets.
  At 10 task/s both completed 750 tasks; SQL executions/completion were
  99.70 versus 91.91, and due-to-claim P99 was 620 versus 332 ms. At 1 task/s
  the SQL cost was 225.60 versus 225.88. The 60-second repeat at 10 task/s
  completed 600 tasks per image with SQL/completion 96.02 versus 91.64 and
  P99 713 versus 333 ms. At 1 task/s, f0ed had higher P95 and P99 in both
  pairs, with essentially unchanged SQL/completion. P99 at these low-rate
  sample counts is the maximum. Both image sets showed replica skew with
  the dominant replica changing after replay; one installation does not
  exercise cross-installation fairness.
- The additional 80 ms observer windows hit the backlog guard at 10 task/s
  on both image sets. Advisory lock observations dominated the named waits.
  These windows include sampling and statement-logging overhead; they are not
  sustainable throughput measurements. The SQL slice tagged to the service
  graph lock is retained as `20261224-094109-295486-wp3-graph-lock-evidence.json`.
- The scheduler optimization projects the policy, policy version and fairness
  sequence from the existing locked singleton read. It does not change the
  graph/row lock order, polling, resource limits, or task eligibility.
- The progressive 75-second foreground steps reached 16 anonymous storefront
  and 8 authenticated tax-quote requests per second without HTTP failures or
  sender drops. Older 24+6 windows hit the existing 1,000/minute anonymous IP
  budget. Production admission controls were not changed. No hardware
  saturation point has been established by the loopback workload.
- On `f0ed57bf`, one complete 75-second mixed/control pair sustained 12
  storefront, 3 quote and 1 Admin read per second with zero errors or drops,
  and the mixed window completed all 450 QA tasks at a 6 task/s offer rate.
  An unrelated Docker build stopped the next mixed window after 22 seconds;
  all 144 admitted tasks drained. Retain this as one complete pair, not two:
  `20261224-100447-486701-sustained-mixed-b.json`.

Run the exact profiles from the [Environment B runbook](../scripts/performance/README.md).
For closure, require repeated matched windows on immutable images, bounded
oldest-due age and drain time, no duplicate effects or health loss, and a
declared foreground latency/error budget under mixed load. Keep installation
fairness separate from replica share. To characterize capacity above the
single-IP budget, obtain approval for a multi-origin test using legitimate
routed clients with unchanged security settings and shared-host limits. Do not
infer long-term production reliability from these bounded local runs.

## Order and Payment transaction boundary

This checkpoint applies to the active local A deployment on 18447. Order owns
payable-order reads, order transitions, order history, and the order snapshot
in paid events. Payment owns payment attempts, provider observations,
reconciliation, and the payment ledger. They share the caller's transaction:
the order effect, payment result, ledger, and Outbox must commit together.
Order cancellation retains its synchronous call to the Payment owner.

The exact certification, deployed image IDs and browser verdict are recorded
locally under `%LOCALAPPDATA%/JiffooLocalUse/inspection/backend-order-payment-xdRwJL`
in `verify-summary.txt`, `runtime-acceptance.json` and
`browser-acceptance.json`. `dependency-graph.json` distinguishes the retained
domain collaboration from the removed implementation dependency. Required
regressions include duplicate captures and webhook delivery, concurrent
transitions, rollback, cancellation and stock return, manual receipts,
existing refund registration, reconciliation, and historical event payloads.
Local manual receipts record a QA fact only; they do not charge a provider.
The Browser Use gap is closed for `cc4c91f4a75fc39eddc77bcbdd1f5c1e631b55a9`:
order `JF-20261224-0001` moved from Pending to Processing/Paid with one
payment attempt, one success ledger entry and one stock deduction. See the
[transaction evidence and reuse IDs](self-hosted-orders-acceptance.md#environment-a-orderpayment-follow-up--2026-12-24).

## Backend architecture consolidation — 2026-12-24

The inspection baseline was shared `dev` at
`f0ed57bf1a1b89123d644debd4bb8375096e9154`. Environment A continued to run the
certified `cc4c91f4a75fc39eddc77bcbdd1f5c1e631b55a9` product snapshot;
the newer Worker/performance changes were not deployed. See the
[local Order/Payment follow-up](self-hosted-orders-acceptance.md#environment-a-orderpayment-follow-up--2026-12-24)
for the distinct Browser Use verdict.

| Boundary | Enforced and accepted evidence | Remaining disposition |
| --- | --- | --- |
| Checkout and Catalog | `scripts/architecture-fitness-policy.json` identifies public entrypoints, contracts, permitted composition and runtime direction. The proposal fixtures exercise aliases, dynamic imports, contracts and re-exports; the current ratchet is zero exceptions. | Retain. No new source violation was found in the reviewed surfaces. |
| Order and Payment | Payment may use only `order/payment-boundary.ts` for Order imports; the checker rejects direct Order delegates from Payment and paths from the boundary back into orchestration. The database gate exercises rollback, deduplication, cancellation, and Outbox. | The synchronous Order-to-Payment cancellation call is intentional. Formal certification and deployment are accepted independently of the local browser verdict. |
| Outbox, events, installation and audit writes | `scripts/backend-quality.test.mjs` and the runtime isolation policy keep producers on subscription metadata and handler assembly in the Worker. `apps/api/tests/core/module-boundary-audit.test.ts` checks declared owners and reviewed exceptions; terminal delivery failure goes through the Extensions owner inside the delivery transaction. | The namespace-only migration audit insert is an acknowledged transaction-local exception. The operator complete-stop path needs an explicit audit classification; see the linked package below. |
| API and Worker bootstrap; storage and lease cleanup | Both process hosts compose through `host-bootstrap.ts`; runtime-path rules forbid reverse consumer imports and the process-registry import of marker cleanup. Storage owns cleanup and retries its completed markers with the original lease and boot fence. | Keep the storage-owned ZIP staging and package-integrity collaboration. No evidence warrants a new loop, retry policy or staging abstraction. |
| Typed extension capability | Tax method, input and output types are compiled through the API quality fixture and validated against shared schemas at runtime. Contract registration checks the declared methods and manifest versions. | The typed check does not assign implementation ownership to the installer; separate those responsibilities without changing contract versions or broadening the invocation path. |
| Workspace dependencies | API and Plugin SDK declare shared workspace usage; Turbo carries upstream build dependencies and the SDK and Bridge have standalone consumer checks. | No package or build inputs changed in this review. Standalone packaging evidence is inherited, not a new packaging result. |

The [implementation-ready plugin runtime/installer package](self-hosted-plugin-lifecycle-acceptance.md#runtimeinstaller-ownership-package--read-only-review-2026-12-24)
records the exact crossings, owners, invariants, sequence, and test impact.
It does not authorize edits to the active performance area. The Order/Payment
gate is complete; for broader closure, certify the reverse dependency and
audit-accounting work or record explicit deferrals with a responsible owner,
and resolve any observed regression without an unclassified exception.
A cycle count by itself is not a closure gate.

## Plugin Runtime/Installer Ownership Phase I

See the [Phase I ownership and Phase II conditions](self-hosted-plugin-lifecycle-acceptance.md#runtimeinstaller-ownership-phase-i--2026-12-24).
Phase I scope is transport, compatibility, loading and registration. A
single database implementation entry is still allowed from two exact runtime
callers. Migration/audit persistence and Worker execution remain separately
owned. The local Phase I evidence directory is
`%LOCALAPPDATA%/JiffooLocalUse/inspection/backend-runtime-ownership-ixszVb`;
its gate summary and deployment/browser receipts describe the exact inputs
and outcomes. Historical Order/Payment browser acceptance is not repeated.

Candidate source: `2067d10b6058e36a30c420f8e228e966922c1c38`. The starting
index and tracked tree were clean. `03cd1aeac5e0e9c5380e9912e1766f8d7f3681dd`
and the candidate commit were both present. Local and remote `origin/dev`
agreed at `b107f26591538d420efd8d2850720388e684c1fc`, 22 commits behind.
Existing worktrees were inventoried and left untouched.

The untracked `docs/self-hosted-plugin-upgrade-approval.md` is the preserved
approval packet for the already executed fixture. Its pending wording is a
historical preflight; the [tracked closure](self-hosted-plugin-lifecycle-acceptance.md#approved-browser-upgrade-closure--2026-12-22)
records actual authorization and outcome. The original stays untracked and is
excluded from both the candidate and the integration commit.

| Capability | Accepted scope, source and evidence | Limit and regression trigger |
| --- | --- | --- |
| Deployment and initial setup | Inherited fresh Compose, initialization, installer and same-volume reload, canonical 18445; [SH-DEPLOY-01 / SH-ADMIN-01 / SH-PERSIST-01](canonical-self-hosted-acceptance.md). | Source Compose and local TLS only. Repeat fresh install when bootstrap, environment contract, ownership or public entrypoint changes. |
| Catalog and inventory | Inherited canonical multi-SKU editing, publish/search, bulk price preview and apply, CSV, stale stock write rejection and stock ledger; integrated via `0bab2549a904d02f75fb7f59cdaa0ff23c5b75b9`, [SH-CATALOG / SH-INVENTORY](canonical-self-hosted-acceptance.md#catalog-and-inventory-acceptance--2026-12-22). | Structured attributes and standalone adjustment have API coverage; sold-out copy has a Shop regression, with its explicit browser case still open. Reverify on inventory mutation, variant picker, search or cache changes. |
| Cart, quote and checkout | Inherited cart quantity/reload/removal and live free-shipping/zero-tax quote invalidation, plus API stale input, provider failure and idempotency tests. Source pass `452e71faaae0d4b0a280f862ebf7ce4f4748d337` then test commit `07bef9e3a`; [checkout record](canonical-self-hosted-acceptance.md#cart-quote-and-checkout-boundary-acceptance--2026-12-23). | Authenticated checkout; no durable quote hold or live nonzero tax/carrier. Reverify on quote, money rounding, provider or placement contract changes. |
| Manual payment and fulfillment | Inherited canonical manual unpaid → paid → shipped and persisted Shop tracking; [SH-ORDER-01](canonical-self-hosted-acceptance.md) and [order follow-up](self-hosted-orders-acceptance.md#follow-up--2026-12-23). | Local payment recording creates no provider charge. Repeat only for payment, shipment or stock consistency changes. |
| Stripe Sandbox and recovery | Inherited SH-STRIPE-01–08 on 18445: approved Stripe 2.0.1 fixture, hosted checkout, signed webhook redelivery with one ledger effect, controlled timeout recovery against the original session, cancellation, persisted configuration, outside refund registration; closure `a319880da`, [canonical evidence](canonical-self-hosted-acceptance.md). | Sandbox and an injected timeout, not production or a natural outage. Repeat only on payment/recovery, webhook or provider package changes, after reviewing the exact records and provider account. |
| Orders and after-sales | Inherited list/filter/detail, snapshots, cancellation stock return, order delivery, one refund reconciliation and two-customer ownership, `a4331344d7542d9c091a74aca38d04e23db91f97`; [SH-ORD](self-hosted-orders-acceptance.md). | Order completion does not update carrier delivery timestamp; populated page traversal is API coverage. Reverify on order status, pagination, refund or ownership changes. |
| Customer accounts | Inherited registration, username/email login, profile, password/email changes, one-time Console reset, session revocation and two-customer isolation on Shop `b068b43234c4c6476e5afe8357ee8be5813208d1`; [account follow-up](canonical-self-hosted-acceptance.md#customer-runtime-follow-up--2026-12-23). | No address book; no external mail receipt. Reverify on authentication, ownership, recovery or delivery changes. |
| Admin authorization and staff | Inherited anonymous/customer denial, owner protections, isolated invitation/activation/removal and session/token revocation. Admin `96e9abaa8e7208d417effd2224e3040ec5b902ac` on 18446; [SH-ADMIN](self-hosted-admin-acceptance.md). | Staff resend and reinvite were outside the pass; public product read does not certify a protected `catalog:read` route. Reverify on staff, token, scope or session changes. |
| Notifications | Inherited canonical Console acceptance, deduplication, one controlled resend and projected commerce ledger, plus lease/retry fixture coverage and isolated staff invitation, `bf708010f`; [SH-NOTIFY](self-hosted-notification-acceptance.md). | Console acceptance is not external delivery or a receipt. Reverify on recipient, template, provider, retry or lease changes. |
| Plugin lifecycle | Inherited isolated install/enable/disable/uninstall/restore/reinstall, exact fixture upgrade and retained failed retry; `0bab2549a904d02f75fb7f59cdaa0ff23c5b75b9`, [lifecycle and exact approval closure](self-hosted-plugin-lifecycle-acceptance.md). | Local unsigned fixtures and approved namespace only. Reverify on installer, artifact identity, runtime contract or migration ownership changes. |
| Theme lifecycle | Inherited isolated schema-2 upload, invalid ZIP rejection, activation, revision restoration, Shop image and Admin font, built-in fallback; `37c19ccdef7a3d95e4626e2e5f93968ce98c700e`, [theme evidence](self-hosted-theme-acceptance.md). | Uploaded QA themes were unsigned; no official distribution or separate inactive preview. Reverify on validation, asset serving, activation or runtime contract changes. |
| Marketplace client | Compatible version selection, ineligible upgrade suppression and exact preview/confirmation binding accepted at Admin client layer on 18445 using scoped response fixtures; `b1718e02533afa121a0a7d3694a1256813edc8af` / `2067d10b6058e36a30c420f8e228e966922c1c38`, [marketplace evidence](self-hosted-official-distribution-acceptance.md#targeted-admin-runtime-acceptance). | Actual runtime reports unconfigured; fixture POST did not reach Core. Real compatible signed catalog, preview, authorized install and upgrade remain release gates. Reverify on client selection, schema, endpoint, package or trust changes. |
| Database integrity | Fresh locked read-only check: three PostgreSQL ledgers match the 52 exact committed names, raw SQL hashes, finished states and one step each. Explicit verification details below. | Core public schema scope; extension-private schemas have separate lifecycle evidence. Reverify on migration, schema, line endings, resource identity or database replacement. |
| API load balancer recovery | Inherited isolated loss/recovery and real edge checks on `28f2ff3f2a159246940c3bc563a345dcef28cd6b`; local evidence `JiffooCanonicalAcceptance/jiffoo-plugin-life-1222/api-recovery-evidence-1797933035648.json` (PASS). | The original static upstream 502 is historical; `api-lb.conf` did not change after recovery acceptance. Reverify on resolver, health, network or proxy changes. |
| Worker recovery | Inherited isolated adoption of five restart policies, unexpected exit/restart, explicit stop, PostgreSQL interruption and synthetic event observed once; `81bea1e75b5182dc8e6bccaa0cf27c61dec085cb` / `03cd1aeac5e0e9c5380e9912e1766f8d7f3681dd`, [Worker evidence](self-hosted-delivery-readiness.md). | Scope is controlled container/dependency recovery on 18446. Canonical Workers remain stopped. Reverify on restart policy, lease/recovery or dependency lifecycle changes. |
| Delivery and release readiness | [Candidate verifier and operator procedure](operator-guide.md#local-self-hosted-candidates); final candidate results below. | Local image IDs are not published GHCR index/platform digests. Full exact-target CI, update workflow and publication gates remain. |

## Database and runtime safety observations

The repository's exclusive port locks protected PostgreSQL
`127.0.0.1:55432/jiffoo_core_test` (system `7721988844829777961`) and Redis
`127.0.0.1:56379/15`. Docker loopback mappings and Redis logical DB occupancy
were checked. The runtime databases were canonical `7721990093387530280` and
isolated `7722027383203594280`. The 52-name range is
`20260922000000_baseline` to `20261220161137_order_attribution`; the sorted LF
`name sha256` manifest hashes to
`d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`.
All persisted checksums matched the raw Git bytes and the checkout. Read-only
Prisma comparison exited 0 with `No difference detected.` The actual public
schema DDL matched on both runtimes after omitting the default schema comment
and per-dump metadata; normalized SHA-256:
`e8bd9cf67d819b85aaa851c97520b01770f3e52f86aa125f32317bbcc495463a`.

Canonical 18445 preflight: both Workers exited 255, zero heartbeats, no
pending event, notification, plugin task or payment-reconciliation work in
the sampled queues. Two orders remain PENDING; payment attempts were five
SUCCEEDED, one CANCELLED and two EXPIRED. Manual and Stripe test accounts
are configured, and Stripe is enabled. This is a point-in-time snapshot;
before any approved restart, recheck all pending orders, provider bindings,
leases and delayed recovery work. No Worker or payment action was initiated.
Isolated 18446 had two live Worker heartbeats, no orders or payment records,
no provider accounts, Stripe disabled, and one retained SENT Console email.

## Release disposition

- **A — Locally verified:** the capability matrix above is scoped to each
  original browser, fixture or runtime result. Candidate verification and
  serving smoke evidence are separate below.
- **B — Local follow-up:** canonical Workers are deliberately stopped; avoid
  treating the fixed isolated restart policy as an operational restart of
  the canonical instance. The explicit sold-out browser observation remains
  open: read-only inventory found no published all-sold-out product on 18446.
  Use the existing Shop test for the rendering assertion rather than creating
  a new live fixture. The local source projects
  are not installed manifest releases and are ineligible for the host updater.
- **C — External prerequisites:** [Build 50720189334](https://github.com/thefreelight/Jiffoo/actions/runs/50720189334)
  succeeded in 12 jobs for `b107f26591538d420efd8d2850720388e684c1fc` only.
  Run full CI on the actual release target, including browser E2E, Compose,
  backup and update partitions. Make `.github/workflows/update-full.yml`
  available for authorized dispatch and run `--profile=full` at that exact
  SHA, including crash recovery and rollback. The workflow API returned 404
  for that path; the registered Imager update workflow is a different file.
  Publish all release roles through the approved process; capture immutable
  GHCR index and Linux amd64 platform digests, then verify host release
  identity, checksum manifest and Compose pins using the published bytes.
  The public feed still advertises `1.0.192` and is a different delivery
  contract. Validate the public installer, feed, fresh install and supported
  upgrades against the approved entrypoint before advertising compatibility.
- **D — Decisions:** name the owner of the `dev` verification to `main`
  release handoff and approve how the exact Docker source tree reaches the
  release workflow. `main` owns signing and publication; its current workflow
  set differs from `dev` and the lines must not be merged wholesale. Decide
  whether the comparison to the legacy public installer is a supported upgrade
  or a documented separate installation. Approve catalog owner, URL and
  default configuration, signing and publisher ownership, first compatible
  packages and legacy retention. The official catalog endpoint returns 404;
  the legacy index and its unsigned or incompatible packages do not satisfy
  the current contract. Decide theme distribution independently. Keep existing
  trust policy and require real exact-candidate official extension verification
  after publication.

## Final candidate and integration evidence

Release `1.0.154`, Linux amd64, local acceptance mode, source
`2067d10b6058e36a30c420f8e228e966922c1c38`:
`e2e/test-results/jiffoo-release-30dcd280-37b7-47a2-8a92-d7f91ec28378`.
The runner builds from one Git archive of the selected commit and uses the
same archive for the release version and deployment bytes. Untracked
approval and review files cannot enter the build. `verify-summary.txt`
reports **13 passed, 0 failed, 0 skipped** (187.31 s), including rejection of
a wrong image digest, source commit, image platform and modified deployment
file. Independent verification matched all 16 deployment SHA-256 values
and sizes and all seven rendered Compose image references. The SHA-256 of
`bundle/release.json` is
`4416f8e8ef5ec7cc360ef6af3dc71ef700d4caa5cb7d3054816314c52f54193f`.

| Role | Local Docker image ID |
| --- | --- |
| Backend | `sha256:1734e9ba8ba38b377da420697c4515db418473f8de6869cbdd22029473410b46` |
| Admin | `sha256:3dbd2daa96bc6d9fbfce1a19124392bd03bd1e9fefb7bcb7349168a93ce3722f` |
| Shop | `sha256:aae4ab2ac363f5acb406330641f6a4a1b99d6d7c6363d923aab6b62ef71ec2c2` |
| PostgreSQL | `sha256:a688ae5c99f86c1424e046ace0de890608cc0ddb5ec8ef72a6ff8305fdc8f4d2` |
| Redis | `sha256:46f15cf64fdef63e483dcda99e74e3d51c017b1175547b6bb874152ee2391aad` |
| Silo | `sha256:635197cb9f36d01bee221d34d1c7d7960f6a95c48b0b6c01d99cd13bdae51a46` |
| Nginx | `sha256:5b4900b042ccfa8b0a73df622c3a60f2322faeb2be800cbee5aa7b44d241649e` |

All three app images carry the exact source revision, version and role.
The local manifest uses image IDs in its digest fields by design and has
no CI identity. Any BuildKit manifest retained locally is not a published
GHCR manifest or published platform digest.

On 18446, an image-only override on the existing Compose project changed
four serving services; the rendered comparison found no other changes.
Both APIs were replaced in sequence with their normal health checks, and
the public Store context returned 200 after each. Admin and Shop were then
replaced. At close, both APIs, Admin and Shop were healthy and matched all
candidate labels and IDs. Admin dashboard, plugins, Shop home and Store
context returned 200 through the existing edge. The active Nginx
configuration passed its syntax check. The ten other container IDs, start
times and volume mounts were unchanged. Both isolated Workers remain on
the accepted backend `24451927d29809951feecad5cc5873fbe6f1798b`, healthy
with two heartbeats. Post-rollout SQL again matched 52 migrations on the
same database and found zero orders, payments, refunds or provider
accounts; one existing SENT notification and one SKIPPED event remained.
No accepted business transaction was replayed. The overlay and before/after
inventory are retained locally as `candidate-serving-2067d10b*.json`.

Canonical 18445 was read-only throughout. API stayed on `24451927`, Admin
on `b1718e025` and Shop on `b068b432`; Admin, Shop and Store context returned
200. This mixed deployment is not a candidate run.

Regression selection follows the actual diff: since the previous candidate
`37c19ccdef7a3d95e4626e2e5f93968ce98c700e`, changes affect Admin marketplace
selection and localized scope copy, release source freezing, and
Compose/update restart policy. Since accepted Worker policy source
`81bea1e75b5182dc8e6bccaa0cf27c61dec085cb` only two evidence files changed.
Core API business source and migration bytes did not change since the
running backend. The final documentation commit descends directly from the
candidate and changes only acceptance records, so its commit ID is not the
build label and it does not require another candidate build.

Commit gate: `pnpm verify:quick --scope=admin,shop` with explicit Marketplace,
Admin settings, Shop pages, release identity, backup, maintenance proof and Compose script
tests. Scope covers the changed release and client inputs plus the outstanding
sold-out rendering assertion. The run is database-free; no verification
reset or local full update profile is authorized in this package. Keep the
verbatim final test summary with the exact candidate's local evidence.

## Remote release readiness — 2026-12-23

The frozen product SHA is `569c313a546516d079ef82718e86d80e638dc398`.
The release control SHA is `40222823eacf14bae4897ecac900ce06f9cee297`
on main; it is separate from the product source. The scope and image
identities of the earlier local runtime acceptance above remain valid
for their recorded revisions. Neither 18445 nor 18446 was updated for
this remote execution.

| Capability | Exact-source remote evidence |
| --- | --- |
| Full CI | [51267993556](https://github.com/thefreelight/Jiffoo/actions/runs/51267993556), attempt 1, dev push, exact product SHA. All 12 required jobs and 12 nonempty, unexpired artifacts matched. API: 252 files, 3,088 tests; Admin: 761 tests; Shop: 388 tests; Browser E2E: 114 passed, 0 failed, 0 skipped. |
| Compose and release identity | 56 Compose and 13 release checks passed. The hosted runner built three roles from the Git archive for this SHA. Independent verification matched all seven local image identities, all 16 deployment checksums and the generated Compose image references. CI acceptance manifest SHA-256: `1983d79da9b72528e4a43fed38e8c82d0ff6751359af29c0ebba58f9d8e32918`. These are local identities on an ephemeral runner, not published registry digests. |
| Backup and update partitions | Backup/restore 32 passed, no-migration update 22 passed, migration update 18 passed; all on the same CI attempt. Fresh restore retained the fixture data, plugin privileges and object bytes. Artifact cleanup checks passed. |
| Complete update | [51267999879](https://github.com/thefreelight/Jiffoo/actions/runs/51267999879), attempt 1, dev dispatch and checkout at the exact product SHA. All 31 full-profile checks passed, including fault and crash recovery, prior rollback and verified backup restore, 52 exact migration names/checksums with no schema difference, and no owned Docker resources or listeners remaining. The origin is a verified synthetic native release, not a previously published legacy version. |
| Extension distribution | The latest release scope supports manual plugin and theme ZIP installation. Official Marketplace is outside the first release. Historical client and CI fixture passes do not certify official distribution or replace the final-image manual upload check. |
| Publication and adoption | No package upload, tag, draft, release or public endpoint change. GitHub environment setup requires a repository administrator. The independent channel and its approvals are documented in the [delivery-readiness handoff](self-hosted-delivery-readiness.md#remote-execution-and-approval-handoff). Legacy installer and feed remain unchanged; the new update contract does not admit legacy installations. |

The prior remote CI run at `50942692e4b7105743541297e2c85d1ac2ae6193`
is superseded. The subsequent commit corrects the browser login locator
and scopes the event renewal assertion to its own fixture; it does not
alter product behavior or migration history.

## Final delivery acceptance preflight — 2026-12-23

Both frozen refs and the exact-source CI and full update evidence were
rechecked. The [independent installation guide](self-hosted-install.md) is
prepared for the reviewed bundle; no public endpoint was activated.

| Final delivery item | Observed status |
| --- | --- |
| Protected publication | Blocked: `self-hosted-release` returned 404 and the current GitHub identity has `admin: false`. The enable switch was not set. |
| GHCR, bundle, draft and tag | The registered publisher has zero runs. No intended tag or matching draft was visible. All three package lookups returned 404 under the current identity. No final registry digests or draft asset checksums are available. |
| Fresh install and health | Pending final GHCR bundle. Earlier CI Compose and upgrade passes are GitHub-hosted fixture evidence. |
| Real Admin/Shop, manual plugin and theme ZIP, persistence and rejection | Pending final images. The older 18446 Browser Use evidence covers its original runtime; it is not a substitute for final-image acceptance. |
| Legacy and local environments | Legacy installer and update endpoint bytes and both local runtime inventories matched their preflight snapshot. No rollout, restart, migration or plugin/theme mutation was made. |

See the [final delivery handoff](self-hosted-delivery-readiness.md#final-delivery-acceptance-preflight--2026-12-23)
for administrator steps, the intended draft target and the final-image test
sequence. Public release requires a separate decision.

## Private deployment handoff — 2026-12-23

The current delivery target is a private Linux server. It uses the same
frozen `569c313a546516d079ef82718e86d80e638dc398` product / `1.0.154`.
Official publication, a GitHub deployment environment and Marketplace are
not private delivery gates. Use the
[private installation guide](self-hosted-private-install.md).

| Delivery item | Result |
| --- | --- |
| Transfer package | `jiffoo-private-1.0.154-569c313a5465-linux-amd64.tar.gz`, 728,951,285 bytes. SHA-256 `b7379a92facb333d78b1810e52ec9726f6a20853685028d1787fa3ce2133698d`. Build input was the exact Git tar archive, SHA-256 `86c03c24f94f4ed71649b9d16d26d92f8b553724a0629cba8890e8fd0b2e05c8`. |
| Offline images and config | All 23 member checksums matched. Removed only the seven transfer tags, loaded the packaged image archive, and verified each exact Linux amd64 image ID. The unchanged local identity verifier passed. All 14 Compose services resolved to the seven local IDs with build and pull disabled. The configuration check refused a test signing override. |
| Startup and health | Recreated only the two APIs, two Workers, Admin and Shop of the existing isolated 18446 project from the reloaded images, without re-running initialization or recreating volumes. All six were healthy; Admin, Plugins, Shop, and Store context returned HTTP 200 with the QA certificate trusted. Two Worker heartbeats were present, eight other isolated container identities matched, and all 14 canonical container identities were unchanged. |
| Database and prior business evidence | Before and after the smoke check, both runtime ledgers and the dedicated gate matched 52 applied migrations and the same normalized Core public DDL. No payment provider account or outstanding job was found on 18446; no business scenario was replayed. Upgrade and backup/restore evidence from exact-SHA CI is inherited. No fresh private installation, live upgrade or deployment on a target server is claimed. |

## Owner's Windows Docker Desktop project — 2026-12-23

The owner authorized one new persistent Compose project, `jiffoo-local-use`.
It was started after verifying the exact private archive and its 23 members,
loading its seven Linux amd64 image identities, running the unchanged local
release verifier, and checking that the port, network, containers and volumes
were available. Application images were neither rebuilt nor pulled. The
project binds only `127.0.0.1:18447`; database, Redis and Silo have no host
ports. The persistent installation is under `%LOCALAPPDATA%\JiffooLocalUse`.

The original archive remains unchanged. Its default `172.30.65.0/24` subnet
was already owned by another project. The site copy moved the Compose subnet
and its exact corresponding Nginx/proxy addresses to `172.30.70.0/24`, leaving
the image overlay and host verifier unchanged. The site's release manifest
SHA-256 is `a796731eaaca3baae87f3b994310ff18a588d8af8ee76d0555f69c97f7afdc55`.
The stock local verifier accepted the updated two-file site inventory, and no
unrelated network was removed. Compose uses the three project-owned named
volumes `jiffoo-local-use_postgres-data`, `jiffoo-local-use_redis-data` and
`jiffoo-local-use_silo-data`.

| Fresh-install item | Observed result |
| --- | --- |
| Core initialization | Empty, new PostgreSQL system `7722405392913641513`, database `jiffoo_core`; 52 applied migration names/raw checksums matched frozen Git, all finished, normalized public DDL matched. All three one-shot jobs exited 0. |
| Built-ins and health | Console email, free shipping, manual fulfillment, manual payment and zero tax registered. Eleven resident services healthy and two Redis Worker heartbeats observed. |
| Access | [Admin](https://admin.local-use.localhost:18447/) and [Shop](https://shop.local-use.localhost:18447/) answered HTTPS 200 through the loopback edge with the explicit local certificate. Browser Use returned a certificate trust warning. No browser security warning was bypassed, and system trust was not changed. |
| Restart and baseline backup | Took the new project into maintenance and generated a backup with the stock Linux host tool in local identity mode. Verified backup manifest SHA-256 `6e6fb0833f734c92ab312d7afa909c5365ea28375bf2d8b0c3d0ba549b46dac4` and all 23 backup members. The protected local `backups/bootstrap-verified.tar.gz` SHA-256 is `e67ee9b2e7f5f50e750910823e0a3bc30306471b7576a0d1ba4f422425dc0652`. All services recovered, migration and schema checks still matched, and no restore was run. This backup is before merchant or customer setup. |
| Functional Browser Use | Admin and Shop completed the local business flow: store and catalog setup, separate customer registration/sign-in, one manual test order, accounting confirmation, mock shipment and customer tracking. Theme upload, storefront rendering, default restoration and plugin lifecycle passed. Functional backup and post-restart persistence were verified. |
| Stripe Sandbox | Not run. A Sandbox listener with scope and destination explicitly verified for this new origin was not available. No existing listener was redirected and no credentials were transferred. |

The pinned Docker CLI used for backup was a single temporary utility container
on the existing daemon, with no network, and its scratch volume was removed.
For further maintenance use the same Linux host context and the Linux
project paths in the Compose labels, and the [private guide's backup
procedure](self-hosted-private-install.md#persistence-backup-restore-and-upgrades).
The access handoff file and TLS material have local ACLs limited to the owner,
Administrators and SYSTEM. The owner login in the local access handoff is
now active. The final browser checks and business-state backup are recorded
below. The 18445 and 18446 container identities,
mounts, start times and states matched their preflight snapshots.

### Admin Browser Use checkpoint

After the owner approved the Admin hostname's local certificate in the
browser, the installer displayed **Installation complete** and normal
sign-in reached Overview. Settings showed **Saved** and retained the
local shop description after leaving and returning. The `Local Workshop`
category and active `Local Workshop Mug` were created and saved, with
SPU `LOCAL-MUG` and SKU `LOCAL-MUG-01`, USD 12.50 and stock 8. Read-only
SQL independently confirmed one user, zero orders, the SKU and stock,
and unchanged checksums for all 52 Core migrations and public schema DDL.

Browser preview rejected the approved incompatible plugin fixture 1.2.0
requiring API v999: submission was disabled. The approved Lifecycle QA
fixture 1.0.0 displayed its unsigned trust warning, required its typed
identifier, and installed as disabled. Its preview listed one isolated
plugin namespace and no SQL files. A synthetic label and masked secret
were saved, and enable, disable and enable again succeeded with the
configuration intact. This fixture has no external provider or declared
business capability; its acceptance covers runtime lifecycle only.

The audited Shop theme fixtures were regenerated with new ZIP metadata.
The invalid archive (`302bfa26802c7cf2d4343192c951cc2858060c448d593e58fa11cdbc8451d800`)
was rejected for `scripts/run.js`. The valid archive
(`8cb2431a9e0b69080e2f483ad84d8c7d75f822934672cf4d8dbe3b0429767d17`)
installed as unsigned after confirmation and was activated in Admin;
SQL confirmed `e2e-shop-theme` was active. It remains active for the
pending Shop rendering check; restore Default Shop after witnessing that
check. Shop on port 18447 requires its own manual certificate decision.
No order had been placed at this checkpoint. The Shop certificate handoff was
completed by the owner before the final run below.

### Final local functional acceptance

The browser displayed the uploaded theme's **Theme launch** heading and
**Theme hero** image. Admin reactivated **Default Shop**; reloading Shop
showed its default category and product sections. The approved plugin and
theme remained installed, with Default Shop active.

A synthetic customer registered and signed in again through the normal Shop
form. The browser viewed `LOCAL-MUG-01`, added one unit to the cart,
obtained free shipping, and placed `JF-20261223-0001` for USD 12.50 using
local manual payment. The order initially showed pending/unpaid. Admin
recorded a synthetic payment reference and marked the order shipped through
manual fulfillment. The buyer's order details showed **Paid**, **Shipped**
and the same `LOCAL-TEST-0001` tracking number. No funds were moved and no
carrier was contacted. Stripe Sandbox remains untested in this project:
no listener with approved ownership and routing for this origin was
available; no existing listener was reassigned.

Read-only verification after restart found two accounts, one order,
one successful manual payment and one shipment. The ledger had one
`CREATED` row and one `SUCCEEDED` row for the local payment. Stock went
from 8 to 7 through one `sale` adjustment of -1. PostgreSQL system ID,
52 completed migration names and raw checksums, and normalized Core public
DDL matched the baseline. Default Shop was active, and Browser Use after
restart confirmed the saved shop settings, enabled QA plugin with its
masked settings, and the same paid/shipped order and tracking number on
both surfaces. All eleven long-running services were healthy with two
Redis Worker heartbeats. The 18445 and 18446 inventories were unchanged.

The stock Linux backup tool produced `backups/functional-verified.tar.gz`
inside the protected local installation directory. Manifest SHA-256:
`235f38e07c611cdb95fee4238cc99eadb726554199d363e2bbe6b3ad38d481b6`;
archive SHA-256:
`508da04530fdc9adc653d79dc040fea80821bb26cc22ceb5e71d47c3278e7cd7`.
All 23 member hashes were independently verified. The same pinned Docker
CLI helper used the installed Linux Compose paths, stopped only the
authorized project's application, Worker, Redis and Silo services, left
PostgreSQL running, and invoked the stock `jiffoo-host backup` in local
identity mode. The project was brought back up with its original three
volumes; the temporary utility and scratch volume were removed. This
archive includes credentials and application data and must remain
protected. No restore or rollback was run against the owner environment.
