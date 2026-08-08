#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_PREFIX="${FRAME_READONLY_ROOT:-}"
ENVIRONMENT_FILE="${ROOT_PREFIX}/etc/frame/production.env"
STATE_FILE="${ROOT_PREFIX}/srv/frame/releases/state"
BACKUP_MARKER="${ROOT_PREFIX}/srv/frame/backups/last-success.json"
BACKUP_MAX_AGE_SECONDS=129600
BACKUP_FUTURE_SKEW_SECONDS=300

fail_check() {
  printf 'ecs_readonly: error:%s\n' "$1"
  exit 1
}

file_metadata() {
  stat -c '%F|%U:%G|%a|%Y' -- "$1" 2>/dev/null
}

[[ -f "$ENVIRONMENT_FILE" ]] || fail_check environment_file_missing
environment_metadata="$(file_metadata "$ENVIRONMENT_FILE")" || fail_check environment_file_uninspectable
[[ "$environment_metadata" == regular\ file\|root:root\|600\|* ]] || fail_check environment_file_unsafe

required_environment_keys=(
  POSTGRES_PASSWORD
  DATABASE_URL
  DEFAULT_ADMIN_EMAIL
  DEFAULT_ADMIN_NAME
  DEFAULT_ADMIN_PASSWORD
  SESSION_SECRET
  APIMART_API_KEY
  PROMPT_PROVIDER_QWEN_API_KEY
)
for key in "${required_environment_keys[@]}"; do
  count="$(awk -F= -v expected="$key" '$1 == expected { count += 1 } END { print count + 0 }' "$ENVIRONMENT_FILE" 2>/dev/null)" \
    || fail_check environment_key_count_unavailable
  [[ "$count" == 1 ]] || fail_check environment_key_count_invalid
done
printf 'environment_presence: ok\n'

[[ -f "$STATE_FILE" ]] || fail_check state_missing
state_metadata="$(file_metadata "$STATE_FILE")" || fail_check state_uninspectable
[[ "$state_metadata" == regular\ file\|root:root\|600\|* ]] || fail_check state_file_unsafe
line_count="$(wc -l < "$STATE_FILE" 2>/dev/null)" || fail_check state_shape_unavailable
mapfile -t state_lines < "$STATE_FILE" || fail_check state_shape_unavailable
[[ "$line_count" == 2 && "${#state_lines[@]}" == 2 ]] || fail_check state_shape_invalid
current_sha="${state_lines[0]}"
previous_sha="${state_lines[1]}"
[[ "$current_sha" =~ ^[0-9a-f]{40}$ ]] || fail_check state_shape_invalid
[[ -z "$previous_sha" || "$previous_sha" =~ ^[0-9a-f]{40}$ ]] || fail_check state_shape_invalid
[[ -z "$previous_sha" || "$previous_sha" != "$current_sha" ]] || fail_check state_shape_invalid
printf 'state_identity: %s\n' "$current_sha"

mapfile -t frame_containers < <(docker ps --format '{{.Names}}' 2>/dev/null | awk '/^frame-/' | sort)
[[ "${#frame_containers[@]}" == 2 ]] || fail_check container_set_invalid
[[ "${frame_containers[0]}" == frame-app && "${frame_containers[1]}" == frame-postgres ]] || fail_check container_set_invalid

inspection="$(docker inspect --format '{{.Name}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}|{{ index .Config.Labels "org.opencontainers.image.revision" }}|{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app frame-postgres gitlab 2>/dev/null)" \
  || fail_check container_inspection_unavailable
app_seen=0
postgres_seen=0
gitlab_seen=0
while IFS='|' read -r name health revision version; do
  name="${name#/}"
  case "$name" in
    frame-app)
      [[ "$app_seen" == 0 && "$health" == healthy && "$revision" == "$current_sha" && "$version" == "$current_sha" ]] \
        || fail_check container_health_invalid
      app_seen=1
      ;;
    frame-postgres)
      [[ "$postgres_seen" == 0 && "$health" == healthy ]] || fail_check container_health_invalid
      postgres_seen=1
      ;;
    gitlab)
      [[ "$gitlab_seen" == 0 && "$health" == healthy ]] || fail_check container_health_invalid
      gitlab_seen=1
      ;;
    *) fail_check container_set_invalid ;;
  esac
done <<< "$inspection"
[[ "$app_seen" == 1 && "$postgres_seen" == 1 && "$gitlab_seen" == 1 ]] || fail_check container_health_invalid

docker exec frame-app sh -c \
  'test "${APP_VERSION:-}" = "$1" && test -n "${DATABASE_URL:-}" && test -n "${SESSION_SECRET:-}" && test -n "${APIMART_API_KEY:-}" && test -n "${PROMPT_PROVIDER_QWEN_API_KEY:-}"' \
  frame-check "$current_sha" >/dev/null 2>&1 || fail_check container_environment_invalid
printf 'container_identity_health: ok\n'

systemctl is-active --quiet nginx >/dev/null 2>&1 || fail_check nginx_state_invalid
nginx -t >/dev/null 2>&1 || fail_check nginx_configuration_invalid

check_frame_health() {
  curl --fail --silent --show-error --max-time 10 "$1" 2>/dev/null \
    | docker exec -i frame-app node -e \
      'const expected=process.argv[1];let input="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>input+=c);process.stdin.on("end",()=>{try{const p=JSON.parse(input);if(p?.success!==true||p?.data?.status!=="ok"||p?.data?.version!==expected)process.exitCode=1;}catch{process.exitCode=1;}});' \
      "$current_sha" >/dev/null 2>&1
}

check_frame_health http://127.0.0.1:3000/api/health || fail_check frame_loopback_health_invalid
check_frame_health https://frame.heciai.net/api/health || fail_check frame_public_health_invalid
curl --fail --silent --show-error --max-time 10 --output /dev/null http://127.0.0.1:8181/-/health >/dev/null 2>&1 \
  || fail_check gitlab_loopback_health_invalid
curl --fail --silent --show-error --max-time 10 --output /dev/null https://gitlab.heciai.net/users/sign_in >/dev/null 2>&1 \
  || fail_check gitlab_public_health_invalid
printf 'ingress_health: ok\n'

for timer in frame-backup.timer frame-health.timer; do
  systemctl is-enabled --quiet "$timer" >/dev/null 2>&1 || fail_check timer_state_invalid
  systemctl is-active --quiet "$timer" >/dev/null 2>&1 || fail_check timer_state_invalid
  next_run="$(systemctl show --property=NextElapseUSecRealtime --value "$timer" 2>/dev/null)" \
    || fail_check timer_schedule_unavailable
  [[ -n "$next_run" && "$next_run" != n/a ]] || fail_check timer_schedule_invalid
done
printf 'timer_state: ok\n'

[[ -f "$BACKUP_MARKER" ]] || fail_check backup_marker_missing
backup_metadata="$(file_metadata "$BACKUP_MARKER")" || fail_check backup_marker_uninspectable
IFS='|' read -r backup_type backup_owner backup_mode backup_epoch <<< "$backup_metadata"
[[ "$backup_type" == 'regular file' && "$backup_owner" == root:root && "$backup_mode" == 600 ]] \
  || fail_check backup_marker_unsafe
[[ "$backup_epoch" =~ ^[0-9]+$ ]] || fail_check backup_time_invalid
now_epoch="$(date +%s 2>/dev/null)" || fail_check current_time_unavailable
[[ "$now_epoch" =~ ^[0-9]+$ ]] || fail_check current_time_invalid
(( backup_epoch <= now_epoch + BACKUP_FUTURE_SKEW_SECONDS )) || fail_check backup_time_future
backup_age=$((now_epoch - backup_epoch))
(( backup_age < 0 )) && backup_age=0
(( backup_age <= BACKUP_MAX_AGE_SECONDS )) || fail_check backup_stale
printf 'backup_freshness: ok\n'

if ! ss -H -ltnp 2>/dev/null | awk '
  BEGIN { http = 0; https = 0; app = 0; gitlab = 0 }
  {
    endpoint = $4
    port = endpoint
    sub(/^.*:/, "", port)
    host = endpoint
    sub(/:[^:]*$/, "", host)
    owner = $0
    loopback = (host ~ /^127\./ || host == "[::1]")
    if (loopback) {
      if (port == "3000") {
        if (owner !~ /docker-proxy/) exit 10
        app += 1
      } else if (port == "8181") {
        if (owner !~ /docker-proxy/) exit 11
        gitlab += 1
      }
      next
    }
    if (port == "80" && owner ~ /nginx/) {
      http += 1
    } else if (port == "443" && owner ~ /nginx/) {
      https += 1
    } else if (port == "22" && owner ~ /sshd/) {
      next
    } else {
      exit 12
    }
  }
  END { if (http < 1 || https < 1 || app != 1 || gitlab != 1) exit 13 }
'; then
  fail_check listener_boundary_invalid
fi
printf 'listener_boundary: ok\n'
printf 'ecs_readonly: ok\n'
