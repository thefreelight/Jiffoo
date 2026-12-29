"""Reusable fixture, measurement, and recovery commands for Environment B only."""
import argparse
import base64
import concurrent.futures
from contextlib import contextmanager
import datetime as dt
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import runpy
import socket
import ssl
import subprocess
import threading
import tempfile
import time
import uuid

PROJECT = "jiffoo-performance"
PORT = 18448
ROOT = Path(os.environ.get("LOCALAPPDATA", ".")) / "JiffooPerformance"
SITE = ROOT / "site"
ADMIN = "admin.performance.localhost"
SHOP = "shop.performance.localhost"
DB = "jiffoo_core"


@contextmanager
def certification_exclusion():
    """Exclude overlapping shared certification while measuring B."""
    held = []
    try:
        for resource in ("postgres-55432", "redis-56379"):
            path = Path(tempfile.gettempdir()) / f"jiffoo-verify-{resource}.lock"
            with path.open("x", encoding="ascii") as handle:
                held.append(path)
                handle.write(f"{os.getpid()}\n")
        yield
    finally:
        for path in reversed(held):
            path.unlink()


def safe_provider_packages():
    """Permit only the built-ins and the exact task-only B fixture."""
    fixture = runpy.run_path(str(Path(__file__).with_name("worker-qa-b.py")))
    digest = hashlib.sha256(fixture["package_bytes"]()).hexdigest()
    rows = json.loads(sql("""SELECT COALESCE(json_agg(r),'[]') FROM (
        SELECT DISTINCT p.slug,p."zipHash",p."source",p."runtimeType",
          p."manifestJson"->'contracts' AS contracts,p."manifestJson"->'permissions' AS permissions
        FROM plugin_installs p JOIN plugin_installations i ON i."pluginSlug"=p.slug
        WHERE p."deletedAt" IS NULL AND i."deletedAt" IS NULL AND i.enabled) r;"""))
    for row in rows:
        if (row["slug"] in {"manual-payment", "free-shipping", "zero-tax", "manual-fulfillment", "console-email"}
                and row["source"] == "builtin" and row["runtimeType"] == "internal-fastify"):
            continue
        if (row["slug"] == fixture["SLUG"] and row["source"] == "local-zip" and row["runtimeType"] == "internal-fastify"
                and row["zipHash"] == digest and not row["contracts"] and not row["permissions"]):
            continue
        raise RuntimeError("An unexpected Environment B provider is enabled")
    return {row["slug"]: row["zipHash"] for row in rows}


def output(*cmd, text=None, timeout=75):
    result = subprocess.run(cmd, input=text, capture_output=True, encoding="utf-8", timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"{cmd[0]} operation failed (exit {result.returncode})")
    return result.stdout.strip()


def container(service):
    if service not in {"api-1", "api-2", "worker-1", "worker-2", "edge", "api-lb", "postgres", "redis", "silo", "shop", "admin"}:
        raise ValueError("Unexpected Environment B service")
    names = output("docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={PROJECT}",
                   "--filter", f"label=com.docker.compose.service={service}").splitlines()
    if len(names) != 1:
        raise RuntimeError("Expected exactly one labelled Environment B container")
    return names[0]


def sql(query, timeout=100):
    return output("docker", "exec", "-i", container("postgres"), "psql", "-X", "-qAt",
                  "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", DB, text=query, timeout=timeout)


def redis(*args):
    return output("docker", "exec", container("redis"), "redis-cli", "--raw", *args)


def identity():
    return sql("SELECT current_database() || ':' || system_identifier::text FROM pg_control_system();")


def access():
    cfg = json.loads((ROOT / "qa-access.json").read_text(encoding="utf-8"))
    assert cfg["adminOrigin"] == f"https://{ADMIN}:{PORT}" and cfg["shopOrigin"] == f"https://{SHOP}:{PORT}"
    with (ROOT / "provenance.json").open(encoding="utf-8") as file:
        manifest = json.load(file)
    assert manifest["project"] == PROJECT and manifest["edgePort"] == PORT
    actual = identity()
    assert manifest.get("databaseIdentity") == actual and actual.startswith(DB + ":")
    assert manifest["source"] == output("docker", "inspect", "--format",
                                        '{{index .Config.Labels "org.opencontainers.image.revision"}}', container("api-1"))
    return cfg, manifest


class LocalEdge(http.client.HTTPSConnection):
    def connect(self):
        self.sock = self._context.wrap_socket(socket.create_connection(("127.0.0.1", PORT), self.timeout),
                                              server_hostname=self.host)


def request(host, path, method="GET", data=None, token=None, connection=None, *, profile_checkout=False, timing=None, purchase_key=None):
    assert host in (ADMIN, SHOP) and path.startswith("/") and not path.startswith("//")
    client = connection or LocalEdge(host, PORT, timeout=8, context=ssl.create_default_context(cafile=SITE / "edge.crt"))
    headers = {}
    if token:
        headers["Authorization"] = "Bearer " + token
    if data is not None:
        headers["Content-Type"] = "application/json"
    if profile_checkout:
        headers["X-Jiffoo-Checkout-Profile"] = "1"
    if purchase_key is not None:
        headers["Idempotency-Key"] = purchase_key
    start = time.perf_counter()
    try:
        client.request(method, path, body=json.dumps(data) if data is not None else None, headers=headers)
        res = client.getresponse()
        raw = res.read()
        if timing is not None:
            timing.update({name: float(value) for name, value in re.findall(r"([a-z-]+);dur=([\d.]+)", res.getheader("Server-Timing", ""))})
        return res.status, (time.perf_counter()-start)*1000, raw
    finally:
        if connection is None:
            client.close()


def checked(host, path, method="GET", data=None, token=None, statuses=(200,), *, purchase_key=None):
    code, _, raw = request(host, path, method, data, token, purchase_key=purchase_key)
    body = json.loads(raw) if raw else {}
    if code not in statuses:
        raise RuntimeError(f"{method} {path}: HTTP {code}, {body.get('error', {}).get('code', 'unknown')}")
    return body


def purchase_quote(host, token, items, address, shipping_option):
    return checked(host, "/api/v1/checkout/quotes", "POST", {
        "source": {"type": "ITEMS", "items": items},
        "shippingAddress": {"type": "INLINE", "address": address},
        "shippingOptionId": shipping_option, "paymentMethod": "manual-payment",
    }, token, statuses=(201,))["data"]


def confirmation_input(quote):
    return {"quoteId": quote["quoteId"], "confirmationDigest": quote["confirmationDigest"]}


def login(cfg, role):
    account = cfg["accounts"][role]
    data = {"email": account["email"], "password": account["password"]}
    if role == "admin":
        data["surface"] = "admin"
    return checked(ADMIN if role == "admin" else SHOP, "/api/v1/auth/login", "POST", data)["data"]["access_token"]


def fixtures():
    cfg, manifest = access()
    accounts = cfg["accounts"]
    exists = int(sql("SELECT count(*) FROM users WHERE email='performance-admin@example.test';"))
    if not exists:
        checked(ADMIN, "/api/v1/install/complete", "POST", {
            "siteName": "Jiffoo Performance B", "adminEmail": accounts["admin"]["email"],
            "adminPassword": accounts["admin"]["password"]}, statuses=(200, 201))
    login(cfg, "admin")
    if not int(sql("SELECT count(*) FROM users WHERE email='performance-customer@example.test';")):
        checked(SHOP, "/api/v1/auth/register", "POST", accounts["customer"], statuses=(200, 201))
    token = login(cfg, "customer")
    fixture = Path(__file__).with_name("golden-v1.sql").read_text(encoding="utf-8")
    assert re.fullmatch(r"[0-9]+", manifest["databaseIdentity"].split(":")[1])
    print(sql("\\set performance_system_id " + manifest["databaseIdentity"].split(":")[1] + "\n" + fixture))
    current = checked(SHOP, "/api/v1/cart", token=token)["data"]
    if not current["items"]:
        checked(SHOP, "/api/v1/cart/items", "POST", {
            "productId": "perf-v1-product-1", "variantId": "perf-v1-variant-1-1", "quantity": 1,
        }, token=token, statuses=(200, 201))


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def write_result(kind, value):
    dest = ROOT / "evidence"
    dest.mkdir(exist_ok=True)
    path = dest / (dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%S-%f") + "-" + kind + ".json")
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, indent=2)
    print(path)


def stats():
    return {
        "at": now(),
        "postgres": json.loads(sql("""SELECT json_build_object('transactions',xact_commit+xact_rollback,
          'blocksRead',blks_read,'blocksHit',blks_hit,'tempBytes',temp_bytes,'deadlocks',deadlocks,
          'tuplesRead',tup_returned,'tuplesFetched',tup_fetched)
          FROM pg_stat_database WHERE datname=current_database();""")),
        "waits": json.loads(sql("""SELECT coalesce(json_agg(t),'[]') FROM (SELECT state,wait_event_type,wait_event,count(*)
          FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY 1,2,3) t;""")),
        "redis": {key: int(value) for key, value in (row.split(":", 1) for row in redis("INFO").splitlines() if ":" in row)
                  if key in {"keyspace_hits", "keyspace_misses", "total_commands_processed", "used_memory", "evicted_keys"}},
        "containers": [json.loads(line) for line in output("docker", "stats", "--no-stream", "--format",
                       "{{json .}}", *(container(s) for s in ("api-1", "api-2", "worker-1", "worker-2", "postgres", "redis"))).splitlines()],
    }


def summary(samples, seconds):
    ok = sorted(ms for code, ms, _ in samples if 200 <= code < 300)
    def pct(p):
        return round(ok[math.ceil(len(ok)*p)-1], 3) if ok else None
    return {"requests": len(samples), "elapsedS": round(seconds, 3), "statuses": {
        str(k): sum(row[0] == k for row in samples) for k in sorted({row[0] for row in samples})},
        "okRps": round(len(ok)/seconds, 3), "errorRate": round(1-len(ok)/len(samples), 4) if samples else None,
        "p50Ms": pct(.50), "p95Ms": pct(.95), "p99Ms": pct(.99), "bytes": sum(row[2] for row in samples)}


def bench():
    cfg, manifest = access()
    tokens = {role: login(cfg, role) for role in ("admin", "customer")}
    baseline = stats()
    time.sleep(15)
    idle = stats()
    specs = {
        "list": (SHOP, "/api/v1/products?limit=20", "GET", None, None),
        "stock": (SHOP, "/api/v1/products?limit=20&inStock=true", "GET", None, None),
        "price": (SHOP, "/api/v1/products?limit=20&minPrice=4&maxPrice=18", "GET", None, None),
        "combined": (SHOP, "/api/v1/products?limit=20&category=perf-v1-category-2&inStock=true&minPrice=4&maxPrice=18&search=cedar", "GET", None, None),
        "deep": (SHOP, "/api/v1/products?limit=20&page=430&inStock=true", "GET", None, None),
        "selective-search": (SHOP, "/api/v1/products/search?q=quartzneedle", "GET", None, None),
        "broad-search": (SHOP, "/api/v1/products/search?q=cedar&limit=100", "GET", None, None),
        "quote": (SHOP, "/api/v1/checkout/quote", "POST", {"shippingAddress":{"country":"US","city":"Boston","postalCode":"02108","addressLine1":"1 Fixture Street"}}, tokens["customer"]),
        "admin-stats": (ADMIN, "/api/v1/admin/orders/stats", "GET", None, tokens["admin"]),
        "admin-deep": (ADMIN, "/api/v1/admin/orders?limit=50&page=400", "GET", None, tokens["admin"]),
    }
    local = threading.local()
    tls = ssl.create_default_context(cafile=SITE / "edge.crt")
    def execute(spec):
        host, route, method, data, token = spec
        peers = getattr(local, "peers", None)
        if peers is None:
            peers = local.peers = {}
        if host not in peers:
            peers[host] = LocalEdge(host, PORT, timeout=8, context=tls)
        start = time.perf_counter()
        try:
            code, ms, raw = request(host, route, method, data, token, peers[host])
            return code, ms, len(raw)
        except (OSError, http.client.HTTPException):
            peers.pop(host).close()
            return 0, (time.perf_counter()-start)*1000, 0
    rows = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for label, spec in specs.items():
            rows[label+"-first"] = list(pool.map(execute, [spec]))
            start = time.monotonic()
            samples = list(pool.map(execute, [spec]*60))
            rows[label+"-warm"] = {"metrics": summary(samples, time.monotonic()-start), "samples": samples}
        for label, work in (
            ("storefront-only", [("storefront", specs["list"])]*60),
            ("storefront-with-admin", [item for _ in range(60) for item in (("storefront", specs["list"]), ("admin", specs["admin-deep"]))]),
        ):
            start = time.monotonic()
            samples = list(pool.map(execute, [spec for _, spec in work]))
            elapsed = time.monotonic()-start
            rows[label] = {"metrics": summary(samples, elapsed), "storefront": summary(
                [sample for (side, _), sample in zip(work, samples) if side == "storefront"], elapsed), "samples": samples}
    write_result("http", {"source":manifest["source"],"workload":"golden-v1","clients":4,"idleBefore":baseline,
                          "idleAfter":idle,"end":stats(),"cases":rows})


def inspect_state(service):
    item = json.loads(output("docker", "inspect", container(service)))[0]
    return {"status": item["State"]["Status"], "health": item["State"].get("Health", {}).get("Status"),
            "restarts": item["RestartCount"], "start": item["State"]["StartedAt"], "exit": item["State"]["ExitCode"]}


def loopback(service, port, path):
    message = output("docker", "exec", container(service), "node", "-e",
                     "fetch(process.argv[1],{signal:AbortSignal.timeout(4500)}).then(async r=>"
                     "console.log(JSON.stringify({code:r.status,body:await r.json()}))).catch(()=>process.exit(2))",
                     f"http://127.0.0.1:{port}{path}", timeout=8)
    return json.loads(message)


def wait_until(test, seconds=100):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if test():
                return
        except (OSError, RuntimeError, http.client.HTTPException):
            pass
        time.sleep(.6)
    raise TimeoutError("Expected Environment B state did not arrive")


def recovery():
    _, manifest = access()
    rows = []
    try:
        for service in ("api-1", "api-lb", "edge"):
            old = inspect_state(service)
            old_shop = inspect_state("shop") if service == "api-lb" else None
            start = time.monotonic()
            target = container(service)
            if service == "api-1":
                output("docker", "exec", target, "node", "-e",
                       "const fs=require('node:fs'); const p=fs.readdirSync('/proc').filter(x=>/^\\d+$/.test(x)&&+x>1&&+x!==process.pid)"
                       ".find(x=>{try{return fs.readFileSync('/proc/'+x+'/cmdline','utf8').split('\\0').includes('dist/server.js')}catch{return false}});"
                       "if(!p)process.exit(4);process.kill(+p,'SIGKILL')")
            else:
                output("docker", "exec", target, "sh", "-c", "kill -TERM 1")
            probes = []
            def restored():
                try:
                    probes.append(request(SHOP, "/health")[0])
                except (OSError, http.client.HTTPException):
                    probes.append(0)
                state = inspect_state(service)
                return probes[-1] == 200 and state["restarts"] > old["restarts"] and state["health"] == "healthy"
            try:
                wait_until(restored, 100)
            except TimeoutError:
                rows.append({"case":f"{service}-unexpected-exit-failed","before":old,"after":inspect_state(service),"probes":probes})
                if inspect_state(service)["status"] == "exited":
                    output("docker", "start", target)
                raise
            rows.append({"case":f"{service}-unexpected-exit","seconds":round(time.monotonic()-start,3),
                         "probes":probes,"before":old,"after":inspect_state(service)})
            if service == "api-lb":
                try:
                    wait_until(lambda: request(SHOP, "/en")[0] == 200, 10)
                except TimeoutError:
                    rows.append({"case":"shop-after-api-lb-restart","automatic":False,"shop":inspect_state("shop")})
                    raise
                shop = inspect_state("shop")
                unchanged = old_shop is not None and (shop["start"],shop["restarts"]) == (old_shop["start"],old_shop["restarts"])
                rows.append({"case":"shop-after-api-lb-restart","automatic":True,"shop":shop,
                             "shopBefore":old_shop,"shopProcessUnchanged":unchanged,"http":200,
                             "seconds":round(time.monotonic()-start,3)})
                assert unchanged
        for service in ("postgres", "redis"):
            old = inspect_state(service)
            output("docker", "stop", "-t", "25", container(service), timeout=55)
            try:
                wait_until(lambda: loopback("api-2", 3001, "/health/ready")["code"] == 503 and
                           loopback("worker-2", 3004, "/healthz")["code"] == 503, 25)
                down = {"apiReady":loopback("api-2", 3001, "/health/ready"),
                        "apiLive":loopback("api-2", 3001, "/health/live")["code"],
                        "workerLive":loopback("worker-2", 3004, "/health/live")["code"],
                        "workerReady":loopback("worker-2", 3004, "/healthz")["code"],
                        "edgeReady":request(SHOP, "/health")[0],
                        "edgeLive":request(SHOP, "/health/live")[0]}
                assert down["apiLive"] == down["workerLive"] == down["edgeLive"] == 200 and down["edgeReady"] == 503
                key = "database" if service == "postgres" else "redis"
                assert down["apiReady"]["body"]["checks"][key] is False
                if service == "redis":
                    down["business"] = request(SHOP, "/api/v1/products?limit=1")[0]
                    assert down["business"] == 503
            finally:
                start = time.monotonic()
                output("docker", "start", container(service))
                wait_until(lambda: request(SHOP, "/health")[0] == 200 and loopback("worker-2", 3004, "/healthz")["code"] == 200, 120)
            rows.append({"case":f"{service}-dependency","recoverySeconds":round(time.monotonic()-start,3),
                         "outage":down,"before":old,"after":inspect_state(service)})
        service = "api-1"
        before = inspect_state(service)
        prior_ended = int(sql("SELECT count(*) FROM core_processes WHERE kind='api' AND state='QUIESCENT';"))
        start = time.monotonic()
        output("docker","stop","-t","45",container(service),timeout=65)
        try:
            time.sleep(5)
            stopped = inspect_state(service)
            ended = int(sql("SELECT count(*) FROM core_processes WHERE kind='api' AND state='QUIESCENT';"))
            assert stopped["status"] == "exited" and stopped["exit"] == 0 and before["restarts"] == stopped["restarts"]
            assert ended > prior_ended
            rows.append({"case":"api-intentional-stop","secondsIncludingObservation":round(time.monotonic()-start,3),
                         "before":before,"stopped":stopped,"quiescentDelta":ended-prior_ended,"edge":request(SHOP,"/health")[0]})
        finally:
            output("docker","start",container(service))
            wait_until(lambda: inspect_state(service)["health"] == "healthy", 120)
        assert identity() == manifest["databaseIdentity"]
    finally:
        write_result("recovery", {"source":manifest["source"],"results":rows})


def provider_anchor(cfg):
    token = login(cfg, "customer")
    safe = {"firstName":"Performance","lastName":"Fixture","phone":"+16175550100","country":"US",
            "state":"MA","city":"Boston","postalCode":"02108","addressLine1":"1 Fixture Street"}
    q = checked(SHOP, "/api/v1/checkout/quote", "POST", {"shippingAddress":safe}, token)["data"]
    option = next(item for item in q["shippingOptions"] if item["providerSlug"] == "free-shipping" and item["amountMinor"] == 0)
    assert q["currency"] == "USD" and any(item["providerSlug"] == "manual-payment" for item in q["paymentMethods"])
    existing = sql("""SELECT id FROM orders WHERE "idempotencyKey"='perf-v1-manual-anchor';""")
    if existing:
        order = checked(SHOP, f"/api/v1/orders/{existing}", token=token)["data"]
    else:
        quote = purchase_quote(SHOP, token,
            [{"productId":"perf-v1-product-2","variantId":"perf-v1-variant-2-1","quantity":1}], safe, option["id"])
        assert quote["currency"] == "USD" and quote["totals"]["totalMinor"] == "119"
        order = checked(SHOP, "/api/v1/checkout/confirm", "POST", confirmation_input(quote), token,
            statuses=(200,201), purchase_key="perf-v1-manual-anchor")["data"]["order"]
    checked(SHOP, "/api/v1/payments/create-session", "POST", {
        "orderId":order["id"],"paymentMethod":"manual-payment","idempotencyKey":"perf-v1-manual-session",
    }, token, statuses=(200,201))
    return order["orderNumber"]


def payment(batch):
    cfg, manifest = access()
    assert batch in {"r1","r2","r3"}
    prefix = "perf-v1-recon-"+batch+"-"
    existing = int(sql(f"SELECT count(*) FROM payments WHERE id LIKE '{prefix}%';"))
    if existing:
        raise RuntimeError("This bounded payment batch already exists; preserve its history")
    extra = int(sql("""SELECT count(*) FROM plugin_installations WHERE enabled AND "deletedAt" IS NULL AND
      "pluginSlug" NOT IN ('manual-payment','free-shipping','zero-tax','manual-fulfillment','console-email');"""))
    if extra:
        raise RuntimeError("Unexpected enabled provider. Reconciliation will not start")
    anchor = provider_anchor(cfg)
    fixture = Path(__file__).with_name("reconciliation-v1.sql").read_text(encoding="utf-8")
    sysid = manifest["databaseIdentity"].split(":")[1]
    assert sysid.isdigit()
    sql(f"\\set performance_system_id {sysid}\n\\set batch {batch}\n"+fixture)
    collect = lambda: json.loads(sql(f"""SELECT json_build_object(
      'total',count(*),'due',count(*) FILTER(WHERE "closureObservationId" IS NULL),
      'expired',count(*) FILTER(WHERE status='EXPIRED'),
      'firstClosed',min("closedAt"),'lastClosed',max("closedAt"),
      'closeSpanS',extract(epoch FROM max("closedAt")-min("closedAt")))
      FROM payments WHERE id LIKE '{prefix}%';"""))
    initial = collect()
    assert initial["total"] == 8
    samples = [{"seconds":0,"queue":initial}]
    start = time.monotonic()
    workers = [container("worker-1"), container("worker-2")]
    try:
        output("docker","restart","-t","45",*workers,timeout=110)
        def drained():
            item = collect()
            samples.append({"seconds":round(time.monotonic()-start,3),"queue":item})
            return item["due"] == 0 and item["expired"] == 8
        wait_until(drained, 85)
        for role in ("worker-1","worker-2"):
            wait_until(lambda: loopback(role,3004,"/healthz")["code"] == 200, 60)
    finally:
        write_result("payment-"+batch,{"source":manifest["source"],"anchorOrder":anchor,"fixture":"manual expiry, 8 records",
                     "scheduling":"normal Worker startup round, unchanged 10-minute steady cadence", "samples":samples})


def observe_idle():
    _, manifest = access()
    settings = sql("""SELECT current_setting('log_min_duration_statement') || '|' ||
      current_setting('log_parameter_max_length') || '|' || current_setting('log_line_prefix');""")
    if settings != "-1|-1|%m [%p]":
        raise RuntimeError("PostgreSQL logging differs from the fresh Environment B defaults; no logging change made")
    pg = container("postgres")
    before = stats()
    boot = json.loads(sql('SELECT coalesce(json_agg(row),\'[]\') FROM (SELECT "bootNonce",kind,hostname FROM core_processes WHERE state=\'LIVE\') row;'))
    hosts = {output("docker","inspect","--format","{{.Config.Hostname}}",container(role)):role for role in ("api-1","api-2","worker-1","worker-2")}
    prefixes = {
        "jf:" + base64.urlsafe_b64encode(uuid.UUID(row["bootNonce"]).bytes).decode().rstrip("=") + ":": hosts.get(row["hostname"],row["kind"])
        for row in boot
    }
    base = dt.datetime.now(dt.timezone.utc)
    try:
        for q in ("ALTER SYSTEM SET log_parameter_max_length=0;",
                  "ALTER SYSTEM SET log_line_prefix='%m [%p] app=%a ';",
                  "ALTER SYSTEM SET log_min_duration_statement=0;",
                  "SELECT pg_reload_conf();"):
            sql(q)
        time.sleep(1)
        base = dt.datetime.now(dt.timezone.utc)
        time.sleep(15)
    finally:
        for name in ("log_min_duration_statement","log_parameter_max_length","log_line_prefix"):
            sql("ALTER SYSTEM RESET "+name+";")
        sql("SELECT pg_reload_conf();")
    end = dt.datetime.now(dt.timezone.utc)
    # PostgreSQL sends log lines to stderr. Capture them only in memory and retain aggregates.
    result = subprocess.run(["docker","logs","--since",base.isoformat(),"--until",end.isoformat(),pg],
                            capture_output=True,encoding="utf-8",timeout=20,check=True)
    group = {}
    shapes = {}
    for line in (result.stdout+"\n"+result.stderr).splitlines():
        found = re.search(r"app=(\S*) .*?duration:\s*([\d.]+) ms\s+(?:statement:|execute[^:]*:)\s*(.*)",line)
        if not found:
            continue
        app, ms, statement = found.groups()
        kind = next((kind for prefix,kind in prefixes.items() if app.startswith(prefix)), "other")
        group.setdefault(kind,[]).append(float(ms))
        tables = ("plugin_task_final_failures","plugin_task_execution_slots","plugin_task_scheduler",
                  "plugin_task_fairness","plugin_task_attempts","plugin_tasks","plugin_migration_operations",
                  "plugin_installations","event_deliveries","notifications","payments","core_processes")
        verb = statement.split(maxsplit=1)[0].strip(";") if statement else ""
        group_key = verb if verb in {"BEGIN","COMMIT","ROLLBACK","SET","DEALLOCATE"} else next(
            (table for table in tables if table in statement), "other")
        by_shape = shapes.setdefault(kind,{})
        by_shape[group_key] = by_shape.get(group_key,0)+1
    write_result("worker-idle",{"source":manifest["source"],"durationS":(end-base).total_seconds(),
                 "before":before,"after":stats(),"sqlShapes":shapes,
                 "configuredInstallations":int(sql("SELECT count(*) FROM plugin_installations WHERE enabled AND \"deletedAt\" IS NULL;")),
                 "databaseExecutions":{k:{"count":len(v),"sumMs":sum(v),
                 "p95Ms":sorted(v)[math.ceil(.95*len(v))-1],"maxMs":max(v)} for k,v in group.items()}})


def maintenance():
    _, manifest = access()
    roles = ("edge","shop","admin","api-lb","api-1","api-2","worker-1","worker-2","redis","silo")
    targets = {role:container(role) for role in roles}
    psql_roles = ("api-1","api-2","worker-1","worker-2")
    prior = int(sql("SELECT count(*) FROM core_processes WHERE state='QUIESCENT';"))
    evidence = {}
    overlay = manifest.get("composeImageOverlay")
    args = ["docker","compose","-p",PROJECT,"--env-file",str(SITE/".env"),
            "-f",str(SITE/"compose.yml"),"-f",str(SITE/"limits.json")]
    if overlay:
        assert Path(overlay).resolve().parent == SITE.resolve()
        args += ["-f",overlay]
    try:
        output("docker","stop","-t","30",*(targets[r] for r in ("edge","shop","admin","api-lb")),timeout=140)
        output("docker","stop","-t","45",*(targets[r] for r in psql_roles),timeout=200)
        output("docker","stop","-t","20",targets["redis"],targets["silo"],timeout=60)
        time.sleep(5)
        rows = {role:inspect_state(role) for role in roles}
        ended = int(sql("SELECT count(*) FROM core_processes WHERE state='QUIESCENT';"))
        evidence.update({"stopped":rows,"quiescentDelta":ended-prior})
        assert all(row["status"]=="exited" and row["exit"] in ((0,143) if role in {"shop","admin"} else (0,))
                   for role,row in rows.items())
        assert ended - prior == len(psql_roles)
    finally:
        start = time.monotonic()
        output(*args,"up","-d","--no-build","--pull","never","--wait","--wait-timeout","240",timeout=270)
        assert identity() == manifest["databaseIdentity"]
        assert all(container(role) == target for role,target in targets.items())
        evidence.update({"restoreSeconds":round(time.monotonic()-start,3),"site":request(SHOP,"/en")[0]})
        write_result("maintenance", {"source":manifest["source"],**evidence})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["fixtures", "bench", "stats", "recovery", "maintenance", "payment", "observe-idle"])
    parser.add_argument("--batch", choices=["r1","r2","r3"],default="r1")
    opt = parser.parse_args()
    if opt.mode == "fixtures":
        fixtures()
    elif opt.mode == "bench":
        bench()
    elif opt.mode == "recovery":
        recovery()
    elif opt.mode == "payment":
        payment(opt.batch)
    elif opt.mode == "observe-idle":
        observe_idle()
    elif opt.mode == "maintenance":
        maintenance()
    else:
        _, manifest = access()
        write_result("snapshot", {"source":manifest["source"], **stats()})
