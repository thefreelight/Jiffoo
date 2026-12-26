# Self-hosted plugin lifecycle acceptance — 2026-12-22

Canonical remote baseline: `b107f26591538d420efd8d2850720388e684c1fc`.
Local source baseline: `a319880daf4933068950b61343a77289cc9106f4`.
Inherit SH-STRIPE-01–08 from [canonical self-hosted acceptance](canonical-self-hosted-acceptance.md). No payment, refund, or live webhook was replayed.

Browser evidence comes from the disposable Compose project `jiffoo-plugin-life-1222` on `https://admin.localhost:18446`, with its own network and PostgreSQL, Redis and object store volumes. The original acceptance instance on port 18445 was not changed. The in-app browser opened HTTPS normally after Chrome reported an untrusted certificate. Database identity was `jiffoo_core_test` in the disposable project's PostgreSQL; 52 names and SQL checksums matched, from `20260922000000_baseline` to `20261220161137_order_attribution`. The LF manifest SHA-256 is `d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`. A post-install Prisma diff returned “No difference detected.”

| Role | Original local image ID |
| --- | --- |
| API and Worker | `sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae` |
| Admin | `sha256:581b8b32ef1932c21452ebee3d6263b07def447ebffc3a3e0b74a0895b5c980e` |
| Shop | `sha256:0c6edebbfd4c5a4fe6b0375a5d975e7f37767d3b178051a2912f178834a920f9` |

| Case | Evidence and verdict |
| --- | --- |
| PL-01 Package and trust | Browser: ZIP preview identified slug, version, unsigned status, capabilities, permissions and database plan. The exact slug was required. A malformed unsigned ZIP was rejected but originally blamed the signature or certificate. Automated: signed trust, publisher continuity, same-version content and downgrade enforcement. |
| PL-02 Install and activate | Browser: exact approved Stripe ZIP installed disabled, config saved in test mode with synthetic credentials, enable then disable succeeded. No orders or provider requests were created. |
| PL-03 Upgrade and incompatible package | Browser: the `v999` fixture explicitly reported Core API `v1` and kept Confirm disabled after entering the exact slug. The approved generic fixture upgraded from 1.0.0 to 1.1.0 with the same enabled instance and stored configuration. Automated: higher-version upgrade preserved plugin data and migration ledger; wrong publisher, downgrade and same-version changed content were refused. |
| PL-04 Failed install and upgrade recovery | Browser: the approved 1.3.0 load failure and one retained-package retry failed before publication, leaving enabled 1.1.0 intact. Automated: candidate load rejection before schema writes, first SQL file rollback, recovery from an uncertain commit, and same-artifact retry that skips the committed prefix. Partial upgrade pauses the old runtime and blocks lifecycle actions until forward recovery. |
| PL-05 Removal, restore and reinstall | Browser: soft uninstall moved Stripe to Removed, Restore returned it disabled, and re-uploading the identical ZIP previewed zero pending changes and reinstalled it disabled. Automated: permanent purge requires a soft uninstall and typed slug, deletes Core installation/configuration/secret/package records, and preserves plugin-owned data, migration history, payment/order history and local package directories. |
| PL-06 Configuration and secret retention | Runtime: same installation ID and byte-identical stored config after removal, restoration, same-package reinstall and API/Worker restart. Mode remained `test`, both synthetic secret fields remained encrypted, and the browser did not expose values. An Admin enum could appear blank and dirty on reopening saved data; database values were intact. |
| PL-07 Migration integrity | Runtime: Stripe SHA-256 `a18623c30be6a8f2d38b93c3c1315ecec82a922814322029f744198b5a2cafff`; `001_payment_requests` SHA-256 `f425f770712c8a047ce64414a12d6609949b30bdcf2e432e27c1538383a1215e`; one successful migration with committed prefix 1. Reinstall did not add a migration success. Automated: mismatch blocks, recovery compares the committed prefix, and retry cannot re-run it. |
| PL-08 Unavailable and failing plugins | Automated: missing/corrupt package status is isolated, failed runtime load does not enable an instance, and a failing event handler does not prevent healthy handlers from running. |
| PL-09 Unfinished payments | Existing contract permits reversible disable and soft removal; new work stops, callbacks are retryable when disabled, and reconciliation skips the disabled provider. Purge rejects CREATING, PENDING, UNKNOWN and REQUIRES_REVIEW. The existing test covered the first two; this batch adds the latter two. Terminal history remains intact after purge. No provider or session-pinned upgrade policy was added. |

Changes are limited to plugin management. The Admin upload maps an invalid or mismatched ZIP to a package-content message while retaining the signature/certificate message for those actual errors. The configuration editor accepts only declared enum options from the selector, so an initialization event cannot replace the saved value with an empty draft. The respective Admin suites exercise these paths. The API purge test was extended without changing its contract or implementation.

Both Admin fixes passed Browser Use on the rebuilt local Admin image `sha256:6b5b55c0a4da8ddba9c9bcaa51bc6e53427af4a7aade52d9a9bb9eddafb43781`, built from the above local baseline with the workspace patch. Opening Stripe from the list showed Disabled, Saved, Environment `test`, a disabled Save button, and two blank inputs that indicated a configured secret. The original invalid fixture showed “The ZIP contents are invalid or do not match the signed package.” Both persisted secret fields were checked for the encrypted storage format without printing their contents. The database had two successful install operations with committed prefix 1, one successful migration row, zero payment rows and zero fixture namespaces.

Deployment follow-up for central review: after restarting both API replicas in the disposable project, its API load balancer returned 502 / “no live upstreams” even with both replicas healthy. Restarting that load balancer restored HTTP 200. No deployment files were changed. This observation applies to the disposable stack and its local proxy configuration.

Verification on the baseline selected API upload preview, signed packages, plugin migrations, removal, recovery HTTP, lifecycle reconciliation, config secrets and failure containment: 8 files and 179 tests passed. The final `pnpm verify:quick` selected API removal and Admin upload, workspace, removal, recovery, recovery actions and database audit, plus the suites required by the repo planner. An earlier widened run had one timeout in the unrelated Admin order list; the same selection passed after the image build finished. The complete runner output is in `verify-retry.log` under the disposable acceptance directory. Executed suites and step table:

```text
Run API tests:
   Start at  15:48:37
 Test Files  7 passed (7)
      Tests  248 passed (248)
Run Admin tests:
   Start at  15:50:42
 Test Files  69 passed (69)
      Tests  757 passed (757)
Run Shop tests:
   Start at  15:51:13
 Test Files  21 passed (21)
      Tests  185 passed (185)

| Step | Result | Duration |
| --- | --- | --- |
| Prisma generate | PASS | 0.02s |
| Type-check selected scope and shared | PASS | 6.16s |
| Lint Shop | PASS | 15.28s |
| Reset test database | PASS | 5.12s |
| Run API tests | PASS | 124.59s |
| Run Admin tests | PASS | 30.65s |
| Run Shop tests | PASS | 7.43s |
```

The original plugin pass left its patch and record unstaged. The [combined integration batch](canonical-self-hosted-acceptance.md#catalog-and-plugin-integration-batch) now includes the completed plugin fixes alongside the completed catalog changes. No CI browser E2E was run locally.

## Approved browser upgrade closure — 2026-12-22

The product owner approved the [exact fixture scope](self-hosted-plugin-upgrade-approval.md). Before submission, all three ZIP SHA-256 values and contents matched that record; each contained only the manifest and entry module. The running API pointed to PostgreSQL `jiffoo_core_test` in `jiffoo-plugin-life-1222`, on the approved container and data volume. The fixture namespace, installation and operation history were absent, all 52 Core migrations matched, and the schema diff was empty. The Admin and API images matched the recorded acceptance image IDs.

| Browser action | Operation ID | Result |
| --- | --- | --- |
| Install 1.0.0 through typed slug confirmation | `dc79eb7d-5af2-4bef-aaae-dbc090a2b7a8` | `SUCCESS`; one empty namespace provisioned, default instance disabled. Saved synthetic visible and secret fields, then enabled the fixture. |
| Upgrade to 1.1.0 from the plugin detail | `d80a19ed-19ab-4eb6-b6d7-7a3d9ae6abaa` | `SUCCESS`; zero database changes in the update. Refresh showed version 1.1.0, Enabled, saved label, and a blank secret input marked configured. |
| Submit 1.3.0 from the plugin detail | `161c7081-cbd9-4e54-ab85-53c7fde3c613` | Expected `FAILED` / `INTERNAL_SERVER_ERROR` at candidate load. Refresh showed an actionable recovery entry with zero changes and the 1.1.0 fixture still enabled. |
| Choose Retry retained package once in the recovery list | `3b44ae10-a65a-40e2-b341-8f55d8f4483e` | Expected `FAILED` / `INTERNAL_SERVER_ERROR`; Admin reported that recovery did not complete. No second retry or modified package was submitted. |

The four operations had committed prefix 0. The two failed operations retained bytes matching the approved 1.3.0 hash; neither published a package, advanced the instance protection generation or left a lease. The sole current blob matched the approved 1.1.0 ZIP. From post-install configuration through both failures, installation ID `346d1b90-36e6-4e6d-9d15-3add96d6c954`, stored configuration SHA-256, schema OID `18677` and namespace ledger ID `2` stayed the same. Final Browser Use showed 1.1.0 enabled, the saved label and the masked configured secret. The schema was empty under its original `postgres` owner and default ACL, with zero additional objects or grants; exactly one successful `__namespace__` attempt, zero fixture SQL migration successes, and unchanged Core migration names, checksums and schema. No payment rows or Stripe plugin data changes were observed.

Recommend sign-off for the complete canonical self-hosted **plugin lifecycle acceptance scope**, combining the browser evidence and earlier automated failure, migration recovery and purge evidence. The deployment 502 remains separate for central allocation. This closure did not rerun the shared integration gate, rebuild images, alter source or deployment files, or operate the shared Git index.

## Runtime/installer ownership package — read-only review, 2026-12-24

Source checkpoint: `f0ed57bf1a1b89123d644debd4bb8375096e9154` on shared
`dev`. A still runs `cc4c91f4a75fc39eddc77bcbdd1f5c1e631b55a9`. This
package is a plan, not a source change, a new runtime acceptance result, or
permission to take over active performance or migration-lease files.

### Ownership and interfaces

Paths are relative to `apps/api/src/` unless noted.

| Owner | Current file and evidence | Boundary to preserve |
| --- | --- | --- |
| Extensions registry | `core/extensions/registry/index.ts`, `service.ts`, `service-graph.ts`; runtime-specific projections in `core/extensions/runtime/runtime-registry.ts`. | Domain reads go through registry projections, not Admin lifecycle. Preserve the cache version plus freshness marker and direct reads on a caller's transaction. Keep service graph activation/dependency locks with the graph and task owners. |
| Runtime reconciliation | `core/extensions/runtime/registry-refresh.ts` and `plugin-runtime.ts`; write side in `core/settings/service.ts` and Admin lifecycle writers. | Durable registry version advances in the publishing transaction. A host reads that version, updates its package resolver generation and reconciles process-local state. One in-flight reconciliation per process; an epoch reset cannot mark an older generation fresh. Package changes during reconciliation and failures remain explicit. Keep the Redis registry-cache bump and local refresh after commit, not inside it. |
| Package bytes and materialization | `core/storage/plugin-package-blob-store.ts`, `current-plugin-package.ts`, `plugin-package-store.ts`, `prewarm-plugin-packages.ts`. | Committed ZIP bytes and stored identity are authoritative; the extracted directory is a cache. Preserve hash/size, manifest, signing root and publisher continuity checks, exact hash selection, temporary staging and atomic publication. Neither Runtime nor Admin should take ownership of the stored blobs or staging workspace. |
| Runtime loading and registration | `core/extensions/runtime/plugin-runtime.ts:662` and `:1496`; implementation currently split across Admin's `plugin-module-loader.ts`, `contract-v1-runtime.ts`, `plugin-compatibility.ts`, and `payment-webhook-wire.ts`. | Existing runtime entrypoints for capability calls, events, tasks and gateway stay public to their callers. Registration internals, handler tables, CommonJS loading and wire encoding are host details. A candidate opens a temporary Fastify instance and closes it without calling the registration result's `publish`; live activation publishes handlers only after registration and readiness. Preserve acquired runtime references, replacement and close/drain behavior. |
| Runtime SQL invocation | Admin's `plugin-database.ts`, `plugin-database-queue.ts`, `plugin-database-sql.ts`; `core/extensions/runtime/plugin-database-test-control.ts`; composition in `server.ts` and `worker-runtime.ts`. | Runtime owns invocation/handler scope, exported `PluginDatabase` capability, pool/queue and transaction lifetime. Keep one process-local owner of the pool and invocation scopes. Preserve provisioned namespace lookup, transaction-local search path and limits, task fencing, abort propagation, and graceful close/abandon behavior. The supported SDK API does not expose the pool or namespace provisioning. |
| Admin installation and lifecycle | `core/admin/extension-installer/routes.ts`, `plugin-upload.ts`, `plugin-fs-installer.ts`, `builtin-sync.ts`; `core/admin/plugin-management/service.ts` and `lifecycle-hooks.ts`. | Admin owns the authenticated upload/confirmation/action surface and lifecycle write orchestration. Install/upgrade can consult runtime candidate checks and warm an installation; that caller direction is legitimate. `planInstanceUpdate` separates prepare, commit and after-commit work: keep plugin execution/provider replacement outside the caller's transaction, and recheck the graph at commit. Built-in setup remains host startup composition. |
| Namespace, migration and recovery | Admin's `plugin-migration-operation.ts`, `plugin-migration-executor.ts`, `plugin-recovery.ts`, `repair-bootstrap.ts`; `core/extensions/runtime/plugin-migration-gate.ts`, `core/storage/plugin-operation-lease.ts`, `completed-plugin-markers.ts`. | Keep schema planning, publisher binding, retained archive and durable migration history distinct from runtime SQL invocation. Fenced publication commits the package pointer/blob, subscriptions, operation publication proof and registry generation together. Each SQL migration commit binds the exact file digest, success ledger and committed prefix; ambiguous commit is reconciled against durable evidence before continuing, never blindly replayed. |

### Concrete reverse implementation dependencies

- `plugin-runtime.ts:35–43,65` imports five implementation files from the
  installer. The loader imports `assertNoLegacyPluginMigrations` from
  registration and an error type from runtime. Registration imports runtime
  gateway deadlines, error and service-registration implementations, plus
  the Admin-path config crypto re-export; the actual config owner is
  `core/extensions/shared/config-crypto.ts`. These dependencies are not needed
  to authorize an installation or mutate its state.
- The return direction is observable, not inferred from folder names:
  `plugin-fs-installer.ts:318,456,601` and
  `plugin-migration-operation.ts:135` dynamically call the runtime for candidate
  validation or post-commit reconciliation. `plugin-management/service.ts:208,532`
  also does so. Preserve those lifecycle calls; remove the reverse ownership
  of the runtime implementations. The migration operation and filesystem
  installer also coordinate via dynamic install invocation and transactional
  `publishPluginMigrationOperation`; leave that publication handshake intact
  during the first extraction.
- There is a distinct audit-accounting gap: `plugin-marker-reclaim.ts:43–46`
  writes leases, core process state and admin audit in a single operator
  transaction. Its schema interpolation defaults to `public` but a guarded
  test can substitute a fixture schema. The write scanner treats the
  interpolated qualifier as a non-public identifier, so its reviewed
  exception list does not account for these production writes. This is a
  static coverage gap, not evidence that normal routes bypass authorization.
  The operator path already requires a complete-stop proof, exclusive process
  registration lock, database-session checks and an idempotent audit token.
  Add an explicitly bounded, tested ownership entry or route it through
  transaction-scoped owner APIs in a separately assigned package.
- The namespace-only straight SQL audit insert at
  `plugin-migration-executor.ts:193` is already an explicit exception. The
  proof reader at `:220` requires both provisioning and the audit row.
  Replace it only if the audit outlet accepts that same PG transaction,
  retains failure behavior, and provides the identical durable proof.
  The existing inventory stock-field exception is unrelated and stays owned
  by Inventory.

For authorization, retain gateway principal and scope admission, instance
and generation/hash validation, host capability adapters, declared service
and task permission, signed repair proof/idempotency, and failure redaction.
For leases, retain the Order-independent plugin invocation marker until the
actual handler settles, including outward timeout; finished marker cleanup
uses the original owner boot nonce and token. Keep the migration gate's
shared/exclusive lock relationship and each publishing transaction's fencing.
The task Worker and capability discovery are separate ownership areas;
re-confirm their file baseline before changing any shared import.

### Minimal implementation sequence and verification

1. **Transport and compatibility only.** Assign the byte-preserving
   `payment-webhook-wire.ts` codec to Runtime and move
   `plugin-compatibility.ts` to the shared extension package policy. Migrate
   the actual callers in `plugin-runtime.ts`, `contract-v1-runtime.ts`,
   `plugin-fs-installer.ts`, `plugin-upload.ts`, `marketplace-install.ts`,
   `plugin-migration-operation.ts` and `routes.ts`. Keep the error-class
   identity, status, validation order, wire byte limit and signed body
   unchanged. Gate: `payment-webhook-http.test.ts`,
   `plugin-compatibility.test.ts` (core and integration), and manifest/plugin
   installation contract checks. This cuts low-risk imports, not the whole
   runtime/installer cycle.
2. **Admission and registration.** Move the legacy-entry shape check out of
   registration into the runtime entry-loader boundary, so loading does not
   need to initialize handlers or DB scope. Move the loader and contract
   registration owners thereafter; keep Runtime's temporary candidate app
   distinct from its live publish callback. Migrate
   `plugin-management/lifecycle-hooks.ts` and the migration operation's
   loader calls without changing their stage ordering. Use shared config
   crypto directly when moving registration. Check
   `plugin-module-loader.test.ts`, `contract-v1-runtime.test.ts`,
   `plugin-runtime-deadline.test.ts`, `event-delivery.test.ts`,
   `plugin-lifecycle-reconciliation.test.ts`, `immutable-plugin-packages.test.ts`,
   `multi-instance-state.test.ts`, and typed Tax/Checkout quality. Preserve
   CLI/legacy error mappings; do not broaden CommonJS support or conflate
   candidate and live handler publication.
3. **Runtime database component, after performance handoff.** Move
   `plugin-database.ts` and `plugin-database-sql.ts` with the invocation
   component; examine `plugin-database-queue.ts` separately because the
   migration operation uses the queue class too. Preserve separate queue
   instances and admission budgets if the class gains a neutral owner.
   Rewire the API and Worker close/abandon imports and all direct test-helper
   consumers in the same batch. Do not move the executor, namespace ledger,
   recovery sweep, marker cleanup or task scheduling just to lower an SCC.
   Gate: `plugin-database.test.ts`, `plugin-database-http.test.ts`,
   `plugin-migrations.test.ts`, `plugin-recovery.test.ts`,
   `plugin-recovery-shutdown.test.ts`, `api-shutdown-hard-deadline.test.ts`,
   `plugin-repair-bootstrap.test.ts`, plugin task/service grant and action
   authorization suites. Assert lost claim, stale generation/hash, and
   unknown commit outcomes continue to fail closed.
4. **Ratchet and evidence.** Before each move, list all imports, dynamic
   imports, mocks, barrel exports and exact path-based state audit entries.
   Update the module edge/cycle and module-state fixtures only after the new
   owner is proven; add an exact reverse-import negative fixture for each
   closed crossing. Run the normal scoped gate with planner additions, and
   record A runtime/browser evidence for any lifecycle behavior changed.
   Reclassify retained collaboration and operator exceptions explicitly.

Benefit: runtime no longer needs Admin implementation modules to load,
register or invoke plugins; the install/control plane still calls the
runtime through intentional lifecycle entrypoints. Main risks are split
singleton state or error identities, altered CommonJS resolution/cache
behavior, publishing candidate handlers, mixing migration and invocation
transactions, and changing retry/fence timing. A successful import count
reduction is insufficient without those behavioral gates.

## Runtime/installer ownership Phase I — 2026-12-24

This package implements the transport, compatibility, entry loading and
registration ownership steps above on shared `dev`. Runtime owns
`core/extensions/runtime/payment-webhook-wire.ts`,
`plugin-module-loader.ts` and `contract-v1-runtime.ts`. Extensions owns
compatibility policy in `core/extensions/shared/plugin-compatibility.ts`.
The former Installer entrypoints were removed; current callers use the new
owners, including Installer preflight and post-publication refresh.
The private update verifier resolves compatibility from the built Extensions
policy, and the SDK type snapshot reads the required methods from Runtime.
Both references move with their owners; the wire and published SDK contracts
remain unchanged.

The only retained Runtime-to-Installer entry is
`core/admin/extension-installer/plugin-database.ts`, from
`plugin-runtime.ts` (invocation, handler and error identity) and
`contract-v1-runtime.ts` (database capability and handler scope).
The boundary fixture rejects the former transport, loader, compatibility and
registration dependency direction, and rejects another consumer of the
database exception. The queue, pool, SQL scope, close/drain, leases, migration
executor and audit persistence are outside Phase I.

Registration still stages handler and service state and only live
publication installs it. The loader checks the CommonJS entry and its
default export for the existing migration guard, without importing
registration. The wire codec, compatibility behavior, and durable registry
refresh retain their contracts. The module audit records the newly explicit
Runtime dependency on the Plugin Storage and host capability APIs;
that legitimate ownership edge is not suppressed to improve cycle counts.

The immutable certification, deployment, health, and browser verdicts are
kept under `%LOCALAPPDATA%/JiffooLocalUse/inspection/backend-runtime-ownership-ixszVb`.
The source baseline includes the already committed Worker change
`f0ed57bf1a1b89123d644debd4bb8375096e9154`; Phase I does not edit or
make a performance claim about it. The Worker task suite covers the
inherited source delta before deploying it with the same committed tree.

Phase II needs a coordinated database ownership handoff before moving the
shared invocation component. Certify one pool and scope owner, identical
lease fences and commit/abort/drain behavior, existing migration uncertainty
and package integrity handling, and a negative fixture with no Runtime
imports from Installer. Namespace-only and complete-stop audit ownership
remain separately listed debt; neither is considered closed by moving code.

## Runtime/Installer ownership Phase II

Runtime owns the invocation pool, invocation and handler scopes, SQL admission,
and pool drain or abandonment. API and Worker composition use that same owner.
Installer owns the migration operation and its separate queue instance; the two
queues reuse the Extensions queue class and do not share admission state.
Installer still calls Runtime to validate a candidate and refresh the live
generation. Runtime has no Installer import allowance.

The namespace-only executor writes through the Audit owner using the existing
fenced PostgreSQL transaction. The complete-stop operator passes its existing
transaction to Storage for lease deletion, the process registry for death
confirmation, and Audit for the receipt. Schema qualifiers in these statements
are escaped and computed qualifiers are checked as potential Core writes.
None of these outlets creates a transaction or connection for the caller.
The standalone operator can load them without starting application services.
The namespace reconciliation proof still requires both provisioning and its
operation-specific audit row.

Verification covers both rollback after the audit insert and the corresponding
successful action. The boundary checks reject the two former reverse import
sites, detect a second plugin pool, and check ownership of the three
complete-stop writes even with a computed schema qualifier.

The integration baseline is the accepted P1 commit
`3092810731f6337d4f3faf785f24a22c6093e121`. The immutable Phase II tree
`f5f002822d9146ff0a55547936c56eaff4d7eb1c` passed the normal locked API gate:
18 files and 292 API tests, plus 10 script tests. The namespace and
complete-stop rollback tests fail after the audit insert, verify no partial
write remains, and are paired with successful operation coverage. The 52 Core
migration names, exact bytes and statuses matched, with no Prisma schema drift.

Environment B runs `99cae9547fdaa57643f68d61533694ee89604718` on its six application
containers. The backend image is
`sha256:066b0c4dd248153ab7efd3b0ea396e64d25ae217502dd5e223de72c7ac22685b`;
the Admin image is
`sha256:f82119693af9055a79dbacd799e5a2dc36a899aef1d4f7c9aae25ff0bdcb1203`;
the Shop image is
`sha256:9c8a936ec2f88e5bb67505ee323f770ce2f0b6a82ca86fcf16b5be8fb4fc1269`.
All six run Node 24.24.0. The Linux build used the same pinned recipe and lockfile,
with the Prisma engines supplied through an isolated build cache after matching
their uncompressed SHA-256 values against Prisma's published checksums.

The app-only replay retained PostgreSQL system identifier
`7722711847510110249`, all three volumes, the Core schema and migration ledger,
Golden v1, and `performance-worker-qa@1.2.0` with namespace OID `18657`.
Both Worker replicas have fresh heartbeats. After a configuration-tested Edge
reload cleared a stale Admin upstream address, the certificate-verified public
routes served, and an authenticated read-only plugin database audit completed
with zero blocking findings and zero warnings across six plugins. The in-app
browser did not trust B's certificate (`ERR_CERT_AUTHORITY_INVALID`), so the
browser interaction remains unaccepted.

The protected B evidence directory contains
`phase-ii-99cae9547fda-verify-summary.txt` and
`20261226-081408-416023-phase-ii-runtime.json`.
The performance guard stopped the initial attempts on shared Docker build
activity. The interrupted 12.094-second mixed window drained all 72 acknowledged
QA tasks without a duplicate or missing attempt; it does not qualify as the
accepted workload envelope. See `20261226-081639-805572-sustained-mixed-b.json`.

### Environment B runtime acceptance follow-up

The B Edge serves the existing public `site/edge.crt` certificate on port
`18448`. The served fingerprint for both Admin and Shop is
`a9f4b1e05a72d7c446ef325026e905e0a77e44299e7ea9b1e0554470fdb6c61b`.
The self-signed chain verifies with that certificate as the explicit trust
anchor, its signature and server purpose validate, and its SAN lists both
performance hostnames. It is valid from 2026-12-24 03:40:54 UTC to
2027-12-24 03:40:54 UTC. The exact certificate is absent from both Windows
trusted-root stores. The existing in-app tab rendered the B Admin login form
without an interstitial; no trust setting was changed. Authenticated browser
acceptance requires a normal sign-in to that session.

The Admin Edge issue is in `deploy/compose/edge.conf.template`: both the
Admin page location and the plugin page BFF location proxy to the static
`http://admin:3002` name. After Phase II replay, the running Edge still used
`172.30.71.134` while Docker DNS returned the new healthy Admin at
`172.30.71.133`, producing HTTP 502. The public health endpoint targets the
API load balancer, so a green readiness response did not prove the Admin
route was reachable. Confirm the failing upstream and the current Admin
IP first. In B only, run
`docker exec jiffoo-performance-edge-1 nginx -c /tmp/nginx/nginx.conf -t`;
only after it passes, run the same command with `-s reload` instead of
`-t`. Recheck Admin's login route and the plugin management flow over
certificate-verified HTTPS. This recovered Admin without replacing Edge or
changing its configuration, network, data services or volumes.

For a separate deployment reliability change, propose one named, dynamically
resolved Admin upstream, following the existing storefront upstream pattern
and preserving both Admin locations, URI handling, Host and BFF behavior.
Add a replay postcheck against a real Admin route. Prove the fix by recreating
Admin at a different private IP with Edge unchanged: verify Admin login and
the plugin-page BFF recover without an Edge reload, and carry forward the
Shop, readiness, exact-origin and persistence checks. No proxy code or
configuration changes are part of this acceptance.

The first completed follow-up run
(`20261226-093126-464057-sustained-mixed-b.json`, batch
`phaseii-20261226-d`) met all four 75-second windows at 12/3/1 foreground
requests per second and six QA tasks per second in the two mixed windows.
All 4,800 foreground requests returned HTTP 200, all 900 tasks succeeded
exactly once, and there was no unsent arrival, backlog after drain, or
host guard stop. Mixed-window Worker discovery P95 was 164–186 ms (baseline
195–196 ms), claim-to-finish P95 was 167–178 ms (143–161 ms), and the
observed drain including the last poll was 1.39–1.44 seconds
(3.31–4.72 seconds).

One foreground-only quote window had a 351 ms P99 against a
129–146 ms baseline; the other foreground-only quote window was 170 ms.
The reverse-order repeat (`20261226-093848-592978-sustained-mixed-b.json`,
batch `phaseii-20261226-e`) completed all four matching windows with the
same correct throughput, drain and host guard result. The foreground-only
quote P99 was 113/173 ms; the 351 ms spike did not recur. Across all four
mixed windows, however, quote P95 was 106–147 ms versus 92–105 ms at
baseline, and Worker claim-to-finish P95 was 167–230 ms versus 143–161 ms.
The repeat's mixed-window Worker discovery P95 was 203/228 ms; its final
mixed window also had a 511 ms discovery P99 and 2.23-second enqueue P99.
All 1,800 tasks across the two completed runs succeeded exactly once and
no work remained due. Throughput and correctness are accepted for this
envelope; the reproducible latency shift prevents a clean latency verdict.
The comparison is between deployed images and does not attribute the
change to the refactor. Retain B on the certified revision. If further
performance qualification is requested, use only a like-for-like control
on the same P1 baseline and the existing envelope; do not tune scheduling
or reopen the broader investigation.

Post-run evidence `20261226-093231-983159-phase-ii-runtime-follow-up.json`
confirms the same source and image IDs, eleven healthy services, fresh
heartbeats from both Workers, the existing database and three volumes, all
52 migration entries, unchanged Core schema and Golden v1, unchanged QA
package and namespace, and no non-terminal queue entries. Admin login,
Shop and the readiness endpoint each returned HTTP 200 with verified TLS.
The same persistence and drain checks passed after the repeat.

Closure remains pending authenticated browser verification of the existing
QA plugin and a disposition of the measured latency shift. The accepted
Phase II source and certification remain closed to changes in this follow-up.
