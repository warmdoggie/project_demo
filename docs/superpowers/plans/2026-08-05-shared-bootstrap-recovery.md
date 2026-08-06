# Shared Bootstrap Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make shared-ingress bootstrap converge safely on the existing Ubuntu ECS, publish a new immutable candidate, and resume FRAME preparation without restarting GitLab or initializing PostgreSQL.

**Architecture:** Extend the existing shared-only package guard to migrate the conflicting Ubuntu Compose package while `policy-rc.d` and `NEEDRESTART_MODE=l` suppress service restarts. Reuse the installer's command-scoped Git trust in bootstrap, then verify, review, publish one new candidate SHA, and adopt it on the ECS through a new ephemeral read-only credential session.

**Tech Stack:** Bash, Node.js contract/runtime harnesses, npm, Git, Ubuntu 24.04 APT/dpkg, Docker Engine and Compose, GitLab CE.

## Global Constraints

- Keep GitLab, FRAME, and PostgreSQL on the existing single ECS.
- Do not restart Docker, containerd, GitLab, Nginx, or the ECS during this recovery.
- Keep Nginx inactive until the later approved ingress cutover.
- Preserve the root-owned checkout until the existing terminal `frame-deploy` ownership handoff.
- Never add global, system, or user-persistent `safe.directory` configuration.
- Do not initialize `/srv/frame/postgres` or start a FRAME container.
- Python/rembg remains disabled; browser deployment only; no EXE.
- Do not touch OSS objects, existing images, databases, DNS, security groups, RAM, certificates, or ingress state.
- Do not modify or commit `a.md`, `baozhen.md`, or `prompt.md`.
- Never print or commit credentials, public IP evidence, account identifiers, request identifiers, or secret values.
- GitLab and GitHub remote branch readbacks must equal the same new candidate SHA before ECS adoption.

---

## File Structure

- `deploy/scripts/bootstrap-ubuntu.sh`: shared-only Compose package transition, `needrestart` suppression, and command-scoped checkout trust.
- `server/scripts/verifyOperationsArtifacts.js`: mutation-sensitive static and isolated runtime proof.
- `.superpowers/sdd/2026-08-05-shared-bootstrap-recovery/progress.md`: ignored execution and live-evidence ledger.

### Task 1: Make shared bootstrap converge without persistent Git trust

**Files:**
- Modify: `server/scripts/verifyOperationsArtifacts.js`
- Modify: `deploy/scripts/bootstrap-ubuntu.sh`

**Interfaces:**
- Consumes: `FRAME_SHARED_INGRESS=true`, dpkg state for `docker-compose-v2`, root-owned `/srv/frame/app`, approved `FRAME_OPERATIONS_CANDIDATE_SHA`.
- Produces: `remove_conflicting_shared_compose_package()`, restart-suppressed shared APT operations, and `run_checkout_git()` with exact command-scoped trust.

- [ ] **Step 1: Write failing runtime cases for the package transition**

Extend `verifyBootstrapSharedIngressRuntime` scenario options with `distroComposeState` and inject it into the existing `runBashHarness` source:

```js
const distroComposeState = options.distroComposeState ?? "absent";
```

```bash
DISTRO_COMPOSE_STATE=${distroComposeState}
```

Add this Bash stub:

```bash
DISTRO_COMPOSE_STATE=${DISTRO_COMPOSE_STATE:-absent}
dpkg-query() {
  [[ "${!#}" == docker-compose-v2 ]] || return 91
  case "$DISTRO_COMPOSE_STATE" in
    installed) printf 'install ok installed' ;;
    config-files) printf 'deinstall ok config-files' ;;
    unpacked) printf 'install ok unpacked' ;;
    absent) return 1 ;;
    *) return 92 ;;
  esac
}
```

Make the APT stub compute policy state without losing exit code `101`, then record restart mode, policy state, and arguments:

```bash
local policy_active=false policy_status=0
if [[ -f "$TEST_POLICY" ]]; then
  if "$TEST_POLICY" apt >/dev/null 2>&1; then
    :
  else
    policy_status="$?"
    [[ "$policy_status" == 101 ]] && policy_active=true
  fi
fi
printf 'apt needrestart=%s policy=%s %s\n' \
  "${NEEDRESTART_MODE:-unset}" "$policy_active" "$*" >> "$EVENT_FILE"
```

Add exact scenario assertions:

```js
const installed = scenario("bootstrap-shared-compose-installed", "true", {
  distroComposeState: "installed"
});
assert.equal(installed.result.status, 0);
const events = installed.events.split(/\r?\n/);
const removeIndex = events.findIndex((line) =>
  line.includes("apt needrestart=l policy=true remove -y docker-compose-v2")
);
const installIndex = events.findIndex((line) =>
  line.includes("apt needrestart=l policy=true install -y docker-ce")
);
assert(removeIndex >= 0);
assert(installIndex > removeIndex);

for (const state of ["absent", "config-files"]) {
  const noConflict = scenario(`bootstrap-shared-compose-${state}`, "true", {
    distroComposeState: state
  });
  assert.equal(noConflict.result.status, 0);
  assert.doesNotMatch(noConflict.events, /remove -y docker-compose-v2/);
}

const unpacked = scenario("bootstrap-shared-compose-unpacked", "true", {
  distroComposeState: "unpacked"
});
assert.notEqual(unpacked.result.status, 0);
assert.match(unpacked.result.stderr, /unexpected docker-compose-v2 package state/);

const dedicated = scenario("bootstrap-dedicated-compose-installed", "false", {
  distroComposeState: "installed"
});
assert.equal(dedicated.result.status, 0);
assert.doesNotMatch(dedicated.events, /remove -y docker-compose-v2/);
assert.match(dedicated.events, /apt needrestart=unset policy=false/);
```

Existing shared scenarios must require `needrestart=l policy=true` for package installation.

- [ ] **Step 2: Write the failing exact scoped-trust contract**

In `verifyBootstrapArtifact`, add:

```js
requireStatement(statements, [
  "sudo", "-u", "frame-deploy", "--", "git",
  "-c", "safe.directory=$REPOSITORY_ROOT",
  "--no-replace-objects", "-C", "$REPOSITORY_ROOT"
], "Bootstrap Git reads must narrowly trust only the root-owned checkout");
assert.doesNotMatch(
  source,
  /git config[^\n]*(?:--global|--system)[^\n]*safe\.directory/
);
```

- [ ] **Step 3: Run RED**

Run:

```powershell
npm.cmd run verify:operations-artifacts
```

Expected: FAIL because no shared package removal or restart suppression exists and `run_checkout_git` lacks the scoped trust argument.

- [ ] **Step 4: Implement the minimum package transition**

Add beside `prepare_shared_ingress_package_policy`:

```bash
remove_conflicting_shared_compose_package() {
  local status
  status="$(dpkg-query -W -f='${Status}' docker-compose-v2 2>/dev/null || true)"
  case "$status" in
    ""|"deinstall ok config-files"|"unknown ok not-installed") return 0 ;;
    "install ok installed") apt-get remove -y docker-compose-v2 ;;
    *)
      printf 'unexpected docker-compose-v2 package state: %s\n' "$status" >&2
      return 1
      ;;
  esac
}
```

Change only shared package preparation:

```bash
export DEBIAN_FRONTEND=noninteractive
if [[ "$FRAME_SHARED_INGRESS" == "true" ]]; then
  export NEEDRESTART_MODE=l
  prepare_shared_ingress_package_policy
  remove_conflicting_shared_compose_package
fi
```

- [ ] **Step 5: Implement the minimum command-scoped trust**

```bash
run_checkout_git() {
  sudo -u frame-deploy -- \
    git -c safe.directory="$REPOSITORY_ROOT" \
    --no-replace-objects -C "$REPOSITORY_ROOT" "$@"
}
```

Do not write Git configuration.

- [ ] **Step 6: Run GREEN and aggregate verification**

```powershell
npm.cmd run verify:operations-artifacts
npm.cmd run verify:production-artifacts
npm.cmd run verify:production
git diff --check
```

Expected: all exit `0`; installed/absent/config-files/unpacked states, shared/dedicated separation, restart suppression, removal-before-install order, and exact scoped trust are mutation-sensitive.

- [ ] **Step 7: Commit Task 1**

```powershell
git add deploy/scripts/bootstrap-ubuntu.sh server/scripts/verifyOperationsArtifacts.js
git commit -m "ops: recover shared bootstrap safely"
```

Task 1 requires an independent SDD task review for both spec compliance and quality.

### Task 2: Publish and independently verify the new candidate

**Files:**
- Update ignored ledger only: `.superpowers/sdd/2026-08-05-shared-bootstrap-recovery/progress.md`

**Interfaces:**
- Consumes: reviewed Task 1 commit and clean branch.
- Produces: `NEW_CANDIDATE_SHA`, with both remote branch readbacks equal to it.

- [ ] **Step 1: Verify the exact candidate**

```powershell
npm.cmd run verify:production
git diff --check
git status --short
$env:NEW_CANDIDATE_SHA = (git rev-parse HEAD).Trim()
if ($env:NEW_CANDIDATE_SHA -notmatch '^[a-f0-9]{40}$') { throw 'invalid candidate SHA' }
```

Expected: verification passes and status is empty.

- [ ] **Step 2: Obtain explicit push authorization**

Report the full SHA, clean review verdict, and fresh verification. Earlier candidate authorization does not authorize this push.

- [ ] **Step 3: Push the same branch to both remotes**

```powershell
git push gitlab codex/single-ecs-public-deployment
git push origin codex/single-ecs-public-deployment
```

- [ ] **Step 4: Verify remote readbacks**

```powershell
$gitlabSha = (git ls-remote gitlab refs/heads/codex/single-ecs-public-deployment).Split("`t")[0]
$githubSha = (git ls-remote origin refs/heads/codex/single-ecs-public-deployment).Split("`t")[0]
if ($gitlabSha -ne $env:NEW_CANDIDATE_SHA) { throw 'GitLab mismatch' }
if ($githubSha -ne $env:NEW_CANDIDATE_SHA) { throw 'GitHub mismatch' }
```

### Task 3: Adopt the new candidate and finish shared bootstrap on ECS

**Files:**
- ECS checkout: `/srv/frame/app`
- Root launcher: `/usr/local/sbin/frame-operations`
- Snapshot: `/usr/local/lib/frame-operations/releases/$NEW_CANDIDATE_SHA`
- Empty bootstrap directories and blank protected `/etc/frame/production.env`.

**Interfaces:**
- Consumes: Task 2 `NEW_CANDIDATE_SHA`, a new `read_repository` Deploy Token session, healthy GitLab, repaired Docker CE/Compose packages.
- Produces: completed shared bootstrap at the exact SHA, unchanged healthy GitLab, inactive Nginx, empty PostgreSQL directory, and no FRAME containers/state.

- [ ] **Step 1: Capture baselines before mutation**

```bash
: "${NEW_CANDIDATE_SHA:?set it to Task 2 remote readback}"
[[ "$NEW_CANDIDATE_SHA" =~ ^[a-f0-9]{40}$ ]]
DOCKER_PID_BEFORE="$(systemctl show docker --property MainPID --value)"
CONTAINERD_PID_BEFORE="$(systemctl show containerd --property MainPID --value)"
GITLAB_STARTED_BEFORE="$(docker inspect gitlab --format '{{.State.StartedAt}}')"
test "$(docker inspect gitlab --format '{{.State.Health.Status}}')" = healthy
test ! -e /srv/frame/postgres
test ! -e /etc/frame/production.env
test -z "$(docker ps -a --filter 'name=^/frame-' --format '{{.Names}}')"
```

- [ ] **Step 2: Fetch and detach through a new ephemeral credential cache**

Use the already proven root-only `/run/frame-git-credential.*` socket pattern. Prompt separately for Deploy Token username and hidden token, approve only `https://gitlab.heciai.net`, fetch the exact `NEW_CANDIDATE_SHA`, detach to it, and remove the cache through an EXIT trap. Never place credentials in a URL, history, Git configuration, environment file, repository file, or output.

Then validate:

```bash
chmod 0755 \
  /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh \
  /srv/frame/app/deploy/scripts/frame-operations.sh
test "$(git --no-replace-objects -C /srv/frame/app rev-parse 'HEAD^{commit}')" = "$NEW_CANDIDATE_SHA"
test -z "$(git --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
```

- [ ] **Step 3: Reinstall launcher and snapshot from the exact object**

```bash
launcher_temp="$(mktemp /usr/local/sbin/.frame-operations.XXXXXX)"
git --no-replace-objects -C /srv/frame/app \
  cat-file blob "$NEW_CANDIDATE_SHA:deploy/scripts/frame-operations.sh" > "$launcher_temp"
chown root:root "$launcher_temp"
chmod 0755 "$launcher_temp"
/usr/bin/bash -n "$launcher_temp"
mv -f -- "$launcher_temp" /usr/local/sbin/frame-operations
/usr/local/sbin/frame-operations install "$NEW_CANDIDATE_SHA"
```

Protect `launcher_temp` with an EXIT cleanup trap.

- [ ] **Step 4: Retry immutable shared bootstrap**

```bash
FRAME_SHARED_INGRESS=true \
  /usr/local/sbin/frame-operations bootstrap "$NEW_CANDIDATE_SHA"
```

- [ ] **Step 5: Verify recovery and stop before database initialization**

```bash
test -z "$(dpkg --audit)"
test "$(systemctl show docker --property MainPID --value)" = "$DOCKER_PID_BEFORE"
test "$(systemctl show containerd --property MainPID --value)" = "$CONTAINERD_PID_BEFORE"
test "$(docker inspect gitlab --format '{{.State.StartedAt}}')" = "$GITLAB_STARTED_BEFORE"
test "$(docker inspect gitlab --format '{{.State.Health.Status}}')" = healthy
test "$(systemctl is-enabled nginx)" = enabled
test "$(systemctl is-active nginx || true)" = inactive
test "$(sudo -u frame-deploy -- git --no-replace-objects -C /srv/frame/app rev-parse 'HEAD^{commit}')" = "$NEW_CANDIDATE_SHA"
test -z "$(sudo -u frame-deploy -- git --no-replace-objects -C /srv/frame/app --no-optional-locks status --porcelain --untracked-files=normal)"
test -d /srv/frame/postgres
test -z "$(find /srv/frame/postgres -mindepth 1 -print -quit)"
test ! -e /srv/frame/releases/state
test -z "$(docker ps -a --filter 'name=^/frame-' --format '{{.Names}}')"
stat -c '%U:%G %a %n' /etc/frame /etc/frame/production.env /srv/frame/postgres
```

Expected: `/etc/frame` is `root:root 700`; blank `production.env` is `root:root 600`; PostgreSQL directory is UID/GID `70`, mode `700`, and empty; GitLab start time and Docker/containerd PIDs are unchanged; no FRAME container or release state exists.

Record non-sensitive evidence in the ignored ledger and return to the existing coexistence plan at Task 7 Step 4. Do not run `release --prepare-first` until the explicit database authorization gate.

## Final Verification Gate

```text
Independent Task 1 review is clean.
Focused and aggregate production verification pass on the new candidate.
GitLab and GitHub readbacks equal the same new full SHA.
ECS checkout and immutable snapshot equal that SHA.
dpkg audit is empty; Docker and containerd PIDs are unchanged during retry.
GitLab remains healthy with unchanged container start time.
Nginx is enabled but inactive.
/srv/frame/postgres exists but is empty; no FRAME container or release state exists.
No persistent safe.directory, credential, database initialization, OSS write, or ingress mutation occurred.
```
