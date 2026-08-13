# Hide Precision Source History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep precision input source versions available to the edit workflow while excluding them from saved-history listing and downloads.

**Architecture:** Preserve source versions in `generatedVersions`, but mark newly registered external sources unsaved. Centralize saved-history eligibility in `historyService` so list and exact lookup consistently reject legacy external source versions.

**Tech Stack:** Node.js CommonJS services, file-backed verification fixtures, npm scripts.

## Global Constraints

- Do not delete or migrate existing precision source versions.
- Do not change saved-history UI layout or copy.
- Keep generated outputs and manual delivery versions eligible under existing rules.
- Use a failing regression test before production changes.

---

### Task 1: Define source-version history behavior

**Files:**
- Modify: `server/scripts/verifyHistoryDownload.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`

**Interfaces:**
- Consumes: `historyService.listHistory(filters, actor)`, `historyDownloadService.getDownload(versionId, options)`, `precisionWorkflowService.registerSourceVersion(itemId, input, actor)`.
- Produces: Regression assertions for legacy and newly registered external source versions.

- [ ] **Step 1: Add a legacy external-source fixture and assertions**

Add an asset and an `isSaved: true`, `sourceType: "external"` version to `verifyHistoryDownload.js`. Assert its ID is absent from `listHistory` and `getDownload` returns 404.

- [ ] **Step 2: Assert new source versions are unsaved**

In `verifyPrecisionDomain.js`, after `registerSourceVersion`, assert `sourceVersion.isSaved === false` while retaining the existing version-chain assertions.

- [ ] **Step 3: Run tests to verify RED**

Run: `npm run verify:history-download`

Expected: FAIL because the legacy external source is present in history.

Run: `npm run verify:precision-domain`

Expected: FAIL because new source versions currently have `isSaved: true`.

### Task 2: Implement consistent history eligibility

**Files:**
- Modify: `server/services/historyService.js`
- Modify: `server/services/precisionWorkflowService.js`

**Interfaces:**
- Consumes: generated-version fields `status`, `isSaved`, and `sourceType`.
- Produces: A private `isSavedHistoryVersion(version)` predicate used by exact and list queries; source registration with `isSaved: false`.

- [ ] **Step 1: Add the minimal shared predicate**

Implement `isSavedHistoryVersion(version)` returning true only when status is not `deleted`, `isSaved` is not false, and `sourceType` is not `external`. Use it in both `getSavedHistoryItem` and `listHistory`.

- [ ] **Step 2: Correct new source-version persistence**

Allow `registerVersion` options to specify saved state and pass `isSaved: false` from `registerSourceVersion`, while leaving manual versions saved.

- [ ] **Step 3: Run targeted tests to verify GREEN**

Run: `npm run verify:history-download && npm run verify:precision-domain`

Expected: Both commands PASS.

### Task 3: Verify related behavior

**Files:**
- No production changes expected.

**Interfaces:**
- Consumes: Existing history, precision HTTP, revision-batch, and async-generation verification scripts.
- Produces: Evidence that source filtering does not remove generated or manual results.

- [ ] **Step 1: Run related regression tests**

Run: `npm run verify:history-download-route && npm run verify:history-ui && npm run verify:precision-http && npm run verify:revision-batches && npm run verify:async-generation`

Expected: All commands PASS.

- [ ] **Step 2: Inspect the surgical diff**

Run: `git diff --check && git diff -- server/services/historyService.js server/services/precisionWorkflowService.js server/scripts/verifyHistoryDownload.js server/scripts/verifyPrecisionDomain.js`

Expected: No whitespace errors; every change maps to source-history eligibility.
