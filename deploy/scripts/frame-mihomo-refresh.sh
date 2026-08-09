#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

TEST_ROOT="${MIHOMO_TEST_ROOT:-}"
CURL_CONFIG="${TEST_ROOT}/etc/mihomo/subscription.curl.conf"
PROVIDER_DIRECTORY="${TEST_ROOT}/var/lib/mihomo/providers"
PROVIDER_CACHE="${PROVIDER_DIRECTORY}/subscription.yaml"
MIHOMO_BINARY="${TEST_ROOT}/usr/local/sbin/mihomo"
DOWNLOAD=""
VALIDATION_CONFIG=""

cleanup() {
  rm -f -- "${DOWNLOAD:-}" "${VALIDATION_CONFIG:-}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail_refresh() {
  printf 'MIHOMO_SUBSCRIPTION_REFRESH_FAILED\n' >&2
  exit 1
}

current_uid() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then printf '%s\n' "${MIHOMO_TEST_UID:-0}"; else id -u; fi
}

stat_value() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then "${MIHOMO_TEST_STAT:?}" "$@"; else stat "$@"; fi
}

own_root() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then return 0; else chown root:root "$@"; fi
}

run_curl() {
  if [[ "${MIHOMO_TEST_MODE:-}" == 1 ]]; then "${MIHOMO_TEST_CURL:?}" "$@"; else curl "$@"; fi
}

require_root_directory() {
  local directory="$1" mode="$2"
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  [[ "$(realpath -e -- "$directory")" == "$directory" ]] || return 1
  [[ "$(stat_value -c '%u:%g:%a' "$directory")" == "0:0:${mode}" ]]
}

require_root_regular() {
  local file="$1" mode="$2"
  [[ -f "$file" && ! -L "$file" ]] || return 1
  [[ "$(stat_value -c '%u:%g:%a' "$file")" == "0:0:${mode}" ]]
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

validate_provider() {
  [[ -s "$DOWNLOAD" ]] || return 1
  VALIDATION_CONFIG="$(mktemp "${PROVIDER_DIRECTORY}/.mihomo-provider-config.XXXXXX")" || return 1
  cat > "$VALIDATION_CONFIG" <<EOF
proxy-providers:
  subscription:
    type: file
    path: ${DOWNLOAD}
proxy-groups:
  - name: Validation
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,DIRECT
EOF
  "$MIHOMO_BINARY" -t -f "$VALIDATION_CONFIG" >/dev/null 2>&1
}

main() {
  [[ "$(current_uid)" == 0 ]] || fail_refresh
  require_safe_ancestry "${TEST_ROOT}/etc/mihomo" || fail_refresh
  require_safe_ancestry "${TEST_ROOT}/var/lib/mihomo" || fail_refresh
  require_root_directory "$PROVIDER_DIRECTORY" 700 || fail_refresh
  require_root_regular "$CURL_CONFIG" 600 || fail_refresh
  [[ ! -L "$PROVIDER_CACHE" ]] || fail_refresh

  DOWNLOAD="$(mktemp "${PROVIDER_DIRECTORY}/.subscription.XXXXXX")" || fail_refresh
  own_root "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  chmod 0600 "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  run_curl --config "$CURL_CONFIG" --fail --silent --show-error --location --proto '=https' --output "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  validate_provider || fail_refresh
  own_root "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  chmod 0600 "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  mv -f -- "$DOWNLOAD" "$PROVIDER_CACHE" || fail_refresh
  DOWNLOAD=""
}

main "$@"
