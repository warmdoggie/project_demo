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

## Public Nginx and HTTPS boundary

This procedure is for an Ubuntu 24.04 staging or production ECS only. Do not run these host commands from this repository's Windows workstation. The known address `172.26.52.217` is RFC1918 private space, not a DNS target; obtain the ECS **public IPv4 address** from the Alibaba Cloud console immediately before the DNS change and keep it out of repository files.

1. In Alibaba Cloud DNS, create or update the `A` record with host `frame` and the public IPv4 address confirmed above. Do not use the known private address. Wait until the following command returns exactly that same public address:

   ```sh
   dig +short frame.heciai.net
   ```

2. Before any configuration references certificate files, enable this HTTP-only bootstrap site. It keeps the ACME path reachable and deliberately does not define a TLS listener, so `nginx -t` cannot fail because certificates do not yet exist.

   ```sh
   sudo install -d -m 0755 /var/www/certbot
   sudo tee /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf >/dev/null <<'EOF'
   server {
       listen 80;
       server_name frame.heciai.net;

       location ^~ /.well-known/acme-challenge/ {
           root /var/www/certbot;
           try_files $uri =404;
       }

       location / {
           return 404;
       }
   }
   EOF
   sudo ln -s /etc/nginx/sites-available/frame.heciai.net.bootstrap.conf /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

3. Request the certificate only after DNS resolves to the confirmed public address and the bootstrap site is serving port 80:

   ```sh
   sudo certbot --nginx -d frame.heciai.net
   sudo certbot renew --dry-run
   ```

   Confirm that `/etc/letsencrypt/live/frame.heciai.net/fullchain.pem`, `/etc/letsencrypt/live/frame.heciai.net/privkey.pem`, `/etc/letsencrypt/options-ssl-nginx.conf`, and `/etc/letsencrypt/ssl-dhparams.pem` exist. Certbot may edit the bootstrap site; it is temporary and must not remain enabled with the final site.

4. Enable the final site only after the certificate and dry-run succeed. The final file uses Ubuntu 24.04 Nginx's supported `listen 443 ssl http2` form. Debian/Ubuntu includes `sites-enabled/*` from Nginx's `http {}` context, so the top-level `limit_req_zone` in this file is valid; do not move that directive into either `server {}` block.

   ```sh
   sudo install -m 0644 /srv/frame/app/deploy/nginx/frame.heciai.net.conf /etc/nginx/sites-available/frame.heciai.net.conf
   sudo rm /etc/nginx/sites-enabled/frame.heciai.net.bootstrap.conf
   sudo ln -s /etc/nginx/sites-available/frame.heciai.net.conf /etc/nginx/sites-enabled/frame.heciai.net.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

5. Verify that HTTP redirects except for `/.well-known/acme-challenge/`, HTTPS serves the application, and `/api/auth/login` is rate-limited. The final Nginx configuration proxies only to `127.0.0.1:3000`; Compose binds that port to loopback and does not publish PostgreSQL. Keep only 80 and 443 publicly reachable in the ECS security group (with SSH restricted to approved administrator addresses); do not expose 3000 or 5432. Nginx owns the single HSTS header after suppressing Helmet's upstream copy, while Helmet continues to manage the other application security headers. No WebSocket upgrade directives are configured because the current application has no WebSocket endpoint.

## Backup and health failure notification

Before enabling either timer, restrict the root-owned production environment and verify every path component. The application directory is not writable by group or other users, and the environment file is readable only by root:

```sh
sudo chown root:root /srv/frame /srv/frame/app
sudo chmod 0755 /srv/frame
sudo chown root:root /srv/frame/app/production.env
sudo chmod 0600 /srv/frame/app/production.env
sudo chmod 0750 /srv/frame/app
sudo stat -c '%U:%G %a %n' /srv/frame/app/production.env
sudo namei -l /srv/frame/app/production.env
```

The `stat` result must be exactly `root:root 600 /srv/frame/app/production.env`. Review the `namei` output and remove group/other write access from every parent before proceeding. Deployment automation that needs the application directory must use an explicitly approved group or root-mediated install step; never weaken `production.env` itself.

Install the notification hook locally on the ECS as a root-owned file; do not add the company webhook value or the installed hook to the repository. Put `OPS_ALERT_WEBHOOK_URL=<company-configured-HTTPS-webhook>` in the root-owned `/srv/frame/app/production.env`. The systemd services pass only a fixed service name and a short allow-listed summary. The hook adds the hostname and timestamp and does not send command output, object keys, URLs, credentials, environment values, or backup contents.

```sh
sudo install -o root -g root -m 0700 /dev/stdin /srv/frame/app/notify-ops.sh <<'EOF'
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

After installing the repository artifacts, copy the systemd units and logrotate file as root, run `systemd-analyze verify` on all four units, enable both timers, and inspect their next trigger times.

Each successful backup records its trusted SHA-256 in the root-owned `/srv/frame/backups/last-success.json` and in the matching file under `/srv/frame/backups/verified/*.sql.gz.sha256`. Record that checksum and object key in the operator evidence before beginning a restore drill. Supply that independently recorded checksum to restore; never calculate the expected value from the newly downloaded object:

```sh
sudo /usr/bin/bash /srv/frame/app/deploy/scripts/restore-postgres.sh \
  frame/backups/postgres/YYYY/MM/YYYY-MM-DD-HHmmss.sql.gz \
  0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --confirm-drop
```

Do not run a restore against `frame`. A restore drill downloads one explicit approved backup key into `/srv/frame/backups/restore/`, requires the trusted 64-character checksum before publication, rejects dangerous client-side psql meta-commands, and restores only as the fixed `frame_restore_runner` role with `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, and `NOINHERIT`. The role owns only the literal `frame_restore_drill` database and receives no production database object privileges. The drill validates a positive record count and at least one active administrator before writing `last-success.json`. By default it preserves the drill database for separate administrator review and cleanup. For an approved unattended drill, pass `--confirm-drop` at the start so an existing literal drill is safely cleared before the new run and a successful run removes the drill database and role before publishing success; failed runs retain their database, role, and downloaded evidence.
