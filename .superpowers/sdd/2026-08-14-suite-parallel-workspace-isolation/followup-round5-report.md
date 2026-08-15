# Follow-up round 5 implementation report

## Status

Implementation is complete against base `3c3074f3826ae1097298f833ac1da1da9d2b8ed6`, pending independent review and the final fresh verification/commit gate. All five authorized residuals have production-path regression coverage. No dependency, schema, migration, or storage-format expansion was introduced.

## Process correction

The first round-5 attempt changed production code before establishing RED. Work stopped immediately on instruction, and every round-5 production change was rolled back to `3c3074f`; a production-only diff confirmed the rollback was clean. The cycle then restarted with a failing behavior test before each production fix. The RED/GREEN evidence below is from that corrected cycle.

## 1. Direct-refresh-safe local draft persistence

### Root cause

Active local drafts were saved only during coordinator transitions/disposal. Ordinary form edits and page lifecycle events had no persistence entry point, so refresh could lose the visible form/assets. The initial autosave implementation also allowed overlapping writes and introduced an unnecessary async disposal boundary when no save existed.

### RED

- `verifyWorkspaceDrafts.js` failed because scheduling produced no controlled debounce callback (`typeof timerCallback` was not `"function"`).
- The serialization extension failed `A newer autosave must wait for the active IndexedDB write`; both projections began writing before the first write settled.
- The affected matrix initially left `verifyWorkspaceIsolationUi.js` waiting in its revision lifecycle because an empty autosave drain added a new startup/disposal await boundary.

### Minimal fix

- Added a bounded `createDraftAutosaveController` that captures the projection synchronously, debounces ordinary edits, serializes IndexedDB writes, and exposes a flush that also drains an active write.
- Captured a session-bound local workspace ref, draft handle, and suite/single projection before scheduling the write.
- Registered document `input`/`change` autosave and `pagehide` flush entry points.
- Disposal flushes autosave before invalidating session state and awaits only real pending drains, preserving the previous synchronous no-work startup path.

### GREEN

- `verifyWorkspaceDrafts.js` -> exit 0, `{"ok":true,"cases":9}`.
- `verifyWorkspaceIsolationUi.js` -> exit 0.
- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":85}`.

### Self-review / concerns

The pagehide test mutates the visible state immediately after `flush()` and proves the persisted projection remains the captured A state. The controlled two-write test proves the newer projection is captured but its write does not begin until the older write settles. No later-session DOM or store is read. Concern: browser lifecycle writes remain best-effort by platform design; `pagehide` can start and serialize the IndexedDB operation but cannot force a browser to keep a page alive indefinitely.

## 2. Delayed promotion across auth-session change

### Root cause

`promoteDraft()` reloaded the created A task through authenticated `loadServerTask()` after task creation completed. If the cookie had switched to B, that issued a B-authenticated GET for A and left A's local draft duplicate behind.

### RED

- `verifyWorkspaceCoordinator.js` failed with `Error: B cookie cannot read A task` when promotion attempted the authenticated reload.

### Minimal fix

- Promotion accepts the task detail already returned by the originating create request.
- Suite and single captured-origin promotion handles pass `{ task }` through the facade to the old A coordinator.
- Promotion retains the existing same-draft save/deletion fencing and does not touch the current B runtime.

### GREEN

- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":85}`; the test asserts zero authenticated loads and deletion of only A's local draft.
- Compatibility assertions in generation, prompt-optimization, and multi-task UI verifiers were updated to the exact origin-payload call and pass.

### Self-review / concerns

The fallback authenticated load remains available for callers that do not possess an origin response, while both task-creation production paths supply the safe response. No concern known.

## 3. Server-task retry with task-owned assets

### Root cause

Hydrated task assets and newly selected reference-library assets shared the same selection arrays. Retry sent every ID to `/assets/from-reference-library`, although task-owned IDs do not exist in the reference library.

### RED

- `verifyProductCardUi.js` observed the reuse adapter receiving both `asset_task_owned` and `asset_reference`; only the reference ID was valid.

### Minimal fix

- Server-task hydration marks persisted assets with `workspaceAssetSource: "task"`.
- Plan creation partitions task-owned assets from reusable reference assets.
- Only reference assets enter `reuseAssets`; task-owned assets are included directly in the final standard/style asset sets.

### GREEN

- `verifyProductCardUi.js` -> exit 0; retry creates no duplicate task, reuse receives only `asset_reference`, and final standards contain both task-owned and reference assets.
- `verifySuiteWorkspaceState.js` -> exit 0, `{ "ok": true, "cases": 29 }`.

### Self-review / concerns

The marker is introduced only at server-task hydration, so ordinary library selections preserve the existing reuse path. No concern known.

## 4. Restore coordinator attachment after terminal B failure

### Root cause

Activation saved/detached A before loading B. When B failed, the visible A projection could survive while coordinator `activeRef` remained null, so a later A edit was skipped on the next switch.

### RED

- `verifyWorkspaceCoordinator.js` observed `activeRef === null` after terminal B failure; the second A edit was therefore not persisted on switching to C.

### Minimal fix

- Activation captures the previous ref and restores the saved/previous ref after a current, non-aborted load failure.
- The activation reporter now returns whether the previous projection is actually retained. Coordinator restoration is suppressed when terminal suite cleanup navigates/clears the projection or a transient B retry projection owns the UI.
- Existing activation tokens prevent an older failure from restoring A over newer C.

### GREEN

- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":85}`; it asserts A attachment restoration and persistence of the second edit.
- `verifyWorkspaceIsolationUi.js` -> exit 0; suite terminal cleanup remains detached, visible single/precision/SKU A projections retain A, transient prepared B stays detached, and 401 with visible A retains A.

### Self-review / concerns

Restoration is tied to the reporter's observable projection outcome rather than error class alone. Reporter failure remains secondary and defaults to retaining the prior attachment, which is the safe choice when cleanup outcome is unknown and activation tokens still fence newer work. No concern known.

## 5. Single product-card selection captured before first await

### Root cause

`generateSingle()` captured facts/assets before its first await but `prepareProductCardSubmission()` later read the current product-card workspace proxy. Switching A to B during the first save await could therefore submit B's card with A's generation.

### RED

- `verifyProductCardUi.js` switched the current selection from `card_a` to `card_b` after capture and observed the fallback/current read return `card_b` instead of expected `card_a`.

### Minimal fix

- `generateSingle()` captures the selected product-card value before its first await.
- Submission preparation consumes only the captured selection thunk and never rereads the current workspace proxy after the await.

### GREEN

- `verifyProductCardUi.js` -> exit 0; the captured selection remains `card_a` after current workspace changes to `card_b`.
- `verifyGenerationUi.js` -> exit 0, `{ "ok": true, "cases": 97 }`.

### Self-review / concerns

The capture is colocated with the existing immutable prompt/facts/assets capture and precedes `workspaceHandle.update()`. No concern known.

## Directly affected matrix

- `verifyWorkspaceIsolationUi.js` -> exit 0.
- `verifyMultiTaskWorkspaceUi.js` -> exit 0, `{"ok":true,"cases":89}`.
- `verifyPromptOptimizationUi.js` -> exit 0, `{ "ok": true, "cases": 189 }`.
- `verifySuiteWorkspaceState.js` -> exit 0, `{ "ok": true, "cases": 29 }`.
- `verifyGenerationUi.js` -> exit 0, `{ "ok": true, "cases": 97 }`.
- `verifyTaskSubmissionIdempotency.js` -> exit 0, `{"ok":true,"cases":21}`.
- `verifyPromptSuiteGeneration.js` -> exit 0, `{ "ok": true, "cases": 24 }`.
- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":85}`.
- `verifyProductCardUi.js` -> exit 0, `{ "ok": true }`.
- `verifyWorkspaceDrafts.js` -> exit 0, `{"ok":true,"cases":9}`.
- `npm.cmd run encoding:check` -> exit 0, `Encoding check passed.`
- `git diff 3c3074f --check` -> exit 0, no output.

## Full verification

`npm.cmd run verify` passed encoding, suite workspace state, the complete workspace-isolation chain, SKU image prompt/service/HTTP/UI, history selection/download/route/UI, runtime config, stored image upload, generated object persistence, image-processing state, and background-removal provider. It then stopped at the environment-dependent PostgreSQL verifier with exit 1:

`Error: DATABASE_URL is required for PostgreSQL HTTP verification`

The stop occurred in `verify:image-processing-postgres-claim` at `server/scripts/postgresTestDatabase.js:10`; no product assertion failed before that point.

## Files

- `app.js`
- `workspaceCoordinator.js`
- `suiteWorkspaceState.js`
- `productCardUiAdapters.js`
- `promptOptimizationWorkspace.js`
- `server/scripts/verifyWorkspaceCoordinator.js`
- `server/scripts/verifyProductCardUi.js`
- `server/scripts/verifyWorkspaceDrafts.js`
- `server/scripts/verifyWorkspaceIsolationUi.js`
- `server/scripts/verifyGenerationUi.js`
- `server/scripts/verifyMultiTaskWorkspaceUi.js`
- `server/scripts/verifyPromptOptimizationUi.js`

## Overall self-review

- Every production change traces to one of the five residuals or a directly caused compatibility/lifecycle regression.
- Behavior regressions use production exports/runtime/coordinator/adapters and controlled async boundaries; source assertions were changed only where the safe origin task payload necessarily changed the exact production call signature.
- No B-cookie GET of A, task-owned reference reuse, stale A-over-C restore, later-session pagehide DOM read, or post-await product-card proxy read remains in the tested paths.
- No dependencies, APIs, database schema, migrations, or persistent draft format changed.

## Independent review fix round

The first independent read-only review found no Critical issues and five Important issues. All received additional production-path RED/GREEN fixes:

1. **Stop authenticated work immediately after delayed creation.** Promotion now occurs immediately after the single task-create response, before asset or generation requests, and a `sessionExpired` result returns without further network work. Suite plan orchestration awaits the same promotion outcome before uploads/reuse/plan creation. The real `generateSingle` click VM pauses `/api/tasks`, switches A to B before resolving the response, and proves A's draft is removed while post-create A task requests remain zero and B is not replaced.
2. **Capture click-only state on pagehide.** `pagehide` now constructs the active session-bound operation and passes it to `flush`, so it captures even with no pending input/change timer. The real app VM edits local suite A without dispatching input/change, invokes the registered pagehide listener, switches to C, remounts A from the draft store, and observes the click-only edit.
3. **Share the coordinator mutation queue.** Added coordinator `updateDraft()` and routed captured-handle/autosave writes through the same per-draft queue as active saves, promotion, and discard. The deferred regression holds autosave `put`, starts promotion, releases the write, and proves the serialized final deletion leaves no resurrected draft.
4. **Preserve task-owned assets through chooser confirmation.** Reference confirmation now merges retained `workspaceAssetSource: "task"` assets with selected reference-library assets. The real app VM starts with hydrated task + reference selection, opens the real chooser (whose refresh filters IDs to reference assets), confirms, and observes both assets still selected.
5. **Fence stale product-card review by captured owner.** Single generation captures `{ selection, stateKey }` before the first await. Review callbacks use that captured owner and do nothing when its key is no longer current. The real click VM seeds card A through the chooser, pauses the first draft write, switches to B, seeds different card B, resumes A with an archived refresh, and proves B's facts/closed chooser remain unchanged with zero stale task submissions.

Post-review focused matrix:

- `verifyWorkspaceIsolationUi.js` -> exit 0, 124 behavior checks.
- `verifyMultiTaskWorkspaceUi.js` -> exit 0, `{"ok":true,"cases":89}`.
- `verifyPromptOptimizationUi.js` -> exit 0, `{ "ok": true, "cases": 189 }`.
- `verifySuiteWorkspaceState.js` -> exit 0, `{ "ok": true, "cases": 29 }`.
- `verifyGenerationUi.js` -> exit 0, `{ "ok": true, "cases": 97 }`.
- `verifyTaskSubmissionIdempotency.js` -> exit 0, `{"ok":true,"cases":21}`.
- `verifyPromptSuiteGeneration.js` -> exit 0, `{ "ok": true, "cases": 24 }`.
- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":85}`.
- `verifyProductCardUi.js` -> exit 0, `{ "ok": true }`.
- `verifyWorkspaceDrafts.js` -> exit 0, `{"ok":true,"cases":9}`.
- `npm.cmd run encoding:check` -> exit 0, `Encoding check passed.`
- `git diff 3c3074f --check` -> exit 0, no output.

## Remaining concern

Independent re-review found no remaining Critical or Important issues and returned `Ready to merge? Yes`. The final fresh ten-script matrix, encoding check, and `git diff 3c3074f --check` all passed. A fresh `npm.cmd run verify` again passed every check through `verify:background-removal-provider` and stopped only at `verify:image-processing-postgres-claim` with `Error: DATABASE_URL is required for PostgreSQL HTTP verification`. Commit is pending. No product-code concern remains known.

---

## Scoped render-failure attachment re-review fix

A later control-layer scoped review found one Important render-phase sibling of the load-phase attachment fix.

### Root cause and RED

`activate()` restored the previous attachment when `prepareWorkspace()` or `loadWorkspace()` failed, but assigned `activeRef = B` before rendering and its render catch only reported/rethrew. The real coordinator regression activated local A, loaded B successfully, threw during B render, returned `{ retainPreviousAttachment: true }` from the reporter, and observed `activeRef === B` instead of exact A.

Three sibling behavior tests were added before production changed:

- reporter `{ retainPreviousAttachment: false }` must leave the coordinator detached;
- an old B render failure resolving after newer C activation must not restore A over C;
- reporter rejection must preserve the original render error and default to the retained-A attachment rule.

### Minimal fix and GREEN

The render catch now consumes `reportActivationFailure()` exactly like the load catch and, only while its token remains current, restores `save?.ref || previousRef` when the reporter did not explicitly clear the projection; otherwise it sets `activeRef` to null. Existing disposed/token/abort checks fence stale B from newer C.

- `verifyWorkspaceCoordinator.js` -> exit 0, `{"ok":true,"cases":89}`.
- `verifyWorkspaceIsolationUi.js` -> exit 0.
- `verifyMultiTaskWorkspaceUi.js` -> exit 0, `{"ok":true,"cases":89}`.
- `verifyPromptOptimizationUi.js` -> exit 0, `{ "ok": true, "cases": 189 }`.
- `verifyGenerationUi.js` -> exit 0, `{ "ok": true, "cases": 97 }`.

Independent scoped re-review found no Critical, Important, or Minor issues and returned `Ready to merge: Yes`. Fresh coordinator/isolation/multi-task/prompt/generation verification, encoding, and `git diff 609f99f --check` passed. A fresh `npm.cmd run verify` again passed every check through `verify:background-removal-provider` and stopped only at `verify:image-processing-postgres-claim` because `DATABASE_URL` is absent.
