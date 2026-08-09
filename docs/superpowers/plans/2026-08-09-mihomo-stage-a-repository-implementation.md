# Mihomo Stage A Repository Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development task-by-task.

**Goal:** Turn the approved Mihomo Stage A design into exact-SHA, repository-owned operations artifacts that can be installed only through `frame-operations`, tested locally without secrets or live provider calls, and executed on the ECS without improvising root files.

**Consumes:** [the approved routing plan](./2026-08-07-mihomo-apimart-only-routing.md) and [design](../specs/2026-08-07-frame-single-ecs-reproducible-skill-and-apimart-routing-design.md).

## Global Constraints

- Pin Mihomo `v1.19.29`, asset `mihomo-linux-amd64-compatible-v1.19.29.gz`, exact bytes `17881563`, and SHA-256 `5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094`.
- Never print, log, commit, or pass the subscription URL in process arguments. Read it hidden from `/dev/tty`; persist it only in a real root-owned mode-0600 curl config.
- Use only the official release URL or an explicitly supplied root-owned regular file below the fixed root staging directory. Verify bytes and digest before decompression.
- Stage A binds only `127.0.0.1:7890`, keeps `tun.enable: false`, has no controller/public listener, does not set `APIMART_PROXY_URL`, and never changes host routes, nftables, Docker, GitLab, FRAME, PostgreSQL, Nginx, SSH, security groups, or Docker daemon settings.
- A transient loopback-only service may run for non-billed acceptance. At the end of success or failure, `mihomo.service` and `frame-mihomo-refresh.timer` are stopped and disabled; no Mihomo listener remains.
- Privileged execution is available only as `frame-operations mihomo-stage-a` from an immutable validated root operations snapshot.
- Local tests use fixtures/mocks only: no subscription, provider credential, model inference, paid request, public ECS, or network dependency.

### Task 1: Add Stage A static artifacts and RED-to-GREEN contract verification

**Files:**
- Create: `deploy/mihomo/config.stage-a.yaml`
- Create: `deploy/systemd/mihomo.service`
- Create: `deploy/systemd/frame-mihomo-refresh.service`
- Create: `deploy/systemd/frame-mihomo-refresh.timer`
- Create: `server/scripts/verifyMihomoStageAArtifacts.js`
- Modify: `package.json`

**Requirements:**

1. Write the verifier first and observe failure because the artifacts do not exist.
2. Assert exact pinned identity, loopback-only mixed proxy, `allow-lan: false`, rule mode, file provider, fail-closed `APIMart Stable`, APIMart rule before final `MATCH,DIRECT`, `tun.enable: false`, and absence of controller/TUN auto-route fields.
3. Assert systemd units call only fixed installed paths, add no public listener, and are not self-enabled. The timer exists for later operator-controlled refresh but Stage A never enables it.
4. Add `verify:mihomo-stage-a-artifacts` to the root verification chain.
5. Run focused verification, encoding check, and `git diff --check); commit.

### Task 2: Implement safe refresh and Stage A install/accept workflow

**Files:**
- Create: `deploy/scripts/frame-mihomo-refresh.sh`
- Create: `deploy/scripts/mihomo-stage-a.sh`
- Modify: `server/scripts/verifyMihomoStageAArtifacts.js`

**Requirements:**

1. Add failing fixture tests before each behavior.
2. Refresh uses the protected curl config, downloads to a root-only temporary file, validates nonempty YAML with a temporary file-provider config, and atomically replaces only the accepted provider cache. Failure preserves the prior cache and emits only `MIHOMO_SUBSCRIPTION_REFRESH_FAILED`.
3. Installer requires root and a pinned operations snapshot; stages the official download or a root-owned regular file below `/srv/frame/releases/mihomo-routing/staging/`; verifies exact bytes, digest, Linux amd64 executable, and version before installing immutable paths.
4. Read the subscription with `IFS= read -r -s ... < /dev/tty`; reject non-HTTPS, controls, quote, backslash, or config-injection characters; never echo it or put it in arguments.
5. Install config/helper/units with safe ancestry, ownership, and modes. Validate syntax before any service start.
6. Capture structural route/listener/service baselines, run a transient loopback-only service, perform non-billed APIMart TLS via `127.0.0.1:7890`, recheck FRAME/GitLab/PostgreSQL/Nginx and route hashes, then stop and disable service/timer.
7. On every exit, leave TUN absent, service/timer disabled/stopped, no listener, and preserve sanitized root-only evidence. Tests prove cleanup and secret redaction.
8. Run focused verification, encoding check, and `git diff --check); commit.

### Task 3: Integrate immutable launcher dispatch and complete repository evidence

**Files:**
- Modify: `deploy/scripts/frame-operations.sh`
- Modify: `server/scripts/verifyOperationsArtifacts.js`
- Modify: `server/scripts/verifyProductionArtifacts.js` if its artifact allow-list requires it
- Modify: `.agents/skills/deploying-frame-single-ecs/references/mihomo-apimart-routing.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Modify: `docs/superpowers/plans/2026-08-07-mihomo-apimart-only-routing.md`

**Requirements:**

1. Write failing launcher tests first. Add the exact verb `mihomo-stage-a`; dispatch only the snapshot-owned script, preserve its TTY, and reject unknown/options-as-verbs under existing launcher rules.
2. Verify installation manifests include every Stage A artifact and that no checkout script is a privileged execution path.
3. Update the original plan to make this repository plan its prerequisite and replace its Stage A “enable/start” conclusion with transient acceptance followed by disabled/stopped state.
4. Record current production SHA `0068f3de29d5fa8870ae6aab50df6f2d67d41822` and “Stage A artifacts implemented locally, not installed” without claiming production acceptance.
5. Run focused verifiers, `npm.cmd run verify` with the normal one-shot PostgreSQL/mock-provider environment, secret-pattern counts, encoding, and `git diff --check); commit.

After all tasks, run task reviews and a most-capable whole-branch security/code review. Do not push or install until the user approves the final exact SHA and root snapshot action.
