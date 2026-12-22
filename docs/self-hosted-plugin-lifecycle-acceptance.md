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
