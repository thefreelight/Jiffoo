"""Collect matched quote SQL and timing windows in Environment B."""
import argparse
import base64
from collections import Counter
import datetime as dt
import json
from pathlib import Path
import re
import runpy
import subprocess
import time
import uuid

ops = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
parser = argparse.ArgumentParser()
parser.add_argument("--quote-only", action="store_true", help="Never create a placement anchor")
parser.add_argument("--rounds", type=int, choices=range(1, 6), default=1)
args = parser.parse_args()
cfg, manifest = ops["access"]()
sql = ops["sql"]
shop = ops["SHOP"]
token = ops["login"](cfg, "customer")
address = {"firstName":"Performance","lastName":"Fixture","phone":"+16175550100","country":"US",
           "state":"MA","city":"Boston","postalCode":"02108","addressLine1":"1 Fixture Street"}
allowed = "('manual-payment','free-shipping','zero-tax','manual-fulfillment','console-email')"
if int(sql(f'SELECT count(*) FROM plugin_installations WHERE enabled AND "deletedAt" IS NULL AND "pluginSlug" NOT IN {allowed};')):
    raise SystemExit("An unexpected provider is enabled")
settings = sql("SELECT current_setting('log_min_duration_statement')||'|'||current_setting('log_parameter_max_length')||'|'||current_setting('log_line_prefix');")
if settings != "-1|-1|%m [%p]":
    raise SystemExit("Environment B PostgreSQL logging differs from the expected defaults")
rows = json.loads(sql("""SELECT json_agg(r) FROM (SELECT "bootNonce" FROM core_processes WHERE kind='api' AND state='LIVE') r;"""))
prefixes = ["jf:" + base64.urlsafe_b64encode(uuid.UUID(row["bootNonce"]).bytes).decode().rstrip("=") + ":" for row in rows]
pg = ops["container"]("postgres")
now = lambda: dt.datetime.now(dt.timezone.utc)
windows = []


def query_window(label, run):
    start = now()
    observed = run()
    windows.append((label, start, now(), observed))
    return observed


def quotes(shipping_option=None):
    result = []
    payload = {"shippingAddress": address}
    if shipping_option is not None:
        payload["shippingOptionId"] = shipping_option
    for _ in range(10):
        timing = {}
        code, ms, body = ops["request"](shop, "/api/v1/checkout/quote", "POST", payload, token, profile_checkout=True, timing=timing)
        row = {"http": code, "ms": round(ms, 3), "stageMs": timing}
        if code == 200:
            response = json.loads(body)["data"]
            row["offeredProviders"] = sorted({item["providerSlug"] for item in response["paymentMethods"] + response["shippingOptions"]})
            row["amounts"] = {key: response[key] for key in ("currency", "subtotal", "tax", "total", "taxInclusive", "taxUnavailable") if key in response}
        result.append(row)
    return result


native_quote = ops["checked"](shop,"/api/v1/checkout/quote","POST",{"shippingAddress":address},token)["data"]
shipping = next(item["id"] for item in native_quote["shippingOptions"] if item["providerSlug"]=="free-shipping" and item["amountMinor"]==0)
exists = int(sql("""SELECT count(*) FROM orders WHERE "idempotencyKey"='perf-v1-placement-profile';"""))
try:
    sql("ALTER SYSTEM SET log_parameter_max_length=0;")
    sql("ALTER SYSTEM SET log_line_prefix='%m [%p] app=%a ';")
    sql("ALTER SYSTEM SET log_min_duration_statement=0;")
    sql("SELECT pg_reload_conf();")
    time.sleep(1)
    for round_no in range(1, args.rounds + 1):
        query_window(f"quotes-{round_no}", quotes)
        query_window(f"quotesWithTax-{round_no}", lambda: quotes(shipping))
    if not exists and not args.quote_only:
        def place():
            payload = {"items":[{"productId":"perf-v1-product-4","variantId":"perf-v1-variant-4-1","quantity":1}],
                       "expectedTotal":"1.21","shippingOptionId":shipping,"shippingAddress":address,
                       "paymentMethod":"manual-payment","idempotencyKey":"perf-v1-placement-profile"}
            code, ms, body = ops["request"](shop,"/api/v1/orders","POST",payload,token)
            assert code == 201
            return {"http":code,"ms":round(ms,3),"orderNumber":json.loads(body)["data"]["orderNumber"]}
        query_window("orderPlacement", place)
finally:
    for name in ("log_min_duration_statement","log_parameter_max_length","log_line_prefix"):
        sql("ALTER SYSTEM RESET "+name+";")
    sql("SELECT pg_reload_conf();")

result=[]
for label,start,end,data in windows:
    proc=subprocess.run(["docker","logs","--since",start.isoformat(),"--until",end.isoformat(),pg],
                        check=True,capture_output=True,encoding="utf-8",timeout=20)
    count=0
    execution=0.0
    opened={}
    tx=[]
    shapes=Counter()
    repeated=Counter()
    for line in (proc.stdout+"\n"+proc.stderr).splitlines():
        row=re.search(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+) UTC \[(\d+)\] app=(\S+) .*?duration:\s*([\d.]+) ms\s+(?:statement:|execute[^:]*:)\s*(.*)",line)
        if row is None:
            continue
        stamp,pid,app,ms,statement=row.groups()
        if not any(app.startswith(prefix) for prefix in prefixes) or statement.rstrip("; ")=="SELECT 1":
            continue
        count+=1
        execution+=float(ms)
        relation=re.search(r'\b(?:FROM|INTO|UPDATE)\s+"?public"?\."?([a-z_]+)',statement)
        if relation:
            shape=(statement.split(maxsplit=1)[0],relation[1])
            shapes[shape]+=1
            repeated[(shape,statement)]+=1
        moment=dt.datetime.fromisoformat(stamp)
        if statement.startswith("BEGIN"):
            opened[pid]=moment
        if statement.startswith(("COMMIT","ROLLBACK")) and pid in opened:
            tx.append(round((moment-opened.pop(pid)).total_seconds()*1000,3))
    result.append({"phase":label,"windowStart":start.isoformat(),"windowEnd":end.isoformat(),"client":data,"apiStatementExecutions":count,"postgresExecutionMs":round(execution,3),
                   "databaseTransactionWallMs":tx,
                   "topRelationOperations":[[verb,table,n] for (verb,table),n in shapes.most_common(12)],
                   "topRepeatedShapes":[[verb,table,n] for ((verb,table),_),n in repeated.most_common(12)]})
ops["write_result"]("checkout-sql-v2", {"source": manifest["source"], "backendImageId": manifest["services"]["api-1"]["imageId"],
    "workload": "Golden v1, ten serial quotes per phase, unchanged placement anchor", "notes": "API SQL counts are bounded-window observations; no raw PostgreSQL logs copied. Timings can overlap and nested spans are not additive.", "results": result})
