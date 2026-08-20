#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

CURL_CONFIG=/etc/mihomo/subscription.curl.conf
PROVIDER_DIRECTORY=/var/lib/mihomo/providers
PROVIDER_CACHE=/var/lib/mihomo/providers/subscription.yaml
MIHOMO_BINARY=/usr/local/sbin/mihomo
MIHOMO_SUBSCRIPTION_LOCK=/run/lock/frame-mihomo-subscription.lock
RAW_DOWNLOAD=""
DOWNLOAD=""
VALIDATION_CONFIG=""

cleanup() {
  rm -f -- "${RAW_DOWNLOAD:-}" "${DOWNLOAD:-}" "${VALIDATION_CONFIG:-}" >/dev/null 2>&1 || true
}

fail_refresh() {
  exit 1
}

reject_test_environment() {
  local name ignored
  while IFS='=' read -r name ignored; do [[ "$name" == MIHOMO_TEST_* ]] && return 1; done < <(env)
  return 0
}

require_root_directory() {
  local directory="$1" mode="$2"
  [[ -d "$directory" && ! -L "$directory" ]] || return 1
  [[ "$(realpath -e -- "$directory")" == "$directory" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$directory")" == "0:0:${mode}" ]]
}

require_root_regular() {
  local file="$1" mode="$2"
  [[ -f "$file" && ! -L "$file" ]] || return 1
  [[ "$(stat -c '%u:%g:%a' "$file")" == "0:0:${mode}" ]]
}

acquire_subscription_lock() {
  if [[ -e "$MIHOMO_SUBSCRIPTION_LOCK" || -L "$MIHOMO_SUBSCRIPTION_LOCK" ]]; then require_root_regular "$MIHOMO_SUBSCRIPTION_LOCK" 600 || return 1; fi
  exec 9>"$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  chown root:root "$MIHOMO_SUBSCRIPTION_LOCK" && chmod 0600 "$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  flock --exclusive --nonblock 9
}

require_safe_ancestry() {
  local directory="$1" parent
  while :; do
    require_root_directory "$directory" 755 || return 1
    [[ "$directory" == / ]] && return 0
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
  "$MIHOMO_BINARY" -t -d /var/lib/mihomo -f "$VALIDATION_CONFIG" >/dev/null 2>&1
}

normalize_provider() {
  DOWNLOAD="$(mktemp "${PROVIDER_DIRECTORY}/.subscription.XXXXXX")" || return 1
  chown root:root "$DOWNLOAD" && chmod 0600 "$DOWNLOAD" || return 1
  /usr/bin/awk '
    /^proxies:[[:space:]]*\[/ && !found { found=1; print; exit }
    /^proxies:[[:space:]]*$/ && !found { found=1; inside=1; print; next }
    inside && /^[^[:space:]#][^:]*:/ { exit }
    inside { print }
    END { if (!found) exit 1 }
  ' "$RAW_DOWNLOAD" > "$DOWNLOAD" || return 1
  rm -f -- "$RAW_DOWNLOAD" || return 1
  RAW_DOWNLOAD=""
}

main() {
  reject_test_environment || fail_refresh
  [[ "$(id -u)" == 0 ]] || fail_refresh
  acquire_subscription_lock || fail_refresh
  require_safe_ancestry /etc/mihomo || fail_refresh
  require_safe_ancestry /var/lib/mihomo || fail_refresh
  require_root_directory "$PROVIDER_DIRECTORY" 700 || fail_refresh
  require_root_regular "$CURL_CONFIG" 600 || fail_refresh
  if [[ -e "$PROVIDER_CACHE" || -L "$PROVIDER_CACHE" ]]; then require_root_regular "$PROVIDER_CACHE" 600 || fail_refresh; fi

  RAW_DOWNLOAD="$(mktemp "${PROVIDER_DIRECTORY}/.subscription-download.XXXXXX")" || fail_refresh
  chown root:root "$RAW_DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  chmod 0600 "$RAW_DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  curl --config "$CURL_CONFIG" --fail --silent --show-error --location --proto '=https' --output "$RAW_DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  normalize_provider || fail_refresh
  validate_provider || fail_refresh
  chown root:root "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  chmod 0600 "$DOWNLOAD" >/dev/null 2>&1 || fail_refresh
  mv -T -- "$DOWNLOAD" "$PROVIDER_CACHE" >/dev/null 2>&1 || fail_refresh
  DOWNLOAD=""
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if (trap cleanup EXIT; main "$@") >/dev/null 2>&1; then
    exit 0
  fi
  printf 'MIHOMO_SUBSCRIPTION_REFRESH_FAILED\n' >&2
  exit 1
fi
