#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

VERSION="v1.19.29"
ASSET_URL="https://github.com/MetaCubeX/mihomo/releases/download/v1.19.29/mihomo-linux-amd64-compatible-v1.19.29.gz"
ASSET_BYTES="17881563"
ASSET_SHA256="5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094"
TEST_ROOT="${MIHOMO_TEST_ROOT:-}"
STAGING_ROOT="${TEST_ROOT}/srv/frame/releases/mihomo-routing/staging"
EVIDENCE_DIRECTORY="${TEST_ROOT}/srv/frame/releases/mihomo-routing/stage-a"
RELEASE_DIRECTORY="${TEST_ROOT}/usr/local/lib/mihomo/releases/${VERSION}"
MIHOMO_BINARY="${RELEASE_DIRECTORY}/mihomo"
MIHOMO_LINK="${TEST_ROOT}/usr/local/sbin/mihomo"
CONFIG_PATH="${TEST_ROOT}/etc/mihomo/config.yaml"
CURL_CONFIG="${TEST_ROOT}/etc/mihomo/subscription.curl.conf"
REFRESH_PATH="${TEST_ROOT}/usr/local/libexec/frame-mihomo-refresh"
PROVIDER_DIRECTORY="${TEST_ROOT}/var/lib/mihomo/providers"
SYSTEMD_DIRECTORY="${TEST_ROOT}/etc/systemd/system"
SCRIPT_DIRECTORY="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
OPERATIONS_SNAPSHOT_ROOT="$(cd -- "${SCRIPT_DIRECTORY}/../.." && pwd -P)"
ASSET_TEMPORARY=""
BINARY_TEMPORARY=""
SUBSCRIPTION_URL=""
ROUTE_BASELINE=""

if [[ -n "${MIHOMO_TEST_ROOT:-}" ]]; then
  OPERATIONS_SNAPSHOT_ROOT="${TEST_ROOT}/operations"
fi

cleanup() {
  local status="$?" unit
  trap - EXIT
  if [[ "$(current_uid 2>/dev/null || true)" == 0 ]]; then
    for unit in mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer; do
      systemctl stop "$unit" >/dev/null 2>&1 || true
      systemctl disable "$unit" >/dev/null 2>&1 || true
    done
    if ss -lntup 2>/dev/null | grep -Eq '(^|[:.])7890([[:space:]]|$)'; then
      status=1
    fi
    if ip -o link show type tun 2>/dev/null | grep -q .; then
      status=1
    fi
  fi
  rm -f -- "${ASSET_TEMPORARY:-}" "${BINARY_TEMPORARY:-}" >/dev/null 2>&1 || status=1
  exit "$status"
}
trap cleanup EXIT

fail_stage_a() {
  printf 'MIHOMO_STAGE_A_FAILED\n' >&2
  exit 1
}

current_uid() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then printf '%s\n' "${MIHOMO_TEST_UID:-0}"; else id -u; fi
}

stat_value() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then "${MIHOMO_TEST_STAT:?}" "$@"; else stat "$@"; fi
}

require_root_directory() {
  local directory="$1" expected_mode="$2" metadata
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  [[ "$(realpath -e -- "$directory")" == "$directory" ]] || return 1
  metadata="$(stat_value -c '%u:%g:%a' "$directory")" || return 1
  [[ "$metadata" == "0:0:${expected_mode}" ]]
}

require_root_regular() {
  local file="$1" expected_mode="$2" metadata
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat_value -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" == "0:0:${expected_mode}" ]]
}

require_root_nonwritable_regular() {
  local file="$1" metadata mode
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat_value -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  (( (8#$mode & 0022) == 0 ))
}

require_safe_ancestry() {
  local directory="$1" root="${TEST_ROOT:-/}" parent
  while :; do
    require_root_directory "$directory" 755 || return 1
    [[ "$directory" == "$root" ]] && return 0
    parent="$(dirname -- "$directory")"
    [[ "$parent" != "$directory" ]] || return 1
    directory="$parent"
  done
}

create_root_directory() {
  local directory="$1" mode="$2" parent
  if [[ -e "$directory" || -L "$directory" ]]; then
    require_root_directory "$directory" "$mode"
    return
  fi
  parent="$(dirname -- "$directory")"
  if [[ "$directory" != "${TEST_ROOT:-/}" ]]; then
    create_root_directory "$parent" 755 || return 1
  fi
  install -d -o root -g root -m "$mode" "$directory" || return 1
  require_root_directory "$directory" "$mode"
}

atomic_install() {
  local source="$1" target="$2" mode="$3" temporary
  [[ ! -L "$target" ]] || return 1
  create_root_directory "$(dirname -- "$target")" 755 || return 1
  temporary="$(mktemp "$(dirname -- "$target")/.mihomo-stage-a.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" || { rm -f -- "$temporary"; return 1; }
  cmp -s -- "$source" "$temporary" || { rm -f -- "$temporary"; return 1; }
  mv -f -- "$temporary" "$target"
}

atomic_symlink() {
  local target="$1" link="$2" temporary
  [[ ! -e "$link" && ! -L "$link" ]] || return 1
  create_root_directory "$(dirname -- "$link")" 755 || return 1
  temporary="$(dirname -- "$link")/.mihomo-link.$$"
  ln -s -- "$target" "$temporary" || return 1
  chown -h root:root "$temporary" || { rm -f -- "$temporary"; return 1; }
  mv -f -- "$temporary" "$link"
}

validate_snapshot() {
  [[ "$OPERATIONS_SNAPSHOT_ROOT" == /usr/local/lib/frame-operations/releases/* || -n "${MIHOMO_TEST_ROOT:-}" ]] || return 1
  require_safe_ancestry "$OPERATIONS_SNAPSHOT_ROOT" || return 1
  require_root_nonwritable_regular "$OPERATIONS_SNAPSHOT_ROOT/deploy/mihomo/config.stage-a.yaml" || return 1
  require_root_nonwritable_regular "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/frame-mihomo-refresh.sh" || return 1
  require_root_nonwritable_regular "$OPERATIONS_SNAPSHOT_ROOT/deploy/systemd/mihomo.service" || return 1
  require_root_nonwritable_regular "$OPERATIONS_SNAPSHOT_ROOT/deploy/systemd/frame-mihomo-refresh.service" || return 1
  require_root_nonwritable_regular "$OPERATIONS_SNAPSHOT_ROOT/deploy/systemd/frame-mihomo-refresh.timer" || return 1
}

stage_asset() {
  local supplied_asset="${1:-}" resolved
  create_root_directory "${TEST_ROOT}/usr/local/lib/mihomo" 755 || return 1
  ASSET_TEMPORARY="$(mktemp "${TEST_ROOT}/usr/local/lib/mihomo/.mihomo-asset.XXXXXX")" || return 1
  if [[ -n "$supplied_asset" ]]; then
    [[ -f "$supplied_asset" && ! -L "$supplied_asset" ]] || return 1
    resolved="$(realpath -e -- "$supplied_asset")" || return 1
    [[ "$resolved" == "${STAGING_ROOT}/"* ]] || return 1
    require_root_nonwritable_regular "$resolved" || return 1
    install -o root -g root -m 0600 "$resolved" "$ASSET_TEMPORARY" || return 1
  else
    curl --fail --silent --show-error --location --proto '=https' --output "$ASSET_TEMPORARY" "$ASSET_URL" >/dev/null 2>&1 || return 1
    chown root:root "$ASSET_TEMPORARY" || return 1
    chmod 0600 "$ASSET_TEMPORARY" || return 1
  fi
  [[ "$(stat_value -c '%s' "$ASSET_TEMPORARY")" == "$ASSET_BYTES" ]] || return 1
  [[ "$(sha256sum "$ASSET_TEMPORARY" | awk '{print $1}')" == "$ASSET_SHA256" ]] || return 1
}

validate_binary() {
  BINARY_TEMPORARY="$(mktemp "${TEST_ROOT}/usr/local/lib/mihomo/.mihomo-binary.XXXXXX")" || return 1
  gzip -dc -- "$ASSET_TEMPORARY" > "$BINARY_TEMPORARY" || return 1
  chmod 0755 "$BINARY_TEMPORARY" || return 1
  file -b "$BINARY_TEMPORARY" | grep -Eq '^ELF 64-bit .*x86-64.*executable' || return 1
  "$BINARY_TEMPORARY" -v 2>/dev/null | grep -Eq "${VERSION}" || return 1
}

valid_subscription() {
  local value="$1"
  [[ "$value" =~ ^https://[^[:space:]]+$ ]] || return 1
  [[ ! "$value" =~ [[:cntrl:][:space:]\"\\#\;] ]]
}

read_subscription() {
  IFS= read -r -s SUBSCRIPTION_URL < /dev/tty || return 1
  valid_subscription "$SUBSCRIPTION_URL"
}

write_subscription_config() {
  local temporary
  create_root_directory "${TEST_ROOT}/etc/mihomo" 755 || return 1
  temporary="$(mktemp "${TEST_ROOT}/etc/mihomo/.subscription-curl.XXXXXX")" || return 1
  printf 'url = %s\n' "$SUBSCRIPTION_URL" > "$temporary" || { rm -f -- "$temporary"; return 1; }
  chown root:root "$temporary" || { rm -f -- "$temporary"; return 1; }
  chmod 0600 "$temporary" || { rm -f -- "$temporary"; return 1; }
  mv -f -- "$temporary" "$CURL_CONFIG"
}

capture_baseline() {
  ROUTE_BASELINE="$(ip route show table all 2>/dev/null | sha256sum | awk '{print $1}')" || return 1
  [[ "$ROUTE_BASELINE" =~ ^[a-f0-9]{64}$ ]] || return 1
  docker inspect frame-app frame-postgres >/dev/null 2>&1 || return 1
  docker inspect gitlab >/dev/null 2>&1 || return 1
  nginx -t >/dev/null 2>&1
}

verify_baseline() {
  local route_after
  route_after="$(ip route show table all 2>/dev/null | sha256sum | awk '{print $1}')" || return 1
  [[ "$route_after" == "$ROUTE_BASELINE" ]] || return 1
  capture_baseline
}

write_evidence() {
  local temporary
  create_root_directory "$EVIDENCE_DIRECTORY" 700 || return 1
  temporary="$(mktemp "${EVIDENCE_DIRECTORY}/.stage-a.XXXXXX")" || return 1
  printf '{"status":"accepted","routeSha256":"%s"}\n' "$ROUTE_BASELINE" > "$temporary" || { rm -f -- "$temporary"; return 1; }
  chown root:root "$temporary" || { rm -f -- "$temporary"; return 1; }
  chmod 0600 "$temporary" || { rm -f -- "$temporary"; return 1; }
  mv -f -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"
}

main() {
  [[ "$(current_uid)" == 0 ]] || { printf 'mihomo-stage-a.sh must run as root\n' >&2; exit 1; }
  [[ "$#" -le 2 ]] || fail_stage_a
  local asset_argument=""
  if [[ "$#" -eq 2 ]]; then
    [[ "$1" == --asset ]] || fail_stage_a
    asset_argument="$2"
  elif [[ "$#" -eq 1 ]]; then
    fail_stage_a
  fi

  validate_snapshot || fail_stage_a
  stage_asset "$asset_argument" || fail_stage_a
  validate_binary || fail_stage_a
  create_root_directory "$RELEASE_DIRECTORY" 755 || fail_stage_a
  atomic_install "$BINARY_TEMPORARY" "$MIHOMO_BINARY" 755 || fail_stage_a
  BINARY_TEMPORARY=""
  atomic_symlink "$MIHOMO_BINARY" "$MIHOMO_LINK" || fail_stage_a
  atomic_install "$OPERATIONS_SNAPSHOT_ROOT/deploy/mihomo/config.stage-a.yaml" "$CONFIG_PATH" 644 || fail_stage_a
  atomic_install "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/frame-mihomo-refresh.sh" "$REFRESH_PATH" 755 || fail_stage_a
  for unit in mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer; do
    atomic_install "$OPERATIONS_SNAPSHOT_ROOT/deploy/systemd/$unit" "$SYSTEMD_DIRECTORY/$unit" 644 || fail_stage_a
  done
  create_root_directory "$PROVIDER_DIRECTORY" 700 || fail_stage_a
  read_subscription || fail_stage_a
  write_subscription_config || fail_stage_a
  require_root_regular "$CURL_CONFIG" 600 || fail_stage_a
  require_root_directory "$PROVIDER_DIRECTORY" 700 || fail_stage_a
  "$MIHOMO_LINK" -t -d "${TEST_ROOT}/var/lib/mihomo" -f "$CONFIG_PATH" >/dev/null 2>&1 || fail_stage_a
  capture_baseline || fail_stage_a
  "$REFRESH_PATH" >/dev/null 2>&1 || fail_stage_a
  systemctl daemon-reload >/dev/null 2>&1 || fail_stage_a
  systemctl start mihomo.service >/dev/null 2>&1 || fail_stage_a
  curl --proxy http://127.0.0.1:7890 --fail --silent --show-error --max-time 15 --output /dev/null https://apimart.ai/ >/dev/null 2>&1 || fail_stage_a
  verify_baseline || fail_stage_a
  write_evidence || fail_stage_a
}

if [[ "${MIHOMO_STAGE_A_LIBRARY:-}" != 1 ]]; then
  main "$@"
fi
