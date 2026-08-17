# Intermediate Workspace Activation Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Verify immutable candidate `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`, prove it repairs the production workspace activation exception, review every cumulative change from production, and release it only after all exact production authorization gates are present.

**Architecture:** Treat the existing commit as immutable: create no candidate code commit and do all work in an isolated worktree. Re-prove the activation regression by temporarily removing and restoring the producer-side guard, run risk-matched checks for every business file in the cumulative release delta, then stop for exact push, root-snapshot, release, and backup approvals before any production mutation.

**Tech Stack:** Node.js 22-compatible CommonJS verification scripts, browser JavaScript, Git worktrees, Docker-based single-ECS FRAME operations.

## Global Constraints

- Production baseline observed on 2026-08-17: `feaee04e6b456e86996f00c8dabddd2b87448c16`.
- Immutable candidate: `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`.
- Do not include the current `main` tip, dirty working-tree files, untracked outputs, local objects, or later commits in the candidate.
- Do not amend, cherry-pick onto, rebase, merge, or otherwise change the candidate SHA.
- Do not add optional chaining around `context.isCurrent`; the producer must satisfy the required lifecycle contract.
- Do not modify the slot-removal algorithm unless a separate reproducible failure and approved design establish a second root cause.
- No push, ECS fetch, root snapshot installation, image build, backup write, container replacement, service restart, database mutation, OSS mutation, account change, paid provider call, or network change is authorized by this plan.
- A production release requires separate exact gates for Git push, root snapshot installation, exact-SHA production release, and the release backup OSS `PutObject` operation.

---

## File Map

The immutable candidate changes these runtime and verification files relative to production:

- `workspaceCoordinator.js`: produces the activation render context and restores `isCurrent()`.
- `server/scripts/verifyWorkspaceCoordinator.js`: proves current/stale activation context behavior.
- `app.js`: cumulative workspace and history UI changes that must be regression-tested.
- `workspaceTaskList.js`: cumulative sidebar removal feedback change.
- `historySelection.js`: cumulative independent history-download behavior.
- `server/scripts/verifyMultiTaskWorkspaceUi.js`: cumulative workspace UI regression coverage.
- `server/scripts/verifyHistorySelection.js`: history selection behavior coverage.
- `server/scripts/verifyHistoryUi.js`: history UI behavior coverage.

The other eight changed paths are documentation under `docs/superpowers/`; they must be reviewed for scope but do not enter the runtime bundle.

---

### Task 1: Isolate and Audit the Exact Candidate

**Files:**
- Inspect: all paths in `feaee04e6b456e86996f00c8dabddd2b87448c16..5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`
- Do not modify candidate files

**Interfaces:**
- Consumes: production SHA and immutable candidate SHA from Global Constraints.
- Produces: a clean isolated worktree whose `HEAD^{commit}` is exactly the candidate, plus a reviewed 16-file cumulative delta.

- [ ] **Step 1: Create the isolated verification worktree**

Invoke `using-git-worktrees` before executing any command in this task. Create a worktree named for `codex/verify-workspace-activation-5cd344a` at the exact candidate commit; do not base it on the current `main` tip.

Expected identity inside the worktree:

```text
5cd344a3b8b1d8b89f3251c61494a5c5dd57594a
```

- [ ] **Step 2: Prove candidate identity and cleanliness**

Run:

```powershell
git rev-parse 'HEAD^{commit}'
git status --porcelain=v1 --untracked-files=all
git merge-base --is-ancestor 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a main
```

Expected: the first command prints the exact candidate, status prints nothing, and the ancestry command exits `0`. Stop if any result differs.

- [ ] **Step 3: Verify the cumulative release inventory**

Run:

```powershell
git diff --name-status feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD
git diff --stat feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD
git log --format='%H %s' feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD
```

Expected: exactly 16 changed files, `2136 insertions(+), 34 deletions(-)`, and these 12 commits:

```text
5cd344a3b8b1d8b89f3251c61494a5c5dd57594a fix: restore workspace activation currency contract
69da7cc51e6b198c4b2d2f673cf9f2b9e73826ac docs: plan safe visual prefill diagnostics
3a5d1a8b5e56248a246233303454ef3a903ce501 docs: plan FRAME error diagnosis skill
7d559ead9563606b40360d04850119b4344b8f07 docs: design image MIME normalization
0b3eb58934e9826e265a28b4878f1b960cf9882b docs: design safe visual prefill failure diagnostics
105681577913e904889b8b771d92ad60ba37ce88 docs: design FRAME error diagnosis skill
ecd544cfb169a82ecb671f92bcfe8c32da9663c8 fix: show sidebar removal progress
1823942f658cea2022c90f1773d49e4fb60e5d08 docs: design task removal pending feedback
b5af392637c007aee341d225f72dc6e127c51dc0 docs: plan Chinese prompt review
11b1b657fa81d8d7610f0843c832ab6cf21bc95c docs: design Chinese prompt review
9021d121f83dda801e4362a369a7fd972e572b20 fix: download selected history images independently
b7016367941a2f3c2a772d212f9b7c697ea70814 fix: require independent history image saves
```

Stop if a database migration, deployment file, dependency manifest, protected configuration file, generated output, or additional runtime file appears.

- [ ] **Step 4: Review runtime diffs without changing them**

Run:

```powershell
git diff --check feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD
git diff feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD -- app.js historySelection.js workspaceCoordinator.js workspaceTaskList.js
git diff feaee04e6b456e86996f00c8dabddd2b87448c16..HEAD -- server/scripts/verifyHistorySelection.js server/scripts/verifyHistoryUi.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifyWorkspaceCoordinator.js
```

Expected: no whitespace errors; runtime changes map only to independent history downloads, sidebar removal feedback, and workspace activation currency. Stop and report any unrelated behavior.

---

### Task 2: Re-Prove the Activation Regression Test

**Files:**
- Temporarily modify and restore: `workspaceCoordinator.js`, activation `renderWorkspace` context inside `activate`
- Test without modification: `server/scripts/verifyWorkspaceCoordinator.js`

**Interfaces:**
- Consumes: `createWorkspaceCoordinator({...})` and its `renderWorkspace(workspace, context)` callback.
- Produces: fresh RED/GREEN evidence that `context.isCurrent(): boolean` exists only with the candidate repair and becomes false after superseding activation.

- [ ] **Step 1: Run the committed candidate test in GREEN state**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
```

Expected: exit `0` and `{"ok":true,"cases":99}`.

- [ ] **Step 2: Temporarily remove only the producer repair**

Use `apply_patch` to change this candidate block:

```js
await renderWorkspace(workspace, {
  workspaceRef: nextRef,
  token,
  signal: controller.signal,
  isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted
});
```

to the production form:

```js
await renderWorkspace(workspace, { workspaceRef: nextRef, token, signal: controller.signal });
```

Do not edit the test.

- [ ] **Step 3: Run the test and observe RED for the intended reason**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
```

Expected: nonzero exit from `verifyActivationRenderContextTracksCurrentWorkspace`, reporting that `typeof contexts[0].isCurrent` is `undefined` instead of `function`. Any other failure invalidates the RED evidence.

- [ ] **Step 4: Restore the exact candidate producer code**

Use `apply_patch` to restore the five-line `renderWorkspace` context shown in Step 2, including the exact `isCurrent` predicate.

- [ ] **Step 5: Re-run GREEN and prove the candidate is byte-clean**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
git diff --exit-code
git status --porcelain=v1 --untracked-files=all
git rev-parse 'HEAD^{commit}'
```

Expected: 99 cases pass, both Git cleanliness commands produce no changes, and HEAD remains the exact candidate SHA. Stop if the temporary edit is not fully removed.

---

### Task 3: Run Risk-Matched Candidate Verification

**Files:**
- Verify only; no modifications

**Interfaces:**
- Consumes: clean immutable candidate from Tasks 1–2.
- Produces: fresh command/exit evidence for every runtime area in the cumulative delta.

- [ ] **Step 1: Verify workspace and Prompt UI behavior**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:workspace-isolation
```

Expected: every command exits `0`. `verify:prompt-optimization-ui` must continue to assert the presence of `data-suite-slot-remove`; the implementation must retain `MIN_SUITE_SLOTS = 1`.

- [ ] **Step 2: Verify cumulative history-download behavior**

Run:

```powershell
npm.cmd run verify:history-selection
npm.cmd run verify:history-ui
```

Expected: both commands exit `0`, proving independent Blob-based selected downloads and the matching UI contract.

- [ ] **Step 3: Verify cumulative sidebar-removal behavior**

Run:

```powershell
npm.cmd run verify:task-sidebar-removal
npm.cmd run verify:multi-task-workspace-ui
```

Expected: both commands exit `0`, including pending feedback and serialized task-list refresh behavior.

- [ ] **Step 4: Verify encoding and production artifacts**

Run:

```powershell
npm.cmd run encoding:check
npm.cmd run verify:production-artifacts
node server/scripts/verifyOperationsArtifacts.js
```

Expected: every command exits `0`. Do not claim Linux shared-ingress acceptance from the Windows workstation; production preflight remains a gated ECS step.

- [ ] **Step 5: Record final immutable evidence**

Run:

```powershell
git diff --exit-code
git status --porcelain=v1 --untracked-files=all
git rev-parse 'HEAD^{commit}'
```

Expected: clean worktree and exact candidate SHA. If any verifier required a candidate change, stop: a new design, commit, SHA, and approval are required.

---

### Task 4: Obtain Gates and Perform the Exact-SHA Production Update

**Files:**
- Read-only before authorization: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Update after verified release: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Existing error entry to confirm after release: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: clean candidate evidence from Task 3 and the deployment workflow's independent authorization gates.
- Produces: either a stopped, non-mutating authorization request or an exact-SHA production release with matching health identity and updated non-secret evidence.

- [ ] **Step 1: Re-read current production identity without mutating it**

Run the public health request and, only in an already approved read-only ECS session, the repository `check-ecs-readonly.sh` script. Expected before release: public health identifies `feaee04e6b456e86996f00c8dabddd2b87448c16`; ECS evidence must agree. If identities differ, stop and re-audit ancestry and delta.

- [ ] **Step 2: Request every independent mutation gate**

Do not proceed until approvals explicitly name:

```text
Git push: exact GitLab remote, branch, and commit range ending at 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a
Root snapshot install: the production ECS, SHA 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a, install action, and host scope
Production release: the production ECS environment, SHA 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a, release action
Release backup: bucket heci-002, object scope frame/backups/postgres/..., mutation PutObject
```

The user's approval to use the intermediate version selects the candidate but does not silently fill missing remote, host-scope, or OSS gate fields.

- [ ] **Step 3: Push only the approved commit range**

After the exact push gate, push the reviewed candidate to the named GitLab branch without force. Verify the remote ref resolves to the exact 40-character candidate SHA. Do not push the current `main` tip or the dirty primary worktree.

- [ ] **Step 4: Run the authorized immutable ECS update workflow**

After all matching gates, follow `reproducible-deployment-workflow.md` and the production runbook through the fixed launcher only:

```text
sudo /usr/local/sbin/frame-operations install 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a
sudo /usr/local/sbin/frame-operations release 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a
```

Do not run checkout deployment scripts directly. The release must verify a fresh PostgreSQL backup in the approved OSS scope before activation and must recover the recorded prior app/state on failure; database restore is not part of rollback.

- [ ] **Step 5: Verify exact online identity and original symptom**

Require loopback and public `/api/health` to report `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`, with healthy FRAME, PostgreSQL, GitLab, Nginx, timer, listener, and backup evidence from the read-only ECS check.

Then ask the user to repeat the original flow:

```text
打开原套图草稿 → 确认不再显示 context.isCurrent is not a function → 删除一个图位 → 确认计数减少且刷新后仍保持
```

If the exception is gone but deletion still fails, stop and open a separate FRAME error diagnosis. Do not patch the deletion handler during release recovery.

- [ ] **Step 6: Update non-secret evidence only after acceptance**

Update the deployment ledger's current SHA and sanitized result. Confirm the existing error-catalog entry still names the demonstrated root cause, candidate regression test, commands actually run, and the exact released SHA. Never record secrets, public IPs, database contents, object keys, signed URLs, or credentials.
