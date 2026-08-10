# Mihomo APIMart-Only Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore APIMart connectivity through a pinned Mihomo installation while keeping every non-APIMart flow direct and preserving automatic host-routing rollback.

**Repository prerequisite:** Complete and verify [the repository-owned Stage A implementation plan](./2026-08-09-mihomo-stage-a-repository-implementation.md), install its separately approved exact SHA as an immutable root operations snapshot, and invoke Stage A only through `frame-operations mihomo-stage-a`. Never execute the mutable checkout script with root privileges.

**Architecture:** Stage A installs and validates the official binary, a root-only subscription refresh path, a file-based provider, and a loopback-only mixed proxy with TUN disabled. Stage B is a separate authorization gate that arms a systemd rollback watchdog before enabling TUN/auto-redirect; rules send only APIMart domains to a fail-closed stable fallback group and explicitly keep FRAME, GitLab, DashScope, OSS, registries, private networks, SSH, and all unmatched traffic direct.

**Tech Stack:** Mihomo `v1.19.29`, systemd, curl, gzip, Bash, Docker, Linux TUN, nftables managed by Mihomo, TLS/SNI rules.

## Global Constraints

- Official asset: `mihomo-linux-amd64-compatible-v1.19.29.gz` from `https://github.com/MetaCubeX/mihomo/releases/download/v1.19.29/mihomo-linux-amd64-compatible-v1.19.29.gz`.
- Expected bytes: `17881563`; expected SHA-256: `5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094`.
- Never print, log, commit, or pass the subscription URL as a command-line argument.
- Do not set `APIMART_PROXY_URL`; do not restart Docker or GitLab; do not change security groups or Docker daemon configuration.
- Stage A must leave TUN disabled and system routing unchanged.
- Stage B requires a new explicit authorization after Stage A acceptance.
- A paid APIMart smoke requires another explicit authorization after Stage B acceptance and is limited to one submission.
- Any failure after TUN enablement must stop Mihomo, let it remove only its own routing objects, and re-run the complete service/network baseline.

---

### Task 1: Verify the pinned supply chain and host baseline

**Files:**
- Read: `docs/superpowers/specs/2026-08-07-frame-single-ecs-reproducible-skill-and-apimart-routing-design.md`
- Record sanitized evidence under root-only `/srv/frame/releases/mihomo-routing/`.

**Interfaces:**
- Consumes: official asset identity and current healthy ECS state.
- Produces: a no-change baseline and verified binary bytes.

- [ ] **Step 1: Capture the no-change baseline**

Record only allow-listed status fields: current/rollback SHA shape, container health, Nginx state, GitLab public health, FRAME public version match, active listeners, default route interface name, counts and hashes of `ip rule`, route, and nftables outputs. Store raw routing evidence root-only; do not display or record the ECS public IP.

- [ ] **Step 2: Download or upload the exact asset**

Use the official URL when reachable. If ECS cannot reach GitHub, transfer the already verified local asset through the approved operator channel. Do not use a mirror or `latest` URL.

- [ ] **Step 3: Verify bytes before decompression**

Run `stat -c %s` and `sha256sum`; require exact size `17881563` and exact digest `5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094`.

- [ ] **Step 4: Verify the executable in a temporary directory**

Decompress without overwriting an existing installation, require `file` to report Linux x86-64, run `mihomo -v`, and require the version output to contain `v1.19.29`. Delete only the verified temporary staging directory after installation or failure.

### Task 2: Install Stage A with a root-only file provider

**Files:**
- Create on ECS: `/usr/local/lib/mihomo/releases/v1.19.29/mihomo`
- Create on ECS: `/usr/local/sbin/mihomo`
- Create on ECS: `/etc/mihomo/config.yaml`
- Create on ECS: `/etc/mihomo/subscription.curl.conf`
- Create on ECS: `/usr/local/libexec/frame-mihomo-refresh`
- Create on ECS: `/etc/systemd/system/mihomo.service`
- Create on ECS: `/etc/systemd/system/frame-mihomo-refresh.service`
- Create on ECS: `/etc/systemd/system/frame-mihomo-refresh.timer`

**Interfaces:**
- Consumes: a subscription URL entered from `/dev/tty` and the pinned binary.
- Produces: validated provider cache and a loopback-only proxy with TUN disabled.

- [ ] **Step 1: Install immutable binary paths**

Install the release binary as `root:root 0755`, create `/usr/local/sbin/mihomo` as a root-owned symlink to the pinned release, and refuse any existing symlink or directory that escapes `/usr/local/lib/mihomo/releases`.

- [ ] **Step 2: Capture the subscription without process-list exposure**

Read it with `IFS= read -r -s SUBSCRIPTION_URL < /dev/tty`. Validate HTTPS and no control characters. Write a curl config file as `root:root 0600`; the URL must not appear in shell arguments, stdout, journal messages, the Mihomo config, or provider cache comments.

- [ ] **Step 3: Implement atomic refresh**

The refresh helper downloads to a root-only temporary file with curl config, validates nonempty YAML and a temporary Mihomo configuration referencing that file, then atomically replaces `/var/lib/mihomo/providers/subscription.yaml`. Failure preserves the last accepted cache and emits only `MIHOMO_SUBSCRIPTION_REFRESH_FAILED`.

- [ ] **Step 4: Write the Stage A Mihomo configuration**

Required settings:

```yaml
mixed-port: 7890
allow-lan: false
bind-address: 127.0.0.1
mode: rule
log-level: warning
ipv6: false
tun:
  enable: false
proxy-providers:
  subscription:
    type: file
    path: /var/lib/mihomo/providers/subscription.yaml
    health-check:
      enable: true
      url: https://www.gstatic.com/generate_204
      interval: 300
proxy-groups:
  - name: APIMart Stable
    type: fallback
    use: [subscription]
    url: https://www.gstatic.com/generate_204
    interval: 300
    lazy: true
rules:
  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable
  - MATCH,DIRECT
```

The service binds no public listener and has no TUN or auto-route capability in Stage A.

- [ ] **Step 5: Validate without enabling persistent services**

Run `mihomo -t -d /var/lib/mihomo -f /etc/mihomo/config.yaml` only after the provider cache is refreshed, verify file ancestry/modes and configuration invariants, and verify `ss` has no public Mihomo listener. Keep `mihomo.service` and `frame-mihomo-refresh.timer` disabled/stopped; the refresh service remains static/inactive. Do not enable Stage B settings.

### Task 3: Accept Stage A without model calls

**Files:**
- Write sanitized evidence: `/srv/frame/releases/mihomo-routing/stage-a/`

**Interfaces:**
- Consumes: loopback mixed proxy `127.0.0.1:7890`.
- Produces: proof that the subscription/fallback can reach APIMart while host routing remains unchanged.

- [ ] **Step 1: Verify subscription and stable fallback**

Require the provider cache to be root-only, nonempty, parseable, and accepted by `mihomo -t`. Verify at least one proxy is healthy without printing proxy names, addresses, credentials, or subscription metadata.

- [ ] **Step 2: Verify APIMart TLS through the loopback proxy**

Use a TLS-only connection through `127.0.0.1:7890` to `api.apimart.ai:443` with no APIMart API key, HTTP request, prompt, retry, image request, or chat request.

- [ ] **Step 3: Prove routing is unchanged**

Compare the before/after hashes and structural counts of `ip rule`, default routes, relevant nftables tables, and Docker networks. Require TUN absent and require no new public listener.

- [ ] **Step 4: Re-run the complete service baseline**

Require FRAME, PostgreSQL, GitLab, and Nginx to remain healthy; require the exact IPv4/IPv6 route, policy-rule, listener, and Mihomo unit-state baselines to be restored after the transient service stops. Do not infer Stage B routing readiness from Stage A.

- [ ] **Step 5: Record the Stage A gate**

Write only the sanitized accepted/failed marker, pinned version/digest, structural routing hashes, and service conclusions. On both success and failure, stop/disable the Mihomo service and refresh timer, leave the refresh service static/inactive, require no Mihomo listener or TUN link, and stop here until the user explicitly authorizes Stage B TUN routing.

### Task 4: Prepare the Stage B rollback watchdog

**Files:**
- Create on ECS: `/usr/local/libexec/frame-mihomo-rollback`
- Create on ECS: `/etc/systemd/system/frame-mihomo-rollback.service`
- Create on ECS: `/etc/systemd/system/frame-mihomo-rollback.timer`
- Create on ECS: `/etc/mihomo/config.stage-b.yaml`

**Interfaces:**
- Consumes: accepted Stage A installation.
- Produces: an armed, independently scheduled rollback before any route change.

- [ ] **Step 1: Write rollback behavior**

The rollback service stops Mihomo, waits for its TUN link and owned route/rule objects to disappear, restores the accepted Stage A configuration, starts Mihomo without TUN, and runs the complete no-change service baseline. It must not flush nftables, restore a whole firewall snapshot, restart Docker/GitLab, or delete objects whose Mihomo ownership cannot be proven.

- [ ] **Step 2: Write the Stage B configuration**

Start from Stage A and add TUN with `enable: true`, `stack: mixed`, `auto-route: true`, `auto-redirect: true`, `auto-detect-interface: true`, and `strict-route: true`. Enable TLS sniffing for port 443. Add explicit `DIRECT` rules for loopback/private/link-local networks, GitLab, FRAME, DashScope, Aliyun OSS, package registries, Docker registries, and cloud metadata before the APIMart rule; retain final `MATCH,DIRECT` and never put `DIRECT` in `APIMart Stable`.

- [ ] **Step 3: Validate the staged configuration offline**

Run `mihomo -t` against the Stage B file, diff only non-secret normalized fields against Stage A, and prove the sole proxy-selected domain rule is `DOMAIN-SUFFIX,apimart.ai,APIMart Stable`.

- [ ] **Step 4: Arm the watchdog**

Enable a one-shot timer for five minutes and prove it is scheduled before replacing the active configuration. Preserve the current Workbench session and stop if a second operator path is unavailable.

### Task 5: Enable and accept Stage B after explicit authorization

**Files:**
- Replace on ECS after authorization: `/etc/mihomo/config.yaml`
- Write sanitized evidence: `/srv/frame/releases/mihomo-routing/stage-b/`

**Interfaces:**
- Consumes: explicit Stage B authorization and armed watchdog.
- Produces: APIMart-only transparent routing or automatic rollback to Stage A.

- [ ] **Step 1: Apply Stage B atomically**

Install the validated Stage B configuration as `root:root 0600` and restart only `mihomo.service`. Do not restart Docker, GitLab, FRAME, PostgreSQL, Nginx, or SSH.

- [ ] **Step 2: Verify the operator path first**

Require the current Workbench session to remain interactive. If not, allow the watchdog to run; do not attempt unrelated firewall changes.

- [ ] **Step 3: Verify every direct path**

Require GitLab, FRAME, PostgreSQL, Nginx, DashScope, OSS, npm registry, Docker registry, private networks, cloud metadata protections, and unmatched TLS controls to remain direct and healthy. Compare route/rule/nftables changes to Mihomo-owned objects only.

- [ ] **Step 4: Verify APIMart from host and container**

Without an API key, require successful TLS from the ECS host and `frame-app`. Use Mihomo counters or sanitized rule traces to prove both flows hit `APIMart Stable`; do not print node identity or endpoint data.

- [ ] **Step 5: Cancel the watchdog only after all checks pass**

Stop and disable the rollback timer, verify it has no pending activation, and record `STAGE_B_PASS`. If any check fails, do not cancel it; verify `STAGE_B_ROLLED_BACK` and the complete Stage A baseline.

### Task 6: Gate the paid APIMart smoke and update the Skill

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/references/mihomo-apimart-routing.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`

**Interfaces:**
- Consumes: accepted Stage B and a new explicit paid-smoke authorization.
- Produces: at most one provider submission and sanitized durable knowledge.

- [ ] **Step 1: Stop at the paid gate**

Do not reuse the earlier smoke authorization. Request a new authorization that states one synthetic image, one submission attempt, no database write, no OSS write, and no automatic retry.

- [ ] **Step 2: Run the authorized smoke once**

Set `APIMART_SUBMIT_MAX_ATTEMPTS=1`, use one synthetic no-logo/no-text prompt, and retain only root-only sanitized transport/provider evidence. Delete the temporary container directory and do not infer billing from a timeout.

- [ ] **Step 3: Update reusable knowledge**

Record exact pinned binary identity, Stage A/B outcomes, rule evidence, rollback behavior, any additional image-download hostname only after security review, and the smoke conclusion. Never copy raw logs or subscription/provider credentials.

- [ ] **Step 4: Re-run Skill validation and independent review**

Require the same structural, sensitive-information, read-only script, scenario, and content-equivalence checks defined in the reproducible Skill plan before syncing the personal copy.
