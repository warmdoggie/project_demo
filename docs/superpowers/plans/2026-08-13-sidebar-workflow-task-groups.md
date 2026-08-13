# Sidebar Workflow Task Groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shared bottom task tray with collapsible suite, single-image, and precision task groups that show the latest task, support “view all,” and safely delete local drafts or server tasks.

**Architecture:** Keep `workspaceTaskList.js` as the task-list controller, but add a pure grouping projection so the DOM renderer receives one view model per workflow. Embed one task-group container beneath each existing creative navigation entry and let the controller own expansion state, full-list state, deletion confirmation, and refreshes. Add one owner-checked server deletion service that atomically removes task-linked records, cancels queued generation work, and then removes stored objects best-effort.

**Tech Stack:** Browser-native JavaScript and DOM APIs, IndexedDB draft storage, Express 5, existing JSON/PostgreSQL repository abstraction, Node.js `assert/strict` verification scripts, existing object-storage abstraction.

## Global Constraints

- The three groups are `suite`, `single`, and `precision`; `sku_image` does not appear in these sidebar groups.
- Each group initially shows only its most recently updated task; “查看全部 N 个任务” expands that group in place.
- Groups expand independently; refreshing data must not reset expansion or “view all” state.
- Task-card actions must not trigger the parent navigation or collapse handlers.
- A delete action always requires confirmation and is unavailable for read-only administrator access to another user’s task.
- Server deletion is irreversible and must enforce the existing workspace ownership rules.
- No batch deletion, recycle bin, search, custom sorting, or unrelated workspace-list refactor.
- Preserve all unrelated user changes in the dirty worktree.

---

## File Structure

- `workspaceTaskList.js`: pure entry grouping plus the sidebar group controller and DOM rendering.
- `index.html`: task-group containers, new precision action, and one shared delete-confirmation dialog.
- `styles.css`: compact group, task-card, count, “view all,” trash-button, dialog, and narrow-sidebar styles.
- `app.js`: controller wiring, deletion callbacks, new precision flow, and precision task activation.
- `precisionWorkspace.js`: expose the currently loaded precision task ID so sidebar activation and deletion can reset the correct workspace.
- `server/services/taskService.js`: owner-checked task cascade deletion and stored-object cleanup.
- `server/services/taskWorkspaceSummary.js`: expose the task owner ID needed for delete permissions.
- `server/routes/tasks.js`: `DELETE /api/tasks/:id` endpoint.
- `server/services/generationRunner.js`: cancel delayed and queued work for deleted tasks.
- `server/services/generationScheduler.js`: remove matching queued work without affecting active work.
- `server/scripts/verifyMultiTaskWorkspaceUi.js`: pure grouping and controller/markup verification.
- `server/scripts/verifyTaskDeletion.js`: service-level cascade, ownership, active-job cancellation, idempotency, and object cleanup verification.
- `server/scripts/verifyWorkspaceIsolationHttp.js`: HTTP authorization and deletion response verification.
- `package.json`: focused verification command for task deletion.

### Task 1: Safe server-task deletion

**Files:**
- Modify: `server/services/generationScheduler.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/services/taskWorkspaceSummary.js`
- Modify: `server/services/taskService.js`
- Modify: `server/routes/tasks.js`
- Create: `server/scripts/verifyTaskDeletion.js`
- Modify: `server/scripts/verifyWorkspaceIsolationHttp.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `generationScheduler.cancel(predicate: (workId: string) => boolean): string[]`.
- Produces: `generationRunner.cancelGenerationJobs(jobIds: string[]): void`.
- Produces: workspace summaries containing `ownerUserId` for permission-aware task actions.
- Produces: `taskService.deleteTask(id: string, actor: User, options?: { objectStorage?: ObjectStorage, generationRunner?: GenerationRunner }): Promise<{ taskId: string, deleted: true }>`.
- Produces: `DELETE /api/tasks/:id` returning `{ taskId, deleted: true }` in the standard success envelope.

- [ ] **Step 1: Write the failing service verification**

Create `server/scripts/verifyTaskDeletion.js` with a fixture containing one owned task and one foreign task. Give the owned task records in every task-linked collection, two generated versions, version-linked verification/review records, and two stored assets. Inject spies for `generationRunner.cancelGenerationJobs` and `objectStorage.deleteObject`, then assert:

```js
const result = await taskService.deleteTask("task_a", actorFixtures.userA, {
  generationRunner: { cancelGenerationJobs: (ids) => cancelled.push(...ids) },
  objectStorage: { deleteObject: async ({ key }) => deletedKeys.push(key) }
});
assert.deepEqual(result, { taskId: "task_a", deleted: true });
assert.deepEqual(cancelled.sort(), ["job_a", "job_a_retry"]);
assert.deepEqual(deletedKeys.sort(), ["frame/tasks/task_a/generated/output.png", "frame/tasks/task_a/sources/source.png"]);
assert.equal(database.current.tasks.some((item) => item.id === "task_a"), false);
for (const name of [
  "assets", "imageProcessingJobs", "generationJobs", "generatedVersions",
  "promptOptimizationPlans", "promptOptimizationItems", "verificationReports",
  "revisionBatches", "revisionRequests", "reviewRecords", "precisionItems",
  "precisionOperations", "performanceFeedback"
]) {
  assert.equal(database.current[name].some((item) => item.taskId === "task_a"), false, name);
}
assert.equal(database.current.verificationReports.some((item) => item.versionId === "version_a"), false);
assert.equal(database.current.auditLogs[0].action, "task.deleted");
```

Also assert foreign deletion returns `NOT_FOUND`, admin deletion of another owner returns `READ_ONLY_ADMIN_ACCESS`, a missing task returns `NOT_FOUND`, and no database/cancellation/object calls occur on rejected requests.
After a successful deletion, call `deleteTask("task_a", actorFixtures.userA, ...)` again and assert `NOT_FOUND` with no additional cancellation, object deletion, or database mutation.

- [ ] **Step 2: Run the service verification to confirm it fails**

Run: `node server/scripts/verifyTaskDeletion.js`

Expected: FAIL because `taskService.deleteTask` does not exist.

- [ ] **Step 3: Add queued-work cancellation**

In `server/services/generationScheduler.js`, add `cancel(predicate)` that removes matching values from the scheduler’s waiting queue and queued-ID set, then returns the removed work IDs. Do not decrement active-task counts because active work remains owned by `start()` until its `finally` block runs.

In `server/services/generationRunner.js`, add:

```js
function cancelGenerationJobs(jobIds = []) {
  const ids = new Set(jobIds.map(String));
  for (const [value, timer] of recoveryTimers) {
    if (!ids.has(parseWorkId(value).jobId)) continue;
    clearTimeout(timer);
    recoveryTimers.delete(value);
  }
  for (const [jobId, timer] of expansionRetryTimers) {
    if (!ids.has(jobId)) continue;
    clearTimeout(timer);
    expansionRetryTimers.delete(jobId);
  }
  scheduler.cancel((value) => ids.has(parseWorkId(value).jobId));
}
```

Export `cancelGenerationJobs`. Active provider calls may finish, but their next database write must fail after the job record is removed; the existing generated-object rollback path prevents a late output from being retained.

- [ ] **Step 4: Implement the task cascade in one repository mutation**

In `server/services/taskService.js`, inject `createObjectStorage` and `generationRunner` through the optional `options` argument. Inside `updateDatabase`, call `findTaskForAccess(db, id, actor, "write")`, collect task job IDs, asset IDs, version IDs, revision-batch IDs, object keys, and then filter the task and all linked records from the database. Preserve prior audit records and prepend this audit record:

```js
appendAuditLog(nextDb, {
  actorId: actor.id,
  action: "task.deleted",
  entityType: "task",
  entityId: task.id,
  metadata: { workflowType: task.workflowType },
  createdAt: new Date().toISOString()
})
```

The cascade must remove direct `taskId` matches and indirect records whose `versionId`, `jobId`, `batchId`, `assetId`, or `sourceAssetId` points to a collected child ID. After the mutation commits, call `cancelGenerationJobs(jobIds)`, then delete each unique non-empty `objectKey`. Log object cleanup failures with `{ taskId, objectKey, error }` but do not restore database records after the irreversible delete has committed.

In `server/services/taskWorkspaceSummary.js`, include `ownerUserId: task.ownerUserId` in every summary. Update `server/scripts/verifyTaskWorkspaceSummaries.js` expectations so ordinary users and admins receive the owner ID, while the richer `owner` object remains admin-only.

- [ ] **Step 5: Add the authenticated route**

In `server/routes/tasks.js`, add before `router.get("/:id")`:

```js
router.delete("/:id", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await taskService.deleteTask(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});
```

- [ ] **Step 6: Extend HTTP isolation verification**

In `server/scripts/verifyWorkspaceIsolationHttp.js`, add cases proving:

```js
await rejectedWithoutSideEffects(userA, "DELETE", "/api/tasks/task_b", undefined, 404, "NOT_FOUND");
await rejectedWithoutSideEffects(admin, "DELETE", "/api/tasks/task_b", undefined, 403, "READ_ONLY_ADMIN_ACCESS");
const deleted = await userA.request("DELETE", "/api/tasks/task_a");
assert.equal(deleted.status, 200);
assert.deepEqual(deleted.body.data, { taskId: "task_a", deleted: true });
assert.equal(database.current.tasks.some((task) => task.id === "task_a"), false);
```

Update the expected case count exactly once for every added `verify` call.

- [ ] **Step 7: Add and run focused verification commands**

Add to `package.json`:

```json
"verify:task-deletion": "node server/scripts/verifyTaskDeletion.js"
```

Run: `npm run verify:task-deletion && npm run verify:workspace-http`

Expected: both commands exit 0 and print JSON with `ok: true`.

- [ ] **Step 8: Commit the server deletion slice**

```powershell
git add package.json server/services/generationScheduler.js server/services/generationRunner.js server/services/taskWorkspaceSummary.js server/services/taskService.js server/routes/tasks.js server/scripts/verifyTaskDeletion.js server/scripts/verifyTaskWorkspaceSummaries.js server/scripts/verifyWorkspaceIsolationHttp.js
git commit -m "feat: safely delete workspace tasks"
```

### Task 2: Workflow grouping projection and precision activation

**Files:**
- Modify: `workspaceTaskList.js`
- Modify: `app.js`
- Modify: `precisionWorkspace.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: existing `mergeWorkspaceEntries({ drafts, tasks, unreadTaskIds })`.
- Produces: `groupWorkspaceEntries(entries): { suite: Group, single: Group, precision: Group }`, where `Group` is `{ workflowType: string, count: number, latest: Entry|null, entries: Entry[] }`.
- Produces: `PrecisionWorkspace.currentTaskId(): string|null`.

- [ ] **Step 1: Write failing grouping and dispatch tests**

Extend `server/scripts/verifyMultiTaskWorkspaceUi.js`:

```js
const { groupWorkspaceEntries } = require("../../workspaceTaskList");
const grouped = groupWorkspaceEntries([
  { id: "suite_old", workflowType: "suite", updatedAt: "2026-08-01T01:00:00Z" },
  { id: "precision_new", workflowType: "precision", updatedAt: "2026-08-01T03:00:00Z" },
  { id: "suite_new", workflowType: "suite", updatedAt: "2026-08-01T02:00:00Z" },
  { id: "sku_hidden", workflowType: "sku_image", updatedAt: "2026-08-01T04:00:00Z" }
]);
assert.equal(grouped.suite.count, 2);
assert.equal(grouped.suite.latest.id, "suite_new");
assert.deepEqual(grouped.suite.entries.map((entry) => entry.id), ["suite_new", "suite_old"]);
assert.equal(grouped.single.count, 0);
assert.equal(grouped.single.latest, null);
assert.equal(grouped.precision.latest.id, "precision_new");
assert.equal(Object.hasOwn(grouped, "sku_image"), false);
```

Also import `dispatchGenerationWorkspace` from `app.js`, dispatch `{ task: { workflowType: "precision" } }`, and assert the precision handler receives the workspace and context.

- [ ] **Step 2: Run the UI verification to confirm it fails**

Run: `npm run verify:multi-task-workspace-ui`

Expected: FAIL because `groupWorkspaceEntries` is not exported.

- [ ] **Step 3: Implement the pure group projection**

In `workspaceTaskList.js`, add a frozen workflow list `['suite', 'single', 'precision']`. `groupWorkspaceEntries` must create all three groups, ignore other workflows, sort each group by `updatedAt` descending with `id` as a deterministic tie-breaker, and set `latest` to the first entry or `null`. Export it next to `mergeWorkspaceEntries`.

- [ ] **Step 4: Wire precision task activation through the existing coordinator**

In `app.js`, add a `precision` handler to `dispatchGenerationWorkspace`:

```js
precision: async () => {
  showView("precision");
  if (context.workspaceRef.source === "local-draft") {
    throw new Error("Precision local drafts are not supported");
  }
  await window.PrecisionWorkspace?.open?.({ taskId: workspace.task.id });
}
```

Do not add `precision` to `workspaceDraftModel.js`; “新建精修” opens a clean precision workspace, and the server task appears after the precision workspace creates it through its existing `ensureWorkspace()` flow.

Expose `currentTaskId: () => state.taskId` from `PrecisionWorkspace`. In `disposeGenerationWorkspace`, reset precision only when disposing the signed-in generation workspace.

- [ ] **Step 5: Run focused verification**

Run: `npm run verify:multi-task-workspace-ui && npm run verify:precision-ui && npm run verify:precision-http`

Expected: all commands exit 0.

- [ ] **Step 6: Commit the grouping and activation slice**

```powershell
git add workspaceTaskList.js app.js precisionWorkspace.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: group workspace tasks by workflow"
```

### Task 3: Sidebar group markup and compact layout

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: `[data-generation-task-group="suite|single|precision"]` roots required by the task-list controller.
- Produces: per-group elements `[data-task-group-toggle]`, `[data-task-group-count]`, `[data-task-group-new]`, `[data-task-group-list]`, and `[data-task-group-all]`.
- Produces: shared dialog `#generationTaskDeleteDialog` with task-name, cancel, confirm, and feedback elements.

- [ ] **Step 1: Add failing structural assertions**

Extend `server/scripts/verifyMultiTaskWorkspaceUi.js` to assert the HTML contains exactly these group roots and controls:

```js
for (const workflow of ["suite", "single", "precision"]) {
  assert(html.includes(`data-generation-task-group="${workflow}"`));
  assert(html.includes(`data-task-workflow="${workflow}"`));
}
assert(html.includes('id="newPrecisionTask"'));
assert(html.includes('id="generationTaskDeleteDialog"'));
assert(html.includes('data-confirm-task-delete'));
assert.equal(html.includes('class="generation-task-actions"'), false);
```

- [ ] **Step 2: Run the UI verification to confirm it fails**

Run: `npm run verify:multi-task-workspace-ui`

Expected: FAIL on the missing workflow group markup.

- [ ] **Step 3: Move task containers below their navigation entries**

In `index.html`, wrap each of the three creative nav buttons and its new task-group section in a `.generation-nav-group`. Preserve each existing `.nav-item` and `data-view` value. Use this structure per workflow:

```html
<div class="generation-nav-group" data-generation-task-group="suite">
  <!-- existing nav-item button -->
  <section class="generation-task-group-panel" hidden>
    <button type="button" class="generation-task-new" id="newSuiteTask" data-task-group-new>＋ 新建套图</button>
    <div class="generation-task-list" data-task-group-list></div>
    <button type="button" class="generation-task-all" data-task-group-all hidden>查看全部 0 个任务</button>
  </section>
</div>
```

Add a count and chevron inside each creative nav button using `[data-task-group-count]` and `[data-task-group-toggle]`. Use IDs `newSuiteTask`, `newSingleTask`, and `newPrecisionTask`. Remove the old bottom `generationTaskSidebar` action/list section, but keep `id="generationTaskSidebar"` on a non-visual wrapper around the three groups so initialization has one root.

- [ ] **Step 4: Add one shared confirmation dialog**

Place this once near the end of `<body>`:

```html
<dialog id="generationTaskDeleteDialog" class="generation-task-delete-dialog">
  <form method="dialog">
    <h2>删除这个任务？</h2>
    <p><strong data-task-delete-name></strong> 将从任务列表移除，此操作不可撤销。</p>
    <div class="generation-task-delete-actions">
      <button type="submit" value="cancel" data-cancel-task-delete>取消</button>
      <button type="button" class="danger-button" data-confirm-task-delete>确认删除</button>
    </div>
    <p class="generation-task-delete-feedback" data-task-delete-feedback aria-live="polite"></p>
  </form>
</dialog>
```

- [ ] **Step 5: Replace the old tray styles with group styles**

In `styles.css`, remove `.generation-task-actions` and the bottom-tray layout. Add scoped rules that:

- indent group panels to align beneath the nav label;
- keep the nav count and chevron visible when collapsed;
- display task entries as `grid-template-columns: minmax(0, 1fr) 30px`;
- keep `.generation-task-entry-copy` single-line truncated;
- reserve a 30px trash button using `.generation-task-delete`;
- use `max-height: min(34vh, 360px); overflow: auto` only while a group is in “view all” state;
- keep each panel hidden through its native `hidden` attribute;
- preserve the current sidebar collapsed/hover expansion behavior;
- stack safely at the existing `760px` breakpoint.

- [ ] **Step 6: Run markup and encoding checks**

Run: `npm run verify:multi-task-workspace-ui && npm run encoding:check`

Expected: both commands exit 0.

- [ ] **Step 7: Commit the sidebar structure**

```powershell
git add index.html styles.css server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: add workflow task groups to sidebar"
```

### Task 4: Group controller, latest/all behavior, and delete interaction

**Files:**
- Modify: `workspaceTaskList.js`
- Modify: `app.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: `deleteServerTask(taskId): Promise<unknown>` and `draftStore.delete(userId, draftId)`.
- Consumes: `canDeleteServerTask(entry): boolean`.
- Produces: `mountWorkspaceTaskList(...).setExpanded(workflowType, expanded)` and existing `start`, `refresh`, `dispose`.

- [ ] **Step 1: Add failing controller behavior tests**

Build a minimal fake DOM in `server/scripts/verifyMultiTaskWorkspaceUi.js` for three task-group roots. Verify these behaviors separately:

```js
assert.equal(rendered.suite.visibleEntryIds.join(","), "suite_new");
controller.setShowAll("suite", true);
assert.equal(rendered.suite.visibleEntryIds.join(","), "suite_new,suite_old");
await controller.refresh();
assert.equal(rendered.suite.showAll, true, "refresh preserves show-all state");
assert.equal(rendered.precision.count, 1);
```

Simulate a delete-button click and assert it does not call `coordinator.activate`. Simulate cancel and assert neither deletion callback runs. Simulate confirmed local deletion and server deletion, assert the appropriate callback runs once, then assert `refresh()` replaces the deleted latest task with the next entry. Simulate a rejected server deletion and assert the task remains rendered with feedback text.

- [ ] **Step 2: Run the UI verification to confirm it fails**

Run: `npm run verify:multi-task-workspace-ui`

Expected: FAIL because the existing controller renders one shared list and has no delete flow.

- [ ] **Step 3: Render one independent group view model per workflow**

Refactor `mountWorkspaceTaskList` to cache `expanded = new Map()` and `showAll = new Map()` outside `refresh()`. On the first successful refresh, expand only the workflow returned by `getActiveWorkflowType()`; later refreshes must not overwrite user choices.

For each group:

- update the visible count;
- render `group.entries` when `showAll` is true, otherwise render `[group.latest].filter(Boolean)`;
- hide “查看全部” when `count <= 1`;
- label it `查看全部 ${count} 个任务` when collapsed and `收起，仅显示最近任务` when expanded;
- render the existing title, status/progress, unread dot, failure border, and workspace source/id data attributes;
- render a trash button only for local drafts or when `canDeleteServerTask(entry)` returns true.

- [ ] **Step 4: Implement event routing without bubbling mistakes**

Use one delegated click handler on the controller root. Resolve actions in this order: delete, confirmation controls, show-all, new-task callback, group toggle, task activation. Each handled action must `preventDefault()` and `stopPropagation()` before returning so navigation does not also fire.

Opening a task still calls:

```js
unreadTaskIds.delete(entry.dataset.workspaceId);
coordinator.activate({ source: entry.dataset.workspaceSource, id: entry.dataset.workspaceId });
```

- [ ] **Step 5: Implement the confirmation and refresh flow**

On delete click, store the pending `{ source, id, title, workflowType }`, populate the shared dialog, clear old feedback, and call `showModal()`. On confirmation:

```js
if (pending.source === "local-draft") await draftStore.delete(userId, pending.id);
else await deleteServerTask(pending.id);
await refresh();
dialog.close();
```

Disable the confirm button while awaiting the request. If deletion fails, re-enable it, keep the dialog open, retain the task, and write `删除失败：${error.message}` to the live feedback region.

- [ ] **Step 6: Wire application callbacks and new precision behavior**

In `app.js`, pass:

```js
deleteServerTask: (taskId) => apiRequest(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" }),
canDeleteServerTask: (entry) => FrameWorkspaceAccess.canMutate(entry.ownerUserId),
getActiveWorkflowType: () => ({
  promptOptimization: "suite",
  single: "single",
  precision: "precision"
})[document.body.dataset.view] || null
```

Ensure `mergeWorkspaceEntries` copies the summary’s `ownerUserId` onto every server entry so the permission callback is accurate. Bind `#newPrecisionTask` to reset the precision workspace, clear `generationActiveWorkspaceRef`, show `precision`, and call `PrecisionWorkspace.open()` with no task ID. If the deleted task is currently active, dispose/reset its workflow and clear `generationActiveWorkspaceRef` before refreshing.

- [ ] **Step 7: Run focused UI verification**

Run: `npm run verify:multi-task-workspace-ui && npm run verify:workspace-ui && npm run verify:precision-ui`

Expected: all commands exit 0.

- [ ] **Step 8: Commit the interactive sidebar slice**

```powershell
git add workspaceTaskList.js app.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: add collapsible task groups and deletion"
```

### Task 5: Regression and visual acceptance

**Files:**
- Modify only if a verification reveals a defect: files already listed in Tasks 1–4.

**Interfaces:**
- Consumes: all interfaces produced by Tasks 1–4.
- Produces: verified implementation matching `docs/superpowers/specs/2026-08-13-sidebar-workflow-task-groups-design.md`.

- [ ] **Step 1: Run the focused regression suite**

Run:

```powershell
npm run encoding:check
npm run verify:task-deletion
npm run verify:workspace-http
npm run verify:task-workspace-summaries
npm run verify:multi-task-workspace-ui
npm run verify:workspace-coordinator
npm run verify:workspace-drafts
npm run verify:precision-ui
npm run verify:precision-http
```

Expected: every command exits 0; no command is skipped because another passed.

- [ ] **Step 2: Start the app and inspect the confirmed narrow sidebar state**

Run: `npm run dev`

At the existing narrow desktop sidebar width, verify:

- suite, single, and precision each expand and collapse independently;
- only the current workflow starts expanded on a fresh page session;
- the newest task is visible and “查看全部” reveals older tasks without moving them into another workflow;
- long Chinese titles truncate without covering the trash button;
- deleting and cancelling leaves the task intact;
- confirming deletion removes the task, decrements the count, and promotes the next task;
- a failed deletion keeps the dialog and task visible with an error;
- a read-only admin sees another user’s task but no trash button;
- opening a precision task loads `PrecisionWorkspace` rather than the single-image workspace;
- hovering/focusing the collapsed sidebar still reveals usable task groups;
- lower navigation entries remain reachable when multiple groups are expanded.

- [ ] **Step 3: Inspect both day and dark themes at desktop and 760px**

Use the browser’s theme control and responsive sizing. Confirm text contrast, focus rings, failure borders, unread dots, dialog backdrop, and trash hover/focus states remain legible with no horizontal overflow.

- [ ] **Step 4: Run diff and repository hygiene checks**

Run:

```powershell
git diff --check
git status --short
git diff --stat
```

Expected: no whitespace errors; only files named in this plan are modified by this feature; pre-existing unrelated untracked files remain untouched.

- [ ] **Step 5: Commit any verification-only fixes**

If Step 1–4 required changes:

```powershell
git add <only-the-files-fixed-during-verification>
git commit -m "fix: verify grouped sidebar tasks"
```

If no changes were required, do not create an empty commit.
