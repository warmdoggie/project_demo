# Frame Production Migration Runbook

> **Shared-host warning:** If an existing GitLab installation already owns ports 80/443, follow the [FRAME and GitLab shared-ingress runbook](./frame-gitlab-cohost-runbook.md) instead of this runbook's dedicated-host Nginx section. That coexistence flow requires `--prepare-first`, ingress cutover, then `--resume-first`.

This runbook covers the separately authorized legacy image and workspace-ownership migrations. Both preserve record IDs and business relationships and neither deletes local files, existing images, or OSS objects.

## Before the maintenance window

1. Confirm the application is healthy and the configured PostgreSQL and private object-storage targets are the intended production resources. Announce a maintenance window; no user may write data from the stop command below until the exact-SHA app restart after reconciliation.
2. Create and verify a PostgreSQL backup. Record its location and checksum before continuing.
3. Confirm `/srv/frame/backups/migrations/` exists as a real, administrator-controlled directory. The migration refuses a relative checkpoint path or a linked checkpoint directory.
4. Keep the legacy uploads directory unchanged throughout migration and verification.

## Enter maintenance and migrate

1. Set the independently approved application and operations full lowercase Git SHAs, validate both, confirm both local image labels equal the application SHA, then stop only the application service. PostgreSQL must remain healthy. Do not continue if either approval, the image, container set, or database health differs.

   ```sh
   MIGRATION_SHA='<approved-full-sha>'
   FRAME_OPERATIONS_SHA='<approved-operations-full-sha>'
   if [[ ! "$MIGRATION_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'MIGRATION_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   if [[ ! "$FRAME_OPERATIONS_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'FRAME_OPERATIONS_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   sudo /usr/local/sbin/frame-operations install "$FRAME_OPERATIONS_SHA"
   FRAME_OPERATIONS_ROOT="/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_SHA"
   if [[ "$(sudo realpath -e -- /usr/local/lib/frame-operations/current)" != "$FRAME_OPERATIONS_ROOT" ]]; then
     printf 'current operations snapshot must equal FRAME_OPERATIONS_SHA\n' >&2
     exit 2
   fi
   sudo /usr/bin/bash -c 'cd -- "$1" && sha256sum --check --strict manifest.sha256 >/dev/null' _ "$FRAME_OPERATIONS_ROOT"
   sudo docker image inspect frame-app:"$MIGRATION_SHA" \
     --format '{{ index .Config.Labels "org.opencontainers.image.revision" }} {{ index .Config.Labels "org.opencontainers.image.version" }}'
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame stop app
   sudo docker inspect --format '{{.State.Running}}' frame-app
   sudo docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-postgres
   ```

   The two image labels printed on the first line must both equal `MIGRATION_SHA`; the app running state must be `false`; PostgreSQL health must be `healthy`. Stopping the app is the serialization boundary for this migration: never run either one-off command while the application accepts business traffic.

2. Run the read-only preview in a one-off container based on that exact image. Compose supplies the root-owned production environment and the service's private-database plus egress networks; the added mounts expose legacy bytes read-only and checkpoints at the container path expected by the migration.

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateLocalImagesToObjectStorage.js --dry-run
   ```

3. Reconcile the reported record count, planned object count, and existing-object count with the database and uploads inventory. Resolve every missing file, invalid image, ambiguous generated-image relationship, and object collision before continuing. Keep the app stopped.
4. Apply from the same exact image with a new container-visible absolute JSONL checkpoint path:

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateLocalImagesToObjectStorage.js \
     --apply --checkpoint /var/backups/frame/migrations/local-images-YYYYMMDD-HHMMSS.jsonl
   ```

5. If the command is interrupted, keep the app stopped and rerun the same apply command with the same checkpoint. Do not edit completed checkpoint entries. The command verifies existing object size and SHA-256 before reusing it and resumes unfinished records idempotently.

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

2. Reconcile the successful checkpoint entries against PostgreSQL and OSS while the app remains stopped. Confirm shared reference/task records resolve to the same bucket and ObjectKey and that generated keys retain their task/job/slot/version path.
3. Only after the checkpoint/database/OSS reconciliation passes, restart the exact approved application image and require its health version to equal `MIGRATION_SHA`:

   ```sh
   sudo env IMAGE_TAG="$MIGRATION_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame up -d app
   ```

4. Randomly select at least five migrated images across reference, task-source, and generated records. Open them through the application, compare them with their legacy files, and record the sampled IDs and result. If reconciliation or restart fails, keep business traffic blocked; do not fabricate a checkpoint, edit release state, or move legacy files.

## Recovery window

Only after the backup, count reconciliation, integrity query, and five-image sample all pass, move—not delete—the legacy uploads to `/srv/frame/backups/legacy-uploads-<date>/`. Keep that backup unchanged for 30 days.

During the 30-day window, restore the database backup and legacy uploads if integrity checks or application reads fail. Do not remove the Task 7 legacy-read compatibility branch or delete the backup as part of this migration command. After 30 days, removal requires a separate approved change and a fresh verified backup.

## Workspace ownership migration (separate authorization required)

This is a separate maintenance window from the image migration above. A real dry-run or apply against business PostgreSQL requires explicit data-owner authorization for that exact step; repository verification is not authorization. The migration never deletes records, local images, OSS objects, IDs, URLs, or ObjectKeys. It only assigns exact existing user IDs to task/reference roots or quarantines unmatched roots as `legacy-unowned`.

Use this fixed order: approved backup -> stop app while PostgreSQL remains healthy -> exact-SHA one-off dry-run -> reconcile matched/quarantined/orphan counts -> separately approved apply with a checkpoint under `/var/backups/frame/migrations` -> integrity query -> maintenance-only A/B/admin access probes -> restart the same SHA.

1. Complete an approved PostgreSQL backup and independently record its object key and trusted SHA-256. Set the independently approved application and operations SHAs, validate both, verify both OCI labels equal the application SHA, then stop only the application. Do not continue unless both approvals are exact full SHAs, `frame-app` is stopped, and `frame-postgres` is healthy.

   ```sh
   OWNERSHIP_SHA='<approved-full-sha>'
   FRAME_OPERATIONS_SHA='<approved-operations-full-sha>'
   if [[ ! "$OWNERSHIP_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'OWNERSHIP_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   if [[ ! "$FRAME_OPERATIONS_SHA" =~ ^[a-f0-9]{40}$ ]]; then
     printf 'FRAME_OPERATIONS_SHA must be one approved full lowercase Git SHA\n' >&2
     exit 2
   fi
   sudo /usr/local/sbin/frame-operations install "$FRAME_OPERATIONS_SHA"
   FRAME_OPERATIONS_ROOT="/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_SHA"
   if [[ "$(sudo realpath -e -- /usr/local/lib/frame-operations/current)" != "$FRAME_OPERATIONS_ROOT" ]]; then
     printf 'current operations snapshot must equal FRAME_OPERATIONS_SHA\n' >&2
     exit 2
   fi
   sudo /usr/bin/bash -c 'cd -- "$1" && sha256sum --check --strict manifest.sha256 >/dev/null' _ "$FRAME_OPERATIONS_ROOT"
   sudo docker image inspect frame-app:"$OWNERSHIP_SHA" \
     --format '{{ index .Config.Labels "org.opencontainers.image.revision" }} {{ index .Config.Labels "org.opencontainers.image.version" }}'
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame stop app
   sudo docker inspect --format '{{.State.Running}}' frame-app
   sudo docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-postgres
   ```

2. After authorization for the real dry-run, execute it from the exact approved image. Keep the app stopped. The command prints the complete deterministic entry list and summary but performs no database or checkpoint write.

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateWorkspaceOwnership.js --dry-run
   ```

3. Reconcile every `matched`, `quarantined`, `unchanged`, `inherited`, `orphans`, and `ownerChanges` count against the approved database inventory. Exact `createdBy` user IDs may match; names and email addresses must remain quarantined. Resolve unexpected owners or orphans before apply, keep the app stopped, and obtain separate apply authorization tied to the same backup and SHA.

4. Apply once with a new absolute container-visible checkpoint path. The command creates the checkpoint exclusively and fsyncs all planned entries before the single PostgreSQL update. Never reuse, edit, replace, or symlink a checkpoint path.

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame \
     run --rm --no-deps --user 0 \
     --volume /srv/frame/backups:/var/backups/frame \
     --workdir /app app \
     node server/scripts/migrateWorkspaceOwnership.js \
     --apply --checkpoint /var/backups/frame/migrations/workspace-ownership-YYYYMMDD-HHMMSS.jsonl
   ```

5. Reconcile the checkpoint's planned and committed entries, then run the integrity query while the app remains stopped. The root total must equal `owned + legacy_unowned`, every owned root must reference an existing user ID, and descendants must retain their original IDs, task IDs, URLs, and ObjectKeys.

   ```sql
   SELECT collection,
          COUNT(*) AS root_total,
          COUNT(*) FILTER (WHERE NULLIF(data->>'ownerUserId', '') IS NOT NULL) AS owned,
          COUNT(*) FILTER (WHERE data->>'ownershipState' = 'legacy-unowned') AS legacy_unowned
   FROM records
   WHERE collection IN ('tasks', 'referenceAssets')
   GROUP BY collection
   ORDER BY collection;
   ```

6. Before reopening public traffic, use a maintenance-only one-off container from the same `OWNERSHIP_SHA`, bound to an alternate loopback port that Nginx does not proxy, and run approved A/B/admin probes. User A must not list/read/write B data; B must not list/read/write A data; the administrator must read A, B, and `legacy-unowned` data while every foreign business write returns `READ_ONLY_ADMIN_ACCESS` with no database, object-storage, or queue side effect. Remove the one-off container after recording non-secret evidence. Do not put test passwords, cookies, public IPs, or business records in this repository or the checkpoint.

7. Only after the backup, counts, checkpoint, integrity query, and maintenance probes reconcile, restart the same exact SHA and require loopback/public health identity to equal it. If any check fails, keep public traffic blocked and preserve PostgreSQL, images, checkpoint, containers, and logs for incident review; do not rerun apply with a new checkpoint or restore without separate approval.

   ```sh
   sudo env IMAGE_TAG="$OWNERSHIP_SHA" docker compose \
     -f "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml" \
     --env-file /etc/frame/production.env -p frame up -d app
   ```

## Public Nginx and HTTPS boundary

This procedure is for an Ubuntu 24.04 staging or production ECS only. Do not run these host commands from this repository's Windows workstation. The known address `172.26.52.217` is RFC1918 private space, not a DNS target; obtain the ECS **public IPv4 address** from the Alibaba Cloud console immediately before the DNS change and keep it out of repository files.

1. In Alibaba Cloud DNS, create or update the `A` record with host `frame` and the public IPv4 address confirmed above. Do not use the known private address. Wait until the following command returns exactly that same public address:

   ```sh
   dig +short frame.heciai.net
   ```

2. After bootstrap has installed the approved root snapshot, enable its HTTP-only bootstrap site. It keeps the ACME path reachable and deliberately does not define a TLS listener, so `nginx -t` cannot fail because certificates do not yet exist. Do not recreate this file from checkout bytes.

   ```sh
   sudo install -d -m 0755 /var/www/certbot
   sudo test -f /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf
   sudo ln -sfn /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

3. Request the certificate only after DNS resolves to the confirmed public address and the bootstrap site is serving port 80:

   ```sh
   sudo certbot --nginx -d frame.heciai.net
   sudo certbot renew --dry-run
   ```

   Confirm that `/etc/letsencrypt/live/frame.heciai.net/fullchain.pem`, `/etc/letsencrypt/live/frame.heciai.net/privkey.pem`, and the approved `/etc/nginx/snippets/frame-shared-tls.conf` exist. The final vhost does not depend on Certbot-generated options or DH-parameter helpers. Certbot may edit the bootstrap site; it is temporary and must not remain enabled with the final site.

4. Enable the final site only after the certificate and dry-run succeed. The final file uses Ubuntu 24.04 Nginx's supported `listen 443 ssl http2` form. Debian/Ubuntu includes `sites-enabled/*` from Nginx's `http {}` context, so the top-level `limit_req_zone` in this file is valid; do not move that directive into either `server {}` block.

   ```sh
   sudo test -f /etc/nginx/sites-available/frame.heciai.net.conf
   sudo test -f /etc/nginx/snippets/frame-shared-tls.conf
   sudo rm -f /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo ln -sfn /etc/nginx/sites-available/frame.heciai.net.conf /etc/nginx/sites-enabled/frame.heciai.net.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

5. Verify that HTTP redirects except for `/.well-known/acme-challenge/`, HTTPS serves the application, and `/api/auth/login` is rate-limited. The final Nginx configuration proxies only to `127.0.0.1:3000`; Compose binds that port to loopback and does not publish PostgreSQL. Keep only 80 and 443 publicly reachable in the ECS security group (with SSH restricted to approved administrator addresses); do not expose 3000 or 5432. Nginx owns the single HSTS header after suppressing Helmet's upstream copy, while Helmet continues to manage the other application security headers. No WebSocket upgrade directives are configured because the current application has no WebSocket endpoint.

## Backup and health failure notification

Before enabling either timer, restrict the root-owned production environment outside the deployment checkout and verify every path component. The application directory is not writable by group or other users, and the environment file is readable only by root:

```sh
sudo /usr/bin/bash -Eeuo pipefail -c '
  test ! -L /srv/frame
  test ! -L /srv/frame/app
  test ! -L /etc/frame
  test -d /etc/frame
  test "$(realpath -e -- /etc/frame)" = /etc/frame
  test ! -L /etc/frame/production.env
  test -f /etc/frame/production.env
  test "$(stat -c "%U:%G %a" /srv/frame)" = "root:root 755"
  test "$(stat -c "%U:%G %a" /srv/frame/app)" = "frame-deploy:frame-deploy 750"
  test "$(stat -c "%u:%g:%a" /etc/frame)" = "0:0:700"
  test "$(stat -c "%u:%g:%a" /etc/frame/production.env)" = "0:0:600"
  namei -l /etc/frame/production.env
'
```

The `stat` result must be exactly `root:root 600 /etc/frame/production.env`. Review the `namei` output and require `/etc/frame` to remain `root:root 700`. The non-login `frame-deploy` account owns only the checkout so it can run Git; it has no sudo, Docker-group, secret-read, or cloud-key access. Never put a secret copy back under `/srv/frame/app`.

Install the notification hook locally on the ECS as a root-owned file outside the Git checkout; do not add the company webhook value or the installed hook to the repository. Put `OPS_ALERT_WEBHOOK_URL=<company-configured-HTTPS-webhook>` in the root-owned `/etc/frame/production.env`. The systemd services pass only a fixed service name and a short allow-listed summary. The hook adds the hostname and timestamp and does not send command output, object keys, URLs, credentials, environment values, or backup contents. Bootstrap ownership repair is limited to `/srv/frame/app`, so reruns cannot change this hook's root ownership or dirty release Git status.

```sh
sudo install -o root -g root -m 0700 /dev/stdin /usr/local/sbin/frame-notify-ops <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail

service="${1:-}"
summary="${2:-}"
if [[ ! "$service" =~ ^[A-Za-z0-9._-]{1,64}$ || ! "$summary" =~ ^[A-Za-z0-9._\ -]{1,160}$ ]]; then
  exit 2
fi
if [[ ! "${OPS_ALERT_WEBHOOK_URL:-}" =~ ^https://[A-Za-z0-9._~:/?\&=%+-]+$ ]]; then
  exit 2
fi

hostname="$(hostname --fqdn)"
if [[ ! "$hostname" =~ ^[A-Za-z0-9.-]{1,253}$ ]]; then
  exit 2
fi
timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
payload="$(printf '{"hostname":"%s","service":"%s","timestamp":"%s","error_summary":"%s"}' "$hostname" "$service" "$timestamp" "$summary")"
printf 'url = "%s"\n' "$OPS_ALERT_WEBHOOK_URL" \
  | curl --config - --fail --silent --show-error --max-time 10 --output /dev/null \
      --header 'Content-Type: application/json' --data-binary "$payload"
EOF
```

After the root operations launcher installs the approved snapshot artifacts, verify all four installed units with `systemd-analyze verify` and confirm both timers remain disabled. Do not copy unit or logrotate bytes from the deployment checkout. Enable the timers only at the later acceptance gate after release and backup/restore evidence is complete.

Each successful backup records its trusted SHA-256 in the root-owned `/srv/frame/backups/last-success.json` and in the matching file under `/srv/frame/backups/verified/*.sql.gz.sha256`. The health check fails when this marker is older than 36 hours or more than five minutes in the future; the five-minute allowance is only for clock skew and never extends backup freshness. Record that checksum and object key in the operator evidence before beginning a restore drill. Supply that independently recorded checksum to restore; never calculate the expected value from the newly downloaded object:

```sh
sudo /usr/local/sbin/frame-operations restore \
  frame/backups/postgres/YYYY/MM/YYYY-MM-DD-HHmmss.sql.gz \
  0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --confirm-drop
```

Do not run a restore against `frame`. A restore drill downloads one explicit approved backup key into `/srv/frame/backups/restore/`, requires the trusted 64-character checksum before publication, rejects dangerous client-side psql meta-commands, and restores only as the fixed `frame_restore_runner` role with `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, and `NOINHERIT`. The role owns only the literal `frame_restore_drill` database and receives no production database object privileges. The drill validates a positive record count and at least one active administrator before writing `last-success.json`. By default it preserves the drill database for separate administrator review and cleanup. For an approved unattended drill, pass `--confirm-drop` at the start so an existing literal drill is safely cleared before the new run and a successful run removes the drill database and role before publishing success; failed runs retain their database, role, and downloaded evidence.

## Production bootstrap and release checklist

These checks are mandatory for the single Ubuntu 24.04 ECS deployment. Run host commands only on that ECS, never on a developer workstation. Keep the ECS public IP, GitLab credentials, production secrets, webhook URL, and RAM credentials out of this repository and shell transcripts. The ECS must use an attached RAM instance role; do not create an AccessKey for a browser, a repository, or this deployment.

### 1. Verify the Alibaba Cloud boundary

Record console screenshots or exported policy evidence for every item before bootstrap:

1. In the ECS console, record the instance's current public IPv4 address. In its security group, allow TCP 80 and 443 from the public Internet, allow TCP 22 only from the approved company or administrator fixed IP CIDR, and confirm there is no inbound rule for 3000 or 5432. If IPv6 is enabled, apply the same 80/443 and fixed-source SSH policy there. Host bootstrap does not change UFW, iptables, a security group, or any port rule.
2. In Alibaba Cloud DNS, verify the `A` record host is exactly `frame` and its target is that recorded ECS public IPv4 address. Confirm `dig +short frame.heciai.net` returns the same address; never commit it.
3. In OSS, verify bucket `heci-002` is private and Block Public Access is enabled. Default server-side encryption must be `AES256`, and versioning must be enabled. Lifecycle rules must expire current objects under `frame/tmp/` after 7 days, current backup objects under `frame/backups/` after 30 days, and non-current versions under `frame/` after 30 days. The only production CORS origin is `https://frame.heciai.net`; methods are exactly `GET` and `HEAD`, and credentials and wildcard origins are not allowed.
4. Verify the attached RAM instance role is least privilege. Object actions are `oss:GetObject`, `oss:PutObject`, and `oss:DeleteObject` only on `acs:oss:*:*:heci-002/frame/*`. Bucket-list access is limited to `oss:ListObjects` on `acs:oss:*:*:heci-002` with an `oss:Prefix` condition restricted to `frame/*`; object metadata/HEAD is covered by the same prefix-scoped read permission. There must be no permission outside this bucket and prefix and no user AccessKey.

Stop if any console state differs. Security-group, DNS, OSS, and RAM corrections require their normal Alibaba Cloud approval; the repository scripts do not make those changes.

### 2. Bootstrap Ubuntu 24.04

Place the approved private GitLab checkout at `/srv/frame/app` as root through the organization's credential-managed provisioning process before running bootstrap. This is the one allowed initial checkout-script invocation: the checkout directory and bootstrap interpreter input must still be root-owned and non-writable, and its exact clean HEAD must equal independent approval evidence. Do not put a personal token in a clone URL, script, environment file, or shell history. Then run:

```sh
BOOTSTRAP_SHA='0123456789abcdef0123456789abcdef01234567'
if [[ ! "$BOOTSTRAP_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'BOOTSTRAP_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
fi
sudo env BOOTSTRAP_SHA="$BOOTSTRAP_SHA" /usr/bin/bash -Eeuo pipefail -c '
  checkout_mode="$(stat -c "%U:%G %a" /srv/frame/app)"
  script_mode="$(stat -c "%U:%G %a" /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh)"
  head="$(git --no-replace-objects -C /srv/frame/app rev-parse "HEAD^{commit}")"
  dirty="$(git --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
  test "$checkout_mode" = "root:root 750"
  test "$script_mode" = "root:root 755"
  test "$head" = "$BOOTSTRAP_SHA"
  test -z "$dirty"
  FRAME_OPERATIONS_CANDIDATE_SHA="$BOOTSTRAP_SHA" /usr/bin/bash /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh
'
sudo stat -c '%U:%G %a %n' /etc/frame/production.env
sudo namei -l /etc/frame/production.env
```

The expected `stat` result is exactly `root:root 600 /etc/frame/production.env`. Bootstrap installs `/usr/local/sbin/frame-operations` and its approved immutable snapshot before handing the checkout to `frame-deploy`; later root operations must use that launcher. If bootstrap must be rerun after this one-time checkout invocation, revalidate the same approval boundary and run `sudo /usr/local/sbin/frame-operations bootstrap "$BOOTSTRAP_SHA"`; the explicit full SHA is mandatory. A valid legacy `/srv/frame/app/production.env` is migrated once, while ambiguous or unsafe legacy state fails closed. Before certificates exist bootstrap enables the HTTP-only ACME site. Frame timers remain disabled pending acceptance.

Edit `/etc/frame/production.env` only in a protected root session. Populate every value from `deploy/env/production.env.example`, plus unique initial `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_NAME`, and `DEFAULT_ADMIN_PASSWORD` values. Use the approved secret source and do not paste values into tickets or evidence. Re-run the ownership and parent-directory checks above after editing. Confirm `sudo -u frame-deploy git --no-replace-objects -C /srv/frame/app --no-optional-locks status --short` is empty. Approved later releases still fetch through `frame-deploy` and therefore require the organization's command-scoped, non-persistent private-Git credential process; never persist a token or grant Docker or broad sudo.

Complete the earlier **Public Nginx and HTTPS boundary** procedure before the first release: DNS must match, Certbot must succeed, `certbot renew --dry-run` must pass, and only then may the final Nginx site replace the HTTP bootstrap site. On the target host, verify installed units without enabling them yet:

```sh
sudo systemd-analyze verify /etc/systemd/system/frame-backup.service /etc/systemd/system/frame-backup.timer /etc/systemd/system/frame-health.service /etc/systemd/system/frame-health.timer
sudo nginx -t
sudo logrotate --debug /etc/logrotate.d/frame-nginx
```

`systemd-analyze` is a target-host check; do not treat a developer workstation result as evidence.

### 3. Release an exact ref

Approve either one exact Git tag plus its independently recorded full SHA, or one full lowercase 40-character commit SHA. Never use `latest`, a branch name, an option, or shell syntax. For a tag, the fetched commit must equal `APPROVED_RELEASE_SHA` before checkout, backup, or build. The script runs Git as `frame-deploy`. An existing installation completes a verified backup before building or replacing a service. Only when no authoritative state exists, `/srv/frame/postgres` is provably empty, and neither production container exists does the first-release path build/start first; it requires an immediate verified baseline backup after health and before publishing state.

Before any release, rollback, or first-release resume, check whether Mihomo Stage B is active. App recreation invalidates its container forwarding state. When active, obtain a separate per-operation approval to restart `mihomo.service` and accept the brief TUN/DNS rebuild, then place `--confirm-mihomo-route-refresh` immediately after `release` in the command. The release will fail before Git fetch, backup, build, or service replacement if that confirmation is absent. After every app recreation, including recovery of the recorded image, it restarts Mihomo and requires exactly one TUN plus host and `frame-app` non-billed APIMart TLS before FRAME health or release-state publication. This does not authorize a paid Provider request.

To replace an already-active Stage B config with the config from the current immutable operations snapshot, first obtain a separate Stage B configuration-update approval naming the target ECS, exact snapshot SHA, `mihomo-stage-b-update` action, and accepted brief Mihomo/TUN/DNS restart. Also obtain the timer/service approval naming `frame-mihomo-rollback.timer` and its temporary transaction-scoped `enable` then `disable` lifecycle. Then run `sudo /usr/local/sbin/frame-operations mihomo-stage-b-update` with no arguments. The transaction rejects manually edited or untrusted live configs, saves a root-only rollback copy, persistently arms the established Stage B watchdog, restarts only Mihomo, performs non-billed APIMart/Qwen and FRAME/GitLab/Nginx acceptance, and automatically restores and fully verifies the prior manifest-bound Stage B config if restart or acceptance fails. The watchdog remains armed across process death or host restart and performs the established safe Stage A rollback if synchronous recovery does not complete. Do not substitute a direct copy or manual service restart.

```sh
sudo env APPROVED_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567 /usr/local/sbin/frame-operations release v1.2.3
# With active Stage B and its separate route-refresh approval:
sudo env APPROVED_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567 /usr/local/sbin/frame-operations release --confirm-mihomo-route-refresh v1.2.3
```

The environment SHA above is approval evidence, not a value derived after fetch. For a commit approval, omit `APPROVED_RELEASE_SHA` and pass the full SHA as the only argument. The release builds from a root-only, validated, replacement-disabled Git archive of the approved commit, never from mutable checkout bytes. Save the resolved SHA, the matching `commit` and archive SHA-256 from root-only `/srv/frame/releases/build-evidence/<sha>`, backup object key and trusted SHA-256, health evidence, and both lines of root-owned mode-600 `/srv/frame/releases/state` (`current`, then optional `previous`). The evidence file is atomically published only after the archive-context image build succeeds. The state file is authoritative and is published by one atomic rename only after required health and backup. A first-release baseline-backup or state-publication failure stops the unpublished app, restores the prior APP_VERSION, leaves PostgreSQL and the exact stopped app container intact, and leaves no state; an existing-release failure preserves the prior state and recovers the recorded app or stops explicitly. No path performs a database restore.

When `/srv/frame/releases/state` is absent, use this decision tree; never create or edit release state manually and never delete initialized PostgreSQL to force the normal first-release path:

1. If `/srv/frame/postgres` is provably empty and neither production container exists, run the normal exact-ref release command above.
2. If PostgreSQL has `PG_VERSION` exactly `16`, the only `frame-*` containers are `frame-app` and `frame-postgres`, the stopped app container's two OCI labels equal the approved unpublished SHA, and the checkout is clean at that same SHA, resume safely:

   ```sh
   sudo /usr/local/sbin/frame-operations release \
     --resume-first 0123456789abcdef0123456789abcdef01234567
   ```

   Recovery does not fetch, checkout, build, restore, or delete data. It starts that exact image, requires matching loopback/public health identity, reruns the verified baseline backup, and atomically publishes state. Another health, backup, or publication failure stops the app and remains eligible for the same exact recovery command.
3. If neither state matches exactly, stop. Preserve PostgreSQL, containers, images, environment, and logs for incident review; do not improvise state or remove data.

This repository has no general production schema-migration command in the release path. Database changes included with a release must be additive and backward-compatible with the previous app image. A destructive migration, database rollback, or restore is a separate change window with explicit data-owner approval and a verified backup; never infer one from an app rollback.

### 4. First-release acceptance and rollout

Before inviting users:

1. Sign in with the initial administrator created from the protected `DEFAULT_ADMIN_*` values. Immediately rotate the temporary password through the approved administrator process, verify the old password no longer works, and remove any temporary secret copy from the operator session.
2. Upload a test image through the application. Record its non-secret ObjectKey, confirm the object is under `heci-002/frame/`, read it back through the application, and verify the application returns a short-lived redirect or signed read while direct anonymous OSS access remains denied. Delete the test through the application and confirm the ObjectKey is no longer readable.
3. Run and verify one backup, recording its object key and independently recorded checksum:

   ```sh
   sudo /usr/local/sbin/frame-operations backup
   ```

4. Complete one restore drill using that explicit key and trusted checksum with the command in **Backup and health failure notification**. Inspect the restored record count and active administrator evidence. A production-database restore is forbidden in this drill.
5. Only after release, object, backup, and restore evidence pass, enable the timers and inspect their next runs:

   ```sh
   sudo systemctl enable --now frame-backup.timer frame-health.timer
   sudo systemctl list-timers frame-backup.timer frame-health.timer
   ```

Roll out in gates: administrator only first; then one designer plus one reviewer for 2–3 days; then at most ten total accounts. At each gate, review health, authentication, object read/write/delete, backup freshness, disk, certificate, and operator feedback. Stop expansion on any unexplained failure.

### 5. Roll back only the application image

Choose a full SHA already present locally as `frame-app:<sha>`. Rollback verifies both OCI labels, does not fetch, build, or run a database restore, switches Compose to that local image, repeats health checks, and atomically publishes the single state artifact only after success. Activation, recovery, or state-publication failure restores APP_VERSION to the recorded/original value; if recovery cannot be proven, it stops the app and returns an explicit error without changing authoritative state:

```sh
sudo /usr/local/sbin/frame-operations release --rollback 0123456789abcdef0123456789abcdef01234567
```

If the incident requires database restoration, stop after isolating traffic and obtain separate data-owner approval. Select one explicit verified backup key and its independently recorded SHA-256, document the expected data loss window, and perform the restore procedure as its own change. Never combine database restore approval with the application rollback command.
