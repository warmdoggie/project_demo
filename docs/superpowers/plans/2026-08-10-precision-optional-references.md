# Precision Optional References Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow precision guided edits to run with only the required source image while preserving optional multi-reference behavior.

**Architecture:** Remove the UI-only replacement-reference gate and relax the APIMart guided-edit request contract from two images to one. Keep exact-edit capability checks unchanged and verify both single-image and multi-image request construction through the existing verifier scripts.

**Tech Stack:** Browser JavaScript, Node.js CommonJS provider modules, assertion-based verifier scripts.

## Global Constraints

- The source image remains required.
- Replacement, angle, and layout references remain optional and retain their current roles when supplied.
- `exact_edit` behavior is unchanged.
- Per the user's explicit instruction, skip TDD red/green sequencing; run existing and updated verification after implementation.

---

### Task 1: Relax the guided-edit reference contract

**Files:**
- Modify: `server/providers/apimartPrecisionContract.js:68-77`
- Modify: `server/scripts/verifyPrecisionProvider.js`

**Interfaces:**
- Consumes: `context.referenceImageUrls: string[]`
- Produces: `buildApimartGuidedEditFields(input, context, env)` accepting one or more image URLs and rejecting an empty array.

- [x] Change the minimum guided-edit image count from two to one and update the validation message.
- [x] Add verifier assertions for one-image success, zero-image failure, and unchanged multi-image fields.
- [x] Run `node server/scripts/verifyPrecisionProvider.js` and require exit code 0.

### Task 2: Remove the UI replacement-reference gate

**Files:**
- Modify: `precisionWorkspace.js:462-492`
- Modify: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: the existing `state.sourceAsset`, `state.replacementAssets`, and `state.referenceAssets` collections.
- Produces: `createExactEdit()` requests with empty reference arrays when no optional references were selected.

- [x] Remove only the `object_replacement` preflight that throws when `state.replacementAssets` is empty.
- [x] Make the progress message describe source-only editing when both optional reference collections are empty and multi-reference editing otherwise.
- [x] Add verifier assertions that the old mandatory-reference copy and preflight are absent while source validation remains.
- [x] Run `node server/scripts/verifyPrecisionUi.js` and require exit code 0.

### Task 3: Verify the integrated change

**Files:**
- Verify: `precisionWorkspace.js`
- Verify: `server/providers/apimartPrecisionContract.js`
- Verify: `server/scripts/verifyPrecisionUi.js`
- Verify: `server/scripts/verifyPrecisionProvider.js`

**Interfaces:**
- Consumes: repository verifier commands.
- Produces: fresh test output and a reviewed surgical diff.

- [x] Run `node server/scripts/verifyPrecisionUi.js` (the npm wrapper is blocked by pre-existing conflict markers in `package.json`).
- [x] Run `node server/scripts/verifyProviderContracts.js`, `node server/scripts/verifyPrecisionProvider.js`, and `node server/scripts/verifyPrecisionHttp.js` with an ephemeral test-only artifact authority.
- [x] Run `git diff --check` and inspect `git diff` for unrelated changes.
- [x] Commit only the plan and implementation files after verification succeeds.
