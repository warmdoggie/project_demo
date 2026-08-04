#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
OPERATIONS_SNAPSHOT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
if [[ "$OPERATIONS_SNAPSHOT_ROOT" != /usr/local/lib/frame-operations/releases/* ]]; then
  printf 'restore-postgres.sh must run from a pinned root-owned operations snapshot\n' >&2
  exit 1
fi
COMPOSE_FILE="$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml"
ENV_FILE="/etc/frame/production.env"
RESTORE_DIR="/srv/frame/backups/restore"
SUCCESS_MARKER="${RESTORE_DIR}/last-success.json"
DRILL_DATABASE="frame_restore_drill"
RESTORE_ROLE="frame_restore_runner"
LOCK_FILE="/run/lock/frame-restore.lock"
NOTIFY_HOOK="/usr/local/sbin/frame-notify-ops"

notify_failure() {
  local exit_code="$1"
  local failed_line="$2"
  trap - ERR
  "$NOTIFY_HOOK" frame-restore-drill "restore drill failed at line ${failed_line}" || true
  printf '{"service":"frame-restore-drill","status":"error","summary":"restore drill failed","line":%s}\n' "$failed_line" >&2
  exit "$exit_code"
}

trap 'notify_failure "$?" "$LINENO"' ERR

acquire_restore_lock() {
  exec 9>"$LOCK_FILE"
  flock -n 9 || notify_failure 75 "$LINENO"
}

assert_cleanup_literals() {
  if [[ "$DRILL_DATABASE" != "frame_restore_drill" ]]; then
    printf 'Refusing to drop a database other than frame_restore_drill\n' >&2
    notify_failure 1 "$LINENO"
  fi
  if [[ "$RESTORE_ROLE" != "frame_restore_runner" ]]; then
    printf 'Refusing to drop a role other than frame_restore_runner\n' >&2
    notify_failure 1 "$LINENO"
  fi
}

cleanup_drill() {
  assert_cleanup_literals
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --env DRILL_DATABASE="$DRILL_DATABASE" postgres sh -Eeuc 'exec dropdb --username "$POSTGRES_USER" --if-exists "$DRILL_DATABASE"'
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres sh -Eeuc 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=on --command "DROP ROLE IF EXISTS frame_restore_runner;"'
}

scan_dump_forbidden_meta_commands() {
  local pipeline_statuses
  local gzip_status
  local grep_status

  trap - ERR
  set +e
  gzip -dc "$BACKUP_FILE" | grep -aE '^[[:space:]]*\\(connect|c|!|copy)([[:space:]]|$)' >/dev/null
  pipeline_statuses=("${PIPESTATUS[@]}")
  set -e
  trap 'notify_failure "$?" "$LINENO"' ERR

  gzip_status="${pipeline_statuses[0]}"
  grep_status="${pipeline_statuses[1]}"
  if (( gzip_status != 0 )); then
    printf '{"service":"frame-restore-drill","status":"error","summary":"dump could not be read for psql meta-command scan"}\n' >&2
    notify_failure 1 "$LINENO"
  fi
  if (( grep_status == 0 )); then
    printf '{"service":"frame-restore-drill","status":"error","summary":"dump contains a forbidden psql meta-command"}\n' >&2
    notify_failure 1 "$LINENO"
  fi
  if (( grep_status != 1 )); then
    printf '{"service":"frame-restore-drill","status":"error","summary":"psql meta-command scan failed"}\n' >&2
    notify_failure 1 "$LINENO"
  fi
}

if [[ "$#" -lt 2 || "$#" -gt 3 ]]; then
  printf 'Usage: restore-postgres.sh <object-key> <expected-sha256> [--confirm-drop]\n' >&2
  exit 2
fi

OBJECT_KEY="$1"
EXPECTED_SHA256="$2"
DROP_CONFIRMED="false"
if [[ "${3:-}" == "--confirm-drop" ]]; then
  DROP_CONFIRMED="true"
elif [[ "$#" -eq 3 ]]; then
  printf 'The only accepted confirmation flag is --confirm-drop\n' >&2
  exit 2
fi

if [[ ! "$OBJECT_KEY" =~ ^frame/backups/postgres/[0-9]{4}/[0-9]{2}/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{6}\.sql\.gz$ ]]; then
  printf 'Object key is not an approved PostgreSQL backup key\n' >&2
  exit 2
fi
if [[ ! "$EXPECTED_SHA256" =~ ^[a-f0-9]{64}$ ]]; then
  printf 'Expected SHA-256 must be exactly 64 lowercase hexadecimal characters\n' >&2
  exit 2
fi

acquire_restore_lock
install -d -m 0700 "$RESTORE_DIR"
IMAGE_TAG="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app)"
if [[ ! "$IMAGE_TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ || "$IMAGE_TAG" == "latest" ]]; then
  printf '{"service":"frame-restore-drill","status":"error","summary":"running app image has no immutable tag"}\n' >&2
  notify_failure 1 "$LINENO"
fi
export IMAGE_TAG

BACKUP_NAME="${OBJECT_KEY##*/}"
TIMESTAMP="$(date -u +%Y-%m-%d-%H%M%S)"
BACKUP_FILE="${RESTORE_DIR}/${TIMESTAMP}-${BACKUP_NAME}"
CONTAINER_BACKUP_FILE="/var/backups/frame/restore/${TIMESTAMP}-${BACKUP_NAME}"

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --user 0 app node server/scripts/downloadPostgresBackup.js "$OBJECT_KEY" "$CONTAINER_BACKUP_FILE" "$EXPECTED_SHA256"
gzip -t "$BACKUP_FILE"
SHA256="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
if [[ "$SHA256" != "$EXPECTED_SHA256" ]]; then
  printf '{"service":"frame-restore-drill","status":"error","summary":"download changed after checksum verification"}\n' >&2
  notify_failure 1 "$LINENO"
fi

scan_dump_forbidden_meta_commands

DATABASE_EXISTS="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres sh -Eeuc 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=on --tuples-only --no-align --command "$1"' -- "SELECT 1 FROM pg_database WHERE datname = 'frame_restore_drill';")"
ROLE_EXISTS="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres sh -Eeuc 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=on --tuples-only --no-align --command "$1"' -- "SELECT 1 FROM pg_roles WHERE rolname = 'frame_restore_runner';")"
DATABASE_EXISTS="$(printf '%s' "$DATABASE_EXISTS" | tr -d '[:space:]')"
ROLE_EXISTS="$(printf '%s' "$ROLE_EXISTS" | tr -d '[:space:]')"
if [[ ! "$DATABASE_EXISTS" =~ ^(1)?$ || ! "$ROLE_EXISTS" =~ ^(1)?$ ]]; then
  printf '{"service":"frame-restore-drill","status":"error","summary":"existing drill state could not be determined"}\n' >&2
  notify_failure 1 "$LINENO"
fi
if [[ "$DATABASE_EXISTS" == "1" || "$ROLE_EXISTS" == "1" ]]; then
  if [[ "$DROP_CONFIRMED" == "true" ]]; then
    cleanup_drill
  else
    printf 'existing drill database or role requires --confirm-drop; evidence was preserved\n' >&2
    notify_failure 1 "$LINENO"
  fi
fi

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres sh -Eeuc 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=on --command "CREATE ROLE frame_restore_runner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;"'
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --env RESTORE_ROLE="$RESTORE_ROLE" --env DRILL_DATABASE="$DRILL_DATABASE" postgres sh -Eeuc 'exec createdb --username "$POSTGRES_USER" --owner "$RESTORE_ROLE" "$DRILL_DATABASE"'
gzip -dc "$BACKUP_FILE" | docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --env RESTORE_ROLE="$RESTORE_ROLE" --env DRILL_DATABASE="$DRILL_DATABASE" postgres sh -Eeuc 'exec psql --username "$RESTORE_ROLE" --set ON_ERROR_STOP=on --dbname "$DRILL_DATABASE"'

RECORD_COUNT="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --env RESTORE_ROLE="$RESTORE_ROLE" --env DRILL_DATABASE="$DRILL_DATABASE" postgres sh -Eeuc 'exec psql --username "$RESTORE_ROLE" --set ON_ERROR_STOP=on --tuples-only --no-align --dbname "$DRILL_DATABASE" --command "$1"' -- "SELECT COUNT(*) FROM records;")"
ADMIN_COUNT="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --env RESTORE_ROLE="$RESTORE_ROLE" --env DRILL_DATABASE="$DRILL_DATABASE" postgres sh -Eeuc 'exec psql --username "$RESTORE_ROLE" --set ON_ERROR_STOP=on --tuples-only --no-align --dbname "$DRILL_DATABASE" --command "$1"' -- "SELECT COUNT(*) FROM records WHERE collection = 'users' AND data->>'role' = 'admin' AND data->>'status' = 'active';")"
RECORD_COUNT="$(printf '%s' "$RECORD_COUNT" | tr -d '[:space:]')"
ADMIN_COUNT="$(printf '%s' "$ADMIN_COUNT" | tr -d '[:space:]')"
if [[ ! "$RECORD_COUNT" =~ ^[0-9]+$ || ! "$ADMIN_COUNT" =~ ^[0-9]+$ ]]; then
  printf '{"service":"frame-restore-drill","status":"error","summary":"validation queries returned invalid counts"}\n' >&2
  notify_failure 1 "$LINENO"
fi
if (( RECORD_COUNT == 0 || ADMIN_COUNT == 0 )); then
  printf '{"service":"frame-restore-drill","status":"error","summary":"validation requires records and an active administrator"}\n' >&2
  notify_failure 1 "$LINENO"
fi

CLEANUP_STATUS="preserved for separate administrator review and cleanup"
if [[ "$DROP_CONFIRMED" == "true" ]]; then
  cleanup_drill
  CLEANUP_STATUS="dropped"
fi

SUCCESS_TEMP="$(mktemp "${RESTORE_DIR}/.last-success.XXXXXX.tmp")"
printf '{"service":"frame-restore-drill","status":"ok","timestamp":"%s","objectKey":"%s","sha256":"%s","recordCount":%s,"adminCount":%s,"database":"frame_restore_drill"}\n' "$TIMESTAMP" "$OBJECT_KEY" "$SHA256" "$RECORD_COUNT" "$ADMIN_COUNT" > "$SUCCESS_TEMP"
mv -- "$SUCCESS_TEMP" "$SUCCESS_MARKER"

trap - ERR
printf '{"service":"frame-restore-drill","status":"ok","database":"frame_restore_drill","cleanup":"%s","recordCount":%s,"adminCount":%s}\n' "$CLEANUP_STATUS" "$RECORD_COUNT" "$ADMIN_COUNT"
