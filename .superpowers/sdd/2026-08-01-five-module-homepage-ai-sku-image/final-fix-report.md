# Final Fix Report: Five-Module Homepage and AI SKU Image

## Outcome

Implemented the final review wave without changing the established architecture or PostgreSQL production validation:

- History normalization now keeps `sku_image` and `imageType`; history metadata renders `AI SKU 图 · 产品质地` for `sku` and `AI SKU 图 · 模特妆效` for `model`. Existing suite, single, and revision labels are unchanged.
- A group becomes ready only when its latest poll reports `succeeded` with exactly two versions. Partial, failed, short, or oversized results stay retryable and show `已生成 X/2，请重新生成`.
- Generation and regeneration synchronously clear only the requested groups' job, versions, assets, and selections before the request starts. Unaffected groups remain intact.
- Selection and save require a ready, current, two-version group. The server additionally requires each selected version to belong to the latest task-and-image-type generation job and to a succeeded two-version job.
- Save now has a guarded `saving` phase and monotonic token. It captures the input revision, task, and selected IDs; rejects duplicates; ignores stale success/failure; preserves selections on current failure; and applies success only to the current save.
- Repeated prepare synchronously clears both groups and selections and invalidates generation/save tokens before task creation.
- Each generating group renders exactly two skeleton placeholders. Selected candidate buttons retain native keyboard behavior and `aria-pressed`, and now include a visible, scoped checkmark.

## Root causes

1. `backendHistoryItemToRecord()` explicitly reduced every non-suite workflow to `single`, while neither history normalizer carried `imageType`.
2. The controller treated every terminal status except literal `failed` as ready and never checked version cardinality.
3. `runKinds()` cleared requested selections but left the old group job, versions, and assets visible during the new request.
4. `save()` had no phase or request identity, so duplicate and stale callbacks could mutate current state.
5. `prepare()` invalidated generation callbacks but did not clear visible group state or invalidate save callbacks.
6. `selectSkuImageResults()` checked only same-task ownership and type cardinality, not latest-job ownership or job completeness.
7. The renderer had no generating placeholders or selected checkmark element.

## TDD evidence

### History workflow and result labels

RED command:

```text
npm.cmd run verify:history-ui
```

RED output (exit 1):

```text
Error: Backend history keeps the sku_image workflow instead of coercing it to single
```

GREEN output (exit 0):

```json
{
  "ok": true,
  "cases": 18
}
```

The added source-contract coverage checks both normalizers, both `imageType` assignments, the two required labels, and the render call that supplies `record.imageType`.

### Exact-two readiness, retryability, and immediate regeneration clearing

RED command:

```text
npm.cmd run verify:sku-image-ui
```

RED output (exit 1) from a `partial_failed` one-version poll:

```text
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

'ready' !== 'failed'
```

GREEN output after the group-state and renderer fix (exit 0):

```json
{
  "ok": true,
  "cases": 91
}
```

The focused cases verify that a one-version partial group reports `已生成 1/2`, cannot be selected or saved, and sends no selection PATCH. A deferred regeneration verifies that the requested texture group is empty immediately while the ready model group and its selection remain unchanged. Static UI assertions verify exactly two skeletons, scoped skeleton CSS, checkmark markup, and selected-state checkmark CSS.

### Guarded save and repeated prepare

RED command:

```text
npm.cmd run verify:sku-image-ui
```

RED output (exit 1) from the current-save-failure state assertion:

```text
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

'saved' !== 'ready'
```

GREEN output after the lifecycle guard (exit 0):

```json
{
  "ok": true,
  "cases": 111
}
```

The focused cases prove:

- a duplicate save is rejected while exactly one PATCH is in flight;
- a current save failure returns to a retryable phase and preserves both selections;
- file replacement during save makes the old success stale;
- repeated prepare during save makes the old failure stale;
- a later current texture-only save succeeds;
- starting prepare clears both groups/selections synchronously;
- an earlier regeneration result cannot repopulate the new task.

### Server latest-job and complete-group boundary

RED command:

```text
npm.cmd run verify:sku-image-service
```

RED output (exit 1):

```text
AssertionError [ERR_ASSERTION]: Missing expected rejection.
expected: /latest generation/i
```

GREEN output (exit 0):

```json
{
  "ok": true,
  "cases": 19
}
```

The service verifier completes an older texture job, creates a newer texture job, and proves the older version is rejected immediately. It then completes the newer two-version job and proves texture-only selection succeeds. A persisted one-version `partial_failed` job is also rejected at the server save boundary.

## Final verification

All requested non-PostgreSQL checks were run from the final worktree state:

| Command | Result |
| --- | --- |
| `npm.cmd run verify:sku-image-prompt` | PASS — 12 cases |
| `npm.cmd run verify:sku-image-service` | PASS — 19 cases |
| `npm.cmd run verify:sku-image-http` | PASS — 12 cases |
| `npm.cmd run verify:sku-image-ui` | PASS — 111 cases |
| `npm.cmd run verify:history-ui` | PASS — 18 cases |
| `npm.cmd run verify:generation-ui` | PASS — 78 cases |
| `npm.cmd run verify:ui-v2` | PASS — 37 cases |
| `npm.cmd run encoding:check` | PASS |
| JavaScript `node --check` for all changed JS files | PASS |
| `git diff --check` | PASS |

PostgreSQL-dependent evidence:

```text
DATABASE_URL=unset
npm.cmd run verify:http
Error: DATABASE_URL is required for PostgreSQL HTTP verification
```

The unchanged root command was also run:

```text
npm.cmd --silent run verify
```

It passed encoding, SKU prompt/service/HTTP/UI, history selection/download/download-route/UI, runtime config, image-processing state, and background-removal provider checks. It then stopped at the first PostgreSQL-dependent check with:

```text
Error: DATABASE_URL is required for PostgreSQL HTTP verification
at ...verifyImageProcessingPostgresClaim.js
```

No production PostgreSQL validation or storage fallback was altered.

## Self-review

- Requirement trace: every changed production line maps to history preservation, exact-two group readiness, synchronous invalidation, save lifecycle, latest-job server validation, or the two requested visual details.
- State integrity: requested groups are cleared atomically before the network request; stale prepare, generation, and save callbacks cannot update a replacement/newer task; current save failures do not clear selections.
- Server defense: client checks are duplicated only at the persistence boundary where they are required for trust. The server rejects historical same-task versions, queued/failed/partial latest jobs, and latest groups not containing exactly two current versions.
- Compatibility: existing workflow labels and unaffected result groups are preserved. Texture-only saving remains supported; model remains optional.
- Accessibility: candidates remain native buttons with keyboard behavior and `aria-pressed`; the decorative checkmark and skeletons are hidden from assistive technology.
- Test quality: controller tests assert observable state and emitted requests; service coverage uses the real JSON-backed services, generation runner, and persistence boundary. External network/provider behavior remains mocked as in the existing verification architecture.
- Scope: no dependency, schema, route, global style, or unrelated refactor was introduced.
- Worktree hygiene: `package-lock.json` was pre-existing setup noise and was neither edited for this wave nor included in the intended stage set.

## Files in the fix wave

- `app.js`
- `skuImageWorkspace.js`
- `styles.css`
- `server/services/skuImageService.js`
- `server/scripts/verifyHistoryUi.js`
- `server/scripts/verifySkuImageService.js`
- `server/scripts/verifySkuImageUi.js`
- `.superpowers/sdd/2026-08-01-five-module-homepage-ai-sku-image/final-fix-report.md`

## Concerns

- `DATABASE_URL` is unavailable, so `verify:http` and the PostgreSQL-dependent remainder of the root suite cannot run in this environment. Their production validation remains unchanged.
- Live browser QA was not available without the configured PostgreSQL application backend; the requested visual contract is covered by focused renderer/markup/CSS assertions.
