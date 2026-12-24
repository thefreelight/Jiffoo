"""Run bounded, fixed-arrival-rate storefront and quote steps on Environment B."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
import http.client
import json
import math
import os
from pathlib import Path
import re
import runpy
import ssl
import threading
import time


OPS = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
ROLES = ("api-1", "api-2", "worker-1", "worker-2", "postgres", "redis", "edge", "api-lb", "shop", "admin")
SHOP_LISTS = (
    "/api/v1/products?limit=20&inStock=true",
    "/api/v1/products?limit=20&inStock=true&minPrice=1&maxPrice=100&search=Golden",
)
ADDRESS = {"firstName": "Performance", "lastName": "Fixture", "phone": "+16175550100",
           "country": "US", "state": "MA", "city": "Boston", "postalCode": "02108",
           "addressLine1": "1 Fixture Street"}
WAIT_QUERY = """
BEGIN READ ONLY;
SET LOCAL statement_timeout='1250ms';
SELECT json_build_object(
  'at', statement_timestamp(),
  'waits', COALESCE((SELECT json_agg(s) FROM (
    SELECT state, wait_event_type, wait_event, count(*) AS sessions
    FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
    GROUP BY state,wait_event_type,wait_event ORDER BY state,wait_event_type,wait_event
  ) s), '[]'::json),
  'db', (SELECT json_build_object('commits',xact_commit,'rollbacks',xact_rollback,
    'deadlocks',deadlocks,'tempBytes',temp_bytes,'blocksRead',blks_read,'blocksHit',blks_hit,
    'readMs',blk_read_time,'writeMs',blk_write_time,'reset',stats_reset)
    FROM pg_stat_database WHERE datname=current_database()),
  'wal', (SELECT json_build_object('bytes',wal_bytes,'buffersFull',wal_buffers_full,'reset',stats_reset)
    FROM pg_stat_wal));
COMMIT;
"""


def validated_steps(raw):
    if not re.fullmatch(r"\d{1,3}:\d{1,3}(,\d{1,3}:\d{1,3}){0,7}", raw):
        raise argparse.ArgumentTypeError("use storefront:quote arrivals/s, for example 8:2,16:4,24:6")
    steps = [tuple(map(int, step.split(":"))) for step in raw.split(",")]
    if any(not sum(step) or sum(step) > 120 for step in steps):
        raise argparse.ArgumentTypeError("each step must offer 1-120 arrivals/s total")
    if steps[0][0] > 16 or steps[0][1] > 4:
        raise argparse.ArgumentTypeError("start at no more than 16 storefront and 4 quote arrivals/s")
    if any(any(new < old or new > max(8, old * 2) for old, new in zip(prev, curr))
           for prev, curr in zip(steps, steps[1:])):
        raise argparse.ArgumentTypeError("increase each stream gradually (at most double, or 8 arrivals/s)")
    return steps


def resident_images(manifest):
    ids = [OPS["container"](role) for role in ROLES]
    rows = json.loads(OPS["output"]("docker", "inspect", *ids, timeout=10))
    images = {}
    for role, row in zip(ROLES, rows):
        labels = row["Config"]["Labels"]
        image, container = row["Image"], row["Id"]
        recorded = manifest["services"][role]
        if (labels.get("com.docker.compose.project") != OPS["PROJECT"]
                or labels.get("com.docker.compose.service") != role
                or recorded["imageId"] != image or recorded["containerId"] != container
                or row["State"].get("Health", {}).get("Status") != "healthy"):
            raise RuntimeError(f"Environment B {role} differs from healthy deployed provenance")
        images[role] = {"containerId": container, "imageId": image}
    return images


class HostResources:
    def __init__(self):
        self.cpus = int(OPS["output"]("docker", "info", "--format", "{{.NCPU}}", timeout=10))
        self.cpu_times = self.host_cpu_times()

    @staticmethod
    def host_cpu_times():
        if os.name == "nt":
            class FileTime(ctypes.Structure):
                _fields_ = [("low", ctypes.c_uint32), ("high", ctypes.c_uint32)]

            idle, kernel, user = FileTime(), FileTime(), FileTime()
            if ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
                ticks = [(item.high << 32) | item.low for item in (idle, kernel, user)]
                return ticks[1] + ticks[2], ticks[0]
        return None

    @staticmethod
    def available_gib():
        if os.name == "nt":
            class MemoryStatus(ctypes.Structure):
                _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32)] + [
                    (name, ctypes.c_uint64) for name in ("total", "available", "pageTotal", "pageAvailable",
                                                        "virtualTotal", "virtualAvailable", "extended")]

            status = MemoryStatus()
            status.length = ctypes.sizeof(status)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return round(status.available / 1024**3, 3)
        return None

    def sample(self):
        build_active = bool(re.search(r"\bdocker(?:\.exe)?\s+(?:build|buildx\s+build)\b", OPS["output"](
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='docker.exe'\" | ForEach-Object CommandLine", timeout=7), re.I)) if os.name == "nt" else False
        rows = [json.loads(line) for line in OPS["output"](
            "docker", "stats", "--no-stream", "--format", "{{json .}}", timeout=12).splitlines()]
        if not rows:
            raise RuntimeError("Docker resource sample is empty")
        here, external = {}, 0.0
        for row in rows:
            name = row["Name"]
            value = float(row["CPUPerc"].removesuffix("%"))
            if name.startswith(OPS["PROJECT"] + "-"):
                here[name] = {"cpuPercentOfCore": value, "memory": row["MemUsage"],
                              "memoryPercentOfLimit": row["MemPerc"], "blockIO": row["BlockIO"]}
            else:
                external += value
        previous, self.cpu_times = self.cpu_times, self.host_cpu_times()
        host_cpu = None
        if previous and self.cpu_times and self.cpu_times[0] > previous[0]:
            host_cpu = round(100 * (1 - (self.cpu_times[1] - previous[1]) / (self.cpu_times[0] - previous[0])), 2)
        statuses = OPS["output"]("docker", "ps", "--format", "{{.Names}}|{{.Status}}", timeout=6)
        external_health = {name: ("unhealthy" if "(unhealthy)" in status else "healthy" if "(healthy)" in status else "up")
                           for name, status in (line.split("|", 1) for line in statuses.splitlines())
                           if not name.startswith(OPS["PROJECT"] + "-")}
        return {"at": OPS["now"](), "dockerCpus": self.cpus, "hostCpuPercent": host_cpu,
                "hostAvailableGiB": self.available_gib(), "externalDockerCpuPercentOfCore": round(external, 2),
                "externalDockerHealth": external_health, "environmentB": here, "dockerBuildActive": build_active}

    def guard(self, baseline, now):
        if now["dockerBuildActive"]:
            return "shared-docker-build-active"
        if now["hostCpuPercent"] is not None and now["hostCpuPercent"] >= 88:
            return "host-cpu-headroom"
        if now["hostAvailableGiB"] is not None and now["hostAvailableGiB"] < 1.5:
            return "host-memory-headroom"
        if now["externalDockerCpuPercentOfCore"] >= self.cpus * 45:
            return "shared-docker-preoccupied"
        if now["externalDockerCpuPercentOfCore"] - baseline["externalDockerCpuPercentOfCore"] >= max(100, self.cpus * 15):
            return "shared-docker-cpu-change"
        for name, health in baseline["externalDockerHealth"].items():
            current = now["externalDockerHealth"].get(name)
            if current is None or (health == "healthy" and current != "healthy"):
                return "shared-docker-service-change"
        return None


def read_db_waits(container):
    result = OPS["output"]("docker", "exec", "-i", container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
                           "-U", "postgres", "-d", OPS["DB"], text=WAIT_QUERY, timeout=7)
    return json.loads(result)


class Client:
    def __init__(self, token, option):
        self.token = token
        self.payload = {"shippingAddress": ADDRESS, "shippingOptionId": option}
        self.tls = ssl.create_default_context(cafile=OPS["SITE"] / "edge.crt")
        self.local = threading.local()
        self.connections = []

    def request(self, flow, sequence, deadline, max_lag):
        started = time.monotonic()
        lag = (started - deadline) * 1000
        if lag > max_lag * 1000:
            return None, lag
        peer = getattr(self.local, "peer", None)
        if peer is None:
            peer = OPS["LocalEdge"](OPS["SHOP"], OPS["PORT"], timeout=4, context=self.tls)
            self.local.peer = peer
            self.connections.append(peer)
        try:
            if flow == "checkout":
                code, ms, body = OPS["request"](OPS["SHOP"], "/api/v1/checkout/quote", "POST", self.payload, self.token, peer)
            else:
                code, ms, body = OPS["request"](OPS["SHOP"], SHOP_LISTS[1 if sequence % 4 == 3 else 0], connection=peer)
            return (code, ms, len(body), time.monotonic()), lag
        except (OSError, http.client.HTTPException):
            peer.close()
            self.local.peer = None
            return (0, (time.monotonic() - started) * 1000, 0, time.monotonic()), lag

    def close(self):
        for peer in self.connections:
            peer.close()


def percentile(values, q):
    if not values:
        return None
    return round(sorted(values)[math.ceil(len(values) * q) - 1], 3)


def measure_step(rates, seconds, inflight, interval, client, host, baseline, pg, pool):
    stamp = OPS["now"]()
    started = time.monotonic()
    end = started + seconds
    sender_cpu = time.process_time()
    monitored = []
    stop = threading.Event()
    guards = []

    def monitor():
        while not stop.is_set():
            observed = {}
            try:
                observed["postgres"] = read_db_waits(pg)
                observed["resources"] = host.sample()
                reason = host.guard(baseline, observed["resources"])
            except Exception as error:
                reason = "resource-sample-unavailable:" + type(error).__name__
            monitored.append(observed)
            if reason:
                guards.append(reason)
                stop.set()
                return
            stop.wait(interval)

    observer = threading.Thread(target=monitor, daemon=True)
    observer.start()
    flows = dict(zip(("storefront", "checkout"), rates))
    arrivals = sorted((i / rate, flow, i) for flow, rate in flows.items() for i in range(rate * seconds))
    pending = {}
    rows = {flow: [] for flow in flows}
    lateness = {flow: [] for flow in flows}
    dropped = {flow: {"dispatchLate": 0, "executorLate": 0, "inflightLimit": 0, "deadline": 0} for flow in flows}
    encountered = dict.fromkeys(flows, 0)
    peak = 0
    stop_reason = None
    completed = failed = 0

    def reap():
        nonlocal completed, failed
        for future in list(pending):
            if not future.done():
                continue
            flow = pending.pop(future)
            response, lag = future.result()
            lateness[flow].append(lag)
            if response is None:
                dropped[flow]["executorLate"] += 1
            else:
                rows[flow].append(response)
                completed += 1
                failed += not 200 <= response[0] < 300

    try:
        for offset, flow, i in arrivals:
            deadline = started + offset
            if stop.wait(max(0, deadline - time.monotonic())):
                break
            reap()
            if failed >= 5 and failed / max(completed, 1) >= .05:
                stop_reason = "step-error-budget"
                break
            if offset >= 5 and any(sum(dropped[name].values()) >= 8
                                   and sum(dropped[name].values()) / max(1, count) > .10
                                   for name, count in encountered.items()):
                stop_reason = "step-sender-dispatch-or-inflight-budget"
                break
            encountered[flow] += 1
            lag = min(.075, .75 / flows[flow])
            observed_at = time.monotonic()
            if observed_at >= end:
                dropped[flow]["deadline"] += 1
                break
            if observed_at - deadline > lag:
                dropped[flow]["dispatchLate"] += 1
            elif len(pending) >= inflight:
                dropped[flow]["inflightLimit"] += 1
            else:
                pending[pool.submit(client.request, flow, i, deadline, lag)] = flow
                peak = max(peak, len(pending))
        if not guards and not stop_reason and time.monotonic() < end:
            stop.wait(max(0, end - time.monotonic()))
    finally:
        active_seconds = max(.001, min(seconds, time.monotonic() - started))
        measurement_end = started + active_seconds
        stop.set()
        for future in pending:
            future.result()
        reap()
        observer.join()
    by_flow = {}
    for flow, rate in flows.items():
        responses = rows[flow]
        samples = [row[:3] for row in responses]
        ended_in_window = sum(200 <= row[0] < 300 and row[3] <= measurement_end for row in responses)
        offered = encountered[flow]
        by_flow[flow] = {**OPS["summary"](samples, active_seconds), "targetRps": rate,
                         "targetArrivals": rate * seconds, "encounteredArrivals": offered,
                         "dropped": dropped[flow], "arrivalDeadlineToClientStartP95Ms": percentile(lateness[flow], .95),
                         "completedSuccessfullyWithinWindow": ended_in_window,
                         "sustainedSuccessfulRps": round(ended_in_window / active_seconds, 3),
                         "offeredFailureOrDropRate": round(1 - sum(200 <= row[0] < 300 for row in responses) / offered, 5) if offered else None}
    if not stop_reason and not guards:
        for flow in by_flow.values():
            if (flow["errorRate"] or 0) > .01:
                stop_reason = "step-response-error-rate"
            elif sum(flow["dropped"].values()) / max(1, flow["encounteredArrivals"]) > .02:
                stop_reason = "step-sender-dispatch-or-inflight-limit"
            if stop_reason:
                break
    return {"startedAt": stamp, "requestedSeconds": seconds, "activeSeconds": round(active_seconds, 3),
            "senderCpuPercentOfCoreIncludingDrain": round(100 * (time.process_time() - sender_cpu) / (time.monotonic() - started), 2),
            "peakInflight": peak, "streams": by_flow, "samples": monitored,
            "stopReason": guards[0] if guards else stop_reason}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steps", type=validated_steps, default="8:2,16:4,24:6", help="storefront:quote arrivals/s")
    parser.add_argument("--seconds", type=int, choices=range(15, 301), default=45, metavar="15..300")
    parser.add_argument("--inflight", type=int, choices=range(2, 33), default=12, metavar="2..32")
    parser.add_argument("--sample-seconds", type=int, choices=range(5, 31), default=6, metavar="5..30")
    args = parser.parse_args()
    with OPS["certification_exclusion"]():
        config, manifest = OPS["access"]()
        residents = resident_images(manifest)
        plugins = OPS["safe_provider_packages"]()
        host = HostResources()
        baseline = host.sample()
        stop_reason = host.guard(baseline, baseline)
        result = {"source": manifest["source"], "proxySource": manifest.get("proxySource"),
                  "imageProvenance": residents, "databaseIdentity": manifest["databaseIdentity"], "plugins": plugins,
                  "workload": "Golden v1: three warm in-stock lists per combined-filter list; authenticated quote with test free shipping and tax",
                  "configuredSteps": args.steps, "requestedSecondsEach": args.seconds,
                  "maxInflight": args.inflight, "resourceSamplingSeconds": args.sample_seconds, "baseline": baseline,
                  "escalationGuards": {"responseErrorRate": .01, "dropRate": .02, "hostCpuPercent": 88,
                                       "minHostAvailableGiB": 1.5, "maxSharedDockerVmCpuPercent": 45},
                  "limitations": ["No queued or catch-up launches; distinguish missed sender deadlines and full in-flight slots from response errors.",
                                  "Sustained throughput counts successful replies received inside the offered window; latencies include drained replies.",
                                  "Database wait samples can miss short waits; SQL observer sessions and traffic are included in DB counters.",
                                  "External Docker CPU and health changes can veto escalation but do not by themselves prove an effect of the load."],
                  "steps": [], "stopReason": stop_reason}
        try:
            if not stop_reason:
                token = OPS["login"](config, "customer")
                data = OPS["checked"](OPS["SHOP"], "/api/v1/checkout/quote", "POST", {"shippingAddress": ADDRESS}, token)["data"]
                shipping = next(item["id"] for item in data["shippingOptions"] if item["providerSlug"] == "free-shipping" and item["amountMinor"] == 0)
                OPS["checked"](OPS["SHOP"], "/api/v1/checkout/quote", "POST", {"shippingAddress": ADDRESS, "shippingOptionId": shipping}, token)
                for path in SHOP_LISTS:
                    OPS["checked"](OPS["SHOP"], path)
                client = Client(token, shipping)
                try:
                    with ThreadPoolExecutor(max_workers=args.inflight) as pool:
                        for index, rates in enumerate(args.steps):
                            if OPS["safe_provider_packages"]() != plugins or resident_images(manifest) != residents:
                                result["stopReason"] = "runtime-provenance-changed"
                                break
                            step = measure_step(rates, args.seconds, args.inflight, args.sample_seconds, client,
                                                host, baseline, residents["postgres"]["containerId"], pool)
                            result["steps"].append(step)
                            if step["stopReason"]:
                                result["stopReason"] = step["stopReason"]
                                break
                            if index + 1 < len(args.steps):
                                time.sleep(3)
                finally:
                    client.close()
                if not result["stopReason"]:
                    result["stopReason"] = "configured-steps-completed"
        except Exception as error:
            result["stopReason"] = "aborted:" + type(error).__name__
            raise
        finally:
            OPS["write_result"]("capacity-b", result)


if __name__ == "__main__":
    main()
