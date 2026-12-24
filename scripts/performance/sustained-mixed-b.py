"""Pair sustained foreground-only and QA Worker load on Environment B."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait
import http.client
import json
from pathlib import Path
import re
import runpy
import sys
import threading
import time


HERE = Path(__file__).resolve().parent
CAPACITY = runpy.run_path(str(HERE / "capacity-b.py"))
WORKER = runpy.run_path(str(HERE / "active-worker-b.py"))
FIXTURE = runpy.run_path(str(HERE / "worker-qa-b.py"))
OPS = CAPACITY["OPS"]
RATES = {"storefront": 12, "checkout": 3, "admin": 1}
ADMIN_READS = ("/api/v1/admin/orders/stats", "/api/v1/admin/orders?limit=50&page=400")
TASKS_PER_BATCH = 18
BATCH_PERIOD = 3
DRAIN_SECONDS = 35
GATEWAY_SETTLE_SECONDS = 12  # Allow for a lost reply after the five-second client timeout.
ACTIVE_QUEUE = """SELECT count(*) FROM plugin_tasks WHERE status IN ('PENDING','RUNNING','PAUSED');"""


class Client(CAPACITY["Client"]):
    def __init__(self, customer, admin, shipping):
        super().__init__(customer, shipping)
        self.admin = admin
        self.route = FIXTURE["PREFIX"] + f"/plugin/{FIXTURE['SLUG']}/api/enqueue"

    def send(self, flow, sequence, due, prefix):
        if flow in ("checkout", "storefront"):
            reply, lag = super().request(flow, sequence, due, .075)
            return reply, lag, [], 0
        started = time.monotonic()
        lag = (started - due) * 1000
        if lag > (450 if flow == "worker" else 75):
            return None, lag, [], 0
        peer = getattr(self.local, "admin_peer", None)
        if peer is None:
            peer = OPS["LocalEdge"](OPS["ADMIN"], OPS["PORT"], timeout=5, context=self.tls)
            self.local.admin_peer = peer
            self.connections.append(peer)
        ids, rejected, malformed = [], 0, False
        try:
            if flow == "admin":
                code, ms, body = OPS["request"](OPS["ADMIN"], ADMIN_READS[sequence % len(ADMIN_READS)],
                                                token=self.admin, connection=peer)
            else:
                payload = {"key": f"perf-qa-{prefix}-{sequence:05d}", "count": TASKS_PER_BATCH}
                code, ms, body = OPS["request"](OPS["ADMIN"], self.route, "POST", payload, self.admin, peer)
                if code == 202:
                    try:
                        result = json.loads(body)
                        ids, rejected = result["taskIds"], result["rejected"]
                        if (not isinstance(ids, list) or not all(isinstance(x, str) for x in ids)
                                or type(rejected) is not int or rejected < 0
                                or len(ids) + rejected != TASKS_PER_BATCH):
                            raise ValueError("Invalid task admission response")
                    except (KeyError, TypeError, ValueError):
                        ids, rejected, malformed = [], TASKS_PER_BATCH, True
                else:
                    rejected = TASKS_PER_BATCH
            return (0 if malformed else code, ms, len(body), time.monotonic()), lag, ids, rejected
        except (OSError, http.client.HTTPException):
            peer.close()
            self.local.admin_peer = None
            return ((0, (time.monotonic() - started) * 1000, 0, time.monotonic()), lag, [],
                    TASKS_PER_BATCH if flow == "worker" else 0)


def redis_sample(container):
    start = time.monotonic()
    raw = OPS["output"]("docker", "exec", "-i", container, "redis-cli", "--raw",
                        text="PING\nINFO stats\nINFO clients\nINFO memory\nINFO latencystats\n", timeout=6)
    lines = raw.splitlines()
    if not lines or lines[0].strip() != "PONG" or "(error)" in raw or not any(
            line.startswith("total_commands_processed:") for line in lines):
        raise RuntimeError("B Redis did not return its read-only probe")
    counters = {"total_commands_processed", "instantaneous_ops_per_sec", "connected_clients",
                "blocked_clients", "used_memory", "used_memory_peak", "keyspace_hits", "keyspace_misses",
                "evicted_keys", "rejected_connections", "total_error_replies"}
    return {"at": OPS["now"](), "probeRoundTripMsIncludingDockerExec": round((time.monotonic() - start) * 1000, 3),
            "counters": {k: int(v) for k, v in (line.split(":", 1) for line in lines if ":" in line)
                         if k in counters},
            "commandLatencyUsSinceRedisStatsReset": {
                k.removeprefix("latency_percentiles_usec_"): v
                for k, v in (line.split(":", 1) for line in lines if ":" in line)
                if k.startswith("latency_percentiles_usec_")}}


def scheduled(seconds, mixed):
    arrivals = [(i / rate, flow, i) for flow, rate in RATES.items() for i in range(rate * seconds)]
    if mixed:
        arrivals.extend((i * BATCH_PERIOD, "worker", i) for i in range(seconds // BATCH_PERIOD))
    return sorted(arrivals)


def service_health(residence):
    raw = OPS["output"]("docker", "inspect", "--format", "{{.Id}} {{.State.Health.Status}}",
                        *(entry["containerId"] for entry in residence.values()), timeout=7)
    statuses = dict(line.split() for line in raw.splitlines())
    return {role: statuses.get(entry["containerId"], "missing") for role, entry in residence.items()}


def drain(installation, prefix, admissions, rejected, boots, started, uncertain=False):
    deadline = time.monotonic() + DRAIN_SECONDS
    quiet_until = time.monotonic() + GATEWAY_SETTLE_SECONDS if uncertain else 0
    probe_ops = OPS | {"sql": lambda query: OPS["sql"](query, timeout=min(4, max(.1, deadline - time.monotonic())))}
    last_progress = None
    probe_errors = []
    rows = None
    while time.monotonic() < deadline:
        try:
            last_progress = WORKER["progress"](probe_ops, installation, prefix)
            pending = sum(n for status, n in last_progress["counts"].items() if status not in WORKER["TERMINAL"])
            if (not pending and time.monotonic() >= quiet_until) or deadline - time.monotonic() <= 5:
                rows = WORKER["stored_tasks"](probe_ops, installation, prefix)
                if time.monotonic() >= quiet_until and all(r["status"] in WORKER["TERMINAL"] for r in rows):
                    break
        except Exception as error:
            probe_errors.append(type(error).__name__)
        time.sleep(max(0, min(.5, deadline - time.monotonic())))
    if rows is None:
        return {"batchPrefix": prefix, "acknowledgedTasks": len(admissions), "rejectedOrUnacknowledged": rejected,
                "storedTasks": None, "successes": None, "queueAfterDrain": last_progress,
                "outstandingTaskIds": None, "drainProbeErrors": dict(Counter(probe_errors)),
                "admissionAccountingMatches": False}, False
    succeeded = [row for row in rows if row["status"] == "SUCCEEDED" and row["result"] == {"completed": True}]
    roles = Counter(boots.get(row["worker"], "unknown") for row in succeeded)
    invalid = sum(row["executions"] != 1 or row["executionSequence"] != 1 or row["attemptsCharged"] != 1 for row in rows)
    stored_ids = {row["id"] for row in rows}
    acknowledged_ids = set(admissions)
    outstanding = [row["id"] for row in rows if row["status"] not in WORKER["TERMINAL"]]
    accounted = len(rows) == len(admissions) == len(acknowledged_ids) and stored_ids == acknowledged_ids
    inventory = {"acknowledgedTasks": len(admissions), "rejectedOrUnacknowledged": rejected, "storedTasks": len(rows),
                 "terminalStatuses": dict(Counter(row["status"] for row in rows)), "successes": len(succeeded),
                 "discoveryMs": WORKER["summary"]([row["discoveryMs"] for row in succeeded if row["discoveryMs"] is not None]),
                 "claimToFinishMs": WORKER["summary"]([row["processingMs"] for row in succeeded if row["processingMs"] is not None]),
                 "workerCompletions": dict(roles), "multipleOrMissingAttempts": invalid,
                 "observedDrainMsIncludingLastPoll": round(1000 * (time.monotonic() - started), 3),
                 "queueAfterDrain": last_progress, "admissionAccountingMatches": accounted}
    if uncertain or outstanding or not accounted or probe_errors:
        inventory.update({"batchPrefix": prefix, "outstandingTaskIds": outstanding,
                          "unacknowledgedStoredTaskIds": sorted(stored_ids - acknowledged_ids),
                          "acknowledgedTaskIdsNotFound": sorted(acknowledged_ids - stored_ids),
                          "unacknowledgedAdmissionWindow": uncertain, "drainProbeErrors": dict(Counter(probe_errors))})
    return inventory, (accounted and not invalid and len(succeeded) == len(rows) and "unknown" not in roles)


def window(args, prefix, mixed, client, host, baseline, residence, boots, installation, evidence=None):
    stop = threading.Event()
    observed, guards = [], []
    started_at, started = OPS["now"](), time.monotonic()
    end = started + args.seconds
    probe_ops = OPS | {"sql": lambda query: OPS["sql"](query, timeout=4)}

    def monitor():
        while not stop.is_set():
            sample = {}
            try:
                sample["postgres"] = CAPACITY["read_db_waits"](residence["postgres"]["containerId"])
                sample["redis"] = redis_sample(residence["redis"]["containerId"])
                sample["queue"] = WORKER["progress"](probe_ops, installation, prefix)
                sample["resources"] = host.sample()
                sample["health"] = service_health(residence)
                reason = host.guard(baseline, sample["resources"])
                if any(state != "healthy" for state in sample["health"].values()):
                    reason = reason or "environment-b-service-unhealthy"
                if sample["queue"]["oldestDueMs"] > 4500 or sample["queue"]["duePending"] > 30:
                    reason = reason or "worker-backlog-bound"
            except Exception as error:
                reason = "monitor-unavailable:" + type(error).__name__
            observed.append(sample)
            if reason:
                guards.append(reason)
                stop.set()
                return
            stop.wait(args.sample_seconds)

    observer = threading.Thread(target=monitor, daemon=True)
    observer.start()
    flows = (*RATES, "worker") if mixed else tuple(RATES)
    rows, lags, drops = ({flow: [] for flow in flows}, {flow: [] for flow in flows},
                         {flow: Counter() for flow in flows})
    pending, admissions = {}, []
    rejected = completed = failed = 0
    candidate_reason = None
    failure = None
    uncertain = False

    def record_failure(error):
        nonlocal failure
        if failure is None:
            failure = error
        stop.set()

    def reap():
        nonlocal completed, failed, rejected, uncertain
        for future in list(pending):
            if not future.done():
                continue
            flow = pending.pop(future)
            try:
                reply, lag, ids, unacknowledged = future.result()
            except BaseException as error:  # Preserve the first failure while collecting other admissions.
                if flow == "worker":
                    uncertain = True
                    rejected += TASKS_PER_BATCH
                record_failure(error)
                continue
            lags[flow].append(lag)
            if reply is None:
                drops[flow]["executorLate"] += 1
            else:
                rows[flow].append(reply)
                if flow == "worker":
                    admissions.extend(ids)
                    rejected += unacknowledged
                    uncertain |= bool(unacknowledged and (reply[0] == 0 or reply[0] >= 500 or reply[0] == 202))
                else:
                    completed += 1
                    failed += not 200 <= reply[0] < 300

    measurement_end = started
    try:
        with ThreadPoolExecutor(max_workers=args.inflight) as front, ThreadPoolExecutor(max_workers=1) as enqueue:
            try:
                for offset, flow, sequence in scheduled(args.seconds, mixed):
                    due = started + offset
                    if stop.wait(max(0, due - time.monotonic())):
                        break
                    reap()
                    if stop.is_set():
                        break
                    if rejected or sum(drops.get("worker", {}).values()):
                        candidate_reason = "worker-admission-or-sender-bound"
                        break
                    if failed >= 5 and failed / completed >= .05:
                        candidate_reason = "sustained-foreground-errors"
                        break
                    if sum(sum(v.values()) for v in drops.values()) >= 8 and sum(
                            sum(v.values()) for v in drops.values()) > .10 * max(1, completed):
                        candidate_reason = "sender-drop-budget"
                        break
                    is_worker = flow == "worker"
                    lateness = time.monotonic() - due
                    active = sum((kind == "worker") == is_worker for kind in pending.values())
                    cap = 1 if is_worker else args.inflight
                    if time.monotonic() >= end or lateness > (.45 if is_worker else .075):
                        drops[flow]["dispatchLate"] += 1
                    elif active >= cap:
                        drops[flow]["inflightLimit"] += 1
                    else:
                        pool = enqueue if is_worker else front
                        pending[pool.submit(client.send, flow, sequence, due, prefix)] = flow
                if not candidate_reason:
                    stop.wait(max(0, end - time.monotonic()))
            except BaseException as error:
                record_failure(error)
            finally:
                measurement_end = min(end, time.monotonic())
                stop.set()
                wait(list(pending))
    except BaseException as error:
        record_failure(error)
    finally:
        # Executor teardown has settled outstanding requests even after interrupted waits.
        try:
            reap()
        except BaseException as error:
            record_failure(error)
        stop.set()
        try:
            observer.join()
        except BaseException as error:
            record_failure(error)
    elapsed = max(.001, measurement_end - started)
    try:
        worker_result, healthy = drain(installation, prefix, admissions, rejected, boots, measurement_end, uncertain)
    except BaseException as error:
        record_failure(error)
        worker_result, healthy = {"batchPrefix": prefix, "acknowledgedTasks": len(admissions),
                                  "successes": None, "outstandingTaskIds": None,
                                  "drainError": type(error).__name__}, False
    streams = {}
    offered_rates = RATES | ({"worker": 1 / BATCH_PERIOD} if mixed else {})
    for flow, rate in offered_rates.items():
        target = args.seconds // BATCH_PERIOD if flow == "worker" else rate * args.seconds
        replies = rows[flow]
        successes = sum(200 <= x[0] < 300 and x[3] <= measurement_end for x in replies)
        streams[flow] = {**OPS["summary"]([x[:3] for x in replies], elapsed), "targetRps": rate,
                         "targetArrivals": target, "unofferedArrivals": target - len(replies) - sum(drops[flow].values()),
                         "dropped": dict(drops[flow]), "sustainedSuccessfulRps": round(successes / elapsed, 3),
                         "senderLagP95Ms": CAPACITY["percentile"](lags[flow], .95)}
    reason = (guards[0] if guards else None) or candidate_reason
    if not reason and any((v["errorRate"] or 0) > .01 or sum(v["dropped"].values()) > .02 * v["targetArrivals"]
                          for f, v in streams.items() if f != "worker"):
        reason = "foreground-quality-guard"
    if not reason and (rejected or sum(drops.get("worker", {}).values())):
        reason = "worker-admission-or-sender-bound"
    if not healthy:
        reason = reason or "worker-accounting-or-drain-failed"
    step = {"mode": "foreground-with-worker" if mixed else "foreground-only",
            "startedAt": started_at, "activeSeconds": round(elapsed, 3), "streams": streams,
            "worker": worker_result, "workerInvariantsPassed": healthy, "samples": observed, "stopReason": reason}
    if failure is not None:
        step["dispatchError"] = type(failure).__name__
        step["stopReason"] = "aborted:" + type(failure).__name__
    if evidence is not None:
        evidence.update(step)
    if failure is not None:
        raise failure.with_traceback(failure.__traceback__)
    return step


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--batch", required=True, help="New batch identifier; never reused")
    cli.add_argument("--seconds", type=int, default=90, help="Nominal duration of each window, 75–180 in multiples of 3")
    cli.add_argument("--inflight", type=int, choices=range(4, 17), default=12)
    cli.add_argument("--sample-seconds", type=int, choices=range(5, 21), default=6)
    cli.add_argument("--start", choices=("control", "worker"), default="control")
    args = cli.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,25}", args.batch) or not 75 <= args.seconds <= 180 or args.seconds % 3:
        cli.error("Require a new 3–25 character batch and a 75–180 second window divisible by 3")

    with OPS["certification_exclusion"]():
        _, config, manifest = FIXTURE["scope"]()
        residents = CAPACITY["resident_images"](manifest)
        plugins = OPS["safe_provider_packages"]()
        fixture, namespace = FIXTURE["fixture_state"](OPS)
        if (not fixture or fixture["version"] != "1.2.0" or not fixture["enabled"]
                or not re.fullmatch(r"[A-Za-z0-9-]+", fixture["id"])):
            raise RuntimeError("Expected the installed and enabled approved QA fixture")
        installation = fixture["id"]
        if WORKER["stored_tasks"](OPS, installation, args.batch) or int(OPS["sql"](ACTIVE_QUEUE)):
            raise RuntimeError("Existing batch or active tasks would contaminate this run")
        boots = WORKER["boot_roles"](OPS)
        host = CAPACITY["HostResources"]()
        baseline = host.sample()
        result = {"source": manifest["source"], "proxySource": manifest.get("proxySource"),
                  "databaseIdentity": manifest["databaseIdentity"], "imageProvenance": residents,
                  "plugins": plugins, "namespace": namespace["schemaName"], "qaVersion": fixture["version"],
                  "qaHash": fixture["zipHash"], "workerBootIdentities": boots, "batch": args.batch,
                  "foregroundRps": RATES, "workerTasksPerSecond": TASKS_PER_BATCH // BATCH_PERIOD,
                  "requestedWindowSeconds": args.seconds, "entries": [], "hostBaseline": baseline,
                  "stopReason": host.guard(baseline, baseline),
                  "limits": ["Two alternating pairs on the same runtime; no observer SQL logging.",
                             "Observed drain includes polling and final gateway completion.",
                             "Redis command percentiles are process lifetime figures; probe RTT includes Docker exec.",
                             "Single QA installation tests duplicate execution and replica distribution, not tenant fairness."]}
        failed = False
        try:
            if not result["stopReason"]:
                customer, admin = OPS["login"](config, "customer"), OPS["login"](config, "admin")
                quote_path = "/api/v1/checkout/quote"
                warm = OPS["checked"](OPS["SHOP"], quote_path, "POST", {"shippingAddress": CAPACITY["ADDRESS"]}, customer)["data"]
                shipping = next(x["id"] for x in warm["shippingOptions"]
                                if x["providerSlug"] == "free-shipping" and x["amountMinor"] == 0)
                OPS["checked"](OPS["SHOP"], quote_path, "POST",
                               {"shippingAddress": CAPACITY["ADDRESS"], "shippingOptionId": shipping}, customer)
                for path in CAPACITY["SHOP_LISTS"]:
                    OPS["checked"](OPS["SHOP"], path)
                for path in ADMIN_READS:
                    OPS["checked"](OPS["ADMIN"], path, token=admin)
                for index in range(4):
                    mixed = bool(index % 2) == (args.start == "control")
                    if (CAPACITY["resident_images"](manifest) != residents or OPS["safe_provider_packages"]() != plugins
                            or WORKER["boot_roles"](OPS) != boots or int(OPS["sql"](ACTIVE_QUEUE))):
                        result["stopReason"] = "runtime-or-queue-changed"
                        break
                    client = Client(customer, admin, shipping)
                    entry = {}
                    try:
                        step = window(args, f"{args.batch}-{index}", mixed, client, host, baseline, residents, boots,
                                      installation, entry)
                    except BaseException:
                        try:
                            client.close()
                        except Exception:
                            pass  # The dispatch/drain exception is the one to report.
                        raise
                    else:
                        client.close()
                    finally:
                        if entry:
                            result["entries"].append(entry)
                    print(f"{step['mode']}: {step['activeSeconds']}s, Worker successes {step['worker']['successes']}, stop={step['stopReason']}",
                          flush=True)
                    if not step["workerInvariantsPassed"]:
                        raise RuntimeError("QA Worker accounting, final result or uniqueness failed")
                    if step["stopReason"]:
                        result["stopReason"] = step["stopReason"]
                        break
                if not result["stopReason"]:
                    result["stopReason"] = "configured-windows-completed"
        except BaseException as error:
            failed = True
            result["stopReason"] = result["stopReason"] or "aborted:" + type(error).__name__
            raise
        finally:
            try:
                OPS["write_result"]("sustained-mixed-b", result)
            except Exception as error:
                if not failed:
                    raise
                print("Unable to write sustained mixed-load evidence: " + type(error).__name__, file=sys.stderr)
    return 0 if result["stopReason"] == "configured-windows-completed" else 2


if __name__ == "__main__":
    raise SystemExit(main())
