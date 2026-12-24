# Jiffoo Environment B runbook

Environment B is the persistent `jiffoo-performance` Docker Compose project on loopback port `18448`, operated by Jiffoo-BE-02. Environment A (`18447`) remains assigned to Jiffoo-BE-01. Never target A from these commands. Both use the shared `dev` source line. Repository verification retains its separate existing PostgreSQL/Redis exclusive locks. Do not run a repository reset against either persistent environment.

- Admin: `https://admin.performance.localhost:18448/`; Shop: `https://shop.performance.localhost:18448/en`.
- Log in with `performance-admin@example.test` or `performance-customer@example.test`. The ACL-protected `%LOCALAPPDATA%/JiffooPerformance/qa-access.json` holds local credentials and the isolated certificate path. Do not print or commit credentials. Clients pin B's certificate while connecting to loopback and checking the expected hostname.
- `%LOCALAPPDATA%/JiffooPerformance/site` holds the B-specific Compose rendering, protected environment values, certificate, and resource limits. It is a configuration overlay of the frozen committed deployment, not an application fork. B has a separate `172.30.71.0/24` Docker network, private PostgreSQL and Redis listeners, and three project-owned persistent volumes. Only the Edge port is published.
- `provenance.json` records the source SHA, archive fingerprint, deployment image IDs, PostgreSQL system identity, volume names, and Core migration inventory. Record the image identities at every rollout. Recheck migration names, bytes, final statuses, and a read-only Prisma schema diff before benchmarking new images. Stop if drift exists.
- All retained evidence is under `%LOCALAPPDATA%/JiffooPerformance/evidence`. Copy selected sanitized summaries into the central evidence record; keep route samples and private access material local. Never replace `site/.env`, private keys, or existing volumes when building a new image.

From the repository root:

```text
python scripts/performance/environment-b.py fixtures
python scripts/performance/environment-b.py observe-idle
python scripts/performance/environment-b.py payment --batch r1
python scripts/performance/environment-b.py bench
python scripts/performance/profile-checkout.py
python scripts/performance/profile-commit-waits.py --seconds 10 --rate 4 --concurrency 2 --rounds 2
python scripts/performance/worker-qa-b.py --install
python scripts/performance/active-worker-b.py --batch worker-r1 --seconds 30 --rates 1,3,6,10
python scripts/performance/worker-diagnostics-b.py --batch worker-diag-r1 --seconds 90 --rates 1,10 --period-ms 80 --health-seconds 10
python scripts/performance/capacity-b.py --steps 8:2,16:4,24:6,40:10 --seconds 36 --inflight 12
python scripts/performance/mixed-b.py
python scripts/performance/sustained-mixed-b.py --batch mixed-r1 --seconds 90 --inflight 12 --sample-seconds 6 --start control
python scripts/performance/environment-b.py recovery
python scripts/performance/environment-b.py maintenance
```

Run one measurement or fault window at a time, with no backup, gate or image build contending on the host when collecting a comparable performance baseline. `fixtures` reuses accounts and the benchmark cart, and inserts missing records by deterministic ID without overwriting existing data. Golden v1 uses 10,000 products, 57,000 SKUs (200 products have 40 SKUs, the remaining products have five), 20 categories, 30,000 reporting orders and 30,000 immutable order line snapshots. Stock, inactive flags, names, search selectivity, price, and timestamps follow the checked-in formulas. Reporting orders are synthetic and contain neither captures nor shipments. The test providers are the in-process built-ins: manual payment, free shipping, zero tax, manual fulfilment, and console notification.

The HTTP runner records one initial observation per case and 60 follow-up samples with four reusable connections, then compares isolated storefront traffic with a concurrent Admin workload. A first observation is cold only if the scoped key was absent; do not flush a whole Redis database to make a benchmark cold. If a case fails, report its error rate and do not calculate successful latency percentiles from errors. The four-client short bursts are regressions and probes, not capacity or latency SLOs. Compare the same fixture, script, host conditions, source-image identities, and workload order. For an actual saturation estimate, stage constant-rate tests separately and measure load-sender headroom, admitted load, pool and lock waits, and queue age.

The idle sampler temporarily enables statement-duration logging for the B PostgreSQL instance only, without bind values, and restores the default settings in a finally block. Its evidence retains aggregates only; raw local DB logs for the window remain subject to the local protected retention policy. Keep API and fixture writes outside that window. The payment experiment has three permanently named eight-record batches, one use each, with a synthetic expired lifecycle through the built-in manual provider. It identifies the startup scheduling window separately from provider closure span and does not tune the default polling, lease batch, or pool. Never reset settled records to create a fresh batch. Use the same manual order idempotency keys when reusing the anchor.

The checkout profile records ten serial quotes and at most one new order with a fixed idempotency key. It records API statement executions and completed PostgreSQL transaction wall times with health SQL filtered. Offered provider options are recorded separately from the SQL counts; this profile does not claim provider span timings or pool wait distributions.

The commit wait profiler uses a read-only observer with a bounded sampling period. It correlates quote spans, API replica and PostgreSQL PID, and Docker VM pressure by time. Idle client collection and in-transaction client waits differ from PostgreSQL lock and WAL waits. Sampled overlap cannot establish a request identity or exact time spent in a wait event. The observer does not alter PostgreSQL configuration.

Environment B retains the task-only `performance-worker-qa` ZIP and its only authorized namespace, `plugin_performance_worker_qa`. The installer verifies the exact package and ordinary Admin trust/preview result; it allows no database changes for a package upgrade. The active runner uses the authenticated task SDK batch endpoint, spreads scheduled times within three-second windows and requires a new batch identifier for every run. It records per-Worker completions, claim delay, queue samples, database statements and resource snapshots. The loopback capacity runner aborts escalation when admission, sender, host or shared-service guards trip. Run these three measurement tools separately; they reserve the existing certification sentinels for the measured windows.

For paired Worker diagnosis, run `worker-diagnostics-b.py` separately from throughput measurements. It adds a read-only PostgreSQL activity session and periodic private Worker readiness requests to the active Worker runner, which already incurs bounded statement-logging overhead. Compare identical observer settings across diagnostic windows. Treat sampled waits and transaction ages as observations or lower bounds, not elapsed wait time or application pool acquisition latency. Keep the observer off for throughput baselines and note any remaining logging or sampling overhead.

The sustained mixed runner keeps each foreground flow fixed at 12 storefront, 3 checkout quote and 1 Admin read requests per second. It alternates two foreground-only windows with two windows also offering six QA tasks per second. Each run needs a fresh batch identifier and a drained queue. It records host and service resources, PostgreSQL waits, Redis operation and latency counters, and scoped task results and duplicate execution checks. Let its own certification lock protect all four windows and any scoped drain. A stop, rate-limit response or sender drop is part of the result; never raise traffic to compensate. The anonymous single-IP budget is 1,000 requests per minute. That budget and any authenticated or plugin gateway admission limit are policy ceilings, not evidence of hardware saturation. Keep rate limits and client identity intact.

Recovery tests resolve exact B containers by Compose labels. An unexpected exit is injected inside the owned container; explicit Docker stop is separately verified as a maintenance action. Shop has its own unexposed address, and Edge resolves it through Docker DNS. After an API LB fault the test requires an HTTP 200 storefront without restarting Shop. Do not stop Docker Desktop, restart the WSL VM, run project teardown with volume deletion, or touch the separate gate databases. For planned maintenance do not run benchmarking concurrently; stop the B Edge before stopping downstream apps, retain the three named volumes, and wait for all serving roles plus both Worker heartbeats before reopening B.

To roll forward without a migration, use `python scripts/performance/rollout-b.py <full-reviewed-dev-commit>`. It builds from a Git archive, checks the unchanged deployment and migration lineage, resolves all image IDs, applies the B image overlay in place, verifies the database and volume identities, and records the overlay location in `provenance.json`. Keep that overlay in the Compose command for any later operation; using the pre-upgrade Compose files alone can select the original tags. If an in-place rollout stops partway, inspect the protected rollout log and installed image IDs before attempting recovery. Never use a reset or volume deletion to recover from an image failure.

For a paired measurement against a retained B release, record the current full reviewed source SHA first. The target and the current release must both have their immutable archives, local images and saved image overlays. Use the same B dataset, QA installation, effective Compose configuration, warmed state, measurement order and sampling settings on each release. Use new batch identifiers, preserving earlier task rows and artifacts. Run the read-only preflight again before each switch:

```text
python scripts/performance/rollout-b.py <full-retained-comparison-sha> --replay --check-only
python scripts/performance/rollout-b.py <full-retained-comparison-sha> --replay
python scripts/performance/active-worker-b.py --batch worker-pair-base --seconds 90 --rates 1,10
python scripts/performance/rollout-b.py <full-original-source-sha> --replay --check-only
python scripts/performance/rollout-b.py <full-original-source-sha> --replay
python scripts/performance/active-worker-b.py --batch worker-pair-restored --seconds 90 --rates 1,10
```

Replay is B-only and switches only the application containers. Both preflight and switch check the recorded database and volume identities, matching Core migration checksums and schema, unchanged effective topology, exact QA package and namespace, healthy application images, Worker boot identities and a drained queue. There is no build, pull, fixture reinstall, schema change or data rollback. On a protected asset mismatch, stop and inspect the report without attempting recovery by reset. The replay log and prior provenance are retained; if the application switch fails and the protected data checks still pass, the tool attempts to restore the previous application images. Verify the final images, provenance, health and Worker heartbeats before resuming measurement or declaring the original release restored.

For the one-time move from the legacy shared Shop namespace, add `--adopt-shop-network` for the reviewed candidate. The tool preserves the prior site files, leaves the private services and volumes in place, and persists the deployed proxy commit separately from the application commit. The mixed runner alternates six fixed 16-second windows (eight storefront requests per second, adding four Admin requests per second in three windows) and records the before/after database and resource counters per window.
