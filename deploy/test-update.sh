#!/usr/bin/env bash
# No registry, database, Docker socket, or production credentials required.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export SYMBIA_STATE_DIR="$tmp/state" SYMBIA_ENV_FILE="$tmp/env"
echo SITE_URL=https://example.org > "$SYMBIA_ENV_FILE"
export HASH=$(sha256sum compose.yaml deploy/production.yaml | sha256sum | cut -d' ' -f1)
export REPO=ghcr.io/spinleft/symbia
export FIRST="$REPO@sha256:$(printf '%064d' 1)" SECOND="$REPO@sha256:$(printf '%064d' 2)"
export STABLE="$FIRST"
cat > "$tmp/docker" <<'EOF'
#!/bin/bash
set -eu
case "$*" in
  "volume inspect "*) exit 1 ;;
  *RepoDigests*) echo "$STABLE" ;;
  *org.opensymbia.compose*) echo "$HASH" ;;
  *org.opensymbia.schema*)
    if [[ -n ${CHANGED:-} && "$*" == *"$SECOND" ]]; then printf '%040d\n' 2; else printf '%040d\n' 1; fi ;;
  *pg_dump*) echo backup ;;
  *pg_restore*) grep -q backup ;;
  *" web") echo "$SYMBIA_IMAGE" > "$SYMBIA_STATE_DIR/live" ;;
  "pull "*|*" db"|*"config --quiet") ;;
  *) echo "Unexpected docker command: $*" >&2; exit 1 ;;
esac
EOF
cat > "$tmp/curl" <<'EOF'
#!/bin/bash
[[ -z ${FAIL:-} || $(cat "$SYMBIA_STATE_DIR/live") != "$SECOND" ]]
EOF
chmod +x "$tmp/docker" "$tmp/curl"
export PATH="$tmp:$PATH"
state=$SYMBIA_STATE_DIR
bash deploy/update.sh
[[ $(cat "$state/current") == "$FIRST" ]]
bash deploy/update.sh
export STABLE="$SECOND"
if CHANGED=yes bash deploy/update.sh; then exit 1; fi
[[ $(cat "$state/live") == "$FIRST" ]]
if FAIL=yes bash deploy/update.sh; then exit 1; fi
[[ -e "$state/paused" && $(cat "$state/live") == "$FIRST" ]]
rm "$state/paused"
bash deploy/update.sh
[[ $(cat "$state/current") == "$SECOND" ]]
bash deploy/update.sh rollback
[[ -e "$state/paused" && $(cat "$state/current") == "$FIRST" ]]
bash deploy/update.sh
[[ $(cat "$state/live") == "$FIRST" ]]
