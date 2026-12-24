"""Matched arrival-rate storefront and reporting windows in Environment B."""
import concurrent.futures
import http.client
from pathlib import Path
import runpy
import ssl
import threading
import time

ops = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
cfg, deployment = ops["access"]()
admin = ops["login"](cfg, "admin")
tls = ssl.create_default_context(cafile=ops["SITE"] / "edge.crt")
local = threading.local()
store = (ops["SHOP"], "/api/v1/products?limit=20&inStock=true", None)
reports = (
    (ops["ADMIN"], "/api/v1/admin/orders/stats", admin),
    (ops["ADMIN"], "/api/v1/admin/orders?limit=50&page=400", admin),
)
seconds = 16


def fetch(spec):
    host, path, token = spec
    if not hasattr(local, "peers"):
        local.peers = {}
    if host not in local.peers:
        local.peers[host] = ops["LocalEdge"](host, ops["PORT"], timeout=8, context=tls)
    start = time.monotonic()
    try:
        status, duration, raw = ops["request"](host, path, token=token, connection=local.peers[host])
        return status, duration, len(raw)
    except (OSError, http.client.HTTPException):
        local.peers.pop(host).close()
        return 0, (time.monotonic() - start) * 1000, 0


def window(pool, mixed):
    for spec in (store, *reports):
        assert pool.submit(fetch, spec).result()[0] == 200
    before = ops["stats"]()
    offered = [(i / 8, "storefront", store) for i in range(seconds * 8)]
    if mixed:
        offered += [(i / 4 + .04, "reporting", reports[i % len(reports)]) for i in range(seconds * 4)]
    started = time.monotonic()
    queue = []
    for offset, role, spec in sorted(offered, key=lambda x: x[0]):
        time.sleep(max(0, started + offset - time.monotonic()))
        queue.append((role, pool.submit(fetch, spec)))
    samples = {"storefront": [], "reporting": []}
    for role, future in queue:
        samples[role].append(future.result())
    time.sleep(max(0, started + seconds - time.monotonic()))
    elapsed = time.monotonic() - started
    after = ops["stats"]()
    return {"mixed": mixed, "offeredStorefrontRps": 8, "offeredReportingRps": 4 if mixed else 0, "seconds": elapsed,
            "storefront": ops["summary"](samples["storefront"], elapsed),
            "reporting": ops["summary"](samples["reporting"], elapsed),
            "before": before, "after": after}


if __name__ == "__main__":
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        windows = [window(pool, mixed) for mixed in (False, True, True, False, False, True)]
    ops["write_result"]("mixed-v2", {"source": deployment["source"], "proxySource": deployment.get("proxySource"),
                                    "workload": "golden-v1", "nominalWindowSeconds": seconds, "windows": windows})
