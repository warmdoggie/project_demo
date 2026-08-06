# GitLab and FRAME Single-ECS Coexistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy FRAME from an immutable GitLab commit on the existing ECS while keeping GitLab available and routing both production domains through one host Nginx entry point.

**Architecture:** GitLab remains the private source remote. Host Nginx alone binds public `80/443`, routes `gitlab.heciai.net` to a loopback-only GitLab upstream and routes `frame.heciai.net` to `127.0.0.1:3000`; FRAME PostgreSQL stays on its private Docker network. The first FRAME release is prepared and loopback-verified before the GitLab ingress cutover, then resumed and recorded only after public HTTPS is healthy.

**Tech Stack:** Ubuntu 24.04, Docker Engine and Compose v2, GitLab CE Omnibus, Nginx, Certbot, Node.js 22, PostgreSQL 16, Bash, Node.js contract verifiers, Alibaba Cloud DNS/ECS/OSS/RAM.

## Global Constraints

- Keep GitLab, FRAME, and FRAME PostgreSQL on the existing single ECS; do not provision another server.
- Initial load is approximately three designers with one FRAME application instance.
- Python/rembg remains disabled and `BACKGROUND_REMOVAL_ENABLED=false` is mandatory.
- PostgreSQL is the only FRAME database; do not expose FRAME port `5432` publicly.
- FRAME is a browser application at `https://frame.heciai.net`; do not create an EXE.
- Formal image storage is private OSS bucket `heci-002`; never touch an existing object during preflight or deployment.
- Do not modify or commit `a.md`, `baozhen.md`, or `prompt.md`.
- GitLab loopback binding must preserve Docker JSON log rotation at `max-size: 100m`, `max-file: 5`.
- FRAME app remains loopback-only on `127.0.0.1:3000`; its containers keep `10m × 5` JSON log rotation.
- Never print or commit GitLab credentials, database passwords, session secrets, OSS/RAM secrets, Provider keys, webhook URLs, cookies, or public IP evidence.
- Any database migration, OSS test-prefix write, DNS/security-group change, GitLab interruption, or public cutover requires the explicit gate stated in its task.

---

## File Structure

- `deploy/gitlab/compose.override.yml`: complete GitLab automatic Compose override, preserving log rotation while replacing public ports with loopback-only publishing.
- `deploy/gitlab/gitlab-proxy.rb`: reviewed Omnibus settings that keep the external URL HTTPS while serving the host proxy over internal HTTP.
- `deploy/nginx/gitlab.heciai.net.bootstrap.conf`: short-lived GitLab HTTPS proxy using the already-valid GitLab certificate during the port cutover.
- `deploy/nginx/gitlab.heciai.net.conf`: final Certbot-managed GitLab virtual host.
- `deploy/nginx/frame.heciai.net.bootstrap.conf`: HTTP-only FRAME ACME site used before its certificate exists.
- `deploy/nginx/shared-ingress-default-reject.conf`: explicit unknown-host rejection during bootstrap cutover.
- `deploy/nginx/shared-tls.conf`: reviewed shared TLS policy with no generated Certbot-helper dependency.
- `deploy/scripts/certbot-deploy-hook.sh`: root-owned validate-before-reload renewal hook.
- `deploy/scripts/frame-operations.sh`: exact-Git-object installer and closed dispatcher for immutable root operations snapshots.
- `deploy/scripts/switch-shared-ingress.sh`: preflight, apply, staged finalization, and rollback orchestration for the GitLab-to-host-Nginx cutover.
- `deploy/scripts/bootstrap-ubuntu.sh`: add a shared-ingress preparation mode and install the root launcher before handing off checkout ownership.
- `deploy/scripts/release.sh`: add a first-release prepare mode that verifies loopback health without claiming public release success.
- `server/scripts/verifyCoHostedIngress.js`: offline contract verification for GitLab override, proxy settings, Nginx sites, and the switch script.
- `server/scripts/verifyOperationsArtifacts.js`: runtime harness coverage for shared bootstrap and first-release preparation.
- `package.json`: include the new verifier in `verify:production`.
- `docs/operations/frame-gitlab-cohost-runbook.md`: exact English operator procedure for this existing ECS.
- `docs/operations/frame-gitlab-cohost-runbook.zh-CN.md`: Chinese operator procedure with command blocks identical to the English version.
- `docs/operations/frame-production-runbook.md`: add one warning/link for occupied `80/443` hosts.
- `docs/operations/frame-production-runbook.zh-CN.md`: add the matching warning/link.

### Task 1: Add declarative shared-ingress contracts

**Files:**
- Create: `deploy/gitlab/compose.override.yml`
- Create: `deploy/gitlab/gitlab-proxy.rb`
- Create: `deploy/nginx/gitlab.heciai.net.bootstrap.conf`
- Create: `deploy/nginx/gitlab.heciai.net.conf`
- Create: `deploy/nginx/frame.heciai.net.bootstrap.conf`
- Create: `server/scripts/verifyCoHostedIngress.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: existing GitLab service name `gitlab`, domain `gitlab.heciai.net`, FRAME loopback port `3000`.
- Produces: GitLab loopback upstream `127.0.0.1:8181`, final host Nginx site files, and `npm run verify:cohost-ingress`.

- [ ] **Step 1: Write the failing artifact verifier**

Create `server/scripts/verifyCoHostedIngress.js` with focused assertions. It must read required files, reject public GitLab publishing, require the existing log cap, require the external HTTPS URL to stay unchanged, and require both Nginx sites to proxy only to loopback.

```js
const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const compose = read("deploy/gitlab/compose.override.yml");
assert.match(compose, /127\.0\.0\.1:8181:80/);
assert.doesNotMatch(compose, /(?:^|\s)(?:0\.0\.0\.0:)?(?:80|443):(?:80|443)/m);
assert.match(compose, /max-size:\s*["']?100m/);
assert.match(compose, /max-file:\s*["']?5/);

const proxy = read("deploy/gitlab/gitlab-proxy.rb");
assert.match(proxy, /nginx\['listen_port'\]\s*=\s*80/);
assert.match(proxy, /nginx\['listen_https'\]\s*=\s*false/);
assert.match(proxy, /letsencrypt\['enable'\]\s*=\s*false/);
assert.doesNotMatch(proxy, /external_url/);

for (const file of [
  "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
  "deploy/nginx/gitlab.heciai.net.conf"
]) {
  const nginx = read(file);
  assert.match(nginx, /server_name gitlab\.heciai\.net;/);
  assert.match(nginx, /proxy_pass http:\/\/127\.0\.0\.1:8181;/);
}

const frameBootstrap = read("deploy/nginx/frame.heciai.net.bootstrap.conf");
assert.match(frameBootstrap, /server_name frame\.heciai\.net;/);
assert.match(frameBootstrap, /\/\.well-known\/acme-challenge\//);
assert.doesNotMatch(frameBootstrap, /listen 443|proxy_pass/);

console.log(JSON.stringify({ ok: true }, null, 2));
```

Add `"verify:cohost-ingress": "node server/scripts/verifyCoHostedIngress.js"` to `package.json`, and append `&& npm run verify:cohost-ingress` to `verify:production`.

- [ ] **Step 2: Run the verifier and confirm the intended failure**

Run: `npm.cmd run verify:cohost-ingress`

Expected: FAIL because `deploy/gitlab/compose.override.yml` does not exist.

- [ ] **Step 3: Add the minimum deployment artifacts**

Use a Compose v2 list override so the existing public ports are removed rather than merged:

```yaml
services:
  gitlab:
    ports: !override
      - "127.0.0.1:8181:80"
    logging:
      driver: json-file
      options:
        max-size: "100m"
        max-file: "5"
```

Create `gitlab-proxy.rb` as an include fragment, not a complete `gitlab.rb` replacement:

```ruby
nginx['listen_port'] = 80
nginx['listen_https'] = false
nginx['proxy_set_headers'] = {
  "Host" => "$http_host_with_default",
  "X-Real-IP" => "$http_x_real_ip",
  "X-Forwarded-For" => "$http_x_forwarded_for",
  "X-Forwarded-Proto" => "https",
  "X-Forwarded-Ssl" => "on"
}
letsencrypt['enable'] = false
```

Both GitLab Nginx files must set the standard proxy headers, `proxy_http_version 1.1`, upload/time limits suitable for GitLab, dedicated logs, and `proxy_pass http://127.0.0.1:8181`. The bootstrap file uses root-owned certificate copies under `/etc/nginx/bootstrap-tls/gitlab.heciai.net/`; the final file uses `/etc/letsencrypt/live/gitlab.heciai.net/`. Both HTTP servers preserve `/.well-known/acme-challenge/` under `/var/www/certbot` and redirect all other exact-host traffic to HTTPS.

The FRAME bootstrap file contains only its exact HTTP server, ACME webroot, and a `404` fallback. It must not listen on `443` or proxy to the application before a certificate exists.

- [ ] **Step 4: Run focused and aggregate artifact checks**

```powershell
npm.cmd run verify:cohost-ingress
npm.cmd run verify:production-artifacts
npm.cmd run verify:operations-artifacts
git diff --check
```

Expected: all commands exit `0`; the new verifier reports `{ "ok": true }`.

- [ ] **Step 5: Commit Task 1**

```powershell
git add package.json deploy/gitlab deploy/nginx/frame.heciai.net.bootstrap.conf deploy/nginx/gitlab.heciai.net.bootstrap.conf deploy/nginx/gitlab.heciai.net.conf server/scripts/verifyCoHostedIngress.js
git commit -m "ops: add shared GitLab ingress contracts"
```

### Task 2: Make Ubuntu bootstrap safe while GitLab owns public ports

**Files:**
- Modify: `deploy/scripts/bootstrap-ubuntu.sh`
- Modify: `server/scripts/verifyOperationsArtifacts.js`

**Interfaces:**
- Consumes: environment variable `FRAME_SHARED_INGRESS=true`.
- Produces: packages, FRAME directories, units, and logrotate files without starting or enabling a conflicting Nginx site.

- [ ] **Step 1: Add a failing shared-mode harness**

Extend `verifyOperationsArtifacts.js` so the isolated bootstrap harness requires this branch before any call that starts Nginx:

```js
assert.match(source, /FRAME_SHARED_INGRESS/);
assert.match(source, /shared ingress prepared; nginx remains stopped pending the GitLab cutover/);
```

The harness must stub `systemctl` and assert that `FRAME_SHARED_INGRESS=true` records `enable docker` and `enable nginx`, but never records `start nginx`, `restart nginx`, or `enable --now nginx`.

- [ ] **Step 2: Run the operations verifier and confirm failure**

Run: `npm.cmd run verify:operations-artifacts`

Expected: FAIL because `bootstrap-ubuntu.sh` has no `FRAME_SHARED_INGRESS` branch.

- [ ] **Step 3: Implement the minimum shared mode**

Validate the flag strictly:

```bash
FRAME_SHARED_INGRESS="${FRAME_SHARED_INGRESS:-false}"
[[ "$FRAME_SHARED_INGRESS" == "true" || "$FRAME_SHARED_INGRESS" == "false" ]] || {
  printf 'FRAME_SHARED_INGRESS must be true or false\n' >&2
  exit 1
}
```

Keep package, directory, permission, unit, and logrotate work unchanged. Replace the inline FRAME bootstrap heredoc with installation of `deploy/nginx/frame.heciai.net.bootstrap.conf`. In shared mode, do not enable the FRAME site and do not start Nginx:

```bash
systemctl enable --now docker
if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
  systemctl enable nginx
  printf 'shared ingress prepared; nginx remains stopped pending the GitLab cutover\n'
else
  configure_nginx_site
  nginx -t
  systemctl enable --now nginx
fi
```

- [ ] **Step 4: Verify both bootstrap modes**

```powershell
npm.cmd run verify:operations-artifacts
npm.cmd run verify:production-artifacts
git diff --check
```

Expected: all exit `0`; existing dedicated-host behavior remains covered.

- [ ] **Step 5: Commit Task 2**

```powershell
git add deploy/scripts/bootstrap-ubuntu.sh server/scripts/verifyOperationsArtifacts.js
git commit -m "ops: prepare shared ingress without binding nginx"
```

### Task 3: Add a two-phase safe first release

**Files:**
- Modify: `deploy/scripts/release.sh`
- Modify: `server/scripts/verifyOperationsArtifacts.js`

**Interfaces:**
- Consumes: `release.sh --prepare-first <full-lowercase-40-character-sha>` before ingress cutover.
- Produces: exact local image, initialized FRAME PostgreSQL, loopback-verified then stopped `frame-app`, absent release state; existing `--resume-first <sha>` publishes it after HTTPS is ready.

- [ ] **Step 1: Write failing argument and runtime cases**

Add harness cases that require:

```text
--prepare-first rejects tags, options, dirty checkout, existing state, non-empty PostgreSQL, or existing frame containers.
--prepare-first proves the exact clean local HEAD equals the approved SHA without fetch or checkout, builds the SHA-labelled image, starts PostgreSQL and app, verifies container plus loopback health, then stops app.
--prepare-first never polls public HTTPS, never runs backup, and never writes /srv/frame/releases/state.
--resume-first remains the only path that checks public HTTPS, runs the baseline backup, and records first-release state.
```

Use the existing isolated Git Bash stubs and assert ordered events:

```js
assert(prepareEvents.indexOf("http://127.0.0.1:3000/api/health") >= 0);
assert.equal(prepareEvents.includes("https://frame.heciai.net/api/health"), false);
assert.equal(prepareEvents.includes("backup"), false);
assert.equal(fs.existsSync(path.join(releasesDir, "state")), false);
assert(prepareEvents.findIndex((event) => event.includes("up -d app")) < prepareEvents.findIndex((event) => event.includes("stop app")));
```

- [ ] **Step 2: Confirm tests fail before implementation**

Run: `npm.cmd run verify:operations-artifacts`

Expected: FAIL because `--prepare-first` is rejected.

- [ ] **Step 3: Implement `prepare_first_release()`**

Extend the usage parser with an exact full-SHA-only mode. Use replacement-disabled, no-optional-lock status plus `HEAD^{commit}` validation against the already independently cloned SHA; do not fetch or checkout. Reuse `postgres_directory_is_new`, `production_containers_absent`, OCI label inspection, loopback payload parsing, and `stop_unpublished_app`. Do not duplicate health parsing.

Add a preparation failure helper and use this complete control flow:

```bash
fail_preparation() {
  local sha="$1"
  local summary="$2"
  stop_unpublished_app "$sha" || true
  restore_original_app_version || true
  die "$summary; PostgreSQL, image, containers, and logs were preserved"
}

prepare_first_release() {
  local sha="$1" dirty head
  [[ -z "$CURRENT_SHA" && ! -e "$STATE_FILE" ]] || die "first-release preparation requires absent authoritative state"
  postgres_directory_is_new || die "first-release preparation requires a provably empty/new PostgreSQL data directory"
  production_containers_absent || die "first-release preparation requires no existing production containers"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot inspect preparation checkout state"
  [[ -z "$dirty" ]] || die "first-release preparation refuses a dirty checkout"
  head="$(run_git rev-parse --verify 'HEAD^{commit}')" || die "cannot resolve preparation checkout HEAD"
  [[ "$head" == "$sha" ]] || die "first-release preparation SHA must equal the independently verified local HEAD"
  RELEASE_SHA="$head"
  dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)" || die "cannot recheck preparation checkout state"
  [[ -z "$dirty" ]] || die "preparation checkout changed after exact HEAD verification"
  capture_original_app_version || die "cannot capture APP_VERSION before preparation"
  build_release_image "$RELEASE_SHA" || die "image build failed"
  write_app_version "$RELEASE_SHA" || die "cannot set APP_VERSION for preparation"
  export IMAGE_TAG="$RELEASE_SHA"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d postgres || fail_preparation "$RELEASE_SHA" "PostgreSQL preparation failed"
  wait_container_health frame-postgres || fail_preparation "$RELEASE_SHA" "PostgreSQL preparation health failed"
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p frame up -d app || fail_preparation "$RELEASE_SHA" "application preparation failed"
  wait_container_health frame-app || fail_preparation "$RELEASE_SHA" "application container health failed"
  poll_health_url "$LOOPBACK_HEALTH_URL" 5 "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "loopback health failed"
  verify_running_release "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "prepared release identity failed"
  stop_unpublished_app "$RELEASE_SHA" || fail_preparation "$RELEASE_SHA" "cannot stop prepared application"
  restore_original_app_version || die "prepared release is stopped but APP_VERSION restoration failed"
  [[ ! -e "$STATE_FILE" ]] || die "preparation must not publish release state"
  printf 'first release prepared for ingress cutover: %s\n' "$RELEASE_SHA"
}
```

Dispatch `MODE=prepare-first` before the existing rollback/resume/release branches. It must never call `activate_image()` because that helper includes the public HTTPS poll. `build_release_image` is shared with ordinary releases: it exports the replacement-disabled exact commit into a root-only validated archive context, rejects escaping archive paths and symlinks, builds only from that context, and atomically retains the commit plus archive SHA-256 under `/srv/frame/releases/build-evidence/<sha>`.

- [ ] **Step 4: Run mutation-sensitive operations verification**

```powershell
npm.cmd run verify:operations-artifacts
npm.cmd run verify:production-artifacts
git diff --check
```

Expected: all exit `0`; deleting the loopback poll or adding a public poll to prepare mode makes the operations verifier fail.

- [ ] **Step 5: Commit Task 3**

```powershell
git add deploy/scripts/release.sh server/scripts/verifyOperationsArtifacts.js
git commit -m "ops: stage first release before ingress cutover"
```

### Task 4: Add reversible ingress switching and operator documentation

**Files:**
- Create: `deploy/scripts/switch-shared-ingress.sh`
- Modify: `server/scripts/verifyCoHostedIngress.js`
- Create: `docs/operations/frame-gitlab-cohost-runbook.md`
- Create: `docs/operations/frame-gitlab-cohost-runbook.zh-CN.md`
- Modify: `docs/operations/frame-production-runbook.md`
- Modify: `docs/operations/frame-production-runbook.zh-CN.md`

**Interfaces:**
- Consumes: root-launcher-dispatched `switch-shared-ingress.sh --preflight`, `--apply --confirm-gitlab-downtime`, `--finalize <backup-directory>`, or `--rollback <backup-directory>`.
- Produces: timestamped GitLab configuration backup, loopback GitLab port, healthy host Nginx, and a deterministic rollback directory.

- [ ] **Step 1: Extend the verifier before writing the script**

Require root, exact modes, healthy GitLab, certificate/key matching, Compose render validation, `nginx -t`, automatic rollback on apply failure, and explicit downtime confirmation. Assert that the script never deletes GitLab data and never runs a GitLab data restore.

```js
const switchScript = read("deploy/scripts/switch-shared-ingress.sh");
for (const contract of [
  /--preflight/,
  /--apply/,
  /--confirm-gitlab-downtime/,
  /--rollback/,
  /--finalize/,
  /docker compose[^\n]*config --quiet/,
  /openssl x509/,
  /openssl pkey/,
  /nginx -t/,
  /127\.0\.0\.1:8181/
]) assert.match(switchScript, contract);
assert.doesNotMatch(switchScript, /rm\s+-rf|gitlab-backup restore/);
```

- [ ] **Step 2: Confirm the focused verifier fails**

Run: `npm.cmd run verify:cohost-ingress`

Expected: FAIL because the switch script does not exist.

- [ ] **Step 3: Implement preflight, apply, staged finalization, and rollback**

The script must use fixed roots (`/srv/gitlab`, `/srv/frame/app`), root-only `umask 077`, a nonblocking lock under `/run/lock`, and an EXIT trap. Preflight stops before writes unless these exact checks pass:

```bash
docker inspect gitlab --format '{{.State.Health.Status}}' | grep -qx healthy
docker compose version --short
test -f /srv/gitlab/config/ssl/gitlab.heciai.net.crt
test -f /srv/gitlab/config/ssl/gitlab.heciai.net.key
openssl x509 -in /srv/gitlab/config/ssl/gitlab.heciai.net.crt -noout -checkend 86400
run_trusted_git cat-file blob "$SHARED_INGRESS_CANDIDATE_SHA:deploy/gitlab/compose.override.yml" > "$PREFLIGHT_DIRECTORY/compose.override.yml"
docker compose -f /srv/gitlab/compose.yml -f "$PREFLIGHT_DIRECTORY/compose.override.yml" config --quiet
```

Compare certificate and key public-key hashes without printing either key. Apply must:

1. Copy base Compose, `gitlab.rb`, the matched certificate/key bytes, and every candidate ingress asset exported with replacement objects disabled into root-only manifest-backed staging under `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress/`.
2. Append the single line `from_file "/etc/gitlab/gitlab-proxy.rb"` to `gitlab.rb`, after refusing an existing conflicting include; copy `gitlab-proxy.rb` to `/srv/gitlab/config/gitlab-proxy.rb`.
3. Install the reviewed Compose override and bootstrap GitLab certificate copies.
4. Install the staged GitLab/FRAME bootstrap sites plus the explicit default-reject site; run `nginx -t` before stopping GitLab.
5. Recreate GitLab with loopback port `8181`, start Nginx, wait for GitLab health, and check browser-facing GitLab HTTP status.
6. On any failure after the stop, stop Nginx, restore the saved GitLab files, recreate GitLab with its original ports, and wait for healthy status.

After both Certbot lineages exist, `--finalize <exact-backup-directory>` must validate the same staged candidate, standard renewable lineage metadata, and installed-byte equality; install only staged final vhosts/shared TLS/deploy-hook bytes; remove the temporary default-reject link; run `nginx -t` before reload; and keep rollback armed through deterministic success output.

Rollback requires the exact backup directory argument, resolves it under `/srv/gitlab/admin-backups`, rejects symlinks, and restores only the files recorded by apply. It must not touch `/srv/gitlab/data`, `/srv/gitlab/logs`, repositories, or the GitLab database.

- [ ] **Step 4: Write matching runbooks**

Document exact root-launcher installation, preflight, `--prepare-first`, ingress apply, Certbot webroot issuance for both domains, staged `--finalize`, deploy-hook renewal proof, `--resume-first`, verification, and rollback commands. Add a top warning to both existing production runbooks: when GitLab already owns `80/443`, follow the cohost runbook instead of the dedicated-host Nginx section.

Keep every fenced command block in the English and Chinese cohost runbooks byte-identical. Translate prose only.

- [ ] **Step 5: Verify scripts, documentation parity, and protected files**

```powershell
npm.cmd run verify:cohost-ingress
npm.cmd run verify:operations-artifacts
node -e "const fs=require('fs');const blocks=p=>[...fs.readFileSync(p,'utf8').matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(m=>m[1]);const a=blocks('docs/operations/frame-gitlab-cohost-runbook.md');const b=blocks('docs/operations/frame-gitlab-cohost-runbook.zh-CN.md');if(JSON.stringify(a)!==JSON.stringify(b))process.exit(1);console.log('code_blocks='+a.length)"
git diff --check
git diff --name-only -- a.md baozhen.md prompt.md
```

Expected: all commands exit `0`; protected-file output is empty.

- [ ] **Step 6: Commit Task 4**

```powershell
git add deploy/scripts/switch-shared-ingress.sh server/scripts/verifyCoHostedIngress.js docs/operations/frame-gitlab-cohost-runbook.md docs/operations/frame-gitlab-cohost-runbook.zh-CN.md docs/operations/frame-production-runbook.md docs/operations/frame-production-runbook.zh-CN.md
git commit -m "ops: document reversible shared ingress cutover"
```

### Task 5: Complete local review and publish the candidate branch

**Files:**
- Review only: all Task 1–4 changes.
- Do not modify: `a.md`, `baozhen.md`, `prompt.md`.

**Interfaces:**
- Consumes: clean Task 1–4 commits.
- Produces: independently reviewed exact candidate SHA available from both authorized remotes.

- [ ] **Step 1: Run focused verification from a clean worktree**

```powershell
npm.cmd run verify:cohost-ingress
npm.cmd run verify:operations-artifacts
npm.cmd run verify:production-artifacts
npm.cmd run verify:production
git diff --check
git status --short
```

Expected: every command exits `0`; `git status --short` is empty.

- [ ] **Step 2: Perform the formal independent review gate**

Review the range beginning at design commit `7ede855` through `HEAD`. Reject any finding that exposes GitLab or PostgreSQL publicly, weakens log rotation, prints secrets, changes protected Markdown files, makes rollback destructive, or lets prepare mode claim public success.

Expected: no open Critical or Important finding. Fix findings with the TDD cycle and rerun Step 1.

- [ ] **Step 3: Select the immutable candidate**

```powershell
git rev-parse HEAD
git status --short
```

Record the full lowercase SHA outside the repository acceptance checklist. Do not mark live acceptance rows PASS.

- [ ] **Step 4: Push only after explicit push authorization**

```powershell
git push gitlab codex/single-ecs-public-deployment
git push github codex/single-ecs-public-deployment
git ls-remote gitlab refs/heads/codex/single-ecs-public-deployment
git ls-remote github refs/heads/codex/single-ecs-public-deployment
```

Expected: both remote branch SHAs equal the selected candidate exactly.

### Task 6: Complete read-only cloud and ECS preflight

**Files:**
- No repository changes.
- Evidence stays outside Git and excludes secrets and public IP values.

**Interfaces:**
- Consumes: candidate SHA and operator SSH access.
- Produces: PASS/BLOCKED decision before any FRAME database, OSS, DNS, or GitLab ingress write.

- [ ] **Step 1: Verify current host resources and services**

Run on the ECS:

```bash
whoami
cat /etc/os-release | head -n 3
df -hT /
free -h
swapon --show
docker version --format '{{.Server.Version}}'
docker compose version --short
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
ss -lntp
```

Expected: root on Ubuntu 24.04; GitLab healthy; at least 20 GiB currently free; 4 GiB swap remains; only GitLab owns public `80/443`; no public FRAME `3000/5432`.

- [ ] **Step 2: Inspect only non-secret GitLab ingress facts**

```bash
docker inspect gitlab --format 'image={{.Config.Image}} health={{.State.Health.Status}} restart={{.HostConfig.RestartPolicy.Name}} logging={{json .HostConfig.LogConfig.Config}}'
docker inspect gitlab --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}'
docker inspect gitlab --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}'
docker port gitlab
test -f /srv/gitlab/config/ssl/gitlab.heciai.net.crt
test -f /srv/gitlab/config/ssl/gitlab.heciai.net.key
openssl x509 -in /srv/gitlab/config/ssl/gitlab.heciai.net.crt -noout -subject -issuer -dates
```

Expected: GitLab is healthy, Compose root is `/srv/gitlab`, current log options remain `100m × 5`, and a non-expired certificate/key pair exists. If certificate paths differ, stop and revise the reviewed switch artifact; do not guess or search private-key contents.

- [ ] **Step 3: Verify external prerequisites without changing them**

Confirm in Alibaba Cloud console:

- `frame.heciai.net` resolves to this ECS public IPv4.
- Security group exposes only `80/443` publicly and restricts `22`; it has no `3000/5432` rule.
- OSS `heci-002` is private, blocks public access, uses AES256, and has the approved `frame/` policies.
- The ECS has the approved RAM role for only `heci-002/frame/*`.

Expected: all four facts match. Any mismatch is BLOCKED pending a separately approved cloud change.

### Task 7: Prepare the FRAME checkout and loopback-only first release

**Files:**
- ECS only: `/srv/frame/app`, `/srv/frame/postgres`, `/srv/frame/backups`, `/srv/frame/logs`, `/srv/frame/releases`.
- Root-only: `/etc/frame/production.env`, `/usr/local/sbin/frame-operations`, and `/usr/local/lib/frame-operations/releases/<sha>`.

**Interfaces:**
- Consumes: read-only GitLab deploy credential, candidate SHA, approved production secrets, explicit authorization to initialize the new FRAME PostgreSQL directory.
- Produces: stopped unpublished `frame-app` at the exact SHA, healthy initialized `frame-postgres`, loopback evidence, and no authoritative release state.

- [ ] **Step 1: Obtain a GitLab read-only deploy credential safely**

Create a GitLab project deploy token scoped only to `read_repository`, deliver it through the approved secret channel, and use a temporary credential helper. Do not put the token in the clone URL, shell history, `production.env`, Git configuration, or repository files.

- [ ] **Step 2: Clone and verify the candidate**

Clone into `/srv/frame/app` as root using the temporary credential helper because `frame-deploy` does not exist until the strict bootstrap bridge in Step 3. Fetch the exact full SHA, detach checkout to it, then run replacement-disabled trust checks:

```bash
CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
test "$(git --no-replace-objects -C /srv/frame/app rev-parse 'HEAD^{commit}')" = "$CANDIDATE_SHA"
git --no-replace-objects -C /srv/frame/app --no-optional-locks status --short
```

Expected: HEAD exactly equals the independently recorded candidate; status is empty. Remove the temporary credential helper and its secret material immediately after these local objects are verified. Neither bootstrap nor `--prepare-first` needs network access; a later ordinary release requires a new command-scoped, non-persistent credential session.

- [ ] **Step 3: Run shared bootstrap**

```bash
CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
if [[ ! "$CANDIDATE_SHA" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'CANDIDATE_SHA must be one approved full lowercase Git SHA\n' >&2
  exit 2
fi
sudo env CANDIDATE_SHA="$CANDIDATE_SHA" FRAME_SHARED_INGRESS=true /usr/bin/bash -Eeuo pipefail -c '
  checkout_mode="$(stat -c "%U:%G %a" /srv/frame/app)"
  bootstrap_mode="$(stat -c "%U:%G %a" /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh)"
  launcher_mode="$(stat -c "%U:%G %a" /srv/frame/app/deploy/scripts/frame-operations.sh)"
  head="$(git --no-replace-objects -C /srv/frame/app rev-parse "HEAD^{commit}")"
  dirty="$(git --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
  test "$checkout_mode" = "root:root 750"
  test "$bootstrap_mode" = "root:root 755"
  test "$launcher_mode" = "root:root 755"
  test "$head" = "$CANDIDATE_SHA"
  test -z "$dirty"
  if ! id -u frame-deploy >/dev/null 2>&1; then
    useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin frame-deploy
  fi
  usermod --lock --home /nonexistent --shell /usr/sbin/nologin frame-deploy
  chown root:frame-deploy /srv/frame/app
  chmod 0750 /srv/frame/app
  deploy_head="$(sudo -u frame-deploy -- git -c safe.directory=/srv/frame/app --no-replace-objects -C /srv/frame/app rev-parse "HEAD^{commit}")"
  deploy_dirty="$(sudo -u frame-deploy -- git -c safe.directory=/srv/frame/app --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
  test "$deploy_head" = "$CANDIDATE_SHA"
  test -z "$deploy_dirty"
  install -d -o root -g root -m 0755 /usr/local/sbin
  launcher_temp="$(mktemp /usr/local/sbin/.frame-operations.XXXXXX)"
  cleanup_launcher() { rm -f -- "$launcher_temp"; }
  trap cleanup_launcher EXIT
  git --no-replace-objects -C /srv/frame/app cat-file blob "$CANDIDATE_SHA:deploy/scripts/frame-operations.sh" > "$launcher_temp"
  chown root:root "$launcher_temp"
  chmod 0755 "$launcher_temp"
  test "$(stat -c "%U:%G %a" "$launcher_temp")" = "root:root 755"
  /usr/bin/bash -n "$launcher_temp"
  mv -f -- "$launcher_temp" /usr/local/sbin/frame-operations
  trap - EXIT
  /usr/local/sbin/frame-operations install "$CANDIDATE_SHA"
  FRAME_SHARED_INGRESS=true \
    /usr/local/sbin/frame-operations bootstrap "$CANDIDATE_SHA"
'
sudo test -x /usr/local/sbin/frame-operations
sudo grep -Fx "$CANDIDATE_SHA" "/usr/local/lib/frame-operations/releases/$CANDIDATE_SHA/candidate-sha"
systemctl is-enabled nginx
systemctl is-active nginx || true
docker inspect gitlab --format '{{.State.Health.Status}}'
```

Expected: Nginx is enabled but inactive; GitLab remains healthy on public `80/443`; FRAME directories and tooling exist. The one-time chicken-egg bridge verifies the root-owned exact checkout, stages the fixed launcher from the approved exact Git object, and atomically publishes it root-owned at mode `0755`; it installs the immutable candidate snapshot before dispatching bootstrap, so root never executes checkout script bytes. Command-scoped `safe.directory` exceptions permit only the required `frame-deploy` reads while the checkout remains root-owned, without changing global or system Git configuration. Any later rerun must revalidate the exact SHA and use `/usr/local/sbin/frame-operations bootstrap "$CANDIDATE_SHA"`.

After bootstrap, verify ownership and the same immutable checkout through the deployment identity:

```bash
sudo -u frame-deploy git --no-replace-objects -C /srv/frame/app rev-parse HEAD
sudo -u frame-deploy git --no-replace-objects -C /srv/frame/app --no-optional-locks status --short
```

- [ ] **Step 4: Populate and validate the production environment**

Fill `/etc/frame/production.env` only in the protected root session using the approved secret source. Verify its root-only ancestry, the absence of a legacy checkout copy, and checkout cleanliness without printing values:

```bash
stat -c '%U:%G %a %n' /etc/frame /etc/frame/production.env
namei -l /etc/frame/production.env
test ! -e /srv/frame/app/production.env
sudo -u frame-deploy git --no-replace-objects -C /srv/frame/app --no-optional-locks status --short
```

Expected: `/etc/frame` is `root:root 700`, its environment file is `root:root 600`, no legacy copy remains, checkout is clean, `BACKGROUND_REMOVAL_ENABLED=false`, and PostgreSQL/OSS settings satisfy the existing production contract. Both-present, linked, non-regular, wrong-owner/mode, or unsafe-ancestry environment states are blockers rather than migration inputs.

- [ ] **Step 5: Request explicit first-database authorization**

Before the next command, show that `/srv/frame/postgres` is empty, no `frame-*` container exists, and the candidate SHA is exact. Obtain explicit authorization to initialize the new FRAME PostgreSQL database. This authorization does not cover any GitLab database, existing image, or OSS object.

- [ ] **Step 6: Prepare the first release**

```bash
CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo /usr/local/sbin/frame-operations release --prepare-first "$CANDIDATE_SHA"
```

Expected: the prepared command proves the approved SHA equals the exact clean local HEAD and performs no fetch or checkout; the image is built from the validated replacement-disabled Git archive, `/srv/frame/releases/build-evidence/$CANDIDATE_SHA` records the commit and archive SHA-256, the exact image exists; `frame-postgres` is healthy; `frame-app` is stopped after successful loopback health; `/srv/frame/releases/state` is absent; GitLab remains healthy.

### Task 8: Switch GitLab to shared Nginx and issue both certificates

**Files:**
- ECS GitLab config and Compose override, backed up under `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress/`.
- Host Nginx sites and Certbot lineages.

**Interfaces:**
- Consumes: prepared FRAME release and explicit GitLab downtime authorization.
- Produces: healthy GitLab behind host Nginx, valid certificates for both domains, FRAME final vhost ready.

- [ ] **Step 1: Run switch preflight**

```bash
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch --preflight
```

Expected: PASS with no persistent writes; Compose renders GitLab only on `127.0.0.1:8181`; certificate/key match; Nginx syntax passes; GitLab remains healthy.

- [ ] **Step 2: Obtain explicit short-downtime authorization**

Report the preflight result, backup target, rollback command, current GitLab health, and expected temporary interruption. Do not infer authorization from earlier design approval.

- [ ] **Step 3: Apply the cutover**

```bash
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch --apply --confirm-gitlab-downtime
```

Expected: GitLab recreates on loopback `8181`; host Nginx owns public `80/443`; GitLab returns healthy browser responses. On failure, the script restores original GitLab ports automatically.

- [ ] **Step 4: Browser-verify GitLab before proceeding**

Log in at `https://gitlab.heciai.net` and open `image-generation`. Confirm HTTPS, clone/fetch capability, and no mixed-content or redirect loop.

- [ ] **Step 5: Issue host Certbot certificates and finalize staged sites**

Follow the reviewed cohost runbook to issue both exact domains through `/var/www/certbot`. Use only the exact backup directory printed by apply, preserve the same candidate environment, and finalize from root-only staging:

```bash
INGRESS_BACKUP_DIRECTORY='/srv/gitlab/admin-backups/20260804T120000Z/shared-ingress'
export SHARED_INGRESS_CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo --preserve-env=SHARED_INGRESS_CANDIDATE_SHA \
  /usr/local/sbin/frame-operations switch --finalize "$INGRESS_BACKUP_DIRECTORY"
```

Expected: both domains have trusted four-link Certbot lineages at one generation and webroot-only renewal metadata; only manifest-verified staged final vhosts, shared TLS, and deploy-hook bytes are installed; `nginx -t` precedes reload; finalization itself runs the deploy-hook renewal dry run before success and rollback disarm; GitLab remains healthy; FRAME HTTPS may return upstream unavailable until Task 9, but no custom public port is opened.

### Task 9: Publish FRAME and complete technical acceptance

**Files:**
- ECS release state and external acceptance evidence only.
- Update the repository acceptance checklist only with real evidence after each row passes.

**Interfaces:**
- Consumes: prepared SHA, final shared ingress, explicit OSS test-prefix and first-release authorization.
- Produces: recorded FRAME production release, verified backup/restore evidence, and a controlled initial account rollout.

- [ ] **Step 1: Resume and atomically publish the prepared release**

```bash
CANDIDATE_SHA='0123456789abcdef0123456789abcdef01234567'
sudo /usr/local/sbin/frame-operations release --resume-first "$CANDIDATE_SHA"
```

Expected: loopback and public health both identify the exact candidate SHA; baseline backup succeeds; `/srv/frame/releases/state` records current SHA and blank previous SHA.

- [ ] **Step 2: Verify public and private port boundaries**

```bash
curl --fail --silent --show-error https://frame.heciai.net/api/health
curl --fail --silent --show-error https://gitlab.heciai.net/users/sign_in >/dev/null
ss -lntp
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
```

Expected: host Nginx alone owns public `80/443`; GitLab is loopback `8181`; FRAME is loopback `3000`; FRAME PostgreSQL has no host port.

- [ ] **Step 3: Perform approved functional acceptance**

Use only dedicated test users and a new approved OSS test prefix. Verify admin login/password rotation, user A/B workspace isolation, one upload/read/delete round-trip, generation only if Provider billing authorization is explicitly granted, and anonymous OSS denial. Do not access or overwrite an existing image.

- [ ] **Step 4: Verify backup and isolated restore**

Run `/usr/local/sbin/frame-operations backup`, record its independently verified SHA-256 and OSS key, then restore only into `frame_restore_drill` through `/usr/local/sbin/frame-operations restore` and the existing guarded arguments. Never restore into production `frame`.

- [ ] **Step 5: Enable timers and observe resources**

```bash
sudo systemctl enable --now frame-backup.timer frame-health.timer
sudo systemctl list-timers frame-backup.timer frame-health.timer
free -h
docker stats --no-stream
df -h /
```

Expected: no OOM/restart loop, no sustained swap churn, acceptable interaction for approximately three users, and disk remains below the existing warning threshold.

- [ ] **Step 6: Record evidence and begin the pilot**

Record only real SHA/tester/UTC/evidence values in the acceptance checklist, rerun `npm.cmd run verify:production`, commit the evidence update, and request push authorization. Begin with administrator access, then one designer and one reviewer for 2–3 days before enabling the remaining initial users.

## Final Verification Gate

The deployment is complete only when all of the following are true at the same candidate SHA:

```text
Local verify:production is green.
GitLab and GitHub remote branch readbacks equal the candidate SHA.
GitLab browser login and image-generation project access pass after ingress migration.
FRAME public health and authenticated workspace-isolation acceptance pass.
Only 22/80/443 are intentionally public; 3000/5432 and GitLab upstream are not public.
Private OSS test-prefix validation passes without touching existing images.
FRAME backup and isolated restore drill pass.
GitLab 100m × 5 and FRAME 10m × 5 log rotation remain effective.
Resource evidence shows no OOM or sustained swap churn during the initial pilot.
Every required acceptance row contains real evidence and PASS.
```

Do not describe the deployment as complete while the 2–3 day pilot or any required live acceptance row remains open.
