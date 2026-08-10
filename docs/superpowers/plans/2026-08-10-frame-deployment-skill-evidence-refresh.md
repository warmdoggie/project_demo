# FRAME Deployment Skill Evidence Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Do not dispatch subagents because the user explicitly requested inline execution.

**Goal:** Refresh the single-ECS deployment skill with the current production state and every known deployment incident, recovery, acceptance rule, and safety boundary.

**Architecture:** Keep `SKILL.md` as the concise router. Store mutable production state in the evidence ledger and inventory, incident-specific knowledge in the incident catalog, and repeatable execution safeguards in the workflow and maintenance references.

**Tech Stack:** Markdown skill package, PowerShell validation, Git, existing FRAME deployment verification scripts.

## Global Constraints

- Do not record credentials, secret values, subscription content, signed URLs, public addresses, database contents, or private object keys.
- Do not mutate ECS, GitLab, GitHub, OSS, network routing, accounts, providers, or the user's untracked directories.
- Production SHA is `51b4609ae52c48d49cc59e8f4b8891db7955c2b7`; local `main` and GitHub synchronization are separate facts.
- Preserve independent authorization gates and exact-SHA release semantics.
- Every incident must contain symptom, root cause, read-only diagnosis, authorized fix, acceptance, and forbidden actions.

---

### Task 1: Refresh current production evidence

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/production-configuration-inventory.md`

**Interfaces:**
- Consumes: sanitized acceptance evidence for production SHA `51b4609ae52c48d49cc59e8f4b8891db7955c2b7`.
- Produces: one consistent non-secret statement of current production identity and protected configuration presence.

- [ ] **Step 1: Capture the red baseline**

Run:

```powershell
$root = '.agents/skills/deploying-frame-single-ecs/references'
Select-String -Path "$root/deployment-evidence-ledger.md","$root/production-configuration-inventory.md" -Pattern '0068f3de29d5fa8870ae6aab50df6f2d67d41822|VISUAL_PILOT_APPROVAL_KEY_ID'
```

Expected: the obsolete SHA is present and the visual authority key is absent from the inventory.

- [ ] **Step 2: Update the ledger**

Set the current production SHA to `51b4609ae52c48d49cc59e8f4b8891db7955c2b7`. Record exact-SHA snapshot installation, verified PostgreSQL backup, release publication, loopback/public health acceptance, and the root-only evidence classes. Mark the visual artifact authority configuration incident resolved without recording its secret or backup path.

- [ ] **Step 3: Update the inventory**

Set the same production SHA, add `VISUAL_PILOT_APPROVAL_KEY_ID=frame-prod-visual-approval-v1` as non-secret metadata, classify `VISUAL_PILOT_APPROVAL_SECRET` as root-only, and state that GitLab/deployment identity does not imply local `main` or GitHub synchronization.

- [ ] **Step 4: Verify consistency**

Run:

```powershell
$files = @(
  '.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md',
  '.agents/skills/deploying-frame-single-ecs/references/production-configuration-inventory.md'
)
$expected = '51b4609ae52c48d49cc59e8f4b8891db7955c2b7'
if ((Select-String -Path $files -SimpleMatch $expected).Count -lt 2) { throw 'Current production SHA is inconsistent' }
if ((Select-String -Path $files -Pattern 'VISUAL_PILOT_APPROVAL_SECRET=.*[0-9a-f]{16}').Count) { throw 'Possible secret value recorded' }
```

Expected: exit zero.

- [ ] **Step 5: Commit**

```powershell
git add .agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md .agents/skills/deploying-frame-single-ecs/references/production-configuration-inventory.md
git commit -m "docs: refresh FRAME production evidence"
```

### Task 2: Consolidate every known deployment incident

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md`

**Interfaces:**
- Consumes: existing incident entries, relevant Git history, and the approved design incident list.
- Produces: a deduplicated six-section incident catalog.

- [ ] **Step 1: Capture missing-incident baseline**

Run:

```powershell
$catalog = '.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md'
$required = @(
  'Prompt workspace request client injection',
  'Visual artifact authority configuration missing',
  'Diagnostic PostgreSQL readiness assumption',
  'Workbench strict-shell disconnect',
  'Mihomo subscription format and routing failures'
)
foreach ($heading in $required) {
  if (-not (Select-String -Path $catalog -SimpleMatch "## $heading" -Quiet)) { Write-Output "MISSING: $heading" }
}
```

Expected: each new consolidated incident is reported missing.

- [ ] **Step 2: Normalize the existing launcher entry**

Replace the mojibake launcher/snapshot entry with readable English while preserving its factual root cause, v3 launcher fix, validation, and forbidden bypasses.

- [ ] **Step 3: Add application and protected-config incidents**

Add entries for the prompt workspace request-client injection/script-order failure and the missing visual artifact authority configuration. Include the exact safe recovery pattern: independent protected-environment gate, root-only pre-apply copy, mode-0600 atomic replacement, presence/format-only checks, isolated probe, and same-SHA retry.

- [ ] **Step 4: Add diagnostic-operation incidents**

Add entries for `postgres:16-alpine` lacking a Docker healthcheck, use of `pg_isready`, and Workbench disconnection caused by strict mode in the interactive parent shell. Require uniquely named temporary resources, a child shell, an EXIT trap, and proof of cleanup.

- [ ] **Step 5: Consolidate Mihomo failures**

Add one chronological entry that covers subscription content versus URL input, canonical provider data root, ELF metadata, staging ancestry, outbound UDP classification, IPv4-only probes, sniffed APIMart domain routing, DNS fake-IP takeover, and fail-closed rollback. Link it conceptually to `mihomo-apimart-routing.md` without duplicating secrets or command bodies.

- [ ] **Step 6: Add credential checkpoint guidance**

Document interactive Git credential and Workbench reconnection checkpoints: stop at prompts, let the user enter secrets, verify the exact fetched SHA afterward, and never persist credentials.

- [ ] **Step 7: Validate incident structure**

Run a PowerShell parser that splits on level-two headings and asserts every new incident contains all six level-three headings:

```powershell
$catalog = Get-Content -Raw '.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md'
$names = @('Prompt workspace request client injection','Visual artifact authority configuration missing','Diagnostic PostgreSQL readiness assumption','Workbench strict-shell disconnect','Mihomo subscription format and routing failures','Interactive credential and reconnection checkpoint')
foreach ($name in $names) {
  $match = [regex]::Match($catalog, "(?ms)^## $([regex]::Escape($name))\r?\n(.*?)(?=^## |\z)")
  if (-not $match.Success) { throw "Missing incident: $name" }
  foreach ($section in @('Symptom','Root cause','Read-only diagnosis','Fix','Acceptance','Forbidden actions')) {
    if ($match.Groups[1].Value -notmatch "(?m)^### $section$") { throw "$name missing $section" }
  }
}
```

Expected: exit zero.

- [ ] **Step 8: Commit**

```powershell
git add .agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md
git commit -m "docs: capture FRAME deployment incident recoveries"
```

### Task 3: Add reusable preflight and isolated-probe safeguards

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/references/reproducible-deployment-workflow.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/skill-maintenance-and-evidence-refresh.md`

**Interfaces:**
- Consumes: protected configuration inventory and incident recovery rules.
- Produces: repeatable pre-release checks and mandatory post-incident maintenance.

- [ ] **Step 1: Capture safeguard baseline**

Run:

```powershell
$workflow = '.agents/skills/deploying-frame-single-ecs/references/reproducible-deployment-workflow.md'
$maintenance = '.agents/skills/deploying-frame-single-ecs/references/skill-maintenance-and-evidence-refresh.md'
Select-String -Path $workflow,$maintenance -Pattern 'isolated candidate|pg_isready|required protected key|stale SHA'
```

Expected: the complete new safeguard set is absent.

- [ ] **Step 2: Add the required-key preflight**

Before image build or activation, require presence/format-only validation for all release-required protected keys. Explicitly forbid printing the environment, using Compose config as evidence, or deriving secret values from logs.

- [ ] **Step 3: Add the isolated candidate probe checkpoint**

Describe the exact boundaries from the design: exact image, unique disposable network and containers, process-only database password, one-shot PostgreSQL, overridden diagnostic `DATABASE_URL`, `pg_isready`, SHA-bound health response, zero provider requests, child shell strict mode, and trap cleanup. Require an independent mutation gate before any production cutover retry.

- [ ] **Step 4: Strengthen maintenance rules**

Require every completed deployment to refresh current SHA in the ledger and inventory; every new failure to update the incident catalog; every new required production key to update the inventory and preflight; and every evidence refresh to compare local, GitLab, GitHub, and production identities independently.

- [ ] **Step 5: Verify safeguards**

Run:

```powershell
$files = @(
  '.agents/skills/deploying-frame-single-ecs/references/reproducible-deployment-workflow.md',
  '.agents/skills/deploying-frame-single-ecs/references/skill-maintenance-and-evidence-refresh.md'
)
foreach ($term in @('pg_isready','zero provider requests','child shell','GitHub','production identities')) {
  if (-not (Select-String -Path $files -SimpleMatch $term -Quiet)) { throw "Missing safeguard: $term" }
}
```

Expected: exit zero.

- [ ] **Step 6: Commit**

```powershell
git add .agents/skills/deploying-frame-single-ecs/references/reproducible-deployment-workflow.md .agents/skills/deploying-frame-single-ecs/references/skill-maintenance-and-evidence-refresh.md
git commit -m "docs: harden FRAME deployment skill workflow"
```

### Task 4: Validate the complete skill package

**Files:**
- Verify: `.agents/skills/deploying-frame-single-ecs/**`

**Interfaces:**
- Consumes: all updated skill files.
- Produces: evidence that the skill is routed, internally consistent, complete, and secret-free.

- [ ] **Step 1: Validate links and frontmatter**

Resolve every Markdown reference linked from `SKILL.md`; require YAML frontmatter with exactly the existing `name` and a descriptive `description`.

- [ ] **Step 2: Run repository deployment-skill checks**

Run the existing local candidate checker and relevant repository verification command documented by the skill. Do not contact providers or production.

- [ ] **Step 3: Scan for sensitive material**

Run focused patterns for credential assignments, subscription URLs, signed query parameters, public address literals, and private object keys. Treat approved variable names and documented object-prefix patterns as names, not values; manually review every hit.

- [ ] **Step 4: Check the final diff and worktree**

```powershell
git diff --check HEAD~3..HEAD
git status --short
git diff HEAD~3..HEAD -- .agents/skills/deploying-frame-single-ecs
```

Expected: no whitespace errors; only planned skill files and the already committed spec/plan differ; `server/storage/objects/` and `tmp/` remain untouched.

- [ ] **Step 5: Final commit if validation required corrections**

```powershell
git add .agents/skills/deploying-frame-single-ecs
git commit -m "docs: finalize FRAME deployment skill refresh"
```

Skip this commit when validation produced no correction.
