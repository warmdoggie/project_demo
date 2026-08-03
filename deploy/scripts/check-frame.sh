#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

WARNING_DISK_PERCENT="70"
CRITICAL_DISK_PERCENT="85"
CERTIFICATE_WARNING_SECONDS="1209600"
BACKUP_MAX_AGE_SECONDS="129600"
BACKUP_FUTURE_SKEW_SECONDS="300"
CERTIFICATE_PATH="/etc/letsencrypt/live/frame.heciai.net/fullchain.pem"
BACKUP_SUCCESS_MARKER="/srv/frame/backups/last-success.json"
NOTIFY_HOOK="/usr/local/sbin/frame-notify-ops"

notify_unexpected() {
  local unexpected_exit_code="$1"
  local failed_line="$2"
  trap - ERR
  "$NOTIFY_HOOK" frame-health "unexpected health check failure at line ${failed_line}" || true
  printf '{"service":"frame-health","status":"error","summary":"unexpected health check failure","line":%s}\n' "$failed_line" >&2 || true
  exit "$unexpected_exit_code"
}

fail_check() {
  local summary="$1"
  local exit_code="${2:-1}"
  trap - ERR
  "$NOTIFY_HOOK" frame-health "$summary" || true
  printf '{"service":"frame-health","status":"error","summary":"%s"}\n' "$summary" >&2 || true
  exit "$exit_code"
}

backup_age_seconds() {
  local backup_epoch="$1"
  local now_epoch="$2"
  local age
  if (( backup_epoch > now_epoch + BACKUP_FUTURE_SKEW_SECONDS )); then
    return 2
  fi
  age=$((now_epoch - backup_epoch))
  if (( age > BACKUP_MAX_AGE_SECONDS )); then
    return 3
  fi
  if (( age < 0 )); then
    age=0
  fi
  printf '%s\n' "$age"
}

trap 'notify_unexpected "$?" "$LINENO"' ERR

if ! curl --fail --silent --show-error --max-time 10 --output /dev/null https://frame.heciai.net/api/health; then
  fail_check "HTTPS health check failed"
fi

mapfile -t FRAME_CONTAINERS < <(docker ps --format '{{.Names}}' | awk '/^frame-/' | sort)
if [[ "${#FRAME_CONTAINERS[@]}" -ne 2 || "${FRAME_CONTAINERS[0]:-}" != "frame-app" || "${FRAME_CONTAINERS[1]:-}" != "frame-postgres" ]]; then
  fail_check "production container set is not exactly frame-app and frame-postgres"
fi

if ! CONTAINER_STATES="$(docker inspect --format '{{.Name}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-app frame-postgres 2>/dev/null)"; then
  fail_check "production container inspection failed"
fi
EXPECTED_CONTAINER_STATES=$'/frame-app healthy\n/frame-postgres healthy'
if [[ "$(printf '%s\n' "$CONTAINER_STATES" | sort)" != "$EXPECTED_CONTAINER_STATES" ]]; then
  fail_check "one or more production containers are unhealthy"
fi

if ! DISK_PERCENT="$(df -P /srv/frame | awk 'NR == 2 { gsub("%", "", $5); print $5 }')"; then
  fail_check "disk usage command failed"
fi
if [[ ! "$DISK_PERCENT" =~ ^[0-9]+$ ]]; then
  fail_check "disk usage could not be measured"
fi
if (( DISK_PERCENT >= CRITICAL_DISK_PERCENT )); then
  fail_check "disk usage is critical" 2
fi
if (( DISK_PERCENT >= WARNING_DISK_PERCENT )); then
  fail_check "disk usage is warning"
fi

if [[ ! -f "$CERTIFICATE_PATH" ]]; then
  fail_check "TLS certificate file is missing"
fi
if ! openssl x509 -checkend "$CERTIFICATE_WARNING_SECONDS" -noout -in "$CERTIFICATE_PATH"; then
  fail_check "TLS certificate expires within 14 days"
fi

if [[ ! -f "$BACKUP_SUCCESS_MARKER" || -L "$BACKUP_SUCCESS_MARKER" ]]; then
  fail_check "successful backup marker is missing or linked"
fi
if ! BACKUP_SUCCESS_EPOCH="$(stat -c %Y "$BACKUP_SUCCESS_MARKER")"; then
  fail_check "successful backup marker time could not be read"
fi
if ! NOW_EPOCH="$(date +%s)"; then
  fail_check "current time could not be read"
fi
if [[ ! "$BACKUP_SUCCESS_EPOCH" =~ ^[0-9]+$ || ! "$NOW_EPOCH" =~ ^[0-9]+$ ]]; then
  fail_check "successful backup marker time is invalid"
fi
BACKUP_AGE_STATUS=0
BACKUP_AGE_SECONDS="$(backup_age_seconds "$BACKUP_SUCCESS_EPOCH" "$NOW_EPOCH")" || BACKUP_AGE_STATUS="$?"
if [[ "$BACKUP_AGE_STATUS" == "2" ]]; then
  fail_check "successful backup marker is more than 5 minutes in the future"
fi
if [[ "$BACKUP_AGE_STATUS" == "3" ]]; then
  fail_check "last successful backup is older than 36 hours"
fi
if [[ "$BACKUP_AGE_STATUS" != "0" ]]; then
  fail_check "successful backup marker age could not be validated"
fi

printf '{"service":"frame-health","status":"ok","diskPercent":%s,"backupAgeSeconds":%s}\n' "$DISK_PERCENT" "$BACKUP_AGE_SECONDS"
