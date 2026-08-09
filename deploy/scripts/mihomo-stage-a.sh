#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

VERSION=v1.19.29
ASSET_URL=https://github.com/MetaCubeX/mihomo/releases/download/v1.19.29/mihomo-linux-amd64-compatible-v1.19.29.gz
ASSET_BYTES=17881563
ASSET_SHA256=5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094
OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases
AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-a
STAGING_ROOT=/srv/frame/releases/mihomo-routing/staging
EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-a
RELEASE_DIRECTORY=/usr/local/lib/mihomo/releases/v1.19.29
MIHOMO_BINARY=/usr/local/lib/mihomo/releases/v1.19.29/mihomo
MIHOMO_LINK=/usr/local/sbin/mihomo
CONFIG_PATH=/etc/mihomo/config.yaml
CURL_CONFIG=/etc/mihomo/subscription.curl.conf
REFRESH_PATH=/usr/local/libexec/frame-mihomo-refresh
PROVIDER_DIRECTORY=/var/lib/mihomo/providers
SYSTEMD_DIRECTORY=/etc/systemd/system
SCRIPT_DIRECTORY=""
ASSET_TEMPORARY=""
BINARY_TEMPORARY=""
SUBSCRIPTION_TEMPORARY=""
LINK_TEMPORARY=""
SNAPSHOT=""
SNAPSHOT_SHA=""
ROUTE4_BASELINE=""
ROUTE6_BASELINE=""
RULE_BASELINE=""
LISTENER_BASELINE=""
UNIT_BASELINE=""
SUBSCRIPTION_URL=""
ACCEPTED=false

fail_stage_a() { exit 1; }

reject_test_environment() { local name ignored; while IFS='=' read -r name ignored; do [[ "$name" == MIHOMO_TEST_* ]] && return 1; done < <(env); return 0; }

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

require_root_nonwritable_regular() {
  local file="$1" metadata mode
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"; (( (8#$mode & 0022) == 0 ))
}

require_safe_ancestry() {
  local directory="$1" parent
  while :; do
    require_root_directory "$directory" 755 || return 1
    [[ "$directory" == / ]] && return 0
    parent="$(dirname -- "$directory")"; [[ "$parent" != "$directory" ]] || return 1; directory="$parent"
  done
}

require_staging_ancestry() {
  local routing_root release_root frame_root
  routing_root="$(dirname -- "$STAGING_ROOT")"
  release_root="$(dirname -- "$routing_root")"
  frame_root="$(dirname -- "$release_root")"
  require_root_directory "$STAGING_ROOT" 755 &&
    require_root_directory "$routing_root" 755 &&
    require_root_directory "$release_root" 700 &&
    require_safe_ancestry "$frame_root"
}

create_root_directory() {
  local directory="$1" mode="$2" parent
  if [[ -e "$directory" || -L "$directory" ]]; then require_root_directory "$directory" "$mode"; return; fi
  parent="$(dirname -- "$directory")"; [[ "$directory" == / ]] || create_root_directory "$parent" 755 || return 1
  install -d -o root -g root -m "$mode" "$directory" && require_root_directory "$directory" "$mode"
}

atomic_install() {
  local source="$1" target="$2" mode="$3" temporary
  [[ ! -L "$target" ]] || return 1
  if [[ -e "$target" ]]; then require_root_regular "$target" "$mode" || return 1; fi
  create_root_directory "$(dirname -- "$target")" 755 || return 1
  temporary="$(mktemp "$(dirname -- "$target")/.mihomo-stage-a.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" && cmp -s -- "$source" "$temporary" && mv -T -- "$temporary" "$target" || { rm -f -- "$temporary"; return 1; }
}

hash_line() { grep -Fx "$(sha256sum "$2" | awk '{print $1}')  $1" "$SNAPSHOT/manifest.sha256" >/dev/null; }

validate_snapshot() {
  local required path expected authorized_manifest
  [[ "$SNAPSHOT_SHA" =~ ^[a-f0-9]{40}$ ]] || return 1
  SNAPSHOT="$OPERATIONS_ROOT/$SNAPSHOT_SHA"
  require_safe_ancestry "$(dirname -- "$AUTHORIZATION_ENVELOPE")" || return 1
  require_root_directory "$AUTHORIZATION_ENVELOPE" 700 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/snapshot-sha" 444 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/manifest.sha256" 444 || return 1
  IFS= read -r expected < "$AUTHORIZATION_ENVELOPE/snapshot-sha" || return 1
  [[ "$expected" == "$SNAPSHOT_SHA" ]] || return 1
  require_safe_ancestry "$SNAPSHOT" || return 1
  require_root_regular "$SNAPSHOT/candidate-sha" 444 || return 1
  require_root_regular "$SNAPSHOT/manifest.sha256" 444 || return 1
  authorized_manifest="$(sha256sum "$SNAPSHOT/manifest.sha256" | awk '{print $1}')" || return 1
  grep -Fqx "${authorized_manifest}  ${SNAPSHOT_SHA}/manifest.sha256" "$AUTHORIZATION_ENVELOPE/manifest.sha256" || return 1
  IFS= read -r expected < "$SNAPSHOT/candidate-sha" || return 1
  [[ "$expected" == "$SNAPSHOT_SHA" && "${SNAPSHOT##*/}" == "$SNAPSHOT_SHA" ]] || return 1
  (cd "$SNAPSHOT" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  for required in deploy/scripts/mihomo-stage-a.sh deploy/scripts/frame-mihomo-refresh.sh deploy/mihomo/config.stage-a.yaml deploy/systemd/mihomo.service deploy/systemd/frame-mihomo-refresh.service deploy/systemd/frame-mihomo-refresh.timer; do
    path="$SNAPSHOT/$required"; require_root_nonwritable_regular "$path" || return 1; hash_line "$required" "$path" || return 1
  done
  cmp -s -- "$SCRIPT_DIRECTORY/mihomo-stage-a.sh" "$SNAPSHOT/deploy/scripts/mihomo-stage-a.sh"
}

stage_asset() {
  local supplied="$1" resolved parent metadata
  create_root_directory /usr/local/lib/mihomo 755 || return 1
  ASSET_TEMPORARY="$(mktemp /usr/local/lib/mihomo/.mihomo-asset.XXXXXX)" || return 1
  if [[ -n "$supplied" ]]; then
    [[ -f "$supplied" && ! -L "$supplied" ]] || return 1
    resolved="$(realpath -e -- "$supplied")" || return 1
    [[ "$resolved" == "$STAGING_ROOT/"* ]] || return 1
    require_staging_ancestry || return 1
    parent="$(dirname -- "$resolved")"
    while [[ "$parent" != "$STAGING_ROOT" ]]; do require_root_directory "$parent" 755 || return 1; parent="$(dirname -- "$parent")"; done
    exec 9<"$resolved" || return 1
    metadata="$(stat -Lc '%F:%u:%g:%a' /proc/self/fd/9)" || return 1
    [[ "$metadata" =~ ^regular\ file:0:0:([0-7]{3,4})$ ]] || return 1
    (( (8#${BASH_REMATCH[1]} & 0022) == 0 )) || return 1
    dd if=/proc/self/fd/9 of="$ASSET_TEMPORARY" status=none || return 1
    exec 9<&-
  else
    curl --fail --silent --show-error --location --proto '=https' --output "$ASSET_TEMPORARY" "$ASSET_URL" >/dev/null 2>&1 || return 1
  fi
  chown root:root "$ASSET_TEMPORARY" && chmod 0600 "$ASSET_TEMPORARY" || return 1
  [[ "$(stat -c '%s' "$ASSET_TEMPORARY")" == "$ASSET_BYTES" ]] || return 1
  [[ "$(sha256sum "$ASSET_TEMPORARY" | awk '{print $1}')" == "$ASSET_SHA256" ]]
}

validate_binary() {
  local metadata
  BINARY_TEMPORARY="$(mktemp /usr/local/lib/mihomo/.mihomo-binary.XXXXXX)" || return 1
  gzip -dc -- "$ASSET_TEMPORARY" > "$BINARY_TEMPORARY" && chmod 0755 "$BINARY_TEMPORARY" || return 1
  metadata="$(file -b "$BINARY_TEMPORARY")" || return 1
  [[ "$metadata" == ELF\ 64-bit* && "$metadata" == *x86-64* && "$metadata" == *executable* ]] || return 1
  "$BINARY_TEMPORARY" -v 2>/dev/null | grep -Eq '^Mihomo Meta v1\.19\.29([[:space:]].*)?$'
}

install_binary() {
  if [[ -e "$MIHOMO_BINARY" || -L "$MIHOMO_BINARY" ]]; then
    require_root_regular "$MIHOMO_BINARY" 755 && cmp -s -- "$BINARY_TEMPORARY" "$MIHOMO_BINARY" || return 1
  else
    create_root_directory "$RELEASE_DIRECTORY" 755 || return 1
    atomic_install "$BINARY_TEMPORARY" "$MIHOMO_BINARY" 755 || return 1
  fi
  if [[ -L "$MIHOMO_LINK" ]]; then
    [[ "$(readlink -- "$MIHOMO_LINK")" == "$MIHOMO_BINARY" ]] || return 1
    [[ "$(stat -c '%F:%u:%g' "$MIHOMO_LINK")" == "symbolic link:0:0" ]] || return 1
    return 0
  fi
  [[ ! -e "$MIHOMO_LINK" ]] || return 1
  create_root_directory /usr/local/sbin 755 || return 1
  LINK_TEMPORARY="/usr/local/sbin/.mihomo-link.$$"
  ln -s -- "$MIHOMO_BINARY" "$LINK_TEMPORARY" && chown -h root:root "$LINK_TEMPORARY" && mv -T -- "$LINK_TEMPORARY" "$MIHOMO_LINK" || return 1
  LINK_TEMPORARY=""
}

valid_subscription() {
  case "$1" in
    https://*) ;;
    *) return 1 ;;
  esac
  (( ${#1} > 8 )) || return 1
  case "$1" in
    *[[:cntrl:]]*|*[[:space:]]*|*\"*|*\'*|*\\*|*\#*|*\;*) return 1 ;;
  esac
}

read_subscription() { IFS= read -r -s SUBSCRIPTION_URL < /dev/tty || return 1; valid_subscription "$SUBSCRIPTION_URL"; }

write_subscription_config() {
  create_root_directory /etc/mihomo 755 || return 1
  if [[ -e "$CURL_CONFIG" || -L "$CURL_CONFIG" ]]; then require_root_regular "$CURL_CONFIG" 600 || return 1; fi
  SUBSCRIPTION_TEMPORARY="$(mktemp /etc/mihomo/.subscription.XXXXXX)" || return 1
  printf 'url = %s\nuser-agent = clash.meta\n' "$SUBSCRIPTION_URL" > "$SUBSCRIPTION_TEMPORARY"
  chown root:root "$SUBSCRIPTION_TEMPORARY" && chmod 0600 "$SUBSCRIPTION_TEMPORARY" && mv -T -- "$SUBSCRIPTION_TEMPORARY" "$CURL_CONFIG" || return 1
  SUBSCRIPTION_TEMPORARY=""
}

hash_command() { local output; output="$("$@" 2>/dev/null)" || return 1; printf '%s\n' "$output" | sha256sum | awk '{print $1}'; }
baseline_ready() {
  [[ "$ROUTE4_BASELINE" =~ ^[a-f0-9]{64}$ ]] &&
    [[ "$ROUTE6_BASELINE" =~ ^[a-f0-9]{64}$ ]] &&
    [[ "$RULE_BASELINE" =~ ^[a-f0-9]{64}$ ]] &&
    [[ "$LISTENER_BASELINE" =~ ^[a-f0-9]{64}$ ]] &&
    [[ "$UNIT_BASELINE" =~ ^[a-f0-9]{64}$ ]]
}
verify_health() {
  local frame_states gitlab_state
  frame_states="$(docker inspect --format '{{.Name}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-app frame-postgres 2>/dev/null)" || return 1
  [[ "$frame_states" == $'/frame-app healthy\n/frame-postgres healthy' ]] || return 1
  gitlab_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' gitlab 2>/dev/null)" || return 1
  [[ "$gitlab_state" == healthy ]] || return 1
  systemctl is-active --quiet nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1
}
capture_baseline() {
  ROUTE4_BASELINE="$(hash_command ip -4 route show table all)" || return 1
  ROUTE6_BASELINE="$(hash_command ip -6 route show table all)" || return 1
  RULE_BASELINE="$(hash_command ip rule show)" || return 1
  LISTENER_BASELINE="$(hash_command ss -lntup)" || return 1
  UNIT_BASELINE="$(hash_command systemctl show -p ActiveState -p UnitFileState --value mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer)" || return 1
  baseline_ready && verify_health
}
verify_network_baseline() {
  [[ "$(hash_command ip -4 route show table all)" == "$ROUTE4_BASELINE" ]] &&
    [[ "$(hash_command ip -6 route show table all)" == "$ROUTE6_BASELINE" ]] &&
    [[ "$(hash_command ip rule show)" == "$RULE_BASELINE" ]]
}
verify_baseline() {
  verify_network_baseline &&
    [[ "$(hash_command ss -lntup)" == "$LISTENER_BASELINE" ]] &&
    [[ "$(hash_command systemctl show -p ActiveState -p UnitFileState --value mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer)" == "$UNIT_BASELINE" ]] &&
    verify_health
}
validate_stage_a_config() {
  awk '
    /^[[:space:]]*#/ { next }
    /^mixed-port:[[:space:]]*7890[[:space:]]*$/ { mixed++ }
    /^allow-lan:[[:space:]]*false[[:space:]]*$/ { lan++ }
    /^bind-address:[[:space:]]*127[.]0[.]0[.]1[[:space:]]*$/ { bind++ }
    /^tun:[[:space:]]*$/ { tun++; in_tun=1; next }
    /^[^[:space:]]/ { in_tun=0 }
    in_tun && /^[[:space:]]+enable:[[:space:]]*false[[:space:]]*$/ { tun_off++ }
    /^[[:space:]]*(external-controller|secret|port|socks-port|redir-port|tproxy-port|listen|auto-route|auto-redirect):/ { bad=1 }
    END { exit !(mixed == 1 && lan == 1 && bind == 1 && tun == 1 && tun_off == 1 && !bad) }
  ' "$CONFIG_PATH"
}
verify_no_tun() { local links; links="$(ip -o link show type tun 2>/dev/null)" || return 1; [[ -z "$links" ]]; }
verify_live_boundary() {
  local listeners line tcp_loopback=0 udp_loopback=0 forbidden=0
  listeners="$(ss -lntup 2>/dev/null)" || return 1
  while IFS= read -r line; do
    [[ "$line" == *mihomo* ]] || continue
    if [[ "$line" =~ ^tcp[[:space:]]+LISTEN.*[[:space:]]127[.]0[.]0[.]1:7890[[:space:]].*mihomo ]]; then
      ((tcp_loopback += 1))
    elif [[ "$line" =~ ^udp[[:space:]]+UNCONN.*[[:space:]]127[.]0[.]0[.]1:7890[[:space:]].*mihomo ]]; then
      ((udp_loopback += 1))
    elif [[ "$line" =~ ^udp[[:space:]]+UNCONN ]]; then
      : # Provider probes use ephemeral outbound UDP sockets; config validation owns ingress policy.
    else
      ((forbidden += 1))
    fi
  done <<< "$listeners"
  [[ "$tcp_loopback" == 1 && "$udp_loopback" == 1 && "$forbidden" == 0 ]] && verify_no_tun && verify_network_baseline
}
ensure_stopped_disabled() {
  local unit status=0 active enabled expected
  for unit in mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer; do
    systemctl stop "$unit" >/dev/null 2>&1 || status=1
    systemctl disable "$unit" >/dev/null 2>&1 || status=1
    active="$(systemctl show --property=ActiveState --value "$unit" 2>/dev/null)" || status=1
    enabled="$(systemctl show --property=UnitFileState --value "$unit" 2>/dev/null)" || status=1
    expected=disabled
    [[ "$unit" == frame-mihomo-refresh.service ]] && expected=static
    [[ "$active" == inactive ]] || status=1
    [[ "$enabled" == "$expected" ]] || status=1
  done
  return "$status"
}
write_evidence() { local status="$1" temporary; create_root_directory "$EVIDENCE_DIRECTORY" 700 || return 1; temporary="$(mktemp "$EVIDENCE_DIRECTORY/.stage-a.XXXXXX")" || return 1; printf '{"status":"%s","route4Sha256":"%s","route6Sha256":"%s","rulesSha256":"%s"}\n' "$status" "$ROUTE4_BASELINE" "$ROUTE6_BASELINE" "$RULE_BASELINE" > "$temporary"; chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"; }

cleanup() {
  local status="$?" listener
  trap - EXIT
  ensure_stopped_disabled || status=1
  listener="$(ss -lntup 2>/dev/null)" || status=1
  [[ "$listener" != *mihomo* ]] || status=1
  verify_no_tun || status=1
  if baseline_ready; then verify_baseline || status=1; fi
  rm -f -- "${ASSET_TEMPORARY:-}" "${BINARY_TEMPORARY:-}" "${SUBSCRIPTION_TEMPORARY:-}" "${LINK_TEMPORARY:-}" >/dev/null 2>&1 || status=1
  if [[ "$status" == 0 && "$ACCEPTED" == true ]]; then write_evidence accepted >/dev/null 2>&1 || status=1; else write_evidence failed >/dev/null 2>&1 || status=1; fi
  exit "$status"
}

main() {
  SCRIPT_DIRECTORY="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)" || fail_stage_a
  reject_test_environment || fail_stage_a; [[ "$(id -u)" == 0 ]] || fail_stage_a
  [[ "$#" == 2 || "$#" == 4 ]] || fail_stage_a; [[ "$1" == --snapshot-sha && "$2" =~ ^[a-f0-9]{40}$ ]] || fail_stage_a; SNAPSHOT_SHA="$2"; local asset=""
  if [[ "$#" == 4 ]]; then [[ "$3" == --asset ]] || fail_stage_a; asset="$4"; fi
  validate_snapshot || fail_stage_a; stage_asset "$asset" || fail_stage_a; validate_binary || fail_stage_a; install_binary || fail_stage_a
  atomic_install "$SNAPSHOT/deploy/mihomo/config.stage-a.yaml" "$CONFIG_PATH" 644 || fail_stage_a; atomic_install "$SNAPSHOT/deploy/scripts/frame-mihomo-refresh.sh" "$REFRESH_PATH" 755 || fail_stage_a
  local unit; for unit in mihomo.service frame-mihomo-refresh.service frame-mihomo-refresh.timer; do atomic_install "$SNAPSHOT/deploy/systemd/$unit" "$SYSTEMD_DIRECTORY/$unit" 644 || fail_stage_a; done
  create_root_directory "$PROVIDER_DIRECTORY" 700 || fail_stage_a
  ensure_stopped_disabled || fail_stage_a
  validate_stage_a_config || fail_stage_a
  capture_baseline || fail_stage_a
  read_subscription || fail_stage_a
  write_subscription_config || fail_stage_a
  "$REFRESH_PATH" >/dev/null 2>&1 || fail_stage_a
  "$MIHOMO_LINK" -t -d /var/lib/mihomo -f "$CONFIG_PATH" >/dev/null 2>&1 || fail_stage_a
  systemctl daemon-reload >/dev/null 2>&1 || fail_stage_a
  systemctl start mihomo.service >/dev/null 2>&1 || fail_stage_a
  verify_live_boundary || fail_stage_a; getent ahosts api.apimart.ai >/dev/null 2>&1 || fail_stage_a; openssl s_client -proxy 127.0.0.1:7890 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || fail_stage_a; verify_live_boundary || fail_stage_a; verify_health || fail_stage_a; ACCEPTED=true
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if (trap cleanup EXIT; main "$@") >/dev/null 2>&1; then
    exit 0
  fi
  printf 'MIHOMO_STAGE_A_FAILED\n' >&2
  exit 1
fi
