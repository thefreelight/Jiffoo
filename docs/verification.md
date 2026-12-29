# Verification

How a run is certified, what the browser runner does, what the visual runner compares, and how to
clean up after either. The rules are in `AGENTS.md`; this file holds the steps and the subjects.

## The commands

| Command | What it is | When |
| --- | --- | --- |
| `pnpm verify:quick` | the Prisma client, the type check, the lint, the database reset, the changed API tests and the shop suite | the default local check |
| `pnpm verify:quick --scope=admin --diagnostic` | exactly the admin suite, marked as a diagnostic run | localising a failure, in seconds |
| `pnpm verify:quick --test-files=<files>` | those files, plus the suites the planner adds for the change | a narrow local check |
| `pnpm verify:quick --diagnostic --impact` | changed test files and registered order behavior suites, based on changes since HEAD | developer feedback for inputs covered by the impact selector |
| `pnpm verify:quick --scope=shared` | the Shared versioning suites and the Shared type check | local package verification without PostgreSQL or Redis |
| `pnpm verify:quick --shards=4` | the local quick API catalogue in four isolated databases, plus the local Admin and Shop suites | the certifying gate of a widened batch |
| `pnpm verify` | the serial API, Admin, local Shop and script suites, and then standard browser E2E | authorised full local verification in the integration worktree |
| `pnpm verify:e2e` | the whole browser E2E | optional, investigating a CI failure |
| `pnpm verify:e2e --area=<substring>` | the fixture chain of that area plus the area | investigating one E2E case |
| `pnpm --filter api export:openapi` | regenerate the OpenAPI document | after a route or schema change |
| `prisma migrate diff --from-url $DATABASE_URL_TEST --to-schema-datamodel prisma/schema --script` | the SQL of a new migration | after a schema change |

Explicit integration API files in `--diagnostic` mode run serially in the listed order. Use
this to replay predecessors while investigating fixture isolation. The audited database-free
files run separately, with up to two workers and without database or Redis connection URLs.
Their four API quality suites run once in that stage. Other explicit API selections retain
SDK build and OpenAPI export unless every integration file is audited to use neither. API
type checking still generates Prisma Client when necessary. Scoped database reset reuses that
client; the migration replay, drift check and integration cleanup are unchanged.
When a scoped quick check selects both Admin and Shop, their existing lint scripts run in
parallel. Single-app lint, API integration sequencing, and CI steps keep their own plans.

The local full command excludes the Shop availability browser wrapper. The quick catalogue also
excludes five API wrappers for delivery tooling. The CI quality job includes Shop availability; the
four API jobs reconcile their executed files against a common API inventory. A CI result also
requires Compose, release verification, backup, and both update jobs. Application suite success
does not establish those operational checks, and the standard browser run does not include the
visual or opt-in reload stress profiles. The configured API coverage thresholds apply only when
coverage collection is enabled; the normal local and CI verification runs do not enable it.

### Inspect the plan and follow a run

Add `--plan` to the same command you intend to run. It prints JSON without starting a suite,
validating live services, taking a resource lock, creating a fixture or overwriting a summary.
The plan shows the explicitly requested files, appended suites and reasons, the effective test
selectors and stages, and the expected PostgreSQL and Redis targets without credentials. For a
wide unpinned API selection, the preview shows that shard use is conditional on Docker; it does
not probe Docker. Diagnostic previews list the certification candidates separately from files that
will actually run. Omit `--plan` to execute; the initial log states the mode, resources and stages.

```powershell
# Developer feedback: audited script tests without PostgreSQL or Redis.
pnpm verify:quick --diagnostic '--test-files=scripts/verify-selection.test.mjs,scripts/verify-ci.test.mjs'

# Developer feedback: API assertions without PostgreSQL or Redis.
pnpm verify:quick --diagnostic '--test-files=apps/api/tests/core/tax-request.test.ts,apps/api/tests/core/advanced-promotion-allocation.test.ts'

# Developer feedback from the current diff. Inspect before running.
pnpm verify:quick --diagnostic --impact --plan
pnpm verify:quick --diagnostic --impact

# Developer feedback: one targeted API file (requires the dedicated API test resources).
pnpm verify:quick --plan --diagnostic --scope=api '--test-files=apps/api/tests/routes/phase4-identity.test.ts'
pnpm verify:quick --diagnostic --scope=api '--test-files=apps/api/tests/routes/phase4-identity.test.ts'

# Module acceptance: inspect the regular planner before running the changed module and consumers.
$moduleSuites = 'apps/api/tests/routes/advanced-order-runtime.test.ts,apps/admin/tests/advanced-order-consumers.test.tsx,apps/shop/tests/order-payment-resume.test.ts'
pnpm verify:quick --plan '--scope=api,admin,shop' "--test-files=$moduleSuites"
pnpm verify:quick '--scope=api,admin,shop' "--test-files=$moduleSuites"
```

Aim for 1–5 minutes for developer feedback and 5–15 minutes for a module acceptance run. Inspect
the plan when inputs are shared or include slow integration fixtures. Use impact diagnostics
for changed tests and the reviewed order behavior map. Unknown inputs or deleted tests stop
automatic selection; use an explicit relevant diagnostic or the regular gate. The plan still
shows import-reachable certification candidates separately. For example, the advanced-order
contract reaches hundreds of files through shared barrels; the 28 behavior seeds cover the
order paths for feedback, while the regular gate retains transitive and cross-scope coverage.
Developer diagnostics and isolated consumer runs are evidence only for their selected inputs.
Module acceptance retains every planner addition, even across the requested application scopes.
Release certification still uses the complete `.github/workflows/ci.yml` gate: API shard
reconciliation, quality, browser E2E, Compose, release verification, backup and both update jobs.
It requires separate authorization for CI and cannot be inferred from local staged results.

Phase 2 Windows samples, timed from `pnpm` invocation through cleanup and exit against
`d12349570896e371b25dda3f2d6181c8856ecf12`:

| Selection | Before | After | Distinct assertions |
| --- | ---: | ---: | ---: |
| Six requested pure API files plus the mandatory API quality checks | 64.61 s | 54.20 s | 97 across seven files |
| Phase 4 identity integration plus the mandatory API quality checks | 67.53 s | 50.64 s | 24 across five files |

The pure sample no longer initializes a database, runs database hooks, or checks drift; the
baseline reset and diff stages took 7.51 s. For the identity sample, reset and diff went from
7.26 s to 5.74 s. Its standalone SDK build and OpenAPI export previously took 15.72 s.
Local type check caching and worker startup varied during these runs; treat the wall times as
samples. The database-free stage passed the same 97 assertions in 15.48 s at one worker and
10.74 s at two workers on this machine. Shared database fixtures still run in one worker.
Tests that validate real process, lock, recovery or timeout behavior keep those fixtures.

Script results and Vitest file progress stream before the child exits. The latter reports file
starts and terminal results, elapsed wall-clock time, completed and remaining files, test counts
and the slowest observed files. It emits no fake progress while a file is quiet and never treats
silence as a timeout. The regular Vitest and CI JSON reporters still determine the verdict. A
failed step leaves later stages marked `NOT_RUN`; `verify-summary.txt` records the final gate exit
code. Local shard and browser orchestrators retain their existing reporting and cleanup paths;
the serial runner does not claim live per-file counts for those orchestrators.

## Advanced order frontend acceptance

Use the same source snapshot for the Admin build and both Shop production builds. Build Shop
once with `JIFFOO_STOREFRONT_BRAND=default` and again with `JIFFOO_STOREFRONT_BRAND=bokmoo`.
Finish the Default HTTP checks before replacing its build output with Bokmoo. Point any synthetic
preview at the isolated loopback fixture. A successful build or fixture render proves that the
consumer runs; joint acceptance requires the authorized Core integration fixture.

Use these groups in the existing verification runner. Include each file once; keep the
planner's required additions for the central certifying run.

| Surface | Focused files |
| --- | --- |
| Admin | `advanced-order-consumers`, `order-detail`, `order-detail-navigation`, `order-bulk-print`, `orders-query`, `orders-list`, `payment-review`, `phase4-refund-api`, `phase4-refund-projection` under `apps/admin/tests/` |
| Shop order and payment | `s4-checkout`, `s4-pages`, `s4-payment-refresh`, `order-payment-resume`, `checkout-contract`, `phase4-api-transport`, `phase4-transaction-views`, `frontend-auth-rejection`, `payment-csp`, `payment-return-http` under `apps/shop/tests/` |
| Shop composition and extension boundaries | `brand-route-isolation`, `bokmoo-composition`, `bokmoo-page-presentation`, `storefront-brand`, `theme-render`, `theme-pages`, `plugin-pages`, `plugin-page-refresh`, `storefront-code`, `storefront-code-loader`, `storefront-ux-remediation` under `apps/shop/tests/` |
| Core contract seed for joint certification | `apps/api/tests/routes/advanced-order-runtime.test.ts`, `apps/api/tests/core/advanced-promotion-allocation.test.ts`, `apps/api/tests/core/checkout-provider-selection.test.ts`, plus applicable planner additions |
| CI browser | Existing projects `08`, `16–19`, `21–24`, `28`, `36`, and `38–40`, with their dependency chain run once; the Shop availability HTTP wrapper stays CI-only |

Use the existing Phase 4 purchase fixtures and Advanced Order fixture cases, with the authorized
integration runner's test payment and fulfillment providers. Start each write scenario with its
own fixture order. Record whether a case used a synthetic response, a real Core test request, or
an actual browser interaction. The production-build HTTP tests do not exercise focus, keyboard
interaction or a provider redirect in a browser.

In the isolated joint browser session:

1. Combine unit, shipment, refund and promotion filters with search and dates. Verify the match
   total, the order-status tab counts within the other filters, keyboard navigation, and the
   same sorted population in detail neighbors, export and print. After selecting all matches,
   exclude a row and verify that both output actions omit it. For each dimension count, compare
   distinct matching orders with Core under the current non-tab filters; one order can count
   under multiple child statuses. Verify that changing a dimension resets pagination, while
   moving to the next page or back from a detail preserves the filter. Unavailable counts
   should be absent, and an explicit zero should be rendered.
2. Use a mixed physical and digital fixture. Create two independent packages; dispatch one,
   mark it delivered, and cancel the other while pending. Check the refreshed package and
   fulfillment projections independently. Expand one unit's execution history and compare its
   ordered observations with Core. Repeat the ambiguous-response path with a fixture.
3. Submit a partial allocation on the accepted capture, using shipping and shipping tax only
   when Core returns refundable balances. Leave the order and return to recover the original
   request. After a hard reload, recover by the request ID in Core's refund list. If the original
   response was lost before Core returned an ID, the current Admin session can replay the
   original command and idempotency key. Complete the first partial refund, then request the
   full remaining amount from Core and verify that the capture's balance becomes zero. On a
   separate order with confirmed shipping balances, refund only shipping or shipping tax;
   verify that merchandise balances and fulfillment units are unchanged.
4. In both Shop builds, check that mixed-unit status and payment deadline agree with Core.
   For an advanced order with an unknown attempt, use session recovery and verify that refusal
   stays on the order without starting a different payment. Exercise ownership with a second
   account and with both valid and invalid guest ownership. The guest HTTP fixture checks that
   provider diagnostics and internal payment identities do not reach the rendered document.
   Repeat on the same mixed-SKU order with the same owner and locale in each build; compare
   payment state, deadlines, unit statuses, package membership and refund amounts.
5. In Admin, compare order, order-line and fulfillment-unit promotion scopes with Core's
   selected units and allocated amounts. Check that the customer projection shows the unit
   discount without exposing the merchant's campaign provenance.
6. With the test provider, keep an original session still chargeable and simulate a lost
   response. Confirm that repeated clicks do not submit another creation request, that the
   order view explains Core's refusal, and that recovery opens only the original action
   when Core returns it. For expiration, use the integration fixture clock, refresh the
   order and verify that Core refuses resumption, with no new attempt or redirect. Test in
   both an account and a guest-owned session. Once Core advertises order-scoped channels
   and switching eligibility, use an order with two authorized channels: first prove that
   switching is rejected while a prior attempt might charge, then close that attempt and
   prove that switching creates exactly one new attempt for the selected channel. Verify
   the refusal reason and repeat with a stale selection and a guest credential.
7. Verify that payment, fulfillment and refunds operate with no commission extension.
   The current commission status is an ownership indication only. When an authoritative
   read projection is available, compare the displayed amounts, currency and settlement
   state with the extension's facts and exercise the disabled-extension case.

| Frontend control | Existing enforcement and reproduction |
| --- | --- |
| Reuse and client boundaries | Both brands consume the same order projection and payment flow; the brand entry points choose presentation at build time. Keep order-session decisions in the Shop consumer and Core, and render Admin-only projections from the documented Admin endpoints. The consumer tests and independent production builds catch contract and bundle import regressions. |
| Rendering, request count and navigation | Admin `orders-list`, `orders-query`, `order-detail-navigation` and `order-bulk-print` cover single-viewport rendering, deferred rows, debounce, pagination, saved filters and request parity. Use the ledger's paired performance procedure for runtime measurements; render tests do not certify latency. |
| Keyboard, accessibility and view states | The list and Shop interaction tests exercise keyboard navigation, focus return, empty and error states. Browser projects `17` and `38` exercise responsive interaction; the joint scenario still checks live controls, focus and retry. |
| Authorization and recovery | The Shop HTTP and consumer tests exercise guest ownership, locale routing, no-store responses, sanitized errors and provider-data exclusion. The Admin consumer tests cover durable refund and fulfillment history, unavailable controls and ambiguous results. Core integration still owns access enforcement and payment attempt counts. |
| V2 themes and extension surfaces | Retain the existing theme, Plugin Pages, Storefront Custom Code, payment CSP and brand tests and corresponding CI projects. Visual captures and paired performance runs are opt-in baselines; they do not run as part of the ordinary frontend diagnostic. |

Keep the existing orders list checks for one active viewport layout, debounced input and
deferred rows. They protect the rendering paths behind the bounded measurements in the
coordination ledger; they do not set an elapsed-time threshold. The visual baseline, theme,
Plugin Page and Storefront Custom Code checks below remain the reusable checks for those surfaces.

## Advanced order backend and joint certification

**Approved Phase 5 policy (Option B).** Local development uses impact-based verification.
An approved local candidate commit can reuse applicable passing evidence and does not require
another full-suite run. Record the input scope and dependency changes, and rerun an affected check
when the earlier evidence no longer applies. Treat staged API diagnostics, independent application
and script suites, and builds as separate evidence. They do not establish full joint certification.
Full regression remains a certification and release gate. This local acceptance leaves remote CI,
browser E2E and full joint certification pending on the exact candidate, with separate push
authorization. It grants no deployment or release authority.

Freeze the API, shared, SDK, Admin and Shop inputs together and record the exact HEAD and diff.
Before any reset, use the repository's two port locks and prove the dedicated PostgreSQL identity,
the complete migration ledger and the read-only Prisma diff. Verify Redis database 15 is idle.
Stop at any discrepancy. The Phase 5G local target is the existing `jiffoo_core_test` system
`7721988844829777961`; the normal runner must use the pinned system setting. Do not run `--shards`
on this resource: the local shard runner provisions separate PostgreSQL and Redis containers.

For a separately authorized local certification window, use the non-diagnostic planner once, with these existing fixtures as
explicit seeds. Configure `DATABASE_URL_TEST`, `REDIS_URL`, and `VERIFY_POSTGRES_SYSTEM_ID` for the
dedicated target before invoking it. Run the namespace suites only when their transient schemas
are authorized for this same window.

```powershell
$orderSuites = node --input-type=module -e "import {orderRuntimeRegressionSuites as s} from './scripts/verify-selection.mjs'; console.log(s.join(','))"
$namespaceSuites = 'apps/api/tests/routes/plugin-migrations.test.ts,apps/api/tests/core/plugin-recovery.test.ts,apps/api/tests/core/plugin-recovery-shutdown.test.ts,apps/api/tests/core/plugin-database.test.ts,apps/api/tests/core/plugin-database-audit.test.ts,apps/api/tests/routes/plugin-database-http.test.ts'
$sharedSuites = node -e "const p='packages/shared/src/versioning/__tests__/'; console.log(require('node:fs').readdirSync(p).filter(f=>f.endsWith('.test.ts')).map(f=>p+f).join(','))"
$storefrontSuites = 'apps/shop/tests/brand-route-isolation.test.tsx,apps/shop/tests/bokmoo-page-presentation.test.tsx,apps/shop/tests/storefront-brand.test.tsx,apps/shop/tests/checkout-contract.test.ts,apps/shop/tests/s4-payment-refresh.test.ts'
$jointSuites = "$orderSuites,$namespaceSuites,$sharedSuites,$storefrontSuites,scripts/verify-selection.test.mjs,apps/api/tests/core/module-boundary-audit.test.ts,apps/api/tests/core/schema-constraints.test.ts,apps/api/tests/routes/install-concurrency.test.ts,apps/api/tests/routes/plugin-action-policy-integration.test.ts"
pnpm verify:quick '--scope=api,admin,shop,shared' "--test-files=$jointSuites"
```

Obtain the central freeze confirmation before starting that command. Run it with
`JIFFOO_STOREFRONT_BRAND=default`, finish its HTTP tests, then use
`JIFFOO_STOREFRONT_BRAND=bokmoo` with `pnpm --filter shop build`. The quick gate checks
Admin and API source; capture the production build result with `pnpm --filter admin build`
and `pnpm --filter api build` on the same input snapshot. Before and after the
serial gate, use both resource locks to verify the pinned PostgreSQL identity, all 54 raw
migration checksums, the source/live/generated schema comparison, and the plugin namespace
inventory. Record cleanup separately from the test verdict. Browser E2E remains a CI job;
do not run a release, Compose or upgrade harness if it must allocate another environment.

Keep the planner's additions and the frontend matrix above. Repeat the storefront build for each
brand on the frozen snapshot as described there. CI on the authorized integration commit runs the
complete four-part API catalogue (`node scripts/verify-ci.mjs api 1/4` through `4/4`), `quality`,
and `e2e`, plus the Compose, release verification, backup, and both update jobs in `ci.yml`.
Installation, upgrade, rollback and restore evidence belongs to that exact artifact. A source or
database result is not a publication receipt.

Historical order fixtures restore rows that predate unit evidence through the numbered-order
test helper. Only the fixture insert runs in a guarded test transaction; the migration guards
remain active during runtime operations. Expiration races use the shared commerce test clock
against the original frozen deadline.

| Control | Classification and evidence |
| --- | --- |
| Core and extension boundaries, API standards, shared contracts and SDK | Permanently enforced by the API static check, contract catalogue, shared consumer selection and CI quality. OpenAPI is exported from the registered routes. |
| Migration identity, drift and generated Prisma Client | Permanently enforced by the pinned verification flow and CI replay. The pre-reset identity, ledger and schema comparison also provides a manually reproducible read-only check. |
| Unit, integration, idempotency, concurrency, and event delivery | Permanently enforced by the CI catalogue. The quick planner adds the Phase 4 and advanced order runtime invariants when their owning sources change. |
| Authorization, plugin lifecycle, namespace recovery and cleanup | Permanently enforced by CI. Locally, HTTP authorization and recovery-list fixtures do not require plugin schemas. Migration and process recovery fixtures, and package-backed `payment-convergence` and `event-delivery`, require the approved namespace window even when the test ZIP includes no SQL. |
| Frozen dependency resolution, build and artifact identity | Permanently enforced by CI and release verification. Keep the source ref and artifact identities in the acceptance ledger. |
| Installation, upgrade, rollback, backup and restore | Automated by the existing Compose, backup and update jobs. Host-specific installation and operational cutover still require their recorded operator acceptance. |
| Short performance checks, Worker recovery and observations | Manually reproducible with `scripts/perf/`, `scripts/performance/`, and the acceptance register. No new automated latency threshold is claimed for Phase 5G. |
| Pre-unit direct-insert benchmark seeds | Not applicable to migration 54 as written. The older seeds do not provide a purchase snapshot or fulfillment units; use the canonical fixture path for current commerce measurements. |
| Acceptance registers and joint business walkthrough | Documented and manually reproducible. CI browser coverage and the isolated joint walkthrough remain separate evidence. An actual settlement projection requires a declared commission provider. |

## Cleaning up a leftover local process

A lane never terminates processes, containers or databases that belong to another lane or to
shared PostgreSQL/Redis.

Before a local E2E run, list node processes with their command lines and check listeners on ports
3001, 3002, 3003, 3004 and 3010. A port match alone does not establish process ownership.

Codex's own runtime processes (`cua_node`, its `server.mjs`, and any process whose command line
is under the Codex installation) are **not** leftovers: ignore them, never stop them because of
them, and never kill them.

A real leftover of this worktree may be ended only after recording the whole tree's PID, parent
PID, executable path, full command line and start time **outside the repository**, and verifying
every member against one of:

- (a) its executable path or full command line contains this worktree's path;
- (b) it listens on 3001, 3002, 3003, 3004 or 3010 and also meets (a);
- (c) it is a `jiffoo-upload-*` pgsty/minio container created by this repository's test scripts;
- (d) its current parent-PID chain reaches a member meeting (a), (b) or (c).

Attempt graceful tree termination first, and force termination only if it remains alive after
ten seconds. Then confirm that no worktree process and no listener on those ports remains.
Anything that does not qualify must be reported and never ended.

## Investigating a browser E2E failure

Preserve the `e2e/test-results` service logs and the notification/Redis lock evidence dump; the
runner archives an existing service log before opening its current log path.

The evidence that settles a failure is the Playwright trace of the failed case
(`e2e/test-results/artifacts/<case>/trace.zip`): its action log names exactly what Playwright
waited for.

## The browser E2E runner

Run `pnpm verify:e2e` for a standalone browser run or `pnpm verify` for the complete verification
sequence in the integration worktree with no `LANE_ID`. Set `DATABASE_URL_TEST` to
`jiffoo_core_test`. The runner resets that dedicated database and Redis DB 14. Its default Redis
endpoint is `redis://localhost:6379/14`; set `E2E_REDIS_URL` when the existing test Redis service
uses a different loopback port. When `VERIFY_POSTGRES_SYSTEM_ID` identifies a pinned local database,
the runner checks the migration ledger and schema before it resets fixtures. Standalone E2E and the
application gate use the same exclusive locks for the physical ports. Local browser E2E is integration-only;
registered lanes use scoped quick verification with their own validated database and
registry-assigned API Redis DB, and run E2E only in GitHub Actions. Do not run two integration E2E
or visual runs concurrently. Never terminate another lane's processes or shared PostgreSQL/Redis.

To localise one case, run `pnpm verify:e2e --area=<substring>`. It replays the chain of projects
the target area depends on, then the target area, and skips the areas after it. `--grep=<pattern>`
narrows the cases inside the target area and needs the area to name. The chain is not optional: the
earlier projects' tests are the step that creates the fixtures the later cases read. The summary
names the target areas, the chain it replayed and the areas it skipped, and marks the run as not the
certifying E2E gate.

The runner starts API, worker, Admin, and Shop, then executes the ordered Playwright flows. Current
service logs are in `e2e/test-results/<service>.log`. Before opening a new log, the runner renames
an existing one with a timestamp and PID, preserving evidence from the preceding run. On Playwright
failure it writes `e2e/test-results/notifications-<timestamp>.json` with notification rows and
read-only Redis notification/lock key data. Inspect those artifacts before another run; do not alter
the database to investigate a failure.

The Extension Center flows use a local marketplace and test-signed fixture packages.
35-extension-center.spec.ts A exercises an SDK-created shipping plugin through dev and normal
upload; B-F exercise the marketplace payment callback protocol, persisted Paid state, replay,
rejected signatures and tampering, disabled callbacks and provider-session isolation. These fixtures
do not establish real PSP raw-HTTP-byte signature support.

Set `VISUAL_CAPTURE_SET=review` when running `pnpm visual:capture` to enable review screenshots in
participating functional specifications. This adds artifacts to existing flows rather than adding
the baseline visual project. The runner passes this value to the review-capture helper as
`VISUAL_SET`; setting `VISUAL_SET` directly on the standard runner has no effect.

Set `E2E_RELOAD_STRESS=1` to run the reload stress path in `34-shop-reload.spec.ts`: home reloads
twenty times and checkout ten times instead of once each.

Known open issue (2026-10-04): intermittent React #418 hydration failure, not yet resolved;
reproducible through the opt-in E2E_RELOAD_STRESS=1 reload path. Plain theme style rendering and
server-derived document language do not establish that it is fixed. Preserve its browser and service
evidence when it occurs.

## The visual baseline

Visual runs are integration-only: unset `LANE_ID`, set `DATABASE_URL_TEST` to the dedicated
`jiffoo_core_test` database, and check for leftover services on ports 3001-3003 before each run.
Do not run two integration visual or E2E runs concurrently. Registered lanes may run scoped quick
verification concurrently with their own validated database and registry-assigned API Redis DB;
local visual and E2E runners refuse lane mode. The baseline visual project follows the normal E2E
flows, so its captures use seeded state. It is opt-in and does not run as part of standard
`pnpm verify`.

Functional review screenshots are separately opt-in: set `VISUAL_CAPTURE_SET=review` when running
`pnpm visual:capture`. Participating specifications use the review-capture helper to save review
artifacts under their selected `e2e/visual-results` sets; these are not the baseline/current
comparison project. Without that flag, the helper adds no disk capture. PNG bytes required for the
existing viewport-overflow assertion remain part of the functional test. The runner passes this
value to the review-capture helper as `VISUAL_SET`; setting `VISUAL_SET` directly on the standard
runner has no effect.

`E2E_RELOAD_STRESS=1` enables the reload reproducer in `34-shop-reload.spec.ts`, with twenty home
reloads and ten checkout reloads instead of one each.

Known open issue (2026-10-04): intermittent React #418 hydration failure, not yet resolved;
reproducible through the opt-in E2E_RELOAD_STRESS=1 reload path. Plain theme style rendering and
server-derived document language do not establish that it is fixed. The hydration failure is not
capture noise or an allowed visual exclusion. Preserve the failure evidence before another run.

Run `pnpm visual:capture` with `VISUAL_CAPTURE_SET=baseline` on the reference code. Capture
`noise-1` and `noise-2` without code changes between runs, then compare them with
`node scripts/visual-compare.mjs noise-1 noise-2`. Run `pnpm visual:compare` on the changed code
to capture `current` and compare it with `baseline`. The report includes each page and viewport's
differing pixel percentage, maximum per-channel delta and named dynamic exclusions. Captures and
difference images are ignored under `e2e/visual-results`.

The capture covers 15 Admin pages at 1440x900 and 390x844. It disables animations, requests
reduced motion, waits for fonts, and returns to the top before each full-page screenshot. Admin
capture parks the pointer on the first visible heading before navigation and again after returning
to the top, away from interactive surfaces. The mobile customers capture additionally asserts that
the Active statistic card is not hovered, has no transform, and has no running or pending subtree
animations. The comparison excludes only named, bounded dynamic regions; review every remaining
pixel delta against the intended color mapping and the same-code noise floor.

Shop coverage adds home (Default Shop), the translated category listing, localized product detail,
customer login, cart, and account order list at both sizes (42 images in total: 15 Admin pages and
6 Shop pages at both sizes). The catalog comes from the earlier standard flows. Cart and orders log
in through the real customer UI as History Buyer from flow 17; checkout has cleared that customer's
cart and the order remains cancelled. No data is created or modified by the visual flow. All
product captures share runtime masks and record their painted bounds, including generated creation
dates on orders; generated product names are deterministic as described below. Shop captures record
all browser requests and body computed font families in `shop-observations-<width>.json`, assert no
non-local HTTP requests, and require `system-ui, -apple-system, sans-serif`. The visual project
runs after 19-themes and after the page-boundary and payment-CSP areas, and before 20-admin-theme,
so the captures see the shop theme and not yet the admin theme.

The visual specification carries four standard cases: the Shop capture, the Admin capture, a
measurement of the font bytes of a cold Chinese product listing, and the S3 board capture that
writes `s3-<name>-<colour>-<width>.png` for the design boards. The eight header-diagnosis cases
run only under `VISUAL_HEADER_DIAGNOSE=1`.

`VISUAL_HEADER_DIAGNOSE=1` gives opt-in measurements of every logo-left/logo-center, inline/drawer
and search on/off combination, with real theme packages and real browser login. It records
signed-out home, category, login, register and product; signed-in home, account/profile, orders,
order detail, cart and non-empty-cart checkout. Profile is part of the account page, not a separate
route. Each diagnostic case restores Default Shop, uninstalls its theme and removes its temporary
cart line. Add `VISUAL_HEADER_REQUIRE_FIT=1` to enforce document width 390 for every measurement.
Diagnostic measurements run before the normal 42-image capture set and do not add screenshots to it.

Every capture validates the full-page PNG width against the configured viewport width. A mismatch
is an overflow failure, even when the image would match another overflowing capture. Standard E2E
test Q checks signed-out home and signed-in cart and orders at 390x844, using accessible header
bounds and full-page PNG dimensions without browser evaluation. The mobile header uses named icon
controls, a categories drawer, an expandable search form, and an expandable language selector; no
navigation entry is removed. Mobile spacing derives from `--shop-section-spacing`; desktop classes
retain the original layout.

Q also opens the Categories disclosure, checks every expected link, tabs to the first link, closes
with Escape and checks focus returns to its named trigger, closes by clicking outside, and follows
the translated category link with URL and heading assertions. The drawer keeps focus on its trigger
when opened; native Tab reaches its links. Escape and link activation restore trigger focus; an
outside pointer or focus transition closes without stealing focus from the outside target. The
expanded mobile drawer occupies header flow rather than covering page controls; desktop
positioning is unchanged. Search uses an explicit native GET form with no submit handler. Its
mobile opener is native details/summary with an explicit button role, so it works before hydration.
Standard test R disables JavaScript and submits the real search form at both viewport sizes in en
and zh-Hans, asserting locale-prefixed actions, GET requests, result URLs and visible localized
products. Both HEAD and HeaderSearch derive the action from localePath; no locale product fix was
needed. Flow 13 and Q also cover hydrated search.

The baseline-derived edge mask uses an 8-neighbor luminance difference greater than 12 and a 1px
dilation. After named exclusions, size mismatches fail. Pixels with maximum channel delta greater
than 2 form 8-connected clusters. Any cluster touching a flat area outside the baseline edge mask
fails. Edge-confined clusters fail if they exceed 400 pixels, or if their inclusive bounding box is
longer than 24px in either direction while thinner than 4px in the other. These starting limits
distinguish small corner/glyph rasterization noise from long recoloured borders; unchanged-code
measurements must justify any adjustment. Every accepted cluster is printed with its inclusive
bounds, pixel count and maximum delta. Changes of one or two levels are accepted but still counted
as differences. Dashboard card diagnostics and existing fixed exclusions remain available.

All product captures use `e2e/visual-capture.ts` and Playwright screenshot masks with fixed black
`maskColor`. Each rule selects the smallest visible matching text element or named form field,
without replacing text or changing layout. The shared `paintedBounds` helper records the
element/descendant union with shadows and outlines; full-page coordinates account for document
scrolling. Every persisted product PNG writes a matching `.boxes.json`, including an empty list when
no element is masked. Names use `mask: <rule> <ordinal>`. The comparator requires matching names on
both sides, then excludes the union of both painted boxes, each padded by exactly 2px
(`MASK_BOX_PADDING`). This covers moving mask edges and glyph overhang while preserving
neighbouring UI beyond that constant margin. Missing/extra masked elements, one-sided metadata and
invalid metadata fail that pair while later comparisons continue. Missing metadata on both sides
still means no exclusions. The existing fixed exclusions remain login submit-label render timing and
mobile products-list card radius/shadow rasterization.

| Mask rule | Locator and matching value |
| --- | --- |
| store time | Visible `getByText(storeTime)`: ISO store dates/times, English weekday/month dates, slash dates, Chinese dates, Last checked/Last heartbeat labels |
| UUID or test email | Visible `getByText(pattern)`: full UUIDs or hexadecimal test-email identifiers at `e2e.example` |
| internal ID | Visible `getByText(/\bc[a-z0-9]{24}\b/)` |
| order number | Visible `getByText(/\b[A-Z]{2,6}-\d{8}-\d{4,}\b/)` |
| uptime | Visible `getByText(pattern)` for English and Chinese day/hour/minute durations |
| product code | Visible `getByText(pattern)` for the canonical generated 8-character SPU alphabet and optional generated SKU suffix |
| form value | Visible `getByRole('textbox', { name: /.+/ })` whose read-only `inputValue()` matches one of the above rules |

Boundary C/D/F and Payment CSP C/D/E products use deterministic names ending in `fixture`. Their
random suffixes were not needed for their navigation/CSP assertions and caused a one-line/two-line
title change that moved prices and following cards by 21px. Random SKU and customer identifiers
retain their functional uniqueness. Product UI and layout are unchanged, and the stable names
remain visible in captures.

Exactly `plugins-upload-choose-light-{1440,390}.png` and
`plugins-upload-preview-light-{1440,390}.png` additionally append `shadow-ring` geometry to their
mask-box metadata under `same-code dialog shadow rasterization`. The accessible dialog locator and
`paintedBounds` record the actual border box after capture, so the ring follows dialog position and
content height. Baseline profiles measured shadow reach of 44px left/right, 32px above and 56px
below; a 56px outer corner radius avoids unrelated outer corners. The ring excludes the
outward-rounded union of both screenshots' border boxes, protecting every inside/border pixel.
Shadow entries do not receive mask-box padding. The maximum channel delta within the ring is
printed and must not exceed 6; a larger value fails regardless of cluster size. No other capture
accepts this metadata. Original cluster limits remain 24px / 4px / 400 pixels.

The final unchanged-code baseline/current measurement on 2026-10-19 covered 526 pairs: 376
identical, 18 accepted with differences, zero failed, and 132 skipped reference boards. All 394
product captures had metadata; both sides recorded the same 1706 mask names. Two over-two-level
clusters were accepted, each at most 20 pixels with maximum width 6px and height 4px (maximum
channel delta 200). The four authorized shadow rings each had maximum delta 3. These measurements
required no increase to the cluster limits or shadow limit. The 2px mask margin specifically covers
the measured 1-2px runtime-text mask movement; synthetic tests still reject changes 3px beyond that
padded union and reject missing/extra mask names.

`board-*` captures are skipped with reason `design reference, not product UI`; no other family is
skipped. The final table counts total pairs, identical pairs, accepted pairs with differences, failed
pairs and skipped pairs with their reason. A missing PNG or per-pair read error is reported as a
failure without stopping later comparisons. Any failed pair makes the CLI exit non-zero. The capture
set arguments remain `baseline`, `current`, `noise-1`, and `noise-2`.

The `c1a-code-conflict` state is captured only as `-full`: the editor lives in an internally
scrolling main, and changing viewport height preserves or clamps its scroll offset. A full-page
screenshot does not expand that internal scroller. The existing 3000px tall capture fits the editor
and avoids comparing a transient clipped viewport after conflict handling and viewport changes; no
delay or product change is added.

When a capture fails comparison, preserve the failing current PNGs, diff PNGs, and box JSONs before
recapturing once without code changes. Record both outcomes. A non-reproducing region belongs in
the known capture noise log in the archive; a later recurrence of the same region requires
investigation.

The dated measurements of this baseline — the mobile header diagnosis, the known capture noise and
the coverage reconciliation of the batch that changed it — are in
`docs/archive/visual-verification-diagnosis.md`.
