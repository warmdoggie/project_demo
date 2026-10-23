#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

REPO_DIR="/srv/frame/app"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
OPERATIONS_SNAPSHOT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
if [[ "$OPERATIONS_SNAPSHOT_ROOT" != /usr/local/lib/frame-operations/releases/* ]]; then
  printf 'release.sh must run from a pinned root-owned operations snapshot\n' >&2
  exit 1
fi
COMPOSE_FILE="$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml"
BACKUP_SCRIPT="$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/backup-postgres.sh"
ENV_FILE="/etc/frame/production.env"
ENV_DIRECTORY="/etc/frame"
POSTGRES_DIR="/srv/frame/postgres"
RELEASES_DIR="/srv/frame/releases"
STATE_FILE="/srv/frame/releases/state"
BUILD_EVIDENCE_DIR="$RELEASES_DIR/build-evidence"
LOCK_FILE="/run/lock/frame-release.lock"
PUBLIC_HEALTH_URL="https://frame.heciai.net/api/health"
LOOPBACK_HEALTH_URL="http://127.0.0.1:3000/api/health"
HEALTH_ATTEMPTS="30"
HEALTH_DELAY_SECONDS="2"
TEMP_FILES=()
TEMP_DIRECTORIES=()
BUILD_ARCHIVE=""
BUILD_CONTEXT=""
BUILD_ARCHIVE_SHA256=""
CURRENT_SHA=""
PREVIOUS_SHA=""
ORIGINAL_APP_VERSION=""
ORIGINAL_APP_VERSION_PRESENT="false"
MIHOMO_ROUTE_ACTIVE="false"
MIHOMO_ROUTE_REFRESH_CONFIRMED="false"
FIXED_ROLLBACK_SHA="6918f33ad3f9e445b70d97a078d7b7c4efdb876e"

cleanup() {
  local exit_code="$?"
  trap - EXIT
  local temporary
  for temporary in "${TEMP_DIRECTORIES[@]:-}"; do
    if [[ -n "$temporary" && -e "$temporary" ]]; then
      if [[ "$temporary" == "$RELEASES_DIR"/.build-context.* && -d "$temporary" && ! -L "$temporary" ]]; then
        rm -rf -- "$temporary" || exit_code=1
      else
        exit_code=1
      fi
    fi
  done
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

run_git() {
  sudo -u frame-deploy -- git --no-replace-objects -C "$REPO_DIR" "$@"
}

validate_archive_entries() {
  local archive="$1" listing entry
  listing="$(tar -tf "$archive")" || return 1
  while IFS= read -r entry || [[ -n "$entry" ]]; do
    [[ -n "$entry" ]] || return 1
    case "$entry" in
      /*|../*|*/../*|*/..|[A-Za-z]:/*) return 1 ;;
    esac
  done <<< "$listing"
}

validate_context_symlinks() {
  local context="$1" symlink_list symlink target resolved
  symlink_list="$(mktemp "$RELEASES_DIR/.build-symlinks.XXXXXX")" || return 1
  TEMP_FILES+=("$symlink_list")
  chown root:root "$symlink_list" || return 1
  chmod 0600 "$symlink_list" || return 1
  find "$context" -type l -print0 > "$symlink_list" || return 1
  while IFS= read -r -d '' symlink; do
    target="$(readlink -- "$symlink")" || return 1
    [[ "$target" != /* ]] || return 1
    resolved="$(realpath -m -- "$(dirname -- "$symlink")/$target")" || return 1
    case "$resolved" in
      "$context"|"$context"/*) ;;
      *) return 1 ;;
    esac
  done < "$symlink_list"
}

create_exact_build_context() {
  local sha="$1" digest_output
  BUILD_ARCHIVE="$(mktemp "$RELEASES_DIR/.build-context.XXXXXX.tar")" || return 1
  TEMP_FILES+=("$BUILD_ARCHIVE")
  chown root:root "$BUILD_ARCHIVE" || return 1
  chmod 0600 "$BUILD_ARCHIVE" || return 1
  BUILD_CONTEXT="$(mktemp -d "$RELEASES_DIR/.build-context.XXXXXX")" || return 1
  TEMP_DIRECTORIES+=("$BUILD_CONTEXT")
  chown root:root "$BUILD_CONTEXT" || return 1
  chmod 0700 "$BUILD_CONTEXT" || return 1
  run_git archive --format=tar "$sha" > "$BUILD_ARCHIVE" || return 1
  validate_archive_entries "$BUILD_ARCHIVE" || return 1
  tar -xf "$BUILD_ARCHIVE" -C "$BUILD_CONTEXT" --no-same-owner --no-same-permissions || return 1
  validate_context_symlinks "$BUILD_CONTEXT" || return 1
  digest_output="$(sha256sum "$BUILD_ARCHIVE")" || return 1
  BUILD_ARCHIVE_SHA256="${digest_output%%[[:space:]]*}"
  [[ "$BUILD_ARCHIVE_SHA256" =~ ^[a-f0-9]{64}$ ]]
}

record_build_evidence() {
  local sha="$1" archive_sha256="$2" temporary ownership mode
  if [[ -e "$BUILD_EVIDENCE_DIR" || -L "$BUILD_EVIDENCE_DIR" ]]; then
    [[ -d "$BUILD_EVIDENCE_DIR" && ! -L "$BUILD_EVIDENCE_DIR" ]] || return 1
  else
    install -d -o root -g root -m 0700 "$BUILD_EVIDENCE_DIR" || return 1
  fi
  ownership="$(stat -c '%U:%G' "$BUILD_EVIDENCE_DIR")" || return 1
  mode="$(stat -c '%a' "$BUILD_EVIDENCE_DIR")" || return 1
  [[ "$ownership" == "root:root" && "$mode" == "700" ]] || return 1
  temporary="$(mktemp "$BUILD_EVIDENCE_DIR/.${sha}.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$temporary")
  printf 'commit=%s\narchive_sha256=%s\n' "$sha" "$archive_sha256" > "$temporary" || return 1
  chown root:root "$temporary" || return 1
  chmod 0600 "$temporary" || return 1
  mv -- "$temporary" "$BUILD_EVIDENCE_DIR/$sha" || return 1
}

build_release_image() {
  local sha="$1"
  create_exact_build_context "$sha" || return 1
  docker build --build-arg "APP_VERSION=$sha" --tag "frame-app:$sha" "$BUILD_CONTEXT" || return 1
  record_build_evidence "$sha" "$BUILD_ARCHIVE_SHA256"
}

require_release_arguments() {
  if [[ "${1:-}" == "--confirm-mihomo-route-refresh" ]]; then
    MIHOMO_ROUTE_REFRESH_CONFIRMED="true"
    shift
  fi
  if [[ "$#" -eq 2 && "$1" == "--prepare-first" ]]; then
    [[ "$MIHOMO_ROUTE_REFRESH_CONFIRMED" == "false" ]] || die "first-release preparation does not accept Mihomo route refresh confirmation"
    is_full_sha "$2" || die "first-release preparation requires one full lowercase 40-character Git SHA"
    MODE="prepare-first"
    TARGET="$2"
    return
  fi
  if [[ "$#" -eq 2 && "$1" == "--resume-first" ]]; then
    is_full_sha "$2" || die "first-release recovery requires one full lowercase 40-character Git SHA"
    MODE="resume-first"
    TARGET="$2"
    return
  fi
  if [[ "$#" -eq 2 && "$1" == "--rollback" ]]; then
    is_full_sha "$2" || die "rollback requires one full lowercase 40-character Git SHA"
    MODE="rollback"
    TARGET="$2"
    return
  fi
  if [[ "$#" -ne 1 ]]; then
    die "usage: release.sh [--confirm-mihomo-route-refresh] <git-tag-or-sha> | release.sh --prepare-first <full-sha> | release.sh [--confirm-mihomo-route-refresh] --resume-first <full-sha> | release.sh [--confirm-mihomo-route-refresh] --rollback <full-sha>"
  fi
  [[ "$1" != -* ]] || die "release target must not be an option"
  if ! is_full_sha "$1" && ! validate_tag "$1"; then
    die "release target must be a safe Git tag or full lowercase 40-character SHA"
  fi
  if ! is_full_sha "$1" && ! is_full_sha "${APPROVED_RELEASE_SHA:-}"; then
    die "tag release requires APPROVED_RELEASE_SHA as independent full-SHA evidence"
  fi
  MODE="release"
  TARGET="$1"
}

require_mihomo_route_refresh_authorization() {
  local state=""
  if state="$(systemctl is-active mihomo.service 2>/dev/null)"; then
    :
  elif [[ "$state" != "inactive" && "$state" != "unknown" ]]; then
    die "cannot safely determine Mihomo service state"
  fi
  case "$state" in
    active|reloading)
      MIHOMO_ROUTE_ACTIVE="true"
      [[ "$MIHOMO_ROUTE_REFRESH_CONFIRMED" == "true" ]] || die "active Mihomo Stage B requires explicit route refresh confirmation before this release"
      ;;
    inactive|unknown)
      MIHOMO_ROUTE_ACTIVE="false"
      ;;
    *)
      die "cannot safely determine Mihomo service state"
      ;;
  esac
}

require_checkout_and_environment() {
  [[ -d "$REPO_DIR/.git" ]] || die "$REPO_DIR must already be a private Git checkout"
  [[ -f "$COMPOSE_FILE" && ! -L "$COMPOSE_FILE" ]] || die "production Compose file is missing or linked"
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || die "production.env is missing or linked"
  local ownership mode checkout_ownership
  ownership="$(stat -c '%U:%G' "$ENV_FILE")" || die "cannot inspect production.env ownership"
  mode="$(stat -c '%a' "$ENV_FILE")" || die "cannot inspect production.env mode"
  checkout_ownership="$(stat -c '%U:%G' "$REPO_DIR")" || die "cannot inspect checkout ownership"
  [[ "$ownership" == "root:root" && "$mode" == "600" ]] || die "production.env must be root:root mode 600"
  [[ "$checkout_ownership" == "frame-deploy:frame-deploy" ]] || die "checkout must be owned by frame-deploy"
}

read_release_state() {
  CURRENT_SHA=""
  PREVIOUS_SHA=""
  if [[ ! -e "$STATE_FILE" ]]; then
    return
  fi
  [[ -f "$STATE_FILE" && ! -L "$STATE_FILE" ]] || die "release state must be a regular file"
  local ownership mode line_count
  local -a state_lines=()
  ownership="$(stat -c '%U:%G' "$STATE_FILE")" || die "cannot inspect release state ownership"
  mode="$(stat -c '%a' "$STATE_FILE")" || die "cannot inspect release state mode"
  [[ "$ownership" == "root:root" && "$mode" == "600" ]] || die "release state must be root:root mode 600"
  line_count="$(wc -l < "$STATE_FILE")" || die "cannot count release state lines"
  mapfile -t state_lines < "$STATE_FILE" || die "cannot read release state"
  [[ "$line_count" == "2" && "${#state_lines[@]}" == "2" ]] || die "release state must contain exactly two newline-terminated lines"
  CURRENT_SHA="${state_lines[0]}"
  PREVIOUS_SHA="${state_lines[1]}"
  is_full_sha "$CURRENT_SHA" || die "release state current SHA is invalid"
  if [[ -n "$PREVIOUS_SHA" ]] && ! is_full_sha "$PREVIOUS_SHA"; then
    die "release state previous SHA is invalid"
  fi
}

capture_original_app_version() {
  local count
  count="$(awk -F= '$1 == "APP_VERSION" { count += 1 } END { print count + 0 }' "$ENV_FILE")" || return 1
  [[ "$count" == "0" || "$count" == "1" ]] || return 1
  if [[ "$count" == "1" ]]; then
    ORIGINAL_APP_VERSION="$(awk -F= '$1 == "APP_VERSION" { sub(/^[^=]*=/, ""); print; exit }' "$ENV_FILE")" || return 1
    ORIGINAL_APP_VERSION_PRESENT="true"
  fi
}

write_app_version() {
  local sha="$1"
  local temporary
  temporary="$(mktemp "$ENV_DIRECTORY/.production.env.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$temporary")
  awk -v version="$sha" 'BEGIN { replaced = 0 } /^APP_VERSION=/ { if (!replaced) print "APP_VERSION=" version; replaced = 1; next } { print } END { if (!replaced) print "APP_VERSION=" version }' "$ENV_FILE" > "$temporary" || return 1
  chown root:root "$temporary" || return 1
  chmod 0600 "$temporary" || return 1
  mv -- "$temporary" "$ENV_FILE" || return 1
}

restore_original_app_version() {
  local temporary
  temporary="$(mktemp "$ENV_DIRECTORY/.production.env.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$temporary")
  if [[ "$ORIGINAL_APP_VERSION_PRESENT" == "true" ]]; then
    awk -v version="$ORIGINAL_APP_VERSION" 'BEGIN { replaced = 0 } /^APP_VERSION=/ { if (!replaced) print "APP_VERSION=" version; replaced = 1; next } { print } END { if (!replaced) print "APP_VERSION=" version }' "$ENV_FILE" > "$temporary" || return 1
  else
    awk '!/^APP_VERSION=/' "$ENV_FILE" > "$temporary" || return 1
  fi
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

health_payload_matches() {
  local response="$1"
  local expected_sha="$2"
  printf '%s' "$response" | docker exec -i frame-app node -e 'const expectedSha=process.argv[1];let input="";process.stdin.setEncoding("utf8");process.stdin.on("data",chunk=>{input+=chunk;});process.stdin.on("end",()=>{try{const payload=JSON.parse(input);if(payload?.success!==true||payload?.data?.status!=="ok"||payload?.data?.version!==expectedSha)process.exitCode=1;}catch{process.exitCode=1;}});' "$expected_sha"
}

poll_health_url() {
  local url="$1"
  local timeout="$2"
  local expected_sha="$3"
  local attempt response
  for (( attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1 )); do
    response="$(curl --fail --silent --show-error --max-time "$timeout" "$url" 2>/dev/null)" || response=""
    if health_payload_matches "$response" "$expected_sha"; then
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

refresh_and_verify_mihomo_route() {
  [[ "$MIHOMO_ROUTE_ACTIVE" == "true" ]] || return 0
  systemctl restart mihomo.service || return 1
  local attempt route_ready="false" last_stage="service"
  local -a tun_links=()
  for (( attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1 )); do
    last_stage="service"
    if systemctl is-active --quiet mihomo.service; then
      last_stage="tun"
      tun_links=()
      mapfile -t tun_links < <(ip -o link show type tun 2>/dev/null) || return 1
      if [[ "${#tun_links[@]}" -eq 1 ]]; then
        last_stage="host_tls"
        if curl --silent --show-error --output /dev/null --max-time 10 --noproxy '*' --ipv4 https://api.apimart.ai/; then
          last_stage="container_tls"
          if docker exec frame-app node -e 'const tls=require("tls");const socket=tls.connect({host:"api.apimart.ai",port:443,servername:"api.apimart.ai",family:4,rejectUnauthorized:true},()=>{socket.end();process.exit(0)});socket.setTimeout(10000,()=>socket.destroy(new Error("timeout")));socket.on("error",()=>process.exit(1));'; then
            route_ready="true"
            break
          fi
        fi
      fi
    fi
    sleep "$HEALTH_DELAY_SECONDS"
  done
  if [[ "$route_ready" != "true" ]]; then
    printf 'APIMart route readiness failed: stage=%s attempts=%s\n' "$last_stage" "$HEALTH_ATTEMPTS" >&2
    return 1
  fi
  systemctl is-active --quiet mihomo.service || return 1
  [[ "${#tun_links[@]}" -eq 1 ]] || return 1
}

activate_image() {
  local sha="$1"
  inspect_local_image "$sha" || return 1
  write_app_version "$sha" || return 1
  export IMAGE_TAG="$sha"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d postgres || return 1
  wait_container_health frame-postgres || return 1
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d app || return 1
  refresh_and_verify_mihomo_route || return 1
  wait_container_health frame-app || return 1
  poll_health_url "$LOOPBACK_HEALTH_URL" 5 "$sha" || return 1
  poll_health_url "$PUBLIC_HEALTH_URL" 10 "$sha" || return 1
  verify_running_release "$sha" || return 1
}

stop_unpublished_app() {
  local sha="$1"
  export IMAGE_TAG="$sha"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame stop app || return 1
}

fail_preparation() {
  local sha="$1"
  local summary="$2"
  stop_unpublished_app "$sha" || true
  restore_original_app_version || true
  die "$summary; PostgreSQL, image, containers, and logs were preserved"
}

record_release() {
  local new_sha="$1"
  local old_sha="$2"
  if [[ "$old_sha" == "$new_sha" ]]; then
    old_sha=""
  fi
  STATE_TEMP="$(mktemp "$RELEASES_DIR/.state.XXXXXX.tmp")" || return 1
  TEMP_FILES+=("$STATE_TEMP")
  printf '%s\n%s\n' "$new_sha" "$old_sha" > "$STATE_TEMP" || return 1
  chown root:root "$STATE_TEMP" || return 1
  chmod 0600 "$STATE_TEMP" || return 1
  mv -- "$STATE_TEMP" "$STATE_FILE" || return 1
}

cleanup_old_release_artifacts() {
  local current_sha="$1"
  local previous_sha="$2"
  local image listing tag
  local cleanup_failed="false"

  listing="$(docker image ls frame-app --format '{{.Repository}}:{{.Tag}}')" || return 1
  while IFS= read -r image || [[ -n "$image" ]]; do
    [[ "$image" == frame-app:* ]] || continue
    tag="${image#frame-app:}"
    is_full_sha "$tag" || continue
    if [[ "$tag" == "$current_sha" || "$tag" == "$previous_sha" || "$tag" == "$FIXED_ROLLBACK_SHA" ]]; then
      continue
    fi
    docker image rm -- "$image" || cleanup_failed="true"
  done <<< "$listing"

  docker builder prune --force || cleanup_failed="true"
  [[ "$cleanup_failed" == "false" ]]
}

cleanup_after_successful_release() {
  local current_sha="$1"
  local previous_sha="$2"
  if ! cleanup_old_release_artifacts "$current_sha" "$previous_sha"; then
    printf 'warning: historical image cleanup failed after successful release; current and rollback images were retained\n' >&2
  fi
}

postgres_directory_is_new() {
  [[ -d "$POSTGRES_DIR" && ! -L "$POSTGRES_DIR" ]] || return 1
  local unexpected_entry
  unexpected_entry="$(find "$POSTGRES_DIR" -mindepth 1 -maxdepth 1 -print -quit)" || return 1
  [[ -z "$unexpected_entry" ]]
}

postgres_directory_is_initialized() {
  [[ -d "$POSTGRES_DIR" && ! -L "$POSTGRES_DIR" ]] || return 1
  [[ -f "$POSTGRES_DIR/PG_VERSION" && ! -L "$POSTGRES_DIR/PG_VERSION" ]] || return 1
  local major_version
  IFS= read -r major_version < "$POSTGRES_DIR/PG_VERSION" || return 1
  [[ "$major_version" == "16" ]]
}

production_containers_absent() {
  local containers
  containers="$(docker ps -a --format '{{.Names}}')" || return 1
  ! grep -Eq '^(frame-app|frame-postgres)$' <<< "$containers"
}

production_containers_match_unpublished_release() {
  local sha="$1"
  local containers revision version
  local -a frame_containers=()
  containers="$(docker ps -a --format '{{.Names}}')" || return 1
  mapfile -t frame_containers < <(printf '%s\n' "$containers" | awk '/^frame-/' | sort)
  [[ "${#frame_containers[@]}" -eq 2 && "${frame_containers[0]}" == "frame-app" && "${frame_containers[1]}" == "frame-postgres" ]] || return 1
  revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' frame-app)" || return 1
  version="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app)" || return 1
  [[ "$revision" == "$sha" && "$version" == "$sha" ]]
}

recover_recorded_application() {
  local recorded_sha="$1"
  if [[ -n "$recorded_sha" ]] && activate_image "$recorded_sha"; then
    return 0
  fi
  if [[ -n "$recorded_sha" ]] \
    && restore_original_app_version \
    && wait_container_health frame-postgres \
    && wait_container_health frame-app \
    && poll_health_url "$LOOPBACK_HEALTH_URL" 5 "$recorded_sha" \
    && poll_health_url "$PUBLIC_HEALTH_URL" 10 "$recorded_sha" \
    && verify_running_release "$recorded_sha"; then
    printf 'warning: recorded app recovered; APIMart route verification remains failed\n' >&2
    return 0
  fi
  restore_original_app_version || true
  stop_unpublished_app "$recorded_sha" || true
  return 1
}

fail_after_activation() {
  local failed_sha="$1"
  local recorded_sha="$2"
  local summary="$3"
  if [[ -n "$recorded_sha" ]]; then
    if ! recover_recorded_application "$recorded_sha"; then
      die "$summary; previous app recovery failed, APP_VERSION restoration was attempted, and app stop was attempted"
    fi
  else
    local restore_status=0
    local stop_status=0
    restore_original_app_version || restore_status="$?"
    stop_unpublished_app "$failed_sha" || stop_status="$?"
    if (( restore_status != 0 || stop_status != 0 )); then
      die "$summary; APP_VERSION restore or unpublished app stop failed"
    fi
  fi
  die "$summary; authoritative release state was not changed"
}

perform_rollback() {
  local rollback_sha="$1"
  local old_sha="$CURRENT_SHA"
  capture_original_app_version || die "cannot capture APP_VERSION before rollback"
  if ! activate_image "$rollback_sha"; then
    fail_after_activation "$rollback_sha" "$old_sha" "rollback image failed health verification"
  fi
  if ! record_release "$rollback_sha" "$old_sha"; then
    fail_after_activation "$rollback_sha" "$old_sha" "rollback state publication failed"
  fi
  printf 'rollback complete: %s; database state was not changed\n' "$rollback_sha"
}

resume_first_release() {
  local sha="$1"
  local dirty checkout_sha
  [[ -z "$CURRENT_SHA" && ! -e "$STATE_FILE" ]] || die "first-release recovery requires absent authoritative state"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot inspect recovery checkout state"
  [[ -z "$dirty" ]] || die "first-release recovery refuses a dirty checkout"
  checkout_sha="$(run_git rev-parse --verify 'HEAD^{commit}')" || die "cannot resolve recovery checkout SHA"
  [[ "$checkout_sha" == "$sha" ]] || die "first-release recovery SHA must equal the checked-out unpublished release"
  postgres_directory_is_initialized || die "first-release recovery requires initialized PostgreSQL 16 data"
  production_containers_match_unpublished_release "$sha" || die "first-release recovery requires the exact unpublished app and PostgreSQL containers"
  inspect_local_image "$sha" || die "first-release recovery requires the exact local image labels"
  capture_original_app_version || die "cannot capture APP_VERSION before first-release recovery"
  if ! activate_image "$sha"; then
    fail_after_activation "$sha" "" "first-release recovery health verification failed; no database restore was attempted"
  fi
  if ! "$BACKUP_SCRIPT"; then
    fail_after_activation "$sha" "" "first-release recovery baseline backup failed; no database restore was attempted"
  fi
  if ! record_release "$sha" ""; then
    fail_after_activation "$sha" "" "first-release recovery state publication failed"
  fi
  cleanup_after_successful_release "$sha" ""
  printf 'first-release recovery complete: %s\n' "$sha"
}

resolve_release_sha() {
  local target="$1"
  local fetch_ref
  if is_full_sha "$target"; then
    fetch_ref="$target"
  else
    run_git check-ref-format "refs/tags/$target" >/dev/null || die "release tag is not a valid Git tag"
    fetch_ref="refs/tags/$target"
  fi
  run_git fetch --no-tags origin "$fetch_ref" || die "exact release ref fetch failed"
  RELEASE_SHA="$(run_git rev-parse --verify 'FETCH_HEAD^{commit}')" || die "fetched ref does not resolve to a commit"
  is_full_sha "$RELEASE_SHA" || die "resolved release is not a full lowercase SHA"
  if ! is_full_sha "$target" && [[ "$RELEASE_SHA" != "$APPROVED_RELEASE_SHA" ]]; then
    die "fetched tag commit does not match APPROVED_RELEASE_SHA"
  fi
}

prepare_first_release() {
  local sha="$1"
  local dirty head
  [[ -z "$CURRENT_SHA" && ! -e "$STATE_FILE" ]] || die "first-release preparation requires absent authoritative state"
  postgres_directory_is_new || die "first-release preparation requires a provably empty/new PostgreSQL data directory"
  production_containers_absent || die "first-release preparation requires no existing production containers"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot inspect preparation checkout state"
  [[ -z "$dirty" ]] || die "first-release preparation refuses a dirty checkout"
  head="$(run_git rev-parse --verify 'HEAD^{commit}')" || die "cannot resolve preparation checkout HEAD"
  [[ "$head" == "$sha" ]] || die "first-release preparation SHA must equal the independently verified local HEAD"
  RELEASE_SHA="$head"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot recheck preparation checkout state"
  [[ -z "$dirty" ]] || die "preparation checkout changed after exact HEAD verification"
  capture_original_app_version || die "cannot capture APP_VERSION before preparation"
  build_release_image "$RELEASE_SHA" || die "image build failed"
  inspect_local_image "$RELEASE_SHA" || die "built image labels do not match prepared release"
  write_app_version "$RELEASE_SHA" || die "cannot set APP_VERSION for preparation"
  export IMAGE_TAG="$RELEASE_SHA"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d postgres || fail_preparation "$RELEASE_SHA" "PostgreSQL preparation failed"
  wait_container_health frame-postgres || fail_preparation "$RELEASE_SHA" "PostgreSQL preparation health failed"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d app || fail_preparation "$RELEASE_SHA" "application preparation failed"
  wait_container_health frame-app || fail_preparation "$RELEASE_SHA" "application container health failed"
  poll_health_url "$LOOPBACK_HEALTH_URL" 5 "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "loopback health failed"
  verify_running_release "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "prepared release identity failed"
  stop_unpublished_app "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "cannot stop prepared application"
  restore_original_app_version || die "prepared release is stopped but APP_VERSION restoration failed"
  [[ ! -e "$STATE_FILE" ]] || die "preparation must not publish release state"
  printf 'first release prepared for ingress cutover: %s\n' "$RELEASE_SHA"
}

perform_release() {
  local target="$1"
  local dirty first_release="false"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot inspect checkout state"
  [[ -z "$dirty" ]] || die "release refuses a dirty checkout"
  resolve_release_sha "$target"
  run_git checkout --detach "$RELEASE_SHA" || die "detached checkout failed"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot verify detached checkout state"
  [[ -z "$dirty" ]] || die "detached checkout is dirty"

  if [[ -z "$CURRENT_SHA" ]]; then
    postgres_directory_is_new || die "first release requires a provably empty/new PostgreSQL data directory"
    production_containers_absent || die "first release requires no existing production containers"
    first_release="true"
  else
    "$BACKUP_SCRIPT" || die "verified backup failed; release stopped before build or service replacement"
  fi

  capture_original_app_version || die "cannot capture APP_VERSION before activation"
  build_release_image "$RELEASE_SHA" || die "image build failed"
  if ! activate_image "$RELEASE_SHA"; then
    fail_after_activation "$RELEASE_SHA" "$CURRENT_SHA" "release health verification failed; no database restore was attempted"
  fi
  if [[ "$first_release" == "true" ]]; then
    if ! "$BACKUP_SCRIPT"; then
      fail_after_activation "$RELEASE_SHA" "" "first-release baseline backup failed; no database restore was attempted"
    fi
  fi
  if ! record_release "$RELEASE_SHA" "$CURRENT_SHA"; then
    fail_after_activation "$RELEASE_SHA" "$CURRENT_SHA" "healthy release state publication failed"
  fi
  cleanup_after_successful_release "$RELEASE_SHA" "$CURRENT_SHA"
  printf 'release complete: %s\n' "$RELEASE_SHA"
}

main() {
  require_release_arguments "$@"
  require_checkout_and_environment
  if [[ "$MODE" != "prepare-first" ]]; then
    require_mihomo_route_refresh_authorization
  fi
  install -d -o root -g root -m 0700 "$RELEASES_DIR"
  exec 9>"$LOCK_FILE"
  flock -n 9 || die "another release or rollback is active"
  read_release_state
  if [[ "$MODE" != "prepare-first" ]]; then
    require_mihomo_route_refresh_authorization
  fi
  if [[ "$MODE" == "prepare-first" ]]; then
    prepare_first_release "$TARGET"
  elif [[ "$MODE" == "rollback" ]]; then
    [[ -n "$CURRENT_SHA" ]] || die "rollback requires an authoritative recorded current release"
    perform_rollback "$TARGET"
  elif [[ "$MODE" == "resume-first" ]]; then
    [[ -z "$CURRENT_SHA" ]] || die "first-release recovery is forbidden when authoritative state exists"
    resume_first_release "$TARGET"
  else
    perform_release "$TARGET"
  fi
}

main "$@"
