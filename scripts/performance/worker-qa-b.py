"""Provision or inspect the one authorized Environment B task fixture."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import runpy
import ssl
import time
import uuid
import zipfile

SLUG = "performance-worker-qa"
SCHEMA = "plugin_performance_worker_qa"
VERSION = "1.2.0"
PREVIOUS_VERSIONS = {"1.0.0", "1.1.0"}
PREFIX = "/api/v1/extensions"
TASK = {"name": "repair", "version": 1, "concurrency": 4, "maxAttempts": 3, "maxRuntimeSeconds": 20}
HANDLER_MS = 80
MANIFEST = {
    "schemaVersion": 1, "slug": SLUG, "name": "Performance Worker QA",
    "version": VERSION, "description": "Synthetic delayed task for Environment B performance verification",
    "runtimeType": "internal-fastify", "hostProtocol": "internal-fastify-v1",
    "entryModule": "index.js", "permissions": [], "tasks": [TASK],
    "repairBootstrap": {"name": "repair", "version": 1},
}


def package_bytes(version=VERSION):
    if version not in {VERSION, *PREVIOUS_VERSIONS}:
        raise ValueError("Unknown fixture package version")
    entry = f"""'use strict';
module.exports = {{ register(ctx) {{
  ctx.tasks.handle('repair', 1, async (input) => {{
    input.signal.throwIfAborted();
    if (input.payload?.reason !== 'PERFORMANCE_QA') throw new Error('Unexpected QA workload');
    await new Promise((resolve) => setTimeout(resolve, {HANDLER_MS}));
    input.signal.throwIfAborted();
    return {{ completed: true }};
  }}, {{ concurrency: {TASK['concurrency']}, maxAttempts: {TASK['maxAttempts']}, maxRuntimeSeconds: {TASK['maxRuntimeSeconds']} }});
}} }};
"""
    manifest = {**MANIFEST, "version": version}
    if version == "1.1.0":
        route = """  ctx.http.route({ method: 'POST', path: '/enqueue', handler: async (request, reply) => {
    if (request.headers['x-user-role'] !== 'ADMIN') return reply.code(403).send({ error: 'Forbidden' });
    const body = request.body;
    if (!body || Object.keys(body).length !== 1 || typeof body.key !== 'string'
        || !/^perf-qa-[A-Za-z0-9_-]{1,70}$/.test(body.key)) return reply.code(400).send({ error: 'Invalid QA batch key' });
    const task = await ctx.tasks.enqueue('repair', 1, { reason: 'PERFORMANCE_QA' }, { idempotencyKey: body.key });
    return reply.code(202).send({ taskId: task.id });
  } });
"""
        entry = entry.replace("} };\n", route + "} };\n")
    if version == VERSION:
        route = """  ctx.http.route({ method: 'POST', path: '/enqueue', handler: async (request, reply) => {
    if (request.headers['x-user-role'] !== 'ADMIN') return reply.code(403).send({ error: 'Forbidden' });
    const body = request.body;
    if (!body || Object.keys(body).sort().join(',') !== 'count,key' || typeof body.key !== 'string'
        || !/^perf-qa-[A-Za-z0-9_-]{1,70}$/.test(body.key) || !Number.isInteger(body.count)
        || body.count < 1 || body.count > 30) return reply.code(400).send({ error: 'Invalid QA batch' });
    const taskIds = [];
    let rejected = 0;
    for (let i = 0; i < body.count; i++) {
      try {
        const task = await ctx.tasks.enqueue('repair', 1, { reason: 'PERFORMANCE_QA' }, {
          idempotencyKey: body.key + '-' + i, delayMs: Math.floor(i * 3000 / body.count),
        });
        taskIds.push(task.id);
      } catch { rejected++; }
    }
    return reply.code(202).send({ taskIds, rejected });
  } });
"""
        entry = entry.replace("} };\n", route + "} };\n")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, contents in (("manifest.json", json.dumps(manifest, ensure_ascii=True, sort_keys=True)), ("index.js", entry)):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, contents)
    return buffer.getvalue()


def scope():
    rollout = runpy.run_path(str(Path(__file__).with_name("rollout-b.py")))
    ops = rollout["ops"]
    cfg, provenance = ops["access"]()
    if rollout["histories"](provenance["source"]) != provenance["migrationCount"]:
        raise RuntimeError("STOP: Core migration inventory mismatch")
    return ops, cfg, provenance


def fixture_state(ops, allow_previous=False):
    sql = ops["sql"]
    namespaces = json.loads(sql("""SELECT COALESCE(json_agg(n),'[]') FROM (
        SELECT slug,"schemaName","publisherKind",("provisionedAt" IS NOT NULL) AS provisioned,
        EXISTS(SELECT 1 FROM pg_namespace p WHERE p.nspname=n."schemaName") AS present,
        (SELECT count(*) FROM plugin_migration_successes WHERE "namespaceId"=n.id) AS migrations
        FROM plugin_namespaces n ORDER BY slug) n;"""))
    physical = sql("SELECT nspname FROM pg_namespace WHERE left(nspname,7)='plugin_' ORDER BY nspname;").splitlines()
    if any(n["slug"] != SLUG or n["schemaName"] != SCHEMA or n["publisherKind"] != "unsigned"
           or n["provisioned"] != n["present"] or n["migrations"] != 0 for n in namespaces):
        raise RuntimeError("STOP: unexpected Environment B plugin namespace or drift")
    if physical != [n["schemaName"] for n in namespaces if n["present"]]:
        raise RuntimeError("STOP: Environment B plugin schema ownership mismatch")
    row = json.loads(sql(f"""SELECT COALESCE(json_agg(r),'[]') FROM (
      SELECT p.slug,p.version,p."zipHash",p."manifestJson",p."trustLevel",i.id,
        (p."deletedAt" IS NULL AND i."deletedAt" IS NULL) AS live,i.enabled
      FROM plugin_installs p LEFT JOIN plugin_installations i ON i."pluginSlug"=p.slug
        AND i."instanceKey"='default' WHERE p.slug='{SLUG}') r;"""))
    if row:
        if len(row) != 1 or len(namespaces) != 1 or not namespaces[0]["provisioned"]:
            raise RuntimeError("STOP: incomplete QA plugin install; inspect durable operation")
        item = row[0]
        version = item["version"]
        if version not in ({VERSION, *PREVIOUS_VERSIONS} if allow_previous else {VERSION}):
            raise RuntimeError("STOP: unexpected QA plugin version")
        digest = hashlib.sha256(package_bytes(version)).hexdigest()
        if (not item["live"] or not item["id"] or item["zipHash"] != digest
                or item["trustLevel"] != "unsigned" or item["manifestJson"] != {**MANIFEST, "version": version}):
            raise RuntimeError("STOP: existing QA plugin does not match the immutable fixture")
        return item, namespaces[0]
    if namespaces:
        raise RuntimeError("STOP: namespace exists without the exact QA package")
    return None, None


def upload(ops, token, route, archive, fields, expected):
    boundary = "jiffoo-performance-" + uuid.uuid4().hex
    chunks = [f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
              for k, v in fields.items()]
    chunks.extend([f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{SLUG}.zip"\r\n'
                   'Content-Type: application/zip\r\n\r\n'.encode(), archive, f'\r\n--{boundary}--\r\n'.encode()])
    tls = ssl.create_default_context(cafile=ops["SITE"] / "edge.crt")
    connection = ops["LocalEdge"](ops["ADMIN"], ops["PORT"], context=tls, timeout=20)
    try:
        connection.request("POST", PREFIX + route, b"".join(chunks),
                           {"Authorization": "Bearer " + token, "Content-Type": "multipart/form-data; boundary=" + boundary})
        reply = connection.getresponse()
        result = json.loads(reply.read())
        if reply.status != expected:
            raise RuntimeError(f"{route}: HTTP {reply.status}, {result.get('error', {}).get('code')}")
        return result["data"]
    finally:
        connection.close()


def install():
    ops, cfg, provenance = scope()
    existing, namespace = fixture_state(ops, allow_previous=True)
    bytes_ = package_bytes()
    digest = hashlib.sha256(bytes_).hexdigest()
    retained = ops["ROOT"] / f"{SLUG}-{VERSION}-{digest[:12]}.zip"
    try:
        with retained.open("xb") as handle:
            handle.write(bytes_)
    except FileExistsError:
        if retained.read_bytes() != bytes_:
            raise RuntimeError("Retained QA ZIP differs from the exact package")
    token = ops["login"](cfg, "admin")
    checked = ops["checked"]
    host = ops["ADMIN"]
    signing = checked(host, PREFIX + "/marketplace/status", token=token)["data"]
    if signing.get("testSigningMode") is not False:
        raise RuntimeError("Expected ordinary plugin trust with test signing off")
    operation_id = None
    if existing is None or existing["version"] != VERSION:
        preview = upload(ops, token, "/plugin/preview", bytes_, {}, 200)
        plan = preview["migrationPlan"]
        pkg = preview["package"]
        is_new = existing is None
        if (preview["operation"] != ("install" if is_new else "upgrade") or pkg["slug"] != SLUG or pkg["version"] != VERSION
                or pkg["hash"] != digest or pkg["trust"] != "unsigned" or MANIFEST["permissions"]
                or pkg["declaredCapabilities"] or not preview["compatibility"]["compatible"]
                or not preview["requiresUnsignedConfirmation"] or plan["schemaName"] != SCHEMA
                or plan["provisionNamespace"] != is_new or plan["changesDatabase"] != is_new
                or plan["pending"] or plan["applied"]):
            raise RuntimeError("Preview is not the approved namespace-only QA installation")
        posted = upload(ops, token, "/plugin/install", bytes_,
                        {"previewToken": preview["previewToken"], "confirmUnsigned": "true",
                         "confirmationSlug": SLUG, "confirmMigrations": "true" if is_new else "false"}, 202)
        operation_id = posted["operationId"]
        if not re.fullmatch(r"[A-Za-z0-9-]+", operation_id):
            raise RuntimeError("Unexpected durable operation identifier")
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            operation = checked(host, PREFIX + "/plugin/operations/" + operation_id, token=token)["data"]
            if operation["phase"] == "SUCCESS":
                break
            if operation["phase"] in {"FAILED", "NEEDS_RECOVERY", "RECOVERED"}:
                raise RuntimeError(f"Installation ended at {operation['phase']}; inspect {operation_id}")
            time.sleep(0.8)
        else:
            raise RuntimeError(f"Read durable operation {operation_id} before attempting anything else")
        existing, namespace = fixture_state(ops)
    if not existing["enabled"]:
        checked(host, PREFIX + f"/plugin/{SLUG}/instances/{existing['id']}", "PATCH", {"enabled": True}, token)
    row, namespace = fixture_state(ops)
    if not row["enabled"]:
        raise RuntimeError("QA default instance did not become enabled")
    evidence = {"source": provenance["source"], "package": str(retained), "sha256": digest, "version": VERSION,
                "slug": SLUG, "installationId": row["id"], "namespace": namespace, "trust": "unsigned",
                "testSigning": False, "operationId": operation_id, "task": TASK, "handlerDelayMs": HANDLER_MS,
                "admission": "Authenticated Admin plugin gateway over the standard task SDK; no commerce, network or package migrations"}
    ops["write_result"]("worker-qa-install", evidence)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="Use normal Admin preview, install and enable")
    opts = parser.parse_args()
    if opts.install:
        install()
    else:
        print(json.dumps({"manifest": MANIFEST, "sha256": hashlib.sha256(package_bytes()).hexdigest()}))
