# Foreign Suite Task Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an administrator safely copy a readable suite task owned by another user into an independently editable task, while making the original task's read-only state explicit and complete.

**Architecture:** Add one focused service that validates access and source freshness, copies task-owned source objects to new task-scoped keys, and atomically persists only the new task/assets/audit record with compensating object cleanup. Expose it through an admin-only endpoint, then add a read-only banner and copy action to the existing prompt-optimization workspace; after success, hand the returned task to the existing generation workspace coordinator.

**Tech Stack:** Node.js 22 CommonJS, Express 5, existing JSON/PostgreSQL storage repository abstraction, existing local/OSS object-storage abstraction, browser JavaScript, HTML/CSS, repository verifier scripts using Node `assert`.

## Global Constraints

- Preserve the current cross-user write boundary: administrators may read foreign tasks but may not mutate them.
- Copy only `workflowType === "suite"` tasks owned by another user; the copy owner and creator are the current administrator.
- Preserve task facts, visual style, slot definitions, and source assets; do not copy prompt plans/items, generation jobs/results, versions, fidelity reports, reviews, adoption state, or historical execution state.
- Every copied task and copied asset receives a new ID, and every managed source object uses a new `frame/tasks/<new-task-id>/sources/...` key.
- Never modify or delete the source task, source asset rows, or source objects.
- If object read/write or database persistence fails, delete only objects created for this copy attempt and persist no partial task.
- `(actorId, sourceTaskId, copyRequestId)` is idempotent and returns the same copied task for repeated requests.
- Copying must not call Prompt Agent, APIMart, image generation, or any other paid provider.
- Production GitLab push, root operations snapshot, private OSS PostgreSQL backup, and ECS release require a new explicit authorization containing the final exact SHA.

---

### Task 1: Atomic Suite Task Copy Service

**Files:**
- Create: `server/services/suiteTaskCopyService.js`
- Create: `server/scripts/verifySuiteTaskCopy.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `findTaskForAccess(db, sourceTaskId, actor, "read")`, `normalizeActor(actor)`, `createId(prefix)`, `taskSourceKey({ taskId, assetId, extension })`, `extensionForMimeType(mimeType)`, and object storage methods `getObject`, `putObject`, `deleteObject`.
- Produces: `copySuiteTask(sourceTaskId, { expectedUpdatedAt, copyRequestId }, actor, dependencies) -> Promise<{ task, assets, created }>` where `dependencies` may inject `{ objectStorage, readDatabase, updateDatabase, createId, now }` for deterministic verification.

- [ ] **Step 1: Add the failing service verifier and npm entry**

  Create `server/scripts/verifySuiteTaskCopy.js` with in-memory `readDatabase`/`updateDatabase` and fake object storage. Its fixtures must include a foreign `suite` task, two task-owned source assets, prompt plan/item, generation job, version, and audit row. Assert these cases before the service exists:

  ```js
  const assert = require("assert/strict");
  const { copySuiteTask } = require("../services/suiteTaskCopyService");

  // Successful copy
  assert.equal(result.created, true);
  assert.equal(result.task.ownerUserId, admin.id);
  assert.equal(result.task.copiedFromTaskId, sourceTask.id);
  assert.equal(result.task.workflowType, "suite");
  assert.ok(["draft", "asset_uploaded"].includes(result.task.status));
  assert.notEqual(result.task.id, sourceTask.id);
  assert.equal(result.assets.length, 2);
  assert.ok(result.assets.every((asset) => asset.taskId === result.task.id));
  assert.ok(result.assets.every((asset) => asset.objectKey.startsWith(`frame/tasks/${result.task.id}/sources/`)));
  assert.ok(result.assets.every((asset, index) => asset.id !== sourceAssets[index].id));
  assert.deepEqual(sourceSnapshot, sourceAfter);
  assert.equal(db.promptOptimizationPlans.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(db.promptOptimizationItems.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(db.generationJobs.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(db.generatedVersions.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(providerCallCount, 0);
  ```

  The verifier must additionally assert: non-admin rejection; own-task rejection; non-suite rejection; missing/unreadable source rejection; stale `expectedUpdatedAt` conflict; invalid UUID `copyRequestId`; repeated identity returns the same task with `created === false` and no extra object writes; second object write failure removes the first new object; database failure removes all new objects and leaves no new rows; unmanaged external assets retain safe metadata/URL without gaining a source-deletion capability.

  Add:

  ```json
  "verify:suite-task-copy": "node server/scripts/verifySuiteTaskCopy.js"
  ```

- [ ] **Step 2: Run the service verifier to prove RED**

  Run: `npm.cmd run verify:suite-task-copy`

  Expected: FAIL with `Cannot find module '../services/suiteTaskCopyService'`.

- [ ] **Step 3: Implement input validation and copy projection**

  Create `server/services/suiteTaskCopyService.js`. Normalize `copyRequestId` as a UUID and define stable errors:

  ```js
  function copyConflict(message, details) {
    return createHttpError(409, "SUITE_TASK_COPY_CONFLICT", message, details);
  }

  function projectCopiedTask(source, actor, taskId, copyRequestId, now) {
    return {
      id: taskId,
      title: source.title,
      sku: source.sku,
      productName: source.productName,
      platform: source.platform,
      workflowType: "suite",
      imageTypes: structuredClone(source.imageTypes || []),
      brief: structuredClone(source.brief || {}),
      constraints: structuredClone(source.constraints || []),
      ownerUserId: actor.id,
      createdBy: actor.id,
      assignedTo: "",
      ownershipState: "owned",
      status: "draft",
      submissionStatus: "preparing",
      clientSubmissionId: copyRequestId,
      copiedFromTaskId: source.id,
      copyRequestId,
      createdAt: now,
      updatedAt: now
    };
  }
  ```

  Read a consistent database snapshot, require `actor.role === "admin"`, resolve source read access, require a foreign suite task, compare `expectedUpdatedAt` exactly, and check the idempotency tuple before copying. Treat source assets as the rows where `asset.taskId === source.id`; do not inspect or project child execution tables.

- [ ] **Step 4: Implement object copy, atomic persistence, and compensation**

  Treat an asset as managed when its normalized `objectKey` starts with the repository-owned `frame/` prefix (including task, reference-library, and product-image objects). For each such asset, read bytes, allocate a new asset ID, derive extension from MIME type, and write with `ifAbsent: true`:

  ```js
  const destinationKey = taskSourceKey({
    taskId: copiedTask.id,
    assetId: copiedAssetId,
    extension: extensionForMimeType(sourceObject.contentType || sourceAsset.mimeType)
  });
  await objectStorage.putObject({
    key: destinationKey,
    body: sourceObject.body,
    contentType: sourceObject.contentType || sourceAsset.mimeType,
    metadata: { copiedFromTaskId: source.id, copiedFromAssetId: sourceAsset.id },
    ifAbsent: true
  });
  createdObjectKeys.push(destinationKey);
  ```

  Project new asset rows with new IDs/task ID/creator/timestamps and destination storage metadata. For assets without a managed source-task key, copy only non-destructive metadata and URLs and omit any ownership marker that could authorize deletion of the source. Set copied task status to `asset_uploaded` when assets exist and set `submissionAssetIds` to the new asset IDs. In one `updateDatabase` callback, recheck the idempotency tuple and source `updatedAt`, then prepend the new task/assets and append exactly one `task.copied` audit entry containing source and destination task IDs. If that recheck finds an already-created idempotent copy, return it and delete this attempt's prewritten objects before returning. On any error after a destination write, call `deleteObject` for `createdObjectKeys` only, using `Promise.allSettled`, then rethrow the original error.

- [ ] **Step 5: Run the service verifier to prove GREEN**

  Run: `npm.cmd run verify:suite-task-copy`

  Expected: PASS and a summary confirming success, isolation, idempotency, and both rollback paths.

- [ ] **Step 6: Commit the service deliverable**

  Run:

  ```powershell
  git add package.json server/services/suiteTaskCopyService.js server/scripts/verifySuiteTaskCopy.js
  git commit -m "feat: copy foreign suite tasks safely"
  ```

---

### Task 2: Admin Copy HTTP Endpoint

**Files:**
- Modify: `server/routes/tasks.js`
- Create: `server/scripts/verifySuiteTaskCopyHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `copySuiteTask(req.params.id, req.body, req.currentUser)` from Task 1.
- Produces: `POST /api/tasks/:id/copies` accepting `{ expectedUpdatedAt: string, copyRequestId: UUID }` and returning `{ data: { task, assets, created } }`; first creation uses HTTP 201 and an idempotent replay uses HTTP 200.

- [ ] **Step 1: Write the failing HTTP verifier**

  Create `server/scripts/verifySuiteTaskCopyHttp.js` following the existing ephemeral-server/session helpers used by `verifyWorkspaceIsolationHttp.js`. Seed an admin, another owner, a foreign suite task, and source object fixtures. Assert:

  ```js
  assert.equal(unauthenticated.status, 401);
  assert.equal(nonAdmin.status, 403);
  assert.equal(created.status, 201);
  assert.equal(created.body.data.task.ownerUserId, admin.id);
  assert.equal(replayed.status, 200);
  assert.equal(replayed.body.data.task.id, created.body.data.task.id);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "SUITE_TASK_COPY_CONFLICT");
  assert.equal(missing.status, 404);
  ```

  Add:

  ```json
  "verify:suite-task-copy-http": "node server/scripts/verifySuiteTaskCopyHttp.js"
  ```

- [ ] **Step 2: Run the HTTP verifier to prove RED**

  Run: `npm.cmd run verify:suite-task-copy-http`

  Expected: FAIL because `POST /api/tasks/:id/copies` returns 404.

- [ ] **Step 3: Add the minimal route**

  Import the copy service and add the route before `router.get("/:id", ...)`:

  ```js
  router.post("/:id/copies", requireRole(["admin"]), async (req, res, next) => {
    try {
      const result = await suiteTaskCopyService.copySuiteTask(
        req.params.id,
        req.body,
        req.currentUser
      );
      sendSuccess(res, result, result.created ? 201 : 200);
    } catch (error) {
      next(error);
    }
  });
  ```

- [ ] **Step 4: Run focused HTTP and access regressions**

  Run:

  ```powershell
  npm.cmd run verify:suite-task-copy-http
  npm.cmd run verify:workspace-http
  npm.cmd run verify:workspace-policy
  ```

  Expected: all PASS; the copy endpoint is admin-only and does not weaken existing writes.

- [ ] **Step 5: Commit the endpoint deliverable**

  Run:

  ```powershell
  git add package.json server/routes/tasks.js server/scripts/verifySuiteTaskCopyHttp.js
  git commit -m "feat: expose suite task copy endpoint"
  ```

---

### Task 3: Complete Read-Only Projection and Copy UI

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: the active detail's `task.id`, `task.updatedAt`, `task.ownerUserId`, and `readOnly`; `POST /api/tasks/:id/copies` from Task 2.
- Produces: a foreign-task banner with `#temuForeignTaskNotice`, `#temuCopyForeignTask`, and `#temuCopyForeignTaskStatus`; a copy callback result delivered to `FrameGenerationWorkspace.activateServerTask(taskId)` in Task 4.

- [ ] **Step 1: Extend the UI verifier with failing assertions**

  In `server/scripts/verifyPromptOptimizationUi.js`, add static/runtime assertions that:

  ```js
  assert.match(indexHtml, /id="temuForeignTaskNotice"[^>]*hidden/);
  assert.match(indexHtml, /id="temuCopyForeignTask"/);
  assert.match(workspaceSource, /state\.readOnly[^\n]+disabled/);
  assert.match(workspaceSource, /data-suite-slot-remove[^>]+disabled/);
  assert.match(workspaceSource, /POST[\s\S]+\/api\/tasks\/\$\{[^}]+\}\/copies/);
  assert.match(workspaceSource, /crypto\.randomUUID\(\)/);
  ```

  Exercise the workspace with a foreign detail and assert that the notice/button are visible, all dynamic remove/type/direction controls are actually disabled, and clicks do not mutate slot count. Exercise an owned task/local draft and assert that the notice is hidden.

- [ ] **Step 2: Run the prompt UI verifier to prove RED**

  Run: `npm.cmd run verify:prompt-optimization-ui`

  Expected: FAIL because the foreign-task controls and dynamic disabled projection do not exist.

- [ ] **Step 3: Add the read-only banner markup and scoped styles**

  Place this immediately above the suite input panel in `index.html`:

  ```html
  <div class="temu-foreign-task-notice" id="temuForeignTaskNotice" role="status" hidden>
    <div><strong>当前是其他用户的只读任务</strong><p>原任务和原图不会被修改。复制为你的任务后可删除图位并生成 Prompt。</p></div>
    <button type="button" class="secondary-button" id="temuCopyForeignTask">复制为我的任务</button>
    <span id="temuCopyForeignTaskStatus" aria-live="polite"></span>
  </div>
  ```

  Add only component-scoped layout, warning background/border, disabled/loading, and narrow-screen wrapping rules in `styles.css`.

- [ ] **Step 4: Make every render project read-only state**

  Add `copying`, `foreignTask`, and `copyRequestId` to workspace state. Make `renderSuitePositions()` emit disabled on remove/type/direction controls when `state.readOnly` (also retain the minimum-slot rule), and call `applyReadOnlyState()` after each redraw. In the active snapshot renderer, show the banner only when a server task is read-only and owned by another user; hide it for owned tasks and local drafts. Keep event-handler guards as defense in depth.

- [ ] **Step 5: Add a single-attempt copy action**

  On click, reuse one `crypto.randomUUID()` value until the request resolves, set loading text and disable the copy button, then call:

  ```js
  const response = await fetch(`/api/tasks/${encodeURIComponent(state.task.id)}/copies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedUpdatedAt: state.task.updatedAt,
      copyRequestId: state.copyRequestId
    })
  });
  ```

  Parse the repository response envelope. For 401 use the existing login-required copy; for 404 report that the source is unavailable; for 409 ask the user to reopen the task; for other failures show the returned safe message. On failure, retain the active read-only task and form values. On success, call `global.FrameGenerationWorkspace.activateServerTask(result.task.id)`; do not call any prompt or generation endpoint.

- [ ] **Step 6: Run the prompt UI verifier to prove GREEN**

  Run: `npm.cmd run verify:prompt-optimization-ui`

  Expected: PASS for banner visibility, true disabled controls, non-mutating clicks, copy loading/error behavior, and no provider call.

- [ ] **Step 7: Commit the UI deliverable**

  Run:

  ```powershell
  git add index.html styles.css promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
  git commit -m "fix: expose safe copy for read-only suite tasks"
  ```

---

### Task 4: Activate the Copied Server Task Through the Existing Coordinator

**Files:**
- Modify: `app.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: copied server task ID from Task 3 and the existing workspace coordinator/detail refresh/sidebar refresh functions inside `createGenerationWorkspaceFacade`.
- Produces: `FrameGenerationWorkspace.activateServerTask(taskId) -> Promise<object>` which activates one server task, refreshes its detail and task summaries, and returns the active detail.

- [ ] **Step 1: Write the failing coordinator verifier**

  Extend `server/scripts/verifyMultiTaskWorkspaceUi.js` to require `activateServerTask` on the facade. With spies, assert one detail load for the copied ID, coordinator activation of the server reference, one sidebar-summary refresh, and prompt workspace projection of `readOnly === false`. Assert a rejected detail load leaves the previous reference active.

- [ ] **Step 2: Run the multi-task UI verifier to prove RED**

  Run: `npm.cmd run verify:multi-task-workspace-ui`

  Expected: FAIL because `activateServerTask` is undefined.

- [ ] **Step 3: Add the minimal facade method**

  Within `createGenerationWorkspaceFacade`, implement the method using the same server reference shape and coordinator transition already used by task-card activation. Load/validate the detail before committing the coordinator transition; after activation, project the detail to registered workspaces and refresh task summaries. Return the loaded detail so the copy UI can clear its loading state only after activation completes.

- [ ] **Step 4: Run focused integration regressions**

  Run:

  ```powershell
  npm.cmd run verify:multi-task-workspace-ui
  npm.cmd run verify:workspace-coordinator
  npm.cmd run verify:workspace-ui
  npm.cmd run verify:prompt-optimization-ui
  ```

  Expected: all PASS; copied task becomes active and editable, and activation failure preserves the foreign task.

- [ ] **Step 5: Commit the coordinator deliverable**

  Run:

  ```powershell
  git add app.js server/scripts/verifyMultiTaskWorkspaceUi.js
  git commit -m "feat: activate copied suite task workspace"
  ```

---

### Task 5: Regression Verification and Error Catalog Evidence

**Files:**
- Modify after implementation verification: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: verified behavior and exact test evidence from Tasks 1–4.
- Produces: a catalog entry recording the symptom, confirmed ownership/read-only root cause, repair boundary, and regression commands.

- [ ] **Step 1: Run the complete focused verification matrix**

  Run:

  ```powershell
  npm.cmd run verify:suite-task-copy
  npm.cmd run verify:suite-task-copy-http
  npm.cmd run verify:prompt-optimization-ui
  npm.cmd run verify:multi-task-workspace-ui
  npm.cmd run verify:workspace-ui
  npm.cmd run verify:workspace-http
  npm.cmd run verify:object-storage
  npm.cmd run verify:production-artifacts
  npm.cmd run encoding:check
  ```

  Expected: every command exits 0. If one fails, stop and repair only the behavior responsible, starting with a failing regression assertion.

- [ ] **Step 2: Inspect the final diff for scope and safety**

  Run:

  ```powershell
  git status --short
  git diff d671acfeac0f0ced1fe070b5311621921275b8fe...HEAD --stat
  git diff d671acfeac0f0ced1fe070b5311621921275b8fe...HEAD -- server/services/suiteTaskCopyService.js server/routes/tasks.js promptOptimizationWorkspace.js app.js index.html styles.css
  ```

  Verify every changed production line maps to copying, read-only projection, or copied-task activation; verify there is no provider invocation, permission broadening, source deletion, migration, secret, or production credential change.

- [ ] **Step 3: Read the diagnosing skill maintenance workflow and add the evidence-backed catalog entry**

  Read `.agents/skills/diagnosing-frame-errors/SKILL.md` completely and the maintenance section it references. Add an entry to `.agents/skills/diagnosing-frame-errors/references/error-catalog.md` with:

  ```text
  Symptom: A visible remove-slot button does nothing and Prompt generation is disabled only on an administrator-opened task.
  Confirmed cause: the task belongs to another user; workspace write policy correctly marks it read-only, while dynamically rendered slot buttons previously escaped disabled projection.
  Repair: retain cross-user write isolation, disable all dynamic write controls, explain read-only state, and copy source facts/assets to independently owned task/object keys before editing.
  Exclusions: APIMart, Prompt model, OSS reachability, release SHA, and static artifact mismatch were not the cause.
  Regression evidence: verify:suite-task-copy, verify:suite-task-copy-http, verify:prompt-optimization-ui, verify:multi-task-workspace-ui, verify:workspace-ui, verify:workspace-http, verify:object-storage.
  ```

- [ ] **Step 4: Re-run catalog/encoding verification and commit documentation**

  Run:

  ```powershell
  npm.cmd run encoding:check
  git add .agents/skills/diagnosing-frame-errors/references/error-catalog.md
  git commit -m "docs: catalog foreign suite task read-only failure"
  ```

  Expected: encoding check PASS and the commit contains only the catalog entry.

- [ ] **Step 5: Run final verification from the committed tree**

  Run:

  ```powershell
  npm.cmd run verify:suite-task-copy
  npm.cmd run verify:suite-task-copy-http
  npm.cmd run verify:prompt-optimization-ui
  npm.cmd run verify:multi-task-workspace-ui
  npm.cmd run verify:workspace-ui
  npm.cmd run verify:workspace-http
  npm.cmd run verify:object-storage
  npm.cmd run verify:production-artifacts
  npm.cmd run encoding:check
  git status --short
  git rev-parse HEAD
  ```

  Expected: every verifier exits 0, worktree is clean, and `git rev-parse HEAD` yields the exact candidate SHA to present for separate GitLab push/snapshot/backup/release authorization.
