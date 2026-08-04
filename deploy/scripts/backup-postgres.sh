#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
OPERATIONS_SNAPSHOT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
if [[ "$OPERATIONS_SNAPSHOT_ROOT" != /usr/local/lib/frame-operations/releases/* ]]; then
  printf 'backup-postgres.sh must run from a pinned root-owned operations snapshot\n' >&2
  exit 1
fi
COMPOSE_FILE="$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml"
ENV_FILE="/etc/frame/production.env"
STAGING_DIR="/srv/frame/backups/staging"
VERIFIED_DIR="/srv/frame/backups/verified"
SUCCESS_MARKER="/srv/frame/backups/last-success.json"
LOCK_FILE="/run/lock/frame-backup.lock"
NOTIFY_HOOK="/usr/local/sbin/frame-notify-ops"
TEMP_BACKUP=""
TEMP_CHECKSUM=""
SUCCESS_TEMP=""

notify_failure() {
  local exit_code="$1"
  local failed_line="$2"
  trap - ERR
  "$NOTIFY_HOOK" frame-backup "backup failed at line ${failed_line}" || true
  printf '{"service":"frame-backup","status":"error","summary":"backup failed","line":%s}\n' "$failed_line" >&2
  exit "$exit_code"
}

cleanup_unpublished_temporaries() {
  local exit_code="$?"
  local temporary
  trap - EXIT
  for temporary in "$TEMP_BACKUP" "$TEMP_CHECKSUM" "$SUCCESS_TEMP"; do
    if [[ -n "$temporary" && -e "$temporary" ]]; then
      rm -f -- "$temporary" || exit_code=1
    fi
  done
  exit "$exit_code"
}

trap cleanup_unpublished_temporaries EXIT
trap 'notify_failure "$?" "$LINENO"' ERR

exec 9>"$LOCK_FILE"
flock -n 9 || notify_failure 75 "$LINENO"

install -d -m 0700 "$STAGING_DIR" "$VERIFIED_DIR"

IMAGE_TAG="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' frame-app)"
if [[ ! "$IMAGE_TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ || "$IMAGE_TAG" == "latest" ]]; then
  printf '{"service":"frame-backup","status":"error","summary":"running app image has no immutable tag"}\n' >&2
  notify_failure 1 "$LINENO"
fi
export IMAGE_TAG

TIMESTAMP="$(date -u +%Y-%m-%d-%H%M%S)"
YEAR="${TIMESTAMP:0:4}"
MONTH="${TIMESTAMP:5:2}"
BACKUP_NAME="${TIMESTAMP}.sql.gz"
OBJECT_KEY="frame/backups/postgres/${YEAR}/${MONTH}/${BACKUP_NAME}"
BACKUP_FILE="${STAGING_DIR}/${BACKUP_NAME}"
CONTAINER_BACKUP_FILE="/var/backups/frame/staging/${BACKUP_NAME}"
TEMP_BACKUP="$(mktemp "${STAGING_DIR}/.${BACKUP_NAME}.XXXXXX.tmp")"

docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T postgres sh -Eeuc 'exec pg_dump --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --format=plain --no-owner --no-acl' | gzip -9 > "$TEMP_BACKUP"
chmod 0600 "$TEMP_BACKUP"
ln -- "$TEMP_BACKUP" "$BACKUP_FILE"
rm -- "$TEMP_BACKUP"
TEMP_BACKUP=""

SHA256="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame exec -T --user 0 app node server/scripts/uploadPostgresBackup.js "$CONTAINER_BACKUP_FILE" "$OBJECT_KEY"

VERIFIED_FILE="${VERIFIED_DIR}/${BACKUP_NAME}"
ln -- "$BACKUP_FILE" "$VERIFIED_FILE"
rm -- "$BACKUP_FILE"
CHECKSUM_FILE="${VERIFIED_FILE}.sha256"
TEMP_CHECKSUM="$(mktemp "${VERIFIED_DIR}/.${BACKUP_NAME}.sha256.XXXXXX.tmp")"
printf '%s  %s\n' "$SHA256" "$BACKUP_NAME" > "$TEMP_CHECKSUM"
ln -- "$TEMP_CHECKSUM" "$CHECKSUM_FILE"
rm -- "$TEMP_CHECKSUM"
TEMP_CHECKSUM=""

SUCCESS_TEMP="$(mktemp "/srv/frame/backups/.last-success.XXXXXX.tmp")"
printf '{"service":"frame-backup","status":"ok","timestamp":"%s","objectKey":"%s","sha256":"%s"}\n' "$TIMESTAMP" "$OBJECT_KEY" "$SHA256" > "$SUCCESS_TEMP"
mv -- "$SUCCESS_TEMP" "$SUCCESS_MARKER"
SUCCESS_TEMP=""

# Retain the current seven-day boundary minute; delete from the first complete minute beyond it.
find "$VERIFIED_DIR" -maxdepth 1 -type f \( -name '*.sql.gz' -o -name '*.sql.gz.sha256' \) -mmin +10080 -delete
trap - ERR
printf '{"service":"frame-backup","status":"ok","objectKey":"%s","sha256":"%s"}\n' "$OBJECT_KEY" "$SHA256"
