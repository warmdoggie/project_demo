# Prompt Model Contract and Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce versioned prompt-model output contracts, repair one schema-invalid response safely, and expose durable prompt execution audit logs in the API and workspace.

**Architecture:** Provider agents will use shared contract and diagnostic helpers while retaining strict domain validators. The prompt optimization service will persist one execution with independently traceable stages and append sanitized global audit events; the workspace will render those executions as an expandable timeline.

**Tech Stack:** Node.js CommonJS, Express 5, native `crypto`, existing JSON/PostgreSQL storage repository, browser JavaScript, existing script-based verification suite.

## Global Constraints

- Keep strict semantic validators as the release boundary; do not silently accept missing or invented product facts.
- Permit exactly one schema-repair attempt, and do not repair authentication, network, timeout, rate-limit, or incomplete-response failures.
- Persist at most 4,000 UTF-8 characters of sanitized provider response preview plus a SHA-256 hash of the complete response.
- Never persist API keys, Authorization values, request headers, image data URLs, or Base64 image content.
- Keep legacy `analysisRuns`, `planningRuns`, and `agentRun` readable; new executions use `promptExecutions`.
- The default verification suite must not make a paid provider request.

---

## File Structure

- Create `server/agents/promptResponseContracts.js`: versioned contract definitions, instructions, envelope normalization, and contract lookup.
- Create `server/services/promptModelDiagnostics.js`: response redaction, preview truncation, hashing, validation-issue normalization, and safe provider failure metadata.
- Create `server/agents/promptContractRunner.js`: parse, validate, audit-attempt metadata, and one schema-only repair cycle.
- Create `server/services/promptExecutionRun.js`: pure constructors and reducers for execution/stage records and global audit metadata.
- Modify `server/agents/visualIrValidator.js`: emit stable structured schema issue details.
- Modify `server/agents/apimartPromptVisualAnalyzer.js`: send the Product/Style IR contract and invoke the shared contract runner.
- Modify `server/agents/apimartPromptCopyAgent.js`: send the copy contract and invoke the shared contract runner.
- Modify `server/agents/apimartTemuPromptAgent.js`: send the Creative IR contract and invoke the shared contract runner.
- Modify `server/services/promptOptimizationService.js`: create and persist executions, stage outcomes, audit entries, compiler/gate provenance, and traceable API errors.
- Modify `promptOptimizationWorkspace.js`: render prompt execution timeline and expand the latest failure.
- Modify `app.js`: preserve safe API error `details` for execution/stage trace navigation.
- Modify `index.html` and `styles.css`: add and style the run-log panel.
- Modify `server/index.js`: retain safe server-side structured error logging while avoiding duplicate credential-bearing output.
- Create `server/scripts/verifyPromptModelDiagnostics.js`: diagnostic security and hashing contract.
- Create `server/scripts/verifyPromptContractRunner.js`: contract parsing and repair behavior.
- Modify `server/scripts/verifyPromptVisualAnalyzerProvider.js`, `verifyPromptCopyAgent.js`, `verifyPromptAgentProvider.js`, `verifyPromptOptimization.js`, `verifyHttpApi.js`, and `verifyPromptOptimizationUi.js`: integration and UI coverage.
- Modify `package.json`: register new verification scripts in `npm run verify`.

---

### Task 1: Safe Prompt Model Diagnostics

**Files:**
- Create: `server/services/promptModelDiagnostics.js`
- Create: `server/scripts/verifyPromptModelDiagnostics.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `sanitizeResponsePreview(raw, maxChars = 4000)`, `hashRawResponse(raw)`, `validationIssues(error)`, and `createPromptFailureDiagnostic(error, context)`.
- Consumes: native `crypto` only.

- [ ] **Step 1: Write the failing diagnostic contract test**

```js
const {
  createPromptFailureDiagnostic,
  hashRawResponse,
  sanitizeResponsePreview,
  validationIssues
} = require("../services/promptModelDiagnostics");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const secretPayload = JSON.stringify({
  authorization: "Bearer secret-token",
  apiKey: "sk-secret",
  image_url: { url: "data:image/png;base64,AAAA" },
  productVisualIr: { productCount: 1 }
});
const preview = sanitizeResponsePreview(secretPayload, 4000);
expect(!preview.includes("secret-token") && !preview.includes("sk-secret"), "Credentials are redacted");
expect(!preview.includes("base64,AAAA"), "Image data is removed");
expect(preview.includes("productVisualIr"), "Useful response structure remains visible");
expect(hashRawResponse("same") === hashRawResponse("same"), "Response hashes are stable");
expect(hashRawResponse("same") !== hashRawResponse("different"), "Response hashes identify changed output");

const issueError = Object.assign(new Error("invalid schema"), {
  code: "VALIDATION_ERROR",
  details: { field: "productVisualIr", missing: ["geometry"], unknown: ["shape"] }
});
expect(validationIssues(issueError)[0].issueType === "missing", "Missing fields become structured issues");
expect(validationIssues(issueError)[1].issueType === "unknown", "Unknown fields become structured issues");

const diagnostic = createPromptFailureDiagnostic(issueError, {
  provider: "apimart", model: "qwen3.7-plus", stage: "product_visual_analysis", rawResponse: secretPayload
});
expect(diagnostic.failureCategory === "validation", "Schema errors are categorized");
expect(diagnostic.responsePreview === preview, "Safe preview is persisted");
expect(diagnostic.responseHash.length === 64, "SHA-256 hash is persisted");
console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
```

- [ ] **Step 2: Run the test and verify RED**

Run: `node server/scripts/verifyPromptModelDiagnostics.js`

Expected: FAIL with `Cannot find module '../services/promptModelDiagnostics'`.

- [ ] **Step 3: Implement the diagnostic helper**

```js
const crypto = require("crypto");

function rawText(value) {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

function sanitizeResponsePreview(raw, maxChars = 4000) {
  return rawText(raw)
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(/("?(?:api[_-]?key|authorization|token|secret)"?\s*:\s*")[^"]*/gi, "$1[REDACTED]")
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "[REDACTED_IMAGE_DATA]")
    .slice(0, maxChars);
}

function hashRawResponse(raw) {
  return crypto.createHash("sha256").update(rawText(raw)).digest("hex");
}

function validationIssues(error) {
  const details = error?.details || {};
  const issues = [];
  for (const field of details.missing || []) issues.push({ field: `${details.field}.${field}`, issueType: "missing" });
  for (const field of details.unknown || []) issues.push({ field: `${details.field}.${field}`, issueType: "unknown" });
  if (!issues.length && details.field) issues.push({ field: details.field, issueType: "invalid_value" });
  return issues;
}

function createPromptFailureDiagnostic(error, context = {}) {
  const statusCode = Number(error?.statusCode || error?.status) || undefined;
  const diagnostic = {
    stage: context.stage || "unknown",
    provider: error?.provider || context.provider || "unknown",
    model: error?.model || context.model || "unknown",
    failureCategory: error?.failureCategory || (error?.code === "VALIDATION_ERROR" ? "validation" : "unknown"),
    errorCode: error?.code || "PROMPT_MODEL_FAILED",
    errorMessage: sanitizeResponsePreview(error?.message || "Prompt model failed", 1000),
    validationIssues: validationIssues(error)
  };
  if (statusCode) diagnostic.statusCode = statusCode;
  if (context.rawResponse !== undefined) {
    diagnostic.responsePreview = sanitizeResponsePreview(context.rawResponse);
    diagnostic.responseHash = hashRawResponse(context.rawResponse);
  }
  return diagnostic;
}

module.exports = { createPromptFailureDiagnostic, hashRawResponse, sanitizeResponsePreview, validationIssues };
```

- [ ] **Step 4: Register and run the verification**

Add `"verify:prompt-model-diagnostics": "node server/scripts/verifyPromptModelDiagnostics.js"` to `scripts`, and insert it before provider integration checks in `verify`.

Run: `npm run verify:prompt-model-diagnostics`

Expected: PASS with `{ "ok": true, "cases": 9 }` and no credential text in output.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/services/promptModelDiagnostics.js server/scripts/verifyPromptModelDiagnostics.js
git commit -m "feat: sanitize prompt model diagnostics"
```

---

### Task 2: Versioned Output Contracts and Structured Validator Issues

**Files:**
- Create: `server/agents/promptResponseContracts.js`
- Modify: `server/agents/visualIrValidator.js`
- Modify: `server/agents/creativeIrValidator.js`
- Modify: `server/agents/apimartPromptCopyAgent.js`
- Modify: `server/scripts/verifyPromptVisualIr.js`
- Modify: `server/scripts/verifyPromptCopyAgent.js`

**Interfaces:**
- Produces: `getPromptContract(name)`, `contractInstruction(name)`, and `unwrapContractEnvelope(name, value)`.
- Produces validator errors with `details.issues[]` while retaining legacy `field`, `missing`, and `unknown` details.

- [ ] **Step 1: Add failing contract and issue assertions**

Add assertions that:

```js
const { contractInstruction, getPromptContract, unwrapContractEnvelope } = require("../agents/promptResponseContracts");
const productContract = getPromptContract("product_visual_ir");
expect(productContract.version === "product_visual_ir.v1", "Product contract is versioned");
expect(contractInstruction("product_visual_ir").includes("identityAnchors"), "Contract instruction names exact fields");
expect(unwrapContractEnvelope("product_visual_ir", { productVisualIr: product }).productCount === 1, "Known envelope is normalized");
expect(unwrapContractEnvelope("product_visual_ir", { result: product }).result === product, "Unknown envelopes remain visible to validation");
```

Update the invalid-schema assertion to require:

```js
expect(error.details.issues.some((issue) => issue.issueType === "missing" && issue.field.endsWith("geometry")), "Missing field issue is structured");
expect(error.details.issues.some((issue) => issue.issueType === "unknown" && issue.field.endsWith("shape")), "Unknown field issue is structured");
```

- [ ] **Step 2: Run tests and verify RED**

Run: `npm run verify:prompt-visual-ir && npm run verify:prompt-copy-agent`

Expected: FAIL because `promptResponseContracts.js` and structured `issues` do not exist.

- [ ] **Step 3: Implement contract definitions**

Define frozen contracts with exact examples. The Product IR contract must expose:

```js
{
  version: "product_visual_ir.v1",
  envelopeKey: "productVisualIr",
  example: {
    productCount: 1,
    geometry: { containerShape: "observed shape", capShape: "observed cap or none", proportions: "observed proportions" },
    materials: [],
    colors: [{ role: "primary", value: "observed color", confidence: 0.8 }],
    identityAnchors: [{ type: "logo", value: "observed text", assetId: "supplied asset id", evidenceRegion: [0.1, 0.1, 0.9, 0.9], confidence: 0.8 }],
    uncertainties: []
  }
}
```

Define `style_ir` with root keys `sourceType`, `composition`, `camera`, `lighting`, `palette`, `materials`, `typography`, `graphicMotifs`, `sourceAssetIds`, and `excludedIdentity`, including every nested key currently enforced by `validateStyleIr()`. Define `copy_suggestions` as `{ items: [{ claimId, copyId, text }] }`. Define `creative_ir` as `{ items: [...] }`, where each item includes every exact root and nested key enforced by `validateCreativeItem()`; generate its example from the selected slot and `getSlotSkill()` so requested slot IDs and allowlisted enum values are valid. `contractInstruction()` must serialize the generated example and explicitly say: “Return exactly these keys; do not add commentary or Markdown.”

- [ ] **Step 4: Add structured issues without weakening validation**

Change each `exactKeys()` failure to include:

```js
const issues = [
  ...missing.map((key) => ({ field: `${field}.${key}`, issueType: "missing" })),
  ...unknown.map((key) => ({ field: `${field}.${key}`, issueType: "unknown" }))
];
fail(`${field} has an invalid schema`, { field, unknown, missing, issues });
```

Keep all existing exact-key and semantic checks.

- [ ] **Step 5: Run tests and verify GREEN**

Run: `npm run verify:prompt-visual-ir && npm run verify:prompt-copy-agent && npm run verify:prompt-agent-provider`

Expected: all existing cases plus new contract cases PASS.

- [ ] **Step 6: Commit**

```powershell
git add server/agents/promptResponseContracts.js server/agents/visualIrValidator.js server/agents/creativeIrValidator.js server/agents/apimartPromptCopyAgent.js server/scripts/verifyPromptVisualIr.js server/scripts/verifyPromptCopyAgent.js
git commit -m "feat: define prompt response contracts"
```

---

### Task 3: Shared One-Repair Contract Runner

**Files:**
- Create: `server/agents/promptContractRunner.js`
- Create: `server/scripts/verifyPromptContractRunner.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `unwrapContractEnvelope(contractName, parsed)`, domain `validate(value)` callback, and provider `repair({ rawResponse, issues, contractInstruction })` callback.
- Produces: `runPromptContract({ contractName, rawContent, validate, repair }) -> { data, attempts }`.

- [ ] **Step 1: Write failing runner tests**

Cover these exact behaviors:

```js
const { runPromptContract } = require("../agents/promptContractRunner");

const valid = await runPromptContract({
  contractName: "product_visual_ir",
  rawContent: JSON.stringify(product),
  validate: (value) => validateProductVisualIr(value, assets)
});
expect(valid.attempts.length === 1 && valid.data.productCount === 1, "Valid output uses one attempt");

let repairCalls = 0;
const repaired = await runPromptContract({
  contractName: "product_visual_ir",
  rawContent: JSON.stringify({ ...product, shape: "round" }),
  validate: (value) => validateProductVisualIr(value, assets),
  repair: async ({ issues }) => {
    repairCalls += 1;
    expect(issues.some((issue) => issue.issueType === "unknown"), "Repair receives exact issues");
    return JSON.stringify(product);
  }
});
expect(repairCalls === 1 && repaired.attempts.length === 2, "Schema failure repairs once");

await expectReject(() => runPromptContract({
  contractName: "product_visual_ir",
  rawContent: "{}",
  validate: (value) => validateProductVisualIr(value, assets),
  repair: async () => "{}"
}), "VALIDATION_ERROR", "Second invalid response stops");
```

Also assert that invalid JSON can repair once, while an error carrying `failureCategory: "authentication"` is rethrown without repair.

- [ ] **Step 2: Run test and verify RED**

Run: `node server/scripts/verifyPromptContractRunner.js`

Expected: FAIL with missing module.

- [ ] **Step 3: Implement the runner**

The implementation must:

```js
async function runPromptContract({ contractName, rawContent, validate, repair }) {
  const attempts = [];
  let content = String(rawContent || "");
  for (let attemptNumber = 1; attemptNumber <= 2; attemptNumber += 1) {
    try {
      const parsed = JSON.parse(content.replace(/^```json\s*/i, "").replace(/```$/i, "").trim());
      const data = validate(unwrapContractEnvelope(contractName, parsed));
      attempts.push(successAttempt(attemptNumber, content));
      return { data, attempts };
    } catch (error) {
      const diagnostic = failedAttempt(attemptNumber, content, error);
      attempts.push(diagnostic);
      const repairable = ["VALIDATION_ERROR", "INVALID_JSON"].includes(diagnostic.errorCode);
      if (!repairable || attemptNumber === 2 || typeof repair !== "function") {
        error.promptAttempts = attempts;
        error.rawResponse = content;
        throw error;
      }
      content = await repair({
        rawResponse: sanitizeResponsePreview(content),
        issues: diagnostic.validationIssues,
        contractInstruction: contractInstruction(contractName)
      });
    }
  }
}
```

Represent JSON parse failures with a local `INVALID_JSON` error containing no raw secret material in its message.

- [ ] **Step 4: Register and run verification**

Add `verify:prompt-contract-runner` to `package.json` and the aggregate `verify` command.

Run: `npm run verify:prompt-contract-runner`

Expected: PASS with valid, repaired, double-failure, JSON, and non-repairable cases.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/agents/promptContractRunner.js server/scripts/verifyPromptContractRunner.js
git commit -m "feat: repair prompt schema responses once"
```

---

### Task 4: Apply Contracts to APIMart Prompt Roles

**Files:**
- Modify: `server/agents/apimartPromptVisualAnalyzer.js`
- Modify: `server/agents/apimartPromptCopyAgent.js`
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/scripts/verifyPromptVisualAnalyzerProvider.js`
- Modify: `server/scripts/verifyPromptCopyAgent.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Consumes: `runPromptContract()`, `contractInstruction()`, and existing strict validators.
- Produces: provider results with `meta.contractVersion` and `meta.attempts`; thrown errors retain `promptAttempts`, provider/model/status/request ID, and safe raw response.

- [ ] **Step 1: Add failing provider assertions**

For each provider test, capture both first and repair request bodies and assert:

```js
expect(first.body.messages[0].content.includes("product_visual_ir.v1"), "Visual request sends contract version");
expect(result.meta.contractVersion === "product_visual_ir.v1", "Result retains contract provenance");
expect(result.meta.attempts.length === 2 && repairCalls === 1, "Invalid response is repaired once");
expect(repair.body.messages.at(-1).content.includes("unknown"), "Repair request contains schema differences");
```

Add a provider 403 case and assert only one HTTP call occurs.

- [ ] **Step 2: Run provider tests and verify RED**

Run: `npm run verify:prompt-visual-provider && npm run verify:prompt-copy-agent && npm run verify:prompt-agent-provider`

Expected: FAIL because requests do not yet send versioned contracts or repair metadata.

- [ ] **Step 3: Add a reusable completion-attempt function inside each provider file**

The attempt function accepts `messages` and returns:

```js
{
  rawContent: String(choice.message?.content || ""),
  providerMeta: {
    provider: "apimart",
    requestedModel: config.model,
    resolvedModel: data?.model || config.model,
    providerLatencyMs: Date.now() - startedAt,
    usage: usageMeta(data?.usage),
    finishReason: choice.finish_reason,
    providerRequestId: response.headers?.get?.("x-request-id") || payload?.request_id || null
  }
}
```

Provider errors must attach `provider`, `model`, `statusCode`, and `providerRequestId` before throwing.

- [ ] **Step 4: Send exact contracts and wire one repair attempt**

For Product IR, call:

```js
const contractName = "product_visual_ir";
const first = await requestCompletion([
  { role: "system", content: `${PRODUCT_POLICY} ${contractInstruction(contractName)}` },
  { role: "user", content: productMultimodalContent }
]);
const contracted = await runPromptContract({
  contractName,
  rawContent: first.rawContent,
  validate: (value) => validateProductVisualIr(value, assets),
  repair: ({ rawResponse, issues, contractInstruction: instruction }) => requestCompletion([
    { role: "system", content: `${PRODUCT_POLICY} Repair structure only. ${instruction}` },
    { role: "user", content: JSON.stringify({ rawResponse, issues }) }
  ]).then((result) => result.rawContent)
});
```

Use equivalent role-specific calls for Style IR, Copy Suggestions, and Creative IR. Repair requests for visual IR do not resend images because they repair structure only and may not add observations.

- [ ] **Step 5: Run provider tests and verify GREEN**

Run: `npm run verify:prompt-visual-provider && npm run verify:prompt-copy-agent && npm run verify:prompt-agent-provider`

Expected: all tests PASS; 403/authentication cases make one request; schema cases make two requests maximum.

- [ ] **Step 6: Commit**

```powershell
git add server/agents/apimartPromptVisualAnalyzer.js server/agents/apimartPromptCopyAgent.js server/agents/apimartTemuPromptAgent.js server/scripts/verifyPromptVisualAnalyzerProvider.js server/scripts/verifyPromptCopyAgent.js server/scripts/verifyPromptAgentProvider.js
git commit -m "feat: enforce prompt model contracts"
```

---

### Task 5: Persist Unified Prompt Executions and Audit Events

**Files:**
- Create: `server/services/promptExecutionRun.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/promptPlanningRun.js`
- Modify: `server/scripts/verifyPromptOptimization.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Produces: `createExecution()`, `createStageRun()`, `succeedStage()`, `failStage()`, `executionAuditEntries()`.
- Adds `plan.promptExecutions[]` and error details `{ executionId, stageRunId, stage, failureCategory, validationIssues }`.

- [ ] **Step 1: Add failing execution persistence tests**

Extend `verifyPromptOptimization.js` to assert:

```js
expect(analyzed.plan.promptExecutions[0].kind === "analysis", "Analysis creates a unified execution");
expect(analyzed.plan.promptExecutions[0].stages.map((stage) => stage.stage).sort().join(",") === "copy_suggestions,product_visual_analysis,style_analysis", "Parallel stages remain independent");
expect(analyzed.plan.promptExecutions[0].stages.every((stage) => stage.status === "succeeded"), "Successful stages are persisted");
expect(database.auditLogs.some((entry) => entry.action === "prompt_execution.started"), "Execution start is globally audited");
expect(database.auditLogs.some((entry) => entry.action === "prompt_stage.succeeded"), "Stage success is globally audited");
```

Inject one failing analyzer with structured `promptAttempts`, then assert the failed plan retains completed sibling stages, response preview/hash, and a `prompt_stage.failed` audit. Assert no serialized audit metadata contains `Bearer`, `sk-`, `data:image`, or long Base64 text.

- [ ] **Step 2: Run tests and verify RED**

Run: `npm run verify:prompt-optimization && npm run verify:http`

Expected: FAIL because `promptExecutions` and prompt stage audit actions are absent.

- [ ] **Step 3: Implement pure execution constructors**

Use this stable shape:

```js
{
  id: createId("prompt_execution"),
  kind: "analysis" | "planning",
  status: "started" | "succeeded" | "failed",
  startedAt,
  completedAt: null,
  stages: [{
    id: createId("prompt_stage"),
    stage,
    role,
    status,
    startedAt,
    completedAt,
    elapsedMs,
    provider,
    requestedModel,
    resolvedModel,
    contractVersion,
    attempts,
    validationIssues,
    responsePreview,
    responseHash,
    errorCode,
    errorMessage
  }]
}
```

Only include bounded sanitized diagnostics returned by `promptModelDiagnostics`.

- [ ] **Step 4: Replace opaque `Promise.all` failure handling with settled stage outcomes**

Start and persist the execution before provider calls. Run product/style/copy in parallel using named wrappers and `Promise.allSettled`. Build one stage record per result. If any stage fails:

```js
const failure = failedStages[0];
const traceable = createHttpError(400, failure.errorCode, failure.errorMessage, {
  executionId: execution.id,
  stageRunId: failure.id,
  stage: failure.stage,
  failureCategory: failure.failureCategory,
  validationIssues: failure.validationIssues
});
throw traceable;
```

Persist all sibling outcomes and append global audit entries in the same database update before throwing.

- [ ] **Step 5: Add planning, compiler, and quality-gate stages**

In `generatePlanItems()`, create a planning execution with:

- `creative_planning` for provider output or deterministic skip.
- `prompt_compilation` with compiler/catalog versions and fingerprints.
- `prompt_quality_gate` with gate result and elapsed time.

Preserve `planningRuns` and `agentRun` as compatibility projections from the new execution.

- [ ] **Step 6: Return execution traces through plan detail and errors**

Ensure `GET /api/prompt-optimizations/:id` includes `promptExecutions`. Extend HTTP tests to assert a failed analyze response contains `executionId`, `stageRunId`, and `stage`, then retrieve the plan and match those IDs.

- [ ] **Step 7: Run tests and verify GREEN**

Run: `npm run verify:prompt-optimization && npm run verify:http && npm run verify:prompt-golden-set`

Expected: all tests PASS; legacy run assertions remain green; new audit records contain no secrets.

- [ ] **Step 8: Commit**

```powershell
git add server/services/promptExecutionRun.js server/services/promptOptimizationService.js server/services/promptPlanningRun.js server/scripts/verifyPromptOptimization.js server/scripts/verifyHttpApi.js
git commit -m "feat: audit prompt executions by stage"
```

---

### Task 6: Prompt Run Log Workspace UI

**Files:**
- Modify: `app.js`
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: `plan.promptExecutions[]` and traceable API error details.
- Produces: `renderPromptExecutionLog(plan, focusStageRunId)`.

- [ ] **Step 1: Add failing UI source assertions**

Require the workspace to contain:

```js
expect(index.includes('id="temuPromptRunLog"'), "Workspace contains prompt run log");
expect(workspace.includes("renderPromptExecutionLog"), "Workspace renders execution timeline");
expect(workspace.includes("responsePreview"), "Workspace exposes sanitized response preview");
expect(workspace.includes("validationIssues"), "Workspace exposes schema differences");
expect(workspace.includes("stageRunId"), "Failed API response can focus the matching stage");
expect(app.includes("error.details = payload?.error?.details"), "API client preserves safe trace details");
```

- [ ] **Step 2: Run UI test and verify RED**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL because the run-log panel and renderer do not exist.

- [ ] **Step 3: Add accessible timeline markup**

Add below `#temuAgentRun`:

```html
<section class="temu-prompt-run-log" id="temuPromptRunLog" aria-labelledby="temuPromptRunLogTitle">
  <header><h3 id="temuPromptRunLogTitle">提示词运行日志</h3><span id="temuPromptRunSummary">尚未运行</span></header>
  <div id="temuPromptRunTimeline"></div>
</section>
```

- [ ] **Step 4: Implement timeline rendering**

Render newest executions first. Each stage uses a `<details>` element; failed stages and `focusStageRunId` are open by default. The summary includes translated stage name, status, model/component, duration, and attempts. The expanded body includes contract version, validation issue list, response preview in `<pre>`, response hash, provider request ID, execution ID, and stage-run ID.

All dynamic values must pass through the existing `escape()` helper.

- [ ] **Step 5: Render logs on success and failure**

In `app.js`, copy safe structured details onto the thrown browser error:

```js
error.details = payload?.error?.details;
```

After create/analyze/review/generate responses, call `renderPromptExecutionLog(plan)`. In an analyze failure, fetch the plan detail using the current plan ID and call:

```js
renderPromptExecutionLog(detail.plan, error.details?.stageRunId);
```

Keep the user-facing short error message above the form.

- [ ] **Step 6: Add timeline styling**

Use existing workspace colors and status data attributes. Ensure response previews wrap, have a maximum height with scrolling, and remain readable at mobile widths. Do not add a new frontend dependency.

- [ ] **Step 7: Run UI verification**

Run: `npm run verify:prompt-optimization-ui && npm run verify:ui-v2`

Expected: PASS with no missing selectors or unsafe unescaped response output.

- [ ] **Step 8: Commit**

```powershell
git add app.js index.html styles.css promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: display prompt execution audit timeline"
```

---

### Task 7: Error Logging, Compatibility, and Full Release Verification

**Files:**
- Modify: `server/index.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyPromptAgentLive.js`
- Modify: `.env.example`
- Modify: `docs/superpowers/specs/2026-07-20-prompt-model-contract-audit-design.md` only if implementation reveals a documented contract correction.

**Interfaces:**
- Consumes: traceable structured errors and new execution records.
- Produces: safe terminal diagnostics and an opt-in live smoke report without raw credentials or images.

- [ ] **Step 1: Add failing safe-error assertions**

Extend HTTP verification so a schema failure response includes trace IDs and validation issues but excludes response preview unless the authenticated user is authorized to read the plan. Confirm global `/api/audit-logs` remains admin-only.

- [ ] **Step 2: Run HTTP tests and verify RED if behavior is missing**

Run: `npm run verify:http`

Expected: FAIL only on missing safe-error behavior; if already green from Task 5, record that the requirement is already satisfied and do not duplicate implementation.

- [ ] **Step 3: Finalize structured server logging**

Log one bounded object per API failure:

```js
console.error("API error", {
  method: req.method,
  path: req.path,
  status: err.status || 500,
  code: err.code || "INTERNAL_ERROR",
  message: sanitizeResponsePreview(err.message || "Unexpected server error", 1000),
  executionId: err.details?.executionId,
  stageRunId: err.details?.stageRunId,
  stage: err.details?.stage
});
```

Do not print full stacks for provider validation failures. Preserve stacks for unknown internal errors in development only.

- [ ] **Step 4: Update the opt-in live smoke output**

Make `verifyPromptAgentLive.js` print provider/model, contract version, attempt count, latency, usage availability, response hash, and success/failure category. It must not print the prompt payload, API key, Authorization header, image data, or response preview.

- [ ] **Step 5: Document role models and audit behavior**

Keep `.env.example` role variables and add:

```env
PROMPT_RESPONSE_PREVIEW_MAX_CHARS=4000
PROMPT_SCHEMA_REPAIR_ATTEMPTS=1
```

Validation must reject values other than exactly `1` for repair attempts in this release, preventing accidental retry-cost expansion.

- [ ] **Step 6: Run focused verification**

Run:

```powershell
npm run encoding:check
npm run verify:prompt-model-diagnostics
npm run verify:prompt-contract-runner
npm run verify:prompt-visual-ir
npm run verify:prompt-visual-provider
npm run verify:prompt-copy-agent
npm run verify:prompt-agent-provider
npm run verify:prompt-optimization
npm run verify:prompt-optimization-ui
npm run verify:http
```

Expected: every command exits 0; output contains no API key or Authorization value.

- [ ] **Step 7: Run the complete release gate**

Run: `npm run verify`

Expected: every configured verification suite exits 0.

- [ ] **Step 8: Perform one optional live APIMart smoke test only with explicit user approval**

Run: `npm run verify:prompt-agent-live`

Expected: sanitized success output for the configured model, or a traceable categorized failure with no secret/output payload. Skip this step when approval is not granted.

- [ ] **Step 9: Commit**

```powershell
git add .env.example server/index.js server/scripts/verifyHttpApi.js server/scripts/verifyPromptAgentLive.js package.json
git commit -m "test: gate prompt contracts and audit trail"
```

---

## Final Acceptance Checklist

- [ ] A `productVisualIr` schema mismatch lists exact missing, unknown, or invalid paths.
- [ ] A schema-invalid response receives one and only one structural repair attempt.
- [ ] Provider/auth/network failures never trigger schema repair.
- [ ] Product, style, copy, planning, compiler, and quality stages are independently traceable.
- [ ] Failed parallel analysis retains successful sibling-stage evidence.
- [ ] API errors include execution and stage-run identifiers.
- [ ] The workspace displays current and historical prompt run logs.
- [ ] Stored and displayed diagnostics contain no credentials or image Base64.
- [ ] Legacy plans remain readable.
- [ ] `npm run verify` passes.
