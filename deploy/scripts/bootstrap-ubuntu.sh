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

REPOSITORY_ROOT="/srv/frame/app"
ROOT_LAUNCHER_SOURCE="$REPOSITORY_ROOT/deploy/scripts/frame-operations.sh"
ROOT_LAUNCHER="/usr/local/sbin/frame-operations"
FRAME_OPERATIONS_CANDIDATE_SHA="${FRAME_OPERATIONS_CANDIDATE_SHA:-}"
[[ "$FRAME_OPERATIONS_CANDIDATE_SHA" =~ ^[a-f0-9]{40}$ ]] || {
  printf 'FRAME_OPERATIONS_CANDIDATE_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
}
OPERATIONS_SNAPSHOT_ROOT=""
ENV_DIRECTORY="/etc/frame"
ENV_FILE="$ENV_DIRECTORY/production.env"
LEGACY_ENV_FILE="$REPOSITORY_ROOT/production.env"
DOCKER_KEYRING="/etc/apt/keyrings/docker.gpg"
DOCKER_SOURCE="/etc/apt/sources.list.d/docker.list"
KEY_TEMP=""
SOURCE_TEMP=""
ENV_TEMP=""
ROOT_LAUNCHER_TEMP=""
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

restore_package_policy() {
  local status=0
  if [[ "$POLICY_RC_D_BACKUP_READY" == "true" && -n "$POLICY_RC_D_BACKUP_PATH" && -e "$POLICY_RC_D_BACKUP_PATH" ]]; then
    mv -f -- "$POLICY_RC_D_BACKUP_PATH" "$POLICY_RC_D" || status=1
  elif [[ -n "$POLICY_RC_D_BACKUP_PATH" && -e "$POLICY_RC_D_BACKUP_PATH" ]]; then
    rm -f -- "$POLICY_RC_D_BACKUP_PATH" || status=1
  elif [[ "$POLICY_RC_D_CREATED" == "true" && ( -e "$POLICY_RC_D" || -L "$POLICY_RC_D" ) ]]; then
    rm -f -- "$POLICY_RC_D" || status=1
  fi
  POLICY_RC_D_BACKUP_PATH=""
  POLICY_RC_D_BACKUP_READY="false"
  POLICY_RC_D_CREATED="false"
  return "$status"
}

cleanup() {
  local exit_code="$?"
  trap - EXIT
  if [[ -n "$KEY_TEMP" && -e "$KEY_TEMP" ]]; then
    rm -f -- "$KEY_TEMP" || exit_code=1
  fi
  if [[ -n "$SOURCE_TEMP" && -e "$SOURCE_TEMP" ]]; then
    rm -f -- "$SOURCE_TEMP" || exit_code=1
  fi
  if [[ -n "$ENV_TEMP" && -e "$ENV_TEMP" ]]; then
    rm -f -- "$ENV_TEMP" || exit_code=1
  fi
  if [[ -n "$ROOT_LAUNCHER_TEMP" && -e "$ROOT_LAUNCHER_TEMP" ]]; then
    rm -f -- "$ROOT_LAUNCHER_TEMP" || exit_code=1
  fi
  restore_package_policy || exit_code=1
  exit "$exit_code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

require_root_directory_mode() {
  local directory="$1" expected_mode="$2"
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  [[ "$(realpath -e -- "$directory")" == "$directory" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$directory")" == "0:0:$expected_mode" ]]
}

require_root_regular_mode() {
  local file="$1" expected_mode="$2"
  [[ -f "$file" && ! -L "$file" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$file")" == "0:0:$expected_mode" ]]
}

require_root_nonwritable_regular() {
  local file="$1" metadata mode
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  (( (8#$mode & 0022) == 0 ))
}

ensure_root_launcher() {
  if [[ -e "$ROOT_LAUNCHER" || -L "$ROOT_LAUNCHER" ]]; then
    require_root_regular_mode "$ROOT_LAUNCHER" 755 || {
      printf '%s must remain root:root mode 755\n' "$ROOT_LAUNCHER" >&2
      return 1
    }
    if grep -qx 'FRAME_OPERATIONS_TRAMPOLINE_VERSION=3' "$ROOT_LAUNCHER"; then
      return
    fi
  fi
  require_root_nonwritable_regular "$ROOT_LAUNCHER_SOURCE" || {
    printf 'initial root launcher source must be a root-owned non-writable regular file\n' >&2
    return 1
  }
  install -d -o root -g root -m 0755 "$(dirname "$ROOT_LAUNCHER")" || return 1
  ROOT_LAUNCHER_TEMP="$(mktemp "$(dirname "$ROOT_LAUNCHER")/.frame-operations.XXXXXX")" || return 1
  install -o root -g root -m 0755 "$ROOT_LAUNCHER_SOURCE" "$ROOT_LAUNCHER_TEMP" || return 1
  cmp -s -- "$ROOT_LAUNCHER_SOURCE" "$ROOT_LAUNCHER_TEMP" || return 1
  mv -f -- "$ROOT_LAUNCHER_TEMP" "$ROOT_LAUNCHER" || return 1
  ROOT_LAUNCHER_TEMP=""
}

prepare_production_environment() {
  local legacy_present=false target_present=false
  if [[ -e "$ENV_DIRECTORY" || -L "$ENV_DIRECTORY" ]]; then
    require_root_directory_mode "$ENV_DIRECTORY" 700 || {
      printf '%s must be a root:root mode 700 real directory\n' "$ENV_DIRECTORY" >&2
      return 1
    }
  else
    install -d -o root -g root -m 0700 "$ENV_DIRECTORY" || return 1
    require_root_directory_mode "$ENV_DIRECTORY" 700 || return 1
  fi

  if [[ -e "$LEGACY_ENV_FILE" || -L "$LEGACY_ENV_FILE" ]]; then
    [[ -f "$LEGACY_ENV_FILE" && ! -L "$LEGACY_ENV_FILE" ]] || {
      printf '%s must be a regular non-link file or absent\n' "$LEGACY_ENV_FILE" >&2
      return 1
    }
    legacy_present=true
  fi
  if [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]]; then
    [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || {
      printf '%s must be a regular non-link file or absent\n' "$ENV_FILE" >&2
      return 1
    }
    target_present=true
  fi
  if [[ "$legacy_present" == true && "$target_present" == true ]]; then
    printf 'production environment migration is ambiguous: both legacy and target files exist\n' >&2
    return 1
  fi
  if [[ "$target_present" == true ]]; then
    require_root_regular_mode "$ENV_FILE" 600 || {
      printf '%s must be root:root mode 600\n' "$ENV_FILE" >&2
      return 1
    }
    return
  fi
  if [[ "$legacy_present" == true ]]; then
    require_root_regular_mode "$LEGACY_ENV_FILE" 600 || {
      printf '%s must be root:root mode 600 before migration\n' "$LEGACY_ENV_FILE" >&2
      return 1
    }
  fi

  ENV_TEMP="$(mktemp "$ENV_DIRECTORY/.production.env.XXXXXX")" || return 1
  if [[ "$legacy_present" == true ]]; then
    cp --no-dereference -- "$LEGACY_ENV_FILE" "$ENV_TEMP" || return 1
    cmp -s -- "$LEGACY_ENV_FILE" "$ENV_TEMP" || return 1
  else
    : > "$ENV_TEMP" || return 1
  fi
  chown root:root "$ENV_TEMP" || return 1
  chmod 0600 "$ENV_TEMP" || return 1
  mv -- "$ENV_TEMP" "$ENV_FILE" || return 1
  ENV_TEMP=""
  require_root_regular_mode "$ENV_FILE" 600 || return 1
  if [[ "$legacy_present" == true ]]; then
    rm -f -- "$LEGACY_ENV_FILE" || return 1
  fi
}

run_checkout_git() {
  sudo -u frame-deploy -- \
    git -c safe.directory="$REPOSITORY_ROOT" \
    --no-replace-objects -C "$REPOSITORY_ROOT" "$@"
}

resolve_operations_candidate() {
  local head dirty
  head="$(run_checkout_git rev-parse --verify 'HEAD^{commit}')" || return 1
  [[ "$head" =~ ^[a-f0-9]{40}$ ]] || return 1
  [[ "$FRAME_OPERATIONS_CANDIDATE_SHA" =~ ^[a-f0-9]{40}$ && "$head" == "$FRAME_OPERATIONS_CANDIDATE_SHA" ]] || {
    printf 'FRAME_OPERATIONS_CANDIDATE_SHA must equal the exact local HEAD\n' >&2
    return 1
  }
  dirty="$(run_checkout_git --no-optional-locks status --porcelain --untracked-files=normal)" || return 1
  [[ -z "$dirty" ]] || {
    printf 'bootstrap requires a clean approved checkout\n' >&2
    return 1
  }
}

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

remove_conflicting_shared_compose_package() {
  local status
  status="$(dpkg-query -W -f='${Status}' docker-compose-v2 2>/dev/null || true)"
  case "$status" in
    ""|"deinstall ok config-files"|"unknown ok not-installed") return 0 ;;
    "install ok installed") apt-get remove -y docker-compose-v2 ;;
    *)
      printf 'unexpected docker-compose-v2 package state: %s\n' "$status" >&2
      return 1
      ;;
  esac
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

complete_bootstrap_from_snapshot() {
  local candidate="$1" snapshot_root marker
  [[ "$candidate" == "$FRAME_OPERATIONS_CANDIDATE_SHA" ]] || {
    printf 'snapshot continuation candidate does not match approval\n' >&2
    return 1
  }
  snapshot_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || return 1
  [[ "$snapshot_root" == "/usr/local/lib/frame-operations/releases/$candidate" ]] || {
    printf 'bootstrap continuation must run from the approved root snapshot\n' >&2
    return 1
  }
  IFS= read -r marker < "$snapshot_root/candidate-sha" || return 1
  [[ "$marker" == "$candidate" ]] || return 1
  (cd "$snapshot_root" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  OPERATIONS_SNAPSHOT_ROOT="$snapshot_root"

  install -o root -g root -m 0644 "$OPERATIONS_SNAPSHOT_ROOT/deploy/nginx/frame.heciai.net.conf" "$FINAL_SITE_AVAILABLE"
  install -o root -g root -m 0644 "$OPERATIONS_SNAPSHOT_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf" "$BOOTSTRAP_SITE_AVAILABLE"
  install -d -o root -g root -m 0755 /var/www/certbot
  systemctl daemon-reload
  systemctl enable --now docker
  if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
    remove_shared_ingress_site_links
    if systemctl is-active --quiet nginx; then
      printf 'nginx is active; refusing to stop an existing ingress service\n' >&2
      return 1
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
  trap - EXIT
  exec /usr/bin/find /srv/frame/app -xdev -exec chown -h frame-deploy:frame-deploy {} +
}

if [[ "$#" -eq 2 && "$1" == "--complete-from-snapshot" ]]; then
  complete_bootstrap_from_snapshot "$2"
  exit $?
elif [[ "$#" -ne 0 ]]; then
  printf 'usage: bootstrap-ubuntu.sh\n' >&2
  exit 2
fi

export DEBIAN_FRONTEND=noninteractive
if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
  export NEEDRESTART_MODE=l
  prepare_shared_ingress_package_policy
  remove_conflicting_shared_compose_package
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

ensure_root_launcher
install -d -o root -g root -m 0755 /srv/frame
if [[ -d /srv/frame/app && ! -L /srv/frame/app ]]; then
  chown root:root /srv/frame/app
  chmod 0750 /srv/frame/app
fi
prepare_production_environment
install -d -o root -g frame-deploy -m 0750 /srv/frame/app
install -d -o 70 -g 70 -m 0700 /srv/frame/postgres
install -d -o root -g root -m 0700 /srv/frame/backups /srv/frame/logs /srv/frame/releases
resolve_operations_candidate
"$ROOT_LAUNCHER" install "$FRAME_OPERATIONS_CANDIDATE_SHA"
OPERATIONS_SNAPSHOT_ROOT="/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_CANDIDATE_SHA"
restore_package_policy || {
  printf 'cannot restore package service policy before checkout handoff\n' >&2
  exit 1
}
export FRAME_SHARED_INGRESS FRAME_OPERATIONS_CANDIDATE_SHA
exec /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/bootstrap-ubuntu.sh" --complete-from-snapshot "$FRAME_OPERATIONS_CANDIDATE_SHA"
