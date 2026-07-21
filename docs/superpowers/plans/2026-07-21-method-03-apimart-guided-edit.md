# Method 03 APIMart Gemini Guided Edit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an explicitly non-strict Gemini multi-reference editing mode and run one guarded APIMart effect test.

**Architecture:** Keep `exact_edit` unchanged and add `guided_edit` as a separate operation mode. Reuse ordered reference-image mapping and async APIMart transport, but omit bbox/mask fields and label all diagnostics and UI results as semantic guidance rather than strict fidelity.

**Tech Stack:** Node.js CommonJS, APIMart asynchronous image API, vanilla browser JavaScript, repository verification scripts.

## Global Constraints

- `guided_edit` must never claim pixel-level or strict region fidelity.
- One real request and one output only; no automatic retry after authentication, credit, validation, or unknown-terminal failures.
- Do not weaken the existing `exact_edit` model gate.
- Do not modify `.env`, commit fixtures, or expose secrets.

---

### Task 1: Add the guided-edit request contract

**Files:**
- Modify: `server/providers/apimartPrecisionContract.js`
- Modify: `server/providers/apimartProvider.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Test: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: `operationMode: "guided_edit"`, source-first assets, role metadata, normalized region and current Gemini model.
- Produces: APIMart body `{ model, prompt, n: 1, size: "1:1", resolution: "1K", image_urls }` without `bbox_list`.

- [ ] Write a failing provider-contract assertion for Gemini guided editing.

```js
expect(body.image_urls.length === 2, "Guided edit sends source and replacement references");
expect(body.bbox_list === undefined, "Guided edit must not claim a strict region field");
expect(body.size === "1:1" && body.resolution === "1K", "Gemini guided edit uses documented fields");
```

- [ ] Run `npm run verify:providers`; expect failure because `guided_edit` is not mapped.
- [ ] Implement the minimal separate request mapping and semantic-region prompt copy.

```js
function buildApimartGuidedEditFields() {
  return { size: "1:1", resolution: "1K" };
}
```

- [ ] Run `npm run verify:providers` and `npm run verify:precision-provider`; expect both to pass.
- [ ] Commit with `git commit -m "feat: add APIMart guided image editing"`.

### Task 2: Label guided results and protect the live runner

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `precisionWorkspace.js`
- Modify: `server/scripts/smokePrecisionProviderLive.js`
- Test: `server/scripts/verifyPrecisionDomain.js`
- Test: `server/scripts/verifyPrecisionUi.js`
- Test: `server/scripts/verifyPrecisionProvider.js`

**Interfaces:**
- Consumes: guided output metadata.
- Produces: `editMode: "guided_edit"`, UI copy “区域仅为语义约束”, and report verdict values `guided_passed`, `guided_failed`, or `manual_review_required`.

- [ ] Add failing domain/UI/guard assertions for guided labels and one-output enforcement.

```js
assert.equal(version.providerDiagnostics.editMode, "guided_edit");
expect(workspace.includes("区域仅为语义约束"), "UI discloses guided editing limits");
```

- [ ] Run the three focused verification commands; expect the new assertions to fail.
- [ ] Implement sanitized guided diagnostics, UI copy, and a `PRECISION_EDIT_MODE=guided_edit` live-runner branch.

```js
const operationMode = env.PRECISION_EDIT_MODE === "guided_edit" ? "guided_edit" : "exact_edit";
```

- [ ] Run focused tests; expect all to pass.
- [ ] Commit with `git commit -m "feat: label guided precision results"`.

### Task 3: Run one real Gemini edit and verify the result

**Files:**
- Modify: `README.md`
- Runtime artifacts: isolated temporary directory only.

**Interfaces:**
- Consumes: the two existing synthetic PNG fixtures and current configured Gemini model.
- Produces: one output plus a sanitized report containing provider, model family, elapsed time, storage type, upstream task ID, and guided visual verdict.

- [ ] Run `npm run verify`; expect all offline gates to pass without external requests.
- [ ] Perform a configured/MISSING-only readiness check and confirm the configured model belongs to the Gemini image family.

```json
{"ready":true,"editMode":"guided_edit","modelFamily":"gemini","requestedCount":1}
```

- [ ] Run `npm run smoke:precision-provider-live` once with `PRECISION_EDIT_MODE=guided_edit` and `PRECISION_LIVE_CONFIRMED=true`.
- [ ] Do not retry any terminal failure; on success inspect source/output side-by-side and record the guided verdict.
- [ ] Run `npm run verify` again; expect all offline gates to pass.
- [ ] Document the observed result and commit reusable code/docs only; never commit generated images or reports.
