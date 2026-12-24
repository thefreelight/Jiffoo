"""Build and roll a committed Environment B revision without recreating its stores."""
import argparse
import hashlib
import json
import re
import runpy
import subprocess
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


def rollout(source, only_build, adopt_shop_network=False):
    _, before = ops["access"]()
    if source == before["source"]:
        raise RuntimeError("The requested source is already deployed")
    changed = set(out("git", "diff", "--name-only", before["source"], source, "--", "apps/api/prisma", "deploy/compose").splitlines())
    topology = {"deploy/compose/compose.yml", "deploy/compose/api-lb.conf", "deploy/compose/edge.conf.template"}
    if (changed - topology or (changed and not adopt_shop_network and before.get("proxySource") != source)):
        raise RuntimeError("Unexpected schema or deployment change")
    if adopt_shop_network and changed != topology:
        raise RuntimeError("Expected the reviewed three-file Shop topology change")
    histories(source)
    subprocess.run(["git", "merge-base", "--is-ancestor", source, "dev"], check=True)
    candidate = build(source)
    if only_build:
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
    after = {**before, "source":source,"sourceArchiveSha256":candidate["archiveSha256"],"services":services,
             "composeImageOverlay":str(overlay),"previousSource":before["source"]}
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
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}",args.source):
        raise SystemExit("Use the entire reviewed commit SHA")
    rollout(args.source,args.build_only,args.adopt_shop_network)
