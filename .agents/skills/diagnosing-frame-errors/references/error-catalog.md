# FRAME Error Catalog

Search by the visible message first, then by module, workflow, status code, or symptom. Treat every entry as versioned evidence, not a substitute for reproducing the current failure.

**Workspace lifecycle**

## `草稿未保存：context.isCurrent is not a function`

- Module: `app.js`, `workspaceCoordinator.js`
- Trigger: Open, create, or switch to a generation workspace through `workspaceCoordinator.activate`, especially a local suite draft.
- Error signature: `TypeError: context.isCurrent is not a function`
- Misleading wrapper: Local-draft activation wraps the underlying render exception as `草稿未保存：...`; the draft write is not necessarily the failing operation.
- Root cause: `renderWorkspace` consumes a required `context.isCurrent()` lifecycle guard. Commit `f1b005b7` added it to activation and refresh contexts, but the activation path lost the field during the `eb3c79e` lifecycle rewrite while the refresh path retained it.
- Fix: Restore `isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted` at the activation context producer. Do not hide the contract violation with optional chaining at the consumer.
- Regression test: `verifyActivationRenderContextTracksCurrentWorkspace` in `server/scripts/verifyWorkspaceCoordinator.js` proves the callback exists, is true for the active render, and becomes false after a later activation.
- Verification: `npm run verify:workspace-coordinator`; `npm run verify:multi-task-workspace-ui`; `npm run encoding:check`
- Evidence: `f1b005b7`, `eb3c79e`, `5cd344a`
- Confirmed: `2026-08-15`
- Supersedes: None

## `render target failed` leaves attachment on the failed workspace

- Module: `workspaceCoordinator.js`
- Trigger: Save the previous workspace successfully, attach the target, then throw while rendering the target.
- Error signature: After render rejection, `getActiveRef()` identifies the failed target or loses the retained previous draft attachment.
- Misleading wrapper: None
- Root cause: The render-error path reported the failure but did not restore coordinator attachment according to the reporter's `retainPreviousAttachment` result.
- Fix: After reporting the active render failure, restore `save.ref || previousRef` unless the reporter explicitly returns `retainPreviousAttachment: false`; stale failures must not overwrite a newer activation.
- Regression test: Render-failure attachment, detachment, stale-failure, and reporter-rejection cases in `server/scripts/verifyWorkspaceCoordinator.js`.
- Verification: `npm run verify:workspace-coordinator`
- Evidence: `8031caa`
- Confirmed: `2026-08-15`
- Supersedes: None

**Image uploads**

## `Image file extension and declared MIME type do not agree`

- Module: `server/middleware/validateImageUpload.js`, Prompt workspace task-asset upload
- Trigger: Choose a supported local image whose filename extension differs from the browser-declared MIME type, then click `智能生成套图 Prompt`.
- Error signature: HTTP `400` with code `VALIDATION_ERROR` and message `Image file extension and declared MIME type do not agree`.
- Misleading wrapper: The Prompt workspace displays the upload validation message beside the generation action even though no Prompt model request has started.
- Root cause: `validateImageFile` compared the untrusted filename extension with the browser-declared MIME type before reading the image bytes, so a valid supported image was rejected before the authoritative `file-type` and `sharp` checks.
- Fix: Require a supported filename extension, detect the actual format from magic bytes, and use the detected MIME type and extension as authoritative while retaining decode, size, and pixel-limit checks.
- Regression test: `validationCases` in `server/scripts/verifyStoredImageUpload.js` submits PNG bytes as `pixel.jpg` with both `image/png` and `image/jpeg` browser declarations and expects normalized PNG metadata; unsupported-extension and invalid-byte cases remain rejected.
- Verification: `npm.cmd run verify:stored-image-upload`; `npm.cmd run verify:multi-upload`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run encoding:check`
- Evidence: Inspected working-tree evidence recorded the exact error before the repair and `23`, `53`, and `189` passing verifier cases after the repair.
- Confirmed: `2026-08-15`
- Supersedes: None

**History downloads**

## Selected history images download only once or compete for navigation

- Module: `app.js`, `historySelection.js`
- Trigger: Select multiple history images and start a batch download.
- Error signature: Only one selected file is saved, later downloads replace earlier navigation, or one failed record prevents independent later saves.
- Misleading wrapper: UI copy may say multiple downloads were initiated even when repeated `window.location.assign` calls competed for a single page navigation.
- Root cause: A sequential loop invoked navigation for every record, but navigation is shared page state rather than an independent file-save operation.
- Fix: Fetch each protected attachment with credentials, convert each successful response to a Blob, and create/click/revoke a separate object URL for every record. Continue after non-auth failures and stop on `401`.
- Regression test: `server/scripts/verifyHistorySelection.js` checks independent fetch/save behavior and partial failure; `server/scripts/verifyHistoryUi.js` checks Blob download wiring and rejects navigation-based batching.
- Verification: `npm run verify:history-selection`; `npm run verify:history-ui`
- Evidence: `b701636`, `9021d12`
- Confirmed: `2026-08-15`
- Supersedes: None

**Workspace metrics**

## Older or previous-identity adoption metrics overwrite the current workspace

- Module: `workspaceRefreshCoordinator.js`, `app.js`
- Trigger: Overlap workspace refreshes or change the signed-in identity while a metrics request is pending.
- Error signature: Stale generated/adopted counts appear after a newer refresh, logout, or user/role switch; a failed refresh can leave old counts visible.
- Misleading wrapper: None
- Root cause: Async refresh results were applied without checking both request generation and the identity that issued the request, and failure/identity changes did not consistently reset metrics.
- Fix: Capture a monotonically increasing generation plus identity key for each refresh; apply success or failure only while both remain current, invalidate on identity changes, and reset metrics before loads and current failures.
- Regression test: `server/scripts/verifyGenerationAdoptionMetricsUi.js` covers identity drift, failed refresh reset, and older-response suppression.
- Verification: `npm run verify:generation-adoption-metrics-ui`; `npm run verify:workspace-ui`
- Evidence: `656a2c9`
- Confirmed: `2026-08-15`
- Supersedes: None
