"""Sample PostgreSQL waits during checkout quotes on the existing Environment B."""

import argparse
import base64
import concurrent.futures
from collections import Counter, defaultdict
import http.client
import json
from pathlib import Path
import queue
import runpy
import ssl
import subprocess
import threading
import time
import uuid


ADDRESS = {
    "firstName": "Performance", "lastName": "Fixture", "phone": "+16175550100",
    "country": "US", "state": "MA", "city": "Boston", "postalCode": "02108",
    "addressLine1": "1 Fixture Street",
}

# The client runs in the pinned B API container with its own read-only session.
# SQL shapes are classified on PostgreSQL; neither statements nor parameters leave it.
OBSERVER = r"""
const fs = require("node:fs");
const readline = require("node:readline");
const { setTimeout: pause } = require("node:timers/promises");
const { Client } = require("pg");
const [identity, period, maximum, mappingJson] = process.argv.slice(1);
const mapping = JSON.parse(mappingJson);
const send = (row) => process.stdout.write(JSON.stringify(row) + "\n");
const url = new URL(process.env.DATABASE_URL);
for (const key of ["schema", "connection_limit", "pool_timeout", "socket_timeout"]) url.searchParams.delete(key);
url.searchParams.set("application_name", "jiffoo-performance-wait-observer");
url.searchParams.set("options", [url.searchParams.get("options"),
  "-c default_transaction_read_only=on -c statement_timeout=1000"].filter(Boolean).join(" "));
const client = new Client({connectionString: url.toString(), connectionTimeoutMillis: 5000, query_timeout: 2000});
const sample = `
  WITH activity AS (
  SELECT pid, application_name AS "applicationName", state, wait_event_type AS "waitType",
         wait_event AS "waitEvent",
         CASE WHEN wait_event_type = 'Lock' THEN pg_blocking_pids(pid) ELSE NULL END AS "blockingPids",
         EXTRACT(EPOCH FROM query_start)::double precision * 1000 AS "queryAt",
         EXTRACT(EPOCH FROM xact_start)::double precision * 1000 AS "xactAt",
         EXTRACT(EPOCH FROM state_change)::double precision * 1000 AS "stateAt",
         CASE WHEN query ~* '^[[:space:]]*COMMIT([[:space:];]|$)' THEN 'commit'
              WHEN query ~* '^[[:space:]]*(BEGIN|START TRANSACTION)([[:space:];]|$)' THEN 'begin'
              WHEN query ILIKE '%plugin_operation_leases%' THEN 'migration-lease-table'
              WHEN query ILIKE '%plugin_migration_operations%' THEN 'migration-state'
              WHEN query ILIKE '%plugin_installs%' AND query ILIKE '%FOR KEY SHARE%' THEN 'migration-package-lock'
              WHEN query ILIKE '%pg_try_advisory_xact_lock_shared%' THEN 'migration-advisory-try'
              WHEN query ILIKE '%plugin_namespaces%' THEN 'namespace'
              ELSE 'other' END AS shape
  FROM pg_stat_activity
  WHERE datname = current_database()
    AND split_part(application_name, ':', 2) = ANY($1::text[])
    AND (state IN ('active', 'idle in transaction', 'idle in transaction (aborted)')
         OR (state = 'idle' AND state_change >= clock_timestamp() - INTERVAL '1 second'
             AND query ~* '^[[:space:]]*COMMIT([[:space:];]|$)'))
  )
  SELECT EXTRACT(EPOCH FROM statement_timestamp())::double precision * 1000 AS "serverAt",
         COALESCE((SELECT json_agg(a) FROM activity a), '[]'::json) AS rows
`;
const readText = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return null; } };
function resources() {
  return {
    linuxCpuJiffies: readText("/proc/stat")?.split("\n")[0].trim().split(/\s+/).slice(1).map(Number),
    linuxCpuPressure: readText("/proc/pressure/cpu"), linuxIoPressure: readText("/proc/pressure/io"),
    linuxMemoryPressure: readText("/proc/pressure/memory"),
    linuxLoad: readText("/proc/loadavg")?.split(" ").slice(0, 3).map(Number),
    observerContainerCpu: readText("/sys/fs/cgroup/cpu.stat"),
    observerContainerMemoryBytes: Number(readText("/sys/fs/cgroup/memory.current")) || null,
  };
}
async function main() {
  await client.connect();
  const guard = (await client.query(`SELECT current_database() || ':' || system_identifier::text AS id,
    current_setting('transaction_read_only') AS mode FROM pg_control_system()`)).rows[0];
  if (guard.id !== identity || guard.mode !== "on") throw new Error("Wrong database or access mode");
  let stopped = false;
  let running = false;
  let pending = Promise.resolve();
  const input = readline.createInterface({ input: process.stdin });
  input.on("line", (line) => {
    if (line === "stop") { stopped = true; return; }
    pending = pending.then(async () => {
      if (line === "ping" && !running && !stopped) {
        const clock = await client.query("SELECT EXTRACT(EPOCH FROM clock_timestamp())::double precision * 1000 AS epoch");
        send({kind: "pong", serverAt: clock.rows[0].epoch});
      } else if (line === "start" && !running && !stopped) {
        running = true;
        let nextResource = 0;
        const deadline = performance.now() + Number(maximum);
        send({kind: "started"});
        while (!stopped && performance.now() < deadline) {
          const started = performance.now();
          const observed = (await client.query(sample, [Object.keys(mapping)])).rows[0];
          const rows = observed.rows.map(({applicationName, ...row}) => ({
            ...row, replica: mapping[applicationName.split(":")[1]], connectionKind: applicationName.split(":")[2]
          }));
          const observation = {kind: "sample", serverAt: observed.serverAt, observerMs: performance.now() - started, rows};
          if (started >= nextResource) { observation.resources = resources(); nextResource = started + 1000; }
          send(observation);
          await pause(Math.max(0, Number(period) - (performance.now() - started)));
        }
        input.close();
      }
    }).catch(() => { process.exitCode = 2; stopped = true; input.close(); });
  });
  send({kind: "ready"});
  await new Promise(resolve => input.once("close", resolve));
  stopped = true;
  await pending;
}
main().catch(() => { process.exitCode = 2; }).finally(() => client.end());
"""


def epoch_ms():
    return time.time_ns() / 1_000_000


def active_replicas(ops, manifest):
    hosts = {}
    containers = {}
    for role in ("api-1", "api-2"):
        container = ops["container"](role)
        image, name = ops["output"](
            "docker", "inspect", "--format", "{{.Image}} {{.Config.Hostname}}", container
        ).split()
        assert image == manifest["services"][role]["imageId"], f"Unexpected image for {role}"
        hosts[name] = role
        containers[role] = container
    rows = json.loads(ops["sql"]("""
        SELECT COALESCE(json_agg(p), '[]') FROM (
          SELECT "bootNonce", hostname FROM core_processes WHERE kind = 'api' AND state = 'LIVE'
        ) p
    """))
    mapping = {}
    for row in rows:
        if row["hostname"] in hosts:
            nonce = base64.urlsafe_b64encode(uuid.UUID(row["bootNonce"]).bytes).decode().rstrip("=")
            mapping[nonce] = hosts[row["hostname"]]
    if sorted(mapping.values()) != ["api-1", "api-2"]:
        raise RuntimeError("Expected exactly one registered live API process per B replica")
    return mapping, containers["api-1"]


def run_quotes(ops, token, payload, seconds, rate, concurrency):
    peers = threading.local()
    tls = ssl.create_default_context(cafile=ops["SITE"] / "edge.crt")

    def request(offered):
        start = epoch_ms()
        timing = {}
        if not hasattr(peers, "connection"):
            peers.connection = ops["LocalEdge"](ops["SHOP"], ops["PORT"], timeout=5, context=tls)
        try:
            code, elapsed, raw = ops["request"](
                ops["SHOP"], "/api/v1/checkout/quote", "POST", payload, token, peers.connection,
                profile_checkout=True, timing=timing,
            )
            size = len(raw)
        except (OSError, http.client.HTTPException):
            peers.connection.close()
            del peers.connection
            code, elapsed, size = 0, epoch_ms() - start, 0
        return {"status": code, "elapsedMs": round(elapsed, 3), "bytes": size, "offeredAt": offered,
                "startAt": start, "endAt": epoch_ms(), "stagesMs": timing}

    batch_start = time.monotonic()
    batch_epoch = epoch_ms()
    active = set()
    sent = []
    skipped = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        for index in range(seconds * rate):
            offset = index / rate
            time.sleep(max(0, batch_start + offset - time.monotonic()))
            active = {item for item in active if not item.done()}
            if len(active) >= concurrency:
                skipped += 1
                continue
            item = pool.submit(request, batch_epoch + offset * 1000)
            active.add(item)
            sent.append(item)
        time.sleep(max(0, batch_start + seconds - time.monotonic()))
        rows = [item.result() for item in sent]
    elapsed = time.monotonic() - batch_start
    return {"requestedRate": rate, "offered": seconds * rate, "skippedAtSender": skipped, "rows": rows,
            "summary": ops["summary"]([(row["status"], row["elapsedMs"], row["bytes"]) for row in rows], elapsed)}


def observe(ops, manifest, seconds, period_ms, worker):
    mapping, container = active_replicas(ops, manifest)
    proc = subprocess.Popen(
        ["docker", "exec", "-i", "-w", "/app/apps/api", container, "node", "-e", OBSERVER,
         manifest["databaseIdentity"], str(period_ms), str((seconds + 12) * 1000), json.dumps(mapping)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", bufsize=1,
    )
    controls = queue.Queue()
    samples = []

    def receive():
        try:
            for line in proc.stdout:
                received = epoch_ms()
                row = json.loads(line)
                if row["kind"] == "sample":
                    samples.append(row)
                else:
                    controls.put((row, received))
        finally:
            controls.put(({"kind": "ended"}, epoch_ms()))

    def command(value):
        proc.stdin.write(value + "\n")
        proc.stdin.flush()

    def expect(kind):
        result, at = controls.get(timeout=8)
        if result["kind"] != kind:
            raise RuntimeError(f"PostgreSQL wait observer failed before {kind}")
        return result, at

    reader = threading.Thread(target=receive, daemon=True)
    reader.start()
    try:
        expect("ready")
        clocks = []
        for _ in range(5):
            sent = epoch_ms()
            command("ping")
            pong, received = expect("pong")
            clocks.append((received - sent, pong["serverAt"] - (sent + received) / 2))
        round_trip, offset = min(clocks)
        command("start")
        expect("started")
        workload = worker()
    finally:
        if proc.poll() is None:
            try:
                command("stop")
            except BrokenPipeError:
                pass
        proc.stdin.close()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        reader.join(timeout=5)
        proc.stdout.close()
    if proc.returncode != 0 or not samples or reader.is_alive():
        raise RuntimeError("PostgreSQL wait observer did not produce a complete bounded window")
    return summarize(workload, samples, offset, round_trip)


def summarize(workload, samples, offset, round_trip):
    wait_counts = Counter()
    commits = {}
    lease_transactions = set()
    for sample in samples:
        for state in sample["rows"]:
            if state["state"] != "idle":
                wait_counts[(state["replica"], state["shape"], state["state"],
                             state["waitType"] or "None", state["waitEvent"] or "None")] += 1
            if state["shape"] in ("migration-lease-table", "migration-package-lock", "migration-advisory-try"):
                if state["xactAt"] is not None:
                    lease_transactions.add((state["pid"], state["xactAt"]))
            if state["shape"] != "commit" or state["queryAt"] is None:
                continue
            key = state["pid"], state["queryAt"]
            event = commits.setdefault(key, {"pid": state["pid"], "replica": state["replica"],
                                            "queryAt": state["queryAt"], "waitSamples": Counter(),
                                            "lastActiveSampleAt": None, "completedAt": None, "xactAt": None})
            if state["state"] == "idle":
                event["completedAt"] = state["stateAt"]
            else:
                event["xactAt"] = state["xactAt"]
                event["lastActiveSampleAt"] = sample["serverAt"]
                event["waitSamples"][f"{state['waitType'] or 'None'}/{state['waitEvent'] or 'None'}"] += 1
    matching = defaultdict(list)
    for event in commits.values():
        event["sampledInLeaseTransaction"] = (event["pid"], event["xactAt"]) in lease_transactions
        end = event["completedAt"] or event["lastActiveSampleAt"]
        if end is None:
            continue
        event["completedElapsedMs"] = None if event["completedAt"] is None else end - event["queryAt"]
        event["activeSampleElapsedMs"] = (
            None if event["lastActiveSampleAt"] is None else max(0, event["lastActiveSampleAt"] - event["queryAt"])
        )
        hits = [index for index, request in enumerate(workload["rows"])
                if request["startAt"] + offset - round_trip / 2 <= end
                and request["endAt"] + offset + round_trip / 2 >= event["queryAt"]]
        if hits:
            event["overlappingQuotes"] = hits
            matching[event["replica"]].append(event)
    return {**workload, "clockCalibration": {"bestRoundTripMs": round_trip, "postgresMinusHostMs": offset},
            "sampleCount": len(samples), "waitCounts": [list(key) + [count] for key, count in wait_counts.most_common()],
            "commitsOverlappingQuotes": matching, "samples": samples}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=12, choices=range(5, 46), metavar="5..45")
    parser.add_argument("--rate", type=int, default=2, choices=(1, 2, 4, 6, 8))
    parser.add_argument("--concurrency", type=int, default=2, choices=range(1, 9), metavar="1..8")
    parser.add_argument("--rounds", type=int, default=2, choices=(1, 2, 3))
    parser.add_argument("--period-ms", type=int, default=20, choices=(10, 20, 40, 100))
    parser.add_argument("--mode", default="mixed", choices=("mixed", "plain", "tax"))
    args = parser.parse_args()
    ops = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
    with ops["certification_exclusion"]():
        run(args, ops)


def run(args, ops):
    cfg, manifest = ops["access"]()
    ops["safe_provider_packages"]()
    token = ops["login"](cfg, "customer")
    payload = {"shippingAddress": ADDRESS}
    warm = ops["checked"](ops["SHOP"], "/api/v1/checkout/quote", "POST", payload, token)["data"]
    shipping = next(item["id"] for item in warm["shippingOptions"]
                    if item["providerSlug"] == "free-shipping" and item["amountMinor"] == 0)
    taxed = {**payload, "shippingOptionId": shipping}
    phases = [("plain", payload), ("tax", taxed)]
    settings = json.loads(ops["sql"]("""
      SELECT json_object_agg(name, setting) FROM pg_settings WHERE name IN
       ('fsync', 'synchronous_commit', 'synchronous_standby_names', 'wal_sync_method',
        'full_page_writes', 'track_io_timing', 'track_wal_io_timing')
    """))
    cohorts = []
    for round_no in range(1, args.rounds + 1):
        ordered = phases if round_no % 2 else list(reversed(phases))
        for name, body in ordered:
            if args.mode != "mixed" and name != args.mode:
                continue
            before = ops["stats"]()
            data = observe(ops, manifest, args.seconds, args.period_ms,
                           lambda: run_quotes(ops, token, body, args.seconds, args.rate, args.concurrency))
            after = ops["stats"]()
            cohorts.append({"cohort": name, "round": round_no, "before": before, "after": after, **data})
    _, final_manifest = ops["access"]()
    if final_manifest["source"] != manifest["source"]:
        raise RuntimeError("B deployment changed during the samples")
    ops["write_result"]("checkout-commit-waits", {
        "source": manifest["source"], "databaseIdentity": manifest["databaseIdentity"],
        "apiImages": {role: manifest["services"][role]["imageId"] for role in ("api-1", "api-2")},
        "arguments": vars(args), "postgresDurability": settings, "cohorts": cohorts,
        "limitations": [
            "Wait counts are sampled observations, not exact wait durations; short queries and waits may be missed.",
            "Completed commit durations are captured only when a recent COMMIT remains visible on the backend.",
            "Quote association is temporal, not a request ID; concurrent requests and periodic Core SQL may overlap.",
            "Lease stages include acquisition, SQL, and application overhead; the client-side pool queue is not directly visible.",
            "Observer timing bounds are approximate; Linux pressure describes the Docker VM, not all Windows processes.",
            "No SQL logging, pool, durability, or PostgreSQL configuration was changed.",
        ],
    })


if __name__ == "__main__":
    main()
