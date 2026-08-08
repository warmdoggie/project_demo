#!/bin/bash
set -Eeuo pipefail

fail_check() {
  printf 'ecs_readonly: error:%s\n' "$1"
  exit 1
}

TEST_MODE_SENTINEL='FRAME_ECS_READONLY_TEST_V1'
if [[ -n "${FRAME_READONLY_TEST_MODE:-}" || -n "${FRAME_READONLY_ROOT:-}" ]]; then
  if [[ "${FRAME_READONLY_TEST_MODE:-}" != "$TEST_MODE_SENTINEL" || "$EUID" -eq 0 ]]; then
    fail_check test_mode_rejected
  fi
  [[ -n "${FRAME_READONLY_ROOT:-}" ]] || fail_check test_mode_rejected
  ROOT_PREFIX="$FRAME_READONLY_ROOT"
  STAT=stat
  AWK=awk
  SORT=sort
  DOCKER=docker
  SYSTEMCTL=systemctl
  NGINX=nginx
  CURL=curl
  SS=ss
  DATE=date
else
  [[ "$EUID" -eq 0 ]] || fail_check production_root_required
  ROOT_PREFIX=''
  STAT=/usr/bin/stat
  AWK=/usr/bin/awk
  SORT=/usr/bin/sort
  DOCKER=/usr/bin/docker
  SYSTEMCTL=/usr/bin/systemctl
  NGINX=/usr/sbin/nginx
  CURL=/usr/bin/curl
  SS=/usr/bin/ss
  DATE=/usr/bin/date
fi

ENVIRONMENT_FILE="${ROOT_PREFIX}/etc/frame/production.env"
STATE_FILE="${ROOT_PREFIX}/srv/frame/releases/state"
BACKUP_MARKER="${ROOT_PREFIX}/srv/frame/backups/last-success.json"
BACKUP_MAX_AGE_SECONDS=129600
BACKUP_FUTURE_SKEW_SECONDS=300

file_metadata() {
  "$STAT" -c '%F|%u:%g|%a|%d:%i' -- "$1" 2>/dev/null
}

trusted_directory() {
  local path="$1" category="$2" metadata type owner mode ignored mode_value
  metadata="$(file_metadata "$path")" || fail_check "$category"
  IFS='|' read -r type owner mode ignored <<< "$metadata"
  [[ "$type" == directory && "$owner" == 0:0 && "$mode" =~ ^[0-7]{3,4}$ ]] || fail_check "$category"
  mode_value=$((8#$mode))
  (( (mode_value & 0022) == 0 )) || fail_check "$category"
}

trusted_regular_file() {
  local path="$1" expected_mode="$2" category="$3" metadata type owner mode ignored
  metadata="$(file_metadata "$path")" || fail_check "${category}_uninspectable"
  IFS='|' read -r type owner mode ignored <<< "$metadata"
  [[ "$type" == 'regular file' && "$owner" == 0:0 && "$mode" == "$expected_mode" ]] || fail_check "${category}_unsafe"
}

trusted_open_regular_file() {
  local fd_path="$1" expected_mode="$2" category="$3" metadata type owner mode ignored
  metadata="$("$STAT" -Lc '%F|%u:%g|%a|%d:%i' -- "$fd_path" 2>/dev/null)" || fail_check "${category}_uninspectable"
  IFS='|' read -r type owner mode ignored <<< "$metadata"
  [[ "$type" == 'regular file' && "$owner" == 0:0 && "$mode" == "$expected_mode" ]] || fail_check "${category}_unsafe"
}

same_open_identity() {
  local path="$1" fd_path="$2" category="$3" path_metadata path_type path_identity fd_identity
  path_metadata="$("$STAT" -c '%F|%d:%i' -- "$path" 2>/dev/null)" || fail_check "$category"
  IFS='|' read -r path_type path_identity <<< "$path_metadata"
  [[ "$path_type" == 'regular file' ]] || fail_check "$category"
  fd_identity="$("$STAT" -Lc '%d:%i' -- "$fd_path" 2>/dev/null)" || fail_check "$category"
  [[ -n "$path_identity" && "$path_identity" == "$fd_identity" ]] || fail_check "$category"
}

trusted_directory "${ROOT_PREFIX}/" environment_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/etc" environment_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/etc/frame" environment_ancestry_unsafe
[[ -f "$ENVIRONMENT_FILE" ]] || fail_check environment_file_missing
trusted_regular_file "$ENVIRONMENT_FILE" 600 environment_file
exec {ENV_FD}<"$ENVIRONMENT_FILE" 2>/dev/null || fail_check environment_open_failed
ENV_FD_PATH="/proc/self/fd/$ENV_FD"
trusted_open_regular_file "$ENV_FD_PATH" 600 environment_file
same_open_identity "$ENVIRONMENT_FILE" "$ENV_FD_PATH" environment_identity_changed

environment_counts="$("$AWK" -F= '
  BEGIN {
    keys[1]="POSTGRES_PASSWORD"; keys[2]="DATABASE_URL"; keys[3]="DEFAULT_ADMIN_EMAIL"; keys[4]="DEFAULT_ADMIN_NAME";
    keys[5]="DEFAULT_ADMIN_PASSWORD"; keys[6]="SESSION_SECRET"; keys[7]="APIMART_API_KEY"; keys[8]="PROMPT_PROVIDER_QWEN_API_KEY";
  }
  { for (i=1; i<=8; i+=1) if ($1 == keys[i]) counts[i]+=1 }
  END { for (i=1; i<=8; i+=1) printf "%s%s", counts[i]+0, (i==8 ? "\n" : " ") }
' "$ENV_FD_PATH" 2>/dev/null)" || fail_check environment_key_count_unavailable
[[ "$environment_counts" == '1 1 1 1 1 1 1 1' ]] || fail_check environment_key_count_invalid
same_open_identity "$ENVIRONMENT_FILE" "$ENV_FD_PATH" environment_identity_changed
printf 'environment_presence: ok\n'

trusted_directory "${ROOT_PREFIX}/" state_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv" state_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv/frame" state_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv/frame/releases" state_ancestry_unsafe
[[ -f "$STATE_FILE" ]] || fail_check state_missing
trusted_regular_file "$STATE_FILE" 600 state_file
exec {STATE_FD}<"$STATE_FILE" 2>/dev/null || fail_check state_open_failed
STATE_FD_PATH="/proc/self/fd/$STATE_FD"
trusted_open_regular_file "$STATE_FD_PATH" 600 state_file
same_open_identity "$STATE_FILE" "$STATE_FD_PATH" state_identity_changed
state_size="$("$STAT" -Lc '%s' -- "$STATE_FD_PATH" 2>/dev/null)" || fail_check state_shape_unavailable
[[ "$state_size" =~ ^[0-9]+$ ]] || fail_check state_shape_invalid
mapfile -t state_lines < "$STATE_FD_PATH" || fail_check state_shape_unavailable
same_open_identity "$STATE_FILE" "$STATE_FD_PATH" state_identity_changed
if [[ "$state_size" == 41 && "${#state_lines[@]}" == 1 ]]; then
  [[ "${#state_lines[0]}" == 40 ]] || fail_check state_shape_invalid
  current_sha="${state_lines[0]}"
  previous_sha=''
elif [[ "$state_size" == 82 && "${#state_lines[@]}" == 2 ]]; then
  [[ "${#state_lines[0]}" == 40 && "${#state_lines[1]}" == 40 ]] || fail_check state_shape_invalid
  current_sha="${state_lines[0]}"
  previous_sha="${state_lines[1]}"
else
  fail_check state_shape_invalid
fi
[[ "$current_sha" =~ ^[0-9a-f]{40}$ ]] || fail_check state_shape_invalid
[[ -z "$previous_sha" || "$previous_sha" =~ ^[0-9a-f]{40}$ ]] || fail_check state_shape_invalid
[[ -z "$previous_sha" || "$previous_sha" != "$current_sha" ]] || fail_check state_shape_invalid
printf 'state_identity: %s\n' "$current_sha"

mapfile -t frame_containers < <("$DOCKER" ps --format '{{.Names}}' 2>/dev/null | "$AWK" '/^frame-/' | "$SORT")
[[ "${#frame_containers[@]}" == 2 ]] || fail_check container_set_invalid
[[ "${frame_containers[0]}" == frame-app && "${frame_containers[1]}" == frame-postgres ]] || fail_check container_set_invalid

inspection="$("$DOCKER" inspect --format '{{.Name}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}|{{ index .Config.Labels "org.opencontainers.image.revision" }}|{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app frame-postgres gitlab 2>/dev/null)" \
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

"$DOCKER" exec frame-app sh -c \
  'test "${APP_VERSION:-}" = "$1" && test -n "${DATABASE_URL:-}" && test -n "${SESSION_SECRET:-}" && test -n "${APIMART_API_KEY:-}" && test -n "${PROMPT_PROVIDER_QWEN_API_KEY:-}"' \
  frame-check "$current_sha" >/dev/null 2>&1 || fail_check container_environment_invalid
printf 'container_identity_health: ok\n'

"$SYSTEMCTL" is-active --quiet nginx >/dev/null 2>&1 || fail_check nginx_state_invalid
"$NGINX" -t >/dev/null 2>&1 || fail_check nginx_configuration_invalid

check_frame_health() {
  "$CURL" --fail --silent --show-error --max-time 10 "$1" 2>/dev/null \
    | "$DOCKER" exec -i frame-app node -e \
      'const expected=process.argv[1];let input="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>input+=c);process.stdin.on("end",()=>{try{const p=JSON.parse(input);if(p?.success!==true||p?.data?.status!=="ok"||p?.data?.version!==expected)process.exitCode=1;}catch{process.exitCode=1;}});' \
      "$current_sha" >/dev/null 2>&1
}

check_frame_health http://127.0.0.1:3000/api/health || fail_check frame_loopback_health_invalid
check_frame_health https://frame.heciai.net/api/health || fail_check frame_public_health_invalid
"$CURL" --fail --silent --show-error --max-time 10 --output /dev/null http://127.0.0.1:8181/-/health >/dev/null 2>&1 \
  || fail_check gitlab_loopback_health_invalid
"$CURL" --fail --silent --show-error --max-time 10 --output /dev/null https://gitlab.heciai.net/users/sign_in >/dev/null 2>&1 \
  || fail_check gitlab_public_health_invalid
printf 'ingress_health: ok\n'

for timer in frame-backup.timer frame-health.timer; do
  "$SYSTEMCTL" is-enabled --quiet "$timer" >/dev/null 2>&1 || fail_check timer_state_invalid
  "$SYSTEMCTL" is-active --quiet "$timer" >/dev/null 2>&1 || fail_check timer_state_invalid
  next_run="$("$SYSTEMCTL" show --property=NextElapseUSecRealtime --value "$timer" 2>/dev/null)" \
    || fail_check timer_schedule_unavailable
  [[ -n "$next_run" && "$next_run" != n/a ]] || fail_check timer_schedule_invalid
done
printf 'timer_state: ok\n'

trusted_directory "${ROOT_PREFIX}/" backup_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv" backup_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv/frame" backup_ancestry_unsafe
trusted_directory "${ROOT_PREFIX}/srv/frame/backups" backup_ancestry_unsafe
exec {BACKUP_FD}<"$BACKUP_MARKER" 2>/dev/null || fail_check backup_open_failed
BACKUP_FD_PATH="/proc/self/fd/$BACKUP_FD"
trusted_open_regular_file "$BACKUP_FD_PATH" 600 backup_marker
same_open_identity "$BACKUP_MARKER" "$BACKUP_FD_PATH" backup_identity_changed
backup_epoch="$("$STAT" -Lc '%Y' -- "$BACKUP_FD_PATH" 2>/dev/null)" || fail_check backup_marker_uninspectable
[[ "$backup_epoch" =~ ^[0-9]+$ ]] || fail_check backup_time_invalid
now_epoch="$("$DATE" +%s 2>/dev/null)" || fail_check current_time_unavailable
[[ "$now_epoch" =~ ^[0-9]+$ ]] || fail_check current_time_invalid
(( backup_epoch <= now_epoch + BACKUP_FUTURE_SKEW_SECONDS )) || fail_check backup_time_future
backup_age=$((now_epoch - backup_epoch))
(( backup_age < 0 )) && backup_age=0
(( backup_age <= BACKUP_MAX_AGE_SECONDS )) || fail_check backup_stale
same_open_identity "$BACKUP_MARKER" "$BACKUP_FD_PATH" backup_identity_changed
printf 'backup_freshness: ok\n'

tcp_rows="$("$SS" -H -ltnp 2>/dev/null)" || fail_check listener_inspection_unavailable
udp_rows="$("$SS" -H -lunp 2>/dev/null)" || fail_check listener_inspection_unavailable
if ! {
  if [[ -n "$tcp_rows" ]]; then
    while IFS= read -r row; do printf 'tcp|%s\n' "$row"; done <<< "$tcp_rows"
  fi
  if [[ -n "$udp_rows" ]]; then
    while IFS= read -r row; do printf 'udp|%s\n' "$row"; done <<< "$udp_rows"
  fi
} | "$AWK" -F'|' '
  BEGIN { http = 0; https = 0; app = 0; gitlab = 0 }
  {
    protocol = $1
    row = substr($0, length(protocol) + 2)
    field_count = split(row, fields, /[[:space:]]+/)
    if (field_count < 5) exit 20
    endpoint = fields[4]
    port = endpoint
    sub(/^.*:/, "", port)
    host = endpoint
    sub(/:[^:]*$/, "", host)
    loopback = (host ~ /^127\./ || host == "[::1]")
    if (protocol == "udp") {
      if (!loopback) exit 23
      next
    }
    expected_owner = ""
    counter = ""
    if (loopback) {
      if (port == "3000") {
        expected_owner = "docker-proxy"
        counter = "app"
      } else if (port == "8181") {
        expected_owner = "docker-proxy"
        counter = "gitlab"
      } else {
        next
      }
    } else {
      if (port == "80") {
        expected_owner = "nginx"
        counter = "http"
      } else if (port == "443") {
        expected_owner = "nginx"
        counter = "https"
      } else if (port == "22") {
        expected_owner = "sshd"
      } else {
        exit 26
      }
    }
    owner_tail = row
    owner_count = 0
    while ((quote_start = index(owner_tail, "\"")) > 0) {
      owner_tail = substr(owner_tail, quote_start + 1)
      quote_end = index(owner_tail, "\"")
      if (quote_end == 0) exit 21
      owner = substr(owner_tail, 1, quote_end - 1)
      owner_count += 1
      if (owner != expected_owner) exit 22
      owner_tail = substr(owner_tail, quote_end + 1)
    }
    if (owner_count < 1) exit 21
    if (counter == "http") http += 1
    else if (counter == "https") https += 1
    else if (counter == "app") app += 1
    else if (counter == "gitlab") gitlab += 1
  }
  END { if (http < 1 || https < 1 || app != 1 || gitlab != 1) exit 27 }
'; then
  fail_check listener_boundary_invalid
fi
printf 'listener_boundary: ok\n'
printf 'ecs_readonly: ok\n'
