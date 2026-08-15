# Task 3 implementer report

## Scope

Replaced the default `visualResearch` owner experience with the direct visual-analysis controller. The advanced visual-research module remains present for its isolated regression coverage; strict annotation remains the separate admin-only view.

## RED evidence

`node server/scripts/verifyDirectVisualAnalysisUi.js` initially failed at `directVisualAnalysisWorkspace.js should exist`.

## GREEN evidence

- `npm.cmd run verify:direct-visual-analysis-ui` — 2 thumbnails, 9 report sections, explicit-confirmation retry.
- `npm.cmd run verify:direct-visual-analysis` — 22 cases; exactly one analyzer transport call.
- `npm.cmd run verify:direct-visual-analysis-http` — 10 cases.
- `npm.cmd run verify:visual-research-ui` — existing advanced module isolation regression passed; only its default app-binding assertion was updated to the direct controller.
- `npm.cmd run verify:visual-annotation-ui` — passed.
- `npm.cmd run encoding:check` and `git diff --check` — passed.

## Self-review

The controller retains only page input/output state, sends analysis only after a displayed quote and an explicit confirmation, and retries by returning to the quote step. Uploads are chunked at the existing eight-file endpoint limit while the page accepts up to twelve selected assets.

## Fix round 1 — quote snapshots and capacity errors

### RED evidence

`npm.cmd run verify:direct-visual-analysis-ui` failed with `a stale quote is ignored after asset or question mutation`: resolving a deferred quote after an asset reorder and question edit still populated the confirmation panel.

### GREEN evidence

- `npm.cmd run verify:direct-visual-analysis-ui` — `ok: true`; the controller verifier now covers deferred-quote invalidation, question invalidation, exact quoted analyze payload, and a visible 13th-image rejection that preserves twelve selected assets.
- `npm.cmd run verify:direct-visual-analysis`, `verify:direct-visual-analysis-http`, `verify:visual-research-ui`, `verify:visual-annotation-ui`, and `encoding:check` — all passed.
- `git diff --check` — passed.

### Files and commit

Behavioral coverage: `server/scripts/verifyDirectVisualAnalysisUi.js`. The controller now tracks the active quote token and immutable quoted payload outside its page state, invalidating both on any asset/order/question mutation. Capacity checks return a rendered page error instead of throwing. Commit: `fix: bind direct visual analysis quotes to inputs`.
