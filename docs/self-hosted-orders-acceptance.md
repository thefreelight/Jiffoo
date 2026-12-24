# Self-hosted order and after-sales acceptance — 2026-12-22

Source: local `dev` at `28f2ff3f2a159246940c3bc563a345dcef28cd6b`. The live GitHub `dev` ref was `b107f26591538d420efd8d2850720388e684c1fc`. This record covers the existing `jiffoo-sh-dev-1222` runtime on loopback port 18445, using in-app Browser Use with the existing Admin session. Running Admin, Shop and API image IDs, respectively:

- `sha256:148c48338e2a30fd094f367bc490b0cced9edaa31afea979cd2cc4691e69a6b2`
- `sha256:01caae26564b4961e495f285548da27e3df1d3fb9021123b077b3d547713e9a4`
- `sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae`

Both the canonical database and the existing dedicated gate database had 52 finished Core migrations with matching SQL SHA-256 checksums and no extra, missing or rolled-back entries. The sorted LF manifest from `20260922000000_baseline` through `20261220161137_order_attribution` has SHA-256 `d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`. Read-only Prisma comparisons showed no difference on either database.

| Case | Browser Use and canonical database evidence | Remaining coverage |
| --- | --- | --- |
| SH-ORD-01 — Admin list and filters | All showed seven orders. Searching for `JF-20261222-0002` reduced the result to one. Shipped returned only `0001`; Unpaid returned the two cancelled orders `0007` and `0004`; Today matched all seven fixture orders. | Customer email and custom date-range boundaries were not retested. |
| SH-ORD-02 — pagination and detail navigation | The list offered 20, 50 and 100 rows; selecting 50 was reflected in the control. With Unpaid selected, Next order moved from `0007` to `0004` and showed 2 / 2 with Next disabled. | Browser next-page and previous-page need a fixture with more than 20 matching orders. |
| SH-ORD-03 — amounts and historical items | Admin `0001` showed 1 × 19.99, zero shipping and tax, total 19.99, and the snapshot SKU. `0006` showed 3 × 19.99 and total 59.97. The browser captured a 200 from the authenticated Admin detail API with USD 59.97, quantity 3, PROCESSING and PAID for `0006`. Read-only SQL matched all seven orders and confirmed `0001` has an order-time product name, variant name and SKU snapshot. | No catalog edits, multi-currency fixture or new Shop owner recheck. |
| SH-ORD-04 — fulfillment and permitted actions | Paid/processing `0006` offered Ship order. Paid/shipped `0001` offered Mark as delivered and displayed the same carrier and tracking number as the single shipment row. Cancelled `0007` showed its cancellation reason and timeline. | Previously accepted manual shipment is inherited. No canonical order was delivered or shipped during this pass. |
| SH-ORD-05 — cancellation and stock | Existing `0004` and `0007` were shown as Cancelled and Unpaid; SQL confirmed CANCELLED/PENDING and exactly one order-linked debit of 1 and one return of 1 for each. The customer cancellation evidence from SH-STRIPE-05 and the separate checkout recovery fixture is inherited. | No new canonical checkout or cancellation. |
| SH-ORD-06 — after-sales | Existing `0002` showed Refunded for both order and payment, and the refund transition in the timeline. SQL found one completed USD 19.99 refund and one refund ledger row. On `0006`, the offline refund dialog showed a fixed USD 59.97 equivalent, required an external reference and disabled submission without it. The dialog was dismissed. | SH-STRIPE-07 supplies the previously accepted registration. No new or duplicate refund was submitted. |
| SH-ORD-07 — Shop and ownership | A signed-out browser opening the same Shop order detail was redirected to normal login with the requested detail retained as the return path. | Shop owner history/details and cross-customer browser checks still need authorized Shop sign-ins. Historical owner detail, shipment and refund display remain inherited from SH-ORDER-01 and SH-STRIPE-07. |

The existing backend has separate administrator operations to record an already-completed offline full refund and to resolve a payment flagged as requiring an offline refund. A customer return-request portal, RMA or return receipt workflow, partial refund registration, and provider refund initiation from Admin are not part of these contracts. Automated shipment carrier updates and partial shipping through Admin were not certified. No product rules were added.

Scoped gate selection: API `orders`, `admin-orders`, `order-state-machine` and `admin-order-neighbors` for customer ownership, order amounts and snapshots, permission boundaries, pagination and neighbor predicates, stock restoration and shipment/refund transitions; Admin `orders-list`, `order-detail` and `order-detail-navigation` for the visible controls; Shop `order-payment-resume` for the existing eligible-action contract. The runner's `verify-summary.txt` supplies the executed set and verdict. The canonical database and accepted orders were used read-only; no real payment, provider request, new database, Core migration, application source change or runtime rebuild was required.

Clean-worktree prerequisite: the first scoped run had two OpenAPI assertions fail because the generated `apps/api/openapi.json` was absent. The documented OpenAPI export is required before repeating the same selection. This finding did not require a product source change.

## Follow-up — 2026-12-23

Shared `dev` baseline: `b068b43234c4c6476e5afe8357ee8be5813208d1`. Browser Use targeted the same canonical runtime on port 18445. The dedicated gate PostgreSQL system was pinned to `7721988844829777961`; read-only verification under the repository's exclusive PostgreSQL and Redis port locks matched all 52 migration rows and found no Prisma schema difference.

| Case | Follow-up verdict |
| --- | --- |
| SH-ORD-01 | Passed: search by the existing fixture customer email returned all seven expected orders; a synthetic nonmatching email returned zero. Custom UTC range December 22 through December 22 included all seven orders, December 23 through December 23 excluded the previous day's orders, and a start date after the end date produced the invalid-range message and no results. These fixtures do not place an order at midnight. |
| SH-ORD-02 | Browser pagination boundary verified: seven orders at the minimum page size of 20 kept both Previous and Next disabled. Cross-page traversal remains covered by the existing API regression. No orders were added for pagination. |
| SH-ORD-04 | Passed at the order level: with explicit authorization, Admin marked only `JF-20261222-0001` delivered. The confirmation appeared, and reload showed Delivered/Paid, the same tracking number and no repeat action. PostgreSQL recorded exactly one transition to DELIVERED. The shipment row retained SHIPPED with no shipment delivery timestamp: the current action records order completion, not carrier delivery. |
| SH-ORD-07 | Passed on the healthy rebuilt Shop image `sha256:dab4d3f6c2bf78de509ec9f24444dcc02bf1e24ea5249ae7cbb6c3d2ff978d5a`. Two distinct QA customers used normal login. The owner saw `JF-20261223-0002` in My orders and opened its detail with Pending and USD 19.99. The second customer's My orders was empty and the same detail URL showed Page not found with no order data. PostgreSQL confirmed the fixture belonged to the first QA customer. The preliminary offline fixture `JF-20261223-0001` resolved to a different QA identity during session setup and was excluded; it was not mutated further. Both orders were left unpaid; no external payment or refund was initiated. |

Follow-up gate scope: the API order state machine covers delivery and invalid transitions; Admin orders-list and orders-query cover search, date and pagination controls. The two-identity Shop result above comes from live Browser Use; the prior API access-boundary result remains inherited.

## Provenance and later gate findings

This document comes from local Order commit `01be68005624651530d37e9de9ddb69b64ea34ae`, whose parent is the source baseline above. Only this document was carried into shared dev. The 112 API, 98 Admin and 15 Shop test passes describe the historical selected run and its actual inputs. The matching-ledger statement above is preflight evidence: the subsequent Order resets wrote 49 CRLF file checksums and three LF checksums into the dedicated gate ledger. The shared dev SHA-256 comparison reported 98 unmatched rows, two per differing checksum; no migration names were missing or added. The canonical acceptance ledger matched the 52 Git blobs. Browser and read-only canonical evidence is separate from the historical gate result.

## Environment A Order/Payment follow-up — 2026-12-24

Implementation, formal certification and deployment at
`cc4c91f4a75fc39eddc77bcbdd1f5c1e631b55a9` are accepted. This follow-up
did not repeat the formal gate. Runtime and gate receipts are in
`%LOCALAPPDATA%/JiffooLocalUse/inspection/backend-order-payment-xdRwJL`.
The previous accepted manual order `JF-20261223-0001` remains historical
evidence and is not a replay of this source's manual payment flow.

Before the run: one order, one payment, two ledger entries, and stock 7 for
the existing QA variant. Both origins returned HTTPS 200 with the pinned
site certificate. The Chrome extension connection was unavailable, but
normal in-app Browser Use opened both origins with their existing trust
and reused the authorized buyer and Admin sessions.

The buyer placed one unit of `LOCAL-MUG-01` with Free shipping and Manual
payment for USD 12.50. Order `JF-20261224-0001` showed Pending; SQL
confirmed one pending attempt, one `CREATED` ledger entry, and one sale
adjustment of −1 (stock 7 → 6). Admin recorded the synthetic reference
`QA-ORDERPAY-CC4C91F4` once. Both Admin and the reloaded buyer detail showed
Processing/Paid. SQL confirmed that same attempt succeeded, one additional
`SUCCEEDED` ledger entry and one `manual_payment_recorded` transition
from PENDING/PENDING to PROCESSING/PAID. Stock remained 6 and the sale
adjustment remained singular.

The Outbox has one each of `order.created`, `order.confirmed`,
`order.paid` and `payment.succeeded` (v1). The two events with Core
subscriptions were delivered successfully on their first attempt, producing
one confirmation and one payment notification. The other two had no
subscriptions. The previous order remained Shipped/Paid. No refund or
shipment was created for the new order, and no payment provider was contacted.

The fixture was retained: order ID `cmy1bp7x0000it907th8dof5z`, payment ID
`cmy1bp83x000hpk07o9po1gyt`, receipt ledger ID
`cmy1by5iy000tt907zgcd25ze`. The evidence directory above contains
`browser-pending-snapshot.json` and `browser-acceptance.json`. This closes the
Order/Payment browser gap for the certified source on A.
