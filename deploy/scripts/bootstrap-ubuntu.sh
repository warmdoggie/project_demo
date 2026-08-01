#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

if (( EUID != 0 )); then
  printf 'bootstrap-ubuntu.sh must run as root\n' >&2
  exit 1
fi

if [[ ! -r /etc/os-release ]]; then
  printf 'cannot identify the operating system\n' >&2
  exit 1
fi
. /etc/os-release
if [[ "${ID:-}" != "ubuntu" || "${VERSION_ID:-}" != "24.04" ]]; then
  printf 'this bootstrap supports only Ubuntu 24.04\n' >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPOSITORY_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
DOCKER_KEYRING="/etc/apt/keyrings/docker.gpg"
DOCKER_SOURCE="/etc/apt/sources.list.d/docker.list"
KEY_TEMP=""
SOURCE_TEMP=""

cleanup() {
  local exit_code="$?"
  trap - EXIT
  if [[ -n "$KEY_TEMP" && -e "$KEY_TEMP" ]]; then
    rm -f -- "$KEY_TEMP" || exit_code=1
  fi
  if [[ -n "$SOURCE_TEMP" && -e "$SOURCE_TEMP" ]]; then
    rm -f -- "$SOURCE_TEMP" || exit_code=1
  fi
  exit "$exit_code"
}
trap cleanup EXIT

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg

install -m 0755 -d /etc/apt/keyrings
KEY_TEMP="$(mktemp /etc/apt/keyrings/.docker.gpg.XXXXXX)"
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor --yes --output "$KEY_TEMP"
chmod 0644 "$KEY_TEMP"
mv -- "$KEY_TEMP" "$DOCKER_KEYRING"
KEY_TEMP=""

ARCHITECTURE="$(dpkg --print-architecture)"
SOURCE_TEMP="$(mktemp /etc/apt/sources.list.d/.docker.list.XXXXXX)"
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu %s stable\n' "$ARCHITECTURE" "$VERSION_CODENAME" > "$SOURCE_TEMP"
chmod 0644 "$SOURCE_TEMP"
mv -- "$SOURCE_TEMP" "$DOCKER_SOURCE"
SOURCE_TEMP=""

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin nginx certbot python3-certbot-nginx logrotate curl ca-certificates openssl dnsutils

if ! id -u frame-deploy >/dev/null 2>&1; then
  useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin frame-deploy
fi
usermod --lock --home /nonexistent --shell /usr/sbin/nologin frame-deploy

install -d -o root -g root -m 0755 /srv/frame
install -d -o root -g root -m 0750 /srv/frame/app
install -d -o 70 -g 70 -m 0700 /srv/frame/postgres
install -d -o root -g root -m 0700 /srv/frame/backups /srv/frame/logs /srv/frame/releases

if [[ -L /srv/frame/app/production.env || ( -e /srv/frame/app/production.env && ! -f /srv/frame/app/production.env ) ]]; then
  printf '/srv/frame/app/production.env must be a regular file, not a link\n' >&2
  exit 1
fi
if [[ ! -e /srv/frame/app/production.env ]]; then
  install -o root -g root -m 0600 /dev/null /srv/frame/app/production.env
fi
chown root:root /srv/frame/app/production.env
chmod 0600 /srv/frame/app/production.env
if [[ -f /srv/frame/app/.git/info/exclude && ! -L /srv/frame/app/.git/info/exclude ]]; then
  grep -qxF '/production.env' /srv/frame/app/.git/info/exclude || printf '/production.env\n' >> /srv/frame/app/.git/info/exclude
fi

for unit in frame-backup.service frame-backup.timer frame-health.service frame-health.timer; do
  install -o root -g root -m 0644 "$REPOSITORY_ROOT/deploy/systemd/$unit" "/etc/systemd/system/$unit"
done
install -o root -g root -m 0644 "$REPOSITORY_ROOT/deploy/logrotate/frame-nginx" /etc/logrotate.d/frame-nginx
install -o root -g root -m 0644 "$REPOSITORY_ROOT/deploy/nginx/frame.heciai.net.conf" /etc/nginx/sites-available/frame.heciai.net.conf

install -d -o root -g root -m 0755 /var/www/certbot
install -o root -g root -m 0644 /dev/stdin /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf <<'EOF'
server {
    listen 80;
    server_name frame.heciai.net;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files $uri =404;
    }

    location / {
        return 404;
    }
}
EOF
rm -f -- /etc/nginx/sites-enabled/default
ln -sfn /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
rm -f -- /etc/nginx/sites-enabled/frame.heciai.net.conf

systemctl daemon-reload
nginx -t
systemctl enable --now docker nginx

printf 'bootstrap complete; final TLS site and Frame timers remain disabled pending the runbook checks\n'
