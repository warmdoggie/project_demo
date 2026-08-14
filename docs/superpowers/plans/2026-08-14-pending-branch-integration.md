# Pending Branch Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the required Mihomo DNS handoff, Creative IR claim-reference recovery, and generation-workspace isolation behavior into current `main` without reverting newer behavior or deleting old branches.

**Architecture:** Work from current `main` and port tests before production code. Use the three existing subsystem plans and their completed local branches as behavioral references, but edit the current files surgically so current slot identity, grouped sidebar, parallel SKU, and production evidence remain authoritative.

**Tech Stack:** Node.js 22, CommonJS verifier scripts, browser UMD modules, IndexedDB, Bash, systemd-resolved, Mihomo YAML, PowerShell, Git.

## Global Constraints

- Use `docs/superpowers/specs/2026-08-14-pending-branch-integration-design.md` as the accepted specification.
- Do not merge or cherry-pick an old branch wholesale.
- Do not replace the current application release SHA or current production ledger with an older record.
- Preserve `restoreMissingSlotIdentity`, grouped task cards, task deletion/pause behavior, and parallel SKU workspace switching.
- Do not access ECS, change network routing, call a live provider, or make a paid request.
- Load `C:\Users\EDY\Desktop\project_demo-main\.env` only into local verifier processes; do not copy or commit it.
- Do not delete any existing branch or worktree in this plan.
- Every behavior change must show a focused RED failure before production code is edited.

## Behavioral References

- Mihomo plan: `docs/superpowers/plans/2026-08-13-mihomo-systemd-resolved-dns-handoff.md`
- Mihomo completed branch: `codex/mihomo-resolved-dns-handoff` (`93a34b4`)
- Claim repair plan: `docs/superpowers/plans/2026-08-11-creative-ir-claim-reference-recovery.md`
- Claim repair completed branch: `codex/fix-creative-ir-claim-refs` (`04f4821`)
- Workspace plan: `docs/superpowers/plans/2026-08-12-generation-workspace-isolation-regression.md`
- Workspace completed branch: `codex/generation-workspace-isolation` (`324d9e8`)

These references define expected fixtures and edge cases. Current `main` defines surrounding architecture and wins whenever reference code conflicts with newer behavior.

---

### Task 1: Integrate the guarded Mihomo resolved DNS handoff

**Files:**
- Create: `deploy/systemd/resolved-frame-mihomo.conf`
- Modify: `deploy/mihomo/config.stage-b.yaml`
- Modify: `deploy/scripts/mihomo-stage-b.sh`
- Modify: `deploy/scripts/frame-mihomo-rollback.sh`
- Modify: `deploy/scripts/frame-operations.sh`
- Modify: `server/scripts/verifyMihomoStageBArtifacts.js`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`

**Interfaces:**
- Produces: Mihomo DNS listener `127.0.0.1:1053` and resolver drop-in `/etc/systemd/resolved.conf.d/frame-mihomo.conf`.
- Produces: `capture_resolved_baseline`, `verify_mihomo_dns_listener`, `install_resolved_handoff`, `activate_resolved_handoff`, `verify_resolved_handoff`, and `restore_resolved_baseline`.
- Consumes: existing Stage B immutable snapshot, watchdog, fake-IP routing, health checks, and rollback evidence directory.

- [ ] **Step 1: Add only the missing Stage B verifier assertions and fixtures**

Port the tests described in Tasks 1-4 of the Mihomo reference plan and the final watchdog-order regression from commit `93a34b4`. The test must require this exact main sequence:

```js
requireOrdered(extractMainBody(stageB), [
  "validate_stage_a_evidence",
  "capture_baseline",
  "capture_resolved_baseline",
  "install_stage_b_artifacts",
  "validate_stage_b_config",
  "arm_watchdog",
  "apply_stage_b",
  "verify_mihomo_dns_listener",
  "install_resolved_handoff",
  "activate_resolved_handoff",
  "verify_resolved_handoff",
  "verify_stage_b",
  "disarm_watchdog"
]);
```

Include fixture assertions for present/absent resolver baselines, unsafe state metadata, `/etc/resolv.conf` digest mismatch, UDP and TCP listener ownership, additional port-1053 listeners, and watchdog-arm failure preserving the original drop-in.

- [ ] **Step 2: Run the focused verifier and confirm RED**

Run:

```powershell
npm.cmd run verify:mihomo-stage-b-artifacts
```

Expected: nonzero because the drop-in, loopback listener, resolver baseline functions, rollback restoration, or guarded ordering is absent from current `main`.

- [ ] **Step 3: Implement the minimum current-architecture operations changes**

Create the exact drop-in:

```ini
[Resolve]
DNS=127.0.0.1:1053
Domains=~.
DNSStubListener=yes
```

Add `listen: 127.0.0.1:1053` beneath `dns:` and require exactly that single `listen` entry. Add the drop-in to the immutable operations asset list.

Port the completed branch functions into the current scripts with this mutation boundary:

```bash
CURRENT_STAGE=watchdog
arm_watchdog || fail
CURRENT_STAGE=apply
apply_stage_b || fail
CURRENT_STAGE=mihomo-dns-listener
verify_mihomo_dns_listener || fail
CURRENT_STAGE=resolved-install
install_resolved_handoff || fail
CURRENT_STAGE=resolved-activate
activate_resolved_handoff || fail
CURRENT_STAGE=resolved-verify
verify_resolved_handoff || fail
```

The rollback must restore the exact recorded drop-in state, restart `systemd-resolved`, flush caches, and verify the recorded symlink-target digest. It must not start Mihomo or write `/etc/resolv.conf`.

- [ ] **Step 4: Update operational references without reverting current state**

Add the `systemd-resolved stub bypasses Mihomo DNS hijack` incident entry from the completed branch. In the ledger, retain current deployment SHA `51b4609ae52c48d49cc59e8f4b8891db7955c2b7` and record accepted operations/network evidence for snapshot `282d4c9365052edb204b17a9676024e249e545bb`. Do not import the older `codex/mihomo-stage-b` ledger.

- [ ] **Step 5: Run focused Mihomo and operations verification**

Run:

```powershell
npm.cmd run verify:mihomo-stage-a-artifacts
npm.cmd run verify:mihomo-stage-b-artifacts
npm.cmd run verify:operations-artifacts
git diff --check
```

Expected: every command exits 0; fixtures leave no owned temporary residue.

- [ ] **Step 6: Commit the Mihomo deliverable**

```powershell
git add -- deploy/mihomo/config.stage-b.yaml deploy/systemd/resolved-frame-mihomo.conf deploy/scripts/mihomo-stage-b.sh deploy/scripts/frame-mihomo-rollback.sh deploy/scripts/frame-operations.sh server/scripts/verifyMihomoStageBArtifacts.js .agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md .agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md
git commit -m "feat: integrate guarded mihomo dns handoff"
```

---

### Task 2: Integrate constrained Creative IR claim-reference recovery

**Files:**
- Modify: `server/agents/creativeIrValidator.js`
- Modify: `server/agents/openaiCompatibleTemuPromptAgent.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Produces: `applyClaimReferenceRepair(baselineItems, repairedItems, allowedClaimIds)` inside the prompt agent.
- Consumes: `restoreMissingSlotIdentity`, `normalizeCreativeIrFactReferences`, `runPromptContract`, and the existing claim registry.
- Produces: repairable validator issues with `issueType: "claim_reference"` and exact field paths.

- [ ] **Step 1: Add claim-reference regression cases before changing agents**

Port the provider-verifier cases from commits `b415517`, `484190a`, and `04f4821`. Fixtures must prove:

```js
assert.deepEqual(result.items[0].copy.claimRefs, ["claim_verified", "claim_replacement"]);
assert.equal(result.items[0].slotInstanceId, "hero#0");
assert.equal(result.items[0].objective, originalObjective);
assert.deepEqual(result.items[0].copy.factRefs, originalFactRefs);
```

Also assert that the repair system message contains `allowedClaimIds`, distinguishes Fact Registry IDs from Claim Registry IDs, and tells the model to change only invalid `claimRefs`.

- [ ] **Step 2: Run the provider verifier and confirm RED**

Run:

```powershell
npm.cmd run verify:prompt-agent-provider
```

Expected: nonzero because current validation rejects invalid claim IDs without the constrained repair path.

- [ ] **Step 3: Mark invalid claim references as repairable**

Change the validator failure payload to:

```js
fail("Creative IR references unknown or unverified claims", {
  repairable: true,
  invalidClaimRefs,
  issues: invalidClaimRefs.map((claimId) => ({
    field: `${slot.slotInstanceId || slot.id}.copy.claimRefs`,
    issueType: "claim_reference",
    expected: "an exact verified or approved claim ID",
    actual: claimId
  }))
});
```

- [ ] **Step 4: Add the constrained repair path while preserving slot identity**

Filter planner claims to `verified` and `approved`, expose their IDs as `allowedClaimIds`, and add `applyClaimReferenceRepair` with identity alignment by `slotInstanceId || slotId`. Normalize every response in this order:

```js
latestNormalizedItems = normalizeCreativeIrFactReferences(
  restoreMissingSlotIdentity(normalizeCreativeItems(value, input.slots), input.slots),
  factRegistry
);
const candidateItems = claimReferenceRepairActive
  ? applyClaimReferenceRepair(claimRepairBaseline, latestNormalizedItems, contract.allowedClaimIds)
  : latestNormalizedItems;
```

When a `claim_reference` issue triggers repair, snapshot the normalized baseline, pass planner context and the dynamic output contract, and reconstruct only invalid reference positions. Preserve all valid original references and every non-claim field.

- [ ] **Step 5: Run prompt verification**

Run:

```powershell
npm.cmd run verify:prompt-agent-provider
npm.cmd run verify:prompt-visual-ir
npm.cmd run verify:prompt-contract-runner
git diff --check
```

Expected: every command exits 0 and the provider verifier reports the increased case count.

- [ ] **Step 6: Commit the claim repair deliverable**

```powershell
git add -- server/agents/creativeIrValidator.js server/agents/openaiCompatibleTemuPromptAgent.js server/scripts/verifyPromptAgentProvider.js
git commit -m "fix: integrate creative claim reference recovery"
```

---

### Task 3: Persist result read markers without regressing grouped tasks

**Files:**
- Create: `workspaceResultReadStore.js`
- Create: `server/scripts/verifyWorkspaceResultReadStore.js`
- Modify: `server/services/taskWorkspaceSummary.js`
- Modify: `server/scripts/verifyTaskWorkspaceSummaries.js`
- Modify: `workspaceTaskList.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Modify: `index.html`
- Modify: `package.json`
- Modify: `styles.css`

**Interfaces:**
- Produces: `resultUpdatedAt` on task summaries.
- Produces: `FrameWorkspaceResultReadStore.create({ indexedDB })` with `list(userId)` and `markSeen(userId, taskId, resultUpdatedAt)`.
- Produces: `taskHasUnreadResult(task, seenMarker, activeRef)` while retaining `groupWorkspaceEntries` and current delete/pause handlers.

- [ ] **Step 1: Add marker and IndexedDB tests**

Port Tasks 1-3 from the workspace reference plan. Add package script:

```json
"verify:workspace-result-reads": "node server/scripts/verifyWorkspaceResultReadStore.js"
```

Test marker ordering with `newerResultMarker`, per-user storage keys, persistence across store recreation, active-task suppression, and a newer revision producing unread state.

- [ ] **Step 2: Run marker tests and confirm RED**

Run:

```powershell
npm.cmd run verify:task-workspace-summaries
npm.cmd run verify:workspace-result-reads
npm.cmd run verify:multi-task-workspace-ui
```

Expected: nonzero because current summaries and task cards do not expose persistent markers and the store module does not exist.

- [ ] **Step 3: Implement markers and adapt the current grouped task list**

Derive `resultUpdatedAt` only from usable result/version timestamps. Implement the IndexedDB store exactly under `userId + taskId`. Replace transition-memory unread logic with marker comparison, but keep `groupWorkspaceEntries`, current task groups, delete buttons, pause behavior, and serialized refresh logic from `main`.

On activation:

```js
const workspace = await coordinator.activate({
  source: entry.dataset.workspaceSource,
  id: entry.dataset.workspaceId
});
if (!workspace || entry.dataset.workspaceSource !== "server-task") return;
if (clickedResultMarker) {
  await resultReadStore.markSeen(userId, entry.dataset.workspaceId, clickedResultMarker);
  await refresh();
}
```

If activation rejects or returns no workspace, call the existing activation-error path and do not mark the task seen.

- [ ] **Step 4: Run persistent unread verification**

Run:

```powershell
npm.cmd run verify:task-workspace-summaries
npm.cmd run verify:workspace-result-reads
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:sidebar-task-visual
git diff --check
```

Expected: every command exits 0; grouped task rendering and sidebar visuals remain accepted.

- [ ] **Step 5: Commit persistent result markers**

```powershell
git add -- workspaceResultReadStore.js server/scripts/verifyWorkspaceResultReadStore.js server/services/taskWorkspaceSummary.js server/scripts/verifyTaskWorkspaceSummaries.js workspaceTaskList.js server/scripts/verifyMultiTaskWorkspaceUi.js index.html package.json styles.css
git commit -m "feat: persist generation result read markers"
```

---

### Task 4: Close workspace activation and stale-response races

**Files:**
- Modify: `workspaceCoordinator.js`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `server/scripts/verifyWorkspaceCoordinator.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifySinglePromptDraft.js`

**Interfaces:**
- Produces: `promoteDraft(localDraftId, createTask)` returning `{ task, promoted }`.
- Produces: `activate(ref)` that commits `activeRef` only after successful render.
- Consumes: current `generationActiveWorkspaceRef`, task grouping, and parallel SKU dispatch handlers.

- [ ] **Step 1: Add race and draft-origin tests**

Port Tasks 4-6 from the workspace reference plan. Include the save-failure regression that renders draft A, fails the switch to task B, refreshes, and renders draft A again. Assert that late single and suite responses compare captured tokens/epochs before DOM or module-state writes.

- [ ] **Step 2: Run race-focused tests and confirm RED**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:single-prompt-draft
```

Expected: at least one new regression fails because current activation commits identity too early or a late response remains unguarded.

- [ ] **Step 3: Implement current-architecture race guards**

Keep the previous active reference until the next render succeeds:

```js
await renderWorkspace(workspace, { workspaceRef: nextRef, token, signal: controller.signal });
if (disposed || token !== activeToken || controller.signal.aborted) return;
activeRef = nextRef;
return workspace;
```

When a draft is promoted, update `activeRef` only when it still identifies that draft and return `{ task, promoted }`. Capture the draft ID before generation requests. Guard single-workspace DOM updates with `singleWorkspaceRuntime.openToken`; guard suite async callbacks and final renders with a monotonically increasing `workspaceEpoch`.

Adapt these changes around the current `dispatchGenerationWorkspace` handlers; do not remove the `sku_image` branch or current task grouping.

- [ ] **Step 4: Run race and broader workspace verification**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:single-prompt-draft
npm.cmd run verify:sku-image-ui
npm.cmd run verify:workspace-isolation
git diff --check
```

Expected: every command exits 0.

- [ ] **Step 5: Commit workspace race isolation**

```powershell
git add -- workspaceCoordinator.js app.js promptOptimizationWorkspace.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifySinglePromptDraft.js
git commit -m "fix: isolate generation workspace activation"
```

---

### Task 5: Make single-image terminal output truthful and exclusive

**Files:**
- Create: `singleOutputState.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Produces: `stateForJob({ job, versions }): "empty" | "loading" | "result"`.
- Produces: `terminalFailureMessage({ job, versions }): string | null`.
- Produces: `apply(elements, state): string` for mutually exclusive DOM panels.

- [ ] **Step 1: Add output-state tests before the module exists**

Port Task 7 and commit `324d9e8` from the workspace reference branch. Tests must cover running with no versions, failed with no versions, failed with a usable version, deleted versions, slot-specific error messages, fallback failure copy, and exactly one visible DOM panel.

- [ ] **Step 2: Run generation UI verification and confirm RED**

Run:

```powershell
npm.cmd run verify:generation-ui
```

Expected: nonzero because `singleOutputState.js` and `terminalFailureMessage` do not exist.

- [ ] **Step 3: Implement the pure state module and route all transitions through it**

Use terminal statuses `succeeded`, `manual_review_required`, `partial_failed`, and `failed`. Prefer any non-deleted version as `result`; otherwise use `loading` only for nonterminal jobs. For a failed job without a result, return the first failed slot's `lastErrorMessage` or `errorMessage`, falling back to `生成任务未返回可用图片`.

Load the module before `app.js`. Replace direct empty/loading/result `hidden` writes in draft restore, server-task open, polling, generation start, success, and failure with one `setSingleOutputState` wrapper. Keep current workspace-token checks before each DOM update.

- [ ] **Step 4: Run single-output and related UI verification**

Run:

```powershell
npm.cmd run verify:generation-ui
npm.cmd run verify:multi-upload
npm.cmd run verify:single-prompt-draft
npm.cmd run verify:multi-task-workspace-ui
git diff --check
```

Expected: every command exits 0 and a failed job without a version cannot show success UI.

- [ ] **Step 5: Commit truthful output states**

```powershell
git add -- singleOutputState.js index.html app.js server/scripts/verifyGenerationUi.js
git commit -m "fix: make single generation output state truthful"
```

---

### Task 6: Verify the integrated branch and prepare review

**Files:**
- Verify: every file changed in Tasks 1-5.
- Do not modify unrelated files to satisfy this task.

**Interfaces:**
- Consumes: all five committed deliverables.
- Produces: fresh focused and full-suite evidence for the exact integrated HEAD.

- [ ] **Step 1: Run the complete focused gate**

Load the main workspace `.env` into the PowerShell process without printing values, then run:

```powershell
npm.cmd run verify:mihomo-stage-a-artifacts
npm.cmd run verify:mihomo-stage-b-artifacts
npm.cmd run verify:operations-artifacts
npm.cmd run verify:prompt-agent-provider
npm.cmd run verify:prompt-visual-ir
npm.cmd run verify:workspace-result-reads
npm.cmd run verify:task-workspace-summaries
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:generation-ui
npm.cmd run verify:single-prompt-draft
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:sku-image-ui
```

Expected: every command exits 0.

- [ ] **Step 2: Run the full verifier from the same environment process**

```powershell
$ErrorActionPreference = 'Continue'
npm.cmd run verify
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Expected: native exit code 0. Expected negative-test stderr does not override the native exit code.

- [ ] **Step 3: Run final artifact and diff checks**

```powershell
npm.cmd run verify:production-artifacts
npm.cmd run verify:operations-artifacts
npm.cmd run encoding:check
git diff --check main...HEAD
git status --short
git log --oneline main..HEAD
```

Expected: all verification commands exit 0; status is clean; commits contain only the design, plan, and five scoped deliverables.

- [ ] **Step 4: Request independent code review**

Review `main...HEAD` against the accepted design. Treat correctness, security, stale-state mutation, old-ledger regression, and missing tests as blocking. Fix every critical or important finding with a new RED/GREEN cycle and rerun Steps 1-3.

- [ ] **Step 5: Present the integration choice**

After fresh verification and review, use the finishing-development-branch workflow to offer local merge, push/PR, or keep-as-is. Do not delete old branches in the same action.

## Success Criteria

- Repository-owned Mihomo Stage B can reproduce and safely roll back the accepted resolver handoff.
- Invalid claim IDs are repaired without changing valid claims, slot identity, fact references, or unrelated Creative IR fields.
- Result unread markers survive refresh and clear only after successful activation.
- Failed/raced workspace switches leave the last successful workspace authoritative.
- Failed single-image jobs without usable versions never display success state.
- Current grouped sidebar, deletion/pause behavior, parallel SKU workspaces, current production SHA, and all existing verification remain intact.
