#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

GITLAB_ROOT="/srv/gitlab"
FRAME_ROOT="/srv/frame/app"
NGINX_ROOT="/etc/nginx"
LOCK_FILE="/run/lock/frame-shared-ingress.lock"
HEALTH_ATTEMPTS=30
HEALTH_DELAY_SECONDS=2

COMPOSE_FILE="$GITLAB_ROOT/compose.yml"
COMPOSE_OVERRIDE="$GITLAB_ROOT/compose.override.yml"
GITLAB_RB="$GITLAB_ROOT/config/gitlab.rb"
GITLAB_PROXY="$GITLAB_ROOT/config/gitlab-proxy.rb"
GITLAB_CERT="$GITLAB_ROOT/config/ssl/gitlab.heciai.net.crt"
GITLAB_KEY="$GITLAB_ROOT/config/ssl/gitlab.heciai.net.key"
BACKUP_ROOT="$GITLAB_ROOT/admin-backups"
BOOTSTRAP_TLS="$NGINX_ROOT/bootstrap-tls/gitlab.heciai.net"
GITLAB_SITE="$NGINX_ROOT/sites-available/gitlab.heciai.net.conf"
FRAME_SITE="$NGINX_ROOT/sites-available/frame.heciai.net.conf"
GITLAB_LINK="$NGINX_ROOT/sites-enabled/gitlab.heciai.net.conf"
FRAME_LINK="$NGINX_ROOT/sites-enabled/frame.heciai.net.conf"

BACKUP_DIRECTORY=""
ROLLBACK_ARMED=false
GITLAB_STOPPED=false

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

wait_for_gitlab() {
  local attempt status
  for (( attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1 )); do
    status="$(docker inspect gitlab --format '{{.State.Health.Status}}' 2>/dev/null)" || status="missing"
    if [[ "$status" == "healthy" ]]; then
      return 0
    fi
    sleep "$HEALTH_DELAY_SECONDS"
  done
  return 1
}

manifest_entry() {
  local directory="$1"
  local key="$2"
  awk -F '\t' -v expected="$key" '$1 == expected { print; exit }' "$directory/manifest"
}

restore_regular() {
  local directory="$1"
  local key="$2"
  local target="$3"
  local found state owner group mode
  IFS=$'\t' read -r found state owner group < <(manifest_entry "$directory" "$key") || return 1
  [[ "$found" == "$key" ]] || return 1
  if [[ "$state" == "absent" ]]; then
    rm -f -- "$target" || return 1
    return 0
  fi
  [[ "$state" =~ ^present:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  [[ "$owner" =~ ^[0-9]+$ && "$group" =~ ^[0-9]+$ ]] || return 1
  [[ -f "$directory/files/$key" && ! -L "$directory/files/$key" ]] || return 1
  install -o "$owner" -g "$group" -m "$mode" "$directory/files/$key" "$target"
}

restore_link() {
  local directory="$1"
  local key="$2"
  local target="$3"
  local found state owner group saved_target
  IFS=$'\t' read -r found state owner group < <(manifest_entry "$directory" "$key") || return 1
  [[ "$found" == "$key" && "$owner" == "-" && "$group" == "-" ]] || return 1
  rm -f -- "$target" || return 1
  if [[ "$state" == "absent" ]]; then
    return 0
  fi
  [[ "$state" == "link" && -f "$directory/links/$key" && ! -L "$directory/links/$key" ]] || return 1
  IFS= read -r saved_target < "$directory/links/$key" || return 1
  [[ -n "$saved_target" && "$saved_target" != *$'\n'* ]] || return 1
  ln -s -- "$saved_target" "$target"
}

validate_manifest() {
  local directory="$1"
  local key state owner group extra index=0
  local -a expected=(
    compose_override gitlab_rb gitlab_proxy bootstrap_cert bootstrap_key
    nginx_gitlab_site nginx_frame_site nginx_gitlab_link nginx_frame_link
  )
  [[ -f "$directory/manifest" && ! -L "$directory/manifest" ]] || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  while IFS=$'\t' read -r key state owner group extra; do
    [[ -z "${extra:-}" && "$index" -lt "${#expected[@]}" && "$key" == "${expected[$index]}" ]] || return 1
    if [[ "$state" =~ ^present:([0-7]{3,4})$ ]]; then
      [[ "$owner" =~ ^[0-9]+$ && "$group" =~ ^[0-9]+$ ]] || return 1
      [[ -f "$directory/files/$key" && ! -L "$directory/files/$key" ]] || return 1
    elif [[ "$state" == "link" ]]; then
      [[ "$owner" == "-" && "$group" == "-" ]] || return 1
      [[ -f "$directory/links/$key" && ! -L "$directory/links/$key" ]] || return 1
    elif [[ "$state" == "absent" ]]; then
      [[ "$owner" == "-" && "$group" == "-" ]] || return 1
    else
      return 1
    fi
    index=$((index + 1))
  done < "$directory/manifest"
  [[ "$index" -eq "${#expected[@]}" ]]
}

restore_recorded_files() {
  local directory="$1"
  restore_regular "$directory" compose_override "$COMPOSE_OVERRIDE" || return 1
  restore_regular "$directory" gitlab_rb "$GITLAB_RB" || return 1
  restore_regular "$directory" gitlab_proxy "$GITLAB_PROXY" || return 1
  restore_regular "$directory" bootstrap_cert "$BOOTSTRAP_TLS/fullchain.pem" || return 1
  restore_regular "$directory" bootstrap_key "$BOOTSTRAP_TLS/privkey.pem" || return 1
  restore_regular "$directory" nginx_gitlab_site "$GITLAB_SITE" || return 1
  restore_regular "$directory" nginx_frame_site "$FRAME_SITE" || return 1
  restore_link "$directory" nginx_gitlab_link "$GITLAB_LINK" || return 1
  restore_link "$directory" nginx_frame_link "$FRAME_LINK" || return 1
}

recover_original_ingress() {
  local directory="$1"
  local recovery_status=0
  systemctl stop nginx || recovery_status=1
  restore_recorded_files "$directory" || recovery_status=1
  nginx -t || recovery_status=1
  if [[ "$GITLAB_STOPPED" == "true" ]]; then
    docker compose -f "$COMPOSE_FILE" up -d --force-recreate gitlab || recovery_status=1
    wait_for_gitlab || recovery_status=1
  fi
  return "$recovery_status"
}

cleanup() {
  local exit_code="$?"
  trap - EXIT
  if [[ "$ROLLBACK_ARMED" == "true" && -n "$BACKUP_DIRECTORY" ]]; then
    if ! recover_original_ingress "$BACKUP_DIRECTORY"; then
      printf '%s\n' "shared ingress failed and automatic rollback was incomplete; keep GitLab isolated and inspect $BACKUP_DIRECTORY" >&2
    else
      printf '%s\n' "shared ingress failed; original GitLab ingress was restored from $BACKUP_DIRECTORY" >&2
    fi
  fi
  exit "$exit_code"
}
trap cleanup EXIT

require_root() {
  [[ "$(id -u)" == "0" ]] || die "switch-shared-ingress.sh must run as root"
}

parse_arguments() {
  if [[ "$#" -eq 1 && "$1" == "--preflight" ]]; then
    MODE="preflight"
    ROLLBACK_ARGUMENT=""
    return
  fi
  if [[ "$#" -eq 2 && "$1" == "--apply" && "$2" == "--confirm-gitlab-downtime" ]]; then
    MODE="apply"
    ROLLBACK_ARGUMENT=""
    return
  fi
  if [[ "$#" -eq 2 && "$1" == "--rollback" && -n "$2" ]]; then
    MODE="rollback"
    ROLLBACK_ARGUMENT="$2"
    return
  fi
  die "usage: switch-shared-ingress.sh --preflight | --apply --confirm-gitlab-downtime | --rollback <exact-backup-directory>"
}

run_preflight() {
  local certificate_hash key_hash
  [[ -f "$COMPOSE_FILE" && ! -L "$COMPOSE_FILE" ]] || die "GitLab Compose file is missing or linked"
  [[ -f "$GITLAB_RB" && ! -L "$GITLAB_RB" ]] || die "gitlab.rb is missing or linked"
  [[ -f "$FRAME_ROOT/deploy/gitlab/compose.override.yml" && ! -L "$FRAME_ROOT/deploy/gitlab/compose.override.yml" ]] || die "reviewed GitLab Compose override is missing or linked"
  [[ -f "$FRAME_ROOT/deploy/gitlab/gitlab-proxy.rb" && ! -L "$FRAME_ROOT/deploy/gitlab/gitlab-proxy.rb" ]] || die "reviewed GitLab proxy configuration is missing or linked"
  [[ -f "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.bootstrap.conf" && ! -L "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.bootstrap.conf" ]] || die "GitLab bootstrap site is missing or linked"
  [[ -f "$FRAME_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf" && ! -L "$FRAME_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf" ]] || die "FRAME bootstrap site is missing or linked"
  docker inspect gitlab --format '{{.State.Health.Status}}' | grep -qx healthy || die "GitLab container is not healthy"
  docker compose version --short >/dev/null || die "Docker Compose v2 is unavailable"
  test -f /srv/gitlab/config/ssl/gitlab.heciai.net.crt || die "GitLab certificate is missing"
  test -f /srv/gitlab/config/ssl/gitlab.heciai.net.key || die "GitLab private key is missing"
  openssl x509 -in /srv/gitlab/config/ssl/gitlab.heciai.net.crt -noout -checkend 86400 || die "GitLab certificate expires within 24 hours"
  openssl pkey -in "$GITLAB_KEY" -noout -check >/dev/null || die "GitLab private key is invalid"
  certificate_hash="$(openssl x509 -in "$GITLAB_CERT" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash GitLab certificate public key"
  key_hash="$(openssl pkey -in "$GITLAB_KEY" -pubout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash GitLab private-key public key"
  [[ -n "$certificate_hash" && "$certificate_hash" == "$key_hash" ]] || die "GitLab certificate and private key do not match"
  docker compose -f /srv/gitlab/compose.yml -f /srv/frame/app/deploy/gitlab/compose.override.yml config --quiet || die "GitLab Compose override cannot be rendered"
  nginx -t || die "current Nginx configuration is invalid"
}

record_regular() {
  local key="$1"
  local target="$2"
  local mode owner group
  if [[ -e "$target" || -L "$target" ]]; then
    [[ -f "$target" && ! -L "$target" ]] || die "refusing linked or non-regular managed file: $target"
    mode="$(stat -c '%a' "$target")" || die "cannot inspect $target mode"
    owner="$(stat -c '%u' "$target")" || die "cannot inspect $target owner"
    group="$(stat -c '%g' "$target")" || die "cannot inspect $target group"
    cp -- "$target" "$BACKUP_DIRECTORY/files/$key" || die "cannot back up $target"
    chmod 0600 "$BACKUP_DIRECTORY/files/$key" || die "cannot protect backup $key"
    printf '%s\tpresent:%s\t%s\t%s\n' "$key" "$mode" "$owner" "$group" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  else
    printf '%s\tabsent\t-\t-\n' "$key" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  fi
}

record_link() {
  local key="$1"
  local target="$2"
  if [[ -L "$target" ]]; then
    readlink "$target" > "$BACKUP_DIRECTORY/links/$key" || die "cannot record link $target"
    chmod 0600 "$BACKUP_DIRECTORY/links/$key" || die "cannot protect link backup $key"
    printf '%s\tlink\t-\t-\n' "$key" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  elif [[ -e "$target" ]]; then
    die "refusing non-link enabled site: $target"
  else
    printf '%s\tabsent\t-\t-\n' "$key" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  fi
}

create_backup() {
  local stamp
  stamp="$(date -u +%Y%m%dT%H%M%SZ)" || die "cannot create UTC backup timestamp"
  [[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "invalid UTC backup timestamp"
  BACKUP_DIRECTORY="$BACKUP_ROOT/$stamp/shared-ingress"
  [[ ! -e "$BACKUP_DIRECTORY" && ! -L "$BACKUP_DIRECTORY" ]] || die "backup directory already exists: $BACKUP_DIRECTORY"
  install -d -o root -g root -m 0700 "$BACKUP_DIRECTORY/files" "$BACKUP_DIRECTORY/links"
  : > "$BACKUP_DIRECTORY/.manifest.tmp"
  chmod 0600 "$BACKUP_DIRECTORY/.manifest.tmp"
  record_regular compose_override "$COMPOSE_OVERRIDE"
  record_regular gitlab_rb "$GITLAB_RB"
  record_regular gitlab_proxy "$GITLAB_PROXY"
  record_regular bootstrap_cert "$BOOTSTRAP_TLS/fullchain.pem"
  record_regular bootstrap_key "$BOOTSTRAP_TLS/privkey.pem"
  record_regular nginx_gitlab_site "$GITLAB_SITE"
  record_regular nginx_frame_site "$FRAME_SITE"
  record_link nginx_gitlab_link "$GITLAB_LINK"
  record_link nginx_frame_link "$FRAME_LINK"
  openssl x509 -in "$GITLAB_CERT" -noout -subject -issuer -serial -dates -fingerprint -sha256 > "$BACKUP_DIRECTORY/certificate-metadata.txt" || die "cannot record certificate metadata"
  chmod 0600 "$BACKUP_DIRECTORY/certificate-metadata.txt"
  mv -- "$BACKUP_DIRECTORY/.manifest.tmp" "$BACKUP_DIRECTORY/manifest"
  validate_manifest "$BACKUP_DIRECTORY" || die "backup manifest validation failed"
}

install_shared_ingress() {
  if grep -Eq 'gitlab-proxy\.rb' "$GITLAB_RB"; then
    die "gitlab.rb already contains a conflicting gitlab-proxy.rb include"
  fi
  ROLLBACK_ARMED=true
  printf '%s\n' 'from_file "/etc/gitlab/gitlab-proxy.rb"' >> "$GITLAB_RB"
  install -o root -g root -m 0600 "$FRAME_ROOT/deploy/gitlab/gitlab-proxy.rb" "$GITLAB_PROXY"
  install -o root -g root -m 0600 "$FRAME_ROOT/deploy/gitlab/compose.override.yml" "$COMPOSE_OVERRIDE"
  install -d -o root -g root -m 0700 "$BOOTSTRAP_TLS"
  install -o root -g root -m 0644 "$GITLAB_CERT" "$BOOTSTRAP_TLS/fullchain.pem"
  install -o root -g root -m 0600 "$GITLAB_KEY" "$BOOTSTRAP_TLS/privkey.pem"
  install -o root -g root -m 0644 "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.bootstrap.conf" "$GITLAB_SITE"
  install -o root -g root -m 0644 "$FRAME_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf" "$FRAME_SITE"
  ln -s -- "$GITLAB_SITE" "$GITLAB_LINK"
  ln -s -- "$FRAME_SITE" "$FRAME_LINK"
  nginx -t || die "bootstrap Nginx configuration is invalid"
  GITLAB_STOPPED=true
  docker compose -f "$COMPOSE_FILE" stop gitlab || die "cannot stop GitLab for shared-ingress cutover"
  docker compose -f "$COMPOSE_FILE" -f "$COMPOSE_OVERRIDE" up -d --force-recreate gitlab || die "cannot recreate GitLab on 127.0.0.1:8181"
  systemctl start nginx || die "cannot start shared Nginx ingress"
  wait_for_gitlab || die "GitLab did not become healthy after shared-ingress cutover"
  curl --fail --silent --show-error --location --max-time 10 --output /dev/null https://gitlab.heciai.net/users/sign_in || die "browser-facing GitLab HTTP check failed"
  ROLLBACK_ARMED=false
  printf 'shared ingress applied; rollback directory: %s\n' "$BACKUP_DIRECTORY"
}

validate_backup_argument() {
  local argument="$1"
  local resolved parent stamp root_resolved
  [[ "$argument" == /* || "$argument" =~ ^[A-Za-z]:/ ]] || die "rollback requires an absolute backup directory"
  [[ -d "$argument" && ! -L "$argument" ]] || die "rollback backup must be a real directory, not a symlink"
  resolved="$(realpath -e -- "$argument")" || die "cannot resolve rollback backup directory"
  root_resolved="$(realpath -e -- "$BACKUP_ROOT")" || die "cannot resolve GitLab admin-backups root"
  [[ "$argument" == "$resolved" && "$BACKUP_ROOT" == "$root_resolved" ]] || die "rollback requires the exact canonical backup directory"
  [[ "$(basename "$resolved")" == "shared-ingress" ]] || die "rollback directory must end in shared-ingress"
  parent="$(dirname "$resolved")"
  stamp="$(basename "$parent")"
  [[ "$(dirname "$parent")" == "$BACKUP_ROOT" && "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "rollback directory is outside the fixed admin-backups layout"
  [[ -z "$(find "$resolved" -type l -print -quit)" ]] || die "rollback backup contains a symlink"
  validate_manifest "$resolved" || die "rollback backup manifest is invalid"
  BACKUP_DIRECTORY="$resolved"
}

perform_rollback() {
  systemctl stop nginx || die "cannot stop Nginx before rollback"
  restore_recorded_files "$BACKUP_DIRECTORY" || die "cannot restore recorded ingress files"
  nginx -t || die "restored Nginx configuration is invalid"
  docker compose -f "$COMPOSE_FILE" up -d --force-recreate gitlab || die "cannot recreate GitLab with original ports"
  wait_for_gitlab || die "GitLab did not become healthy after rollback"
  printf 'shared ingress rolled back from: %s\n' "$BACKUP_DIRECTORY"
}

main() {
  parse_arguments "$@"
  require_root
  exec 9>"$LOCK_FILE"
  flock -n 9 || die "another shared-ingress operation is active"
  if [[ "$MODE" == "preflight" ]]; then
    run_preflight
    printf '%s\n' "shared ingress preflight passed"
  elif [[ "$MODE" == "apply" ]]; then
    run_preflight
    create_backup
    install_shared_ingress
  else
    validate_backup_argument "$ROLLBACK_ARGUMENT"
    perform_rollback
  fi
}

main "$@"
