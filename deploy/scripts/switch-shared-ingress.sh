#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

GITLAB_ROOT="/srv/gitlab"
FRAME_ROOT="/srv/frame/app"
NGINX_ROOT="/etc/nginx"
LOCK_DIRECTORY="/run/lock/frame-shared-ingress.lock.d"
HEALTH_ATTEMPTS=90
HEALTH_DELAY_SECONDS=5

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
DEFAULT_LINK="$NGINX_ROOT/sites-enabled/default"

BACKUP_DIRECTORY=""
STAGING_DIRECTORY=""
ROLLBACK_ARMED=false
GITLAB_STOPPED=false
LOCK_HELD=false

KEYS=(compose_override gitlab_rb gitlab_proxy bootstrap_cert bootstrap_key nginx_gitlab_site nginx_frame_site nginx_gitlab_link nginx_frame_link nginx_default_link)
POLICIES=(optional-regular required-regular optional-regular optional-regular optional-regular optional-regular optional-regular optional-link optional-link optional-link)

die() { printf '%s\n' "$1" >&2; exit 1; }

mode_is_private() {
  local mode="$1"
  [[ "$mode" =~ ^[0-7]{3,4}$ ]] || return 1
  (( (8#$mode & 0022) == 0 ))
}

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

require_canonical_directory() {
  local directory="$1" owner_required="$2" resolved owner group mode
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  resolved="$(realpath -e -- "$directory")" || return 1
  [[ "$resolved" == "$directory" ]] || return 1
  owner="$(stat -c '%u' "$directory")" || return 1
  group="$(stat -c '%g' "$directory")" || return 1
  mode="$(stat -c '%a' "$directory")" || return 1
  [[ "$owner_required" != "root" || ( "$owner" == "0" && "$group" == "0" ) ]] || return 1
  mode_is_private "$mode"
}

require_regular() { [[ -f "$1" && ! -L "$1" ]]; }

require_nonwritable_regular() {
  local file="$1" mode
  require_regular "$file" || return 1
  mode="$(stat -c '%a' "$file")" || return 1
  mode_is_private "$mode"
}

require_checkout_evidence() {
  local candidate="${SHARED_INGRESS_CANDIDATE_SHA:-}" head dirty directory
  [[ "$candidate" =~ ^[a-f0-9]{40}$ ]] || die "SHARED_INGRESS_CANDIDATE_SHA must be one approved full lowercase Git SHA"
  require_canonical_directory "$(dirname "$(dirname "$FRAME_ROOT")")" root || die "checkout /srv ancestor is not trusted"
  require_canonical_directory "$(dirname "$FRAME_ROOT")" root || die "checkout /srv/frame ancestor is not trusted"
  for directory in "$FRAME_ROOT" "$FRAME_ROOT/deploy" "$FRAME_ROOT/deploy/gitlab" "$FRAME_ROOT/deploy/nginx"; do
    require_canonical_directory "$directory" any || die "checkout directory is linked or group/other writable: $directory"
  done
  head="$(sudo -u frame-deploy -- git -C "$FRAME_ROOT" rev-parse --verify 'HEAD^{commit}')" || die "cannot resolve checkout HEAD"
  [[ "$head" == "$candidate" ]] || die "checkout HEAD does not match SHARED_INGRESS_CANDIDATE_SHA"
  dirty="$(sudo -u frame-deploy -- git -C "$FRAME_ROOT" status --porcelain --untracked-files=normal)" || die "cannot inspect checkout status"
  [[ -z "$dirty" ]] || die "shared-ingress checkout must be clean"
}

require_source_files() {
  local source
  for source in \
    "$FRAME_ROOT/deploy/gitlab/compose.override.yml" \
    "$FRAME_ROOT/deploy/gitlab/gitlab-proxy.rb" \
    "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.bootstrap.conf" \
    "$FRAME_ROOT/deploy/nginx/frame.heciai.net.bootstrap.conf"; do
    require_nonwritable_regular "$source" || die "reviewed source is missing, linked, or group/other writable: $source"
  done
}

wait_for_gitlab() {
  local attempt status="missing"
  for (( attempt=1; attempt<=HEALTH_ATTEMPTS; attempt+=1 )); do
    status="$(docker inspect gitlab --format '{{.State.Health.Status}}' 2>/dev/null)" || status="missing"
    [[ "$status" == "healthy" ]] && return 0
    sleep "$HEALTH_DELAY_SECONDS"
  done
  printf 'last GitLab health status: %s\n' "$status" >&2
  return 1
}

active_include_counts() {
  awk '
    /^[[:space:]]*#/ { next }
    /(^|[^[:alnum:]_])from_file([^[:alnum:]_]|$)/ {
      total += 1
      if ($0 == "from_file \"/etc/gitlab/gitlab-proxy.rb\"") exact += 1
    }
    END { print exact + 0, total + 0 }
  ' "$GITLAB_RB"
}

validate_active_includes() {
  local exact total
  read -r exact total < <(active_include_counts)
  [[ "$total" == "0" || ( "$total" == "1" && "$exact" == "1" ) ]] || die "gitlab.rb contains a conflicting active from_file target"
}

validate_managed_destination_ancestry() {
  local candidate
  for candidate in \
    "$(dirname "$GITLAB_ROOT")" "$GITLAB_ROOT" "$GITLAB_ROOT/config" "$GITLAB_ROOT/config/ssl" \
    "$(dirname "$NGINX_ROOT")" "$NGINX_ROOT" "$NGINX_ROOT/sites-available" "$NGINX_ROOT/sites-enabled"; do
    require_canonical_directory "$candidate" root || return 1
  done
  for candidate in "$NGINX_ROOT/bootstrap-tls" "$BOOTSTRAP_TLS"; do
    if [[ -e "$candidate" || -L "$candidate" ]]; then
      require_root_directory_mode "$candidate" 700 || return 1
    fi
  done
}

run_preflight() {
  local certificate_hash key_hash nginx_status
  validate_managed_destination_ancestry || die "managed GitLab/Nginx destination ancestry is not trusted"
  require_canonical_directory "$GITLAB_ROOT" root || die "GitLab root is not trusted"
  require_canonical_directory "$GITLAB_ROOT/config" root || die "GitLab config root is not trusted"
  require_canonical_directory "$NGINX_ROOT" root || die "Nginx root is not trusted"
  require_canonical_directory "$NGINX_ROOT/sites-available" root || die "Nginx sites-available is not trusted"
  require_canonical_directory "$NGINX_ROOT/sites-enabled" root || die "Nginx sites-enabled is not trusted"
  require_regular "$COMPOSE_FILE" || die "GitLab Compose file is missing or linked"
  require_regular "$GITLAB_RB" || die "gitlab.rb is missing or linked"
  require_checkout_evidence
  require_source_files
  validate_active_includes
  if systemctl is-active --quiet nginx; then
    die "nginx is active; refusing to stop or replace an existing ingress service"
  else
    nginx_status="$?"
    [[ "$nginx_status" -eq 3 ]] || die "cannot determine Nginx activity: systemctl is-active returned rc=$nginx_status"
  fi
  docker inspect gitlab --format '{{.State.Health.Status}}' | grep -qx healthy || die "GitLab container is not healthy"
  docker compose version --short >/dev/null || die "Docker Compose v2 is unavailable"
  test -f /srv/gitlab/config/ssl/gitlab.heciai.net.crt || die "GitLab certificate is missing"
  test -f /srv/gitlab/config/ssl/gitlab.heciai.net.key || die "GitLab private key is missing"
  require_regular "$GITLAB_CERT" && require_regular "$GITLAB_KEY" || die "GitLab TLS material is linked"
  openssl x509 -in /srv/gitlab/config/ssl/gitlab.heciai.net.crt -noout -checkend 86400 || die "GitLab certificate expires within 24 hours"
  openssl pkey -in "$GITLAB_KEY" -noout -check >/dev/null || die "GitLab private key is invalid"
  certificate_hash="$(openssl x509 -in "$GITLAB_CERT" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash certificate public key"
  key_hash="$(openssl pkey -in "$GITLAB_KEY" -pubout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash private-key public key"
  [[ -n "$certificate_hash" && "$certificate_hash" == "$key_hash" ]] || die "GitLab certificate and private key do not match"
  docker compose -f /srv/gitlab/compose.yml -f /srv/frame/app/deploy/gitlab/compose.override.yml config --quiet || die "GitLab Compose override cannot be rendered"
  nginx -t || die "current Nginx configuration is invalid"
}

ensure_backup_root() {
  require_canonical_directory "$(dirname "$GITLAB_ROOT")" root || die "GitLab /srv ancestor is not trusted"
  require_canonical_directory "$GITLAB_ROOT" root || die "GitLab root is not trusted"
  if [[ ! -e "$BACKUP_ROOT" && ! -L "$BACKUP_ROOT" ]]; then
    mkdir -- "$BACKUP_ROOT" || die "cannot create GitLab admin-backups"
    chown root:root "$BACKUP_ROOT" && chmod 0700 "$BACKUP_ROOT" || die "cannot protect GitLab admin-backups"
  fi
  require_root_directory_mode "$BACKUP_ROOT" 700 || die "GitLab admin-backups is not root-only"
}

record_regular() {
  local key="$1" policy="$2" target="$3" mode owner group digest
  if [[ -e "$target" || -L "$target" ]]; then
    require_regular "$target" || die "managed regular file is linked or non-regular: $target"
    mode="$(stat -c '%a' "$target")"; owner="$(stat -c '%u' "$target")"; group="$(stat -c '%g' "$target")"
    cp -- "$target" "$BACKUP_DIRECTORY/files/$key" || die "cannot back up $target"
    chmod 0600 "$BACKUP_DIRECTORY/files/$key"
    digest="$(sha256sum "$BACKUP_DIRECTORY/files/$key" | awk '{print $1}')"
    printf '%s\t%s\tpresent\t%s\t%s\t%s\t%s\n' "$key" "$policy" "$mode" "$owner" "$group" "$digest" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  else
    [[ "$policy" == "optional-regular" ]] || die "required managed file is absent: $target"
    printf '%s\t%s\tabsent\t-\t-\t-\t-\n' "$key" "$policy" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  fi
}

record_link() {
  local key="$1" policy="$2" target="$3" digest
  if [[ -L "$target" ]]; then
    readlink "$target" > "$BACKUP_DIRECTORY/links/$key"
    chmod 0600 "$BACKUP_DIRECTORY/links/$key"
    digest="$(sha256sum "$BACKUP_DIRECTORY/links/$key" | awk '{print $1}')"
    printf '%s\t%s\tlink\t-\t-\t-\t%s\n' "$key" "$policy" "$digest" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  elif [[ -e "$target" ]]; then
    die "managed enabled site is not a link: $target"
  else
    printf '%s\t%s\tabsent\t-\t-\t-\t-\n' "$key" "$policy" >> "$BACKUP_DIRECTORY/.manifest.tmp"
  fi
}

validate_backup_identity() {
  local directory="$1" parent stamp
  require_canonical_directory "$(dirname "$GITLAB_ROOT")" root || return 1
  require_canonical_directory "$GITLAB_ROOT" root || return 1
  require_root_directory_mode "$BACKUP_ROOT" 700 || return 1
  [[ "$directory" == "$(realpath -e -- "$directory")" && ! -L "$directory" ]] || return 1
  require_root_directory_mode "$directory" 700 || return 1
  [[ "$(basename "$directory")" == "shared-ingress" ]] || return 1
  parent="$(dirname "$directory")"; stamp="$(basename "$parent")"
  [[ "$(dirname "$parent")" == "$BACKUP_ROOT" && "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || return 1
  require_root_directory_mode "$parent" 700 || return 1
  require_root_directory_mode "$directory/files" 700 || return 1
  require_root_directory_mode "$directory/links" 700 || return 1
}

validate_manifest() {
  local directory="$1" key policy state mode owner group digest extra index=0 payload actual
  validate_backup_identity "$directory" || return 1
  require_root_regular_mode "$directory/manifest" 600 || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  awk -F '\t' -v expected="${#KEYS[@]}" 'NF != 7 { exit 1 } END { if (NR != expected) exit 1 }' "$directory/manifest" || return 1
  while IFS=$'\t' read -r key policy state mode owner group digest extra; do
    [[ -z "${extra:-}" && "$index" -lt "${#KEYS[@]}" && "$key" == "${KEYS[$index]}" && "$policy" == "${POLICIES[$index]}" ]] || return 1
    if [[ "$state" == "present" ]]; then
      [[ "$policy" == *regular && "$mode" =~ ^[0-7]{3,4}$ && "$owner" =~ ^[0-9]+$ && "$group" =~ ^[0-9]+$ && "$digest" =~ ^[a-f0-9]{64}$ ]] || return 1
      payload="$directory/files/$key"; require_root_regular_mode "$payload" 600 || return 1
    elif [[ "$state" == "link" ]]; then
      [[ "$policy" == "optional-link" && "$mode" == "-" && "$owner" == "-" && "$group" == "-" && "$digest" =~ ^[a-f0-9]{64}$ ]] || return 1
      payload="$directory/links/$key"; require_root_regular_mode "$payload" 600 || return 1
    elif [[ "$state" == "absent" ]]; then
      [[ "$policy" == optional-* && "$mode" == "-" && "$owner" == "-" && "$group" == "-" && "$digest" == "-" ]] || return 1
      payload=""
      if [[ "$policy" == *regular ]]; then [[ ! -e "$directory/files/$key" && ! -L "$directory/files/$key" ]] || return 1
      else [[ ! -e "$directory/links/$key" && ! -L "$directory/links/$key" ]] || return 1
      fi
    else return 1; fi
    if [[ -n "$payload" ]]; then actual="$(sha256sum "$payload" | awk '{print $1}')"; [[ "$actual" == "$digest" ]] || return 1; fi
    index=$((index+1))
  done < "$directory/manifest"
  [[ "$index" -eq "${#KEYS[@]}" ]]
}

stage_sources() {
  STAGING_DIRECTORY="$BACKUP_DIRECTORY/staging"
  mkdir -- "$STAGING_DIRECTORY"; chown root:root "$STAGING_DIRECTORY"; chmod 0700 "$STAGING_DIRECTORY"
  sudo -u frame-deploy -- git -C "$FRAME_ROOT" cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/compose.override.yml" > "$STAGING_DIRECTORY/compose.override.yml"
  sudo -u frame-deploy -- git -C "$FRAME_ROOT" cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/gitlab-proxy.rb" > "$STAGING_DIRECTORY/gitlab-proxy.rb"
  sudo -u frame-deploy -- git -C "$FRAME_ROOT" cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/gitlab.heciai.net.bootstrap.conf" > "$STAGING_DIRECTORY/gitlab.conf"
  sudo -u frame-deploy -- git -C "$FRAME_ROOT" cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/frame.heciai.net.bootstrap.conf" > "$STAGING_DIRECTORY/frame.conf"
  chmod 0600 "$STAGING_DIRECTORY/compose.override.yml" "$STAGING_DIRECTORY/gitlab-proxy.rb" "$STAGING_DIRECTORY/gitlab.conf" "$STAGING_DIRECTORY/frame.conf"
  chown root:root "$STAGING_DIRECTORY/compose.override.yml" "$STAGING_DIRECTORY/gitlab-proxy.rb" "$STAGING_DIRECTORY/gitlab.conf" "$STAGING_DIRECTORY/frame.conf"
  printf '%s\n' "$SHARED_INGRESS_CANDIDATE_SHA" > "$STAGING_DIRECTORY/candidate-sha"
  chmod 0600 "$STAGING_DIRECTORY/candidate-sha"
  docker compose -f "$COMPOSE_FILE" -f "$STAGING_DIRECTORY/compose.override.yml" config --quiet || die "staged Compose override cannot be rendered"
}

create_backup() {
  local stamp timestamp_directory
  ensure_backup_root
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"; [[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "invalid UTC timestamp"
  timestamp_directory="$BACKUP_ROOT/$stamp"
  mkdir -- "$timestamp_directory" || die "timestamp backup already exists"
  chown root:root "$timestamp_directory"; chmod 0700 "$timestamp_directory"
  BACKUP_DIRECTORY="$timestamp_directory/shared-ingress"
  mkdir -- "$BACKUP_DIRECTORY"; chown root:root "$BACKUP_DIRECTORY"; chmod 0700 "$BACKUP_DIRECTORY"
  mkdir -- "$BACKUP_DIRECTORY/files" "$BACKUP_DIRECTORY/links"; chown root:root "$BACKUP_DIRECTORY/files" "$BACKUP_DIRECTORY/links"; chmod 0700 "$BACKUP_DIRECTORY/files" "$BACKUP_DIRECTORY/links"
  : > "$BACKUP_DIRECTORY/.manifest.tmp"; chmod 0600 "$BACKUP_DIRECTORY/.manifest.tmp"
  record_regular compose_override optional-regular "$COMPOSE_OVERRIDE"
  record_regular gitlab_rb required-regular "$GITLAB_RB"
  record_regular gitlab_proxy optional-regular "$GITLAB_PROXY"
  record_regular bootstrap_cert optional-regular "$BOOTSTRAP_TLS/fullchain.pem"
  record_regular bootstrap_key optional-regular "$BOOTSTRAP_TLS/privkey.pem"
  record_regular nginx_gitlab_site optional-regular "$GITLAB_SITE"
  record_regular nginx_frame_site optional-regular "$FRAME_SITE"
  record_link nginx_gitlab_link optional-link "$GITLAB_LINK"
  record_link nginx_frame_link optional-link "$FRAME_LINK"
  record_link nginx_default_link optional-link "$DEFAULT_LINK"
  openssl x509 -in "$GITLAB_CERT" -noout -subject -issuer -serial -dates -fingerprint -sha256 > "$BACKUP_DIRECTORY/certificate-metadata.txt"
  chmod 0600 "$BACKUP_DIRECTORY/certificate-metadata.txt"
  mv -- "$BACKUP_DIRECTORY/.manifest.tmp" "$BACKUP_DIRECTORY/manifest"
  stage_sources
  validate_manifest "$BACKUP_DIRECTORY" || die "backup validation failed"
}

manifest_state() { awk -F '\t' -v key="$2" '$1==key {print $3; exit}' "$1/manifest"; }

original_compose_args() {
  local directory="$1" override="${2:-$COMPOSE_OVERRIDE}" state
  ORIGINAL_COMPOSE_ARGS=(-f "$COMPOSE_FILE")
  state="$(manifest_state "$directory" compose_override)"
  if [[ "$state" == "present" ]]; then ORIGINAL_COMPOSE_ARGS+=(-f "$override")
  elif [[ "$state" != "absent" ]]; then return 1
  fi
}

restore_regular() {
  local directory="$1" key="$2" target="$3" line state mode owner group
  line="$(awk -F '\t' -v key="$key" '$1==key {print; exit}' "$directory/manifest")"
  IFS=$'\t' read -r _ _ state mode owner group _ <<< "$line"
  if [[ "$state" == "absent" ]]; then rm -f -- "$target"; else install -o "$owner" -g "$group" -m "$mode" "$directory/files/$key" "$target"; fi
}

restore_link() {
  local directory="$1" key="$2" target="$3" state saved
  state="$(manifest_state "$directory" "$key")"
  if [[ "$state" == "link" ]]; then IFS= read -r saved < "$directory/links/$key"; [[ -n "$saved" ]] || return 1; fi
  rm -f -- "$target" || return 1
  [[ "$state" == "absent" ]] || ln -s -- "$saved" "$target"
}

validate_restore_destinations() {
  local directory="$1" bootstrap_cert_state bootstrap_key_state candidate
  validate_managed_destination_ancestry || return 1
  bootstrap_cert_state="$(manifest_state "$directory" bootstrap_cert)"
  bootstrap_key_state="$(manifest_state "$directory" bootstrap_key)"
  for candidate in "$NGINX_ROOT/bootstrap-tls" "$BOOTSTRAP_TLS"; do
    if [[ -e "$candidate" || -L "$candidate" ]]; then
      require_canonical_directory "$candidate" root || return 1
    elif [[ "$bootstrap_cert_state" != "absent" || "$bootstrap_key_state" != "absent" ]]; then
      return 1
    fi
  done
}

restore_recorded_files() {
  local d="$1"
  validate_manifest "$d" || return 1
  validate_restore_destinations "$d" || return 1
  restore_regular "$d" compose_override "$COMPOSE_OVERRIDE" && restore_regular "$d" gitlab_rb "$GITLAB_RB" && restore_regular "$d" gitlab_proxy "$GITLAB_PROXY" &&
  restore_regular "$d" bootstrap_cert "$BOOTSTRAP_TLS/fullchain.pem" && restore_regular "$d" bootstrap_key "$BOOTSTRAP_TLS/privkey.pem" &&
  restore_regular "$d" nginx_gitlab_site "$GITLAB_SITE" && restore_regular "$d" nginx_frame_site "$FRAME_SITE" &&
  restore_link "$d" nginx_gitlab_link "$GITLAB_LINK" && restore_link "$d" nginx_frame_link "$FRAME_LINK" && restore_link "$d" nginx_default_link "$DEFAULT_LINK"
}

recover_original_ingress() {
  local d="$1" status=0
  validate_manifest "$d" || return 1
  validate_restore_destinations "$d" || return 1
  original_compose_args "$d"
  systemctl stop nginx || status=1
  restore_recorded_files "$d" || status=1
  nginx -t || status=1
  if [[ "$GITLAB_STOPPED" == true ]]; then docker compose "${ORIGINAL_COMPOSE_ARGS[@]}" up -d --force-recreate gitlab || status=1; wait_for_gitlab || status=1; fi
  return "$status"
}

cleanup() {
  local code="$?" lock_status=0
  trap - EXIT
  if [[ "$ROLLBACK_ARMED" == true && -n "$BACKUP_DIRECTORY" ]]; then
    recover_original_ingress "$BACKUP_DIRECTORY" || printf 'automatic rollback incomplete; inspect %s\n' "$BACKUP_DIRECTORY" >&2
  fi
  if [[ "$LOCK_HELD" == true ]]; then rmdir -- "$LOCK_DIRECTORY" || lock_status=1; fi
  (( code != 0 )) || code="$lock_status"
  exit "$code"
}
trap cleanup EXIT

write_gitlab_rb() {
  local exact total temporary mode owner group
  read -r exact total < <(active_include_counts)
  [[ "$total" == 0 || ( "$total" == 1 && "$exact" == 1 ) ]] || return 1
  [[ "$exact" == 0 ]] || return 0
  temporary="$(mktemp "$GITLAB_ROOT/config/.gitlab.rb.XXXXXX")"
  awk '1' "$GITLAB_RB" > "$temporary"
  printf '%s\n' 'from_file "/etc/gitlab/gitlab-proxy.rb"' >> "$temporary"
  mode="$(stat -c '%a' "$GITLAB_RB")"; owner="$(stat -c '%u' "$GITLAB_RB")"; group="$(stat -c '%g' "$GITLAB_RB")"
  chown "$owner:$group" "$temporary"; chmod "$mode" "$temporary"; mv -- "$temporary" "$GITLAB_RB"
}

install_shared_ingress() {
  ROLLBACK_ARMED=true
  write_gitlab_rb || die "cannot publish canonical gitlab.rb include"
  install -o root -g root -m 0600 "$STAGING_DIRECTORY/gitlab-proxy.rb" "$GITLAB_PROXY"
  install -o root -g root -m 0600 "$STAGING_DIRECTORY/compose.override.yml" "$COMPOSE_OVERRIDE"
  if [[ ! -e "$NGINX_ROOT/bootstrap-tls" ]]; then mkdir -- "$NGINX_ROOT/bootstrap-tls"; chown root:root "$NGINX_ROOT/bootstrap-tls"; chmod 0700 "$NGINX_ROOT/bootstrap-tls"; fi
  require_root_directory_mode "$NGINX_ROOT/bootstrap-tls" 700 || die "bootstrap TLS root is not trusted"
  if [[ ! -e "$BOOTSTRAP_TLS" ]]; then mkdir -- "$BOOTSTRAP_TLS"; chown root:root "$BOOTSTRAP_TLS"; chmod 0700 "$BOOTSTRAP_TLS"; fi
  require_root_directory_mode "$BOOTSTRAP_TLS" 700 || die "GitLab bootstrap TLS directory is not trusted"
  install -o root -g root -m 0644 "$GITLAB_CERT" "$BOOTSTRAP_TLS/fullchain.pem"
  install -o root -g root -m 0600 "$GITLAB_KEY" "$BOOTSTRAP_TLS/privkey.pem"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/gitlab.conf" "$GITLAB_SITE"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/frame.conf" "$FRAME_SITE"
  cmp -s "$STAGING_DIRECTORY/compose.override.yml" "$COMPOSE_OVERRIDE" && cmp -s "$STAGING_DIRECTORY/gitlab-proxy.rb" "$GITLAB_PROXY" && cmp -s "$STAGING_DIRECTORY/gitlab.conf" "$GITLAB_SITE" && cmp -s "$STAGING_DIRECTORY/frame.conf" "$FRAME_SITE" || die "installed bytes differ from root-only staging"
  rm -f -- "$DEFAULT_LINK" "$GITLAB_LINK" "$FRAME_LINK"
  ln -s -- "$GITLAB_SITE" "$GITLAB_LINK"; ln -s -- "$FRAME_SITE" "$FRAME_LINK"
  docker compose -f "$COMPOSE_FILE" -f "$COMPOSE_OVERRIDE" config --quiet || die "installed Compose override cannot be rendered"
  nginx -t || die "installed Nginx configuration is invalid"
  validate_manifest "$BACKUP_DIRECTORY" || die "backup changed before GitLab downtime"
  original_compose_args "$BACKUP_DIRECTORY" "$BACKUP_DIRECTORY/files/compose_override" || die "cannot select original Compose files"
  GITLAB_STOPPED=true
  docker compose "${ORIGINAL_COMPOSE_ARGS[@]}" stop gitlab || die "cannot stop GitLab"
  docker compose -f "$COMPOSE_FILE" -f "$COMPOSE_OVERRIDE" up -d --force-recreate gitlab || die "cannot recreate GitLab on 127.0.0.1:8181"
  systemctl start nginx || die "cannot start shared Nginx"
  wait_for_gitlab || die "GitLab health timeout"
  curl --fail --silent --show-error --location --max-time 10 --output /dev/null https://gitlab.heciai.net/users/sign_in || die "browser-facing GitLab check failed"
  ROLLBACK_ARMED=false
  printf 'shared ingress applied; rollback directory: %s\n' "$BACKUP_DIRECTORY"
}

validate_backup_argument() {
  local argument="$1" resolved
  [[ "$argument" == /* || "$argument" =~ ^[A-Za-z]:/ ]] || die "rollback requires an absolute backup directory"
  [[ "$argument" != */ && "$argument" != *'/../'* && "$argument" != *'/./'* ]] || die "rollback requires an exact canonical backup directory"
  [[ -d "$argument" && ! -L "$argument" ]] || die "rollback backup is not a real directory"
  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "rollback requires the exact canonical backup directory"
  validate_manifest "$resolved" || die "rollback backup identity, manifest, or payload is invalid"
  BACKUP_DIRECTORY="$resolved"
}

perform_rollback() {
  validate_manifest "$BACKUP_DIRECTORY" || die "rollback backup changed before downtime"
  validate_restore_destinations "$BACKUP_DIRECTORY" || die "rollback destination ancestry is not trusted"
  original_compose_args "$BACKUP_DIRECTORY"
  systemctl stop nginx || die "cannot stop Nginx before rollback"
  restore_recorded_files "$BACKUP_DIRECTORY" || die "cannot restore recorded files"
  nginx -t || die "restored Nginx configuration is invalid"
  docker compose "${ORIGINAL_COMPOSE_ARGS[@]}" up -d --force-recreate gitlab || die "cannot recreate GitLab with original Compose files"
  wait_for_gitlab || die "GitLab health timeout after rollback"
  printf 'shared ingress rolled back from: %s\n' "$BACKUP_DIRECTORY"
}

parse_arguments() {
  if [[ "$#" == 1 && "$1" == --preflight ]]; then MODE=preflight; ROLLBACK_ARGUMENT=""
  elif [[ "$#" == 2 && "$1" == --apply && "$2" == --confirm-gitlab-downtime ]]; then MODE=apply; ROLLBACK_ARGUMENT=""
  elif [[ "$#" == 2 && "$1" == --rollback && -n "$2" ]]; then MODE=rollback; ROLLBACK_ARGUMENT="$2"
  else die "usage: switch-shared-ingress.sh --preflight | --apply --confirm-gitlab-downtime | --rollback <exact-backup-directory>"; fi
}

main() {
  parse_arguments "$@"
  [[ "$(id -u)" == 0 ]] || die "switch-shared-ingress.sh must run as root"
  mkdir -- "$LOCK_DIRECTORY" || die "another shared-ingress operation is active"
  LOCK_HELD=true; chmod 0700 "$LOCK_DIRECTORY"; chown root:root "$LOCK_DIRECTORY"
  if [[ "$MODE" == preflight ]]; then run_preflight; printf '%s\n' "shared ingress preflight passed"
  elif [[ "$MODE" == apply ]]; then run_preflight; create_backup; validate_restore_destinations "$BACKUP_DIRECTORY" || die "managed destination ancestry changed before apply"; install_shared_ingress
  else ensure_backup_root; validate_backup_argument "$ROLLBACK_ARGUMENT"; perform_rollback; fi
}
main "$@"
