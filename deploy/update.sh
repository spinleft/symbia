#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
state=${SYMBIA_STATE_DIR:-/var/lib/symbia}
envfile=${SYMBIA_ENV_FILE:-/etc/symbia/instance.env}
repo=ghcr.io/spinleft/symbia
mkdir -p "$state/backups"
exec 9>"$state/lock"
flock -n 9 || exit 1
[[ -s "$envfile" ]] || { echo "Missing $envfile" >&2; exit 1; }
current=
if [[ -f "$state/current" ]]; then current=$(cat "$state/current"); fi
overlays=()
if grep -Eq '^[[:space:]]*SYMBIA_RELEASE_KEY_PATH[[:space:]]*=' "$envfile"; then
  overlays=(-f compose.agent-updates.yaml)
fi
compose() {
  SYMBIA_IMAGE="$1" docker compose -p opensymbia --env-file "$envfile" \
    -f compose.yaml -f deploy/production.yaml "${overlays[@]}" "${@:2}"
}
label() {
  docker image inspect --format "{{ index .Config.Labels \"org.opensymbia.$2\" }}" "$1"
}
activate() {
  compose "$1" up -d --no-build --pull never --no-deps --wait --wait-timeout 150 web &&
    curl -fsS --max-time 10 http://127.0.0.1:3000/healthz >/dev/null &&
    curl -fsS --max-time 15 http://127.0.0.1:3000/api/v1/state >/dev/null
}
case ${1:-auto} in
  auto)
    if [[ -e "$state/paused" ]]; then echo "Updates paused"; exit 0; fi
    docker pull "$repo:stable"
    next=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$repo:stable" |
      awk -v prefix="$repo@" 'index($0,prefix)==1 && !found {print;found=1}')
    ;;
  rollback)
    next=$(cat "$state/previous")
    touch "$state/paused"
    ;;
  apply)
    next=${2:?Supply the full GHCR digest reference}
    [[ "$next" == "$repo@sha256:"* && ${next##*:} =~ ^[a-f0-9]{64}$ ]] || exit 1
    docker pull "$next"
    touch "$state/paused"
    ;;
  *) echo "Usage: $0 [auto|rollback|apply IMAGE@sha256:...]" >&2; exit 2 ;;
esac
[[ "$next" == "$repo@sha256:"* && ${next##*:} =~ ^[a-f0-9]{64}$ ]] || exit 1
expected=$(sha256sum compose.yaml deploy/production.yaml | sha256sum | cut -d' ' -f1)
[[ $(label "$next" compose) == "$expected" ]] ||
  { echo "Compose files changed. Review and install matching files first." >&2; exit 1; }
if (( ${#overlays[@]} )); then
  [[ $(label "$next" agent-updates) == "$(sha256sum compose.agent-updates.yaml | cut -d' ' -f1)" ]] ||
    { echo "Review the Agent signing overlay before deploying this image." >&2; exit 1; }
fi
schema=$(label "$next" schema)
[[ "$schema" =~ ^[a-f0-9]{40}$ ]] || exit 1
if [[ -n "$current" && $(label "$current" schema) != "$schema" ]]; then
  echo "Migration history changed. Manual database review required." >&2
  exit 1
fi
if [[ "$next" == "$current" && ${1:-auto} == auto && ! -e "$state/pending" ]]; then exit 0; fi
compose "$next" config --quiet
if [[ -z "$current" ]]; then
  if docker volume inspect opensymbia_database >/dev/null 2>&1 && [[ ! -f "$state/pending" ]]; then
    echo "Existing database without deployment state. Check before adopting it." >&2
    exit 1
  fi
  if [[ -f "$state/pending" && $(cat "$state/pending") != "$next" ]]; then
    echo "Incomplete first install. Recover the pending digest first." >&2
    exit 1
  fi
  printf '%s\n' "$next" > "$state/pending"
  compose "$next" up -d --no-build --wait --wait-timeout 120 db
else
  dump="$state/backups/$(date -u +%Y%m%dT%H%M%SZ).dump"
  compose "$current" exec -T db pg_dump -U symbia -Fc symbia > "$dump.tmp"
  compose "$current" exec -T db pg_restore -l < "$dump.tmp" >/dev/null
  mv "$dump.tmp" "$dump"
  printf '%s\n' "$next" > "$state/pending"
fi
echo "Starting $next"
if ! activate "$next"; then
  touch "$state/paused"
  echo "Health check failed. Automatic updates paused." >&2
  if [[ -n "$current" ]]; then
    echo "Restoring $current"
    activate "$current" || { echo "Rollback failed. Inspect web logs." >&2; exit 1; }
    rm -f "$state/pending"
  fi
  exit 1
fi
if [[ -n "$current" && "$current" != "$next" ]]; then
  printf '%s\n' "$current" > "$state/previous"
fi
mv "$state/pending" "$state/current"
echo "Healthy: $next"
