"""Build and roll a committed Environment B revision without recreating its stores."""
import argparse
import datetime as dt
import hashlib
import json
import re
import runpy
import subprocess
import uuid
from pathlib import Path

ops = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
root, site = ops["ROOT"], ops["SITE"]
out = ops["output"]


def build(source):
    release = root / ("release-" + source[:12])
    evidence = release / "candidate.json"
    if evidence.exists():
        candidate = json.loads(evidence.read_text(encoding="utf-8"))
        assert candidate["sha"] == source
        return candidate
    release.mkdir()
    archive = release / "source.tar"
    src = release / "source"
    src.mkdir()
    subprocess.run(["git", "archive", "--format=tar", "-o", str(archive), source], check=True)
    with archive.open("rb") as stream:
        subprocess.run(["tar", "-xf", "-", "-C", str(src)], check=True, stdin=stream)
    version = json.loads((src / "package.json").read_text(encoding="utf-8"))["version"].split("-opensource")[0]
    roles = {}
    for role in ("backend", "admin", "shop"):
        tag = f"jiffoo-performance-{role}:{source[:12]}"
        with (release / f"build-{role}.log").open("wb") as log:
            subprocess.run(["docker", "build", "--platform", "linux/amd64", "--file", str(src / "deploy/compose/Dockerfile"),
                            "--target", role, "--build-arg", "REVISION=" + source,
                            "--build-arg", "RELEASE_VERSION=" + version, "--tag", tag, str(src)],
                           stdout=log, stderr=subprocess.STDOUT, check=True, timeout=900)
        image = image_identity(tag, role, source)
        roles[role] = {"tag": tag, "id": image}
        print(f"{role} built and verified", flush=True)
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    result = {"sha": source, "archiveSha256": digest, "images": roles}
    evidence.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def image_identity(tag, role, source):
    image = json.loads(out("docker", "image", "inspect", tag))[0]
    labels = image["Config"]["Labels"]
    assert labels["org.opencontainers.image.revision"] == source and labels["io.jiffoo.role"] == role
    return image["Id"]


def histories(source):
    paths = out("git", "ls-tree", "-r", "--name-only", source, "--", "apps/api/prisma/migrations").splitlines()
    expected = []
    for item in paths:
        if item.endswith("/migration.sql"):
            content = subprocess.check_output(["git", "show", f"{source}:{item}"])
            expected.append(f"{Path(item).parent.name}|{hashlib.sha256(content).hexdigest()}|t")
    actual = ops["sql"]("""SELECT migration_name,checksum,(finished_at IS NOT NULL AND rolled_back_at IS NULL
       AND applied_steps_count=1) FROM _prisma_migrations ORDER BY migration_name;""").splitlines()
    if actual != expected:
        raise RuntimeError("STOP: Environment B migration history does not match the exact source")
    return len(expected)


def protected_changes(previous, source, reviewed_dockerfile_sha256=None):
    recipe = "deploy/compose/Dockerfile"
    changed = set(out("git", "diff", "--name-only", previous, source, "--", "apps/api/prisma", "deploy/compose").splitlines())
    if reviewed_dockerfile_sha256 is not None:
        exact = subprocess.check_output(["git", "show", f"{source}:{recipe}"])
        if recipe not in changed or hashlib.sha256(exact).hexdigest() != reviewed_dockerfile_sha256:
            raise RuntimeError("STOP: target Dockerfile differs from the reviewed build recipe")
        changed.remove(recipe)
    return changed


APPLICATION_ROLES = {
    "api-1": "backend", "api-2": "backend", "worker-1": "backend", "worker-2": "backend",
    "admin": "admin", "shop": "shop",
}
IMAGE_ROLES = {**APPLICATION_ROLES, "db-init": "backend", "silo-volume-init": "backend"}
INITIALIZERS = {"db-init", "silo-volume-init", "silo-init"}
STORAGE_ROLES = {"postgres", "redis", "silo"}
EXPECTED_RESIDENTS = set(APPLICATION_ROLES) | INITIALIZERS | STORAGE_ROLES | {"edge", "api-lb"}
WORKER_ROLES = ("worker-1", "worker-2")


class ApplicationReplayError(RuntimeError):
    """An application postcheck failed; persistent identity still needs checking."""


def archived_release(source):
    release = root / ("release-" + source[:12])
    candidate = json.loads((release / "candidate.json").read_text(encoding="utf-8"))
    archive = release / "source.tar"
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        marker = subprocess.run(["git", "get-tar-commit-id"], stdin=stream, capture_output=True,
                                encoding="ascii", check=True, timeout=15).stdout.strip()
    if (candidate["sha"] != source or marker != source or candidate["archiveSha256"] != digest
            or set(candidate["images"]) != set(IMAGE_ROLES.values())):
        raise RuntimeError("STOP: retained release manifest or Git archive does not match")
    for role, image in candidate["images"].items():
        if (image["tag"] != f"jiffoo-performance-{role}:{source[:12]}"
                or image_identity(image["tag"], role, source) != image["id"]):
            raise RuntimeError("STOP: retained image identity does not match the release")
    return candidate


def verified_overlay(source, candidate):
    overlay = site / ("images-" + source[:12] + ".json")
    expected = {"services": {
        service: {"image": candidate["images"][role]["tag"], "build": {"args": {"REVISION": source}}}
        for service, role in IMAGE_ROLES.items()
    }}
    if json.loads(overlay.read_text(encoding="utf-8")) != expected:
        raise RuntimeError("STOP: existing B image overlay does not match the exact release")
    return overlay


def replay_compose(overlay):
    return ["docker", "compose", "-p", ops["PROJECT"], "--env-file", str(site / ".env"),
            "-f", str(site / "compose.yml"), "-f", str(site / "limits.json"), "-f", str(overlay)]


def replay_shape(compose, source, candidate, subnet):
    shape = json.loads(out(*compose, "config", "--format", "json"))
    services = shape["services"]
    ports = services["edge"].get("ports", [])
    if (shape["name"] != ops["PROJECT"] or set(services) != EXPECTED_RESIDENTS or len(ports) != 1
            or str(ports[0]["published"]) != str(ops["PORT"]) or ports[0].get("host_ip") != "127.0.0.1"
            or any(spec.get("ports") for name, spec in services.items() if name != "edge")
            or shape["networks"]["core"]["ipam"]["config"][0]["subnet"] != subnet):
        raise RuntimeError("STOP: rendered Compose project is not the provisioned Environment B")
    for service, role in IMAGE_ROLES.items():
        spec = services[service]
        if spec.pop("image", None) != candidate["images"][role]["tag"] or spec["build"]["args"].pop("REVISION", None) != source:
            raise RuntimeError("STOP: rendered B application image differs from the retained release")
    return shape


def replay_residents(allow_incomplete_apps=False):
    ids = out("docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={ops['PROJECT']}").splitlines()
    if not ids or len(ids) > len(EXPECTED_RESIDENTS) or not allow_incomplete_apps and len(ids) != len(EXPECTED_RESIDENTS):
        raise RuntimeError("STOP: unexpected resident count in B")
    residents = {}
    storage_mounts = set()
    for item in json.loads(out("docker", "inspect", *ids)):
        labels = item["Config"]["Labels"]
        service = labels["com.docker.compose.service"]
        if labels["com.docker.compose.project"] != ops["PROJECT"] or service in residents:
            raise RuntimeError("STOP: unexpected B resident labels")
        state = item["State"]
        running = state["Running"]
        # A tolerated stopped application can retain a stale Docker health status.
        health = state.get("Health", {}).get("Status") if running else None
        residents[service] = {"imageId": item["Image"], "containerId": item["Id"],
                              "health": health,
                              "exitCode": state["ExitCode"],
                              "restart": item["HostConfig"]["RestartPolicy"]["Name"]}
        if service in INITIALIZERS:
            valid = not running and state["ExitCode"] == 0
        else:
            valid = running and health == "healthy"
        if not valid and not (allow_incomplete_apps and service in APPLICATION_ROLES):
            raise RuntimeError(f"STOP: B resident {service} is not in its expected ready state")
        if service in STORAGE_ROLES:
            storage_mounts.update(mount["Name"] for mount in item["Mounts"] if mount["Type"] == "volume")
    if (set(residents) - EXPECTED_RESIDENTS
            or EXPECTED_RESIDENTS - set(residents) - (APPLICATION_ROLES.keys() if allow_incomplete_apps else set())):
        raise RuntimeError("STOP: unexpected resident service set in B")
    return residents, storage_mounts


def verify_replay_stores(before, residents, mounted):
    volumes = set(out("docker", "volume", "ls", "-q", "--filter",
                      f"label=com.docker.compose.project={ops['PROJECT']}").splitlines())
    if (ops["identity"]() != before["databaseIdentity"] or mounted != volumes or volumes != set(before["volumes"])
            or any(residents[role]["containerId"] != before["services"][role]["containerId"]
                   for role in STORAGE_ROLES)):
        raise RuntimeError("STOP: B database or storage identity differs from provenance")


def require_drained_tasks():
    # Both the ordinary queue and completion hooks must be quiescent. Unknown
    # future states fail closed rather than silently becoming terminal.
    count = ops["sql"]("""SELECT count(*) FROM (
        SELECT id FROM public.plugin_tasks WHERE status NOT IN ('SUCCEEDED','FAILED','CANCELLED')
        UNION ALL
        SELECT "taskId" FROM public.plugin_task_final_failures WHERE status NOT IN ('SUCCEEDED','FAILED','SUPPRESSED','UNKNOWN')
        UNION ALL
        SELECT id FROM public.plugin_task_execution_slots WHERE state IN ('ACTIVE','LINGERING')
    ) active_tasks;""")
    if count != "0":
        raise RuntimeError("STOP: B has nonterminal plugin tasks, hooks, or execution slots")


def replay_schema_check():
    script = """const run = require('node:child_process').spawnSync;
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set('options', '-c default_transaction_read_only=on');
const check = run(process.execPath, [
  require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-url',
  url.toString(), '--to-schema-datamodel', 'prisma/schema', '--exit-code'
], { encoding: 'utf8' });
process.exit(check.status ?? 1);"""
    check = subprocess.run(["docker", "exec", "-w", "/app/apps/api", ops["container"]("api-1"),
                            "node", "-e", script], capture_output=True, timeout=45)
    if check.returncode != 0:
        # Prisma can print the datasource in errors; do not disclose its raw output.
        raise RuntimeError(f"STOP: B read-only Prisma schema check failed (exit {check.returncode})")


def replay_core_schema_digest():
    # The database-side schema-only snapshot also works if both APIs fail to
    # start. Ignore pg_dump's randomly generated restore guard.
    dump = subprocess.run(["docker", "exec", ops["container"]("postgres"), "pg_dump", "--schema-only",
                           "--schema=public", "-U", "postgres", "-d", ops["DB"]],
                          capture_output=True, timeout=45, check=True).stdout
    lines = [line for line in dump.splitlines() if not line.startswith((b"\\restrict ", b"\\unrestrict "))]
    if not lines:
        raise RuntimeError("STOP: B read-only Core schema snapshot was empty")
    return hashlib.sha256(b"\n".join(lines)).hexdigest()


def replay_worker_boots(residents):
    hosts = {}
    for role in WORKER_ROLES:
        host = out("docker", "inspect", "--format", "{{.Config.Hostname}}", residents[role]["containerId"])
        hosts[host] = role
    boots = {}
    rows = ops["sql"]("""SELECT "bootNonce", hostname FROM public.core_processes
      WHERE kind='worker' AND state='LIVE'
        AND "heartbeatAt" >= (clock_timestamp() AT TIME ZONE 'UTC') - interval '30 seconds';""")
    for row in rows.splitlines():
        boot, host = row.split("|")
        if host in hosts:
            role = hosts[host]
            if role in boots:
                raise ApplicationReplayError("Multiple fresh B Worker heartbeats match one replica")
            boots[role] = boot
    if set(boots) != set(WORKER_ROLES) or len(set(boots.values())) != len(WORKER_ROLES):
        raise ApplicationReplayError("Expected two distinct fresh B Worker boot identities")
    return boots


def check_replay_applications(candidate, residents, previous, previous_boots, *, require_replacement):
    for service, role in APPLICATION_ROLES.items():
        actual = residents.get(service)
        if (not actual or actual["health"] != "healthy" or actual["imageId"] != candidate["images"][role]["id"]
                or require_replacement and actual["containerId"] == previous[service]["containerId"]):
            raise ApplicationReplayError(f"B application postcheck failed for {service}")
    boots = replay_worker_boots(residents)
    prior_nonces = set(previous_boots.values())
    for role in WORKER_ROLES:
        replaced = residents[role]["containerId"] != previous[role]["containerId"]
        if replaced and boots[role] in prior_nonces:
            raise ApplicationReplayError(f"B Worker {role} still reports an earlier boot identity")
    return boots


def verify_replay_assets(source, before, live, residents, mounted, fixture, qa_before, schema_before):
    verify_replay_stores(before, residents, mounted)
    if (any(residents[role] != live[role] for role in EXPECTED_RESIDENTS - APPLICATION_ROLES.keys())
            or histories(source) != before["migrationCount"]
            or fixture["fixture_state"](ops) != qa_before
            or replay_core_schema_digest() != schema_before):
        raise RuntimeError("STOP: B replay altered a protected service, migration, QA fixture, or schema")
    require_drained_tasks()


def run_application_switch(compose, log_path):
    with log_path.open("xb") as log:
        subprocess.run([*compose, "up", "-d", "--no-build", "--pull", "never", "--no-deps",
                        "--wait", "--wait-timeout", "400", *APPLICATION_ROLES],
                       stdout=log, stderr=subprocess.STDOUT, check=True, timeout=435)


def record_provenance(manifest, pending_path):
    with pending_path.open("x", encoding="utf-8") as pending:
        json.dump(manifest, pending, indent=2)
    pending_path.replace(root / "provenance.json")


def replay(source, check_only=False, reviewed_dockerfile_sha256=None):
    with ops["certification_exclusion"]():
        _, before = ops["access"]()
        if source == before["source"]:
            raise RuntimeError("The requested source is already deployed")
        if protected_changes(before["source"], source, reviewed_dockerfile_sha256):
            raise RuntimeError("STOP: replay requires identical Core schema, migrations and deployment topology")
        subprocess.run(["git", "merge-base", "--is-ancestor", source, "dev"], check=True)
        if histories(before["source"]) != before["migrationCount"] or histories(source) != before["migrationCount"]:
            raise RuntimeError("STOP: expected B migration inventory differs")
        current = archived_release(before["source"])
        candidate = archived_release(source)
        if current["archiveSha256"] != before["sourceArchiveSha256"]:
            raise RuntimeError("STOP: active B archive differs from provenance")
        current_overlay = verified_overlay(before["source"], current)
        if current_overlay.resolve() != Path(before["composeImageOverlay"]).resolve():
            raise RuntimeError("STOP: active B overlay differs from provenance")
        overlay = verified_overlay(source, candidate)
        compose = replay_compose(overlay)
        prior_compose = replay_compose(current_overlay)
        if replay_shape(prior_compose, before["source"], current, before["subnet"]) != replay_shape(
                compose, source, candidate, before["subnet"]):
            raise RuntimeError("STOP: effective B deployment configuration differs")
        configs = ("compose.yml", "edge.conf.template", "api-lb.conf")
        for name in configs:
            if hashlib.sha256((site / name).read_bytes()).hexdigest() != before["proxyConfig"][name]["site"]:
                raise RuntimeError("STOP: deployed B topology file differs from provenance")
        live, mounted = replay_residents()
        verify_replay_stores(before, live, mounted)
        if live != before["services"] or any(live[service]["imageId"] != current["images"][role]["id"]
                                             for service, role in APPLICATION_ROLES.items()):
            raise RuntimeError("STOP: current B residents differ from recorded image provenance")
        fixture = runpy.run_path(str(Path(__file__).with_name("worker-qa-b.py")))
        qa_before = fixture["fixture_state"](ops)
        if qa_before[0] is None or not qa_before[0]["enabled"]:
            raise RuntimeError("STOP: expected B QA fixture is not enabled")
        replay_schema_check()
        schema_before = replay_core_schema_digest()
        initial_boots = replay_worker_boots(live)
        require_drained_tasks()
        pending_path = root / "provenance.pending.json"
        if pending_path.exists():
            raise RuntimeError("STOP: a previous rollout still has pending provenance")
        if check_only:
            print(f"Replay preflight passed for {before['source']} -> {source}")
            return
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S")
        suffix = f"images-{source[:12]}.replay-{stamp}-{uuid.uuid4().hex[:8]}"
        log_path = site / f"{suffix}.rollout.log"
        evidence_dir = root / "evidence"
        evidence_dir.mkdir(exist_ok=True)
        snapshot_path = evidence_dir / f"{suffix}.previous.json"
        with snapshot_path.open("x", encoding="utf-8") as snapshot:
            json.dump(before, snapshot, indent=2)
        print(f"Previous B provenance: {snapshot_path}", flush=True)
        error = None
        try:
            run_application_switch(compose, log_path)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as failure:
            error = failure
        if error is None:
            services, mounted = replay_residents(allow_incomplete_apps=True)
            verify_replay_assets(source, before, live, services, mounted, fixture, qa_before, schema_before)
            try:
                boots = check_replay_applications(candidate, services, live, initial_boots, require_replacement=True)
            except ApplicationReplayError as failure:
                error = failure
        if error is not None:
            failed, mounted = replay_residents(allow_incomplete_apps=True)
            verify_replay_assets(before["source"], before, live, failed, mounted, fixture, qa_before, schema_before)
            archived_release(before["source"])
            verified_overlay(before["source"], current)
            recovery_log = site / f"{suffix}.restore.log"
            run_application_switch(prior_compose, recovery_log)
            restored, mounted = replay_residents(allow_incomplete_apps=True)
            verify_replay_assets(before["source"], before, live, restored, mounted, fixture, qa_before, schema_before)
            restored_boots = check_replay_applications(current, restored, live, initial_boots, require_replacement=False)
            replay_schema_check()
            require_drained_tasks()
            record_provenance({**before, "services": restored, "workerBoots": restored_boots,
                               "replayRecovery": {"failedTarget": source, "log": str(log_path),
                                                  "restoreLog": str(recovery_log),
                                                  "previousProvenance": str(snapshot_path)}}, pending_path)
            raise RuntimeError("B replay failed; previous application images restored") from error
        replay_schema_check()
        require_drained_tasks()
        after = {**before, "source": source, "sourceArchiveSha256": candidate["archiveSha256"],
                 "services": services, "workerBoots": boots, "composeImageOverlay": str(overlay),
                 "previousSource": before["source"],
                 "replay": {"log": str(log_path), "previousProvenance": str(snapshot_path)}}
        record_provenance(after, pending_path)
        print(source)


def rollout(source, only_build, adopt_shop_network=False, reviewed_dockerfile_sha256=None):
    _, before = ops["access"]()
    if source == before["source"]:
        raise RuntimeError("The requested source is already deployed")
    changed = protected_changes(before["source"], source, reviewed_dockerfile_sha256)
    topology = {"deploy/compose/compose.yml", "deploy/compose/api-lb.conf", "deploy/compose/edge.conf.template"}
    if reviewed_dockerfile_sha256 is not None and changed:
        raise RuntimeError("STOP: a reviewed build recipe does not authorize schema or topology changes")
    if (changed - topology or (changed and not adopt_shop_network and before.get("proxySource") != source)):
        raise RuntimeError("Unexpected schema or deployment change")
    if adopt_shop_network and changed != topology:
        raise RuntimeError("Expected the reviewed three-file Shop topology change")
    histories(source)
    subprocess.run(["git", "merge-base", "--is-ancestor", source, "dev"], check=True)
    candidate = build(source)
    if only_build:
        if reviewed_dockerfile_sha256 is not None:
            overlay = site / ("images-" + source[:12] + ".json")
            if not overlay.exists():
                with overlay.open("x", encoding="utf-8") as stream:
                    json.dump({"services": {service: {"image": candidate["images"][role]["tag"],
                        "build": {"args": {"REVISION": source}}} for service, role in IMAGE_ROLES.items()}}, stream, indent=2)
            verified_overlay(source, candidate)
        return
    roles = {"api-1":"backend","api-2":"backend","worker-1":"backend","worker-2":"backend",
             "db-init":"backend","silo-volume-init":"backend","admin":"admin","shop":"shop"}
    immutable = {service:ops["container"](service) for service in ("postgres","redis","silo")}
    for role, image in candidate["images"].items():
        assert image_identity(image["tag"], role, source) == image["id"]
    overlay = site / ("images-"+source[:12]+".json")
    overlay.write_text(json.dumps({"services":{service:{"image":candidate["images"][role]["tag"],
                       "build":{"args":{"REVISION": source}}} for service,role in roles.items()}},indent=2),encoding="utf-8")
    compose = ["docker","compose","-p","jiffoo-performance","--env-file",str(site/".env"),
               "-f",str(site/"compose.yml"),"-f",str(site/"limits.json"),"-f",str(overlay)]
    if adopt_shop_network:
        if not before["subnet"].endswith(".0/24"):
            raise RuntimeError("Invalid existing B subnet")
        prefix = (before["subnet"].removesuffix("0/24")).encode()
        configs = {Path(path).name: subprocess.check_output(["git","show",f"{source}:{path}"]).replace(b"172.30.65.",prefix)
                   for path in topology}
        backup = root / ("site-before-" + source[:12])
        backup.mkdir()
        for name in configs:
            (backup/name).write_bytes((site/name).read_bytes())
        # The LB and Edge read bind-mounted files at startup. Take the scoped
        # maintenance window before swapping their configurations.
        out("docker","stop","-t","25",*(ops["container"](role) for role in ("edge","shop","api-lb")),timeout=100)
        for name, data in configs.items():
            (site/name).write_bytes(data)
    shape = json.loads(out(*compose,"config","--format","json"))
    assert shape["name"] == "jiffoo-performance"
    assert shape["services"]["edge"]["ports"][0]["published"] == "18448"
    assert all(not spec.get("ports") for name,spec in shape["services"].items() if name!="edge")
    if adopt_shop_network:
        shop = shape["services"]["shop"]
        assert "network_mode" not in shop and shop["networks"]["core"]["ipv4_address"] == prefix.decode()+"12"
        assert shape["networks"]["core"]["ipam"]["config"][0]["subnet"] == before["subnet"]
    log_path = overlay.with_suffix(".rollout.log")
    with log_path.open("xb") as log:
        subprocess.run([*compose,"up","-d","--no-build","--pull","never","--wait","--wait-timeout","400"],
                       stdout=log,stderr=subprocess.STDOUT,check=True,timeout=435)
    assert ops["identity"]() == before["databaseIdentity"]
    assert histories(source) == before["migrationCount"]
    assert all(ops["container"](name) == ident for name,ident in immutable.items())
    volumes = out("docker","volume","ls","-q","--filter","label=com.docker.compose.project=jiffoo-performance").splitlines()
    assert sorted(volumes) == sorted(before["volumes"])
    ids = out("docker","ps","-aq","--filter","label=com.docker.compose.project=jiffoo-performance").splitlines()
    residents = json.loads(out("docker","inspect",*ids))
    services = {}
    for item in residents:
        service = item["Config"]["Labels"]["com.docker.compose.service"]
        state = item["State"]
        services[service] = {"imageId":item["Image"],"containerId":item["Id"],"health":state.get("Health",{}).get("Status"),
                             "exitCode":state["ExitCode"],"restart":item["HostConfig"]["RestartPolicy"]["Name"]}
        if service in roles:
            assert item["Image"] == candidate["images"][roles[service]]["id"]
    assert len(services) == 14
    assert all(data["exitCode"] == 0 if name in {"db-init","silo-volume-init","silo-init"} else data["health"] == "healthy" for name,data in services.items())
    init = next(row for row in residents if row["Config"]["Labels"]["com.docker.compose.service"] == "db-init")
    result = subprocess.run(["docker","logs",init["Id"]],capture_output=True,encoding="utf-8",check=True,timeout=15)
    assert "migration history and schema match" in result.stdout + result.stderr
    ops["write_result"]("previous-rollout", before)
    boots = replay_worker_boots(services)
    after = {**before, "source":source,"sourceArchiveSha256":candidate["archiveSha256"],"services":services,
             "workerBoots":boots,"composeImageOverlay":str(overlay),"previousSource":before["source"]}
    after.pop("replay", None)
    after.pop("replayRecovery", None)
    if adopt_shop_network:
        after["proxySource"] = source
        after["proxyConfig"] = {name: {"site": hashlib.sha256(data).hexdigest()} for name, data in configs.items()}
    tmp = root / "provenance.pending.json"
    tmp.write_text(json.dumps(after,indent=2),encoding="utf-8")
    tmp.replace(root/"provenance.json")
    print(source)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--build-only", action="store_true")
    parser.add_argument("--adopt-shop-network", action="store_true")
    parser.add_argument("--replay", action="store_true", help="Switch only application containers to a retained immutable release")
    parser.add_argument("--check-only", action="store_true", help="Check replay compatibility without changing any container")
    parser.add_argument("--reviewed-dockerfile-sha256", help="Allow an exact build recipe change while requiring unchanged schema and deployment topology")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}",args.source):
        raise SystemExit("Use the entire reviewed commit SHA")
    if args.reviewed_dockerfile_sha256 is not None and (
            not re.fullmatch(r"[0-9a-f]{64}", args.reviewed_dockerfile_sha256)
            or not (args.replay or args.build_only) or args.adopt_shop_network):
        parser.error("A reviewed Dockerfile SHA-256 requires replay or build-only without a topology change")
    if args.replay:
        if args.build_only or args.adopt_shop_network:
            parser.error("--replay cannot be combined with --build-only or --adopt-shop-network")
        replay(args.source, args.check_only, args.reviewed_dockerfile_sha256)
    else:
        if args.check_only:
            parser.error("--check-only requires --replay")
        rollout(args.source,args.build_only,args.adopt_shop_network,args.reviewed_dockerfile_sha256)
