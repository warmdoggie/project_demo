# APIMart Auditable Generation Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make APIMart generation success, failure, timeout, upstream task identity, elapsed time, output storage, and download fallback auditable in generation jobs without exposing secrets.

**Architecture:** Keep the existing synchronous Express service flow and shared `generateWithConfig` transport. Add a small provider telemetry module, enrich the shared transport with additive `providerRun` results/errors, and persist only a sanitized summary in `generationService`; verify provider behavior and persistence through isolated scripts using fake HTTP responses and temporary JSON storage.

**Tech Stack:** Node.js CommonJS, Express, built-in `fetch`, existing JSON/SQLite repository abstraction, script-based assertions.

## Global Constraints

- Target Provider is APIMart; do not refactor Gemini or OpenAI behavior beyond additive shared transport metadata.
- Do not modify `.env`, log API keys, Authorization headers, full upstream responses, base64 images, or sensitive asset contents.
- Offline tests must never access the real APIMart service.
- A real smoke test may run only after `npm run verify` passes, must request exactly 1 low-quality square image with no reference assets, and must not be retried automatically after either success or failure.
- Download failure with a valid external image URL remains a successful output and records `downloadError`.
- Do not add queues, automatic retry expansion, deduplication, concurrency limits, or cost quotas in this plan.

---

## File Map

- Create `server/providers/providerTelemetry.js`: create/sanitize Provider run summaries and classify failures.
- Modify `server/providers/openaiProvider.js`: capture HTTP status, upstream task ID/status, elapsed time, output/download summaries, and attach telemetry to results/errors.
- Modify `server/providers/apimartProvider.js`: pass the explicit APIMart provider identity and model into the shared transport.
- Modify `server/services/generationService.js`: persist sanitized `providerRun` on succeeded/failed jobs and audit records.
- Create `server/scripts/verifyApimartLifecycle.js`: six zero-cost Provider lifecycle cases.
- Create `server/scripts/verifyProviderPersistence.js`: isolated success/failure persistence cases through real services and repository code.
- Modify `package.json`: add both verification scripts to `npm run verify`.
- Modify `PROVIDER_INTEGRATION_RUNBOOK.md`: document telemetry fields and the one-call smoke gate.
- Modify `PROJECT_ROADMAP.md`, `task_plan.md`, and `progress.md`: record completion evidence only after verification.

---

### Task 1: Provider telemetry primitives

**Files:**
- Create: `server/providers/providerTelemetry.js`
- Create: `server/scripts/verifyApimartLifecycle.js`

**Interfaces:**
- Produces: `classifyProviderFailure(error): string`
- Produces: `createProviderRun(input): object`
- Produces: `attachProviderRun(error, input): Error`
- Consumes: ordinary `Error` objects with optional `statusCode`, `upstreamTaskId`, and `providerStatus` properties.

- [ ] **Step 1: Write the failing telemetry assertions**

Start `server/scripts/verifyApimartLifecycle.js` with direct unit assertions before any HTTP lifecycle cases:

```js
const { classifyProviderFailure, createProviderRun, attachProviderRun } = require("../providers/providerTelemetry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const rateLimitError = Object.assign(new Error("quota exceeded"), { statusCode: 429 });
expect(classifyProviderFailure(rateLimitError) === "rate_limit", "429 must be rate_limit");
expect(classifyProviderFailure(new Error("did not finish before timeout")) === "timeout", "poll timeout must be timeout");

const run = createProviderRun({
  provider: "apimart",
  model: "test-model",
  elapsedMs: 12.8,
  outputCount: 1,
  storageTypes: ["external", "external"],
  downloadErrorCount: 1
});
expect(run.elapsedMs === 13, "elapsedMs must be a non-negative integer");
expect(JSON.stringify(run.storageTypes) === JSON.stringify(["external"]), "storageTypes must be unique");

const attached = attachProviderRun(rateLimitError, { provider: "apimart", model: "test-model" });
expect(attached.providerRun.failureCategory === "rate_limit", "attached errors must carry a category");
expect(!JSON.stringify(attached.providerRun).includes("quota exceeded"), "providerRun must not copy raw error messages");
```

- [ ] **Step 2: Run the script and verify RED**

Run: `node server/scripts/verifyApimartLifecycle.js`

Expected: FAIL with `Cannot find module '../providers/providerTelemetry'`.

- [ ] **Step 3: Implement the minimal telemetry module**

Create `server/providers/providerTelemetry.js`:

```js
const FAILURE_CATEGORIES = new Set([
  "configuration",
  "authentication",
  "rate_limit",
  "timeout",
  "upstream",
  "invalid_response",
  "download"
]);

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function classifyProviderFailure(error = {}) {
  const explicit = normalizeString(error.failureCategory);
  if (FAILURE_CATEGORIES.has(explicit)) return explicit;

  const statusCode = Number(error.statusCode);
  const message = normalizeString(error.message).toLowerCase();
  if (statusCode === 401 || statusCode === 403) return "authentication";
  if (statusCode === 429) return "rate_limit";
  if (statusCode >= 500) return "upstream";
  if (/required|full url|configuration|api key/.test(message)) return "configuration";
  if (/timeout|timed out|did not finish|abort/.test(message)) return "timeout";
  if (/download/.test(message)) return "download";
  if (/without images|no generated images|unsupported image payload|invalid response/.test(message)) return "invalid_response";
  return "upstream";
}

function createProviderRun(input = {}) {
  const run = {
    provider: normalizeString(input.provider) || "unknown",
    model: normalizeString(input.model) || "provider-default",
    elapsedMs: Math.max(0, Math.round(Number(input.elapsedMs) || 0)),
    outputCount: Math.max(0, Math.floor(Number(input.outputCount) || 0)),
    storageTypes: [...new Set((Array.isArray(input.storageTypes) ? input.storageTypes : [])
      .map(normalizeString)
      .filter((value) => value === "local" || value === "external"))],
    downloadErrorCount: Math.max(0, Math.floor(Number(input.downloadErrorCount) || 0))
  };

  const upstreamTaskId = normalizeString(input.upstreamTaskId);
  const providerStatus = normalizeString(input.providerStatus);
  const failureCategory = normalizeString(input.failureCategory);
  if (upstreamTaskId) run.upstreamTaskId = upstreamTaskId;
  if (providerStatus) run.providerStatus = providerStatus;
  if (FAILURE_CATEGORIES.has(failureCategory)) run.failureCategory = failureCategory;
  return run;
}

function attachProviderRun(error, input = {}) {
  const target = error instanceof Error ? error : new Error("Provider request failed");
  target.providerRun = createProviderRun({
    ...input,
    failureCategory: classifyProviderFailure(target)
  });
  return target;
}

module.exports = { attachProviderRun, classifyProviderFailure, createProviderRun };
```

- [ ] **Step 4: Run the script and verify GREEN**

Run: `node server/scripts/verifyApimartLifecycle.js`

Expected: exit 0 with no assertion error.

- [ ] **Step 5: Commit the telemetry primitive**

```powershell
git add server/providers/providerTelemetry.js server/scripts/verifyApimartLifecycle.js
git commit -m "feat: add provider run telemetry primitives"
```

---

### Task 2: APIMart direct and asynchronous lifecycle telemetry

**Files:**
- Modify: `server/providers/openaiProvider.js`
- Modify: `server/providers/apimartProvider.js`
- Modify: `server/scripts/verifyApimartLifecycle.js`

**Interfaces:**
- Consumes: `attachProviderRun` and `createProviderRun` from Task 1.
- Produces: `generateWithConfig(input, config) -> { outputs, providerRun }`.
- Produces on rejection: `Error` with sanitized `error.providerRun`.

- [ ] **Step 1: Add six failing lifecycle cases**

Extend `verifyApimartLifecycle.js` with a `jsonResponse` helper and sequential fake `global.fetch` scenarios. Set:

```js
process.env.APIMART_API_KEY = "contract-key";
process.env.APIMART_BASE_URL = "https://api.example.test/v1";
process.env.APIMART_IMAGE_MODEL = "contract-image-model";
process.env.APIMART_DOWNLOAD_IMAGES = "false";
process.env.APIMART_TASK_POLL_ATTEMPTS = "1";
process.env.APIMART_TASK_POLL_INTERVAL_MS = "1";
```

Assert these exact outcomes:

```js
expect(direct.providerRun.provider === "apimart", "direct success must identify APIMart");
expect(direct.providerRun.outputCount === 1, "direct success must count outputs");
expect(asyncResult.providerRun.upstreamTaskId === "task-123", "async success must retain task ID");
expect(asyncResult.providerRun.providerStatus === "succeeded", "async success must retain terminal status");
expect(asyncFailure.providerRun.failureCategory === "upstream", "failed async task must be upstream");
expect(asyncFailure.providerRun.upstreamTaskId === "task-failed", "failed async task must retain task ID");
expect(timeoutFailure.providerRun.failureCategory === "timeout", "poll exhaustion must be timeout");
expect(rateFailure.providerRun.failureCategory === "rate_limit", "HTTP 429 must be rate_limit");
expect(downloadFallback.outputs[0].storageType === "external", "download failure must preserve external output");
expect(downloadFallback.providerRun.downloadErrorCount === 1, "download failure must be summarized");
```

For the download case, set `APIMART_DOWNLOAD_IMAGES="true"`; return a direct external URL from the generation POST and return HTTP 503 when that URL is fetched.

- [ ] **Step 2: Run the script and verify RED**

Run: `node server/scripts/verifyApimartLifecycle.js`

Expected: FAIL first at `direct.providerRun.provider` because the current shared transport returns only `{ outputs }`.

- [ ] **Step 3: Preserve status codes and upstream task state**

In `openaiProvider.js`:

- Import Task 1 helpers.
- Add `providerError(message, details)` that assigns only `statusCode`, `upstreamTaskId`, `providerStatus`, and `failureCategory` to an `Error`.
- Add a `fetchJson(config, url, options)` helper that creates an `AbortController`, aborts after `config.timeoutMs`, clears the timer in `finally`, parses JSON once, and throws `providerError` with `failureCategory: "timeout"` on abort or `statusCode: response.status` on non-2xx responses.
- Replace the duplicated fetch/parsing logic in `fetchImageGeneration` and `fetchTaskStatus` with calls to `fetchJson`; keep their existing endpoint and Authorization-header construction unchanged.
- Change `resolveAsyncImageTask(response, config, runState)` so it sets `runState.upstreamTaskId` when a task ID is found and updates `runState.providerStatus` after each poll.
- Throw with `failureCategory: "upstream"` on explicit failed terminal status, `"invalid_response"` on a terminal response without images, and `"timeout"` after poll exhaustion.

The helper must be exactly:

```js
function providerError(message, details = {}) {
  const error = new Error(message);
  for (const key of ["statusCode", "upstreamTaskId", "providerStatus", "failureCategory"]) {
    if (details[key] !== undefined && details[key] !== "") error[key] = details[key];
  }
  return error;
}
```

The timeout wrapper must clear its timer and preserve the existing response body error message:

```js
async function fetchJson(config, url, options) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, Number(config.timeoutMs) || 300000));
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw providerError(payload?.error?.message || `provider request failed: ${response.status}`, {
        statusCode: response.status
      });
    }
    return payload;
  } catch (error) {
    if (error.name === "AbortError") {
      throw providerError("provider request timed out", { failureCategory: "timeout" });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
```

- [ ] **Step 4: Return or attach sanitized run telemetry**

At the start of `generateWithConfig`, create `startedAt` and `runState`. On success, derive:

```js
const providerRun = createProviderRun({
  provider: providerLabel,
  model,
  upstreamTaskId: runState.upstreamTaskId,
  providerStatus: runState.providerStatus,
  elapsedMs: Date.now() - startedAt,
  outputCount: outputs.length,
  storageTypes: outputs.map((output) => output.storageType),
  downloadErrorCount: outputs.filter((output) => output.metadata?.downloadError).length
});
return { outputs, providerRun };
```

In the catch block, preserve the original message while attaching only sanitized telemetry:

```js
const wrapped = new Error(`${providerLabel} image generation failed with ${model}: ${error.message}`);
Object.assign(wrapped, {
  statusCode: error.statusCode,
  failureCategory: error.failureCategory
});
throw attachProviderRun(wrapped, {
  provider: providerLabel,
  model,
  upstreamTaskId: error.upstreamTaskId || runState.upstreamTaskId,
  providerStatus: error.providerStatus || runState.providerStatus,
  elapsedMs: Date.now() - startedAt
});
```

Move the empty-image check and output conversion into the same protected `try` path so unsupported payload and download-only failures also receive `error.providerRun` instead of escaping as plain errors.

In `apimartProvider.js`, build the config once and validate `APIMART_BASE_URL`, `APIMART_API_KEY`, and `APIMART_IMAGE_MODEL` before calling the shared transport. Configuration errors must use `attachProviderRun` with `failureCategory: "configuration"`, `provider: "apimart"`, and the non-secret model identifier. Continue passing `providerLabel: "apimart"`; no secrets or raw responses are added to config or results.

- [ ] **Step 5: Run lifecycle verification and existing Provider contracts**

Run: `node server/scripts/verifyApimartLifecycle.js`

Expected: `{ "ok": true, "cases": 6 }`.

Run: `npm run verify:providers`

Expected: `{ "ok": true, "cases": 7 }`.

- [ ] **Step 6: Commit Provider lifecycle telemetry**

```powershell
git add server/providers/openaiProvider.js server/providers/apimartProvider.js server/scripts/verifyApimartLifecycle.js
git commit -m "feat: trace APIMart provider lifecycle"
```

---

### Task 3: Persist Provider outcomes on jobs and audit logs

**Files:**
- Modify: `server/services/generationService.js`
- Create: `server/scripts/verifyProviderPersistence.js`

**Interfaces:**
- Consumes: `providerResult.providerRun` or `error.providerRun` from Task 2.
- Produces: `generationJob.providerRun` on `succeeded` and `failed` terminal jobs.
- Produces: `auditLog.metadata.providerRun` on `generation.succeeded` and `generation.failed`.

- [ ] **Step 1: Write the failing persistence script**

Use a temporary JSON repository, actual `taskService.createTask`, actual `generationService.createGenerationJob`, and fake `global.fetch`. Create one APIMart direct-success task and one APIMart 429 task. Assert:

```js
expect(success.job.providerRun.provider === "apimart", "successful job must persist provider");
expect(success.job.providerRun.outputCount === 1, "successful job must persist output count");
expect(successAudit.metadata.providerRun.provider === "apimart", "success audit must persist provider summary");
expect(failedJob.status === "failed", "failed request must leave a failed job");
expect(failedJob.providerRun.failureCategory === "rate_limit", "failed job must persist category");
expect(failureAudit.metadata.providerRun.failureCategory === "rate_limit", "failure audit must persist category");
expect(!JSON.stringify(db).includes("contract-key"), "database must not contain the API key");
expect(!JSON.stringify(db).includes("Bearer"), "database must not contain Authorization data");
```

The generation input is:

```js
{
  imageType: "main",
  requestedCount: 1,
  prompt: { userPrompt: "Create a generic white bottle" },
  modelConfig: { provider: "apimart", model: "contract-image-model", size: "1:1", quality: "low" },
  createdBy: "test-operator"
}
```

- [ ] **Step 2: Run the persistence script and verify RED**

Run: `node server/scripts/verifyProviderPersistence.js`

Expected: FAIL with `successful job must persist provider` because jobs currently omit `providerRun`.

- [ ] **Step 3: Persist sanitized telemetry in the service**

In `generationService.js`, import `createProviderRun`. Add:

```js
function sanitizeProviderRun(value, fallback = {}) {
  return createProviderRun({ ...fallback, ...(value && typeof value === "object" ? value : {}) });
}
```

On failure, build `failedProviderRun` from `error.providerRun` plus the normalized model config, add it to `failedJob`, and include it under `metadata.providerRun` in `generation.failed`.

On success, build `completedProviderRun` from `providerResult.providerRun` plus normalized model config, add it to `completedJob`, and include it under `metadata.providerRun` in `generation.succeeded`.

Do not add `providerRun` to `generation.started`, because no upstream result exists yet.

- [ ] **Step 4: Run persistence and regression verification**

Run: `node server/scripts/verifyProviderPersistence.js`

Expected: `{ "ok": true, "cases": 2 }`.

Run: `npm run verify:phase3`

Expected: exit 0 and existing revision/review assertions pass.

Run: `npm run verify:phase4`

Expected: exit 0 and SQLite/auth assertions pass.

- [ ] **Step 5: Commit persistence behavior**

```powershell
git add server/services/generationService.js server/scripts/verifyProviderPersistence.js
git commit -m "feat: persist APIMart provider outcomes"
```

---

### Task 4: Verification wiring, documentation, and optional one-call smoke test

**Files:**
- Modify: `package.json`
- Modify: `PROVIDER_INTEGRATION_RUNBOOK.md`
- Modify: `PROJECT_ROADMAP.md`
- Modify: `task_plan.md`
- Modify: `progress.md`

**Interfaces:**
- Produces: `npm run verify:apimart-lifecycle`.
- Produces: `npm run verify:provider-persistence`.
- Preserves: `npm run smoke:provider-live` as the only paid-call command.

- [ ] **Step 1: Add verification commands**

Add to `package.json`:

```json
"verify:apimart-lifecycle": "node server/scripts/verifyApimartLifecycle.js",
"verify:provider-persistence": "node server/scripts/verifyProviderPersistence.js"
```

Insert both after `verify:providers` in the `verify` command so failure stops later checks.

- [ ] **Step 2: Run the full offline gate**

Run: `npm run verify`

Expected: exit 0; APIMart lifecycle reports 6 cases and Provider persistence reports 2 cases, with every existing verification also passing.

- [ ] **Step 3: Update the runbook and progress records**

Document the exact `providerRun` fields and failure categories in `PROVIDER_INTEGRATION_RUNBOOK.md`. Mark only these completed items in `PROJECT_ROADMAP.md` and `task_plan.md`: APIMart async/timeout/download/failure strategy and offline auditable success/failure regression. Record the full offline command and result in `progress.md`.

Do not mark request deduplication, concurrency limits, cost protection, or the whole roadmap phase complete.

- [ ] **Step 4: Decide whether live configuration is ready without exposing secrets**

Run a configuration-only check that prints only booleans and selected non-secret identifiers. Do not print keys:

```powershell
node -e "require('./server/config/env'); console.log(JSON.stringify({ provider: process.env.AI_PROVIDER, hasKey: Boolean(process.env.APIMART_API_KEY), hasBaseUrl: Boolean(process.env.APIMART_BASE_URL), model: process.env.APIMART_IMAGE_MODEL || 'provider-default' }))"
```

Expected: `provider` is `apimart`, `hasKey` and `hasBaseUrl` are `true`. If not, skip the live call and report the missing configuration class.

- [ ] **Step 5: Run at most one real single-image smoke test**

Only if Step 2 and Step 4 pass, run exactly once:

Run: `npm run smoke:provider-live`

Expected success: `status` is `succeeded`, `outputCount` is `1`, and `storageType` is `local` or `external`.

Expected failure: `status` is `failed` with a sanitized error and report path. Do not run the command again in this implementation session.

- [ ] **Step 6: Re-run offline verification after documentation changes**

Run: `npm run verify`

Expected: exit 0 with no encoding or regression failure.

- [ ] **Step 7: Commit verification and documentation**

```powershell
git add package.json PROVIDER_INTEGRATION_RUNBOOK.md PROJECT_ROADMAP.md task_plan.md progress.md
git commit -m "docs: record APIMart auditable loop verification"
```

---

## Plan Self-Review

- Spec coverage: direct success, async success/failure, timeout, 429 classification, download fallback, job/audit persistence, sanitization, full offline verification, and a maximum of one real request each map to explicit tasks.
- Scope control: queues, retries, deduplication, concurrency limits, quotas, and non-APIMart refactors remain excluded.
- Interface consistency: every layer uses the property name `providerRun`; failures use `failureCategory`; upstream identity uses `upstreamTaskId`; Task 3 consumes exactly the result/error contract produced by Task 2.
- Placeholder scan: the plan contains no unresolved placeholder markers or unspecified error-handling steps.
