#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

REPO_DIR="/srv/frame/app"
COMPOSE_FILE="/srv/frame/app/deploy/docker-compose.production.yml"
ENV_FILE="/srv/frame/app/production.env"
RELEASES_DIR="/srv/frame/releases"
CURRENT_FILE="/srv/frame/releases/current"
PREVIOUS_FILE="/srv/frame/releases/previous"
LOCK_FILE="/run/lock/frame-release.lock"
PUBLIC_HEALTH_URL="https://frame.heciai.net/api/health"
LOOPBACK_HEALTH_URL="http://127.0.0.1:3000/api/health"
HEALTH_ATTEMPTS="30"
HEALTH_DELAY_SECONDS="2"
TEMP_FILES=()

cleanup() {
  local exit_code="$?"
  trap - EXIT
  local temporary
  for temporary in "${TEMP_FILES[@]:-}"; do
    if [[ -n "$temporary" && -e "$temporary" ]]; then
      rm -f -- "$temporary" || exit_code=1
    fi
  done
  exit "$exit_code"
}
trap cleanup EXIT

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

is_full_sha() {
  [[ "$1" =~ ^[a-f0-9]{40}$ ]]
}

validate_tag() {
  local tag="$1"
  [[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$ ]] || return 1
  [[ "${tag,,}" != "latest" && "$tag" != refs/* && "$tag" != *..* && "$tag" != *//* && "$tag" != *@\{* ]] || return 1
  [[ "$tag" != */ && "$tag" != *. && "$tag" != *.lock ]]
}

require_release_arguments() {
  if [[ "$#" -eq 2 && "$1" == "--rollback" ]]; then
    is_full_sha "$2" || die "rollback requires one full lowercase 40-character Git SHA"
    MODE="rollback"
    TARGET="$2"
    return
  fi
  if [[ "$#" -ne 1 ]]; then
    die "usage: release.sh <git-tag-or-sha> | release.sh --rollback <full-sha>"
  fi
  [[ "$1" != -* ]] || die "release target must not be an option"
  if ! is_full_sha "$1" && ! validate_tag "$1"; then
    die "release target must be a safe Git tag or full lowercase 40-character SHA"
  fi
  MODE="release"
  TARGET="$1"
}

require_checkout_and_environment() {
  [[ -d "$REPO_DIR/.git" ]] || die "$REPO_DIR must already be a private Git checkout"
  [[ -f "$COMPOSE_FILE" && ! -L "$COMPOSE_FILE" ]] || die "production Compose file is missing or linked"
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || die "production.env is missing or linked"
  local ownership mode
  ownership="$(stat -c '%U:%G' "$ENV_FILE")" || die "cannot inspect production.env ownership"
  mode="$(stat -c '%a' "$ENV_FILE")" || die "cannot inspect production.env mode"
  [[ "$ownership" == "root:root" && "$mode" == "600" ]] || die "production.env must be root:root mode 600"
}

read_recorded_sha() {
  local file="$1"
  local value=""
  if [[ -f "$file" && ! -L "$file" ]]; then
    IFS= read -r value < "$file" || true
  fi
  if [[ -n "$value" ]] && ! is_full_sha "$value"; then
    die "$file contains an invalid release SHA"
  fi
  printf '%s' "$value"
}

write_app_version() {
  local sha="$1"
  local temporary
  temporary="$(mktemp "$REPO_DIR/.production.env.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$temporary")
  awk -v version="$sha" 'BEGIN { replaced = 0 } /^APP_VERSION=/ { if (!replaced) print "APP_VERSION=" version; replaced = 1; next } { print } END { if (!replaced) print "APP_VERSION=" version }' "$ENV_FILE" > "$temporary" || return 1
  chown root:root "$temporary" || return 1
  chmod 0600 "$temporary" || return 1
  mv -- "$temporary" "$ENV_FILE" || return 1
}

inspect_local_image() {
  local sha="$1"
  local revision version
  revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "frame-app:$sha")" || return 1
  version="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "frame-app:$sha")" || return 1
  [[ "$revision" == "$sha" && "$version" == "$sha" ]]
}

wait_container_health() {
  local container="$1"
  local attempt state
  for (( attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1 )); do
    state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container" 2>/dev/null)" || state="missing"
    if [[ "$state" == "healthy" ]]; then
      return 0
    fi
    sleep "$HEALTH_DELAY_SECONDS"
  done
  return 1
}

poll_health_url() {
  local url="$1"
  local timeout="$2"
  local attempt response
  for (( attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1 )); do
    response="$(curl --fail --silent --show-error --max-time "$timeout" "$url" 2>/dev/null)" || response=""
    if [[ "$response" == *'"status":"ok"'* ]]; then
      return 0
    fi
    sleep "$HEALTH_DELAY_SECONDS"
  done
  return 1
}

verify_running_release() {
  local sha="$1"
  local revision version app_version
  revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' frame-app)" || return 1
  version="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app)" || return 1
  app_version="$(docker exec frame-app printenv APP_VERSION)" || return 1
  [[ "$revision" == "$sha" && "$version" == "$sha" && "$app_version" == "$sha" ]]
}

activate_image() {
  local sha="$1"
  inspect_local_image "$sha" || return 1
  write_app_version "$sha" || return 1
  export IMAGE_TAG="$sha"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d postgres || return 1
  wait_container_health frame-postgres || return 1
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d app || return 1
  wait_container_health frame-app || return 1
  poll_health_url "$LOOPBACK_HEALTH_URL" 5 || return 1
  poll_health_url "$PUBLIC_HEALTH_URL" 10 || return 1
  verify_running_release "$sha" || return 1
}

record_release() {
  local new_sha="$1"
  local old_sha="$2"
  local current_temp previous_temp
  current_temp="$(mktemp "$RELEASES_DIR/.current.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$current_temp")
  printf '%s\n' "$new_sha" > "$current_temp" || return 1
  chmod 0600 "$current_temp" || return 1
  if [[ -n "$old_sha" ]]; then
    previous_temp="$(mktemp "$RELEASES_DIR/.previous.XXXXXX.tmp")" || return 1
    TEMP_FILES+=("$previous_temp")
    printf '%s\n' "$old_sha" > "$previous_temp" || return 1
    chmod 0600 "$previous_temp" || return 1
    mv -- "$previous_temp" "$PREVIOUS_FILE" || return 1
  fi
  mv -- "$current_temp" "$CURRENT_FILE" || return 1
}

rollback_failed_release() {
  local previous_sha="$1"
  [[ -n "$previous_sha" ]] || return 1
  activate_image "$previous_sha" || return 1
  printf 'release failed; previous application image %s was restarted; no database restore was attempted\n' "$previous_sha" >&2
}

perform_rollback() {
  local rollback_sha="$1"
  local old_sha
  old_sha="$(read_recorded_sha "$CURRENT_FILE")"
  if ! activate_image "$rollback_sha"; then
    if [[ -n "$old_sha" && "$old_sha" != "$rollback_sha" ]]; then
      activate_image "$old_sha" || true
    fi
    die "rollback image failed health verification; no database restore was attempted"
  fi
  record_release "$rollback_sha" "$old_sha" || die "rollback was healthy but release state could not be recorded"
  printf 'rollback complete: %s; database state was not changed\n' "$rollback_sha"
}

perform_release() {
  local target="$1"
  local dirty release_sha previous_sha fetch_ref
  dirty="$(git -C "$REPO_DIR" status --porcelain --untracked-files=normal)" || die "cannot inspect checkout state"
  [[ -z "$dirty" ]] || die "release refuses a dirty checkout"

  if is_full_sha "$target"; then
    fetch_ref="$target"
  else
    git check-ref-format "refs/tags/$target" >/dev/null || die "release tag is not a valid Git tag"
    fetch_ref="refs/tags/$target"
  fi
  git -C "$REPO_DIR" fetch --no-tags origin "$fetch_ref" || die "exact release ref fetch failed"
  release_sha="$(git -C "$REPO_DIR" rev-parse --verify 'FETCH_HEAD^{commit}')" || die "fetched ref does not resolve to a commit"
  is_full_sha "$release_sha" || die "resolved release is not a full lowercase SHA"
  RELEASE_SHA="$release_sha"
  git -C "$REPO_DIR" checkout --detach "$RELEASE_SHA" || die "detached checkout failed"

  dirty="$(git -C "$REPO_DIR" status --porcelain --untracked-files=normal)" || die "cannot verify detached checkout state"
  [[ -z "$dirty" ]] || die "detached checkout is dirty"
  previous_sha="$(read_recorded_sha "$CURRENT_FILE")"
  PREVIOUS_SHA="$previous_sha"

  /srv/frame/app/deploy/scripts/backup-postgres.sh || die "verified backup failed; release stopped before service replacement"
  docker build --build-arg "APP_VERSION=$RELEASE_SHA" --tag "frame-app:$RELEASE_SHA" "$REPO_DIR" || die "image build failed"
  if ! activate_image "$RELEASE_SHA"; then
    rollback_failed_release "$previous_sha" || true
    die "release health verification failed; no database restore was attempted"
  fi
  record_release "$RELEASE_SHA" "$PREVIOUS_SHA" || die "healthy release state could not be recorded"
  printf 'release complete: %s\n' "$RELEASE_SHA"
}

main() {
  require_release_arguments "$@"
  require_checkout_and_environment
  install -d -o root -g root -m 0700 "$RELEASES_DIR"
  exec 9>"$LOCK_FILE"
  flock -n 9 || die "another release or rollback is active"
  if [[ "$MODE" == "rollback" ]]; then
    perform_rollback "$TARGET"
  else
    perform_release "$TARGET"
  fi
}

main "$@"
