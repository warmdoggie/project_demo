# Production Hotfix Candidate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a fail-closed, single-commit production hotfix candidate mode without weakening the ordinary `main`-ancestry release path.

**Architecture:** Extract Git-graph policy checks into a deterministic PowerShell policy script used by the existing local candidate checker. Hotfix mode is explicit, binds its base to the tracked production SHA, accepts only one direct non-merge child commit, and retains all existing repository verification and authorization gates.

**Tech Stack:** PowerShell, Git, Node.js repository verifiers, Markdown deployment Skill references.

## Global Constraints

- Ordinary candidate mode continues to require `main` as an ancestor.
- Hotfix mode requires the tracked current production SHA and exactly one direct non-merge child commit.
- Candidate checking never authorizes push, release, backup, OSS writes, paid requests, account changes, restore, or routing changes.
- No ECS, network, provider, account, database, or OSS mutation is part of this plan.
- Do not synchronize the repository Skill into the personal Skill directory without separate authorization.

---

### Task 1: Capture RED pressure scenarios

**Files:**
- Create: `docs/superpowers/test-artifacts/2026-08-10-production-hotfix-skill-red-baseline.md`

**Interfaces:**
- Consumes: existing deployment Skill and `check-local-candidate.ps1` behavior.
- Produces: three fresh-agent decisions and verbatim rationalizations showing whether the current guidance handles production hotfixes safely.

- [x] Run three independent scenarios without the proposed hotfix guidance: urgent fix with unrelated `main`, pressure to bypass ancestry, and pressure to broaden the release.
- [x] Record only sanitized choices, rationalizations, and failure categories; do not record secrets, host addresses, credentials, or private object identifiers.
- [x] Classify the observed issue as Skill defect, validation-environment limitation, or unresolved operational gate.

### Task 2: Implement and test candidate graph policy

**Files:**
- Create: `.agents/skills/deploying-frame-single-ecs/scripts/candidate-policy.ps1`
- Create: `.agents/skills/deploying-frame-single-ecs/scripts/verify-candidate-policy.ps1`
- Modify: `.agents/skills/deploying-frame-single-ecs/scripts/check-local-candidate.ps1`

**Interfaces:**
- Produces: `Get-FrameCandidatePolicyEvidence -RepositoryRoot <path> -CandidateSha <sha> -MainSha <sha> [-HotfixBaseSha <sha>] -ProductionSha <sha>` returning mode and sanitized evidence or throwing one stable category.
- Consumes: read-only Git commands only; no branch, index, checkout, or working-tree mutation.

- [x] Write policy tests for ordinary descendant success, ordinary unrelated failure, valid hotfix success, wrong production base, multi-commit candidate, merge commit, non-direct child, candidate/HEAD mismatch, and dirty tree.
- [x] Run `verify-candidate-policy.ps1` and confirm it fails before the policy implementation exists.
- [x] Implement the minimal policy function and import it from `check-local-candidate.ps1`.
- [x] Add `-HotfixBaseSha`; keep ordinary invocation behavior and output unchanged except for an explicit `candidate_mode` line.
- [x] Run policy tests until every case passes.

### Task 3: Bind and verify the production SHA record

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/scripts/check-local-candidate.ps1`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/production-configuration-inventory.md`
- Modify: `server/scripts/verifyOperationsArtifacts.js`
- Modify: `server/scripts/verifyCoHostedIngress.js`

**Interfaces:**
- Produces: one `CURRENT_PRODUCTION_SHA` constant in the checker and repository assertions that both tracked references contain the same exact value.

- [x] Add verifier assertions for the three-way production SHA equality and hotfix fail-closed guards.
- [x] Run `node server/scripts/verifyOperationsArtifacts.js` and confirm the new assertions fail before documentation/script changes.
- [x] Update the checker and references together without changing the current recorded production SHA.
- [x] Re-run the verifier and require exit code 0.

### Task 4: Teach the deployment Skill the hotfix path

**Files:**
- Modify: `.agents/skills/deploying-frame-single-ecs/SKILL.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/reproducible-deployment-workflow.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/architecture-and-authorization-gates.md`
- Modify: `.agents/skills/deploying-frame-single-ecs/references/incident-and-recovery-catalog.md`

**Interfaces:**
- Produces: routing and stop conditions that require the script for ordinary or production-hotfix candidates and preserve every independent mutation gate.

- [x] Add only guidance that addresses baseline failures: explicit mode selection, one-commit/direct-parent rule, no merge/rebase workaround, and unchanged authorization gates.
- [x] Add a quick-reference row for preparing or diagnosing a production hotfix candidate.
- [x] Add incident guidance for hotfix base, graph, or evidence mismatch.
- [x] Run the same pressure scenarios with the updated Skill and require agents to select the checked hotfix path without authorizing push or release.

### Task 5: Validate the Skill and real precision hotfix candidate

**Files:**
- Verify: `.agents/skills/deploying-frame-single-ecs/**`
- Verify: `server/scripts/verifyOperationsArtifacts.js`
- Verify external worktree: `.worktrees/precision-optional-references-release`

**Interfaces:**
- Consumes: candidate SHA `72eea7ead42deefead29f71b9f57f6cd4b1cf45a` and production base `0068f3de29d5fa8870ae6aab50df6f2d67d41822`.
- Produces: clean hotfix-candidate evidence without push or production mutation.

- [x] Run `quick_validate.py` against the repository Skill.
- [x] Run `verify-candidate-policy.ps1`, `verifyOperationsArtifacts.js`, encoding, production-artifact, operations-artifact, and path-sensitive cohost evidence checks.
- [x] Run a counts-only secret scan and report category counts only.
- [ ] Obtain an independent review of routing, gates, mutation boundaries, secret rules, and incident guidance.
- [x] Re-run `check-local-candidate.ps1 -CandidateSha 72ee... -HotfixBaseSha 0068...` against the clean precision candidate worktree and require `local_candidate: ok`.
- [ ] Commit only the reviewed repository Skill, verifier, specification, plan, and sanitized test evidence. Do not push or synchronize the personal Skill.
