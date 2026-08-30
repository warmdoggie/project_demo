#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

OPERATIONS_RELEASES=/usr/local/lib/frame-operations/releases
AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-b-update
ACTIVE_CONFIG=/etc/mihomo/config.yaml
MIHOMO_BINARY=/usr/local/sbin/mihomo
EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b-update
MIHOMO_SUBSCRIPTION_LOCK=/run/lock/frame-mihomo-subscription.lock
REFRESH_TIMER=frame-mihomo-refresh.timer
REFRESH_SERVICE=frame-mihomo-refresh.service
SNAPSHOT="" SNAPSHOT_SHA="" ACTIVE_STAGE_B_SNAPSHOT="" ACTIVE_STAGE_B_SHA=""
TIMER_ENABLED=false TIMER_ACTIVE=false TIMER_PAUSED=false PUBLISHED=false ROLLING_BACK=false
RECOVERY_ARMED=false ROLLBACK_STATUS=not-required TIMER_RESTORE_STATUS=not-required
WATCHDOG_MUTATION_STARTED=false WATCHDOG_ARMED=false WATCHDOG_STATUS=not-required
CURRENT_STAGE=entry

require_root_directory() { [[ -d "$1" && ! -L "$1" && "$(realpath -e -- "$1")" == "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]; }
require_root_regular() { [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]; }
require_root_nonwritable_regular() {
  local metadata mode
  [[ -f "$1" && ! -L "$1" ]] || return 1
  metadata="$(stat -c '%u:%g:%a' "$1")" || return 1
  [[ "$metadata" =~ ^0:0:([0-7]{3,4})$ ]] || return 1
  mode="${BASH_REMATCH[1]}"
  (( (8#$mode & 0022) == 0 ))
}

atomic_install() {
  local source="$1" target="$2" mode="$3" parent_mode="${4:-0755}" temporary
  [[ ! -L "$target" ]] || return 1
  install -d -o root -g root -m "$parent_mode" "$(dirname -- "$target")" || return 1
  temporary="$(mktemp "$(dirname -- "$target")/.mihomo-stage-b-update.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" &&
    cmp -s -- "$source" "$temporary" && mv -T -- "$temporary" "$target" || {
      rm -f -- "$temporary"
      return 1
    }
}

acquire_update_lock() {
  if [[ -e "$MIHOMO_SUBSCRIPTION_LOCK" || -L "$MIHOMO_SUBSCRIPTION_LOCK" ]]; then
    require_root_regular "$MIHOMO_SUBSCRIPTION_LOCK" 600 || return 1
  fi
  exec 9>"$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  chown root:root "$MIHOMO_SUBSCRIPTION_LOCK" && chmod 0600 "$MIHOMO_SUBSCRIPTION_LOCK" || return 1
  flock --exclusive --nonblock 9
}

validate_snapshot_directory() {
  local directory="$1" candidate="${1##*/}" line path config_recorded=false
  [[ "$candidate" =~ ^[a-f0-9]{40}$ && "$directory" == "$OPERATIONS_RELEASES/$candidate" ]] || return 1
  require_root_directory "$directory" 755 && require_root_regular "$directory/candidate-sha" 444 &&
    require_root_regular "$directory/manifest.sha256" 444 || return 1
  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1
  while IFS= read -r line; do
    [[ "$line" =~ ^[a-f0-9]{64}[[:space:]][[:space:]](.+)$ ]] || return 1
    path="${BASH_REMATCH[1]}"
    [[ "$path" != /* && "$path" != ../* && "$path" != *'/../'* && "$path" != *'/./'* && "$path" != */ ]] || return 1
    require_root_nonwritable_regular "$directory/$path" || return 1
    [[ "$path" == deploy/mihomo/config.stage-b.yaml ]] && config_recorded=true
  done < "$directory/manifest.sha256"
  [[ "$config_recorded" == true && "$(<"$directory/candidate-sha")" == "$candidate" ]] || return 1
  (cd "$directory" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  require_root_regular "$directory/deploy/mihomo/config.stage-b.yaml" 644
}

validate_candidate_authorization() {
  local manifest_digest
  validate_snapshot_directory "$SNAPSHOT" || return 1
  require_root_directory "$AUTHORIZATION_ENVELOPE" 700 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/snapshot-sha" 444 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/manifest.sha256" 444 || return 1
  grep -Fqx "$SNAPSHOT_SHA" "$AUTHORIZATION_ENVELOPE/snapshot-sha" || return 1
  manifest_digest="$(sha256sum "$SNAPSHOT/manifest.sha256" | awk '{print $1}')" || return 1
  grep -Fqx "$manifest_digest  $SNAPSHOT_SHA/manifest.sha256" "$AUTHORIZATION_ENVELOPE/manifest.sha256"
}

validate_active_stage_b() {
  local candidate_config candidate_snapshot
  require_root_regular "$ACTIVE_CONFIG" 644 || return 1
  for candidate_config in "$OPERATIONS_RELEASES"/*/deploy/mihomo/config.stage-b.yaml; do
    candidate_snapshot="${candidate_config%/deploy/mihomo/config.stage-b.yaml}"
    validate_snapshot_directory "$candidate_snapshot" || continue
    if cmp -s -- "$candidate_config" "$ACTIVE_CONFIG"; then
      ACTIVE_STAGE_B_SNAPSHOT="$candidate_snapshot"
      ACTIVE_STAGE_B_SHA="${candidate_snapshot##*/}"
      return 0
    fi
  done
  return 1
}

validate_runtime_baseline() {
  systemctl is-active --quiet mihomo.service &&
    [[ -n "$(ip -o link show type tun 2>/dev/null)" ]]
}

validate_candidate_config() {
  local candidate_config="$SNAPSHOT/deploy/mihomo/config.stage-b.yaml"
  "$MIHOMO_BINARY" -t -d /var/lib/mihomo -f "$candidate_config" >/dev/null 2>&1 || return 1
  awk '
    /^rules:[[:space:]]*$/ { in_rules = 1; next }
    in_rules && /^[^[:space:]#]/ { in_rules = 0 }
    !in_rules || /^[[:space:]]*#/ { next }
    /^  - DOMAIN-SUFFIX,apimart[.]ai,APIMart Stable[[:space:]]*$/ { apimart = NR; apimart_count += 1; next }
    /^  - DOMAIN-SUFFIX,dashscope[.]aliyuncs[.]com,DIRECT[[:space:]]*$/ { qwen = NR; qwen_count += 1; next }
    /^  - DOMAIN-SUFFIX,aliyuncs[.]com,DIRECT[[:space:]]*$/ { aliyun = NR; aliyun_count += 1; next }
    /dashscope[.]aliyuncs[.]com|DOMAIN-SUFFIX,aliyuncs[.]com/ { shadowing = 1 }
    /^  - MATCH,/ { if (match_count == 0) match_rule = NR; match_count += 1 }
    END { exit apimart_count == 1 && qwen_count == 1 && aliyun_count == 1 && match_count == 1 && !shadowing && apimart < qwen && qwen < aliyun && aliyun < match_rule ? 0 : 1 }
  ' "$candidate_config"
}

pause_refresh_timer() {
  local enabled active
  enabled="$(systemctl is-enabled "$REFRESH_TIMER" 2>/dev/null || true)"
  active="$(systemctl is-active "$REFRESH_TIMER" 2>/dev/null || true)"
  [[ "$enabled" == enabled || "$enabled" == disabled ]] && [[ "$active" == active || "$active" == inactive ]] || return 1
  [[ "$enabled" == enabled ]] && TIMER_ENABLED=true
  [[ "$active" == active ]] && TIMER_ACTIVE=true
  TIMER_PAUSED=true
  systemctl stop -- "$REFRESH_TIMER" && systemctl stop -- "$REFRESH_SERVICE" || return 1
  [[ "$(systemctl is-active "$REFRESH_SERVICE" 2>/dev/null || true)" == inactive ]]
}

restore_refresh_timer() {
  [[ "$TIMER_PAUSED" == true ]] || return 0
  if [[ "$TIMER_ENABLED" == true ]]; then systemctl enable "$REFRESH_TIMER" >/dev/null 2>&1; else systemctl disable "$REFRESH_TIMER" >/dev/null 2>&1; fi || return 1
  if [[ "$TIMER_ACTIVE" == true ]]; then systemctl start "$REFRESH_TIMER"; else systemctl stop -- "$REFRESH_TIMER"; fi || return 1
  TIMER_PAUSED=false
}

backup_active_config() {
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" || return 1
  atomic_install "$ACTIVE_CONFIG" "$EVIDENCE_DIRECTORY/previous-config.yaml" 0600 0700 || return 1
  local temporary
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.previous-sha.XXXXXX")" || return 1
  printf '%s\n' "$ACTIVE_STAGE_B_SHA" > "$temporary" && chown root:root "$temporary" && chmod 0600 "$temporary" &&
    mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/previous-snapshot-sha" || {
      rm -f -- "$temporary"
      return 1
    }
}

watchdog_is_armed() {
  [[ "$(systemctl is-enabled frame-mihomo-rollback.timer 2>/dev/null || true)" == enabled ]] &&
    systemctl is-active --quiet frame-mihomo-rollback.timer
}

arm_watchdog() {
  WATCHDOG_MUTATION_STARTED=true
  WATCHDOG_ARMED=false
  systemctl stop -- frame-mihomo-rollback.timer >/dev/null 2>&1 || true
  systemctl reset-failed frame-mihomo-rollback.service >/dev/null 2>&1 || true
  systemctl enable --now frame-mihomo-rollback.timer >/dev/null 2>&1 || return 1
  watchdog_is_armed || return 1
  WATCHDOG_ARMED=true
}

disarm_watchdog() {
  systemctl stop -- frame-mihomo-rollback.timer &&
    systemctl disable frame-mihomo-rollback.timer >/dev/null 2>&1 || return 1
  [[ "$(systemctl show --property=ActiveState --value frame-mihomo-rollback.timer)" == inactive ]] || return 1
  WATCHDOG_ARMED=false
  WATCHDOG_MUTATION_STARTED=false
}

reset_watchdog_deadline() {
  [[ "$WATCHDOG_ARMED" == true ]] || return 1
  if systemctl restart frame-mihomo-rollback.timer && watchdog_is_armed; then return 0; fi
  WATCHDOG_ARMED=false
  WATCHDOG_STATUS=reset-failed
  return 1
}

publish_candidate() {
  atomic_install "$SNAPSHOT/deploy/mihomo/config.stage-b.yaml" "$ACTIVE_CONFIG" 0644 || return 1
  PUBLISHED=true
}

restart_mihomo() { systemctl restart mihomo.service && systemctl is-active --quiet mihomo.service; }

verify_mihomo_listeners() {
  ss -H -lntup 2>/dev/null | awk '
    /users:\(\("mihomo",/ {
      endpoint = ""
      for (field = 1; field <= NF; field += 1) {
        if ($field ~ /:[0-9]+$/) { endpoint = $field; break }
      }
      port = endpoint
      sub(/^.*:/, "", port)
      relevant += 1
      if ($1 == "tcp" && endpoint == "127.0.0.1:7890") mixed_tcp += 1
      else if ($1 == "udp" && endpoint == "127.0.0.1:7890") mixed_udp += 1
      else if ($1 == "tcp" && endpoint == "127.0.0.1:1053") dns_tcp += 1
      else if ($1 == "udp" && endpoint == "127.0.0.1:1053") dns_udp += 1
      else if ($1 == "udp" && port + 0 >= 32768 && port + 0 <= 60999) ephemeral_udp += 1
      else unsafe += 1
    }
    END { exit relevant >= 4 && mixed_tcp == 1 && mixed_udp == 1 && dns_tcp == 1 && dns_udp == 1 && unsafe == 0 ? 0 : 1 }
  '
}

wait_runtime_ready() {
  local attempt
  for attempt in {1..20}; do
    if systemctl is-active --quiet mihomo.service && [[ -n "$(ip -o link show type tun 2>/dev/null)" ]] && verify_mihomo_listeners; then
      return 0
    fi
    sleep 1
  done
  return 1
}

verify_health() {
  local frame_states gitlab_state
  frame_states="$(docker inspect --format '{{.Name}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-app frame-postgres 2>/dev/null)" || return 1
  [[ "$frame_states" == $'/frame-app healthy\n/frame-postgres healthy' ]] || return 1
  gitlab_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' gitlab 2>/dev/null)" || return 1
  [[ "$gitlab_state" == healthy ]] || return 1
  systemctl is-active --quiet nginx && nginx -t >/dev/null 2>&1
}

verify_stage_b_runtime() {
  local expected_snapshot="$1" resolved_address
  validate_snapshot_directory "$expected_snapshot" && cmp -s -- "$expected_snapshot/deploy/mihomo/config.stage-b.yaml" "$ACTIVE_CONFIG" || return 1
  systemctl is-active --quiet mihomo.service && [[ -n "$(ip -o link show type tun 2>/dev/null)" ]] || return 1
  verify_mihomo_listeners || return 1
  resolved_address="$(getent ahostsv4 api.apimart.ai 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$resolved_address" == 198.18.* ]] || return 1
  timeout 30 openssl s_client -proxy 127.0.0.1:7890 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  timeout 30 openssl s_client -4 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  resolved_address="$(getent ahostsv4 dashscope.aliyuncs.com 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$resolved_address" =~ ^[0-9]+([.][0-9]+){3}$ && "$resolved_address" != 198.18.* && "$resolved_address" != 198.19.* ]] || return 1
  timeout 30 openssl s_client -4 -connect dashscope.aliyuncs.com:443 -servername dashscope.aliyuncs.com -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  docker exec frame-app node -e 'const tls=require("tls");const s=tls.connect({host:"api.apimart.ai",port:443,servername:"api.apimart.ai",family:4,rejectUnauthorized:true},()=>{s.end();process.exit(0)});s.setTimeout(30000,()=>s.destroy(new Error("timeout")));s.on("error",()=>process.exit(1));' || return 1
  verify_health
}

verify_update() { verify_stage_b_runtime "$SNAPSHOT"; }

verify_rollback() {
  verify_stage_b_runtime "$ACTIVE_STAGE_B_SNAPSHOT"
}

write_evidence() {
  local status="$1" temporary
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" || return 1
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.stage-b-update.XXXXXX")" || return 1
  printf '{"status":"%s","previousSnapshotSha":"%s","candidateSnapshotSha":"%s"}\n' "$status" "$ACTIVE_STAGE_B_SHA" "$SNAPSHOT_SHA" > "$temporary"
  chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"
}

write_failure_evidence() {
  local temporary
  case "$CURRENT_STAGE" in entry|lock|candidate|active|runtime|config|timer|backup|watchdog|publish|restart|acceptance|timer-restore|disarm|evidence) ;; *) CURRENT_STAGE=unknown ;; esac
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" || return 1
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.stage-b-update-failure.XXXXXX")" || return 1
  printf '{"status":"failed","failureStage":"%s","rollbackStatus":"%s","timerRestoreStatus":"%s","watchdogStatus":"%s"}\n' "$CURRENT_STAGE" "$ROLLBACK_STATUS" "$TIMER_RESTORE_STATUS" "$WATCHDOG_STATUS" > "$temporary"
  chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"
}

rollback_publication() {
  [[ "$PUBLISHED" == true ]] || return 0
  ROLLING_BACK=true
  reset_watchdog_deadline || true
  require_root_regular "$EVIDENCE_DIRECTORY/previous-config.yaml" 600 || return 1
  atomic_install "$EVIDENCE_DIRECTORY/previous-config.yaml" "$ACTIVE_CONFIG" 0644 || return 1
  restart_mihomo && wait_runtime_ready && verify_rollback || return 1
  PUBLISHED=false
}

fail_update() {
  local result=0
  if [[ "$PUBLISHED" == true && "$WATCHDOG_ARMED" == false ]]; then
    if arm_watchdog; then WATCHDOG_STATUS=rearmed-for-recovery; else WATCHDOG_STATUS=rearm-failed; result=1; fi
  fi
  if [[ "$PUBLISHED" == true ]]; then
    if rollback_publication; then ROLLBACK_STATUS=succeeded; else ROLLBACK_STATUS=failed; result=1; fi
  fi
  if [[ "$TIMER_PAUSED" == true ]]; then
    if restore_refresh_timer; then TIMER_RESTORE_STATUS=succeeded; else TIMER_RESTORE_STATUS=failed; result=1; fi
  fi
  if [[ "$WATCHDOG_MUTATION_STARTED" == true ]]; then
    if [[ "$ROLLBACK_STATUS" != failed ]] && disarm_watchdog; then
      WATCHDOG_STATUS=disarmed
    elif [[ "$ROLLBACK_STATUS" == failed && "$WATCHDOG_ARMED" == true ]] && watchdog_is_armed; then
      WATCHDOG_STATUS=armed-for-recovery
      result=1
    else
      WATCHDOG_STATUS=recovery-unprotected
      result=1
    fi
  fi
  write_failure_evidence || result=1
  return "$result"
}

recover_on_exit() {
  local exit_code="$?"
  trap - EXIT HUP INT TERM
  if [[ "$RECOVERY_ARMED" == true ]]; then
    if fail_update >/dev/null 2>&1; then
      printf 'MIHOMO_STAGE_B_UPDATE_INTERRUPTED\n' >&2
    else
      printf 'MIHOMO_STAGE_B_UPDATE_RECOVERY_FAILED\n' >&2
    fi
  fi
  exit "$exit_code"
}

main() {
  [[ "$(id -u)" == 0 && "$#" -eq 2 && "$1" == --snapshot-sha && "$2" =~ ^[a-f0-9]{40}$ ]] || return 1
  SNAPSHOT_SHA="$2"
  SNAPSHOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)" || return 1
  [[ "${SNAPSHOT##*/}" == "$SNAPSHOT_SHA" ]] || return 1
  CURRENT_STAGE=lock; acquire_update_lock || return 1
  CURRENT_STAGE=candidate; validate_candidate_authorization || return 1
  CURRENT_STAGE=active; validate_active_stage_b || return 1
  [[ "$ACTIVE_STAGE_B_SHA" != "$SNAPSHOT_SHA" ]] || return 1
  CURRENT_STAGE=runtime; validate_runtime_baseline || return 1
  CURRENT_STAGE=config; validate_candidate_config || return 1
  RECOVERY_ARMED=true
  CURRENT_STAGE=timer; pause_refresh_timer || return 1
  CURRENT_STAGE=backup; backup_active_config || return 1
  CURRENT_STAGE=watchdog; arm_watchdog || return 1
  CURRENT_STAGE=publish; publish_candidate || return 1
  CURRENT_STAGE=restart; restart_mihomo || return 1
  wait_runtime_ready || return 1
  CURRENT_STAGE=acceptance; verify_update || return 1
  CURRENT_STAGE=timer-restore; restore_refresh_timer || return 1; TIMER_RESTORE_STATUS=succeeded
  CURRENT_STAGE=disarm; disarm_watchdog || return 1; WATCHDOG_STATUS=disarmed
  CURRENT_STAGE=evidence; write_evidence accepted || return 1
  PUBLISHED=false
  RECOVERY_ARMED=false
}

run_transaction() {
  trap recover_on_exit EXIT
  trap 'exit 1' HUP INT TERM
  if main "$@" >/dev/null 2>&1; then
    trap - EXIT HUP INT TERM
    printf 'MIHOMO_STAGE_B_UPDATED\n'
    return 0
  fi
  local recovery_marker=MIHOMO_STAGE_B_UPDATE_FAILED
  fail_update >/dev/null 2>&1 || recovery_marker=MIHOMO_STAGE_B_UPDATE_RECOVERY_FAILED
  RECOVERY_ARMED=false
  trap - EXIT HUP INT TERM
  printf '%s\n' "$recovery_marker" >&2
  return 1
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then run_transaction "$@"; fi
