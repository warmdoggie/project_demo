#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

COMPOSE_FILE="/srv/frame/app/deploy/docker-compose.production.yml"
ENV_FILE="/srv/frame/app/production.env"
RESTORE_DIR="/srv/frame/backups/restore"
SUCCESS_MARKER="${RESTORE_DIR}/last-success.json"
DRILL_DATABASE="frame_restore_drill"

notify_failure() {
  local exit_code="$1"
  local failed_line="$2"
  trap - ERR
  /srv/frame/app/notify-ops.sh frame-restore-drill "restore drill failed at line ${failed_line}" || true
  printf '{"service":"frame-restore-drill","status":"error","summary":"restore drill failed","line":%s}\n' "$failed_line" >&2
  exit "$exit_code"
}

trap 'notify_failure "$?" "$LINENO"' ERR

if [[ "$#" -lt 1 || "$#" -gt 2 ]]; then
  printf 'Usage: restore-postgres.sh <object-key> [--confirm-drop]\n' >&2
  exit 2
fi

OBJECT_KEY="$1"
DROP_CONFIRMED="false"
if [[ "${2:-}" == "--confirm-drop" ]]; then
  DROP_CONFIRMED="true"
elif [[ "$#" -eq 2 ]]; then
  printf 'The only accepted confirmation flag is --confirm-drop\n' >&2
  exit 2
fi

if [[ ! "$OBJECT_KEY" =~ ^frame/backups/postgres/[0-9]{4}/[0-9]{2}/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{6}\.sql\.gz$ ]]; then
  printf 'Object key is not an approved PostgreSQL backup key\n' >&2
  exit 2
fi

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

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --user 0 app node server/scripts/downloadPostgresBackup.js "$OBJECT_KEY" "$CONTAINER_BACKUP_FILE"
gzip -t "$BACKUP_FILE"
SHA256="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres createdb --username frame "$DRILL_DATABASE"
gzip -dc "$BACKUP_FILE" | docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres psql --username frame --set ON_ERROR_STOP=on --dbname "$DRILL_DATABASE"

RECORD_COUNT="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres psql --username frame --set ON_ERROR_STOP=on --tuples-only --no-align --dbname "$DRILL_DATABASE" --command "SELECT COUNT(*) FROM records;")"
ADMIN_COUNT="$(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres psql --username frame --set ON_ERROR_STOP=on --tuples-only --no-align --dbname "$DRILL_DATABASE" --command "SELECT COUNT(*) FROM records WHERE collection = 'users' AND data->>'role' = 'admin';")"
RECORD_COUNT="$(printf '%s' "$RECORD_COUNT" | tr -d '[:space:]')"
ADMIN_COUNT="$(printf '%s' "$ADMIN_COUNT" | tr -d '[:space:]')"
if [[ ! "$RECORD_COUNT" =~ ^[0-9]+$ || ! "$ADMIN_COUNT" =~ ^[0-9]+$ ]]; then
  printf '{"service":"frame-restore-drill","status":"error","summary":"validation queries returned invalid counts"}\n' >&2
  notify_failure 1 "$LINENO"
fi

SUCCESS_TEMP="$(mktemp "${RESTORE_DIR}/.last-success.XXXXXX.tmp")"
printf '{"service":"frame-restore-drill","status":"ok","timestamp":"%s","objectKey":"%s","sha256":"%s","recordCount":%s,"adminCount":%s,"database":"frame_restore_drill"}\n' "$TIMESTAMP" "$OBJECT_KEY" "$SHA256" "$RECORD_COUNT" "$ADMIN_COUNT" > "$SUCCESS_TEMP"
mv -- "$SUCCESS_TEMP" "$SUCCESS_MARKER"

if [[ "$DROP_CONFIRMED" == "true" ]]; then
  if [[ "$DRILL_DATABASE" != "frame_restore_drill" ]]; then
    printf 'Refusing to drop a database other than frame_restore_drill\n' >&2
    notify_failure 1 "$LINENO"
  fi
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres dropdb --username frame --if-exists "$DRILL_DATABASE"
  CLEANUP_STATUS="dropped"
else
  CLEANUP_STATUS="preserved for separate administrator review and cleanup"
fi

trap - ERR
printf '{"service":"frame-restore-drill","status":"ok","database":"frame_restore_drill","cleanup":"%s","recordCount":%s,"adminCount":%s}\n' "$CLEANUP_STATUS" "$RECORD_COUNT" "$ADMIN_COUNT"
