#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$root"
release="$root/release"
source_commit=$(sed -n 's/^ *"sourceCommit": *"\([a-f0-9]*\)",*$/\1/p' "$release/release.json")
backend=$(sed -n 's/^ *"verifierImage": *"\([a-z0-9:]*\)",*$/\1/p' "$release/release.json")

verify() {
  sh "$release/bin/jiffoo-host" verify "$release" "$source_commit" --acceptance
}

case "${1:-}" in
  load)
    [ "$#" -eq 1 ]
    sha256sum --check --strict SHA256SUMS
    docker image load --input "$root/images.tar"
    chmod 755 "$release/deploy/compose/15-edge-hosts.envsh"
    verify
    ;;
  verify)
    [ "$#" -eq 1 ]
    verify
    ;;
  check|start)
    [ "$#" -eq 2 ]
    action=$1
    project=$2
    case "$project" in ''|*[!a-z0-9_-]*|[-_]*) echo 'Invalid Compose project' >&2; exit 1;; esac
    # This entry point renders the fresh-install graph. Never let it repair
    # a partial or retired installation by recreating initialization roles.
    if [ "$action" = start ]; then
      members=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
      if [ -n "$members" ]; then
        for service in db-init silo-volume-init silo-init; do
          ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False)
          if [ "$(printf '%s\n' "$ids" | wc -l)" -ne 1 ] || ! printf '%s\n' "$ids" | grep -Eq '^[a-f0-9]{12,64}$'; then
            echo 'Existing project has incomplete or retired initializers; use the recorded native deployment state.' >&2
            exit 1
          fi
        done
      fi
    fi
    verify
    umask 077
    resolved=$(mktemp)
    trap 'rm -f -- "$resolved"' EXIT HUP INT TERM
    set -- docker compose -p "$project" --env-file "$release/deploy/compose/.env" \
      -f "$release/deploy/compose/compose.yml" -f "$release/deploy/compose/compose.release.yml"
    "$@" config --format json > "$resolved"
    docker run --rm -i --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --mount "type=bind,source=$root/check-compose.mjs,target=/private-check-compose.mjs,readonly" \
      --mount "type=bind,source=$release/release.json,target=/private-release.json,readonly" \
      --entrypoint node "$backend" /private-check-compose.mjs "$project" < "$resolved"
    [ "$action" = check ] || "$@" up -d --no-build --pull never --wait --wait-timeout 600 edge
    ;;
  *)
    echo 'Usage: sh private-host.sh load | verify | check PROJECT | start PROJECT' >&2
    exit 1
    ;;
esac
