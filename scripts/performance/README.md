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

### SRE-14 deployment and recovery record

Environment B accepted `ecefc39541ca5cc0a40a727b0c573333cc7ee7fd` with the
existing limits and three original volumes. B used both certification
sentinels. Startup proceeded from storage to the Core replicas, API LB,
frontends and Edge. The three existing successful initializers were retained
without rerunning them. All 14 services render the new log policy; 11
running containers were inspected with Docker's `json-file` at 20 MiB and
five files. The stopped initializers acquire it when recreated in a future
approved deployment. The default supported Compose path still uses dependency
conditions for a start; those conditions do not supervise a running stack.
Keep B's CPU and memory overlay unchanged unless a measured constraint warrants
an adjustment.

The single-host B observations below start at the lifecycle command or
maintenance action and end when the stated checks pass. They include local
process and Docker health polling time. They are not production objectives or
availability guarantees.

| Scenario | Observed | Acceptance |
| --- | ---: | --- |
| Planned maintenance to all public checks | 50.657 s | 11 healthy services, both Worker heartbeats and all HTTPS checks |
| Admin recreation to a different address and back | 12.500 s / 12.438 s | Edge unchanged; three consecutive expected HTTP sample sets and healthy Admin; brief connection failures and one plugin-page 502 during recreation |
| One API replica restart | 6.266 s | Restarted replica healthy; all nine public readiness, liveness and Shop sample sets returned 200 |
| One Worker restart | 6.672 s | New heartbeat; peer boot unchanged; 9 QA tasks nonterminal before restart and all 12 accepted tasks completed exactly once |
| B Redis stop and resume | 8.000 s to issue resume; 1.797 s from resume to ready | Edge liveness 200; Edge, API and Worker readiness 503 while Redis was down; readiness returned to 200 |

Keep the protected local directory
`%LOCALAPPDATA%/JiffooPerformance/evidence/sre14-20261227T100505Z`. Its report,
Docker lifecycle events, migration fingerprints and verification summary record
the exact evidence. B's source archive and three image IDs are in
`release-ecefc39541ca/candidate.json`. The retained prior source,
`63674ccfa5ac0664c92039fb219d70ab55000846`, has its archive, immutable image
IDs, image overlay, and prior B Compose and Edge bytes. The postdeployment
rollback check verified these bytes and both sources against the same 52
migrations. It did not perform a second switch. The older Golden v1 dump
remains a fixture backup, not a current full release backup.

This B change includes deployment configuration, so the ordinary
`rollout-b.py --replay` application-only guard correctly refuses a replay
across it. If B must return to the prior deployment, reserve both certification
sentinels and check the previous hashes and the live migration history before
stopping anything. Stop Edge, frontends and API LB, then drain and stop the Core
replicas. Restore the saved prior Compose and Edge files and select the prior
image overlay, keeping the site environment, certificate, resource limits,
network and volumes. Resume in dependency order with pinned local images,
without rebuilding, pulling, reinitializing stores or running migrations.
Verify the schema and migration inventory, original volumes, Golden v1
fingerprints, QA plugin, both Worker heartbeats and both HTTPS hosts before
recording the rollback. A schema or history mismatch stops this procedure.
The [native release procedure](../../docs/operator-guide.md#update) has its
own manifest, journal and restore rules.

### Proposed sustained stability and capacity exercise

Run on B only, after OBS-13 releases the shared certification resources. Fix
the source, fixture, Docker resource overlay and sender on each run. Start
with a 30-minute quiet control, then six hours at the previously exercised
12 Shop, 3 authenticated quote and 1 Admin requests per second with up to 6
QA tasks per second. Extend to 24 hours only if the six-hour window passes
without adverse trends. Use the built-in test providers and create no orders
or payments. Take protected-state fingerprints before and after the window.

Track offered and admitted rates, sender lag, per-route P95/P99, readiness
transitions, fresh Worker heartbeats, queue age and drain time, duplicate
execution, PostgreSQL waits, Redis errors, CPU, memory, disk and Docker log
rotation. Predeclare the error, queue age and host headroom limits before
running. Stop on a correctness or persistence anomaly, sustained degradation
or rate-limit responses. Assess capacity separately, with one offered load
step at a time and a fully drained control between steps. Treat rate limiting
and sender saturation as measurement boundaries, and report the highest
sustained passing workload as a local lower bound. Keep deliberate restart
tests in separate windows so their recovery timing is attributable.
