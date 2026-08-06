#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

GITLAB_ROOT="/srv/gitlab"
FRAME_ROOT="/srv/frame/app"
NGINX_ROOT="/etc/nginx"
LETSENCRYPT_ROOT="/etc/letsencrypt"
LOCK_DIRECTORY="/run/lock/frame-shared-ingress.lock.d"
PREFLIGHT_TEMPLATE="/run/frame-shared-ingress-preflight.XXXXXX"
HEALTH_ATTEMPTS=90
HEALTH_DELAY_SECONDS=5

COMPOSE_FILE="$GITLAB_ROOT/compose.yml"
COMPOSE_PROJECT_DIRECTORY="$GITLAB_ROOT"
COMPOSE_PROJECT_NAME="gitlab"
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
DEFAULT_REJECT_SITE="$NGINX_ROOT/sites-available/shared-ingress-default-reject.conf"
DEFAULT_REJECT_LINK="$NGINX_ROOT/sites-enabled/shared-ingress-default-reject.conf"
SHARED_TLS_SNIPPET="$NGINX_ROOT/snippets/frame-shared-tls.conf"
CERTBOT_DEPLOY_DIRECTORY="$LETSENCRYPT_ROOT/renewal-hooks/deploy"
CERTBOT_DEPLOY_HOOK="$CERTBOT_DEPLOY_DIRECTORY/frame-shared-ingress"

BACKUP_DIRECTORY=""
STAGING_DIRECTORY=""
FROZEN_COMPOSE_FILE=""
ROLLBACK_ARMED=false
GITLAB_STOPPED=false
LOCK_HELD=false
PREFLIGHT_DIRECTORY=""

KEYS=(compose_override gitlab_rb gitlab_proxy bootstrap_cert bootstrap_key nginx_gitlab_site nginx_frame_site nginx_default_reject_site nginx_shared_tls certbot_deploy_hook nginx_gitlab_link nginx_frame_link nginx_default_reject_link nginx_default_link)
POLICIES=(optional-regular required-regular optional-regular optional-regular optional-regular optional-regular optional-regular optional-regular optional-regular optional-regular optional-link optional-link optional-link optional-link)
STAGED_FILES=(base-compose.yml gitlab.rb bootstrap-fullchain.pem bootstrap-privkey.pem compose.override.yml gitlab-proxy.rb gitlab.conf frame.conf default-reject.conf gitlab-final.conf frame-final.conf shared-tls.conf certbot-deploy-hook.sh)

die() { printf '%s\n' "$1" >&2; exit 1; }

gitlab_compose() {
  docker compose --project-directory "$COMPOSE_PROJECT_DIRECTORY" --project-name "$COMPOSE_PROJECT_NAME" "$@"
}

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

require_root_nonwritable_regular() {
  local file="$1" owner group mode
  require_regular "$file" || return 1
  owner="$(stat -c '%u' "$file")" || return 1
  group="$(stat -c '%g' "$file")" || return 1
  mode="$(stat -c '%a' "$file")" || return 1
  [[ "$owner" == 0 && "$group" == 0 ]] || return 1
  mode_is_private "$mode"
}

require_root_private_regular() {
  local file="$1" mode
  require_root_nonwritable_regular "$file" || return 1
  mode="$(stat -c '%a' "$file")" || return 1
  [[ "$mode" =~ ^[0-7]{3,4}$ ]] || return 1
  (( (8#$mode & 0077) == 0 ))
}

run_trusted_git() {
  sudo -u frame-deploy -- git --no-replace-objects -C "$FRAME_ROOT" "$@"
}

require_checkout_evidence() {
  local candidate="${SHARED_INGRESS_CANDIDATE_SHA:-}" head dirty directory
  [[ "$candidate" =~ ^[a-f0-9]{40}$ ]] || die "SHARED_INGRESS_CANDIDATE_SHA must be one approved full lowercase Git SHA"
  require_canonical_directory "$(dirname "$(dirname "$FRAME_ROOT")")" root || die "checkout /srv ancestor is not trusted"
  require_canonical_directory "$(dirname "$FRAME_ROOT")" root || die "checkout /srv/frame ancestor is not trusted"
  for directory in "$FRAME_ROOT" "$FRAME_ROOT/deploy" "$FRAME_ROOT/deploy/gitlab" "$FRAME_ROOT/deploy/nginx"; do
    require_canonical_directory "$directory" any || die "checkout directory is linked or group/other writable: $directory"
  done
  head="$(run_trusted_git rev-parse --verify 'HEAD^{commit}')" || die "cannot resolve checkout HEAD"
  [[ "$head" == "$candidate" ]] || die "checkout HEAD does not match SHARED_INGRESS_CANDIDATE_SHA"
  dirty="$(run_trusted_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot inspect checkout status"
  [[ -z "$dirty" ]] || die "shared-ingress checkout must be clean"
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
  local source="${1:-$GITLAB_RB}"
  awk '
    /^[[:space:]]*#/ { next }
    /(^|[^[:alnum:]_])from_file([^[:alnum:]_]|$)/ {
      total += 1
      if ($0 == "from_file \"/etc/gitlab/gitlab-proxy.rb\"") exact += 1
    }
    END { print exact + 0, total + 0 }
  ' "$source"
}

read_active_include_counts() {
  local source="$1" exact_name="$2" total_name="$3" counts parsed_exact parsed_total extra
  counts="$(active_include_counts "$source")" || return 1
  read -r parsed_exact parsed_total extra <<< "$counts" || return 1
  [[ "$parsed_exact" =~ ^[0-9]+$ && "$parsed_total" =~ ^[0-9]+$ && -z "${extra:-}" ]] || return 1
  printf -v "$exact_name" '%s' "$parsed_exact"
  printf -v "$total_name" '%s' "$parsed_total"
}

validate_active_includes() {
  local source="${1:-$GITLAB_RB}" exact total
  read_active_include_counts "$source" exact total || return 1
  [[ "$total" == "0" || ( "$total" == "1" && "$exact" == "1" ) ]] || die "gitlab.rb contains a conflicting active from_file target"
}

canonicalize_gitlab_rb() {
  local source="$1" exact total normalized
  normalized="$(mktemp "$(dirname -- "$source")/.gitlab-rb-normalize.XXXXXX")" || return 1
  awk '1' "$source" > "$normalized" || { rm -f -- "$normalized"; return 1; }
  mv -- "$normalized" "$source" || { rm -f -- "$normalized"; return 1; }
  read_active_include_counts "$source" exact total || return 1
  [[ "$total" == 0 || ( "$total" == 1 && "$exact" == 1 ) ]] || return 1
  if [[ "$exact" == 0 ]]; then
    printf '%s\n' 'from_file "/etc/gitlab/gitlab-proxy.rb"' >> "$source" || return 1
  fi
}

validate_managed_destination_ancestry() {
  local candidate
  for candidate in \
    "$(dirname "$GITLAB_ROOT")" "$GITLAB_ROOT" "$GITLAB_ROOT/config" "$GITLAB_ROOT/config/ssl" \
    "$(dirname "$NGINX_ROOT")" "$NGINX_ROOT" "$NGINX_ROOT/sites-available" "$NGINX_ROOT/sites-enabled" "$NGINX_ROOT/snippets" \
    "$LETSENCRYPT_ROOT" "$LETSENCRYPT_ROOT/renewal-hooks" "$CERTBOT_DEPLOY_DIRECTORY"; do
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
  require_root_nonwritable_regular "$COMPOSE_FILE" || die "GitLab Compose file must be root-owned, non-writable, regular, and non-linked"
  require_root_private_regular "$GITLAB_RB" || die "gitlab.rb must be root-owned, root-private, regular, and non-linked"
  require_checkout_evidence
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
  require_root_nonwritable_regular "$GITLAB_CERT" || die "GitLab certificate must be root-owned, non-writable, regular, and non-linked"
  require_root_private_regular "$GITLAB_KEY" || die "GitLab private key must be root-owned, root-private, regular, and non-linked"
  openssl x509 -in /srv/gitlab/config/ssl/gitlab.heciai.net.crt -noout -checkend 86400 || die "GitLab certificate expires within 24 hours"
  openssl pkey -in "$GITLAB_KEY" -noout -check >/dev/null || die "GitLab private key is invalid"
  certificate_hash="$(openssl x509 -in "$GITLAB_CERT" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash certificate public key"
  key_hash="$(openssl pkey -in "$GITLAB_KEY" -pubout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash private-key public key"
  [[ -n "$certificate_hash" && "$certificate_hash" == "$key_hash" ]] || die "GitLab certificate and private key do not match"
  PREFLIGHT_DIRECTORY="$(mktemp -d "$PREFLIGHT_TEMPLATE")" || die "cannot create transient preflight staging"
  chown root:root "$PREFLIGHT_DIRECTORY" || die "cannot own transient preflight staging"
  chmod 0700 "$PREFLIGHT_DIRECTORY" || die "cannot protect transient preflight staging"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/compose.override.yml" > "$PREFLIGHT_DIRECTORY/compose.override.yml" || die "cannot stage approved preflight Compose override"
  chown root:root "$PREFLIGHT_DIRECTORY/compose.override.yml" || die "cannot own transient preflight override"
  chmod 0600 "$PREFLIGHT_DIRECTORY/compose.override.yml" || die "cannot protect transient preflight override"
  gitlab_compose -f "$COMPOSE_FILE" -f "$PREFLIGHT_DIRECTORY/compose.override.yml" config --quiet || die "GitLab Compose override cannot be rendered"
  rm -f -- "$PREFLIGHT_DIRECTORY/compose.override.yml" || die "cannot clean transient preflight override"
  rmdir -- "$PREFLIGHT_DIRECTORY" || die "cannot clean transient preflight staging"
  PREFLIGHT_DIRECTORY=""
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
  require_root_directory_mode "$directory/staging" 700 || return 1
}

validate_staging() {
  local directory="$1" candidate file digest extra index=0 actual
  require_root_directory_mode "$directory" 700 || return 1
  require_root_regular_mode "$directory/candidate-sha" 600 || return 1
  require_root_regular_mode "$directory/manifest" 600 || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  IFS= read -r candidate < "$directory/candidate-sha" || return 1
  [[ "$candidate" =~ ^[a-f0-9]{40}$ ]] || return 1
  awk -F '\t' -v expected="${#STAGED_FILES[@]}" 'NF != 2 { exit 1 } END { if (NR != expected) exit 1 }' "$directory/manifest" || return 1
  while IFS=$'\t' read -r file digest extra; do
    [[ -z "${extra:-}" && "$index" -lt "${#STAGED_FILES[@]}" && "$file" == "${STAGED_FILES[$index]}" && "$digest" =~ ^[a-f0-9]{64}$ ]] || return 1
    require_root_regular_mode "$directory/$file" 600 || return 1
    actual="$(sha256sum "$directory/$file" | awk '{print $1}')" || return 1
    [[ "$actual" == "$digest" ]] || return 1
    index=$((index+1))
  done < "$directory/manifest"
  [[ "$index" -eq "${#STAGED_FILES[@]}" ]]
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
  [[ "$index" -eq "${#KEYS[@]}" ]] && validate_staging "$directory/staging"
}

stage_sources() {
  local file digest certificate_hash key_hash
  STAGING_DIRECTORY="$BACKUP_DIRECTORY/staging"
  mkdir -- "$STAGING_DIRECTORY" || die "cannot create root-only staging"
  chown root:root "$STAGING_DIRECTORY" || die "cannot own root-only staging"
  chmod 0700 "$STAGING_DIRECTORY" || die "cannot protect root-only staging"
  cp -- "$COMPOSE_FILE" "$STAGING_DIRECTORY/base-compose.yml" || die "cannot freeze base Compose bytes"
  cp -- "$GITLAB_RB" "$STAGING_DIRECTORY/gitlab.rb" || die "cannot freeze gitlab.rb bytes"
  canonicalize_gitlab_rb "$STAGING_DIRECTORY/gitlab.rb" || die "cannot canonicalize frozen gitlab.rb"
  cp -- "$GITLAB_CERT" "$STAGING_DIRECTORY/bootstrap-fullchain.pem" || die "cannot freeze GitLab certificate bytes"
  cp -- "$GITLAB_KEY" "$STAGING_DIRECTORY/bootstrap-privkey.pem" || die "cannot freeze GitLab private-key bytes"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/compose.override.yml" > "$STAGING_DIRECTORY/compose.override.yml" || die "cannot stage approved Compose override"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/gitlab-proxy.rb" > "$STAGING_DIRECTORY/gitlab-proxy.rb" || die "cannot stage approved GitLab proxy"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/gitlab.heciai.net.bootstrap.conf" > "$STAGING_DIRECTORY/gitlab.conf" || die "cannot stage approved GitLab bootstrap site"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/frame.heciai.net.bootstrap.conf" > "$STAGING_DIRECTORY/frame.conf" || die "cannot stage approved FRAME bootstrap site"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/shared-ingress-default-reject.conf" > "$STAGING_DIRECTORY/default-reject.conf" || die "cannot stage approved default reject site"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/gitlab.heciai.net.conf" > "$STAGING_DIRECTORY/gitlab-final.conf" || die "cannot stage approved final GitLab site"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/frame.heciai.net.conf" > "$STAGING_DIRECTORY/frame-final.conf" || die "cannot stage approved final FRAME site"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/nginx/shared-tls.conf" > "$STAGING_DIRECTORY/shared-tls.conf" || die "cannot stage approved shared TLS policy"
  run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/scripts/certbot-deploy-hook.sh" > "$STAGING_DIRECTORY/certbot-deploy-hook.sh" || die "cannot stage approved Certbot deploy hook"
  for file in "${STAGED_FILES[@]}"; do
    chown root:root "$STAGING_DIRECTORY/$file" || die "cannot own staged $file"
    chmod 0600 "$STAGING_DIRECTORY/$file" || die "cannot protect staged $file"
  done
  printf '%s\n' "$SHARED_INGRESS_CANDIDATE_SHA" > "$STAGING_DIRECTORY/candidate-sha" || die "cannot record staged candidate"
  chown root:root "$STAGING_DIRECTORY/candidate-sha" || die "cannot own staged candidate"
  chmod 0600 "$STAGING_DIRECTORY/candidate-sha" || die "cannot protect staged candidate"
  : > "$STAGING_DIRECTORY/manifest" || die "cannot create staging manifest"
  for file in "${STAGED_FILES[@]}"; do
    digest="$(sha256sum "$STAGING_DIRECTORY/$file" | awk '{print $1}')" || die "cannot hash staged $file"
    printf '%s\t%s\n' "$file" "$digest" >> "$STAGING_DIRECTORY/manifest" || die "cannot record staged $file"
  done
  chown root:root "$STAGING_DIRECTORY/manifest" || die "cannot own staging manifest"
  chmod 0600 "$STAGING_DIRECTORY/manifest" || die "cannot protect staging manifest"
  openssl x509 -in "$STAGING_DIRECTORY/bootstrap-fullchain.pem" -noout -checkend 86400 || die "frozen GitLab certificate expires within 24 hours"
  openssl pkey -in "$STAGING_DIRECTORY/bootstrap-privkey.pem" -noout -check >/dev/null || die "frozen GitLab private key is invalid"
  certificate_hash="$(openssl x509 -in "$STAGING_DIRECTORY/bootstrap-fullchain.pem" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash frozen certificate public key"
  key_hash="$(openssl pkey -in "$STAGING_DIRECTORY/bootstrap-privkey.pem" -pubout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash frozen private-key public key"
  [[ -n "$certificate_hash" && "$certificate_hash" == "$key_hash" ]] || die "frozen GitLab certificate and private key do not match"
  validate_staging "$STAGING_DIRECTORY" || die "root-only staging validation failed"
  FROZEN_COMPOSE_FILE="$STAGING_DIRECTORY/base-compose.yml"
  gitlab_compose -f "$FROZEN_COMPOSE_FILE" -f "$STAGING_DIRECTORY/compose.override.yml" config --quiet || die "staged Compose override cannot be rendered"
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
  record_regular nginx_default_reject_site optional-regular "$DEFAULT_REJECT_SITE"
  record_regular nginx_shared_tls optional-regular "$SHARED_TLS_SNIPPET"
  record_regular certbot_deploy_hook optional-regular "$CERTBOT_DEPLOY_HOOK"
  record_link nginx_gitlab_link optional-link "$GITLAB_LINK"
  record_link nginx_frame_link optional-link "$FRAME_LINK"
  record_link nginx_default_reject_link optional-link "$DEFAULT_REJECT_LINK"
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
  ORIGINAL_COMPOSE_ARGS=(-f "$directory/staging/base-compose.yml")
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
  restore_regular "$d" nginx_gitlab_site "$GITLAB_SITE" && restore_regular "$d" nginx_frame_site "$FRAME_SITE" && restore_regular "$d" nginx_default_reject_site "$DEFAULT_REJECT_SITE" &&
  restore_regular "$d" nginx_shared_tls "$SHARED_TLS_SNIPPET" && restore_regular "$d" certbot_deploy_hook "$CERTBOT_DEPLOY_HOOK" &&
  restore_link "$d" nginx_gitlab_link "$GITLAB_LINK" && restore_link "$d" nginx_frame_link "$FRAME_LINK" && restore_link "$d" nginx_default_reject_link "$DEFAULT_REJECT_LINK" && restore_link "$d" nginx_default_link "$DEFAULT_LINK"
}

recover_original_ingress() {
  local d="$1" status=0
  validate_manifest "$d" || return 1
  validate_restore_destinations "$d" || return 1
  original_compose_args "$d"
  systemctl stop nginx || status=1
  restore_recorded_files "$d" || status=1
  nginx -t || status=1
  if [[ "$GITLAB_STOPPED" == true ]]; then gitlab_compose "${ORIGINAL_COMPOSE_ARGS[@]}" up -d --force-recreate gitlab || status=1; wait_for_gitlab || status=1; fi
  return "$status"
}

cleanup() {
  local code="$?" lock_status=0
  trap - EXIT
  if [[ "$ROLLBACK_ARMED" == true && -n "$BACKUP_DIRECTORY" ]]; then
    recover_original_ingress "$BACKUP_DIRECTORY" || printf 'automatic rollback incomplete; inspect %s\n' "$BACKUP_DIRECTORY" >&2
  fi
  if [[ -n "$PREFLIGHT_DIRECTORY" && -d "$PREFLIGHT_DIRECTORY" ]]; then
    rm -f -- "$PREFLIGHT_DIRECTORY/compose.override.yml" || code=1
    rmdir -- "$PREFLIGHT_DIRECTORY" || code=1
  fi
  if [[ "$LOCK_HELD" == true ]]; then rmdir -- "$LOCK_DIRECTORY" || lock_status=1; fi
  (( code != 0 )) || code="$lock_status"
  exit "$code"
}
trap cleanup EXIT

write_gitlab_rb() {
  local exact total temporary line state mode owner group source="$STAGING_DIRECTORY/gitlab.rb"
  read_active_include_counts "$source" exact total || return 1
  [[ "$total" == 1 && "$exact" == 1 ]] || return 1
  line="$(awk -F '\t' '$1=="gitlab_rb" {print; exit}' "$BACKUP_DIRECTORY/manifest")" || return 1
  IFS=$'\t' read -r _ _ state mode owner group _ <<< "$line" || return 1
  [[ "$state" == present && "$mode" =~ ^[0-7]{3,4}$ && "$owner" =~ ^[0-9]+$ && "$group" =~ ^[0-9]+$ ]] || return 1
  temporary="$(mktemp "$GITLAB_ROOT/config/.gitlab.rb.XXXXXX")" || return 1
  install -o "$owner" -g "$group" -m "$mode" "$source" "$temporary" || { rm -f -- "$temporary"; return 1; }
  cmp -s -- "$source" "$temporary" || { rm -f -- "$temporary"; return 1; }
  mv -- "$temporary" "$GITLAB_RB" || { rm -f -- "$temporary"; return 1; }
  cmp -s -- "$source" "$GITLAB_RB"
}

install_shared_ingress() {
  FROZEN_COMPOSE_FILE="$STAGING_DIRECTORY/base-compose.yml"
  validate_staging "$STAGING_DIRECTORY" || die "root-only staging changed before installation"
  ROLLBACK_ARMED=true
  write_gitlab_rb || die "cannot publish canonical gitlab.rb include"
  install -o root -g root -m 0600 "$STAGING_DIRECTORY/gitlab-proxy.rb" "$GITLAB_PROXY"
  install -o root -g root -m 0600 "$STAGING_DIRECTORY/compose.override.yml" "$COMPOSE_OVERRIDE"
  if [[ ! -e "$NGINX_ROOT/bootstrap-tls" ]]; then mkdir -- "$NGINX_ROOT/bootstrap-tls"; chown root:root "$NGINX_ROOT/bootstrap-tls"; chmod 0700 "$NGINX_ROOT/bootstrap-tls"; fi
  require_root_directory_mode "$NGINX_ROOT/bootstrap-tls" 700 || die "bootstrap TLS root is not trusted"
  if [[ ! -e "$BOOTSTRAP_TLS" ]]; then mkdir -- "$BOOTSTRAP_TLS"; chown root:root "$BOOTSTRAP_TLS"; chmod 0700 "$BOOTSTRAP_TLS"; fi
  require_root_directory_mode "$BOOTSTRAP_TLS" 700 || die "GitLab bootstrap TLS directory is not trusted"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/bootstrap-fullchain.pem" "$BOOTSTRAP_TLS/fullchain.pem"
  install -o root -g root -m 0600 "$STAGING_DIRECTORY/bootstrap-privkey.pem" "$BOOTSTRAP_TLS/privkey.pem"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/gitlab.conf" "$GITLAB_SITE"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/frame.conf" "$FRAME_SITE"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/default-reject.conf" "$DEFAULT_REJECT_SITE"
  cmp -s "$STAGING_DIRECTORY/compose.override.yml" "$COMPOSE_OVERRIDE" && cmp -s "$STAGING_DIRECTORY/gitlab-proxy.rb" "$GITLAB_PROXY" && cmp -s "$STAGING_DIRECTORY/bootstrap-fullchain.pem" "$BOOTSTRAP_TLS/fullchain.pem" && cmp -s "$STAGING_DIRECTORY/bootstrap-privkey.pem" "$BOOTSTRAP_TLS/privkey.pem" && cmp -s "$STAGING_DIRECTORY/gitlab.conf" "$GITLAB_SITE" && cmp -s "$STAGING_DIRECTORY/frame.conf" "$FRAME_SITE" && cmp -s "$STAGING_DIRECTORY/default-reject.conf" "$DEFAULT_REJECT_SITE" || die "installed bytes differ from root-only staging"
  rm -f -- "$DEFAULT_LINK" "$GITLAB_LINK" "$FRAME_LINK" "$DEFAULT_REJECT_LINK"
  ln -s -- "$DEFAULT_REJECT_SITE" "$DEFAULT_REJECT_LINK"; ln -s -- "$GITLAB_SITE" "$GITLAB_LINK"; ln -s -- "$FRAME_SITE" "$FRAME_LINK"
  gitlab_compose -f "$FROZEN_COMPOSE_FILE" -f "$COMPOSE_OVERRIDE" config --quiet || die "installed Compose override cannot be rendered"
  nginx -t || die "installed Nginx configuration is invalid"
  validate_manifest "$BACKUP_DIRECTORY" || die "backup changed before GitLab downtime"
  original_compose_args "$BACKUP_DIRECTORY" "$BACKUP_DIRECTORY/files/compose_override" || die "cannot select original Compose files"
  GITLAB_STOPPED=true
  gitlab_compose "${ORIGINAL_COMPOSE_ARGS[@]}" stop gitlab || die "cannot stop GitLab"
  gitlab_compose -f "$FROZEN_COMPOSE_FILE" -f "$COMPOSE_OVERRIDE" up -d --force-recreate gitlab || die "cannot recreate GitLab on 127.0.0.1:8181"
  systemctl start nginx || die "cannot start shared Nginx"
  wait_for_gitlab || die "GitLab health timeout"
  curl --fail --silent --show-error --location --max-time 10 --output /dev/null https://gitlab.heciai.net/users/sign_in || die "browser-facing GitLab check failed"
  printf 'shared ingress applied; rollback directory: %s\n' "$BACKUP_DIRECTORY"
  ROLLBACK_ARMED=false
}

resolve_trusted_lineage_file() {
  local source="$1" domain="$2" stem="$3" resolved_name="$4" generation_name="$5"
  local link_target resolved archive_directory basename generation
  [[ -f "$source" ]] || return 1
  link_target="$(readlink -- "$source")" || return 1
  [[ -n "$link_target" ]] || return 1
  resolved="$(realpath -e -- "$source")" || return 1
  archive_directory="$LETSENCRYPT_ROOT/archive/$domain"
  [[ "$(dirname "$resolved")" == "$archive_directory" ]] || return 1
  basename="${resolved##*/}"
  [[ "$basename" =~ ^${stem}([1-9][0-9]*)\.pem$ ]] || return 1
  generation="${BASH_REMATCH[1]}"
  [[ "$link_target" == "../../archive/$domain/$basename" ]] || return 1
  if [[ "$stem" == "privkey" ]]; then
    require_root_private_regular "$resolved" || return 1
  else
    require_root_nonwritable_regular "$resolved" || return 1
  fi
  printf -v "$resolved_name" '%s' "$resolved"
  printf -v "$generation_name" '%s' "$generation"
}

validate_renewal_metadata() {
  local domain="$1" renewal_file="$LETSENCRYPT_ROOT/renewal/$domain.conf"
  require_root_nonwritable_regular "$renewal_file" || return 1
  awk -F '=' \
    -v expected_archive="$LETSENCRYPT_ROOT/archive/$domain" \
    -v expected_certificate="$LETSENCRYPT_ROOT/live/$domain/cert.pem" \
    -v expected_private_key="$LETSENCRYPT_ROOT/live/$domain/privkey.pem" \
    -v expected_chain="$LETSENCRYPT_ROOT/live/$domain/chain.pem" \
    -v expected_fullchain="$LETSENCRYPT_ROOT/live/$domain/fullchain.pem" '
      function trim(value) {
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
        return value
      }
      /^[[:space:]]*\[/ {
        section = trim($0)
        if (section == "[renewalparams]") renewal_sections++
        next
      }
      {
        if (index($0, "=") == 0) next
        key = trim($1)
        value = substr($0, index($0, "=") + 1)
        value = trim(value)
        if (section == "") {
          if (key == "archive_dir") { archive = value; archive_count++ }
          else if (key == "cert") { certificate = value; certificate_count++ }
          else if (key == "privkey") { private_key = value; private_key_count++ }
          else if (key == "chain") { chain = value; chain_count++ }
          else if (key == "fullchain") { fullchain = value; fullchain_count++ }
        } else if (section == "[renewalparams]") {
          if (key == "authenticator") { authenticator = value; authenticator_count++ }
          else if (key == "webroot_path") { webroot = value; webroot_count++ }
          else if (key == "installer") { installer = value; installer_count++ }
        }
      }
      END {
        sub(/[[:space:]]*,[[:space:]]*$/, "", webroot)
        valid = archive_count == 1 && certificate_count == 1 && private_key_count == 1 && chain_count == 1 && fullchain_count == 1 && archive == expected_archive && certificate == expected_certificate && private_key == expected_private_key && chain == expected_chain && fullchain == expected_fullchain && renewal_sections == 1 && authenticator_count == 1 && authenticator == "webroot" && webroot_count == 1 && webroot == "/var/www/certbot" && installer_count <= 1 && (installer_count == 0 || installer == "None")
        exit !valid
      }
    ' "$renewal_file"
}

validate_certificate_lineage() {
  local domain="$1" live_directory archive_directory certificate chain fullchain private_key certificate_hash key_hash
  local certificate_generation chain_generation fullchain_generation private_key_generation
  live_directory="$LETSENCRYPT_ROOT/live/$domain"
  archive_directory="$LETSENCRYPT_ROOT/archive/$domain"
  require_canonical_directory "$LETSENCRYPT_ROOT/live" root || die "Certbot live lineage root is not trusted"
  require_canonical_directory "$live_directory" root || die "Certbot lineage is not trusted: $domain"
  require_canonical_directory "$LETSENCRYPT_ROOT/archive" root || die "Certbot archive root is not trusted"
  require_canonical_directory "$archive_directory" root || die "Certbot archive lineage is not trusted: $domain"
  require_canonical_directory "$LETSENCRYPT_ROOT/renewal" root || die "Certbot renewal root is not trusted"
  validate_renewal_metadata "$domain" || die "Certbot renewal metadata is not trusted: $domain"
  resolve_trusted_lineage_file "$live_directory/cert.pem" "$domain" cert certificate certificate_generation || die "Certbot certificate lineage is invalid: $domain"
  resolve_trusted_lineage_file "$live_directory/chain.pem" "$domain" chain chain chain_generation || die "Certbot certificate lineage is invalid: $domain"
  resolve_trusted_lineage_file "$live_directory/fullchain.pem" "$domain" fullchain fullchain fullchain_generation || die "Certbot certificate lineage is invalid: $domain"
  resolve_trusted_lineage_file "$live_directory/privkey.pem" "$domain" privkey private_key private_key_generation || die "Certbot private-key lineage is invalid: $domain"
  [[ "$certificate_generation" == "$chain_generation" && "$certificate_generation" == "$fullchain_generation" && "$certificate_generation" == "$private_key_generation" ]] ||
    die "Certbot certificate lineage is invalid: $domain"
  openssl x509 -in "$fullchain" -noout -checkend 86400 || die "Certbot certificate expires within 24 hours: $domain"
  openssl x509 -in "$fullchain" -noout -checkhost "$domain" >/dev/null || die "Certbot certificate does not cover $domain"
  openssl pkey -in "$private_key" -noout -check >/dev/null || die "Certbot private key is invalid: $domain"
  certificate_hash="$(openssl x509 -in "$fullchain" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash Certbot certificate public key: $domain"
  key_hash="$(openssl pkey -in "$private_key" -pubout | openssl pkey -pubin -outform DER | openssl dgst -sha256)" || die "cannot hash Certbot private-key public key: $domain"
  [[ -n "$certificate_hash" && "$certificate_hash" == "$key_hash" ]] || die "Certbot certificate and private key do not match: $domain"
}

validate_finalize_candidate() {
  local requested="${SHARED_INGRESS_CANDIDATE_SHA:-}" staged
  [[ "$requested" =~ ^[a-f0-9]{40}$ ]] || die "SHARED_INGRESS_CANDIDATE_SHA must be one approved full lowercase Git SHA"
  IFS= read -r staged < "$STAGING_DIRECTORY/candidate-sha" || die "cannot read the staged candidate"
  [[ "$requested" == "$staged" ]] || die "finalize candidate does not match the staged candidate"
}

validate_finalization_destinations() {
  local target
  validate_managed_destination_ancestry || return 1
  for target in "$GITLAB_SITE" "$FRAME_SITE" "$SHARED_TLS_SNIPPET" "$CERTBOT_DEPLOY_HOOK"; do
    if [[ -e "$target" || -L "$target" ]]; then
      require_root_nonwritable_regular "$target" || return 1
    fi
  done
}

perform_finalize() {
  validate_manifest "$BACKUP_DIRECTORY" || die "finalize backup or root-only staging changed"
  validate_finalize_candidate
  validate_finalization_destinations || die "finalize destination ancestry or existing file is not trusted"
  validate_certificate_lineage gitlab.heciai.net
  validate_certificate_lineage frame.heciai.net

  ROLLBACK_ARMED=true
  GITLAB_STOPPED=true
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/gitlab-final.conf" "$GITLAB_SITE" || die "cannot install final GitLab site"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/frame-final.conf" "$FRAME_SITE" || die "cannot install final FRAME site"
  install -o root -g root -m 0644 "$STAGING_DIRECTORY/shared-tls.conf" "$SHARED_TLS_SNIPPET" || die "cannot install shared TLS policy"
  install -o root -g root -m 0755 "$STAGING_DIRECTORY/certbot-deploy-hook.sh" "$CERTBOT_DEPLOY_HOOK" || die "cannot install Certbot deploy hook"
  cmp -s "$STAGING_DIRECTORY/gitlab-final.conf" "$GITLAB_SITE" &&
    cmp -s "$STAGING_DIRECTORY/frame-final.conf" "$FRAME_SITE" &&
    cmp -s "$STAGING_DIRECTORY/shared-tls.conf" "$SHARED_TLS_SNIPPET" &&
    cmp -s "$STAGING_DIRECTORY/certbot-deploy-hook.sh" "$CERTBOT_DEPLOY_HOOK" || die "final installed bytes differ from root-only staging"
  rm -f -- "$DEFAULT_REJECT_LINK" || die "cannot remove temporary default-reject site"
  nginx -t || die "final Nginx configuration is invalid"
  systemctl reload nginx || die "cannot reload final shared Nginx"
  certbot renew --dry-run --run-deploy-hooks || die "Certbot renewal dry run failed"
  printf 'shared ingress finalized from: %s\n' "$BACKUP_DIRECTORY"
  ROLLBACK_ARMED=false
}

validate_backup_argument() {
  local argument="$1" operation="$2" resolved
  [[ "$argument" == /* || "$argument" =~ ^[A-Za-z]:/ ]] || die "$operation requires an absolute backup directory"
  [[ "$argument" != */ && "$argument" != *'/../'* && "$argument" != *'/./'* ]] || die "$operation requires an exact canonical backup directory"
  [[ -d "$argument" && ! -L "$argument" ]] || die "$operation backup is not a real directory"
  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "$operation requires the exact canonical backup directory"
  validate_manifest "$resolved" || die "$operation backup identity, manifest, or payload is invalid"
  BACKUP_DIRECTORY="$resolved"
  STAGING_DIRECTORY="$BACKUP_DIRECTORY/staging"
  FROZEN_COMPOSE_FILE="$STAGING_DIRECTORY/base-compose.yml"
}

perform_rollback() {
  validate_manifest "$BACKUP_DIRECTORY" || die "rollback backup changed before downtime"
  validate_restore_destinations "$BACKUP_DIRECTORY" || die "rollback destination ancestry is not trusted"
  original_compose_args "$BACKUP_DIRECTORY"
  systemctl stop nginx || die "cannot stop Nginx before rollback"
  restore_recorded_files "$BACKUP_DIRECTORY" || die "cannot restore recorded files"
  nginx -t || die "restored Nginx configuration is invalid"
  gitlab_compose "${ORIGINAL_COMPOSE_ARGS[@]}" up -d --force-recreate gitlab || die "cannot recreate GitLab with original Compose files"
  wait_for_gitlab || die "GitLab health timeout after rollback"
  printf 'shared ingress rolled back from: %s\n' "$BACKUP_DIRECTORY"
}

parse_arguments() {
  if [[ "$#" == 1 && "$1" == --preflight ]]; then MODE=preflight; BACKUP_ARGUMENT=""
  elif [[ "$#" == 2 && "$1" == --apply && "$2" == --confirm-gitlab-downtime ]]; then MODE=apply; BACKUP_ARGUMENT=""
  elif [[ "$#" == 2 && "$1" == --rollback && -n "$2" ]]; then MODE=rollback; BACKUP_ARGUMENT="$2"
  elif [[ "$#" == 2 && "$1" == --finalize && -n "$2" ]]; then MODE=finalize; BACKUP_ARGUMENT="$2"
  else die "usage: switch-shared-ingress.sh --preflight | --apply --confirm-gitlab-downtime | --rollback <exact-backup-directory> | --finalize <exact-backup-directory>"; fi
}

main() {
  parse_arguments "$@"
  [[ "$(id -u)" == 0 ]] || die "switch-shared-ingress.sh must run as root"
  mkdir -- "$LOCK_DIRECTORY" || die "another shared-ingress operation is active"
  LOCK_HELD=true; chmod 0700 "$LOCK_DIRECTORY"; chown root:root "$LOCK_DIRECTORY"
  if [[ "$MODE" == preflight ]]; then run_preflight; printf '%s\n' "shared ingress preflight passed"
  elif [[ "$MODE" == apply ]]; then run_preflight; create_backup; validate_restore_destinations "$BACKUP_DIRECTORY" || die "managed destination ancestry changed before apply"; install_shared_ingress
  elif [[ "$MODE" == rollback ]]; then ensure_backup_root; validate_backup_argument "$BACKUP_ARGUMENT" rollback; perform_rollback
  else ensure_backup_root; validate_backup_argument "$BACKUP_ARGUMENT" finalize; perform_finalize; fi
}
main "$@"
