# FRAME and GitLab Shared-Ingress Runbook

Use this runbook only when an existing GitLab installation at `/srv/gitlab` already owns public ports 80/443 and FRAME is installed at `/srv/frame/app` on the same Ubuntu 24.04 ECS. This coexistence rollout always uses the two-phase first-release flow: `--prepare-first`, ingress cutover, then `--resume-first`. Do not substitute the dedicated-host normal first release.

Run host commands only on the approved ECS. Do not expose or record certificate private keys, production secrets, GitLab credentials, public IP addresses, or database content. The cutover script changes only reviewed ingress configuration. It never restores or deletes GitLab data, logs, repositories, or database state.

## 1. Preconditions and read-only preflight

Complete the shared-ingress bootstrap and production environment preparation first. Nginx must remain stopped, GitLab must be healthy, `/srv/frame/app` must be the clean approved checkout, and the GitLab certificate and key must already exist. Install the independently approved candidate into the root-owned operations store before preflight; every later root operation runs only through that immutable launcher snapshot. Any later bootstrap rerun uses `sudo /usr/local/sbin/frame-operations bootstrap "<approved-full-sha>"`; the SHA argument is mandatory. The preflight acquires only the transient `/run/lock` lock and performs no persistent configuration write. It checks GitLab health, Docker Compose `!override` rendering, certificate lifetime and certificate/key correspondence without printing key material, and current Nginx syntax.

```sh
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo /usr/local/sbin/frame-operations install "$SHARED_INGRESS_CANDIDATE_SHA"
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch --preflight
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
sudo systemctl is-active nginx || true
```

The required results are `shared ingress preflight passed`, `healthy`, and an inactive Nginx. Stop if any result differs.

## 2. Prepare the unpublished first FRAME release

Use the independently approved full lowercase commit SHA. Preparation builds only from a replacement-disabled Git archive of that commit, retains its commit and archive SHA-256 under root-only `/srv/frame/releases/build-evidence/<sha>`, verifies the exact app and PostgreSQL containers, then stops only the unpublished app. It must not publish `/srv/frame/releases/state`. Preserve the initialized PostgreSQL and stopped app for `--resume-first`; never fall back to the ordinary first-release command during this cohost procedure.

```sh
FIRST_RELEASE_SHA='0123456789abcdef0123456789abcdef01234567'
if [[ ! "$FIRST_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'FIRST_RELEASE_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
fi
sudo /usr/local/sbin/frame-operations release \
  --prepare-first "$FIRST_RELEASE_SHA"
sudo test ! -e /srv/frame/releases/state
sudo docker inspect --format '{{.State.Status}} {{ index .Config.Labels "org.opencontainers.image.revision" }}' frame-app
```

The app must be stopped, its revision must equal `FIRST_RELEASE_SHA`, and release state must remain absent.

## 3. Cut over the shared ingress

This is the only short GitLab downtime step. The confirmation flag is mandatory. The script first creates `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress`, records every managed file, installs the reviewed loopback override and bootstrap sites, validates Nginx, then stops and recreates GitLab on `127.0.0.1:8181`. Record the exact rollback directory printed on success. If any post-stop check fails, the EXIT handler stops Nginx, restores recorded files, recreates GitLab with its original ports, and waits for healthy status.

```sh
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch \
  --apply --confirm-gitlab-downtime
```

Do not continue unless the command exits zero, GitLab is healthy, and its output provides the deterministic rollback directory.

## 4. Issue both public certificates through webroot

The bootstrap sites serve `/.well-known/acme-challenge/` from `/var/www/certbot`. Issue separate certificates for both exact domains. Do not use a Certbot mode that rewrites Nginx configuration. Finalization installs the reviewed deploy hook and runs the renewal proof itself; do not run a separate post-finalize renewal command.

```sh
CERTBOT_EMAIL='<approved-operations-email>'
sudo certbot certonly --webroot --webroot-path /var/www/certbot \
  --domain gitlab.heciai.net --non-interactive --agree-tos --email "$CERTBOT_EMAIL"
sudo certbot certonly --webroot --webroot-path /var/www/certbot \
  --domain frame.heciai.net --non-interactive --agree-tos --email "$CERTBOT_EMAIL"
```

Stop if either issuance fails.

## 5. Replace bootstrap sites with reviewed final sites

Finalize only after both certificate lineages exist. For each domain, the root-owned switch snapshot requires trusted `cert.pem`, `chain.pem`, `fullchain.pem`, and `privkey.pem` live links to one identical numbered archive generation. It also requires all four renewal paths plus `[renewalparams]` with the `webroot` authenticator, exact `/var/www/certbot` webroot, and no Nginx installer. It validates the exact apply candidate and staging manifest, installs the staged final sites, shared TLS policy, and Certbot deploy hook, compares every installed byte, removes the temporary default-reject link, validates and reloads Nginx, then runs `certbot renew --dry-run --run-deploy-hooks`. Success is printed and rollback is disarmed only after that integrated gate passes; any failure automatically restores the original GitLab ingress.

```sh
INGRESS_BACKUP_DIRECTORY='/srv/gitlab/admin-backups/20260804T120000Z/shared-ingress'
if [[ ! "$INGRESS_BACKUP_DIRECTORY" =~ ^/srv/gitlab/admin-backups/[0-9]{8}T[0-9]{6}Z/shared-ingress$ ]]; then
  printf 'INGRESS_BACKUP_DIRECTORY must be the exact directory printed by apply\n' >&2
  exit 2
fi
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch \
  --finalize "$INGRESS_BACKUP_DIRECTORY"
```

## 6. Resume the exact prepared release

Resume only the same SHA prepared in step 2. This recovery path verifies the stopped unpublished containers and initialized PostgreSQL, starts that exact app, performs health and baseline-backup checks, and only then publishes release state.

```sh
sudo /usr/local/sbin/frame-operations release \
  --resume-first "$FIRST_RELEASE_SHA"
```

## 7. Verify both services

Require loopback-only GitLab publishing, healthy containers, valid Nginx, public GitLab sign-in, and the exact FRAME health identity. Keep the ECS security group closed to 3000, 5432, and 8181.

```sh
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
sudo docker inspect frame-app --format '{{.State.Health.Status}} {{ index .Config.Labels "org.opencontainers.image.revision" }}'
sudo docker compose -f /srv/gitlab/compose.yml \
  -f /srv/gitlab/compose.override.yml config --quiet
sudo docker port gitlab
sudo nginx -t
curl --fail --silent --show-error --location --max-time 10 \
  --output /dev/null https://gitlab.heciai.net/users/sign_in
curl --fail --silent --show-error --max-time 10 \
  https://frame.heciai.net/api/health
```

Record only non-secret health, certificate, exact-SHA, backup, and rollback-directory evidence.

## 8. Roll back the ingress

Use only the exact absolute directory printed by the successful apply. Do not abbreviate it, use `..`, add a trailing slash, or pass a symlink. Rollback stops shared Nginx, restores only the manifest-recorded files, recreates GitLab with its original ports, and waits for healthy status. It does not touch FRAME or GitLab data. If apply already reported that automatic rollback succeeded, verify GitLab and investigate before deciding whether a manual rollback is necessary.

```sh
INGRESS_BACKUP_DIRECTORY='/srv/gitlab/admin-backups/20260804T120000Z/shared-ingress'
if [[ ! "$INGRESS_BACKUP_DIRECTORY" =~ ^/srv/gitlab/admin-backups/[0-9]{8}T[0-9]{6}Z/shared-ingress$ ]]; then
  printf 'INGRESS_BACKUP_DIRECTORY must be the exact directory printed by apply\n' >&2
  exit 2
fi
sudo /usr/local/sbin/frame-operations switch \
  --rollback "$INGRESS_BACKUP_DIRECTORY"
sudo docker inspect gitlab --format '{{.State.Health.Status}}'
```

After rollback, GitLab must be healthy on its original ingress and Nginx remains stopped. Do not run `--resume-first` unless the reviewed shared-ingress cutover is completed again.
