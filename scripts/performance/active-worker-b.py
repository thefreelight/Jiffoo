"""Sustained, bounded real Worker benchmark using the retained B QA plugin."""
import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import http.client
import json
import math
from pathlib import Path
import re
import runpy
import ssl
import subprocess
import threading
import time
import uuid

utc = lambda: dt.datetime.now(dt.timezone.utc)
TERMINAL = {"SUCCEEDED", "FAILED", "CANCELLED"}


def percentile(values, q):
    return round(sorted(values)[math.ceil(q * len(values)) - 1], 3) if values else None


def summary(values):
    return {name: percentile(values, q) for name, q in (("p50", .5), ("p95", .95), ("p99", .99), ("max", 1))}


def boot_roles(ops):
    hosts = {ops["output"]("docker", "inspect", "--format", "{{.Config.Hostname}}", ops["container"](role)): role
             for role in ("worker-1", "worker-2")}
    rows = ops["sql"]('SELECT "bootNonce",hostname FROM core_processes WHERE kind=\'worker\' AND state=\'LIVE\';').splitlines()
    mapped = {nonce: hosts[host] for nonce, host in (row.split("|") for row in rows) if host in hosts}
    if set(mapped.values()) != {"worker-1", "worker-2"} or len(mapped) != 2:
        raise RuntimeError("Expected one LIVE boot identity for each B Worker")
    return mapped


def stored_tasks(ops, installation, batch):
    return json.loads(ops["sql"](f"""SELECT COALESCE(json_agg(r),'[]') FROM (
      SELECT t.id, t.status, t.result, t."executionSequence", t."attemptsCharged",
        extract(epoch FROM t."runAt") AS "dueEpoch",
        extract(epoch FROM t."finishedAt") AS "finishedEpoch",
        round(1000*extract(epoch FROM t."startedAt"-t."runAt"),3) AS "discoveryMs",
        round(1000*extract(epoch FROM t."finishedAt"-t."startedAt"),3) AS "processingMs",
        (SELECT count(*) FROM plugin_task_attempts WHERE "taskId"=t.id) AS executions,
        (SELECT a."bootNonce" FROM plugin_task_attempts a WHERE a."taskId"=t.id ORDER BY a."executionSequence" LIMIT 1) AS worker
      FROM plugin_tasks t WHERE t."installationId"='{installation}'
        AND starts_with(t."idempotencyKey",'perf-qa-{batch}-') ORDER BY t."createdAt") r;"""))


def progress(ops, installation, batch):
    return json.loads(ops["sql"](f"""SELECT json_build_object(
      'counts',(SELECT COALESCE(json_object_agg(status,total),'{{}}') FROM (
        SELECT status,count(*) AS total FROM plugin_tasks WHERE "installationId"='{installation}'
        AND starts_with("idempotencyKey",'perf-qa-{batch}-') GROUP BY status) a),
      'oldestDueMs',(SELECT COALESCE(round(1000*extract(epoch FROM clock_timestamp()-min("runAt"))),0)
        FROM plugin_tasks WHERE "installationId"='{installation}' AND status='PENDING'
        AND "nextAttemptAt"<=statement_timestamp()
        AND starts_with("idempotencyKey",'perf-qa-{batch}-')),
      'duePending',(SELECT count(*) FROM plugin_tasks WHERE "installationId"='{installation}' AND status='PENDING'
        AND "nextAttemptAt"<=statement_timestamp() AND starts_with("idempotencyKey",'perf-qa-{batch}-')),
      'waits',(SELECT COALESCE(json_agg(w),'[]') FROM (
        SELECT wait_event_type,wait_event,count(*) FROM pg_stat_activity
        WHERE pid<>pg_backend_pid() AND datname=current_database() AND state='active' GROUP BY 1,2) w));"""))


def host_quiet(ops):
    if any(re.search(r"\bdocker(\.exe)?\s+(?:build|buildx\s+build)\b", line, re.I)
           for line in ops["output"]("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name='docker.exe'\" | ForEach-Object CommandLine").splitlines()):
        raise RuntimeError("An unrelated Docker build is active")


def host_resources(ops):
    # Read shared service counters; all actual load is confined to B.
    project = "jiffoo-performance"
    rows = []
    for line in ops["output"]("docker", "stats", "--no-stream", "--format", "{{json .}}").splitlines():
        r = json.loads(line)
        rows.append({"role": r["Name"], "bOwned": r["Name"].startswith(project + "-"),
                     "cpuPercent": r["CPUPerc"], "memory": r["MemUsage"], "memoryPercent": r["MemPerc"]})
    return rows


def executions(ops, roles, start, end):
    keys = {"jf:" + base64.urlsafe_b64encode(uuid.UUID(nonce).bytes).decode().rstrip("=") + ":": role
            for nonce, role in roles.items()}
    result = subprocess.run(["docker", "logs", "--since", start.isoformat(), "--until", end.isoformat(),
                             ops["container"]("postgres")], capture_output=True, text=True, encoding="utf-8", check=True, timeout=30)
    counts = Counter()
    for line in (result.stdout + "\n" + result.stderr).splitlines():
        m = re.search(r"app=(\S+) .*?duration:\s*[\d.]+ ms\s+(?:statement:|execute[^:]*:)", line)
        if m:
            for prefix, role in keys.items():
                if m[1].startswith(prefix):
                    counts[role] += 1
    span = (end - start).total_seconds()
    return {role: {"executions": counts[role], "perSecond": round(counts[role] / span, 3)} for role in sorted(roles.values())}


def run(rates, seconds, batch):
    qa = runpy.run_path(str(Path(__file__).with_name("worker-qa-b.py")))
    ops, cfg, provenance = qa["scope"]()
    item, namespace = qa["fixture_state"](ops)
    if not item or not item["enabled"] or not re.fullmatch(r"[A-Za-z0-9-]+", item["id"]):
        raise RuntimeError("Expected the exact enabled persistent QA instance")
    install_id = item["id"]
    if stored_tasks(ops, install_id, batch):
        raise RuntimeError("A benchmark batch must have a new identifier")
    if int(ops["sql"]("SELECT count(*) FROM plugin_tasks WHERE status IN ('PENDING','RUNNING','PAUSED');")):
        raise RuntimeError("Existing active plugin tasks would contaminate the benchmark")
    roles = boot_roles(ops)
    for role in roles.values():
        image = ops["output"]("docker", "inspect", "--format", "{{.Image}}", ops["container"](role))
        if image != provenance["services"][role]["imageId"]:
            raise RuntimeError("Worker runtime image differs from the saved provenance")
    admin = ops["login"](cfg, "admin")
    host = ops["ADMIN"]
    route = qa["PREFIX"] + f"/plugin/{qa['SLUG']}/api/enqueue"
    tls = ssl.create_default_context(cafile=ops["SITE"] / "edge.crt")
    local = threading.local()
    created_connections = []

    def submit(key, count):
        if not hasattr(local, "connection"):
            local.connection = ops["LocalEdge"](host, ops["PORT"], context=tls, timeout=8)
            created_connections.append(local.connection)
        try:
            code, ms, body = ops["request"](host, route, "POST", {"key": "perf-qa-" + key, "count": count},
                                            admin, connection=local.connection)
            parsed = json.loads(body)
            error = parsed.get("error")
            return (code, ms, parsed["taskIds"] if code == 202 else [],
                    error.get("code") if isinstance(error, dict) else error, parsed["rejected"] if code == 202 else count)
        except (OSError, ValueError, http.client.HTTPException):
            local.connection.close()
            return 0, 0, [], "client-error", count

    def run_step(rate, idx, pool, resources_before):
        prefix = f"{batch}-{idx}"
        clocks = []
        for _ in range(2):
            a = time.time()
            db_epoch = float(ops["sql"]("SELECT extract(epoch FROM statement_timestamp());"))
            b = time.time()
            clocks.append((b - a, db_epoch - (a + b) / 2))
        clock_roundtrip, clock_offset = min(clocks)
        started_wall = utc()
        start = time.monotonic()
        futures = []
        records = []
        dropped = 0
        next_sample = 0
        rest = []
        stop = None
        during = None
        with ThreadPoolExecutor(max_workers=2) as monitor:
            sample = None
            for i in range(seconds // 3):
                due = start + i * 3
                time.sleep(max(0, due - time.monotonic()))
                if sample and sample.done():
                    last = sample.result()
                    rest.append(last)
                    sample = None
                    if last["oldestDueMs"] > 4500 or last["duePending"] > 30:
                        stop = "Worker backlog bound reached"
                        break
                if i >= next_sample and sample is None:
                    sample = monitor.submit(progress, ops, install_id, prefix)
                    next_sample = i + 1
                if i >= seconds // 6 and during is None:
                    during = monitor.submit(host_resources, ops)
                done = [f for f in futures if f.done()]
                records.extend(f.result() for f in done)
                futures = [f for f in futures if not f.done()]
                if any(r[4] for r in records):
                    stop = "Admission service error or rate limit"
                    break
                if time.monotonic() - due > .4 or len(futures) >= 6:
                    dropped += rate * 3
                    if dropped >= rate * 3:
                        stop = "Load sender admission bound reached"
                        break
                else:
                    futures.append(pool.submit(submit, f"{prefix}-{i:05d}", rate * 3))
            if sample:
                rest.append(sample.result())
        if not stop:
            time.sleep(max(0, start + seconds - time.monotonic()))
        offered_end = utc()
        records.extend(f.result() for f in futures)
        deadline = time.monotonic() + 35
        while True:
            rows = stored_tasks(ops, install_id, prefix)
            if all(t["status"] in TERMINAL for t in rows):
                break
            if time.monotonic() >= deadline:
                stop = "Worker drain deadline reached"
                break
            time.sleep(.5)
        finished = utc()
        passed = [t for t in rows if t["status"] == "SUCCEEDED" and t["result"] == {"completed": True}]
        attempts = [t for t in rows if t["executions"] != 1 or t["executionSequence"] != 1 or t["attemptsCharged"] != 1]
        codes = Counter(row[0] for row in records)
        errors = Counter(str(row[3])[:96] for row in records if row[0] != 202)
        by_role = Counter(roles.get(t["worker"], "unknown") for t in passed)
        bad_execution = bool(len(passed) != len(rows) or attempts or "unknown" in by_role)
        admitted = [identifier for row in records for identifier in row[2]]
        unaccounted = len(admitted) != len(rows) or set(admitted) != {r["id"] for r in rows}
        if bad_execution or unaccounted:
            stop = stop or "Task accounting, result or execution invariant failed"
        if any(r[4] for r in records):
            stop = stop or "Some admissions did not succeed"
        elapsed = (offered_end - started_wall).total_seconds()
        end_epoch = offered_end.timestamp() + clock_offset
        finished_before = sum(t["finishedEpoch"] <= end_epoch for t in passed)
        last_finished = max((t["finishedEpoch"] for t in passed), default=end_epoch)
        resources = host_resources(ops)
        active_resources = during.result() if during else []
        outside_peak = max((float(r["cpuPercent"].rstrip("%")) for r in resources + active_resources if not r["bOwned"]), default=0)
        outside_initial = max((float(r["cpuPercent"].rstrip("%")) for r in resources_before if not r["bOwned"]), default=0)
        if outside_peak >= 90 and outside_peak - outside_initial >= 35:
            stop = stop or "Observed unrelated container CPU increase; no escalation"
        return {"offeredRps": rate, "configuredSeconds": seconds, "offeredWindowSeconds": elapsed,
                "start": started_wall.isoformat(), "offeredEnd": offered_end.isoformat(), "observedDrainedAt": finished.isoformat(),
                "httpCodes": dict(codes), "errorCodes": dict(errors), "senderDrops": dropped,
                "gatewayBatches": len(records), "rejectedTasks": sum(r[4] for r in records), "databaseTaskCount": len(rows),
                "succeeded": len(passed), "terminalStatuses": dict(Counter(t["status"] for t in rows)),
                "succeededDuringOffer": finished_before, "sustainedSuccessfulPerSecond": round(finished_before / elapsed, 3),
                "backlogClearanceMs": round(max(0, last_finished - end_epoch) * 1000, 3),
                "databaseClockBoundaryUncertaintyMs": round(clock_roundtrip * 500, 3),
                "batchAdmissionMs": summary([ms for code, ms, _, _, _ in records if code == 202]),
                "discoveryMs": summary([t["discoveryMs"] for t in passed]),
                "handlerClaimToFinishMs": summary([t["processingMs"] for t in passed]),
                "workerCompletions": dict(by_role), "multipleOrMissingExecutions": len(attempts), "executionInvariantFailed": bad_execution,
                "admissionAccountingMismatch": unaccounted,
                "queueSamples": rest, "resourcesBefore": resources_before, "resourcesDuring": active_resources,
                "resourcesAfter": resources, "stopReason": stop,
                "activeWorkerSql": executions(ops, roles, started_wall, finished)}

    sql = ops["sql"]
    if sql("SELECT current_setting('log_min_duration_statement')||'|'||current_setting('log_parameter_max_length')||'|'||current_setting('log_line_prefix');") != "-1|-1|%m [%p]":
        raise RuntimeError("Unexpected existing B PostgreSQL logging configuration")
    windows = []
    replay = None
    with ops["certification_exclusion"]():
        host_quiet(ops)
        try:
            sql("ALTER SYSTEM SET log_parameter_max_length=0;")
            sql("ALTER SYSTEM SET log_line_prefix='%m [%p] app=%a ';")
            sql("ALTER SYSTEM SET log_min_duration_statement=0;")
            sql("SELECT pg_reload_conf();")
            time.sleep(1)
            with ThreadPoolExecutor(max_workers=6) as pool:
                for idx, rate in enumerate(rates):
                    host_quiet(ops)
                    before = host_resources(ops)
                    result = run_step(rate, idx, pool, before)
                    windows.append(result)
                    print(f"{rate} tasks/s: {result['succeeded']} succeeded; stop={result['stopReason']}", flush=True)
                    if result["stopReason"]:
                        break
                first = stored_tasks(ops, install_id, f"{batch}-0")
                if first:
                    replay_record = pool.submit(submit, f"{batch}-0-00000", rates[0] * 3).result()
                    ids = {row["id"] for row in first}
                    final = stored_tasks(ops, install_id, f"{batch}-0")
                    replay = replay_record[0] == 202 and len(replay_record[2]) == rates[0] * 3 and set(replay_record[2]) <= ids and first == final
        finally:
            try:
                for name in ("log_min_duration_statement", "log_parameter_max_length", "log_line_prefix"):
                    sql("ALTER SYSTEM RESET " + name + ";")
                sql("SELECT pg_reload_conf();")
            finally:
                for client in created_connections:
                    client.close()
                ops["write_result"]("active-worker-v1", {"source": provenance["source"], "imageId": provenance["services"]["worker-1"]["imageId"],
                    "batch": batch, "plugin": qa["SLUG"], "pluginHash": item["zipHash"], "namespace": namespace["schemaName"],
                    "handlerDelayMs": qa["HANDLER_MS"], "workerBootIdentities": roles, "windows": windows, "matchingReplayPreserved": replay,
                    "limits": "One task type/installation; batches every three seconds with evenly spaced SDK delays; SQL logging enabled; CPU snapshots and clock boundary approximate"})
    if not windows or not replay or any(w["executionInvariantFailed"] or w["admissionAccountingMismatch"] for w in windows):
        raise RuntimeError("Task accounting, unique execution or idempotency acceptance failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", required=True)
    parser.add_argument("--seconds", type=int, default=30)
    parser.add_argument("--rates", default="1,3,6")
    args = parser.parse_args()
    rates = [int(s) for s in args.rates.split(",")]
    if (not re.fullmatch(r"[A-Za-z0-9_-]{3,30}", args.batch) or not 12 <= args.seconds <= 90 or args.seconds % 3
            or not rates or rates != sorted(set(rates)) or not all(1 <= r <= 10 for r in rates)
            or sum(rates) * args.seconds > 1500):
        parser.error("Require a unique short batch, 12-90 seconds in multiples of three, increasing rates 1-10, <=1500 offers")
    run(rates, args.seconds, args.batch)
