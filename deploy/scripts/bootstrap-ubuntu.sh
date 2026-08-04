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

FRAME_SHARED_INGRESS="${FRAME_SHARED_INGRESS:-false}"
[[ "$FRAME_SHARED_INGRESS" == "true" || "$FRAME_SHARED_INGRESS" == "false" ]] || {
  printf 'FRAME_SHARED_INGRESS must be true or false\n' >&2
  exit 1
}

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPOSITORY_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
DOCKER_KEYRING="/etc/apt/keyrings/docker.gpg"
DOCKER_SOURCE="/etc/apt/sources.list.d/docker.list"
KEY_TEMP=""
SOURCE_TEMP=""
FINAL_SITE_AVAILABLE="/etc/nginx/sites-available/frame.heciai.net.conf"
FINAL_SITE_LINK="/etc/nginx/sites-enabled/frame.heciai.net.conf"
BOOTSTRAP_SITE_AVAILABLE="/etc/nginx/sites-available/frame.heciai.net.bootstrap.conf"
BOOTSTRAP_SITE_LINK="/etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf"
CERTIFICATE_PATH="/etc/letsencrypt/live/frame.heciai.net/fullchain.pem"
PRIVATE_KEY_PATH="/etc/letsencrypt/live/frame.heciai.net/privkey.pem"
POLICY_RC_D="/usr/sbin/policy-rc.d"
POLICY_RC_D_BACKUP_PATH=""
POLICY_RC_D_BACKUP_READY="false"
POLICY_RC_D_CREATED="false"

cleanup() {
  local exit_code="$?"
  trap - EXIT
  if [[ -n "$KEY_TEMP" && -e "$KEY_TEMP" ]]; then
    rm -f -- "$KEY_TEMP" || exit_code=1
  fi
  if [[ -n "$SOURCE_TEMP" && -e "$SOURCE_TEMP" ]]; then
    rm -f -- "$SOURCE_TEMP" || exit_code=1
  fi
  if [[ "$POLICY_RC_D_BACKUP_READY" == "true" && -n "$POLICY_RC_D_BACKUP_PATH" && -e "$POLICY_RC_D_BACKUP_PATH" ]]; then
    mv -f -- "$POLICY_RC_D_BACKUP_PATH" "$POLICY_RC_D" || exit_code=1
  elif [[ -n "$POLICY_RC_D_BACKUP_PATH" && -e "$POLICY_RC_D_BACKUP_PATH" ]]; then
    rm -f -- "$POLICY_RC_D_BACKUP_PATH" || exit_code=1
  elif [[ "$POLICY_RC_D_CREATED" == "true" && ( -e "$POLICY_RC_D" || -L "$POLICY_RC_D" ) ]]; then
    rm -f -- "$POLICY_RC_D" || exit_code=1
  fi
  exit "$exit_code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

prepare_shared_ingress_package_policy() {
  if [[ -L "$POLICY_RC_D" || ( -e "$POLICY_RC_D" && ! -f "$POLICY_RC_D" ) ]]; then
    printf '%s must be a regular file or absent\n' "$POLICY_RC_D" >&2
    return 1
  fi
  if [[ -f "$POLICY_RC_D" ]]; then
    POLICY_RC_D_BACKUP_PATH="$(mktemp "${POLICY_RC_D}.XXXXXX")"
    chown root:root "$POLICY_RC_D_BACKUP_PATH"
    chmod 0600 "$POLICY_RC_D_BACKUP_PATH"
    cp --preserve=mode,ownership,timestamps -- "$POLICY_RC_D" "$POLICY_RC_D_BACKUP_PATH"
    cmp -s -- "$POLICY_RC_D" "$POLICY_RC_D_BACKUP_PATH"
    POLICY_RC_D_BACKUP_READY="true"
  else
    POLICY_RC_D_CREATED="true"
  fi
  install -o root -g root -m 0755 /dev/stdin "$POLICY_RC_D" <<'EOF'
#!/bin/sh
exit 101
EOF
}

remove_shared_ingress_site_links() {
  local site_link
  for site_link in "$FINAL_SITE_LINK" "$BOOTSTRAP_SITE_LINK"; do
    if [[ -L "$site_link" ]]; then
      rm -f -- "$site_link"
    elif [[ -e "$site_link" ]]; then
      printf '%s must be a symlink or absent\n' "$site_link" >&2
      return 1
    fi
  done
}

configure_nginx_site() {
  local certificate_present="false"
  local private_key_present="false"
  [[ -f "$CERTIFICATE_PATH" ]] && certificate_present="true"
  [[ -f "$PRIVATE_KEY_PATH" ]] && private_key_present="true"

  if [[ "$certificate_present" != "$private_key_present" ]]; then
    printf 'TLS certificate and private key must either both exist or both be absent\n' >&2
    return 1
  fi
  if [[ "$certificate_present" == "true" ]]; then
    [[ ! -d "$FINAL_SITE_LINK" || -L "$FINAL_SITE_LINK" ]] || return 1
    rm -f -- "$BOOTSTRAP_SITE_LINK"
    ln -sfn "$FINAL_SITE_AVAILABLE" "$FINAL_SITE_LINK"
    return
  fi
  if [[ -e "$FINAL_SITE_LINK" || -L "$FINAL_SITE_LINK" ]]; then
    printf 'final TLS site is enabled but TLS material is absent\n' >&2
    return 1
  fi
  ln -sfn "$BOOTSTRAP_SITE_AVAILABLE" "$BOOTSTRAP_SITE_LINK"
}

export DEBIAN_FRONTEND=noninteractive
if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
  prepare_shared_ingress_package_policy
fi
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
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin nginx certbot python3-certbot-nginx logrotate curl ca-certificates openssl dnsutils sudo

if ! id -u frame-deploy >/dev/null 2>&1; then
  useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin frame-deploy
fi
usermod --lock --home /nonexistent --shell /usr/sbin/nologin frame-deploy

install -d -o root -g root -m 0755 /srv/frame
install -d -o frame-deploy -g frame-deploy -m 0750 /srv/frame/app
install -d -o 70 -g 70 -m 0700 /srv/frame/postgres
install -d -o root -g root -m 0700 /srv/frame/backups /srv/frame/logs /srv/frame/releases
find /srv/frame/app -xdev -path /srv/frame/app/production.env -prune -o -exec chown -h frame-deploy:frame-deploy {} +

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
install -o root -g root -m 0644 "$REPOSITORY_ROOT/deploy/nginx/frame.heciai.net.conf" "$FINAL_SITE_AVAILABLE"
install -o root -g root -m 0644 "$REPOSITORY_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf" "$BOOTSTRAP_SITE_AVAILABLE"

install -d -o root -g root -m 0755 /var/www/certbot
systemctl daemon-reload
systemctl enable --now docker
if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
  remove_shared_ingress_site_links
  if systemctl is-active --quiet nginx; then
    printf 'nginx is active; refusing to stop an existing ingress service\n' >&2
    exit 1
  fi
  systemctl enable nginx
  printf 'shared ingress prepared; nginx remains stopped pending the GitLab cutover\n'
else
  rm -f -- /etc/nginx/sites-enabled/default
  configure_nginx_site
  nginx -t
  systemctl enable --now nginx
fi

printf 'bootstrap complete; final TLS site and Frame timers remain disabled pending the runbook checks\n'
