#!/bin/sh
set -eu
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
usage() { fail 'Usage: jiffoo-host update --project NAME --current-release DIR --target-release DIR --target-commit SHA --state-dir DIR --backup-dir DIR --actor ID [--plugin-packages DIR] [--confirm PLAN_SHA256] [--plan | --resume | --restore-prior | --restart] [--acceptance [--adoption FILE --adoption-sha256 HASH [--retire-initializers | --retirement-state DIR] [--reuse-backup-sha256 HASH]]]'; }
[ "${1:-}" = update ] || usage
shift
project= current= target= commit= state_dir= backup_dir= packages= actor= mode=ghcr action=update confirmation= adoption= adoption_hash= retire= retirement= reuse_backup=
seen=' '
while [ "$#" -gt 0 ]; do
  option=$1; shift
  case "$seen" in *" $option "*) usage;; esac
  seen="$seen$option "
  case "$option" in
    --project|--current-release|--target-release|--target-commit|--state-dir|--backup-dir|--plugin-packages|--actor|--confirm|--adoption|--adoption-sha256|--retirement-state|--reuse-backup-sha256)
      [ "$#" -gt 0 ] && [ -n "$1" ] || usage
      case "$1" in --*) usage;; esac
      value=$1; shift
      case "$option" in
        --project) project=$value;; --current-release) current=$value;; --target-release) target=$value;; --target-commit) commit=$value;;
        --state-dir) state_dir=$value;; --backup-dir) backup_dir=$value;; --plugin-packages) packages=$value;; --actor) actor=$value;; --confirm) confirmation=$value;;
        --adoption) adoption=$value;; --adoption-sha256) adoption_hash=$value;;
        --retirement-state) retirement=$value;; --reuse-backup-sha256) reuse_backup=$value;;
      esac;;
    --plan|--resume|--restore-prior|--restart) [ "$action" = update ] || usage; action=${option#--};;
    --acceptance) mode=acceptance;;
    --retire-initializers) retire=1;;
    *) usage;;
  esac
done
[ -n "$project" ] && [ -n "$current" ] && [ -n "$target" ] && [ -n "$commit" ] && [ -n "$state_dir" ] && [ -n "$backup_dir" ] && [ -n "$actor" ] || usage
if [ -n "$adoption$adoption_hash" ]; then
  [ "$mode" = acceptance ] && [ -n "$adoption" ] && [ -n "$adoption_hash" ] && [ -z "$packages" ] || usage
  [ ! -L "$adoption" ] && [ -f "$adoption" ] || fail 'Adoption receipt must be a regular file'
  printf '%s\n' "$adoption_hash" | grep -Eq '^[a-f0-9]{64}$' || fail 'Adoption receipt requires an independently reviewed SHA-256'
  adoption=$(cd "$(dirname "$adoption")" && printf '%s/%s\n' "$(pwd -P)" "$(basename "$adoption")")
fi
case "$project" in ''|*[!a-z0-9_-]*|[-_]*) usage;; esac
[ "${#project}" -le 80 ] || usage
case "$commit" in *[!a-f0-9]*|'') usage;; esac
[ "${#commit}" -eq 40 ] || usage
[ "$(uname -s)" = Linux ] || fail 'Core update host command requires Linux'
command -v docker >/dev/null; docker compose version >/dev/null
current=$(cd "$current" && pwd -P); target=$(cd "$target" && pwd -P)
normalize_new() { parent=$(cd "$(dirname "$1")" && pwd -P); printf '%s/%s' "$parent" "$(basename "$1")"; }
state_dir=$(normalize_new "$state_dir"); backup_dir=$(normalize_new "$backup_dir")
if [ -n "$retire$retirement" ]; then
  [ -n "$adoption" ] && { [ -z "$retire" ] || [ -z "$retirement" ]; } || usage
  [ -z "$retirement" ] || retirement=$(cd "$retirement" && pwd -P)
fi
if [ -n "$reuse_backup" ]; then
  printf '%s\n' "$reuse_backup" | grep -Eq '^[a-f0-9]{64}$' || usage
  [ -n "$adoption" ] && [ ! -L "$backup_dir" ] && [ -f "$backup_dir/backup.sha256" ] && [ "$(cat "$backup_dir/backup.sha256")" = "$reuse_backup" ] || fail 'Reusable backup confirmation differs'
fi
for path in "$current" "$target" "$state_dir" "$backup_dir"; do
  case "$path" in *','*|*'
'*|*'	'*|*/../*|*/./*|*/..|*/.) fail 'Unsupported update path';; esac
done
[ "$state_dir" != "$backup_dir" ] && [ "$state_dir" != "$current" ] && [ "$state_dir" != "$target" ] || fail 'Update paths must be distinct'
case "$state_dir/" in "$current/"*|"$target/"*) fail 'State directory must be outside release directories';; esac
case "$backup_dir/" in "$state_dir/"*|"$current/"*|"$target/"*) fail 'Backup directory must be outside state and release directories';; esac
[ ! -L "$state_dir" ] && [ ! -L "$backup_dir" ] || fail 'Update directory symlinks are forbidden'
[ -z "$packages" ] || packages=$(cd "$packages" && pwd -P)
image=$(sed -n 's/^ *"verifierImage": *"\([^"]*\)",*$/\1/p' "$current/release.json")
target_image=$(sed -n 's/^ *"verifierImage": *"\([^"]*\)",*$/\1/p' "$target/release.json")
for reference in "$image" "$target_image"; do
  if [ "$mode" = acceptance ]; then printf '%s\n' "$reference" | grep -Eq '^sha256:[a-f0-9]{64}$' || fail 'Invalid acceptance backend';
  else printf '%s\n' "$reference" | grep -Eq '^ghcr.io/thefreelight/jiffoo-core-backend@sha256:[a-f0-9]{64}$' || fail 'Invalid release backend'; fi
done
# The trusted current entrypoint verifies target bytes before executing target code.
current_commit=$(sed -n 's/^ *"sourceCommit": *"\([a-f0-9]*\)",*$/\1/p' "$current/release.json")
verify() {
  if [ "$mode" = acceptance ]; then JIFFOO_VERIFY_PROJECT=$project sh "$current/bin/jiffoo-host" verify "$1" "$2" --acceptance;
  else JIFFOO_VERIFY_PROJECT=$project sh "$current/bin/jiffoo-host" verify "$1" "$2"; fi
}
tooling=$(cd "$(dirname "$0")" && pwd -P)
. "$tooling/host-lock.sh"
if [ "$action" = resume ]; then
  stale=/tmp/.jiffoo-host-$project.lock
  if [ -d "$stale" ]; then
    [ -f "$stale/update-state" ] && [ "$(cat "$stale/update-state")" = "$state_dir" ] || fail 'Stale lock does not belong to this update; investigate explicitly'
    [ -f "$stale/boot" ] && [ -f "$stale/pid" ] || fail 'Incomplete stale lock evidence'
    if [ "$(cat "$stale/boot")" = "$(cat /proc/sys/kernel/random/boot_id)" ]; then
      ! kill -0 "$(cat "$stale/pid")" 2>/dev/null || fail 'Update lock owner is still alive'
      [ ! -f "$stale/child-pid" ] || ! kill -0 "$(cat "$stale/child-pid")" 2>/dev/null || fail 'Inherited backup operation is still alive'
    fi
    [ -z "$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=io.jiffoo.host-helper=true)" ] || fail 'Unknown live host helper blocks crash recovery'
    rm -f "$stale/token" "$stale/pid" "$stale/boot" "$stale/update-state" "$stale/child-pid"
    rmdir "$stale" || fail 'Stale lock contains unknown files; investigate explicitly'
  fi
fi
host_lock_acquire
work=$(mktemp -d)
phase=identity
changed=0
success=0
snapshot_ready=0
state_ready=0
state_mount=$state_dir
prepared_state=
adoption_collected=0
postgres=
state() {
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  [ -n "$ids" ] || fail 'Installed project containers are missing'
  docker inspect $ids > "$work/state.json"
  mounted=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}' $ids | sort -u)
  if [ -n "$mounted" ]; then docker volume inspect $mounted > "$work/volumes.json";
  else printf '%s\n' '[]' > "$work/volumes.json"; fi
  postgres=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=postgres --filter label=com.docker.compose.oneoff=False)
  [ -n "$postgres" ] || fail 'Installed PostgreSQL is missing'
  if [ "$adoption_collected" -eq 1 ]; then adoption_refresh "$postgres"; fi
}
helper() {
  command=$1; shift
  set -- docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network "container:$postgres" \
    --read-only --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --entrypoint node \
    --mount "type=bind,source=$current,target=/current,readonly" --mount "type=bind,source=$target,target=/target,readonly" \
    --mount "type=bind,source=$work,target=/work" "$@"
  [ "$state_ready" -eq 0 ] || set -- "$@" --mount "type=bind,source=$state_mount,target=/state"
  [ ! -f "$backup_dir/backup.sha256" ] || set -- "$@" --mount "type=bind,source=$backup_dir,target=/backup,readonly"
  [ -z "$packages" ] || set -- "$@" --mount "type=bind,source=$packages,target=/plugins,readonly"
  if [ -n "$adoption" ]; then
    for module in update.mjs backup.mjs adoption.mjs adoption-context.mjs retirement.mjs; do
      set -- "$@" --mount "type=bind,source=$work/tooling/$module,target=/app/deploy/release/$module,readonly"
    done
  fi
  [ -z "$retirement" ] || set -- "$@" --mount "type=bind,source=$retirement,target=/retirement,readonly"
  "$@" "$target_image" /app/deploy/release/update.mjs "$command" "$project" "$mode" "${helper_phase:-}"
}
journal() { helper_phase=$1; helper journal; helper_phase=; }
finish_retirement() {
  if [ -f "$state_dir/initializer-retirement-intent.json" ] && [ -z "$retirement" ]; then
    state || return 1
    if ! grep -q '"retirementIntentHash"' "$state_dir/journal.json"; then helper retirement-prepare || return 1; fi
    helper retirement-remaining > "$work/retirement-ids" || return 1
    while IFS= read -r id; do
      printf '%s\n' "$id" | grep -Eq '^[a-f0-9]{64}$' || return 1
      docker rm "$id" >/dev/null || return 1
    done < "$work/retirement-ids"
    state || return 1
    helper retirement-complete || return 1
    retirement=$state_dir
  fi
}
compose_prior() { docker compose --project-name "$project" -f "$state_dir/prior-config.json" "$@"; }
compose_target() { docker compose --project-name "$project" -f "$state_dir/next-config.json" "$@"; }
stop_apps() {
  if [ -n "$adoption" ]; then
    # Stop externally reachable services first. Do not touch any initializer.
    for service in edge shop admin api-lb api-1 api-2 worker-1 worker-2 redis silo; do
      id=$(adopted_instance "$service") || return 1
      docker stop -t 45 "$id" >/dev/null || return 1
    done
    return 0
  fi
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  for id in $ids; do
    service=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id")
    [ "$service" = postgres ] || docker stop -t 45 "$id" >/dev/null
  done
}
adopted_instance() {
  instance=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False) || return 1
  printf '%s\n' "$instance" | grep -Eq '^[a-f0-9]{12,64}$' && [ "$(printf '%s\n' "$instance" | wc -l)" -eq 1 ] || return 1
  printf '%s\n' "$instance"
}
wait_adopted_storage() {
  count=0
  while [ "$count" -lt 180 ]; do
    all=1
    for role in postgres redis silo; do
      id=$(adopted_instance "$role") || return 1
      status=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$id") || return 1
      [ "$status" = 'running healthy' ] || all=0
    done
    [ "$all" -eq 0 ] || return 0
    count=$((count + 1)); sleep 1
  done
  return 1
}
start_adopted_apps() {
  # Existing durable services are started by exact container identity. Only
  # active application roles may be recreated. Compose cannot start dependencies
  # or create the explicitly external adopted storage and network.
  for service in redis silo; do
    id=$(adopted_instance "$service") || return 1
    docker start "$id" >/dev/null || return 1
  done
  wait_adopted_storage || return 1
  for roles in 'api-1 api-2 worker-1 worker-2' 'api-lb' 'admin shop' 'edge'; do
    docker compose --project-name "$project" -f "$1" up -d --force-recreate --no-build --no-deps --wait --wait-timeout 600 $roles >> "$work/startup.log" 2>&1 || return 1
  done
}
health() {
  # Every service must be healthy, not only the proxy's static health endpoint.
  config=$1
  if [ -n "$adoption" ]; then
    : > "$work/startup.log"
    start_adopted_apps "$config" || { printf '%s\n' 'Adopted application startup failed; inspect private host evidence' >&2; return 1; }
    return 0
  fi
  docker compose --project-name "$project" -f "$config" up -d --force-recreate --no-build --wait --wait-timeout 600 postgres redis silo silo-init silo-volume-init db-init api-1 api-2 worker-1 worker-2 api-lb admin shop edge > "$work/startup.log" 2>&1 || { cat "$work/startup.log" >&2; return 1; }
}
rollback() {
  stop_apps || return 1
  finish_retirement || return 1
  state || return 1
  helper_phase=stopped
  if ! helper rollback-proof; then
    helper_phase=
    journal restore-required || true
    helper restore-command || true
    return 1
  fi
  helper_phase=
  printf 'Update rollback started after: %s\n' "$phase" >&2
  journal rollback-intent || return 1
  if [ "$snapshot_ready" -eq 1 ]; then helper restore || return 1; fi
  prior_config="$state_dir/prior-config.json"
  if [ -n "$retire" ] && [ -z "$retirement" ]; then prior_config="$state_dir/prior-v1-config.json"; fi
  if [ -n "$adoption" ]; then helper_phase=prior; helper adoption-start-proof || return 1; helper_phase=; fi
  health "$prior_config" || return 1
  state || return 1
  helper_phase=prior; helper health || return 1; helper_phase=
  journal rolled-back || return 1
  printf 'Prior release restored and healthy: %s\nManaged snapshot: %s/managed.json\nBackup: %s\n' "$current_commit" "$state_dir" "$backup_dir" >&2
}
audit_result=refused
audit_end() {
  [ -f "$work/audit-reached" ] || return 0
  state || return 1
  host_audit_program
  set -- docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network "container:$postgres" \
    --read-only --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --entrypoint node \
    --mount "type=bind,source=$current,target=/current,readonly" --mount "type=bind,source=$target,target=/target,readonly" --mount "type=bind,source=$work,target=/work,readonly"
  set -- "$@" --mount "type=bind,source=$work/host-audit.mjs,target=/host-audit.mjs,readonly"
  [ "$state_ready" -eq 0 ] || set -- "$@" --mount "type=bind,source=$state_dir,target=/state,readonly"
  [ ! -f "$backup_dir/backup.sha256" ] || set -- "$@" --mount "type=bind,source=$backup_dir,target=/backup,readonly"
  "$@" "$image" /host-audit.mjs update "$project" "$mode" "$actor" "$audit_result" "$action"
}
cleanup() {
  code=$?; trap - EXIT HUP INT TERM
  if [ "$changed" -eq 1 ] && [ "$success" -ne 1 ]; then
    if (set -e; rollback); then
      audit_result=rolled_back_before_migration
    else
      audit_result=stopped_in_maintenance_after_migration
      stop_apps || true
      printf 'Update recovery requires operator action; stack remains in maintenance. Journal: %s/journal.json\nBackup: %s\n' "$state_dir" "$backup_dir" >&2
    fi
    code=1
  fi
  [ "$success" -ne 1 ] || audit_result=succeeded
  [ "$action" != restore-prior ] && [ "$action" != resume ] || { [ "$success" -ne 1 ] || audit_result=rolled_back_before_migration; }
  audit_end || { printf '%s\n' 'Core host audit recording failed; preserve the host journal' >&2; code=1; }
  [ "$code" -eq 0 ] || printf 'Update failed during: %s\n' "$phase" >&2
  [ -z "$prepared_state" ] || rm -rf "$prepared_state"
  rm -rf "$work"
  host_lock_release || code=1
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
verify "$current" "$current_commit"; verify "$target" "$commit"
# Obtain the exact source inventory from its verified immutable backend, not its manifest.
docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network none --read-only \
  --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --entrypoint node "$image" --input-type=module -e '
    import { deploymentFiles } from "/app/deploy/release/identity.mjs";
    console.log(JSON.stringify({ sourceCommit: process.env.BUILD_SHA, verifierImage: process.argv[1], deploymentFiles }));
  ' "$image" > "$work/current-release-policy.json"
state
if [ -n "$adoption" ]; then
  mkdir -m 700 "$work/tooling"
  for file in update-host.sh host-lock.sh backup-host.sh adoption-host.sh update.mjs backup.mjs adoption.mjs adoption-context.mjs retirement.mjs; do
    [ -f "$tooling/$file" ] && [ ! -L "$tooling/$file" ] || fail 'Detached adoption tooling inventory is incomplete'
    cp "$tooling/$file" "$work/tooling/$file"
  done
  (cd "$work/tooling" && sha256sum update-host.sh host-lock.sh backup-host.sh adoption-host.sh update.mjs backup.mjs adoption.mjs adoption-context.mjs retirement.mjs | sha256sum | cut -d ' ' -f 1) > "$work/adoption-tooling.sha256"
  tooling=$work/tooling
  . "$tooling/adoption-host.sh"
  adoption_stage
  adoption_collect "$image" "$target_image" "$postgres"
  adoption_collected=1
fi
paths() {
  docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network none --read-only \
    --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --entrypoint node \
    --mount "type=bind,source=$current,target=/current,readonly" --mount "type=bind,source=$target,target=/target,readonly" --mount "type=bind,source=$work,target=/work" \
    "$target_image" /app/deploy/release/update.mjs paths "$project" "$mode" '' "$current" "$target" "$state_dir" "$backup_dir" "$actor" "$JIFFOO_HOST_LOCK_TOKEN" "$confirmation"
}
schema_diff() {
  selected_image=$1
  docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network "container:$postgres" \
    --read-only --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --entrypoint node \
    --mount "type=bind,source=$work,target=/work,readonly" "$selected_image" -e '
      const fs=require("fs"),cp=require("child_process");
      const rows=JSON.parse(fs.readFileSync("/work/state.json","utf8"));
      const api=rows.find(c=>c.Config.Labels["com.docker.compose.service"]==="api-1");
      const entry=api.Config.Env.find(e=>e.startsWith("DATABASE_URL="));
      const url=new URL(entry.slice(13));url.hostname="127.0.0.1";url.port="5432";
      for(const name of ["schema","connection_limit","pool_timeout"])url.searchParams.delete(name);
      const result=cp.spawnSync(process.execPath,[require.resolve("prisma/build/index.js"),"migrate","diff","--from-url",url.toString(),"--to-schema-datamodel","prisma/schema","--exit-code"],{cwd:"/app/apps/api",env:{...process.env,DATABASE_URL:url.toString()},encoding:"utf8",timeout:60000});
      if(result.status!==0){console.error("Database drift or unavailable schema inspection blocks update");process.exit(1);}
      console.info("Release schema diff: no difference");
    '
}
paths
[ -z "$retire" ] || : > "$work/retire"
[ -z "$reuse_backup" ] || printf '%s\n' "$reuse_backup" > "$work/reuse-backup.sha256"
helper image-plan > "$work/images.tsv"
while IFS="$(printf '\t')" read -r kind role reference; do
  docker image inspect "$reference" > "$work/$kind-$role.json"
done < "$work/images.tsv"
docker run --rm --label "com.docker.compose.project=$project" --label io.jiffoo.host-helper=true --network none --read-only --entrypoint node "$image" -e '
  const f=require("fs"),c=require("crypto");const root="/app/apps/api/prisma/migrations";
  console.log(JSON.stringify(f.readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>({name:x.name,checksum:c.createHash("sha256").update(f.readFileSync(root+"/"+x.name+"/migration.sql")).digest("hex")})).sort((a,b)=>a.name.localeCompare(b.name))));
' > "$work/current-inventory.json"
if [ "$action" = resume ] || [ "$action" = restore-prior ] || [ "$action" = restart ]; then
  [ -d "$state_dir" ] || fail 'No recorded update directory; an interrupted plan before publication must be planned again'
  state_ready=1
  if [ -f "$state_dir/initializer-retirement-intent.json" ] && ! grep -q '"retirementCompletionHash"' "$state_dir/journal.json"; then
    [ "$action" = resume ] && [ -n "$retire" ] || fail 'Incomplete retirement requires the original --resume invocation'
    finish_retirement
  elif [ -n "$retire" ] && [ -f "$state_dir/initializer-retirement-complete.json" ]; then retirement=$state_dir; fi
  if [ "$action" = restart ]; then
    [ -n "$retirement" ] || fail 'Recorded restart requires complete retirement evidence'
    startup=$(helper retired-restart-selection)
    case "$startup" in prior|next) ;; *) fail 'Invalid retired restart selection';; esac
    stop_apps; state
    helper_phase=$startup; helper adoption-start-proof
    health "$state_dir/$startup-config.json"
    state; helper health; helper_phase=
    success=1
    exit 0
  fi
  recorded=$(helper resume-proof)
  if ! helper rollback-proof; then helper restore-command || true; fail 'Committed, unknown or live migration evidence forbids resume and application rollback'; fi
  case "$recorded" in success) [ "$action" = restore-prior ] || fail 'Update already completed; use --restore-prior';; rolled-back) fail 'Prior release is already restored';; *) [ "$action" = resume ] || fail 'Only a successful update can restore its prior release';; esac
  [ ! -f "$state_dir/managed.json" ] || snapshot_ready=1
  changed=1; phase=resume
  rollback; changed=0; success=1
  exit 0
fi
[ ! -e "$state_dir" ] && { [ -n "$reuse_backup" ] || [ ! -e "$backup_dir" ]; } || fail 'State and backup destinations must be new directories unless the backup was explicitly pinned'
phase=compatibility
docker compose --project-name "$project" --env-file "$current/deploy/compose/.env" -f "$current/deploy/compose/compose.yml" -f "$current/deploy/compose/compose.release.yml" config --format json > "$work/current-config.json" 2>/dev/null
helper config-image-plan > "$work/config-images.tsv"
while IFS="$(printf '\t')" read -r name reference; do
  docker image inspect "$reference" > "$work/config-$name.json"
done < "$work/config-images.tsv"
docker compose --project-name "$project" --env-file "$target/deploy/compose/.env" -f "$target/deploy/compose/compose.yml" -f "$target/deploy/compose/compose.release.yml" config --format json > "$work/target-config.json" 2>/dev/null
[ -z "$adoption" ] || schema_diff "$image"
helper plan
retired_core=no
if [ -n "$adoption" ]; then
  retired_core=$(helper retired-core-migration-required)
  case "$retired_core" in
    yes) [ -n "$retirement" ] && [ -z "$retire$reuse_backup" ] || fail 'Retired Core migration requires completed retirement and a fresh backup';;
    no) schema_diff "$target_image";;
    *) fail 'Invalid retired Core migration mode';;
  esac
fi
[ "$action" != plan ] || { success=1; exit 0; }
helper confirm
if [ -n "$adoption" ]; then
  # Publish the complete recovery state before the first service mutation.
  printf '%s\n' "$state_dir" > "$lock/update-state"
  prepared_state=$(mktemp -d "$state_dir.prepare.XXXXXXXX")
  state_mount=$prepared_state; state_ready=1
  helper initialize
  mv -nT "$prepared_state" "$state_dir"
  [ ! -e "$prepared_state" ] || fail 'Adoption state already exists'
  prepared_state=; state_mount=$state_dir
else
  mkdir -m 700 "$state_dir"; state_ready=1
  helper initialize
  printf '%s\n' "$state_dir" > "$lock/update-state"
fi
phase=maintenance; journal maintenance-intent; changed=1
stop_apps; state
helper maintenance
schema_diff "$image"
helper audit
phase=backup; journal backup-intent
if [ -n "$reuse_backup" ]; then
  printf '%s\n' 'Using the explicitly pinned existing native backup; the pre-write audit revalidates it.'
elif [ -n "$retirement" ]; then
  sh "$tooling/backup-host.sh" backup "$current" "$project" "$backup_dir" --acceptance --adoption "$adoption" --adoption-sha256 "$adoption_hash" --retirement-state "$retirement"
elif [ -n "$adoption" ]; then
  sh "$tooling/backup-host.sh" backup "$current" "$project" "$backup_dir" --acceptance --adoption "$adoption" --adoption-sha256 "$adoption_hash"
elif [ "$mode" = acceptance ]; then sh "$current/bin/jiffoo-host" backup "$current" "$project" "$backup_dir" --acceptance;
else sh "$current/bin/jiffoo-host" backup "$current" "$project" "$backup_dir"; fi
phase=pre-write-audit; journal audit-intent; state
verify "$current" "$current_commit"; verify "$target" "$commit"
schema_diff "$image"; helper audit
if [ -n "$adoption" ]; then
  [ "$retired_core" = yes ] || schema_diff "$target_image"
  if [ -n "$retire$retirement" ]; then helper snapshot; snapshot_ready=1; fi
  if [ -n "$retire" ]; then helper retirement-prepare; finish_retirement; fi
  if [ "$retired_core" = yes ]; then
    phase=core-migrations; journal core-migrations-intent; helper core-migrations
    schema_diff "$target_image"
  fi
  phase=adoption-start-proof; helper adoption-start-proof
else
  helper snapshot; snapshot_ready=1
  phase=core-migrations; journal core-migrations-intent; helper core-migrations
  schema_diff "$target_image"
  phase=plugins; journal plugins-intent
  compose_prior up -d --force-recreate --no-deps --wait --wait-timeout 180 redis >/dev/null 2>&1
  state
  helper plugins
fi
phase=start; journal start-intent
health "$state_dir/next-config.json" || fail 'Target stack failed health checks'
phase=health; state
helper health
journal success; success=1; changed=0
printf 'Update completed; target release is healthy: %s\nDeployment release: %s/deployment/release\nCompose configuration: %s/next-config.json\nApplication rollback requires proof that no migration committed.\nJournal: %s/journal.json\nBackup: %s\n' "$commit" "$state_dir" "$state_dir" "$state_dir" "$backup_dir"
