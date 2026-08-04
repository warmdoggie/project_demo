#!/usr/bin/env bash
set -Eeuo pipefail

umask 022

REPO_DIR="/srv/frame/app"
OPERATIONS_ROOT="/usr/local/lib/frame-operations"
CURRENT_LINK="$OPERATIONS_ROOT/current"
LAUNCHER_PATH="/usr/local/sbin/frame-operations"
SYSTEMD_DIRECTORY="/etc/systemd/system"
LOGROTATE_PATH="/etc/logrotate.d/frame-nginx"
NGINX_SNIPPETS_DIRECTORY="/etc/nginx/snippets"
CERTBOT_DEPLOY_DIRECTORY="/etc/letsencrypt/renewal-hooks/deploy"
LOCK_DIRECTORY="/run/lock/frame-operations-install.lock.d"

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
  "deploy/scripts/release.sh"
  "deploy/scripts/restore-postgres.sh"
  "deploy/scripts/switch-shared-ingress.sh"
  "deploy/systemd/frame-backup.service"
  "deploy/systemd/frame-backup.timer"
  "deploy/systemd/frame-health.service"
  "deploy/systemd/frame-health.timer"
)

STAGING_DIRECTORY=""
CURRENT_TEMPORARY=""
LAUNCHER_TEMPORARY=""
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
  sudo -u frame-deploy -- git --no-replace-objects -C "$REPO_DIR" "$@"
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
  if [[ -n "$LAUNCHER_TEMPORARY" && -e "$LAUNCHER_TEMPORARY" ]]; then
    rm -f -- "$LAUNCHER_TEMPORARY" || exit_code=1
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

validate_snapshot() {
  local directory="$1" candidate="$2" asset mode marker
  require_root_directory_mode "$directory" 755 || return 1
  require_root_regular_mode "$directory/candidate-sha" 444 || return 1
  IFS= read -r marker < "$directory/candidate-sha" || return 1
  [[ "$marker" == "$candidate" ]] || return 1
  require_root_regular_mode "$directory/manifest.sha256" 444 || return 1
  for asset in "${ASSETS[@]}"; do
    mode="$(mode_for_asset "$asset")" || return 1
    require_root_regular_mode "$directory/$asset" "${mode#0}" || return 1
  done
  (cd "$directory" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
}

atomic_install() {
  local source="$1" target="$2" mode="$3" temporary
  install -d -o root -g root -m 0755 "$(dirname "$target")" || return 1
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

install_snapshot() {
  local candidate="$1" resolved asset target mode digest release_directory current_temporary launcher_temporary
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

  current_temporary="$OPERATIONS_ROOT/.current.$$.tmp"
  CURRENT_TEMPORARY="$current_temporary"
  ln -s "releases/$candidate" "$current_temporary" || die "cannot create the current operations pointer"
  mv -T -- "$current_temporary" "$CURRENT_LINK" || die "cannot publish the current operations pointer"
  CURRENT_TEMPORARY=""

  install -d -o root -g root -m 0755 "$(dirname "$LAUNCHER_PATH")" || die "cannot create the root launcher directory"
  launcher_temporary="$(mktemp "$(dirname "$LAUNCHER_PATH")/.frame-operations.XXXXXX")" || die "cannot stage the root launcher"
  LAUNCHER_TEMPORARY="$launcher_temporary"
  install -o root -g root -m 0755 "$release_directory/deploy/scripts/frame-operations.sh" "$launcher_temporary" || die "cannot stage the root launcher"
  cmp -s -- "$release_directory/deploy/scripts/frame-operations.sh" "$launcher_temporary" || die "staged root launcher bytes differ"
  mv -f -- "$launcher_temporary" "$LAUNCHER_PATH" || die "cannot publish the root launcher"
  LAUNCHER_TEMPORARY=""
  printf 'root operations installed: %s\n' "$candidate"
}

resolve_current_snapshot() {
  local resolved candidate
  [[ -L "$CURRENT_LINK" ]] || die "current root operations pointer is missing or not a symlink"
  resolved="$(realpath -e -- "$CURRENT_LINK")" || die "cannot resolve the current root operations snapshot"
  [[ "$resolved" == "$OPERATIONS_ROOT/releases/"* ]] || die "current root operations pointer escapes the release store"
  candidate="${resolved##*/}"
  is_full_sha "$candidate" || die "current root operations snapshot name is invalid"
  validate_snapshot "$resolved" "$candidate" || die "current root operations snapshot is untrusted"
  printf '%s\n' "$resolved"
}

dispatch() {
  local verb="$1"
  shift
  local snapshot script
  snapshot="$(resolve_current_snapshot)"
  case "$verb" in
    bootstrap) script="deploy/scripts/bootstrap-ubuntu.sh" ;;
    release) script="deploy/scripts/release.sh" ;;
    backup) script="deploy/scripts/backup-postgres.sh" ;;
    restore) script="deploy/scripts/restore-postgres.sh" ;;
    check) script="deploy/scripts/check-frame.sh" ;;
    switch) script="deploy/scripts/switch-shared-ingress.sh" ;;
    *) die "unknown root operations command: $verb" ;;
  esac
  exec /usr/bin/bash "$snapshot/$script" "$@"
}

main() {
  [[ "$(id -u)" == 0 ]] || die "frame-operations must run as root"
  [[ "$#" -ge 1 ]] || die "usage: frame-operations install <full-sha> | bootstrap|release|backup|restore|check|switch [arguments]"
  case "$1" in
    install)
      [[ "$#" -eq 2 ]] || die "install requires one approved full lowercase 40-character Git SHA"
      install_snapshot "$2"
      ;;
    bootstrap|release|backup|restore|check|switch)
      dispatch "$@"
      ;;
    *) die "unknown root operations command: $1" ;;
  esac
}

main "$@"
