# Final review v3 fix report

Base: `d33aa9df71e6c9d88acea73560f2e168328d32ae`

Scope: the nine Important findings in `final-review-v3-fix-brief.md`. No dependency, schema, migration, or persistence-system changes were made.

## Finding 1 — product-card workspace and auth partition

- RED: `node server/scripts/verifyProductCardUi.js` exited 1 with `TypeError: createProductCardWorkspaceState is not a function`. The new behavior case requires blank B to have no A result, an A chooser owner to expire after switching to B, and a new auth epoch not to recover the old selection.
- Fix: added a small auth-epoch/workspace-ref keyed selection store; all legacy reads route through the active partition, chooser owners capture the immutable key, confirmation writes to that key, and generation-session disposal clears the map and advances the epoch.
- GREEN: `node server/scripts/verifyProductCardUi.js` and `node server/scripts/verifyProductCardSelection.js` both exited 0 with `{ "ok": true }`.

## Finding 2 — session-bound draft flush and drain

- RED: `node server/scripts/verifyWorkspaceCoordinator.js` exited 1: `Session disposal must expose its drain promise` (`actual 'undefined'`).
- Fix: coordinator disposal starts the active save, contains save rejection, and awaits the save/mutation tails. The app captures the old suite/single projection and old draft-store reference before its first await; new-session initialization awaits the old drain.
- GREEN: `node server/scripts/verifyWorkspaceCoordinator.js` exited 0 with 82 cases; final `node server/scripts/verifyMultiTaskWorkspaceUi.js` exited 0 with 89 cases.

## Finding 3 — activity rerenders preserve DOM edits

- RED: `node server/scripts/verifyPromptOptimizationUi.js` exited 1 in `verifyActivityCapturePreservesOtherPromptEdits`: item 2 returned `task_activity_second prompt` instead of `Unsaved second prompt` when item 1 began saving.
- Fix: before any active-partition update can notify/rerender, the workspace synchronizes form values, suite-slot drafts, stage, and every visible prompt-card draft into the owning snapshot.
- GREEN: `node server/scripts/verifyPromptOptimizationUi.js` exited 0 with 189 cases.

## Finding 4 — immutable result-operation ownership

- RED: `node server/scripts/verifyGenerationUi.js` exited 1 with `TypeError: captureWorkspaceOperation is not a function`; the behavior case requires task A/open-token 7 to reject task B/open-token 8.
- Fix: delete, failed retry, and batch revision capture immutable task/open-token identity. Inactive completions may refresh sidebar state but cannot raw-open A or mutate B; batch progress, result, error, and final button/feedback mutations are guarded.
- GREEN: `node server/scripts/verifyGenerationUi.js` exited 0 with 97 cases; `node server/scripts/verifyRevisionBatches.js` exited 0 with 15 cases.

## Finding 5 — session-bound delayed promotion

- RED: `node server/scripts/verifyMultiTaskWorkspaceUi.js` exited 1: `workspace.capturePromotionHandle is not a function` in the A-session capture / B-session delayed-promotion case.
- Fix: the facade captures the origin coordinator and user ID. A late completion may finish against A's coordinator but is fenced from B's active ref and task-list refresh. Prompt planning captures this handle at operation start and never looks up the new coordinator.
- GREEN: final `node server/scripts/verifyMultiTaskWorkspaceUi.js` exited 0 with 89 cases; `node server/scripts/verifyPromptOptimizationUi.js` exited 0 with 189 cases.

## Finding 6 — submission identity end to end and server retry reuse

- RED 1: `node server/scripts/verifySuiteWorkspaceState.js` exited 1: hydrated server snapshot returned `undefined` instead of `submission_server_a`.
- RED 2: `node server/scripts/verifyPromptOptimizationUi.js` exited 1: draft capture returned `undefined` instead of UUID `3d25f350-...`.
- RED 3: `node server/scripts/verifyProductCardUi.js` reused `task_duplicate` instead of `task_existing_retry`.
- RED 4 (self-review hardening): the same adapter suite exited 1 with `Missing expected rejection` for a mismatched existing-task submission identity.
- Fix: preserve `clientSubmissionId` through draft capture and task-detail hydration, bind hydrated `existingTask` into plan input, reuse it instead of reserving another task, and fail closed when its stored submission ID disagrees.
- GREEN: suite state 29 cases, prompt UI 189 cases, product-card UI `{ "ok": true }`, task submission idempotency 21 cases, and workspace drafts 8 cases all exited 0.

## Finding 7 — cross-task latest-plan item exclusion

- RED: `node server/scripts/verifyWorkspaceIsolationHttp.js` exited 1; authenticated task A detail contained malicious `item_cross_task_injection` whose `taskId` was B but `planId` was A's latest plan.
- Fix: latest-plan items now require both `item.taskId === requested task id` and matching `planId`.
- GREEN: authenticated HTTP verifier exited 0 with 65 cases.

## Finding 8 — promptSuite latest-plan scoping and order

- RED: the expanded authenticated HTTP fixture exited 1 because `promptSuite` returned `item_owned_stale` between the two latest-plan items.
- Fix: `promptOptimization` and `promptSuite` consume the same task-owned, latest-plan-only, slot-index-sorted item collection.
- GREEN: HTTP verifier exited 0 with 65 cases; prompt-suite generation exited 0 with 24 cases. The HTTP fixture covers stale exclusion, latest selection, cross-task exclusion, two-item ordering, and identical promptSuite scoping.

## Finding 9 — inactive non-suite terminal activation preserves A

- RED: `node server/scripts/verifyMultiTaskWorkspaceUi.js` exited 1: terminal B changed active A to `null`. The compatibility fixture initially failed for the same obsolete expectation.
- Fix: terminal cleanup clears a projection only when the failed target is the active projection. The active-B/newer-C race remains fenced. Non-suite compatibility cases now preserve A's global ref and DOM; suite preparation/eviction retains its explicit B cleanup.
- GREEN: final multi-task UI exited 0 with 89 cases; `node server/scripts/verifyWorkspaceIsolationUi.js` exited 0.

## Verification

Fresh directly affected matrix, all exit 0:

- product-card UI `{ ok: true }`; product-card selection `{ ok: true }`
- suite workspace state 29; workspace coordinator 82; multi-task workspace UI 89
- authenticated workspace HTTP 65; prompt optimization UI 189; generation UI 97
- revision batches 15; submission idempotency 21; workspace drafts 8; prompt-suite generation 24
- workspace isolation UI exited 0
- exact `verify:multi-task-workspace-http` aggregate exited 0 with 8 suites / 190 cases. Its first final-gate run hit the existing async-generation wait timeout; direct `verifyAsyncGeneration.js` immediately passed 68 cases and the unchanged aggregate rerun passed.

Additional gates:

- `npm.cmd run encoding:check` — exit 0, `Encoding check passed.`
- `git diff d33aa9d --check` — exit 0, no output.
- `npm.cmd run verify` — all checks through `verify:background-removal-provider` passed, including the complete workspace-isolation aggregate. It then stopped at the unrelated environment-gated `verify:image-processing-postgres-claim` with `DATABASE_URL is required for PostgreSQL HTTP verification`. Per the project plan, every directly affected feature verifier was rerun independently and passed.

## Self-review

- Traced each async boundary back to its immutable owner; inactive completions retain backend effects but cannot mutate the current projection.
- Confirmed no new dependency, schema, migration, or alternate persistence layer.
- Checked mutations for wrong task ID, wrong plan ID, stale plan, wrong auth epoch, wrong open token, missing submission ID, and failed-target/active-target inversion.
- Preserved previous discard/save serialization, deletion cleanup, latest-wins rendering, reporter containment, and suite terminal behavior through the focused suites.

## Concerns

- Full-project PostgreSQL verification requires a configured `DATABASE_URL`; it was not available in this environment. This is unrelated to the changed browser/workspace and task-detail paths, and the exact gate/output is recorded above.

## Independent review round

The first read-only review returned no Critical findings and three Important findings:

1. Single-image product-card generation could reread B's mutable DOM and use active-ref update/promotion after A began an awaited refresh.
2. Async session disposal introduced an overlapping-initializer publication race.
3. Product-card data was partitioned, but activation/purge did not refresh the visible source badge or invalidate an A-owned chooser.

All three were resolved before commit:

- A new session-bound draft handle updates/promotes the captured origin. Single generation captures origin ref, facts, identity, image/layout/prompt-source values, and non-product-card assets before its first await, with token-fenced UI publication.
- A latest-auth operation epoch fences initialization; each runtime closes over its own draft store, stale runtimes self-dispose, and disposal clears globals only while it still owns them.
- Suite/single activation and session purge synchronize the visible product-card material summary and close any chooser whose owner key no longer matches.

Review-fix focused GREEN: multi-task workspace UI 89 cases, generation UI 97 cases, prompt optimization UI 189 cases, and product-card UI `{ "ok": true }`.

The second review found two remaining Important details: same-user overlapping initializers needed a fresh epoch per request, and visible source badges needed explicit reconciliation. Both were fixed. The final narrow read-only re-review reported no Critical or Important findings and a **ready to commit** verdict.
