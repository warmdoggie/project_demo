#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

NGINX_BIN="/usr/sbin/nginx"
SYSTEMCTL_BIN="/usr/bin/systemctl"

if [[ "$(id -u)" != 0 ]]; then
  printf 'certbot-deploy-hook.sh must run as root\n' >&2
  exit 1
fi

"$NGINX_BIN" -t
"$SYSTEMCTL_BIN" reload nginx
