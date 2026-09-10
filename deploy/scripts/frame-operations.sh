#!/usr/bin/env bash
set -Eeuo pipefail

umask 022

FRAME_OPERATIONS_TRAMPOLINE_VERSION=3

REPO_DIR="/srv/frame/app"
OPERATIONS_ROOT="/usr/local/lib/frame-operations"
CURRENT_LINK="$OPERATIONS_ROOT/current"
LAUNCHER_PATH="/usr/local/sbin/frame-operations"
SYSTEMD_DIRECTORY="/etc/systemd/system"
LOGROTATE_PATH="/etc/logrotate.d/frame-nginx"
NGINX_SNIPPETS_DIRECTORY="/etc/nginx/snippets"
CERTBOT_DEPLOY_DIRECTORY="/etc/letsencrypt/renewal-hooks/deploy"
LOCK_DIRECTORY="/run/lock/frame-operations-install.lock.d"
MIHOMO_AUTHORIZATION_ROOT="$OPERATIONS_ROOT/authorizations/mihomo-stage-a"
MIHOMO_STAGE_B_AUTHORIZATION_ROOT="$OPERATIONS_ROOT/authorizations/mihomo-stage-b"
MIHOMO_STAGE_B_UPDATE_AUTHORIZATION_ROOT="$OPERATIONS_ROOT/authorizations/mihomo-stage-b-update"

ASSETS=(
  "deploy/docker-compose.production.yml"
  "deploy/gitlab/compose.override.yml"
  "deploy/gitlab/gitlab-proxy.rb"
  "deploy/logrotate/frame-nginx"
  "deploy/nginx/frame.heciai.net.bootstrap.conf"
  "deploy/nginx/frame.heciai.net.conf"
  "deploy/nginx/gitlab.heciai.net.bootstrap.conf"
  "deploy/nginx/gitlab.heciai.net.conf"
  "deploy/nginx/shared-tls.conf"
  "deploy/nginx/shared-ingress-default-reject.conf"
  "deploy/scripts/backup-postgres.sh"
  "deploy/scripts/bootstrap-ubuntu.sh"
  "deploy/scripts/certbot-deploy-hook.sh"
  "deploy/scripts/check-frame.sh"
  "deploy/scripts/frame-operations.sh"
  "deploy/scripts/frame-mihomo-refresh.sh"
  "deploy/scripts/frame-mihomo-rollback.sh"
  "deploy/scripts/mihomo-stage-a.sh"
  "deploy/scripts/mihomo-fixed-socks5.sh"
  "deploy/scripts/mihomo-stage-b.sh"
  "deploy/scripts/mihomo-stage-b-update.sh"
  "deploy/scripts/mihomo-subscription-rotate.sh"
  "deploy/scripts/release.sh"
  "deploy/scripts/restore-postgres.sh"
  "deploy/scripts/switch-shared-ingress.sh"
  "deploy/systemd/frame-backup.service"
  "deploy/systemd/frame-backup.timer"
  "deploy/systemd/frame-health.service"
  "deploy/systemd/frame-health.timer"
  "deploy/mihomo/config.stage-a.yaml"
  "deploy/mihomo/config.stage-b.yaml"
  "deploy/systemd/mihomo.service"
  "deploy/systemd/frame-mihomo-refresh.service"
  "deploy/systemd/frame-mihomo-refresh.timer"
  "deploy/systemd/frame-mihomo-rollback.service"
  "deploy/systemd/frame-mihomo-rollback.timer"
  "deploy/systemd/resolved-frame-mihomo.conf"
)

STAGING_DIRECTORY=""
CURRENT_TEMPORARY=""
CANDIDATE_INSTALLER=""
IDENTITY_TEMPORARY=""
MIHOMO_AUTHORIZED_SHA_TEMPORARY=""
MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY=""
LOCK_HELD=false

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

is_full_sha() {
  [[ "$1" =~ ^[a-f0-9]{40}$ ]]
}

mode_for_asset() {
  case "$1" in
    deploy/scripts/*.sh) printf '0755\n' ;;
    *) printf '0644\n' ;;
  esac
}

run_trusted_git() {
  sudo -u frame-deploy -- git -c safe.directory="$REPO_DIR" --no-replace-objects -C "$REPO_DIR" "$@"
}

cleanup() {
  local exit_code="$?"
  trap - EXIT
  if [[ -n "$STAGING_DIRECTORY" && -d "$STAGING_DIRECTORY" ]]; then
    rm -rf -- "$STAGING_DIRECTORY" || exit_code=1
  fi
  if [[ -n "$CURRENT_TEMPORARY" && ( -e "$CURRENT_TEMPORARY" || -L "$CURRENT_TEMPORARY" ) ]]; then
    rm -f -- "$CURRENT_TEMPORARY" || exit_code=1
  fi
  if [[ -n "$CANDIDATE_INSTALLER" && -e "$CANDIDATE_INSTALLER" ]]; then
    rm -f -- "$CANDIDATE_INSTALLER" || exit_code=1
  fi
  if [[ -n "$IDENTITY_TEMPORARY" && -e "$IDENTITY_TEMPORARY" ]]; then
    rm -f -- "$IDENTITY_TEMPORARY" || exit_code=1
  fi
  if [[ -n "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" && -e "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" ]]; then
    rm -f -- "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || exit_code=1
  fi
  if [[ -n "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" && -e "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" ]]; then
    rm -f -- "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || exit_code=1
  fi
  if [[ "$LOCK_HELD" == true ]]; then
    rmdir -- "$LOCK_DIRECTORY" || exit_code=1
  fi
  exit "$exit_code"
}
trap cleanup EXIT

require_root_regular_mode() {
  local file="$1" expected_mode="$2"
  [[ -f "$file" && ! -L "$file" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$file")" == "0:0:$expected_mode" ]]
}

require_root_directory_mode() {
  local directory="$1" expected_mode="$2"
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  [[ "$(realpath -e -- "$directory")" == "$directory" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$directory")" == "0:0:$expected_mode" ]]
}

require_root_nonwritable_regular() {
  local file="$1" metadata mode
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  (( (8#$mode & 0022) == 0 ))
}

require_checkout_candidate() {
  local candidate="$1" head dirty
  is_full_sha "$candidate" || return 1
  head="$(run_trusted_git rev-parse --verify 'HEAD^{commit}')" || return 1
  [[ "$head" == "$candidate" ]] || return 1
  dirty="$(run_trusted_git --no-optional-locks status --porcelain --untracked-files=normal)" || return 1
  [[ -z "$dirty" ]]
}

validate_snapshot_envelope() {
  local directory="$1" candidate="$2" marker line path
  require_root_directory_mode "$directory" 755 || return 1
  require_root_regular_mode "$directory/candidate-sha" 444 || return 1
  require_root_regular_mode "$directory/manifest.sha256" 444 || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  IFS= read -r marker < "$directory/candidate-sha" || return 1
  [[ "$marker" == "$candidate" ]] || return 1
  while IFS= read -r line; do
    [[ "$line" =~ ^[a-f0-9]{64}[[:space:]][[:space:]](.+)$ ]] || return 1
    path="${BASH_REMATCH[1]}"
    [[ "$path" != /* && "$path" != ../* && "$path" != *'/../'* && "$path" != *'/./'* && "$path" != */ ]] || return 1
    require_root_nonwritable_regular "$directory/$path" || return 1
  done < "$directory/manifest.sha256"
  require_root_regular_mode "$directory/deploy/scripts/frame-operations.sh" 755 || return 1
  (cd "$directory" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
}

validate_snapshot() {
  local directory="$1" candidate="$2" asset mode marker
  validate_snapshot_envelope "$directory" "$candidate" || return 1
  for asset in "${ASSETS[@]}"; do
    mode="$(mode_for_asset "$asset")" || return 1
    require_root_regular_mode "$directory/$asset" "${mode#0}" || return 1
  done
}

atomic_install() {
  local source="$1" target="$2" mode="$3" parent_mode="${4:-0755}" temporary
  install -d -o root -g root -m "$parent_mode" "$(dirname "$target")" || return 1
  temporary="$(mktemp "$(dirname "$target")/.frame-operations.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" || {
    rm -f -- "$temporary"
    return 1
  }
  cmp -s -- "$source" "$temporary" || {
    rm -f -- "$temporary"
    return 1
  }
  mv -f -- "$temporary" "$target"
}

ensure_root_directory_mode() {
  local directory="$1" mode="$2"
  if [[ -e "$directory" || -L "$directory" ]]; then
    require_root_directory_mode "$directory" "$mode"
    return
  fi
  install -d -o root -g root -m "$mode" "$directory" && require_root_directory_mode "$directory" "$mode"
}

authorize_mihomo_stage_a() {
  local candidate manifest_digest
  candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
  is_full_sha "$candidate" || die "Mihomo Stage A snapshot name is invalid"
  validate_snapshot "$OPERATIONS_SNAPSHOT_ROOT" "$candidate" || die "Mihomo Stage A snapshot validation failed"
  ensure_root_directory_mode "$OPERATIONS_ROOT/authorizations" 755 || die "cannot protect Mihomo authorization ancestry"
  ensure_root_directory_mode "$MIHOMO_AUTHORIZATION_ROOT" 700 || die "cannot protect Mihomo authorization envelope"
  manifest_digest="$(sha256sum "$OPERATIONS_SNAPSHOT_ROOT/manifest.sha256" | awk '{print $1}')" || die "cannot hash Mihomo operations manifest"
  [[ "$manifest_digest" =~ ^[a-f0-9]{64}$ ]] || die "Mihomo operations manifest digest is invalid"

  MIHOMO_AUTHORIZED_SHA_TEMPORARY="$(mktemp "$OPERATIONS_ROOT/.mihomo-authorized-sha.$candidate.XXXXXX")" || die "cannot stage Mihomo authorized SHA"
  printf '%s\n' "$candidate" > "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || die "cannot record Mihomo authorized SHA"
  chown root:root "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || die "cannot own Mihomo authorized SHA"
  chmod 0444 "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || die "cannot protect Mihomo authorized SHA"

  MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY="$(mktemp "$OPERATIONS_ROOT/.mihomo-authorized-manifest.$candidate.XXXXXX")" || die "cannot stage Mihomo authorized manifest"
  printf '%s  %s/manifest.sha256\n' "$manifest_digest" "$candidate" > "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot record Mihomo authorized manifest"
  chown root:root "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot own Mihomo authorized manifest"
  chmod 0444 "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot protect Mihomo authorized manifest"

  atomic_install "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" "$MIHOMO_AUTHORIZATION_ROOT/snapshot-sha" 0444 0700 || die "cannot publish Mihomo authorized SHA"
  atomic_install "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" "$MIHOMO_AUTHORIZATION_ROOT/manifest.sha256" 0444 0700 || die "cannot publish Mihomo authorized manifest"
  rm -f -- "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot remove Mihomo authorization staging"
  MIHOMO_AUTHORIZED_SHA_TEMPORARY=""
  MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY=""
}

authorize_mihomo_stage_b() {
  authorize_mihomo_stage_a
  ensure_root_directory_mode "$MIHOMO_STAGE_B_AUTHORIZATION_ROOT" 700 || die "cannot protect Mihomo Stage B authorization envelope"
  atomic_install "$MIHOMO_AUTHORIZATION_ROOT/snapshot-sha" "$MIHOMO_STAGE_B_AUTHORIZATION_ROOT/snapshot-sha" 0444 0700 || die "cannot publish Mihomo Stage B authorized SHA"
  atomic_install "$MIHOMO_AUTHORIZATION_ROOT/manifest.sha256" "$MIHOMO_STAGE_B_AUTHORIZATION_ROOT/manifest.sha256" 0444 0700 || die "cannot publish Mihomo Stage B authorized manifest"
}

authorize_mihomo_stage_b_update() {
  local candidate manifest_digest
  candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
  is_full_sha "$candidate" || die "Mihomo Stage B update snapshot name is invalid"
  validate_snapshot "$OPERATIONS_SNAPSHOT_ROOT" "$candidate" || die "Mihomo Stage B update snapshot validation failed"
  ensure_root_directory_mode "$OPERATIONS_ROOT/authorizations" 755 || die "cannot protect Mihomo authorization ancestry"
  ensure_root_directory_mode "$MIHOMO_STAGE_B_UPDATE_AUTHORIZATION_ROOT" 700 || die "cannot protect Mihomo Stage B update authorization envelope"
  manifest_digest="$(sha256sum "$OPERATIONS_SNAPSHOT_ROOT/manifest.sha256" | awk '{print $1}')" || die "cannot hash Mihomo Stage B update manifest"
  [[ "$manifest_digest" =~ ^[a-f0-9]{64}$ ]] || die "Mihomo Stage B update manifest digest is invalid"

  MIHOMO_AUTHORIZED_SHA_TEMPORARY="$(mktemp "$OPERATIONS_ROOT/.mihomo-stage-b-update-sha.$candidate.XXXXXX")" || die "cannot stage Mihomo Stage B update SHA"
  printf '%s\n' "$candidate" > "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || die "cannot record Mihomo Stage B update SHA"
  chown root:root "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" && chmod 0444 "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" || die "cannot protect Mihomo Stage B update SHA"
  MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY="$(mktemp "$OPERATIONS_ROOT/.mihomo-stage-b-update-manifest.$candidate.XXXXXX")" || die "cannot stage Mihomo Stage B update manifest"
  printf '%s  %s/manifest.sha256\n' "$manifest_digest" "$candidate" > "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot record Mihomo Stage B update manifest"
  chown root:root "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" && chmod 0444 "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot protect Mihomo Stage B update manifest"
  atomic_install "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" "$MIHOMO_STAGE_B_UPDATE_AUTHORIZATION_ROOT/snapshot-sha" 0444 0700 || die "cannot publish Mihomo Stage B update SHA"
  atomic_install "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" "$MIHOMO_STAGE_B_UPDATE_AUTHORIZATION_ROOT/manifest.sha256" 0444 0700 || die "cannot publish Mihomo Stage B update manifest"
  rm -f -- "$MIHOMO_AUTHORIZED_SHA_TEMPORARY" "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY" || die "cannot remove Mihomo Stage B update authorization staging"
  MIHOMO_AUTHORIZED_SHA_TEMPORARY=""
  MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY=""
}

install_snapshot() {
  local candidate="$1" resolved asset target mode digest release_directory current_temporary
  is_full_sha "$candidate" || die "install requires one approved full lowercase 40-character Git SHA"
  [[ -d "$REPO_DIR/.git" ]] || die "$REPO_DIR must be the existing private Git checkout"
  resolved="$(run_trusted_git rev-parse --verify "$candidate^{commit}")" || die "approved operations candidate is not a local commit"
  [[ "$resolved" == "$candidate" ]] || die "approved operations candidate did not resolve exactly"

  mkdir -- "$LOCK_DIRECTORY" || die "another root-operations install is active"
  LOCK_HELD=true
  chown root:root "$LOCK_DIRECTORY" || die "cannot protect the operations install lock"
  chmod 0700 "$LOCK_DIRECTORY" || die "cannot protect the operations install lock"

  install -d -o root -g root -m 0755 "$OPERATIONS_ROOT" "$OPERATIONS_ROOT/releases" || die "cannot create the root operations store"
  STAGING_DIRECTORY="$(mktemp -d "$OPERATIONS_ROOT/.staging.$candidate.XXXXXX")" || die "cannot create root operations staging"
  chown root:root "$STAGING_DIRECTORY" || die "cannot own root operations staging"
  chmod 0755 "$STAGING_DIRECTORY" || die "cannot protect root operations staging"
  : > "$STAGING_DIRECTORY/manifest.sha256" || die "cannot create the operations manifest"

  for asset in "${ASSETS[@]}"; do
    target="$STAGING_DIRECTORY/$asset"
    install -d -o root -g root -m 0755 "$(dirname "$target")" || die "cannot create staging ancestry for $asset"
    if ! run_trusted_git cat-file blob "$candidate:$asset" > "$target"; then
      die "approved operations candidate is missing $asset"
    fi
    mode="$(mode_for_asset "$asset")" || die "cannot select mode for $asset"
    chown root:root "$target" || die "cannot own staged $asset"
    chmod "$mode" "$target" || die "cannot protect staged $asset"
    if [[ "$asset" == deploy/scripts/*.sh ]]; then
      /usr/bin/bash -n "$target" || die "staged shell syntax is invalid: $asset"
    fi
    digest="$(sha256sum "$target" | awk '{print $1}')" || die "cannot hash staged $asset"
    printf '%s  %s\n' "$digest" "$asset" >> "$STAGING_DIRECTORY/manifest.sha256" || die "cannot record staged $asset"
  done

  printf '%s\n' "$candidate" > "$STAGING_DIRECTORY/candidate-sha" || die "cannot record operations candidate"
  chown root:root "$STAGING_DIRECTORY/manifest.sha256" "$STAGING_DIRECTORY/candidate-sha" || die "cannot own operations metadata"
  chmod 0444 "$STAGING_DIRECTORY/manifest.sha256" "$STAGING_DIRECTORY/candidate-sha" || die "cannot protect operations metadata"
  validate_snapshot "$STAGING_DIRECTORY" "$candidate" || die "root operations staging validation failed"

  release_directory="$OPERATIONS_ROOT/releases/$candidate"
  if [[ -e "$release_directory" || -L "$release_directory" ]]; then
    validate_snapshot "$release_directory" "$candidate" || die "existing operations snapshot is untrusted"
    rm -rf -- "$STAGING_DIRECTORY" || die "cannot discard duplicate operations staging"
    STAGING_DIRECTORY=""
  else
    mv -- "$STAGING_DIRECTORY" "$release_directory" || die "cannot publish the operations snapshot"
    STAGING_DIRECTORY=""
  fi

  for asset in frame-backup.service frame-backup.timer frame-health.service frame-health.timer; do
    atomic_install "$release_directory/deploy/systemd/$asset" "$SYSTEMD_DIRECTORY/$asset" 0644 || die "cannot install $asset"
  done
  atomic_install "$release_directory/deploy/logrotate/frame-nginx" "$LOGROTATE_PATH" 0644 || die "cannot install Frame logrotate policy"
  atomic_install "$release_directory/deploy/nginx/shared-tls.conf" "$NGINX_SNIPPETS_DIRECTORY/frame-shared-tls.conf" 0644 || die "cannot install the reviewed shared TLS policy"
  install -d -o root -g root -m 0755 "$CERTBOT_DEPLOY_DIRECTORY" || die "cannot create Certbot deploy-hook ancestry"
  systemctl daemon-reload || die "cannot reload systemd units"
  atomic_install "$release_directory/deploy/scripts/frame-operations.sh" "$LAUNCHER_PATH" 0755 || die "cannot publish the root operations launcher"
  require_root_regular_mode "$LAUNCHER_PATH" 755 || die "published root operations launcher is unsafe"
  cmp -s -- "$release_directory/deploy/scripts/frame-operations.sh" "$LAUNCHER_PATH" || die "published root operations launcher bytes differ"

  current_temporary="$OPERATIONS_ROOT/.current.$$.tmp"
  CURRENT_TEMPORARY="$current_temporary"
  ln -s "releases/$candidate" "$current_temporary" || die "cannot create the current operations pointer"
  mv -T -- "$current_temporary" "$CURRENT_LINK" || die "cannot publish the current operations pointer"
  CURRENT_TEMPORARY=""
  printf 'root operations installed: %s\n' "$candidate"
}

stage_candidate_installer() {
  local candidate="$1"
  require_checkout_candidate "$candidate" || die "approved operations candidate must equal the exact clean local HEAD"
  install -d -o root -g root -m 0755 "$OPERATIONS_ROOT" || die "cannot create the root operations store"
  CANDIDATE_INSTALLER="$(mktemp "$OPERATIONS_ROOT/.candidate-installer.$candidate.XXXXXX")" || die "cannot stage the candidate installer"
  if ! run_trusted_git cat-file blob "$candidate:deploy/scripts/frame-operations.sh" > "$CANDIDATE_INSTALLER"; then
    die "approved operations candidate is missing its installer"
  fi
  chown root:root "$CANDIDATE_INSTALLER" || die "cannot own the candidate installer"
  chmod 0700 "$CANDIDATE_INSTALLER" || die "cannot protect the candidate installer"
  /usr/bin/bash -n "$CANDIDATE_INSTALLER" || die "candidate installer syntax is invalid"
  /usr/bin/bash "$CANDIDATE_INSTALLER" --install-candidate "$candidate"
  rm -f -- "$CANDIDATE_INSTALLER" || die "cannot remove the candidate installer"
  CANDIDATE_INSTALLER=""
}

verify_candidate_installer_identity() {
  local candidate="$1"
  IDENTITY_TEMPORARY="$(mktemp "$OPERATIONS_ROOT/.candidate-identity.$candidate.XXXXXX")" || return 1
  run_trusted_git cat-file blob "$candidate:deploy/scripts/frame-operations.sh" > "$IDENTITY_TEMPORARY" || return 1
  cmp -s -- "$IDENTITY_TEMPORARY" "${BASH_SOURCE[0]}" || return 1
  rm -f -- "$IDENTITY_TEMPORARY" || return 1
  IDENTITY_TEMPORARY=""
}

resolve_current_snapshot() {
  local resolved candidate
  [[ -L "$CURRENT_LINK" ]] || die "current root operations pointer is missing or not a symlink"
  resolved="$(realpath -e -- "$CURRENT_LINK")" || die "cannot resolve the current root operations snapshot"
  [[ "$resolved" == "$OPERATIONS_ROOT/releases/"* ]] || die "current root operations pointer escapes the release store"
  candidate="${resolved##*/}"
  is_full_sha "$candidate" || die "current root operations snapshot name is invalid"
  validate_snapshot_envelope "$resolved" "$candidate" || die "current root operations snapshot is untrusted"
  printf '%s\n' "$resolved"
}

dispatch() {
  local verb="$1"
  shift
  local script
  case "$verb" in
    bootstrap)
      [[ "$#" -eq 1 ]] || die "bootstrap requires one approved full lowercase 40-character Git SHA"
      require_checkout_candidate "$1" || die "bootstrap candidate must equal the exact clean local HEAD"
      export FRAME_OPERATIONS_CANDIDATE_SHA="$1"
      script="deploy/scripts/bootstrap-ubuntu.sh"
      shift
      ;;
    release) script="deploy/scripts/release.sh" ;;
    backup) script="deploy/scripts/backup-postgres.sh" ;;
    restore) script="deploy/scripts/restore-postgres.sh" ;;
    check) script="deploy/scripts/check-frame.sh" ;;
    switch) script="deploy/scripts/switch-shared-ingress.sh" ;;
    mihomo-stage-a)
      [[ "$#" -eq 0 || ( "$#" -eq 2 && "$1" == --asset ) ]] || die "mihomo-stage-a accepts only an optional --asset path"
      local candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
      authorize_mihomo_stage_a
      exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-a.sh" --snapshot-sha "$candidate" "$@"
      ;;
    mihomo-stage-b)
      [[ "$#" -eq 0 ]] || die "mihomo-stage-b accepts no arguments"
      local candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
      authorize_mihomo_stage_b
      exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-b.sh" --snapshot-sha "$candidate"
      ;;
    mihomo-stage-b-update)
      [[ "$#" -eq 0 ]] || die "mihomo-stage-b-update accepts no arguments"
      local candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
      authorize_mihomo_stage_b_update
      exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-b-update.sh" --snapshot-sha "$candidate"
      ;;
    mihomo-subscription-rotate)
      [[ "$#" -eq 0 ]] || die "mihomo-subscription-rotate accepts no arguments"
      local candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
      exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-subscription-rotate.sh" --snapshot-sha "$candidate"
      ;;
    mihomo-fixed-socks5)
      [[ "$#" -eq 0 ]] || die "mihomo-fixed-socks5 accepts no arguments"
      local candidate="${OPERATIONS_SNAPSHOT_ROOT##*/}"
      authorize_mihomo_stage_a
      exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-fixed-socks5.sh" --snapshot-sha "$candidate"
      ;;
    *) die "unknown root operations command: $verb" ;;
  esac
  exec /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/$script" "$@"
}

dispatch_current() {
  local snapshot
  snapshot="$(resolve_current_snapshot)"
  exec /usr/bin/bash "$snapshot/deploy/scripts/frame-operations.sh" "$@"
}

running_from_published_snapshot() {
  [[ "${BASH_SOURCE[0]}" == "$OPERATIONS_ROOT/releases/"*/deploy/scripts/frame-operations.sh ]]
}

dispatch_from_published_snapshot() {
  OPERATIONS_SNAPSHOT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
  dispatch "$@"
}

main() {
  [[ "$(id -u)" == 0 ]] || die "frame-operations must run as root"
  [[ "$#" -ge 1 ]] || die "usage: frame-operations install <full-sha> | bootstrap <full-sha> | release|backup|restore|check|switch|mihomo-stage-a|mihomo-stage-b|mihomo-stage-b-update|mihomo-subscription-rotate [arguments]"
  case "$1" in
    install)
      [[ "$#" -eq 2 ]] || die "install requires one approved full lowercase 40-character Git SHA"
      stage_candidate_installer "$2"
      ;;
    --install-candidate)
      [[ "$#" -eq 2 ]] || die "candidate installation requires one approved full lowercase 40-character Git SHA"
      require_checkout_candidate "$2" || die "candidate installer SHA must equal the exact clean local HEAD"
      verify_candidate_installer_identity "$2" || die "candidate installer bytes do not match the approved Git object"
      install_snapshot "$2"
      ;;
    --dispatch)
      [[ "$#" -ge 2 ]] || die "candidate dispatch requires an operation"
      shift
      OPERATIONS_SNAPSHOT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
      [[ "$OPERATIONS_SNAPSHOT_ROOT" == "$OPERATIONS_ROOT/releases/"* ]] || die "candidate dispatch must run from a published operations snapshot"
      dispatch "$@"
      ;;
    bootstrap)
      [[ "$#" -eq 2 ]] || die "bootstrap requires one approved full lowercase 40-character Git SHA"
      if running_from_published_snapshot; then
        dispatch_from_published_snapshot "$@"
      else
        require_checkout_candidate "$2" || die "bootstrap candidate must equal the exact clean local HEAD"
        dispatch_current "$@"
      fi
      ;;
    release|backup|restore|check|switch|mihomo-stage-a|mihomo-stage-b|mihomo-stage-b-update|mihomo-subscription-rotate|mihomo-fixed-socks5)
      if running_from_published_snapshot; then dispatch_from_published_snapshot "$@"; else dispatch_current "$@"; fi
      ;;
    *)
      if running_from_published_snapshot; then
        dispatch_from_published_snapshot "$@"
      else
        [[ "$1" =~ ^[a-z][a-z0-9-]*$ ]] || die "unknown root operations command: $1"
        dispatch_current "$@"
      fi
      ;;
  esac
}

main "$@"
