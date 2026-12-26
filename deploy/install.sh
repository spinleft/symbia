#!/usr/bin/env bash
# Run as root from the reviewed release checkout on Ubuntu 24.04.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $EUID == 0 && $(uname -m) == x86_64 ]] || exit 1
docker info >/dev/null
docker compose version
install -d -m 700 /opt/symbia/deploy /etc/symbia /var/lib/symbia
if [[ -e /var/lib/symbia/current || -e /var/lib/symbia/pending ]]; then
  echo "Existing deployment. Review configuration changes manually." >&2
  exit 1
fi
install -m 600 compose.yaml compose.agent-updates.yaml /opt/symbia/
install -m 600 deploy/{production.yaml,update.sh,Caddyfile} /opt/symbia/deploy/
install -m 644 deploy/symbia-update.{service,timer} /etc/systemd/system/
systemctl daemon-reload
file=/etc/symbia/instance.env
if [[ ! -e "$file" ]]; then
  password=$(openssl rand -hex 24)
  key=$(openssl rand -base64 32)
  tmp=$(mktemp /etc/symbia/instance.XXXXXXXX)
  trap 'rm -f "$tmp"' EXIT
  {
    sed -e 's|^SITE_URL=.*|SITE_URL=https://opensymbia.com|' \
        -e '/^POSTGRES_PASSWORD=/d' -e '/^ENCRYPTION_KEY=/d' \
        -e 's|^# SYMBIA_VIPS_LIBRARY=|SYMBIA_VIPS_LIBRARY=|' .env.example
    printf '\nPOSTGRES_PASSWORD=%s\nENCRYPTION_KEY=%s\n' "$password" "$key"
  } > "$tmp"
  mv "$tmp" "$file"
fi
echo "Review $file and configure GitHub OAuth before starting symbia-update.service."
