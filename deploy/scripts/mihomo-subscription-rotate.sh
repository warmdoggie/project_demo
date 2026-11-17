#!/usr/bin/env bash
set -Eeuo pipefail
PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
CURL_CONFIG=/etc/mihomo/subscription.curl.conf
PROVIDER_DIRECTORY=/var/lib/mihomo/providers
PROVIDER_CACHE=$PROVIDER_DIRECTORY/subscription.yaml
ACTIVE_CONFIG=/etc/mihomo/config.yaml
MIHOMO_BINARY=/usr/local/sbin/mihomo
REFRESH_TIMER=frame-mihomo-refresh.timer
REFRESH_SERVICE=frame-mihomo-refresh.service
MIHOMO_SUBSCRIPTION_LOCK=/run/lock/frame-mihomo-subscription.lock
OPERATIONS_RELEASES=/usr/local/lib/frame-operations/releases
SNAPSHOT="" SNAPSHOT_SHA="" SUBSCRIPTION_URL=""
ACTIVE_STAGE_B_SNAPSHOT=""
CURL_TEMPORARY="" RAW_DOWNLOAD="" DOWNLOAD="" VALIDATION_CONFIG="" CURL_BACKUP="" PROVIDER_BACKUP=""
TIMER_ENABLED=false TIMER_ACTIVE=false TIMER_PAUSED=false PUBLISHED=false
cleanup() {
  SUBSCRIPTION_URL=""
  rm -f -- "${CURL_TEMPORARY:-}" "${RAW_DOWNLOAD:-}" "${DOWNLOAD:-}" "${VALIDATION_CONFIG:-}" >/dev/null 2>&1 || true
  if [[ "$PUBLISHED" == false ]]; then rm -f -- "${CURL_BACKUP:-}" "${PROVIDER_BACKUP:-}" >/dev/null 2>&1 || true; fi
}
require_root_directory() { [[ -d "$1" && ! -L "$1" && "$(realpath -e -- "$1")" == "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]; }
require_root_regular() { [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]; }
require_root_nonwritable_regular() {
  local file="$1" metadata mode
  [[ -f "$file" && ! -L "$file" ]] || return 1
  metadata="$(stat -c '%u:%g:%a' "$file")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  (( (8#$mode & 0022) == 0 ))
}
acquire_subscription_lock() {
  if [[ -e "$MIHOMO_SUBSCRIPTION_LOCK" || -L "$MIHOMO_SUBSCRIPTION_LOCK" ]]; then require_root_regular "$MIHOMO_SUBSCRIPTION_LOCK" 600 || return 1; fi
  exec 9>"$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  chown root:root "$MIHOMO_SUBSCRIPTION_LOCK" && chmod 0600 "$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  flock --exclusive --nonblock 9
}
validate_snapshot_directory() {
  local directory="$1" candidate="${1##*/}" line path config_recorded=false
  [[ "$candidate" =~ ^[a-f0-9]{40}$ && "$directory" == "$OPERATIONS_RELEASES/$candidate" ]] || return 1
  require_root_directory "$directory" 755 && require_root_regular "$directory/candidate-sha" 444 && require_root_regular "$directory/manifest.sha256" 444 || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  while IFS= read -r line; do
    [[ "$line" =~ ^[a-f0-9]{64}[[:space:]][[:space:]](.+)$ ]] || { printf 'invalid manifest path' >/dev/null; return 1; }
    path="${BASH_REMATCH[1]}"
    [[ "$path" != /* && "$path" != ../* && "$path" != *'/../'* && "$path" != *'/./'* && "$path" != */ ]] || { printf 'unsafe manifest path' >/dev/null; return 1; }
    require_root_nonwritable_regular "$directory/$path" || return 1
    [[ "$path" == deploy/mihomo/config.stage-b.yaml ]] && config_recorded=true
  done < "$directory/manifest.sha256"
  [[ "$config_recorded" == true && "$(<"$directory/candidate-sha")" == "$candidate" ]] || return 1
  (cd "$directory" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  require_root_regular "$directory/deploy/mihomo/config.stage-b.yaml" 644
}
validate_snapshot() {
  [[ "$SNAPSHOT_SHA" =~ ^[a-f0-9]{40}$ && "$SNAPSHOT" == "$OPERATIONS_RELEASES/$SNAPSHOT_SHA" ]] || return 1
  validate_snapshot_directory "$SNAPSHOT"
}
validate_active_stage_b() {
  local candidate_config candidate_snapshot matched=false
  require_root_regular "$ACTIVE_CONFIG" 644 || return 1
  for candidate_config in "$OPERATIONS_RELEASES"/*/deploy/mihomo/config.stage-b.yaml; do
    candidate_snapshot="${candidate_config%/deploy/mihomo/config.stage-b.yaml}"
    validate_snapshot_directory "$candidate_snapshot" || continue
    if cmp -s -- "$candidate_config" "$ACTIVE_CONFIG"; then ACTIVE_STAGE_B_SNAPSHOT="$candidate_snapshot"; matched=true; break; fi
  done
  [[ "$matched" == true ]] && systemctl is-active --quiet mihomo.service &&
    require_root_directory /etc/mihomo 755 && require_root_directory /var/lib/mihomo 755 && require_root_directory "$PROVIDER_DIRECTORY" 700 &&
    require_root_regular "$CURL_CONFIG" 600 && require_root_regular "$PROVIDER_CACHE" 600
}
pause_refresh_timer() {
  local enabled active
  enabled="$(systemctl is-enabled "$REFRESH_TIMER" 2>/dev/null || true)"; active="$(systemctl is-active "$REFRESH_TIMER" 2>/dev/null || true)"
  [[ "$enabled" == enabled || "$enabled" == disabled ]] && [[ "$active" == active || "$active" == inactive ]] || return 1
  [[ "$enabled" == enabled ]] && TIMER_ENABLED=true; [[ "$active" == active ]] && TIMER_ACTIVE=true
  systemctl stop -- "$REFRESH_TIMER" && TIMER_PAUSED=true && systemctl stop -- "$REFRESH_SERVICE" || return 1
  [[ "$(systemctl is-active "$REFRESH_SERVICE" 2>/dev/null || true)" == inactive ]]
}
valid_subscription() { [[ "$1" == https://* && ${#1} -gt 8 ]] || return 1; case "$1" in *[[:cntrl:]]*|*[[:space:]]*|*\"*|*\'*|*\\*|*\#*|*\;*) return 1 ;; esac; }
read_subscription() { IFS= read -r -s SUBSCRIPTION_URL < /dev/tty || return 1; valid_subscription "$SUBSCRIPTION_URL"; }
stage_subscription_config() {
  CURL_TEMPORARY="$(mktemp /etc/mihomo/.subscription-rotate.XXXXXX)" || return 1
  printf 'url = %s\nuser-agent = clash.meta\n' "$SUBSCRIPTION_URL" > "$CURL_TEMPORARY" || return 1
  SUBSCRIPTION_URL=""; chown root:root "$CURL_TEMPORARY" && chmod 0600 "$CURL_TEMPORARY"
}
download_provider() {
  RAW_DOWNLOAD="$(mktemp "$PROVIDER_DIRECTORY/.subscription-download.XXXXXX")" || return 1
  chown root:root "$RAW_DOWNLOAD" && chmod 0600 "$RAW_DOWNLOAD" || return 1
  curl --config "$CURL_TEMPORARY" --fail --silent --show-error --location --proto '=https' --output "$RAW_DOWNLOAD" >/dev/null 2>&1
}
normalize_provider() {
  DOWNLOAD="$(mktemp "$PROVIDER_DIRECTORY/.subscription-rotate.XXXXXX")" || return 1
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
validate_provider() {
  [[ -s "$DOWNLOAD" ]] || return 1; VALIDATION_CONFIG="$(mktemp "$PROVIDER_DIRECTORY/.rotation-validation.XXXXXX")" || return 1
  printf 'proxy-providers:\n  subscription:\n    type: file\n    path: %s\nproxy-groups:\n  - name: Validation\n    type: select\n    proxies: [DIRECT]\nrules: ["MATCH,DIRECT"]\n' "$DOWNLOAD" > "$VALIDATION_CONFIG"
  "$MIHOMO_BINARY" -t -d /var/lib/mihomo -f "$VALIDATION_CONFIG" >/dev/null 2>&1
}
publish_subscription() {
  CURL_BACKUP="$(mktemp /etc/mihomo/.subscription-backup.XXXXXX)" || return 1
  PROVIDER_BACKUP="$(mktemp "$PROVIDER_DIRECTORY/.provider-backup.XXXXXX")" || return 1
  cp --preserve=mode,ownership -- "$CURL_CONFIG" "$CURL_BACKUP" && cp --preserve=mode,ownership -- "$PROVIDER_CACHE" "$PROVIDER_BACKUP" || return 1
  mv -T -- "$CURL_TEMPORARY" "$CURL_CONFIG" || return 1; CURL_TEMPORARY=""; PUBLISHED=true
  mv -T -- "$DOWNLOAD" "$PROVIDER_CACHE" || return 1; DOWNLOAD=""
}
restart_mihomo() { systemctl restart mihomo.service && systemctl is-active --quiet mihomo.service; }
verify_rotation() {
  validate_snapshot_directory "$ACTIVE_STAGE_B_SNAPSHOT" || return 1
  cmp -s -- "$ACTIVE_STAGE_B_SNAPSHOT/deploy/mihomo/config.stage-b.yaml" "$ACTIVE_CONFIG" && [[ -n "$(ip -o link show type tun 2>/dev/null)" ]] || return 1
  ! ss -lntup 2>/dev/null | grep -E 'mihomo.*(0\.0\.0\.0|\[::\]):' || return 1
  timeout 30 openssl s_client -proxy 127.0.0.1:7890 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK'
}
rollback_publication() {
  [[ "$PUBLISHED" == true ]] || return 0
  mv -T -- "$CURL_BACKUP" "$CURL_CONFIG" || return 1; CURL_BACKUP=""
  mv -T -- "$PROVIDER_BACKUP" "$PROVIDER_CACHE" || return 1; PROVIDER_BACKUP=""; PUBLISHED=false
  systemctl restart mihomo.service && systemctl is-active --quiet mihomo.service
}
restore_refresh_timer() {
  [[ "$TIMER_PAUSED" == true ]] || return 0
  if [[ "$TIMER_ENABLED" == true ]]; then systemctl enable "$REFRESH_TIMER" >/dev/null 2>&1; else systemctl disable "$REFRESH_TIMER" >/dev/null 2>&1; fi || return 1
  if [[ "$TIMER_ACTIVE" == true ]]; then systemctl start "$REFRESH_TIMER"; else systemctl stop -- "$REFRESH_TIMER"; fi || return 1
  TIMER_PAUSED=false
}
commit_publication() { PUBLISHED=false; }
finalize_publication() { rm -f -- "$CURL_BACKUP" "$PROVIDER_BACKUP" >/dev/null 2>&1 || true; }
fail_rotation() {
  rollback_publication && restore_refresh_timer
}
main() {
  [[ "$(id -u)" == 0 && "$#" -eq 2 && "$1" == --snapshot-sha ]] || return 1
  SNAPSHOT_SHA="$2"; SNAPSHOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || return 1
  acquire_subscription_lock || return 1
  validate_snapshot || return 1
  validate_active_stage_b || return 1
  pause_refresh_timer || return 1
  read_subscription || return 1
  stage_subscription_config || return 1
  download_provider || return 1
  normalize_provider || return 1
  validate_provider || return 1
  publish_subscription || return 1
  restart_mihomo || return 1
  verify_rotation || return 1
  restore_refresh_timer || return 1
  commit_publication
  finalize_publication
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  trap cleanup EXIT
  if main "$@" >/dev/null 2>&1; then printf 'MIHOMO_SUBSCRIPTION_ROTATED\n'; exit 0; fi
  fail_rotation >/dev/null 2>&1 || true; printf 'MIHOMO_SUBSCRIPTION_ROTATION_FAILED\n' >&2; exit 1
fi
