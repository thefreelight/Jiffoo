# Canonical self-hosted acceptance — 2026-12-22

Approved source baseline: `dev@b107f26591538d420efd8d2850720388e684c1fc`.
[GitHub CI run 50720189334](https://github.com/thefreelight/Jiffoo/actions/runs/50720189334) reported 12 of 12 successful jobs for that exact SHA. It predates the local changes below.

The earlier main-derived runtime evidence stays on `codex/fix-pages-production-build@d97192316f5c4cfc0403b85c1f1b2a0bafbfd877`, in `docs/operations/self-hosted-baseline-acceptance.md` and `docs/operations/self-hosted-installation-closure.md`. Its browser passes do not count for `dev`.

Runtime source: `dev@24451927d29809951feecad5cc5873fbe6f1798b`, Core version `1.0.154-opensource`, built with the `dev` lockfile and `deploy/compose/Dockerfile`. The three images had matching source/version labels and were the images reported by the running containers:

| Role | Image digest |
| --- | --- |
| Core API ×2 and Worker ×2 | `sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae` |
| Admin | `sha256:581b8b32ef1932c21452ebee3d6263b07def447ebffc3a3e0b74a0895b5c980e` |
| Shop | `sha256:c18c1de02e2e864591c6818411bb8ea537e750cf6477314baad0a05b0e5feb16` |

| Case | Result | Reproduction and evidence |
| --- | --- | --- |
| SH-DEPLOY-01 | PASS | Build the three roles and start `deploy/compose/compose.yml` under a unique project with fresh PostgreSQL, Redis and object storage volumes. The local override uses a new loopback port, an unoccupied subnet and `jiffoo_core_test`; it remaps the IP allowlists together with the edge and API proxy. All service health checks passed; all initialization jobs exited zero. The browser rendered the redesigned Admin Overview and the shared Shop storefront against Node Core. |
| SH-DB-01 | PASS | Compare sorted source SQL hashes with the live ledger, requiring finished entries and no rollbacks or extra entries. All 52 entries matched. The LF manifest of `<directory> <sha256>` lines has SHA-256 `d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`. The first directory is `20260922000000_baseline`; the last is `20261220161137_order_attribution`. The first-install schema check passed; a read-only Prisma diff after Stripe installation also reported no difference for the Core schema. |
| SH-ADMIN-01 | PASS | Open the fresh Admin origin; login redirects to the installer. The wizard shows the database connected, creates the local owner and then signs in through the normal form to Overview. |
| SH-CATALOG-01 | PASS | In Admin Products, create an active physical product with one SKU and 12 units; observe the retained price and stock after save. Shop displays the same SKU, price and in-stock state and allows adding it to the cart. |
| SH-ORDER-01 | PASS | Register in Shop, add the item, choose the built-in free shipping and manual payment, and place `JF-20261222-0001` for USD 19.99. Admin finds it unpaid, records a local test payment, and ships with a test tracking number. The customer order page displays the same public order number, Paid, Shipped, carrier and tracking. The manual test payment records a local fact; no payment provider was contacted. |
| SH-PERSIST-01 | PASS | `docker compose restart api-lb` changes Shop's start time as well. Stop the stack and start it on the same volumes; reload the same Admin and Shop order pages and confirm the same shipment, payment and order number. |
| SH-LOG-01 | PASS | Submit an invalid auth request with synthetic header, cookie and body markers and a Stripe configuration form with a synthetic value and the other required secret omitted. Neither marker appears in the eight checked API, Worker, proxy, Admin and Shop container logs. The authentication error has a route template and request ID. This verifies these exercised paths; it is not a guarantee for arbitrary extension logs or secrets embedded in proxy URLs. |
| SH-STRIPE-01 | PASS | Upload the approved ZIP as `.zip`. The identical bytes named `.jplugin` are rejected by the upload route. Preview showed Stripe 2.0.1, unsigned, payment capability, no permissions and one migration for `plugin_stripe`. Confirm with `stripe` through Admin. The UI reports installation complete and disabled; the database records the exact ZIP and migration hashes and `SUCCESS`. `plugin_stripe.payment_requests` has five reviewed columns, a primary key on `requestKey`, uniqueness on `sessionId`, and no rows. |
| SH-STRIPE-02 | BLOCKED | Admin can select `test` and submits it; omitting the signing secret fails validation and focuses that field. No credentials, mode, or other test configuration were persisted by that invalid save. Verify a successful save, encrypted storage and secret masking with the owner-provided test credentials, which the owner enters in Admin. Enable only against the intended sandbox. |
| SH-STRIPE-03 through SH-STRIPE-08 | NOT TESTED | Hosted Checkout, signature validation and replay, unknown-result reconciliation, Core/plugin timeout interaction, sandbox full refund and Core registration, and disable/restart persistence still depend on sandbox configuration. |

Stripe package SHA-256: `a18623c30be6a8f2d38b93c3c1315ecec82a922814322029f744198b5a2cafff`. The single migration is `migrations/001_payment_requests.sql`, SHA-256 `f425f770712c8a047ce64414a12d6609949b30bdcf2e432e27c1538383a1215e`. A same-named local artifact did not match; the approved bytes were recovered from the historical instance's package store using a read-only query. No configuration was copied.

`24451927d` removes raw request fields from Core error/access logging and makes Shop follow Compose proxy restarts. The local quick gate passed type checking, Shop lint, the isolated database setup, and 41 tests from admin route authentication, plugin configuration secrets and HTTP payment webhooks. The expanded production logger fixture is CI-only; the live canary above is the separate runtime regression. Local CI-only E2E was not run.

Admin and Shop continue to use shared frontend source. Node Core and the `dev` frontends already implement the exercised initialization, stock write, customer order number, shipment display and plugin default mapping, so these historical fixes were not replayed. The unconfigured marketplace, provider refund registration, plugin-specific Admin and Shop pages, and Cloudflare feature parity are not covered by this browser pass. The hosted installer and release feed are separate from this source Compose run.

Repeat the relevant case if its route contract, UI, plugin package, persistence, logging or proxy dependencies change. Image or Compose changes invalidate startup and restart evidence, and any change to Core migration inputs requires rechecking the ledger and schema before continuing.
