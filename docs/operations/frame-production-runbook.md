# Frame Production Image Migration Runbook

Use this procedure to move legacy `/uploads/` image records to private object storage. The migration preserves record IDs and business relationships and does not delete local files.

## Before the maintenance window

1. Confirm the application is healthy and the configured PostgreSQL and private object-storage targets are the intended production resources.
2. Create and verify a PostgreSQL backup. Record its location and checksum before continuing.
3. Confirm `/srv/frame/backups/migrations/` exists as a real, administrator-controlled directory. The migration refuses a relative checkpoint path or a linked checkpoint directory.
4. Keep the legacy uploads directory unchanged throughout migration and verification.

## Migrate

1. Run the default read-only preview:

   ```sh
   npm run db:migrate:local-images -- --dry-run
   ```

2. Reconcile the reported record count, planned object count, and existing-object count with the database and uploads inventory. Resolve every missing file, invalid image, ambiguous generated-image relationship, and object collision before continuing.
3. Apply with a new absolute JSONL checkpoint path:

   ```sh
   npm run db:migrate:local-images -- --apply --checkpoint /srv/frame/backups/migrations/local-images-YYYYMMDD-HHMMSS.jsonl
   ```

4. If the command is interrupted, rerun the same apply command with the same checkpoint. Do not edit completed checkpoint entries. The command verifies existing object size and SHA-256 before reusing it and resumes unfinished records idempotently.

## Verify before changing legacy files

1. Run an integrity query and reconcile it with the successful checkpoint entries:

   ```sql
   SELECT collection,
          COUNT(*) FILTER (WHERE data->>'url' LIKE '/uploads/%' AND COALESCE(data->>'objectKey', '') = '') AS legacy_unmigrated,
          COUNT(*) FILTER (WHERE COALESCE(data->>'objectKey', '') <> '') AS object_backed
   FROM records
   WHERE collection IN ('referenceAssets', 'assets')
   GROUP BY collection
   ORDER BY collection;
   ```

2. Randomly select at least five migrated images across reference, task-source, and generated records. Open them through the application, compare them with their legacy files, and record the sampled IDs and result.
3. Confirm shared reference/task records resolve to the same bucket and ObjectKey and that generated keys retain their task/job/slot/version path.

## Recovery window

Only after the backup, count reconciliation, integrity query, and five-image sample all pass, move—not delete—the legacy uploads to `/srv/frame/backups/legacy-uploads-<date>/`. Keep that backup unchanged for 30 days.

During the 30-day window, restore the database backup and legacy uploads if integrity checks or application reads fail. Do not remove the Task 7 legacy-read compatibility branch or delete the backup as part of this migration command. After 30 days, removal requires a separate approved change and a fresh verified backup.
