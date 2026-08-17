# Static Workspace Dependency Hotfix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce and release a minimal descendant of deployed SHA `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a` that serves the two missing browser runtime dependencies and restores delete-slot and Prompt-generation interactions.

**Architecture:** Keep the existing explicit frontend static allowlist. Add the two files already referenced by `index.html`, prove the baseline 404s with real HTTP and production-artifact tests, then change only the route allowlist. Verify the exact candidate locally and publish it through the existing fixed-launcher single-ECS workflow under new SHA-specific gates.

**Tech Stack:** Node.js 22-compatible CommonJS, Express 5, native `fetch`, PostgreSQL-backed HTTP verifier, Git worktrees, Docker single-ECS release operations.

## Global Constraints

- Immutable deployed base: `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`.
- Create the hotfix from the deployed base, not from the current local `main` tip.
- Production changes are limited to serving `singleOutputState.js` and `workspaceResultReadStore.js` from the existing explicit static route.
- Do not modify delete-slot handlers, read-only authorization rules, Prompt creation behavior, database schema, OSS object logic, dependencies, protected environment, GitLab, Mihomo, DNS, or listener configuration.
- Preserve the existing script order in `index.html`; it is already correct.
- Every production-code change must follow a failing test observed on the deployed base.
- A new immutable SHA requires fresh Git push, root snapshot install, production release, and private OSS PostgreSQL backup authorizations; prior `5cd344a…` approvals do not apply.
- Never expose or persist credentials, backup object keys/checksums, production secrets, database contents, signed URLs, or the ECS public IP.

---

## File Map

- `server/index.js`: explicit public frontend-file route; add exactly two allowed paths.
- `server/scripts/verifyHttpApi.js`: start the real application and prove both JavaScript paths return 200, JavaScript content type, and expected runtime markers.
- `server/scripts/verifyProductionArtifacts.js`: prove required browser dependencies referenced by `index.html` are included in the explicit server route.
- `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`: update only after RED/GREEN and risk-matched verification satisfy the catalog evidence gate.

---

### Task 1: Create the Isolated Hotfix and Add Failing Tests

**Files:**
- Modify: `server/scripts/verifyHttpApi.js`, after the existing workspace runtime static-file checks
- Modify: `server/scripts/verifyProductionArtifacts.js`, add `verifyWorkspaceStaticDependencies()` and invoke it from `main()`
- Do not modify production code in this task

**Interfaces:**
- Consumes: HTTP routes `/singleOutputState.js` and `/workspaceResultReadStore.js`; `readRequired(relativePath)` from the production artifact verifier.
- Produces: failing behavioral assertions for HTTP status/content and static allowlist membership.

- [ ] **Step 1: Create an isolated worktree at the deployed base**

Invoke `using-git-worktrees`. Create branch `codex/hotfix-static-workspace-dependencies` from exact SHA `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`. Install dependencies, confirm `git status --porcelain=v1 --untracked-files=all` is empty, and run these baseline checks:

```powershell
npm.cmd run verify:production-artifacts
npm.cmd run verify:prompt-optimization-ui
```

Expected: both exit `0` before test changes.

- [ ] **Step 2: Add the production-artifact failure contract**

Add this function to `server/scripts/verifyProductionArtifacts.js`:

```js
function verifyWorkspaceStaticDependencies() {
  const html = readRequired("index.html");
  const server = readRequired("server/index.js");
  const dependencies = ["singleOutputState.js", "workspaceResultReadStore.js"];

  for (const file of dependencies) {
    assert(html.includes(`<script src="${file}"></script>`), `${file} must remain loaded by index.html`);
    assert(server.includes(`"/${file}"`), `${file} must be served by the explicit frontend route`);
  }
}
```

Invoke `verifyWorkspaceStaticDependencies()` from `main()` before `verifyAcceptanceChecklist()`. Update the reported check count from `61` to `63`.

- [ ] **Step 3: Run the production-artifact verifier and observe RED**

Run:

```powershell
npm.cmd run verify:production-artifacts
```

Expected: nonzero exit with `singleOutputState.js must be served by the explicit frontend route`. A different failure does not satisfy RED.

- [ ] **Step 4: Add the real HTTP failure contract**

In `server/scripts/verifyHttpApi.js`, after the `workspaceRefreshCoordinator` check, add:

```js
    const workspaceRuntimeDependencies = [
      { file: "singleOutputState.js", marker: "FrameSingleOutputState" },
      { file: "workspaceResultReadStore.js", marker: "FrameWorkspaceResultReadStore" }
    ];
    for (const dependency of workspaceRuntimeDependencies) {
      const response = await fetch(`${baseUrl}/${dependency.file}`);
      const source = await response.text();
      expect(
        response.ok
          && response.headers.get("content-type")?.includes("text/javascript")
          && source.includes(dependency.marker),
        `${dependency.file} should be served as its browser runtime`
      );
    }
```

Update the final HTTP case count from `42` to `44`.

- [ ] **Step 5: Run the HTTP verifier and observe RED**

Use an isolated disposable PostgreSQL 16 instance with a process-only randomized password and set only the child verification process's `DATABASE_URL`. Run:

```powershell
npm.cmd run verify:http
```

Expected: nonzero exit with `singleOutputState.js should be served as its browser runtime`. If PostgreSQL setup fails before the assertion, fix the disposable test environment and rerun; infrastructure failure is not RED.

- [ ] **Step 6: Commit the tests only**

```powershell
git add server/scripts/verifyHttpApi.js server/scripts/verifyProductionArtifacts.js
git commit -m "test: cover required workspace static scripts"
```

---

### Task 2: Implement the Minimal Static Route Repair

**Files:**
- Modify: `server/index.js`, existing explicit frontend-file `app.get([...])` array
- Test: `server/scripts/verifyHttpApi.js`
- Test: `server/scripts/verifyProductionArtifacts.js`

**Interfaces:**
- Consumes: the two exact file names and existing `frontendRoot`/`res.sendFile` behavior.
- Produces: unauthenticated JavaScript GET routes for `/singleOutputState.js` and `/workspaceResultReadStore.js`.

- [ ] **Step 1: Add only the two route entries**

Keep dependency order aligned with `index.html`. In the existing route array, insert:

```js
"/singleOutputState.js"
```

after `"/generationLifecycle.js"`, and insert:

```js
"/workspaceResultReadStore.js"
```

after `"/workspaceDraftStore.js"`.

Do not replace the explicit allowlist with a directory-wide static server.

- [ ] **Step 2: Run GREEN verification**

Using the same disposable PostgreSQL environment from Task 1, run:

```powershell
npm.cmd run verify:production-artifacts
npm.cmd run verify:http
```

Expected: production artifacts report `63` checks and `2` contracts; HTTP reports `44` cases. Both exit `0` with no warnings/errors.

- [ ] **Step 3: Run focused dependency and workspace checks**

```powershell
npm.cmd run verify:workspace-result-reads
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:generation-ui
npm.cmd run encoding:check
```

Expected: every command exits `0` with pristine output.

- [ ] **Step 4: Commit the production repair**

```powershell
git add server/index.js
git commit -m "fix: serve workspace runtime dependencies"
```

---

### Task 3: Verify the Candidate and Update Reusable Error Evidence

**Files:**
- Modify only after evidence gate: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Do not modify runtime files

**Interfaces:**
- Consumes: verified test and fix commits from Tasks 1–2.
- Produces: one immutable clean candidate SHA with focused verification and a reusable catalog entry.

- [ ] **Step 1: Audit the final diff**

Run:

```powershell
git diff --check 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a..HEAD
git diff --stat 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a..HEAD
git diff 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a..HEAD -- server/index.js server/scripts/verifyHttpApi.js server/scripts/verifyProductionArtifacts.js
```

Expected: only the three planned files, no whitespace errors, no dependency/config/database/network change.

- [ ] **Step 2: Re-run all candidate checks fresh**

Run every command from Task 2 Step 2 and Step 3 again. Record exact exit/case evidence and the disposable PostgreSQL cleanup marker.

- [ ] **Step 3: Update the FRAME error catalog**

After RED/GREEN and all checks pass, add one entry under workspace lifecycle describing:

```text
Visible symptoms: delete slot and Generate Prompt do nothing; missing workspace globals
Error signatures: FrameSingleOutputState apply undefined; result read store list undefined; both scripts HTTP 404
Root cause: index.html references files omitted from server/index.js explicit static allowlist
Fix: serve the two required files; do not patch consumers or handlers
Regression tests: verifyHttpApi.js and verifyProductionArtifacts.js
Verification: only commands actually run
Evidence: exact hotfix commit SHA
Confirmed: 2026-08-17
```

Follow the catalog maintenance workflow and retain every required field.

- [ ] **Step 4: Commit the catalog and prove candidate cleanliness**

```powershell
git add .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "docs: catalog missing workspace static dependencies"
git status --porcelain=v1 --untracked-files=all
git rev-parse 'HEAD^{commit}'
```

Expected: status empty and one full lowercase 40-character candidate SHA.

---

### Task 4: Release and Perform Authenticated Browser Acceptance

**Files:**
- Update after acceptance: `.agents/skills/deploying-frame-single-ecs/references/deployment-evidence-ledger.md`
- Reconcile after acceptance: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: clean candidate SHA from Task 3 and separately explicit production gates.
- Produces: exact-SHA production release plus real authenticated proof for both reported interactions.

- [ ] **Step 1: Request exact new-SHA gates**

Resolve the immutable candidate first:

```powershell
$hotfixSha = (git rev-parse 'HEAD^{commit}').Trim()
if ($hotfixSha -cnotmatch '^[0-9a-f]{40}$') { throw 'Invalid hotfix SHA' }
```

Do not reuse prior authorization. Obtain explicit approval for:

```text
Git push: remote gitlab, branch codex/hotfix-static-workspace-dependencies, exact range 5cd344a3b8b1d8b89f3251c61494a5c5dd57594a..$hotfixSha
Root snapshot install: approved Ubuntu 24.04 ECS cohosting frame.heciai.net and gitlab.heciai.net, SHA $hotfixSha, install action, fixed launcher/immutable snapshot/`/srv/frame/app` scope
Production release: same ECS production environment, SHA $hotfixSha, release action, FRAME-only activation/recovery with GitLab preserved and no database restore
Release backup: bucket heci-002, scope frame/backups/postgres/..., PutObject for SHA $hotfixSha
```

- [ ] **Step 2: Push and run fixed-launcher release**

Push only the approved hotfix branch without force. Use the existing Workbench session and command-scoped non-persistent GitLab credential flow. Fetch/detach the exact candidate, install its immutable operations snapshot, and run:

```text
sudo /usr/local/sbin/frame-operations release "$HOTFIX_SHA"
```

Do not manually edit release state or alter GitLab, database state, Mihomo, DNS, or listeners.

- [ ] **Step 3: Verify release and credential cleanup**

Require exact candidate identity from release state, OCI labels, loopback/public health, and fixed-launcher health. Confirm PostgreSQL backup success without copying object identity/checksum, and prove transient credential directories/helpers/embedded remote credentials are absent.

- [ ] **Step 4: Perform authenticated browser acceptance**

In the user's existing FRAME session, open the original suite draft and verify:

```text
/singleOutputState.js -> JavaScript 200
/workspaceResultReadStore.js -> JavaScript 200
window.FrameGenerationWorkspace exists
window.TemuPromptOptimization exists
no missing-state/result-read console errors
delete slot 6 -> count becomes 5
refresh -> count remains 5
Generate Prompt is enabled when existing required fields are satisfied
click Generate Prompt -> visible planning feedback or authenticated planning request occurs
```

If either interaction still fails, stop and open a new root-cause diagnosis; do not patch during release recovery.

- [ ] **Step 5: Update sanitized evidence**

After full acceptance, update the deployment ledger to the exact released SHA and finalize the error-catalog evidence with commands actually run. Exclude credentials, public IP, backup object/checksum, database content, signed URLs, and private identifiers.
