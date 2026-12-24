"""Run the active Worker benchmark with bounded, read-only Environment B diagnostics."""

import argparse
import base64
from collections import Counter, defaultdict
from contextlib import contextmanager
import datetime as dt
import json
from pathlib import Path
import queue
import re
import runpy
import subprocess
import threading
import time
from types import SimpleNamespace
import uuid


HERE = Path(__file__).resolve().parent
ROLES = ("worker-1", "worker-2")
# These are recognizable SQL shapes, not one-to-one attribution to application stages.
SHAPES = """
              WHEN query ILIKE '% AS recoverable%' AND query ILIKE '% AS due%' THEN 'queue-presence'
              WHEN query ILIKE '%ready_installations%' THEN 'candidate-installations'
              WHEN query ILIKE '%plugin_tasks%' AND query ILIKE '%FOR UPDATE SKIP LOCKED%' THEN 'task-row-claim'
              WHEN query ILIKE '%plugin_task_final_failures%' AND query ILIKE '%FOR UPDATE OF%' THEN 'final-hook-row-claim'
              WHEN query ILIKE '%plugin_task_scheduler%' AND query ILIKE '%FOR UPDATE%' THEN 'scheduler-row-lock'
              WHEN query ILIKE '%plugin_installations%' AND query ILIKE '%FOR UPDATE%' THEN 'installation-row-lock'
              WHEN query ILIKE '%DISTINCT ON%' AND query ILIKE '%plugin_task_final_failures%' THEN 'final-hook-candidates'
              WHEN query ILIKE '%DISTINCT ON%' AND query ILIKE '%plugin_tasks%' THEN 'task-candidates'
              WHEN query ILIKE '%plugin_task_execution_slots%' THEN 'task-slots'
              WHEN query ILIKE '%plugin_task_fairness%' THEN 'task-fairness'
              WHEN query ILIKE '%plugin_task_attempts%' THEN 'task-attempt'
              WHEN query ILIKE '%plugin_task_scheduler%' THEN 'task-scheduler'
              WHEN query ILIKE '%plugin_tasks%' THEN 'task-table'
"""
HEALTH_PROBE = r"""
const fs = require("node:fs");
const read = path => { try { return fs.readFileSync(path, "utf8").trim(); } catch { return null; } };
async function main() {
  const response = await fetch("http://127.0.0.1:" + (process.env.WORKER_HEALTH_PORT || "3004") + "/healthz",
    {signal: AbortSignal.timeout(2000)});
  const body = await response.json();
  const progress = Object.fromEntries(Object.entries(body.progress || {}).filter(([key]) => key.startsWith("plugin_task.")));
  console.log(JSON.stringify({http: response.status, instance: body.instanceId, progress,
    memoryBytes: Number(read("/sys/fs/cgroup/memory.current")) || null,
    cpu: read("/sys/fs/cgroup/cpu.stat")}));
}
main().catch(() => { process.exitCode = 2; });
"""


def epoch_ms():
    return time.time_ns() / 1_000_000


def utc_iso(ms):
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat()


def worker_targets(ops, manifest, worker):
    mapping = {base64.urlsafe_b64encode(uuid.UUID(nonce).bytes).decode("ascii").rstrip("="): role
               for nonce, role in worker["boot_roles"](ops).items()}
    targets = {role: ops["container"](role) for role in ("api-1", *ROLES)}
    for role, target in targets.items():
        image = ops["output"]("docker", "inspect", "--format", "{{.Image}}", target)
        if image != manifest["services"][role]["imageId"]:
            raise RuntimeError(f"Unexpected B image for {role}")
    return mapping, targets


def make_observer():
    source = runpy.run_path(str(HERE / "profile-commit-waits.py"))["OBSERVER"]
    marker = "              WHEN query ILIKE '%plugin_operation_leases%'"
    if source.count(marker) != 1:
        raise RuntimeError("Review the PostgreSQL observer shape anchor before continuing")
    return source.replace(marker, SHAPES.strip("\n") + "\n" + marker)


def worker_health(targets):
    result = {}
    for role in ROLES:
        try:
            check = subprocess.run(["docker", "exec", targets[role], "node", "-e", HEALTH_PROBE],
                                   capture_output=True, encoding="utf-8", check=True, timeout=5)
            result[role] = json.loads(check.stdout)
        except (OSError, ValueError, subprocess.SubprocessError):
            result[role] = {"error": "Worker health probe failed"}
        result[role]["hostAt"] = epoch_ms()
    return result


def transaction_entry_warnings(targets, start_ms, end_ms):
    result = {}
    for role in ROLES:
        try:
            logs = subprocess.run(["docker", "logs", "--since", utc_iso(start_ms), "--until", utc_iso(end_ms),
                                   targets[role]], capture_output=True, encoding="utf-8", check=True, timeout=15)
        except (OSError, subprocess.SubprocessError):
            result[role] = None
            continue
        observations = []
        for line in (logs.stdout + "\n" + logs.stderr).splitlines():
            if "prisma_transaction_entry_wall" not in line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if record.get("stage") not in {"plugin_task.claim", "plugin_task.recover", "plugin_task.poll", "plugin_task.execute"}:
                continue
            if isinstance(record.get("durationMs"), (int, float)):
                observations.append({key: record.get(key) for key in ("timestamp", "stage", "durationMs", "entered", "poolTimeout")})
        result[role] = observations
    return result


@contextmanager
def observe(ops, manifest, worker, args, data):
    mapping, targets = worker_targets(ops, manifest, worker)
    cap = (len(args.rates) * (args.seconds + 85) + 60) * 1000
    proc = subprocess.Popen(
        ["docker", "exec", "-i", "-w", "/app/apps/api", targets["api-1"], "node", "-e", make_observer(),
         manifest["databaseIdentity"], str(args.period_ms), str(cap), json.dumps(mapping)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", bufsize=1,
    )
    messages = queue.Queue()
    samples, health = [], []
    stop_health = threading.Event()

    def read_samples():
        try:
            for line in proc.stdout:
                row = json.loads(line)
                if row["kind"] == "sample":
                    samples.append(row)
                else:
                    messages.put((row, epoch_ms()))
        except (OSError, ValueError, KeyError):
            data["readerFailed"] = True
        finally:
            messages.put(({"kind": "ended"}, epoch_ms()))

    def command(line):
        proc.stdin.write(line + "\n")
        proc.stdin.flush()

    def expect(kind):
        message, at = messages.get(timeout=8)
        if message["kind"] != kind:
            raise RuntimeError(f"PostgreSQL Worker observer did not reach {kind}")
        return message, at

    def read_health():
        while not stop_health.is_set():
            health.append(worker_health(targets))
            stop_health.wait(args.health_seconds)

    reader = threading.Thread(target=read_samples, daemon=True)
    monitor = threading.Thread(target=read_health, daemon=True)
    reader.start()
    started = None
    try:
        expect("ready")
        clocks = []
        for _ in range(5):
            sent = epoch_ms()
            command("ping")
            response, received = expect("pong")
            clocks.append((received - sent, response["serverAt"] - (sent + received) / 2))
        roundtrip, offset = min(clocks)
        data["clock"] = {"roundTripMs": roundtrip, "postgresMinusHostMs": offset}
        command("start")
        expect("started")
        started = epoch_ms()
        monitor.start()
        yield
    finally:
        ended = epoch_ms()
        stop_health.set()
        if proc.poll() is None:
            try:
                command("stop")
            except OSError:
                pass
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        try:
            proc.stdin.close()
        except OSError:
            pass
        reader.join(timeout=5)
        proc.stdout.close()
        if monitor.ident is not None:
            monitor.join(timeout=12)
        complete = bool(started is not None and samples and proc.returncode == 0
                        and not data.get("readerFailed") and not reader.is_alive() and not monitor.is_alive()
                        and (ended + data["clock"]["postgresMinusHostMs"] - samples[-1]["serverAt"]) < 3000)
        data.update({"observerComplete": complete, "samples": samples, "health": health})
    if not complete:
        raise RuntimeError("Read-only Worker observer did not cover the full active window")


def window_details(window, data, rows, worker):
    def iso_epoch(value):
        return dt.datetime.fromisoformat(value).timestamp() * 1000

    start, offered, end = map(iso_epoch, (window["start"], window["offeredEnd"], window["observedDrainedAt"]))
    offset = data["clock"]["postgresMinusHostMs"]
    samples = [s for s in data["samples"] if start <= s["serverAt"] - offset <= end]
    shapes, connections = Counter(), defaultdict(set)
    tx_by_role = defaultdict(dict)
    for s in samples:
        for activity in s["rows"]:
            role, pid, tx = (activity[key] for key in ("replica", "pid", "xactAt"))
            connections[role].add(pid)
            if activity["state"] != "idle":
                shapes[(role, activity["shape"], activity["state"], activity["waitType"], activity["waitEvent"])] += 1
            if tx is not None:
                key = (pid, tx)
                previous = tx_by_role[role].get(key, 0)
                tx_by_role[role][key] = max(previous, s["serverAt"] - tx)
    boot_roles = data["active"]["workerBootIdentities"]
    claimed = defaultdict(list)
    time_buckets = defaultdict(Counter)
    chronological = sorted([r for r in rows if r["discoveryMs"] is not None], key=lambda r: (r["dueEpoch"] * 1000 + r["discoveryMs"], r["id"]))
    for row in chronological:
        role = boot_roles.get(row["worker"], "unknown")
        claimed[role].append(row["discoveryMs"])
        started_at = row["dueEpoch"] * 1000 + row["discoveryMs"]
        window_bucket = max(0, int((started_at - start - offset) // 5000))
        time_buckets[window_bucket][role] += 1
    progress = {}
    for role in ROLES:
        inside = [a[role] for a in data["health"] if start <= a[role]["hostAt"] <= end and a[role].get("http") == 200]
        if len(inside) < 2 or len({r["instance"] for r in inside}) != 1:
            continue
        stages = {}
        for name in sorted(set(inside[0]["progress"]) & set(inside[-1]["progress"])):
            first, last = (sample["progress"][name] for sample in (inside[0], inside[-1]))
            stages[name] = {"completedDelta": last["completed"] - first["completed"],
                            "failedDelta": last["failed"] - first["failed"],
                            "lastDurationMs": last["lastDurationMs"]}
        progress[role] = {"sampledSeconds": round((inside[-1]["hostAt"] - inside[0]["hostAt"]) / 1000, 3), "stages": stages}
    return {"rate": window["offeredRps"], "start": window["start"], "offeredSeconds": (offered - start) / 1000,
            "databaseSampleCount": len(samples),
            "waitSamplesByShape": [dict(zip(("worker", "shape", "state", "waitType", "waitEvent", "samples"), (*key, count)))
                                   for key, count in shapes.most_common()],
            "observedBackendPids": {role: sorted(pids) for role, pids in connections.items()},
            "observedTransactionAgeLowerBoundMs": {role: worker["summary"](list(ages.values())) for role, ages in tx_by_role.items()},
            "discoveryByFirstWorker": {role: {"claims": len(values), **worker["summary"](values)} for role, values in claimed.items()},
            "claimsPerFiveSeconds": dict(sorted(time_buckets.items())), "healthProgress": progress}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", required=True)
    parser.add_argument("--seconds", type=int, default=90)
    parser.add_argument("--rates", default="1,10")
    parser.add_argument("--period-ms", type=int, choices=(40, 80, 100, 200), default=80)
    parser.add_argument("--health-seconds", type=int, choices=range(5, 31), default=10)
    args = parser.parse_args()
    try:
        args.rates = [int(value) for value in args.rates.split(",")]
    except ValueError:
        parser.error("--rates must be comma-separated integers")
    if (not re.fullmatch(r"[A-Za-z0-9_-]{3,30}", args.batch) or not 12 <= args.seconds <= 90 or args.seconds % 3
            or args.rates != sorted(set(args.rates)) or not all(1 <= value <= 10 for value in args.rates)
            or sum(args.rates) * args.seconds > 1500):
        parser.error("Require a unique short batch, 12-90 seconds in multiples of three, increasing rates 1-10, <=1500 offers")
    worker = runpy.run_path(str(HERE / "active-worker-b.py"))
    qa_path = HERE / "worker-qa-b.py"
    data = {"batch": args.batch, "seconds": args.seconds, "rates": args.rates, "periodMs": args.period_ms,
            "limitations": [
                "PostgreSQL activity samples miss short statements; wait counts are observations, not measured wait duration.",
                "Transaction ages are sampled lower bounds. Connection pool queue latency is not visible from PostgreSQL activity.",
                "Existing slow transaction-entry warnings are thresholded and rate-limited; absence does not rule out pool delay.",
                "Readiness exposes cumulative poll/execute counters and latest duration, not a per-claim or recovery latency histogram.",
                "Replica claim counts describe this single installation and workload, not cross-installation fairness.",
                "The observer adds one read-only PostgreSQL session and periodic private Worker health requests.",
            ]}

    def diagnostic_scope(real_scope):
        ops, config, manifest = real_scope()
        data["source"] = manifest["source"]
        data["databaseIdentity"] = manifest["databaseIdentity"]
        data["workerImageIds"] = {role: manifest["services"][role]["imageId"] for role in ROLES}
        original_lock, write = ops["certification_exclusion"], ops["write_result"]
        qa_fixture = runpy.run_path(str(qa_path))["fixture_state"]

        def save(kind, value):
            if kind == "active-worker-v1":
                data["active"] = value
            return write(kind, value)

        @contextmanager
        def lock_with_observation():
            with original_lock():
                start_ms = epoch_ms()
                try:
                    with observe(ops, manifest, worker, args, data):
                        yield
                finally:
                    try:
                        if "active" in data and data.get("observerComplete"):
                            item, _ = qa_fixture(ops)
                            data["windows"] = [
                                window_details(window, data, worker["stored_tasks"](ops, item["id"], f"{args.batch}-{idx}"), worker)
                                for idx, window in enumerate(data["active"]["windows"])
                            ]
                            targets = {role: ops["container"](role) for role in ROLES}
                            data["transactionEntryWarnings"] = transaction_entry_warnings(targets, start_ms, epoch_ms())
                            _, verified = ops["access"]()
                            if verified["source"] != manifest["source"] or worker["boot_roles"](ops) != data["active"]["workerBootIdentities"]:
                                raise RuntimeError("B runtime identity changed while diagnostics were active")
                    finally:
                        write("worker-diagnostics-b", data)

        return {**ops, "certification_exclusion": lock_with_observation, "write_result": save}, config, manifest

    def load_dependency(path):
        loaded = runpy.run_path(path)
        if Path(path).resolve() == qa_path:
            scope = loaded["scope"]
            loaded["scope"] = lambda: diagnostic_scope(scope)
        return loaded

    # Compose the tool-local dependency, without patching runpy or any runtime globally.
    worker["run"].__globals__["runpy"] = SimpleNamespace(run_path=load_dependency)
    worker["run"](args.rates, args.seconds, args.batch)


if __name__ == "__main__":
    main()
