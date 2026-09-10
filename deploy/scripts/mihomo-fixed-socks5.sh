#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases
AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-a
SNAPSHOT=""
SNAPSHOT_SHA=""
CONFIG_PATH=/etc/mihomo/config.yaml
PROVIDER_DIRECTORY=/var/lib/mihomo/providers
PROVIDER_CACHE=$PROVIDER_DIRECTORY/subscription.yaml
MIHOMO_BINARY=/usr/local/sbin/mihomo
MIHOMO_SERVICE=mihomo.service
REFRESH_TIMER=frame-mihomo-refresh.timer
LOCK_PATH=/run/lock/frame-mihomo-subscription.lock
EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-a
SERVER="" PORT="" USERNAME="" PASSWORD=""
PROVIDER_BACKUP="" PROVIDER_TEMP="" EVIDENCE_TEMP=""
STARTED=false

fail() { exit 1; }

cleanup() {
  local status="$?"
  trap - EXIT
  if [[ "$STARTED" == true ]]; then
    systemctl stop "$MIHOMO_SERVICE" >/dev/null 2>&1 || status=1
    STARTED=false
  fi
  systemctl disable "$MIHOMO_SERVICE" >/dev/null 2>&1 || status=1
  if [[ "$status" != 0 && -n "$PROVIDER_BACKUP" && -f "$PROVIDER_BACKUP" ]]; then
    mv -T -- "$PROVIDER_BACKUP" "$PROVIDER_CACHE" >/dev/null 2>&1 || status=1
    PROVIDER_BACKUP=""
  fi
  rm -f -- "$PROVIDER_TEMP" "$PROVIDER_BACKUP" "$EVIDENCE_TEMP" >/dev/null 2>&1 || status=1
  SERVER="" PORT="" USERNAME="" PASSWORD=""
  exit "$status"
}
trap cleanup EXIT

require_root_regular() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]
}

require_root_directory() {
  [[ -d "$1" && ! -L "$1" && "$(realpath -e -- "$1")" == "$1" &&
    "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]
}

validate_snapshot() {
  local manifest_digest
  [[ "$SNAPSHOT_SHA" =~ ^[a-f0-9]{40}$ ]] || return 1
  SNAPSHOT="$OPERATIONS_ROOT/$SNAPSHOT_SHA"
  require_root_directory "$(dirname "$AUTHORIZATION_ENVELOPE")" 755 || return 1
  require_root_directory "$AUTHORIZATION_ENVELOPE" 700 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/snapshot-sha" 444 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/manifest.sha256" 444 || return 1
  [[ "$(<"$AUTHORIZATION_ENVELOPE/snapshot-sha")" == "$SNAPSHOT_SHA" ]] || return 1
  require_root_regular "$SNAPSHOT/manifest.sha256" 444 || return 1
  manifest_digest="$(sha256sum "$SNAPSHOT/manifest.sha256" | awk '{print $1}')" || return 1
  grep -Fqx "$manifest_digest  $SNAPSHOT_SHA/manifest.sha256" "$AUTHORIZATION_ENVELOPE/manifest.sha256" || return 1
  (cd "$SNAPSHOT" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  require_root_regular "$SNAPSHOT/deploy/mihomo/config.stage-a.yaml" 644 || return 1
  require_root_regular "$SNAPSHOT/deploy/scripts/mihomo-fixed-socks5.sh" 755 || return 1
  cmp -s -- "$SNAPSHOT/deploy/scripts/mihomo-fixed-socks5.sh" "${BASH_SOURCE[0]}"
}

acquire_lock() {
  if [[ -e "$LOCK_PATH" || -L "$LOCK_PATH" ]]; then require_root_regular "$LOCK_PATH" 600 || return 1; fi
  exec 9>"$LOCK_PATH" || return 1
  chown root:root "$LOCK_PATH" && chmod 0600 "$LOCK_PATH" && flock --exclusive --nonblock 9
}

valid_server() {
  [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]]
}

valid_port() { [[ "$1" =~ ^[0-9]{1,5}$ && "$1" -ge 1 && "$1" -le 65535 ]]; }

valid_secret() { [[ -n "$1" && "$1" != *$'\n'* && "$1" != *$'\r'* && "$1" != *$'\t'* ]]; }

read_credentials() {
  printf 'SOCKS5 server: ' > /dev/tty
  IFS= read -r -s SERVER < /dev/tty || return 1; printf '\n' > /dev/tty
  printf 'SOCKS5 port: ' > /dev/tty
  IFS= read -r -s PORT < /dev/tty || return 1; printf '\n' > /dev/tty
  printf 'SOCKS5 username: ' > /dev/tty
  IFS= read -r -s USERNAME < /dev/tty || return 1; printf '\n' > /dev/tty
  printf 'SOCKS5 password: ' > /dev/tty
  IFS= read -r -s PASSWORD < /dev/tty || return 1; printf '\n' > /dev/tty
  valid_server "$SERVER" && valid_port "$PORT" && valid_secret "$USERNAME" && valid_secret "$PASSWORD"
}

yaml_quote() {
  local value="$1"
  value="${value//\'/\'\'}"
  printf "'%s'" "$value"
}

write_provider() {
  PROVIDER_TEMP="$(mktemp "$PROVIDER_DIRECTORY/.fixed-socks5.XXXXXX")" || return 1
  chown root:root "$PROVIDER_TEMP" && chmod 0600 "$PROVIDER_TEMP" || return 1
  {
    printf 'proxies:\n'
    printf '  - name: apimart-fixed-socks5\n'
    printf '    type: socks5\n'
    printf '    server: '; yaml_quote "$SERVER"; printf '\n'
    printf '    port: %s\n' "$PORT"
    printf '    username: '; yaml_quote "$USERNAME"; printf '\n'
    printf '    password: '; yaml_quote "$PASSWORD"; printf '\n'
    printf '    udp: false\n'
  } > "$PROVIDER_TEMP"
}

validate_and_publish() {
  "$MIHOMO_BINARY" -t -d /var/lib/mihomo -f "$CONFIG_PATH" >/dev/null 2>&1 || return 1
  if [[ -e "$PROVIDER_CACHE" || -L "$PROVIDER_CACHE" ]]; then
    require_root_regular "$PROVIDER_CACHE" 600 || return 1
    PROVIDER_BACKUP="$(mktemp "$PROVIDER_DIRECTORY/.provider-backup.XXXXXX")" || return 1
    chown root:root "$PROVIDER_BACKUP" && chmod 0600 "$PROVIDER_BACKUP" || return 1
    cp --preserve=mode,ownership -- "$PROVIDER_CACHE" "$PROVIDER_BACKUP" || return 1
  fi
  mv -T -- "$PROVIDER_TEMP" "$PROVIDER_CACHE" || return 1
  PROVIDER_TEMP=""
  "$MIHOMO_BINARY" -t -d /var/lib/mihomo -f "$CONFIG_PATH" >/dev/null 2>&1 || return 1
}

verify_loopback_tls() {
  systemctl start "$MIHOMO_SERVICE" || return 1
  STARTED=true
  systemctl is-active --quiet "$MIHOMO_SERVICE" || return 1
  timeout 30 openssl s_client -proxy 127.0.0.1:7890 -connect api.apimart.ai:443 \
    -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null |
    grep -Fq 'Verification: OK'
}

write_evidence() {
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" || return 1
  EVIDENCE_TEMP="$(mktemp "$EVIDENCE_DIRECTORY/.stage-a-fixed.XXXXXX")" || return 1
  printf '{"status":"accepted","route":"fixed-socks5"}\n' > "$EVIDENCE_TEMP"
  chown root:root "$EVIDENCE_TEMP" && chmod 0600 "$EVIDENCE_TEMP" &&
    mv -T -- "$EVIDENCE_TEMP" "$EVIDENCE_DIRECTORY/latest.json"
  EVIDENCE_TEMP=""
}

main() {
  [[ "$(id -u)" == 0 && "$#" == 2 && "$1" == --snapshot-sha ]] || fail
  SNAPSHOT_SHA="$2"
  validate_snapshot || fail
  require_root_regular "$CONFIG_PATH" 644 || fail
  require_root_directory "$PROVIDER_DIRECTORY" 700 || fail
  local mihomo_binary_real
  mihomo_binary_real="$(realpath -e -- "$MIHOMO_BINARY")" || fail
  require_root_regular "$mihomo_binary_real" 755 || fail
  [[ "$(systemctl is-active "$MIHOMO_SERVICE" 2>/dev/null || true)" == inactive ]] || fail
  [[ -z "$(ip -o link show type tun 2>/dev/null || true)" ]] || fail
  acquire_lock || fail
  read_credentials || fail
  write_provider || fail
  validate_and_publish || fail
  verify_loopback_tls || fail
  systemctl stop "$MIHOMO_SERVICE" || fail
  STARTED=false
  systemctl disable "$MIHOMO_SERVICE" >/dev/null 2>&1 || fail
  write_evidence || fail
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if main "$@" >/dev/null 2>&1; then
    exit 0
  fi
  printf 'MIHOMO_FIXED_SOCKS5_FAILED\n' >&2
  exit 1
fi
