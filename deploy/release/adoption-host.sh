#!/bin/sh
# The detached local controller stages only externally confirmed receipt bytes.
adoption_stage() {
  [ "$mode" = acceptance ] || fail 'Historical adoption requires local acceptance mode'
  [ -f "$adoption" ] && [ ! -L "$adoption" ] || fail 'Adoption receipt must be a regular file'
  printf '%s\n' "$adoption_hash" | grep -Eq '^[a-f0-9]{64}$' || fail 'Invalid reviewed adoption SHA-256'
  cp "$adoption" "$work/adoption.json"
  [ "$(sha256sum "$work/adoption.json" | cut -d ' ' -f 1)" = "$adoption_hash" ] || fail 'Adoption receipt differs from the reviewed SHA-256'
  printf '%s\n' "$adoption_hash" > "$work/adoption.sha256"
}

adoption_node() {
  adoption_image=$1; shift
  docker run --rm -i --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true \
    --network none --read-only --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint node --mount "type=bind,source=$work,target=/work,readonly" "$adoption_image" - "$@"
}

adoption_host_path() {
  case "$1" in
    [A-Za-z]:*)
      if command -v wslpath >/dev/null 2>&1; then wslpath -u "$1"; return; fi
      drive=$(printf '%s' "$1" | cut -c 1 | tr '[:upper:]' '[:lower:]')
      suffix=$(printf '%s' "$1" | cut -c 3- | tr '\\' '/')
      printf '/run/desktop/mnt/host/%s%s\n' "$drive" "$suffix";;
    /*) printf '%s\n' "$1";;
    *) return 1;;
  esac
}

adoption_backend_contract() (
  adoption_node "$1" <<'NODE'
const { readFileSync, readdirSync, realpathSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { dirname } = require('node:path');
const appRequire = createRequire('/app/apps/api/package.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const api = '/app/apps/api/';
const files = ['/app/deploy/compose/db-init.mjs'];
for (const entry of readdirSync(api + 'prisma/migrations', { withFileTypes: true })) {
  if (entry.isDirectory()) files.push(api + 'prisma/migrations/' + entry.name + '/migration.sql');
}
for (const entry of readdirSync(api + 'prisma/schema', { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.prisma')) files.push(api + 'prisma/schema/' + entry.name);
}
const versions = [appRequire('prisma/package.json').version, appRequire('pg/package.json').version];
function packagePayload(entry) {
  const root = dirname(realpathSync(entry));
  const results = [];
  function visit(directory, prefix) {
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix + file.name;
      if (file.isDirectory() && file.name !== 'node_modules') visit(directory + '/' + file.name, relative + '/');
      else if (file.isFile()) results.push([relative, hash(readFileSync(directory + '/' + file.name))]);
    }
  }
  visit(root, '');
  return results.sort(([left], [right]) => left.localeCompare(right, 'en'));
}
const launcher = hash(readFileSync('/usr/local/bin/docker-entrypoint.sh'));
const node = { version: process.versions.node, sha256: hash(readFileSync(process.execPath)) };
const prisma = appRequire.resolve('prisma/package.json');
const engines = createRequire(prisma).resolve('@prisma/engines/package.json');
const dependencies = [prisma, engines, appRequire.resolve('pg/package.json')].map(packagePayload);
function contractFile(path) {
  const bytes = readFileSync(path);
  // Only parser inputs accept a checkout line-ending difference. Migration
  // SQL remains byte-exact and is also checked against the live ledger.
  if (!path.endsWith('.mjs') && !path.endsWith('.prisma')) return hash(bytes);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes) || /\r(?!\n)/.test(text)) throw new Error('Invalid initializer input encoding');
  return hash(Buffer.from(text.replace(/\r\n/g, '\n')));
}
const database = hash(JSON.stringify([versions, launcher, dependencies, files.sort().map(path => [path, contractFile(path)])]));
const fs = require('node:fs');
fs.accessSync('/dev/null', fs.constants.R_OK);
try { fs.accessSync('/perf16-adoption-nonexistent-probe', fs.constants.W_OK); process.exit(1); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
console.log(JSON.stringify({ 'db-init': database, 'silo-volume-init': hash(launcher), node }));
NODE
)

adoption_bind_hashes() (
  : > "$work/adoption-bind-hashes.tsv"
  for entry in 'api-lb|/etc/nginx/nginx.conf|api-lb.conf' 'edge|/etc/nginx/templates/nginx.conf.template|edge.conf.template' 'edge|/docker-entrypoint.d/15-edge-hosts.envsh|15-edge-hosts.envsh' 'silo-init|/bootstrap/silo-init.sh|silo-init.sh'; do
    service=${entry%%|*}; rest=${entry#*|}; destination=${rest%%|*}; file=${rest#*|}
    id=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False)
    [ -n "$id" ] || fail 'Adopted read-only configuration bind is missing'
    docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{if not .RW}}{{printf "%s\t%s\n" .Destination .Source}}{{end}}{{end}}{{end}}' "$id" > "$work/adoption-runtime-binds.tsv"
    actual=$(awk -F '\t' -v destination="$destination" '$1 == destination {print $2}' "$work/adoption-runtime-binds.tsv")
    [ -n "$actual" ] || fail 'Adopted read-only configuration bind is missing'
    actual_host=$(adoption_host_path "$actual")
    for path in "$actual_host" "$current/deploy/compose/$file" "$target/deploy/compose/$file"; do
      [ -f "$path" ] && [ ! -L "$path" ] || fail 'Adopted configuration bind must be a regular file'
    done
    for alias in "$actual" "$actual_host"; do
      printf '%s\t%s\n' "$alias" "$(sha256sum "$actual_host" | cut -d ' ' -f 1)" >> "$work/adoption-bind-hashes.tsv"
    done
    for phase in current target; do
      case "$phase" in current) path=$current;; target) path=$target;; esac
      value=$(sha256sum "$path/deploy/compose/$file" | cut -d ' ' -f 1)
      printf '%s\t%s\n' "/$phase/deploy/compose/$file" "$value" >> "$work/adoption-bind-hashes.tsv"
      printf '%s\t%s\n' "$path/deploy/compose/$file" "$value" >> "$work/adoption-bind-hashes.tsv"
    done
  done
  adoption_node "$2" <<'NODE' > "$work/adoption-bind-hashes.json"
const { readFileSync } = require('node:fs');
const entries = readFileSync('/work/adoption-bind-hashes.tsv', 'utf8').trimEnd().split('\n').map(row => row.split('\t'));
if (entries.some(row => row.length !== 2 || !/^[a-f0-9]{64}$/.test(row[1]))) process.exit(1);
console.log(JSON.stringify(Object.fromEntries(entries)));
NODE
)

adoption_refresh() (
  [ "$#" -eq 1 ] || exit 1
  docker network inspect "${project}_core" > "$work/adoption-networks.json"
  mounts=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.oneoff=False)
  [ -n "$mounts" ] || exit 1
  volume_names=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}' $mounts | sort -u)
  [ -n "$volume_names" ] || exit 1
  docker volume inspect $volume_names > "$work/adoption-volumes.json"
  identity=$(docker exec "$1" sh -c 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d jiffoo_core -c "SELECT current_database() || chr(58) || system_identifier FROM pg_control_system()"' 2>/dev/null)
  printf '%s\n' "$identity" | grep -Eq '^jiffoo_core:[1-9][0-9]{0,19}$' || fail 'Cannot verify the adopted PostgreSQL cluster identity'
  printf '{"databaseIdentity":"%s"}\n' "$identity" > "$work/adoption-resources.json"
  adoption_bind_hashes "$1" "$image"
)

adoption_collect() (
  adop_current_image=$1; adop_target_image=$2; adop_postgres=$3
  archive_dir=$(dirname "$adoption")/archives
  adoption_node "$adop_current_image" <<'NODE' > "$work/adoption-rows.tsv"
const { readFileSync } = require('node:fs');
const input = JSON.parse(readFileSync('/work/adoption.json', 'utf8'));
const services = ['db-init','silo-volume-init','silo-init'];
if (Object.keys(input.initializers).length !== services.length) process.exit(1);
for (const service of services) {
  const { sourceCommit, archiveSha256, imageId } = input.initializers[service];
  if (!/^[a-f0-9]{40}$/.test(sourceCommit) || !/^[a-f0-9]{64}$/.test(archiveSha256) || !/^sha256:[a-f0-9]{64}$/.test(imageId)) process.exit(1);
  console.log([service, sourceCommit, archiveSha256, imageId].join('\t'));
}
NODE
  while IFS="$(printf '\t')" read -r service source_commit archive_hash image_id; do
    archive="$archive_dir/$source_commit.tar"
    [ -f "$archive" ] && [ ! -L "$archive" ] && [ "$(sha256sum "$archive" | cut -d ' ' -f 1)" = "$archive_hash" ] || fail 'Historical initialization archive is missing or changed'
    [ "$(git get-tar-commit-id < "$archive")" = "$source_commit" ] || fail 'Historical initialization archive source differs'
    docker image inspect "$image_id" > "$work/adoption-image-$service.json"
    case "$service" in
      db-init)
        tar -xOf "$archive" deploy/compose/db-init.mjs > "$work/adoption-archived-db-init.mjs"
        docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint cat "$image_id" /app/deploy/compose/db-init.mjs > "$work/adoption-historical-db-init.mjs"
        cmp -s "$work/adoption-archived-db-init.mjs" "$work/adoption-historical-db-init.mjs" || fail 'Historical database initializer differs from the verified archive'
        adoption_backend_contract "$image_id" > "$work/adoption-historical-$service.json"
        ;;
      silo-volume-init) adoption_backend_contract "$image_id" > "$work/adoption-historical-$service.json";;
      silo-init) tar -xOf "$archive" deploy/compose/silo-init.sh > "$work/adoption-archived-silo-init.sh";;
      *) fail 'Unsupported historical initializer';;
    esac
  done < "$work/adoption-rows.tsv"

  silo_init=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=silo-init --filter label=com.docker.compose.oneoff=False)
  [ -n "$silo_init" ] || fail 'Installed Silo initializer is missing'
  silo_script=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/bootstrap/silo-init.sh"}}{{.Source}}{{end}}{{end}}' "$silo_init")
  silo_script=$(adoption_host_path "$silo_script")
  for script in "$silo_script" "$current/deploy/compose/silo-init.sh" "$target/deploy/compose/silo-init.sh"; do
    [ -f "$script" ] && [ ! -L "$script" ] && cmp -s "$script" "$work/adoption-archived-silo-init.sh" || fail 'Silo initializer script differs from the verified historical archive'
  done
  silo_hash=$(sha256sum "$work/adoption-archived-silo-init.sh" | cut -d ' ' -f 1)
  adoption_backend_contract "$adop_current_image" > "$work/adoption-contract-current.json"
  adoption_backend_contract "$adop_target_image" > "$work/adoption-contract-target.json"
  adoption_node "$adop_current_image" "$silo_hash" <<'NODE' > "$work/adoption-context.json"
const { readFileSync } = require('node:fs');
const json = name => JSON.parse(readFileSync('/work/' + name, 'utf8'));
const input = json('adoption.json');
const historicalImages = {}, archivedSources = {};
for (const [service, row] of Object.entries(input.initializers)) {
  historicalImages[row.imageId] = json('adoption-image-' + service + '.json');
  archivedSources[row.sourceCommit] = row.archiveSha256;
}
const executable = Object.fromEntries(['current','target'].map(phase => [phase, json('adoption-contract-' + phase + '.json')]));
const contractHashes = Object.fromEntries(Object.entries(executable).map(([phase, {node, ...contracts}]) => [phase, { ...contracts, 'silo-init': process.argv[2] }]));
for (const role of ['db-init','silo-volume-init']) {
  const measured = json('adoption-historical-' + role + '.json');
  const historical = measured[role];
  if (historical !== contractHashes.current[role] || historical !== contractHashes.target[role]) {
    console.error('Historical initializer executable inputs differ: ' + role);
    process.exit(1);
  }
  // The reviewed historical transition updated Node 24, not the initializer
  // contract. Both exact binaries are measured from their verified images;
  // any other runtime transition needs a new compatibility assessment.
  const supportedNode = (left, right) => left.sha256 === right.sha256 && left.version === right.version ||
    left.version === '24.13.1' && right.version === '24.24.0' &&
    left.sha256 === 'd95de52ccb76fb2c5775bf176f29f3025e4b19352c092aad51ce5d930717359f' &&
    right.sha256 === '33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f';
  if (!supportedNode(measured.node, executable.current.node) || !supportedNode(measured.node, executable.target.node)) {
    console.error('Unreviewed initialization runtime transition: ' + role);
    process.exit(1);
  }
}
console.log(JSON.stringify({ historicalImages, archivedSources, contractHashes, executableNodes: Object.fromEntries(Object.entries(executable).map(([phase, row]) => [phase, row.node])) }));
NODE
  adoption_refresh "$adop_postgres"
)
