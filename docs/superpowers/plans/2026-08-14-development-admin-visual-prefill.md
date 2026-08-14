# Development Administrator Visual Prefill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a development-only administrator workflow that uses the configured Qwen vision role to prefill visual annotations, focuses human review on exceptions, confirms whole images, and produces an explicitly non-A/B development report.

**Architecture:** Extract the existing OpenAI-compatible structured-vision transport into a reusable contract runner, then add an annotation-specific adapter and a persisted, lease-based batch service. Keep the formal A/B workflow untouched; new administrator-only development routes and UI operate on separate collections and produce a separately labeled report.

**Tech Stack:** Node.js 22, Express 5, PostgreSQL JSONB repository, Undici, existing prompt-role configuration, browser-native JavaScript, existing custom Node verification scripts.

## Global Constraints

- The fast path must require both `NODE_ENV === "development"` and an authenticated `admin` actor on the server.
- Production A/B annotation, signed batches, agreement, and adjudication behavior must remain unchanged.
- Real provider work requires one explicit smoke-call approval followed by a separate remaining-batch approval.
- Automated verification must inject fake model responses and make zero paid calls.
- The default review threshold is confidence `< 0.80`; `unknown`, `not_observable`, `critical`, repaired, anomalous, and required-evidence-without-region values also require review.
- Reports must say `Development validation`, `AI prefill`, `Single human review`, and `Not a blind A/B experiment` and must not expose secrets, raw provider responses, private image URLs, or A/B agreement claims.
- Preserve unrelated local changes. At execution start, use `using-git-worktrees`; the current checkout has user changes in `visualAnnotationWorkspace.js` and `server/scripts/verifyVisualAnnotationInteraction.js`.
- Do not trigger a real provider call until every automated task passes and the user explicitly approves the manual smoke action.

## File map

- Create `server/agents/openaiCompatibleVisionContract.js`: reusable image-plus-JSON-contract transport currently embedded in the product/style analyzer.
- Modify `server/agents/openaiCompatiblePromptVisualAnalyzer.js`: delegate existing product/style calls to the extracted transport without changing their public output.
- Modify `server/agents/promptResponseContracts.js`: register the annotation response envelope and schema version.
- Create `server/agents/visualAnnotationModelAdapter.js`: build the annotation-specific prompt and validate complete ontology results.
- Create `server/services/developmentVisualPrefillPolicy.js`: development/admin guard, review-flag derivation, and public sanitizers.
- Create `server/services/developmentVisualPrefillService.js`: batch lifecycle, idempotent state transitions, leases, confirmations, and report aggregation.
- Create `server/services/developmentVisualPrefillRunner.js`: sequential provider execution and restart recovery.
- Modify `server/repositories/jsonRepository.js`: add `developmentVisualPrefillBatches` and `developmentVisualReports` collections.
- Create `server/routes/developmentVisualPrefill.js`: expose injectable development administrator endpoints.
- Modify `server/index.js`: mount the focused router and recover interrupted development-prefill work on startup.
- Modify `visualAnnotationWorkspace.js`: add administrator fast-path state, requests, progress, exception review, confirmation, and report rendering.
- Modify `styles.css`: style compact progress, exception flags, report labels, and confirmation controls.
- Create focused verification scripts under `server/scripts/` and register them in `package.json`.
- Modify `docs/quality/visual-annotation-workbench-runbook.md`: document the development-only workflow and manual paid smoke boundary.

---

### Task 1: Extract the reusable structured-vision transport

**Files:**
- Create: `server/agents/openaiCompatibleVisionContract.js`
- Modify: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Create: `server/scripts/verifyOpenAiCompatibleVisionContract.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `assetImageBlock(asset)`, `selectPromptFetch(config)`, `runPromptContract(...)`, and prompt-role config fields `provider`, `baseUrl`, `apiKey`, `model`, `path`, `proxyUrl`.
- Produces: `requestStructuredVision({ assets, config, contractName, contractExample, policy, task, validate }) -> Promise<{ data, meta }>`.
- Preserves: `analyzeProductWithConfig(...)` and `analyzeStyleWithConfig(...)` return shapes byte-for-byte for equivalent fake responses.

- [ ] **Step 1: Write the failing transport verification**

Create a deterministic fake fetch that records the request and returns one valid contract response, then assert image blocks, JSON mode, metadata, structure-only repair, and sanitized provider failures:

```js
const assert = require("node:assert/strict");
const { requestStructuredVision } = require("../agents/openaiCompatibleVisionContract");

const calls = [];
const config = {
  provider: "qwen", baseUrl: "https://vision.invalid/v1", apiKey: "test-only",
  model: "vision-test", path: "/chat/completions", proxyUrl: "",
  proxyPreflight: async () => {},
  fetchImpl: async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      model: "vision-test-resolved", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ answer: "ok" }) } }]
    }), { status: 200, headers: { "content-type": "application/json", "x-request-id": "req-1" } });
  }
};
const result = await requestStructuredVision({
  assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
  config, contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" },
  contractExample: { answer: "ok" },
  validate: (value) => {
    assert.deepEqual(value, { answer: "ok" });
    return value;
  }
});
assert.equal(calls[0].body.response_format.type, "json_object");
assert.equal(calls[0].body.messages[1].content[1].type, "image_url");
assert.equal(result.meta.providerRequestId, "req-1");
assert.equal(result.meta.usage.totalTokens, 15);
```

- [ ] **Step 2: Run the new verification and confirm the missing-module failure**

Run: `node server/scripts/verifyOpenAiCompatibleVisionContract.js`

Expected: FAIL with `Cannot find module '../agents/openaiCompatibleVisionContract'`.

- [ ] **Step 3: Extract the minimal transport and delegate existing analyzers**

Move the endpoint construction, image-block creation, fetch/error classification, usage metadata, and one repair attempt from `openaiCompatiblePromptVisualAnalyzer.js` behind this public shape:

```js
async function requestStructuredVision({
  assets, config, contractName, contractExample, policy, task, validate
}) {
  if (!Array.isArray(assets) || !assets.length) {
    throw providerError("Visual analysis requires at least one asset", {
      code: "VALIDATION_ERROR", failureCategory: "validation"
    });
  }
  const instruction = contractInstruction(contractName, contractExample);
  // First request: system policy + instruction, user task + image blocks.
  // Repair request: rawResponse + validation issues, with no image re-analysis.
  return { data: contracted.data, meta: combinedMeta };
}

module.exports = { requestStructuredVision };
```

Keep `PRODUCT_POLICY`, `STYLE_POLICY`, `analyzeProductWithConfig`, and `analyzeStyleWithConfig` in their current module; each calls `requestStructuredVision` with its existing task, validator, and `contractInstruction(contractName)`.

- [ ] **Step 4: Run focused and existing analyzer verification**

Run: `node server/scripts/verifyOpenAiCompatibleVisionContract.js && npm run verify:prompt-visual-provider`

Expected: both commands exit `0`; the existing analyzer contract cases retain their current pass count.

- [ ] **Step 5: Register and commit**

Add `"verify:vision-contract": "node server/scripts/verifyOpenAiCompatibleVisionContract.js"` to `package.json`, then run `npm run verify:vision-contract`.

```powershell
git add package.json server/agents/openaiCompatibleVisionContract.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/scripts/verifyOpenAiCompatibleVisionContract.js
git commit -m "refactor: extract structured vision contract transport"
```

---

### Task 2: Add the annotation model adapter and review policy

**Files:**
- Modify: `server/agents/promptResponseContracts.js`
- Create: `server/agents/visualAnnotationModelAdapter.js`
- Create: `server/services/developmentVisualPrefillPolicy.js`
- Create: `server/scripts/verifyDevelopmentVisualPrefillAdapter.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `requestStructuredVision(...)`, `assertPromptRoleReady("visual_analyzer")`, `validateAnnotationRecord(...)`, and ontology field metadata.
- Produces: `analyzeVisualAnnotation({ asset, sampleId, context, applicableFields }, options?) -> Promise<{ values, provenance, repaired }>`.
- Produces: `reviewFlags({ values, fields, repaired }) -> Array<{ fieldId, reasons }>` and `assertDevelopmentAdmin(actor, env?)`.

- [ ] **Step 1: Write failing adapter and policy cases**

The verification must cover a complete valid result, missing/extra/duplicate fields, invalid value types, confidence bounds, evidence coordinates, and all review reasons:

```js
const fields = [
  { fieldId: "D01.F001", nameZh: "商品类型", dataType: "enum", allowedValues: ["single_product", "set"], evidenceType: "observation", errorSeverity: "major" },
  { fieldId: "D14.F106", nameZh: "AI 伪影与结构错误", dataType: "enum", allowedValues: ["none", "minor", "critical"], evidenceType: "evaluation", errorSeverity: "critical" }
];
const values = [
  { fieldId: "D01.F001", state: "observed", value: "single_product", confidence: 0.79, evidenceRegions: [{ x: 0.1, y: 0.1, width: 0.4, height: 0.4 }], note: "single item" },
  { fieldId: "D14.F106", state: "observed", value: "none", confidence: 0.99, evidenceRegions: [], note: "no artifact" }
];
assert.deepEqual(reviewFlags({ values, fields, repaired: false }), [
  { fieldId: "D01.F001", reasons: ["low_confidence"] },
  { fieldId: "D14.F106", reasons: ["critical"] }
]);
assert.throws(() => assertDevelopmentAdmin({ role: "operator" }, { NODE_ENV: "development" }), /development administrator/i);
assert.throws(() => assertDevelopmentAdmin({ role: "admin" }, { NODE_ENV: "production" }), /development administrator/i);
```

- [ ] **Step 2: Run and verify the expected failures**

Run: `node server/scripts/verifyDevelopmentVisualPrefillAdapter.js`

Expected: FAIL because both new modules are missing.

- [ ] **Step 3: Implement the exact annotation contract**

Build the task with only public ontology metadata and validate the returned field set before returning it:

```js
async function analyzeVisualAnnotation(input, options = {}) {
  const config = options.config || assertPromptRoleReady("visual_analyzer");
  const request = options.requestStructuredVision || requestStructuredVision;
  const result = await request({
    assets: [input.asset], config,
    contractName: "visual_annotation_v2",
    contractExample: { values: input.applicableFields.map(exampleValueForField) },
    policy: ANNOTATION_POLICY,
    task: {
      kind: "visual_annotation",
      sampleId: input.sampleId,
      context: input.context,
      fields: input.applicableFields.map(publicFieldPrompt)
    },
    validate: (payload) => validateModelPayload(payload, input)
  });
  return {
    values: result.data.values,
    repaired: result.meta.attempts.length > 1,
    provenance: sanitizeProvenance(result.meta)
  };
}
```

`validateModelPayload` must require exactly `{ values }` and validate via `validateAnnotationRecord({ sampleId, ontologyVersion, values }, context)`.

Register the reusable envelope so `runPromptContract` can validate and repair it:

```js
visual_annotation_v2: Object.freeze({
  version: "visual_annotation.v2",
  envelopeKey: "visualAnnotation",
  example: { values: [] }
})
```

- [ ] **Step 4: Implement server-derived review flags and guard**

Use stable reason codes and deterministic field order:

```js
const REVIEW_CONFIDENCE_THRESHOLD = 0.80;

function reviewFlags({ values, fields, repaired }) {
  const metadata = new Map(fields.map((field) => [field.fieldId, field]));
  return values.flatMap((entry) => {
    const field = metadata.get(entry.fieldId);
    const reasons = [];
    if (entry.confidence < REVIEW_CONFIDENCE_THRESHOLD) reasons.push("low_confidence");
    if (entry.state === "unknown") reasons.push("unknown");
    if (entry.state === "not_observable") reasons.push("not_observable");
    if (field.errorSeverity === "critical") reasons.push("critical");
    if (repaired) reasons.push("contract_repaired");
    if (entry.state === "observed" && requiresEvidence(field) && !entry.evidenceRegions.length) reasons.push("missing_evidence");
    return reasons.length ? [{ fieldId: entry.fieldId, reasons }] : [];
  });
}

function assertDevelopmentAdmin(actor, env = process.env) {
  if (env.NODE_ENV !== "development" || actor?.role !== "admin") {
    throw createHttpError(403, "DEVELOPMENT_VISUAL_PREFILL_FORBIDDEN", "Development administrator visual prefill is not allowed");
  }
}
```

- [ ] **Step 5: Verify and commit**

Run: `node server/scripts/verifyDevelopmentVisualPrefillAdapter.js && npm run verify:visual-annotation-schema`

Expected: both exit `0`.

```powershell
git add package.json server/agents/promptResponseContracts.js server/agents/visualAnnotationModelAdapter.js server/services/developmentVisualPrefillPolicy.js server/scripts/verifyDevelopmentVisualPrefillAdapter.js
git commit -m "feat: add visual annotation model contract"
```

---

### Task 3: Persist the development batch and implement lifecycle transitions

**Files:**
- Modify: `server/repositories/jsonRepository.js`
- Create: `server/services/developmentVisualPrefillService.js`
- Create: `server/scripts/verifyDevelopmentVisualPrefillService.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: injected `readDatabase`, `updateDatabase`, `appendAuditLog`, `createId`, clock, project service, and `reviewFlags`.
- Produces: `createDevelopmentVisualPrefillService(deps)` with `startSmoke`, `approveRemaining`, `getBatch`, `claimNext`, `completeClaim`, `failClaim`, `retrySample`, `confirmSample`, `bulkConfirmZeroException`, and `createReport`.
- Batch sample shape: `{ sampleId, state, attemptCount, claimId, leaseExpiresAt, modelResult, finalValues, reviewFlags, changedFieldIds, confirmedBy, confirmedAt, failure }`.

- [ ] **Step 1: Write lifecycle tests against an in-memory database**

Use two samples and deterministic IDs/clock. Assert separate smoke and remaining approval, idempotency, lease ownership, expiry recovery, retry, confirmation gates, and audit actions:

```js
const service = createDevelopmentVisualPrefillService({
  readDatabase: async () => db,
  updateDatabase: async (updater) => { db = await updater(db); return db; },
  createId: (prefix) => `${prefix}-${++idCounter}`,
  clock: () => new Date(now),
  projectService
});
const smoke = await service.startSmoke({ projectId: "project-1", actor: admin });
assert.equal(smoke.samples.filter((item) => item.state === "pending").length, 1);
assert.equal(smoke.remainingApprovedAt, undefined);
await assert.rejects(() => service.approveRemaining({ projectId: "project-1", actor: admin }), { code: "DEVELOPMENT_VISUAL_SMOKE_NOT_READY" });
const claim = await service.claimNext({ projectId: "project-1" });
await service.completeClaim({ projectId: "project-1", sampleId: claim.sampleId, claimId: claim.claimId, result: validResult });
const approved = await service.approveRemaining({ projectId: "project-1", actor: admin });
assert.equal(approved.samples.filter((item) => item.state === "pending").length, 1);
```

- [ ] **Step 2: Run and confirm the storage/service failure**

Run: `node server/scripts/verifyDevelopmentVisualPrefillService.js`

Expected: FAIL because the service and collections do not exist.

- [ ] **Step 3: Add normalized collections**

Add both arrays to `emptyDatabase` and `normalizeDatabase`:

```js
developmentVisualPrefillBatches: [],
developmentVisualReports: [],
```

Because PostgreSQL derives collections from `emptyDatabase`, no separate schema migration is required; `ensureDatabase` continues to use the existing `records` table.

- [ ] **Step 4: Implement batch creation, approval, claims, and retries**

Use a 5-minute lease and exact project binding:

```js
const CLAIM_LEASE_MS = 5 * 60 * 1000;

async function claimNext({ projectId }) {
  let claim = null;
  await update((db) => {
    const batch = activeBatch(db, projectId);
    const sample = batch.samples.find((item) => item.state === "pending"
      || (item.state === "running" && Date.parse(item.leaseExpiresAt) <= clockDate(clock).getTime()));
    if (!sample) return db;
    const claimId = id("development_visual_claim");
    claim = { projectId, sampleId: sample.sampleId, claimId };
    return replaceBatch(db, batch.id, updateSample(batch, sample.sampleId, {
      state: "running", claimId,
      leaseExpiresAt: new Date(clockDate(clock).getTime() + CLAIM_LEASE_MS).toISOString(),
      attemptCount: Number(sample.attemptCount || 0) + 1
    }));
  });
  return claim;
}
```

`completeClaim` and `failClaim` must compare `claimId`; stale completions are rejected. `retrySample` accepts only `failed` samples and clears only sanitized failure/claim fields.

- [ ] **Step 5: Implement confirmation and report aggregation**

`confirmSample` validates the complete submitted final record, rejects unresolved flagged fields listed in `resolvedFieldIds`, computes `changedFieldIds` against `modelResult.values`, and atomically records all accepted fields. `bulkConfirmZeroException` requires `{ confirm: true, sampleIds }` and rejects any sample with flags.

`createReport` rejects `pending`, `running`, or ready-but-unconfirmed samples and persists exact labels:

```js
const REPORT_LABELS = [
  "Development validation",
  "AI prefill",
  "Single human review",
  "Not a blind A/B experiment"
];
```

Aggregate field denominators only from confirmed samples; keep failed count separate. Persist provider/model, sanitized failures, token totals when available, latency totals, review reason counts, reviewed field count, accepted field count, changed count, actor, and timestamp.

- [ ] **Step 6: Verify and commit**

Run: `node server/scripts/verifyDevelopmentVisualPrefillService.js && npm run verify:postgres`

Expected: both exit `0`; service verification reports lifecycle, idempotency, confirmation, and report cases passing.

```powershell
git add package.json server/repositories/jsonRepository.js server/services/developmentVisualPrefillService.js server/scripts/verifyDevelopmentVisualPrefillService.js
git commit -m "feat: persist development visual prefill batches"
```

---

### Task 4: Run model work sequentially and recover after restart

**Files:**
- Create: `server/services/developmentVisualPrefillRunner.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyDevelopmentVisualPrefillRunner.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: service `claimNext`, `completeClaim`, `failClaim`; adapter `analyzeVisualAnnotation`; database sample/reference-asset lookup.
- Produces: `createDevelopmentVisualPrefillRunner(deps)` with `wake(projectId)` and `recoverInterruptedBatches()`, plus one exported `developmentVisualPrefillRunner` singleton shared by HTTP and startup recovery.
- Runner concurrency: one in-flight provider call per project and sequential samples within that project.

- [ ] **Step 1: Write failing runner cases**

Inject a fake service with two claims and a fake adapter where the second call fails. Assert first completion, sanitized second failure, no parallel calls, and a later wake retrying only a requeued sample:

```js
let active = 0;
let maxActive = 0;
const analyzeVisualAnnotation = async ({ sampleId }) => {
  active += 1;
  maxActive = Math.max(maxActive, active);
  try {
    if (sampleId === "sample-2") throw Object.assign(new Error("secret upstream body"), { failureCategory: "invalid_response" });
    return validResult;
  } finally { active -= 1; }
};
await runner.wake("project-1");
assert.equal(maxActive, 1);
assert.deepEqual(failures[0], { projectId: "project-1", sampleId: "sample-2", claimId: "claim-2", failure: { category: "invalid_response", retryable: true } });
```

- [ ] **Step 2: Run and verify the missing-runner failure**

Run: `node server/scripts/verifyDevelopmentVisualPrefillRunner.js`

Expected: FAIL because `developmentVisualPrefillRunner.js` does not exist.

- [ ] **Step 3: Implement the wake loop and sanitized failures**

Deduplicate wakes by project and never persist `error.message` or provider payload:

```js
const running = new Map();

function wake(projectId) {
  if (running.has(projectId)) return running.get(projectId);
  const promise = runProject(projectId).finally(() => running.delete(projectId));
  running.set(projectId, promise);
  return promise;
}

async function runProject(projectId) {
  for (;;) {
    const claim = await service.claimNext({ projectId });
    if (!claim) return;
    try {
      const input = await loadInput(claim);
      const result = await analyze(input);
      await service.completeClaim({ ...claim, result });
    } catch (error) {
      await service.failClaim({ ...claim, failure: sanitizeFailure(error) });
    }
  }
}
```

`loadInput` obtains the project sample, its `referenceAsset`, context, and exact applicable fields. It passes the asset object through the existing private-image loader used by `assetImageBlock`; no signed/private URL enters the provider prompt or persisted batch.

- [ ] **Step 4: Recover development batches at server startup**

Export one default runner instance from the module and import that same instance in the route and startup path. Extend `ready` after existing recovery calls:

```js
.then(() => developmentVisualPrefillRunner.recoverInterruptedBatches());
```

Recovery wakes batches with smoke or remaining approval and a `pending` or expired `running` sample. It does not call batches waiting for the second approval.

- [ ] **Step 5: Verify and commit**

Run: `node server/scripts/verifyDevelopmentVisualPrefillRunner.js && npm run verify:visual-annotation-postgres-concurrency`

Expected: both exit `0`.

```powershell
git add package.json server/index.js server/services/developmentVisualPrefillRunner.js server/scripts/verifyDevelopmentVisualPrefillRunner.js
git commit -m "feat: run resumable development visual prefill"
```

---

### Task 5: Expose development administrator HTTP endpoints

**Files:**
- Create: `server/routes/developmentVisualPrefill.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyDevelopmentVisualPrefillHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: policy guard, development service, and runner.
- Produces `createDevelopmentVisualPrefillRouter({ service, runner, env })` and these routes below `/api/visual-annotations/projects/:projectId/development-prefill`:
  - `POST /smoke`
  - `POST /approve-remaining`
  - `GET /`
  - `POST /samples/:sampleId/retry`
  - `PATCH /samples/:sampleId/confirm`
  - `POST /bulk-confirm`
  - `POST /report`
  - `GET /report`

- [ ] **Step 1: Write failing HTTP authorization and lifecycle cases**

Mount the router factory in a small Express test app with injected fake service/runner objects. Assert anonymous `401`, operator `403`, production-mode `403`, admin success, separate approvals, sanitized projections, confirmation, and report labels. Keep one integration assertion that `server/index.js` mounts the router at the canonical path:

```js
const smoke = await request(baseUrl,
  `/api/visual-annotations/projects/${projectId}/development-prefill/smoke`,
  jsonOptions("POST", { confirmPaidCall: true }, adminCookie));
assert.equal(smoke.response.status, 202);

const earlyBatch = await request(baseUrl,
  `/api/visual-annotations/projects/${projectId}/development-prefill/approve-remaining`,
  jsonOptions("POST", { confirmRemainingCalls: true }, adminCookie));
assert.equal(earlyBatch.response.status, 409);

assert.deepEqual(report.payload.data.report.labels, [
  "Development validation", "AI prefill", "Single human review", "Not a blind A/B experiment"
]);
assert.equal(JSON.stringify(report.payload).includes("apiKey"), false);
assert.equal(JSON.stringify(report.payload).includes("rawResponse"), false);
```

- [ ] **Step 2: Run and verify route failures**

Run: `node server/scripts/verifyDevelopmentVisualPrefillHttp.js`

Expected: FAIL with `404` for the new endpoint.

- [ ] **Step 3: Add one route-level development-admin middleware**

```js
function requireDevelopmentAdmin(req, res, next) {
  try {
    assertDevelopmentAdmin(req.currentUser, env);
    next();
  } catch (error) { next(error); }
}
```

Apply both `requireRoleAlways("admin")` and `requireDevelopmentAdmin` to every new route. Require exact booleans `confirmPaidCall === true`, `confirmRemainingCalls === true`, and `confirm === true` for cost/bulk actions.

- [ ] **Step 4: Add sanitized route projections and wake calls**

`POST /smoke` starts or returns the idempotent batch, calls `runner.wake(projectId)` without awaiting the provider completion, and responds `202`. `POST /approve-remaining` validates successful smoke, records approval, wakes the runner, and responds `202`. GET routes return only public batch/report projections. Retry requeues one failed sample and wakes the runner. Export the factory for tests and a default router using the singleton service/runner for `server/index.js`.

- [ ] **Step 5: Verify and commit**

Run: `node server/scripts/verifyDevelopmentVisualPrefillHttp.js && npm run verify:visual-annotation-http && npm run verify:development-security`

Expected: all exit `0`; existing formal routes retain their authorization behavior.

```powershell
git add package.json server/index.js server/routes/developmentVisualPrefill.js server/scripts/verifyDevelopmentVisualPrefillHttp.js
git commit -m "feat: expose development visual prefill API"
```

---

### Task 6: Add exception-first administrator UI

**Files:**
- Modify: `visualAnnotationWorkspace.js`
- Modify: `styles.css`
- Create: `server/scripts/verifyDevelopmentVisualPrefillUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 5 HTTP routes and existing `options.request`/current-user controller conventions.
- Produces: project-level smoke/approval/progress/report controls and an administrator exception-review state isolated from annotator draft state.

- [ ] **Step 1: Write failing DOM-controller verification**

Use the existing fake-root pattern from `verifyVisualAnnotationAdminUi.js`. Assert controls only appear for development-admin capability returned by the API, exact-count confirmations, progress reload, failed-sample retry, exception-only default, View all, and report labels:

```js
assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /测试真实预标注/);
root.dispatch("click", eventTarget("[data-development-prefill-smoke]"));
assert.equal(requests.at(-1).path, `/api/visual-annotations/projects/project-1/development-prefill/smoke`);
assert.deepEqual(requests.at(-1).options.body, { confirmPaidCall: true });

assert.match(reviewHtml, /低置信度/);
assert.doesNotMatch(reviewHtml, /data-development-prefill-field="unflagged-field"/);
controller.setDevelopmentReviewShowAll(true);
assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-field="unflagged-field"/);
assert.match(reportHtml, /Not a blind A\/B experiment/);
```

- [ ] **Step 2: Run and verify missing UI behavior**

Run: `node server/scripts/verifyDevelopmentVisualPrefillUi.js`

Expected: FAIL because the controller does not request or render development prefill.

- [ ] **Step 3: Add isolated controller state and polling**

Add one state object without changing existing `admin`, `participant`, or `adjudication` shapes:

```js
const developmentPrefill = {
  projectId: "", batch: null, report: null,
  selectedSampleId: "", showAll: false,
  pending: new Set(), error: "", pollTimer: null
};
```

Poll only while a selected batch has `pending` or `running` samples; stop polling on identity change, view deactivation, project change, or terminal state. Ignore stale responses using the existing identity/project epoch pattern.

- [ ] **Step 4: Render cost approvals, compact progress, and exceptions**

The project/prefill panel must show:

- **测试真实预标注** with a charge confirmation;
- smoke provider/model, validation, latency, tokens, and remaining call count;
- **批准剩余 N 次调用** with exact-count confirmation;
- ready/running/failed/confirmed counts and retry buttons;
- current image and flagged fields, reason chips, **查看全部**, **确认整张并下一张**;
- **批量确认 N 张无异常图片** with exact sample IDs and `{ confirm: true }`;
- report action and all four report labels.

Use existing field input/render helpers so enum, array, number, string, state, and evidence values remain schema-compatible. Submit complete `values` plus `resolvedFieldIds`, not only changed fields.

- [ ] **Step 5: Add focused styles without redesigning the workbench**

Add only `.development-visual-prefill-*` selectors. Exception cards need visible reason chips and critical emphasis; collapsed accepted fields must remain accessible through the View all control. Preserve existing responsive breakpoints.

- [ ] **Step 6: Verify and commit**

Run: `node server/scripts/verifyDevelopmentVisualPrefillUi.js && npm run verify:visual-annotation-admin-ui && npm run verify:visual-annotation-interaction`

Expected: all exit `0`.

```powershell
git add package.json visualAnnotationWorkspace.js styles.css server/scripts/verifyDevelopmentVisualPrefillUi.js
git commit -m "feat: add administrator visual prefill review UI"
```

---

### Task 7: Document operations and run the complete automated gate

**Files:**
- Modify: `docs/quality/visual-annotation-workbench-runbook.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: all prior verification scripts.
- Produces: one `verify:development-visual-prefill` aggregate command and an operator-safe runbook.

- [ ] **Step 1: Add the aggregate verification command**

```json
"verify:development-visual-prefill": "npm run verify:vision-contract && node server/scripts/verifyDevelopmentVisualPrefillAdapter.js && node server/scripts/verifyDevelopmentVisualPrefillService.js && node server/scripts/verifyDevelopmentVisualPrefillRunner.js && node server/scripts/verifyDevelopmentVisualPrefillHttp.js && node server/scripts/verifyDevelopmentVisualPrefillUi.js"
```

Include it in the main `verify` chain immediately before `verify:visual-annotation-workbench`.

- [ ] **Step 2: Update the runbook with exact boundaries**

Document the development-only admin procedure, two explicit cost approvals, exception rules, retry/resume behavior, whole-image confirmation, report labels, and the prohibition on treating it as A/B evidence. State that automated verification uses mocks and that a real call is never automatic.

- [ ] **Step 3: Run focused automated verification**

Run: `npm run verify:development-visual-prefill`

Expected: exit `0`; every new script reports PASS and no provider request reaches a real host.

- [ ] **Step 4: Run the full visual-annotation and security regression gate**

Run:

```powershell
npm run verify:visual-annotation-workbench
npm run verify:visual-annotation-postgres-concurrency
npm run verify:development-security
npm run encoding:check
```

Expected: all four commands exit `0` with no failures.

- [ ] **Step 5: Inspect the final diff and secret scan**

Run:

```powershell
git diff --check
git diff --stat HEAD~7..HEAD
rg -n "PROMPT_PROVIDER_.*_API_KEY=|Authorization: Bearer|rawResponse|private image URL" server visualAnnotationWorkspace.js docs/quality/visual-annotation-workbench-runbook.md
```

Expected: `git diff --check` exits `0`; matches are only contract/test assertions or prohibitions, never credentials or persisted raw response fields.

- [ ] **Step 6: Commit documentation and aggregate verification**

```powershell
git add package.json docs/quality/visual-annotation-workbench-runbook.md
git commit -m "docs: explain development visual prefill workflow"
```

---

### Task 8: Run one explicitly approved real Qwen smoke test

**Files:**
- No source files should change.
- Runtime data: the existing `test1` development project receives one smoke result only.

**Interfaces:**
- Consumes: the configured `VISUAL_ANALYZER_PROVIDER=qwen`, configured model, administrator session, and Task 5 smoke endpoint.
- Produces: one sanitized observation containing provider/model resolution, contract validity, latency, available usage, and success or sanitized failure category.

- [ ] **Step 1: Reconfirm authority and cost immediately before the call**

Ask the user to approve exactly one real model call against the first non-sensitive `test1` image. Do not infer this approval from earlier design approval if implementation occurred in a later session.

- [ ] **Step 2: Verify configuration without printing secrets**

Use the application's prompt-role readiness function and print only readiness, provider, and model:

```powershell
@'
require('./server/config/env');
const { getPromptRoleReadiness, getPromptRoleConfig } = require('./server/config/promptModelRoles');
const readiness = getPromptRoleReadiness('visual_analyzer');
const config = getPromptRoleConfig('visual_analyzer');
console.log(JSON.stringify({ readiness: readiness.status, provider: config.provider, model: config.model }));
'@ | node -
```

Expected: `{"readiness":"READY","provider":"qwen","model":"..."}` with no base URL, key, proxy, or credential.

- [ ] **Step 3: Trigger exactly one smoke request through the UI or authenticated endpoint**

Use **测试真实预标注** and approve the one-call warning. Do not select **批准剩余 44 次调用**.

- [ ] **Step 4: Record sanitized evidence and decide whether batch approval is safe**

Verify the response reports a schema-valid complete field set, provider/model, latency, and available token usage. If it fails, report only the failure category and stop. If it succeeds, present the projected remaining call count and wait for a new explicit user approval before any batch call.
