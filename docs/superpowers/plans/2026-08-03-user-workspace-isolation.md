# FRAME User Workspace Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every non-admin user a strictly private workspace so tasks, uploads, reference assets, generation jobs, versions, history, prompts, precision records, and private images cannot be read or mutated across accounts, while administrators retain global read-only business visibility and account-management powers.

**Architecture:** Add one centralized service-layer ownership policy. Root records (`tasks` and `referenceAssets`) carry immutable `ownerUserId`; task descendants inherit ownership through `taskId`. Every public read/write entry passes the authenticated actor into the service layer; administrators may read every owner but may write only their own workspace. An idempotent ownership migration quarantines legacy/unmatched records without deleting business data or images.

**Tech Stack:** Node.js 22, Express 5, PostgreSQL 16 through the existing storage repository, PostgreSQL-backed sessions, private OSS signed redirects, CommonJS verification scripts, browser JavaScript.

## Global Constraints

- Work only in the existing worktree `C:\Users\EDY\Desktop\project_demo-main\.worktrees\single-ecs-public-deployment` on branch `codex/single-ecs-public-deployment`; do not create another deployment worktree or architecture.
- Design source of truth: `docs/superpowers/specs/2026-08-03-user-workspace-isolation-design.md` at commit `bacb1ef`.
- Every production behavior change follows strict TDD: write a focused failing test, observe the expected RED, implement the smallest change, then observe GREEN.
- Ordinary authenticated users can read and write only their own workspace; existing role checks continue to limit which actions they may perform.
- Administrators can read every workspace and `legacy-unowned` data, but can mutate only administrator-owned business content. Account management and audit-log access remain administrator-only and writable.
- No task assignment, workspace sharing, reference-library sharing, ownership-transfer API, cross-user review, team workspace, or PostgreSQL RLS is added.
- Root ownership comes only from `req.currentUser.id`; ignore browser-supplied `createdBy`, `ownerUserId`, `actorId`, `reviewerId`, or equivalent identity fields for authorization.
- Ordinary cross-owner access returns `404 NOT_FOUND`; administrator cross-owner writes return `403 READ_ONLY_ADMIN_ACCESS`; inconsistent ownership is concealed from ordinary users.
- Existing data maps only when `createdBy` exactly equals an existing user ID. Missing/invalid owners and orphan records are quarantined as `legacy-unowned`; never guess by name or email.
- Ownership migration is dry-run by default; apply requires `--apply --checkpoint <absolute-path>`, an approved backup, and a maintenance window. It never deletes records, local images, OSS objects, IDs, or ObjectKeys.
- Do not operate real/business PostgreSQL, OSS, ECS, DNS, certificates, existing uploads/images, or real users without a separate explicit authorization.
- Python/rembg remains deferred and production requires `BACKGROUND_REMOVAL_ENABLED=false`.
- PostgreSQL remains the only runtime database; do not add SQLite, JSON runtime storage, RDS, Redis, Kubernetes, ACR, or another app instance.
- Deployment remains one Alibaba Cloud ECS with exactly `frame-app` and `frame-postgres` as long-running containers, private OSS bucket `heci-002`, `frame/` prefix, and domain `frame.heciai.net`.
- Do not modify or commit `a.md`, `baozhen.md`, or `prompt.md`.
- Task 15 live acceptance remains `NOT GRANTED / UNASSIGNED / NOT RUN / OPEN` until explicitly authorized; no local test may fabricate deployment evidence.

---

## File Structure and Boundaries

### New production files

- `server/services/workspaceAccessService.js`: the only ownership policy implementation; actor normalization, owner read/write decisions, task/reference lookup, owner summaries, and fail-closed errors.
- `server/scripts/migrateWorkspaceOwnership.js`: pure ownership planning plus dry-run/apply CLI and checkpoint writing.
- `server/middleware/rejectWorkspaceIdentityOverride.js`: rejects client-supplied ownership/actor fields on business mutations and records a sanitized security audit event.

### New verification files

- `server/scripts/workspaceIsolationTestHarness.js`: test-only in-memory repository and actor fixtures; no production cleanup methods.
- `server/scripts/verifyWorkspaceAccessPolicy.js`: policy truth table and fail-closed resolver tests.
- `server/scripts/verifyWorkspaceRoots.js`: owner stamping and root task/reference list tests.
- `server/scripts/verifyWorkspaceReads.js`: task descendants, history, verification, health, and signed-object read isolation.
- `server/scripts/verifyWorkspaceWrites.js`: uploads, generations, versions, revision batches, retries, deletion, and concurrent cross-owner mutation tests.
- `server/scripts/verifyWorkspaceSecondaryFlows.js`: prompt, precision, image-processing, and fidelity entry-point tests.
- `server/scripts/verifyWorkspaceIsolationUi.js`: administrator global-read/foreign-read-only and ordinary-user UI behavior.
- `server/scripts/verifyWorkspaceOwnershipMigration.js`: deterministic dry-run/apply/checkpoint/idempotency/quarantine tests using isolated fixtures only.
- `server/scripts/verifyWorkspaceIsolationHttp.js`: end-to-end A/B/admin HTTP permission matrix using isolated sessions and repository fixtures.

### Existing files changed by responsibility

- Root ownership: `server/services/taskService.js`, `server/services/referenceAssetService.js`, `server/services/storedImageService.js`, `server/routes/tasks.js`, `server/routes/referenceAssets.js`.
- Reads/private objects: `server/services/historyService.js`, `server/services/assetService.js`, `server/services/generationService.js`, `server/services/precisionWorkflowService.js`, `server/services/productFidelityService.js`, `server/services/precisionFidelityService.js`, `server/routes/history.js`, `server/routes/assets.js`, `server/routes/generationJobs.js`, `server/routes/precisionWorkflows.js`, `server/routes/verificationReports.js`, `server/routes/storedObjects.js`, `server/routes/health.js`.
- Core writes: `server/services/generationRunner.js`, `server/services/versionService.js`, `server/services/revisionBatchService.js`, `server/routes/versions.js`, `server/routes/revisionBatches.js`, plus the root/read files above where they expose writes.
- Secondary flows: `server/services/promptOptimizationService.js`, `server/services/promptSuiteGenerationService.js`, `server/services/imageProcessingService.js`, `server/routes/promptOptimizations.js`, `server/routes/imageProcessingJobs.js`, `server/routes/precisionWorkflows.js`, `server/routes/verificationReports.js`.
- UI: `app.js`, `generationLifecycle.js`, `promptOptimizationWorkspace.js`, `precisionWorkspace.js`.
- Operations/docs: `package.json`, `docs/operations/frame-production-runbook.md`, `docs/operations/frame-acceptance-checklist.md`.

---

### Task 1: Implement the centralized workspace access policy

**Files:**
- Create: `server/services/workspaceAccessService.js`
- Create: `server/scripts/workspaceIsolationTestHarness.js`
- Create: `server/scripts/verifyWorkspaceAccessPolicy.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: database snapshots shaped like the existing `readDatabase()` result and actors shaped `{ id: string, role: string }`.
- Produces: `normalizeActor(user)`, `canReadOwner(actor, ownerUserId)`, `canWriteOwner(actor, ownerUserId)`, `requireOwnerRead(actor, ownerUserId)`, `requireOwnerWrite(actor, ownerUserId)`, `ownershipInconsistent(actor, safeAdminMessage)`, `findTaskForAccess(db, taskId, actor, mode)`, `findReferenceForAccess(db, referenceId, actor, mode)`, `filterTasksForRead(tasks, actor)`, `filterReferencesForRead(referenceAssets, actor)`, and `ownerSummary(db, ownerUserId, actor)`.
- Error contract: ordinary unauthorized reads/writes throw `404 NOT_FOUND`; administrator foreign writes throw `403 READ_ONLY_ADMIN_ACCESS`; malformed actor IDs throw `401 UNAUTHORIZED`; a broken parent/owner relationship returns concealed `404` to ordinary users and `409 OWNERSHIP_INCONSISTENT` with a non-secret summary to administrators.

- [ ] **Step 1: Write the policy truth-table verifier**

Create `verifyWorkspaceAccessPolicy.js` with literal users and owners:

```js
const assert = require("assert/strict");
const policy = require("../services/workspaceAccessService");

const userA = { id: "user_a", role: "designer" };
const userB = { id: "user_b", role: "operator" };
const admin = { id: "user_admin", role: "admin" };

assert.equal(policy.canReadOwner(userA, "user_a"), true);
assert.equal(policy.canWriteOwner(userA, "user_a"), true);
assert.equal(policy.canReadOwner(userA, "user_b"), false);
assert.equal(policy.canWriteOwner(userA, "user_b"), false);
assert.equal(policy.canReadOwner(admin, "user_b"), true);
assert.equal(policy.canWriteOwner(admin, "user_b"), false);
assert.equal(policy.canWriteOwner(admin, "user_admin"), true);
assert.equal(policy.canReadOwner(admin, null), true);
assert.equal(policy.canReadOwner(userA, null), false);
assert.throws(() => policy.requireOwnerRead(userA, "user_b"), (error) => error.status === 404 && error.code === "NOT_FOUND");
assert.throws(() => policy.requireOwnerWrite(admin, "user_b"), (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS");
assert.throws(() => policy.ownershipInconsistent(userA, "Asset parent task is missing"), (error) => error.status === 404 && error.code === "NOT_FOUND");
assert.throws(() => policy.ownershipInconsistent(admin, "Asset parent task is missing"), (error) => error.status === 409 && error.code === "OWNERSHIP_INCONSISTENT" && error.message === "Asset parent task is missing");
```

Add task/reference resolver cases for owner, foreign user, administrator, missing record, and `legacy-unowned`.

- [ ] **Step 2: Run the verifier and confirm RED**

Run: `node server/scripts/verifyWorkspaceAccessPolicy.js`

Expected: FAIL with `Cannot find module '../services/workspaceAccessService'`.

- [ ] **Step 3: Implement the minimal centralized policy**

Create `workspaceAccessService.js` around this exact decision core:

```js
const { createHttpError } = require("../utils/errors");

function normalizeActor(user) {
  const id = typeof user?.id === "string" ? user.id.trim() : "";
  const role = typeof user?.role === "string" ? user.role.trim() : "";
  if (!id) throw createHttpError(401, "UNAUTHORIZED", "Login is required");
  return { id, role };
}

function canReadOwner(user, ownerUserId) {
  const actor = normalizeActor(user);
  return actor.role === "admin" || (typeof ownerUserId === "string" && ownerUserId === actor.id);
}

function canWriteOwner(user, ownerUserId) {
  const actor = normalizeActor(user);
  return typeof ownerUserId === "string" && ownerUserId === actor.id;
}

function requireOwnerRead(actor, ownerUserId) {
  if (!canReadOwner(actor, ownerUserId)) throw createHttpError(404, "NOT_FOUND", "Resource was not found");
}

function requireOwnerWrite(actor, ownerUserId) {
  if (canWriteOwner(actor, ownerUserId)) return;
  if (normalizeActor(actor).role === "admin" && canReadOwner(actor, ownerUserId)) {
    throw createHttpError(403, "READ_ONLY_ADMIN_ACCESS", "Administrator access to another workspace is read-only");
  }
  throw createHttpError(404, "NOT_FOUND", "Resource was not found");
}

function ownershipInconsistent(actor, safeAdminMessage) {
  if (normalizeActor(actor).role === "admin") {
    throw createHttpError(409, "OWNERSHIP_INCONSISTENT", safeAdminMessage);
  }
  throw createHttpError(404, "NOT_FOUND", "Resource was not found");
}

function findTaskForAccess(db, taskId, actor, mode) {
  const task = (db.tasks || []).find((item) => item.id === String(taskId || ""));
  if (!task) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  if (mode === "write") requireOwnerWrite(actor, task.ownerUserId);
  else requireOwnerRead(actor, task.ownerUserId);
  return task;
}

function findReferenceForAccess(db, referenceId, actor, mode) {
  const asset = (db.referenceAssets || []).find((item) => item.id === String(referenceId || ""));
  if (!asset) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
  if (mode === "write") requireOwnerWrite(actor, asset.ownerUserId);
  else requireOwnerRead(actor, asset.ownerUserId);
  return asset;
}

function filterTasksForRead(tasks, actor) {
  return (tasks || []).filter((task) => canReadOwner(actor, task.ownerUserId));
}

function filterReferencesForRead(referenceAssets, actor) {
  return (referenceAssets || []).filter((asset) => canReadOwner(actor, asset.ownerUserId));
}
```

Implement task/reference finders without mutating the database, and filter before limit/pagination consumers.

- [ ] **Step 4: Add the test-only in-memory harness**

Create `workspaceIsolationTestHarness.js` exporting `clone`, `actorFixtures`, `baseWorkspaceDatabase`, and `installStorageFixture(database)`. `installStorageFixture` replaces only repository reads/updates in `require.cache`, applies updaters to a cloned fixture, and returns a restore function. Do not add test-only methods to production services.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyWorkspaceAccessPolicy.js`

Expected: PASS and print `{ "ok": true, "cases": 20 }`.

- [ ] **Step 6: Register the focused command and commit**

Add:

```json
"verify:workspace-policy": "node server/scripts/verifyWorkspaceAccessPolicy.js"
```

Run: `npm.cmd run verify:workspace-policy && npm.cmd run encoding:check`

Commit:

```bash
git add package.json server/services/workspaceAccessService.js server/scripts/workspaceIsolationTestHarness.js server/scripts/verifyWorkspaceAccessPolicy.js
git commit -m "feat: add centralized workspace access policy"
```

---

### Task 2: Stamp immutable root ownership and isolate root collections

**Files:**
- Modify: `server/services/taskService.js`
- Modify: `server/services/referenceAssetService.js`
- Modify: `server/services/storedImageService.js`
- Modify: `server/routes/tasks.js`
- Modify: `server/routes/referenceAssets.js`
- Create: `server/scripts/verifyWorkspaceRoots.js`
- Modify: `package.json`

**Interfaces:**
- `createTask(input, actor) -> Task` sets `ownerUserId=actor.id` and `createdBy=actor.id` regardless of client identity fields.
- `listTasks(filters, actor) -> Task[]` filters ownership before `limit` and attaches `owner` only for administrator responses.
- `getTaskDetail(id, actor) -> { task, assets, jobs, versions, promptSuite }` uses read access.
- `createReferenceAsset(input, { actor, ...storageOptions }) -> ReferenceAsset` stamps immutable ownership.
- `listReferenceAssets(filters, actor) -> ReferenceAsset[]` filters before limit.
- `deleteReferenceAsset(id, actor, options) -> ReferenceAsset` requires write access.
- `persistReferenceUpload({ file, actor })` passes the authenticated actor, not a request body identity.

- [ ] **Step 1: Write failing root ownership tests**

Create fixtures with `task_a`, `task_b`, `reference_a`, and `reference_b`. Assert:

```js
const created = await taskService.createTask({ title: "Owned A", createdBy: "user_b", ownerUserId: "user_b" }, userA);
assert.equal(created.ownerUserId, "user_a");
assert.equal(created.createdBy, "user_a");
assert.deepEqual((await taskService.listTasks({}, userA)).map((item) => item.id), ["task_a"]);
assert.deepEqual((await taskService.listTasks({}, userB)).map((item) => item.id), ["task_b"]);
assert.deepEqual((await taskService.listTasks({}, admin)).map((item) => item.id).sort(), ["task_a", "task_b", "task_legacy"]);
assert.equal((await referenceAssetService.listReferenceAssets({}, userA))[0].id, "reference_a");
await assert.rejects(referenceAssetService.deleteReferenceAsset("reference_b", userA), (error) => error.status === 404);
await assert.rejects(referenceAssetService.deleteReferenceAsset("reference_b", admin), (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS");
```

Add a `limit: 1` case proving filtering happens before limit: a newer foreign item must not hide the user's older owned item.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceRoots.js`

Expected: FAIL because task/reference services neither accept actor objects nor stamp/filter `ownerUserId`.

- [ ] **Step 3: Change root service signatures and stamp server identity**

Use:

```js
async function createTask(input, actorInput) {
  const actor = normalizeActor(actorInput);
  const normalizedInput = normalizeTaskInput({ ...input, createdBy: actor.id });
  const task = { id: createId("task"), ...normalizedInput, ownerUserId: actor.id, status: "draft", createdAt: now, updatedAt: now };
}
```

Filter task/reference arrays with policy helpers before sorting and slicing. Administrator owner summaries contain only `{ id, name, email }`; ordinary responses do not join another user record.

- [ ] **Step 4: Pass actors from routes and remove browser identity fallbacks**

Change route calls to this form:

```js
const task = await taskService.createTask(req.body, req.currentUser);
const tasks = await taskService.listTasks(req.query, req.currentUser);
const detail = await taskService.getTaskDetail(req.params.id, req.currentUser);
```

Reference upload/delete/list passes `req.currentUser`. Remove `req.body?.createdBy` fallback from these routes.

- [ ] **Step 5: Verify GREEN and adjacent regressions**

Run:

```text
npm.cmd run verify:workspace-roots
npm.cmd run verify:reference-library
npm.cmd run verify:stored-image-upload
npm.cmd run verify:http
```

Expected: all PASS; `verifyWorkspaceRoots.js` prints `{ "ok": true, "cases": 16 }`.

- [ ] **Step 6: Register and commit**

Add `"verify:workspace-roots": "node server/scripts/verifyWorkspaceRoots.js"`.

```bash
git add package.json server/services/taskService.js server/services/referenceAssetService.js server/services/storedImageService.js server/routes/tasks.js server/routes/referenceAssets.js server/scripts/verifyWorkspaceRoots.js
git commit -m "feat: isolate workspace root records"
```

---

### Task 3: Enforce workspace isolation on every read and private image

**Files:**
- Modify: `server/services/historyService.js`
- Modify: `server/services/assetService.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/services/productFidelityService.js`
- Modify: `server/services/precisionFidelityService.js`
- Modify: `server/services/storedImageService.js`
- Modify: `server/routes/history.js`
- Modify: `server/routes/assets.js`
- Modify: `server/routes/generationJobs.js`
- Modify: `server/routes/precisionWorkflows.js`
- Modify: `server/routes/verificationReports.js`
- Modify: `server/routes/storedObjects.js`
- Modify: `server/routes/health.js`
- Create: `server/scripts/verifyWorkspaceReads.js`
- Modify: `server/scripts/verifyPrivateObjectHttp.js`
- Modify: `server/scripts/verifyProductionSecurity.js`
- Modify: `package.json`

**Interfaces:**
- `listHistory(filters, actor)` filters by task ownership before mapping/sorting/limit.
- `listAssetsForTask(taskId, actor)`, `getGenerationJob(id, actor)`, `getPrecisionWorkspace(taskId, actor)`, `getVerificationReport(versionId, actor)`, and `getPrecisionVerificationReport(versionId, actor)` require readable task ownership.
- `resolveStoredRecord({ kind, id, actor })` authorizes before returning `{ bucket, objectKey }`.
- Health response keeps `status`, `version`, auth/provider readiness, and storage driver type, but removes global user/task/asset/job/version counts.

- [ ] **Step 1: Write failing read/IDOR tests**

Use A/B/admin fixtures and assert literal paths/resources:

```js
assert.deepEqual((await historyService.listHistory({}, userA)).map((item) => item.taskId), ["task_a"]);
await assert.rejects(assetService.listAssetsForTask("task_b", userA), (error) => error.status === 404);
await assert.rejects(generationService.getGenerationJob("job_b", userA), (error) => error.status === 404);
await assert.rejects(precisionWorkflowService.getPrecisionWorkspace("task_b", userA), (error) => error.status === 404);
assert.equal((await generationService.getGenerationJob("job_b", admin)).job.id, "job_b");
```

Add stored-object cases: A asset, B asset, A reference, B reference, `legacy-unowned`, administrator read, unknown ID, and signer-not-called on rejection.

Add a health assertion that serialized output contains no `users`, `tasks`, `assets`, `generationJobs`, or `generatedVersions` count keys.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceReads.js`

Expected: FAIL because reads are globally scoped and stored-object resolution does not consume an actor.

- [ ] **Step 3: Add actor-aware read service boundaries**

At the top of each public read, resolve the parent task and call `findTaskForAccess(db, taskId, actor, "read")`. If a child exists but its task/owner relationship is missing or contradictory, call `ownershipInconsistent(actor, safeSummary)` before returning any child fields. For history, derive a readable task-ID set first:

```js
const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
return db.generatedVersions
  .filter((version) => readableTaskIds.has(version.taskId))
  .filter((version) => version.status !== "deleted" && version.isSaved !== false)
  .map((version) => buildHistoryItem(version, db));
```

Filter before `limit`.

- [ ] **Step 4: Authorize signed-object redirects**

Pass the current user into resolution:

```js
record = await resolveStoredRecord({ kind, id: req.params.id, actor: req.currentUser });
```

The signer must not run if access fails. Preserve `Cache-Control: private, no-store`, 302 behavior, and 300-second expiry for authorized requests.

- [ ] **Step 5: Remove global health counters**

Return:

```js
sendSuccess(res, {
  status: "ok",
  version: String(process.env.APP_VERSION || "development"),
  authRequired: isAuthRequired(),
  providers: {
    promptAgent: getPromptAgentReadiness(),
    promptModelRoles: Object.fromEntries(
      Object.keys(ROLE_SPECS).map((role) => [role, getPromptRoleReadiness(role).status])
    )
  },
  storage: { type: getStorageDriverName() }
});
```

Do not expose collection sizes.

- [ ] **Step 6: Pass actors from every read route**

Update the exact GET paths:

```text
GET /api/tasks
GET /api/tasks/:id
GET /api/tasks/:taskId/assets
GET /api/history
GET /api/generation-jobs/:id
GET /api/tasks/:taskId/precision-workspace
GET /api/versions/:id/verification-report
GET /api/stored-objects/assets/:id
GET /api/stored-objects/reference-assets/:id
```

- [ ] **Step 7: Verify GREEN and regressions**

Run:

```text
npm.cmd run verify:workspace-reads
npm.cmd run verify:private-object-http
npm.cmd run verify:production-security
npm.cmd run verify:precision-http
npm.cmd run verify:http
```

Expected: all PASS; workspace reads print `{ "ok": true, "cases": 31 }`.

- [ ] **Step 8: Register and commit**

Add `"verify:workspace-reads": "node server/scripts/verifyWorkspaceReads.js"`.

```bash
git add package.json server/services/historyService.js server/services/assetService.js server/services/generationService.js server/services/precisionWorkflowService.js server/services/productFidelityService.js server/services/precisionFidelityService.js server/services/storedImageService.js server/routes/history.js server/routes/assets.js server/routes/generationJobs.js server/routes/precisionWorkflows.js server/routes/verificationReports.js server/routes/storedObjects.js server/routes/health.js server/scripts/verifyWorkspaceReads.js server/scripts/verifyPrivateObjectHttp.js server/scripts/verifyProductionSecurity.js
git commit -m "feat: isolate workspace read paths"
```

---

### Task 4: Enforce ownership on core mutations and retries

**Files:**
- Modify: `server/services/assetService.js`
- Modify: `server/services/storedImageService.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/services/versionService.js`
- Modify: `server/services/revisionBatchService.js`
- Modify: `server/services/productFidelityService.js`
- Modify: `server/routes/assets.js`
- Modify: `server/routes/generationJobs.js`
- Modify: `server/routes/versions.js`
- Modify: `server/routes/revisionBatches.js`
- Modify: `server/routes/verificationReports.js`
- Create: `server/scripts/verifyWorkspaceWrites.js`
- Modify: `package.json`

**Interfaces:**
- Public writes accept full actor objects: `createAsset(taskId, input, { actor, ...options })`, `createAssetsFromReferenceLibrary(taskId, input, actor)`, `createGenerationJob(taskId, input, actor)`, `retryGenerationSlot(jobId, slotId, actor)`, version selection/revision/review/delete functions with actor, `createRevisionBatch(input, actor)`, `manualApproveVerification(versionId, reason, actor)`, and `retryPromptVerification(versionId, actor)`.
- Internal runner lifecycle functions (`updateSlot`, `completeSlot`, recovery) remain internal and derive task ownership from the persisted job; they never accept a client owner override.

- [ ] **Step 1: Write failing core mutation tests**

For each operation, snapshot the fixture before rejection and assert exact equality afterward:

```js
const before = clone(database.current);
await assert.rejects(
  generationService.createGenerationJob("task_b", {
    requestedCount: 1,
    imageType: "main",
    inputAssetIds: ["asset_b"],
    prompt: { userPrompt: "owner isolation test" },
    modelConfig: { provider: "mock" },
    createdBy: "user_b"
  }, userA),
  (error) => error.status === 404
);
assert.deepEqual(database.current, before);

await assert.rejects(
  generationRunner.retryGenerationSlot("job_b", "slot_b", admin),
  (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS"
);
```

Cover task uploads, reference-to-task copies, generation create/retry, selection, revision, review, delete, revision batch, manual fidelity approval, and fidelity retry. Assert client `createdBy`, `actorId`, `reviewerId`, and `deletedBy` cannot impersonate B.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceWrites.js`

Expected: FAIL on the first cross-owner mutation because services accept IDs without actor authorization.

- [ ] **Step 3: Put authorization before side effects**

Every public write must read its target, resolve the task, and call write access before:

- allocating an ID;
- uploading/deleting an object;
- invoking a provider;
- enqueueing a runner;
- changing the database;
- appending an audit event.

Use the actor ID for audit only after authorization:

```js
const actor = normalizeActor(actorInput);
const task = findTaskForAccess(db, taskId, actor, "write");
const normalized = normalizeInput(task, { ...input, createdBy: actor.id });
```

- [ ] **Step 4: Separate public retries from internal runner mechanics**

Change `retryGenerationSlot(jobId, slotId, actor)` to authorize the job's task before resetting/enqueueing. Do not add actor checks to recovery calls that are reachable only from server startup; instead assert persisted job/task relationship before internal writes.

- [ ] **Step 5: Pass full actors from routes**

Remove all request-body identity fallbacks from core mutation routes. Pass `req.currentUser`; only audit fields inside services use `.id`.

- [ ] **Step 6: Add simultaneous A/B mutation regression**

Run A and B task generation creation with `Promise.all`, then assert each job's `taskId` and `createdBy`, unique ObjectKey lineage, and unchanged opposite task. Add a rejected cross-delete concurrent with an allowed owner mutation and prove no cross-record loss.

- [ ] **Step 7: Verify GREEN and adjacent suites**

Run:

```text
npm.cmd run verify:workspace-writes
npm.cmd run verify:stored-image-upload
npm.cmd run verify:generated-object-persistence
npm.cmd run verify:async-generation
npm.cmd run verify:revision-batches
npm.cmd run verify:fidelity-provider
```

Expected: all PASS; workspace writes print `{ "ok": true, "cases": 38 }`.

- [ ] **Step 8: Register and commit**

Add `"verify:workspace-writes": "node server/scripts/verifyWorkspaceWrites.js"`.

```bash
git add package.json server/services/assetService.js server/services/storedImageService.js server/services/generationService.js server/services/generationRunner.js server/services/versionService.js server/services/revisionBatchService.js server/services/productFidelityService.js server/routes/assets.js server/routes/generationJobs.js server/routes/versions.js server/routes/revisionBatches.js server/routes/verificationReports.js server/scripts/verifyWorkspaceWrites.js
git commit -m "feat: isolate core workspace mutations"
```

---

### Task 5: Enforce ownership in prompt, precision, and image-processing workflows

**Files:**
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/promptSuiteGenerationService.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/services/imageProcessingService.js`
- Modify: `server/services/precisionFidelityService.js`
- Modify: `server/routes/promptOptimizations.js`
- Modify: `server/routes/precisionWorkflows.js`
- Modify: `server/routes/imageProcessingJobs.js`
- Modify: `server/routes/verificationReports.js`
- Create: `server/scripts/verifyWorkspaceSecondaryFlows.js`
- Modify: `package.json`

**Interfaces:**
- Every public prompt/precision/image-processing function receives an actor object; it resolves task ownership before reading assets, calling agents/providers, writing plans/items/jobs, or confirming results.
- `generateSinglePromptDraft(rawInput)` remains unchanged because it does not read or persist workspace records; its existing role gate remains.
- Background image-processing recovery keeps internal persisted-job behavior but cannot be triggered through an unauthorized public route.

- [ ] **Step 1: Write failing secondary-flow tests**

Cover these exact operations for user A against B-owned IDs and admin against B-owned writes:

```text
POST /api/prompt-optimizations
POST /api/prompt-optimizations/:id/generate
POST /api/prompt-optimizations/:id/analyze
PATCH /api/prompt-optimizations/:id/review
GET /api/prompt-optimizations/:id
PATCH /api/prompt-optimization-items/:id/prompt
POST /api/prompt-optimizations/:id/confirm
POST /api/prompt-optimizations/:id/generate-suite
POST /api/prompt-optimization-items/:id/generation-jobs
POST /api/prompt-optimization-items/:id/regenerate
POST /api/tasks/:taskId/precision-items
PATCH /api/precision-items/:itemId
POST /api/precision-items/:itemId/source-versions
POST /api/precision-items/:itemId/manual-versions
POST /api/precision-items/:itemId/exact-edits
POST /api/precision-items/:itemId/performance-feedback
POST /api/assets/:assetId/standardize
GET /api/image-processing-jobs/:jobId
POST /api/image-processing-jobs/:jobId/confirm
```

Assert rejected requests never call injected prompt agents, generation enqueue, object storage, or image-processing enqueue.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceSecondaryFlows.js`

Expected: FAIL because plan/item/job lookup uses global IDs without owner checks.

- [ ] **Step 3: Thread actor objects through public services**

For ID-based prompt items/plans and precision items, resolve their `taskId` then call `findTaskForAccess` before state/status validation. This ordering conceals foreign IDs as 404 rather than leaking status conflicts.

For image-processing jobs, resolve source asset -> task/reference owner and require access before create/get/confirm. Availability remains authenticated but contains no workspace data.

Use the same full actor signature at the task boundary:

```js
async function getPromptOptimization(planId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  findTaskForAccess(db, plan.taskId, actor, "read");
  return { plan, items: db.promptOptimizationItems.filter((item) => item.planId === planId) };
}

async function updatePrecisionItem(itemId, patch, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const item = db.precisionItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
  findTaskForAccess(db, item.taskId, actor, "write");
  return persistPrecisionPatch(item, patch, actor.id);
}
```

`persistPrecisionPatch` is a private helper in `precisionWorkflowService.js` that contains the existing status validation and `updateDatabase` logic moved from `updatePrecisionItem`; it is not exported.

- [ ] **Step 4: Remove body identity fallbacks from routes**

Replace `actor(req)` and string IDs with `req.currentUser`. Inside services use `normalizeActor(actor).id` for `createdBy`, `reviewedBy`, `confirmedBy`, and audit fields.

- [ ] **Step 5: Verify GREEN and workflow regressions**

Run:

```text
npm.cmd run verify:workspace-secondary
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-suite-generation
npm.cmd run verify:precision-domain
npm.cmd run verify:precision-http
npm.cmd run verify:image-processing-state
npm.cmd run verify:image-processing-http
```

Expected: all PASS; workspace secondary flows print `{ "ok": true, "cases": 42 }`.

- [ ] **Step 6: Register and commit**

Add `"verify:workspace-secondary": "node server/scripts/verifyWorkspaceSecondaryFlows.js"`.

```bash
git add package.json server/services/promptOptimizationService.js server/services/promptSuiteGenerationService.js server/services/precisionWorkflowService.js server/services/imageProcessingService.js server/services/precisionFidelityService.js server/routes/promptOptimizations.js server/routes/precisionWorkflows.js server/routes/imageProcessingJobs.js server/routes/verificationReports.js server/scripts/verifyWorkspaceSecondaryFlows.js
git commit -m "feat: isolate secondary workspace workflows"
```

---

### Task 6: Present administrator foreign workspaces as read-only in the browser

**Files:**
- Modify: `app.js`
- Modify: `generationLifecycle.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `precisionWorkspace.js`
- Create: `server/scripts/verifyWorkspaceIsolationUi.js`
- Modify: `package.json`

**Interfaces:**
- `window.FrameWorkspaceAccess.canMutate(ownerUserId) -> boolean` returns true only when `currentUser.id === ownerUserId`.
- `window.FrameWorkspaceAccess.isForeignAdmin(ownerUserId) -> boolean` returns true only for admin viewing another non-null owner.
- Task/reference/history administrator views consume server-provided `owner: { id, name, email }` and `ownerUserId`.
- Feature workspaces receive `{ readOnly: boolean }` and must not render or execute write controls when true.

- [ ] **Step 1: Write failing UI behavior tests**

Create DOM fixtures for ordinary A, ordinary B records, administrator-owned records, administrator foreign records, and `legacy-unowned`. Assert:

```js
const {
  FrameWorkspaceAccess,
  renderedForeignCard,
  renderedForeignReference
} = loadWorkspaceUiFixture({
  currentUser: { id: "user_admin", role: "admin" },
  task: { id: "task_b", ownerUserId: "user_b", owner: { id: "user_b", name: "B User", email: "b@example.com" } },
  reference: { id: "reference_b", ownerUserId: "user_b", owner: { id: "user_b", name: "B User", email: "b@example.com" } }
});
assert.equal(FrameWorkspaceAccess.canMutate("user_admin"), true);
assert.equal(FrameWorkspaceAccess.canMutate("user_b"), false);
assert.equal(FrameWorkspaceAccess.isForeignAdmin("user_b"), true);
assert.match(renderedForeignCard.textContent, /B User/);
assert.equal(renderedForeignCard.querySelector("[data-delete-history]"), null);
assert.equal(renderedForeignReference.querySelector(".reference-library-delete"), null);
```

Implement `loadWorkspaceUiFixture` inside `verifyWorkspaceIsolationUi.js` using the repository's existing VM/DOM-stub pattern. It loads the real browser scripts, injects the stated user/task/reference payloads, invokes their real render functions, and returns the rendered nodes and exported helper.

Assert generation retry/delete, Prompt save/generate/retry, precision edit/upload/feedback, and manual fidelity controls are absent or disabled for foreign admin views.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceIsolationUi.js`

Expected: FAIL because no central frontend workspace-access helper exists and foreign controls render.

- [ ] **Step 3: Implement one frontend access helper**

Expose:

```js
const FrameWorkspaceAccess = {
  canMutate(ownerUserId) {
    return Boolean(currentUser?.id && ownerUserId && currentUser.id === ownerUserId);
  },
  isForeignAdmin(ownerUserId) {
    return currentUser?.role === "admin" && ownerUserId !== currentUser.id;
  }
};
window.FrameWorkspaceAccess = FrameWorkspaceAccess;
```

Do not use this helper as a security boundary; API rejection remains authoritative.

- [ ] **Step 4: Render owner/read-only state and suppress write controls**

Task rows, history cards, and reference cards show owner name/email only to administrators. For foreign workspaces, add a `只读` badge and do not attach mutation listeners. Pass `readOnly` into generation, Prompt, and precision modules so they omit all write actions listed in Step 1.

- [ ] **Step 5: Verify GREEN and UI regressions**

Run:

```text
npm.cmd run verify:workspace-ui
npm.cmd run verify:ui-v2
npm.cmd run verify:generation-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:precision-ui
npm.cmd run verify:reference-library
```

Expected: all PASS; workspace UI prints `{ "ok": true, "cases": 27 }`.

- [ ] **Step 6: Register and commit**

Add `"verify:workspace-ui": "node server/scripts/verifyWorkspaceIsolationUi.js"`.

```bash
git add package.json app.js generationLifecycle.js promptOptimizationWorkspace.js precisionWorkspace.js server/scripts/verifyWorkspaceIsolationUi.js
git commit -m "feat: show foreign admin workspaces read only"
```

---

### Task 7: Add the safe legacy ownership migration and runbook

**Files:**
- Create: `server/scripts/migrateWorkspaceOwnership.js`
- Create: `server/scripts/verifyWorkspaceOwnershipMigration.js`
- Modify: `docs/operations/frame-production-runbook.md`
- Modify: `package.json`

**Interfaces:**
- `planWorkspaceOwnership(database) -> { nextDatabase, entries, summary }` is pure and deterministic.
- Entry shape: `{ collection, id, createdBy, previousOwnerUserId, nextOwnerUserId, ownershipState, status, reason }`.
- CLI default/no args and `--dry-run` perform no database or checkpoint writes.
- CLI `--apply --checkpoint <absolute-path>` writes checkpoint entries before database mutation, fsyncs the checkpoint, then applies one idempotent repository update in a maintenance window.

- [ ] **Step 1: Write failing migration-planner tests**

Use fixture users `user_a`, `user_b`, and `user_admin`; tasks with valid, missing, email-like, unknown, pre-owned, and conflicting owners; references with the same cases; and orphan task descendants. Assert:

```js
assert.equal(plannedTaskA.ownerUserId, "user_a");
assert.equal(plannedEmailTask.ownerUserId, null);
assert.equal(plannedEmailTask.ownershipState, "legacy-unowned");
assert.equal(plannedPreowned.ownerUserId, "user_b");
assert.equal(summary.matched, 2);
assert.equal(summary.quarantined, 4);
assert.equal(summary.orphans, 3);
assert.deepEqual(planWorkspaceOwnership(result.nextDatabase).nextDatabase, result.nextDatabase);
```

Assert the input object is unchanged and no record/image/ObjectKey/ID is removed.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceOwnershipMigration.js`

Expected: FAIL with `Cannot find module './migrateWorkspaceOwnership'`.

- [ ] **Step 3: Implement the pure planner**

Match only exact user IDs:

```js
function targetOwner(record, userIds) {
  if (typeof record.ownerUserId === "string" && userIds.has(record.ownerUserId)) {
    return { ownerUserId: record.ownerUserId, ownershipState: "owned", status: "unchanged" };
  }
  if (typeof record.createdBy === "string" && userIds.has(record.createdBy)) {
    return { ownerUserId: record.createdBy, ownershipState: "owned", status: "matched" };
  }
  return { ownerUserId: null, ownershipState: "legacy-unowned", status: "quarantined" };
}
```

Do not match emails/names. Descendants retain taskId and are reported as inherited or orphaned; do not duplicate owner fields onto valid task children.

- [ ] **Step 4: Implement CLI parsing and checkpoint safety**

Reject unknown flags, relative checkpoints, linked checkpoint parents, duplicate checkpoint paths, and apply without checkpoint. Dry-run prints summary/entries without `updateDatabase` or filesystem writes. Apply writes JSON Lines, fsyncs, calls one `updateDatabase`, rereads and verifies exact planned owner state, then appends committed statuses.

Use an exact parser result:

```js
const path = require("path");

function parseArguments(argv) {
  const args = [...argv];
  const apply = args.includes("--apply");
  const dryRun = !apply || args.includes("--dry-run");
  if (apply && dryRun) throw new Error("Choose dry-run or apply, not both");
  const checkpointIndex = args.indexOf("--checkpoint");
  const checkpoint = checkpointIndex >= 0 ? args[checkpointIndex + 1] : "";
  const known = new Set(["--apply", "--dry-run", "--checkpoint", checkpoint]);
  const unknown = args.filter((value) => value && !known.has(value));
  if (unknown.length) throw new Error(`Unknown arguments: ${unknown.join(", ")}`);
  if (apply && (!checkpoint || !path.isAbsolute(checkpoint))) {
    throw new Error("Apply requires an absolute --checkpoint path");
  }
  return { mode: apply ? "apply" : "dry-run", checkpoint };
}
```

Before apply, create the checkpoint with exclusive-open semantics, write every planned entry, call file-handle `sync()`, and only then call `updateDatabase`.

- [ ] **Step 5: Add dry-run/apply/checkpoint/idempotency tests**

Use temporary directories and an injected in-memory repository. Assert no-arg/dry-run zero writes, apply one write, checkpoint recovery, rerun zero owner changes, mixed post-commit state fail-closed, and preservation of every URL/ObjectKey/ID. Do not connect to PostgreSQL.

- [ ] **Step 6: Document the authorized production sequence**

Add this fixed order to the runbook:

```text
approved backup -> stop app, keep postgres healthy -> exact-SHA one-off dry-run
-> reconcile matched/quarantined/orphan counts -> approved apply with /var/backups/frame/migrations checkpoint
-> integrity query -> A/B/admin access probes -> restart same SHA
```

State that real dry-run/apply requires separate authorization and no migration deletes images.

- [ ] **Step 7: Verify GREEN**

Run:

```text
npm.cmd run verify:workspace-migration
npm.cmd run verify:operations-artifacts
npm.cmd run encoding:check
```

Expected: all PASS; workspace migration prints `{ "ok": true, "cases": 24 }`.

- [ ] **Step 8: Register and commit**

Add:

```json
"db:migrate:workspace-ownership": "node server/scripts/migrateWorkspaceOwnership.js",
"verify:workspace-migration": "node server/scripts/verifyWorkspaceOwnershipMigration.js"
```

```bash
git add package.json server/scripts/migrateWorkspaceOwnership.js server/scripts/verifyWorkspaceOwnershipMigration.js docs/operations/frame-production-runbook.md
git commit -m "feat: add safe workspace ownership migration"
```

---

### Task 8: Add the end-to-end isolation gate and production acceptance contract

**Files:**
- Create: `server/scripts/verifyWorkspaceIsolationHttp.js`
- Create: `server/middleware/rejectWorkspaceIdentityOverride.js`
- Modify: `server/index.js`
- Modify: `package.json`
- Modify: `docs/operations/frame-acceptance-checklist.md`
- Modify: `server/scripts/verifyProductionArtifacts.js`

**Interfaces:**
- `verify:workspace-isolation` aggregates policy, roots, reads, writes, secondary, UI, migration, and HTTP matrix scripts without live/provider/cloud operations.
- `verify:production` includes `verify:workspace-isolation` before artifact/operations checks.
- Acceptance checklist records one immutable candidate SHA and A/B/admin workspace evidence; it remains `NOT RUN` until authorized.

- [ ] **Step 1: Write the failing authenticated HTTP matrix**

Build an isolated Express harness with real auth middleware, session cookies, actual production routers/services, and the in-memory repository fixture. Log in as A, B, and admin. Test these path/method classes:

```js
const matrix = [
  ["GET", "/api/tasks"],
  ["GET", "/api/tasks/task_b"],
  ["GET", "/api/tasks/task_b/assets"],
  ["GET", "/api/history"],
  ["GET", "/api/reference-assets"],
  ["GET", "/api/generation-jobs/job_b"],
  ["GET", "/api/versions/version_b/verification-report"],
  ["GET", "/api/tasks/task_b/precision-workspace"],
  ["GET", "/api/stored-objects/assets/asset_b"],
  ["POST", "/api/tasks/task_b/generation-jobs"],
  ["POST", "/api/generation-jobs/job_b/slots/slot_b/retry"],
  ["PATCH", "/api/versions/version_b/selection"],
  ["DELETE", "/api/versions/version_b"]
];
```

Assert A receives no B data and 404 on B IDs; B receives no A data; admin GET succeeds for both; admin foreign writes return 403; owner writes succeed. Capture database/object-storage/enqueue call counts and prove rejects have zero side effects.

Also assert administrator account management remains writable, audit logs remain readable, and disabled-user data is preserved:

```js
assert.equal((await adminRequest("POST", "/api/auth/users", newUserPayload)).status, 201);
assert.equal((await adminRequest("PATCH", "/api/auth/users/user_b/status", { status: "disabled" })).status, 200);
assert.equal((await adminRequest("GET", "/api/tasks/task_b")).status, 200);
assert.equal((await userBRequest("GET", "/api/tasks/task_b")).status, 401);
assert.equal(database.current.tasks.find((task) => task.id === "task_b").ownerUserId, "user_b");
assert.equal((await adminRequest("GET", "/api/audit-logs")).status, 200);
```

Use a fresh B login after disable for the 401 assertion; destroying an already-issued session is part of the existing status-change behavior.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyWorkspaceIsolationHttp.js`

Expected: FAIL on at least one globally visible or writable endpoint before aggregate integration.

- [ ] **Step 3: Reject client identity overrides and record a sanitized audit**

Implement middleware mounted after `/api/auth`, authentication, and `attachCurrentUser`, but before business routers:

```js
const FORBIDDEN_FIELDS = new Set(["ownerUserId", "createdBy", "actorId", "reviewerId", "deletedBy"]);

async function rejectWorkspaceIdentityOverride(req, _res, next) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const fields = Object.keys(req.body || {}).filter((key) => FORBIDDEN_FIELDS.has(key));
  if (!fields.length) return next();
  await updateDatabase((db) => appendAuditLog(db, {
    actorId: req.currentUser.id,
    action: "workspace.identity_override_rejected",
    entityType: "request",
    entityId: req.path,
    metadata: { fields: fields.sort(), method: req.method },
    createdAt: new Date().toISOString()
  }));
  return next(createHttpError(400, "WORKSPACE_IDENTITY_OVERRIDE_FORBIDDEN", "Workspace identity is assigned by the server"));
}
```

Do not include submitted values in the audit. Add HTTP cases proving the write is rejected, the database business collections are unchanged, and the audit contains only field names/method/path.

- [ ] **Step 4: Add the focused aggregate**

Register:

```json
"verify:workspace-http": "node server/scripts/verifyWorkspaceIsolationHttp.js",
"verify:workspace-isolation": "npm run verify:workspace-policy && npm run verify:workspace-roots && npm run verify:workspace-reads && npm run verify:workspace-writes && npm run verify:workspace-secondary && npm run verify:workspace-ui && npm run verify:workspace-migration && npm run verify:workspace-http"
```

Mount `rejectWorkspaceIdentityOverride` in `server/index.js`. Add `npm run verify:workspace-isolation` to both `verify` and `verify:production`. Preserve the recursive package-script safety check that forbids SQLite/live-provider/cloud commands in production verification.

- [ ] **Step 5: Add static acceptance-contract assertions**

Extend `verifyProductionArtifacts.js` to require checklist rows for:

```text
WS-01 A cannot list/read B tasks, history, assets, references, jobs, versions, or private images
WS-02 B cannot list/read A workspace data
WS-03 A/B cross-owner writes, retries, deletes, and guessed IDs fail with no side effects
WS-04 admin reads A/B and legacy-unowned but all foreign business writes fail READ_ONLY_ADMIN_ACCESS
WS-05 ownership migration counts and checkpoint reconcile to the exact candidate SHA
WS-06 simultaneous A/B generation produces distinct task/job/slot/version ObjectKeys with no cross-overwrite
```

Rows initially remain `NOT RUN`, evidence `UNASSIGNED`, and cannot close without the same candidate SHA as FG-01.

- [ ] **Step 6: Verify GREEN with only safe local commands**

Run:

```text
npm.cmd run verify:workspace-isolation
npm.cmd run verify:production-artifacts
npm.cmd run verify:operations-artifacts
npm.cmd run verify:production-security
npm.cmd run encoding:check
```

Run Node syntax for every changed `.js` file, Git Bash `bash -n` for changed shell scripts, `git diff --check`, protected-file comparison, and `git status --short`.

Expected: all safe commands PASS. Do not run real PostgreSQL, Docker build/deployment, cloud/OSS, DNS, certificate, migration apply, or pilot acceptance without authorization.

- [ ] **Step 7: Commit the local acceptance gate**

```bash
git add package.json server/index.js server/middleware/rejectWorkspaceIdentityOverride.js server/scripts/verifyWorkspaceIsolationHttp.js server/scripts/verifyProductionArtifacts.js docs/operations/frame-acceptance-checklist.md
git commit -m "test: gate production on workspace isolation"
```

---

## Final Review and Release Gate

After Task 8:

1. Run the subagent-driven task review for every task and resolve Critical/Important findings before the next task.
2. Generate one whole-branch review package from `bacb1ef` to final HEAD and use the most capable available independent reviewer.
3. If the final review finds issues, use exactly one complete final fix wave and one scoped re-review.
4. Re-run only the safe local verification commands from Task 8 and record exact counts/output in the SDD ledger.
5. Keep Task 15 live rows `NOT RUN`. A new immutable candidate SHA, disposable/authorized PostgreSQL verification, exact-SHA Docker build/inspection, target ECS A/B/admin probes, OSS/private-image checks, backup/restore, and 2-3 day pilot require explicit authorization.
6. Do not merge, push, create a PR, or delete the worktree without the user's integration choice after the live gate is complete.
