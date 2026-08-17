# Visual Prefill Safe Failure Diagnostics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist enough allowlisted metadata to distinguish incomplete Qwen visual responses without retaining model content, credentials, prompts, or image locations.

**Architecture:** Derive structural diagnostics at the provider boundary, then rebuild the diagnostic object from an allowlist at the adapter, runner, and persistence boundaries. Existing development-only authorization, retry behavior, and the two-provider-call image budget remain unchanged.

**Tech Stack:** Node.js CommonJS, built-in `assert/strict`, existing script-based verification, PostgreSQL-backed runtime storage.

## Global Constraints

- Never persist raw or previewed provider responses, prompts, completion text, reasoning content, API keys, authorization headers, credential-bearing URLs, image URLs, signed URLs, or image bytes.
- Persist only `category`, `retryable`, `code`, `finishReason`, `providerRequestId`, `providerCallCount`, and `responseKeys`.
- Allow only `INCOMPLETE_RESPONSE` and `PROVIDER_CALL_BUDGET_EXHAUSTED` as diagnostic codes.
- Bound `finishReason` to 64 characters, `providerRequestId` to 256 characters, `providerCallCount` to an integer from 0 through 2, and `responseKeys` to at most 32 structural identifiers matching `^[A-Za-z_][A-Za-z0-9_.-]{0,127}$`.
- Do not call a real provider or approve the remaining visual-prefill images during implementation or verification.
- Preserve the user's existing unstaged changes in `visualAnnotationWorkspace.js`, `styles.css`, and `server/scripts/verifyVisualAnnotationInteraction.js`.

---

### Task 1: Checkpoint the already-verified transient-response fix

**Files:**
- Modify/commit as-is: `server/agents/openaiCompatibleVisionContract.js`
- Modify/commit as-is: `server/scripts/verifyOpenAiCompatibleVisionContract.js`

**Interfaces:**
- Consumes: the current working-tree implementation of one transient empty-choice retry and the existing two-call budget.
- Produces: a clean baseline commit before diagnostic behavior is added.

- [ ] **Step 1: Re-run the existing focused contract verification**

Run:

```powershell
node server/scripts/verifyOpenAiCompatibleVisionContract.js
```

Expected: exit `0` with `{ "ok": true, "cases": 16 }` and no provider network call.

- [ ] **Step 2: Confirm only the intended baseline files are staged**

Run:

```powershell
git add -- server/agents/openaiCompatibleVisionContract.js server/scripts/verifyOpenAiCompatibleVisionContract.js
git diff --cached --name-only
```

Expected: exactly the two paths above.

- [ ] **Step 3: Commit the baseline**

```powershell
git commit -m "fix: retry transient visual responses within budget"
```

---

### Task 2: Derive safe diagnostics at the provider boundary

**Files:**
- Modify: `server/agents/openaiCompatibleVisionContract.js:1-135`
- Test: `server/scripts/verifyOpenAiCompatibleVisionContract.js:1-170`

**Interfaces:**
- Consumes: `responseKeys(value)` from `server/services/promptModelDiagnostics.js`.
- Produces: incomplete-response errors with `code`, `finishReason`, `providerRequestId`, `providerCallCount`, and `responseKeys`.

- [ ] **Step 1: Write the failing provider-boundary test**

Import no new test helper. Add an exhausted empty-choice case that uses a payload containing only structural keys and asserts the literal safe diagnostic values:

```js
let incompleteCalls = 0;
await assert.rejects(() => requestStructuredVision({
  assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
  config: {
    ...config,
    transientResponseAttempts: 2,
    retryDelayMs: 0,
    fetchImpl: async () => {
      incompleteCalls += 1;
      return new Response(JSON.stringify({ code: 200, data: { trace: "must-not-survive" } }), {
        status: 200,
        headers: { "x-request-id": `incomplete-${incompleteCalls}` }
      });
    }
  },
  contractName: "product_visual_ir",
  policy: "Observe only.",
  task: { kind: "test" },
  contractExample: { answer: "ok" },
  validate: (value) => value
}), (error) => {
  assert.equal(error.code, "INCOMPLETE_RESPONSE");
  assert.equal(error.finishReason, null);
  assert.equal(error.providerRequestId, "incomplete-2");
  assert.equal(error.providerCallCount, 2);
  assert.deepEqual(error.responseKeys, ["code", "data"]);
  assert.equal(JSON.stringify(error).includes("must-not-survive"), false);
  return true;
});
assert.equal(incompleteCalls, 2);
```

Increment the reported case count from 16 to 17.

- [ ] **Step 2: Run the test to verify RED**

Run:

```powershell
node server/scripts/verifyOpenAiCompatibleVisionContract.js
```

Expected: FAIL because `error.responseKeys` is absent.

- [ ] **Step 3: Implement structural diagnostics**

Add the existing safe helper import:

```js
const { responseKeys } = require("../services/promptModelDiagnostics");
```

When throwing `INCOMPLETE_RESPONSE`, add only the key names from the parsed provider envelope:

```js
responseKeys: responseKeys(payload)
```

Do not attach `payload`, `data`, `choice`, `message`, or content previews to the error.

- [ ] **Step 4: Run the provider-boundary test to verify GREEN**

Run:

```powershell
node server/scripts/verifyOpenAiCompatibleVisionContract.js
```

Expected: exit `0` with 17 cases.

- [ ] **Step 5: Commit**

```powershell
git add -- server/agents/openaiCompatibleVisionContract.js server/scripts/verifyOpenAiCompatibleVisionContract.js
git commit -m "test: expose safe incomplete vision diagnostics"
```

---

### Task 3: Preserve the allowlist through adapter and runner boundaries

**Files:**
- Modify: `server/agents/visualAnnotationModelAdapter.js:69-93`
- Modify: `server/services/developmentVisualPrefillRunner.js:23-40`
- Test: `server/scripts/verifyDevelopmentVisualPrefillAdapter.js:1-90`
- Test: `server/scripts/verifyDevelopmentVisualPrefillRunner.js:79-125`

**Interfaces:**
- Consumes: provider errors carrying the Task 2 fields.
- Produces: `sanitizeRequestError(error)` and runner `sanitizedFailure(error)` objects containing only the approved diagnostics.

- [ ] **Step 1: Write the failing adapter test**

Add a request double that throws a fully populated incomplete-response error plus explicit secrets, then assert the sanitized adapter error:

```js
await assert.rejects(() => analyzeVisualAnnotation(input, {
  config: { provider: "mock" },
  requestStructuredVision: async () => {
    throw Object.assign(new Error("SECRET upstream message"), {
      code: "INCOMPLETE_RESPONSE",
      failureCategory: "invalid_response",
      finishReason: "length",
      providerRequestId: "request-safe-1",
      providerCallCount: 2,
      responseKeys: ["code", "data"],
      rawResponse: "SECRET response",
      imageUrl: "https://private.invalid/image.png?signature=SECRET"
    });
  }
}), (error) => {
  assert.deepEqual({
    code: error.code,
    failureCategory: error.failureCategory,
    finishReason: error.finishReason,
    providerRequestId: error.providerRequestId,
    providerCallCount: error.providerCallCount,
    responseKeys: error.responseKeys
  }, {
    code: "INCOMPLETE_RESPONSE",
    failureCategory: "invalid_response",
    finishReason: "length",
    providerRequestId: "request-safe-1",
    providerCallCount: 2,
    responseKeys: ["code", "data"]
  });
  assert.equal(JSON.stringify(error).includes("SECRET"), false);
  assert.equal(Object.hasOwn(error, "rawResponse"), false);
  return true;
});
```

Increment the adapter case count from 19 to 20.

- [ ] **Step 2: Extend the runner test fixture and expected failure**

On the existing `sample-2` thrown error, add safe fields and malicious extras:

```js
code: "INCOMPLETE_RESPONSE",
finishReason: "length",
providerRequestId: "request-safe-1",
providerCallCount: 2,
responseKeys: ["code", "data"],
unrestricted: "SECRET unrestricted"
```

Change the literal expected `failure` to:

```js
failure: {
  category: "invalid_response",
  retryable: true,
  code: "INCOMPLETE_RESPONSE",
  finishReason: "length",
  providerRequestId: "request-safe-1",
  providerCallCount: 2,
  responseKeys: ["code", "data"]
}
```

Keep the existing assertion that provider messages, payloads, and credentials are absent.

- [ ] **Step 3: Run both tests to verify RED**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillAdapter.js
node server/scripts/verifyDevelopmentVisualPrefillRunner.js
```

Expected: both FAIL because safe diagnostics are currently dropped.

- [ ] **Step 4: Implement one allowlist normalizer per trust boundary**

In `sanitizeRequestError`, copy only these fields after validating their types and bounds:

```js
const SAFE_FAILURE_CODES = new Set(["INCOMPLETE_RESPONSE", "PROVIDER_CALL_BUDGET_EXHAUSTED"]);

function safeFailureDiagnostics(value) {
  const safe = {};
  if (SAFE_FAILURE_CODES.has(value?.code)) safe.code = value.code;
  if (value?.finishReason === null) safe.finishReason = null;
  else if (typeof value?.finishReason === "string") safe.finishReason = value.finishReason.slice(0, 64);
  if (value?.providerRequestId === null) safe.providerRequestId = null;
  else if (typeof value?.providerRequestId === "string") safe.providerRequestId = value.providerRequestId.slice(0, 256);
  if (Number.isInteger(value?.providerCallCount) && value.providerCallCount >= 0 && value.providerCallCount <= 2) {
    safe.providerCallCount = value.providerCallCount;
  }
  if (Array.isArray(value?.responseKeys)) {
    safe.responseKeys = value.responseKeys
      .filter((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
      .slice(0, 32);
  }
  return safe;
}
```

In `sanitizeRequestError`, apply it with `Object.assign(safe, safeFailureDiagnostics(error))`. Define the same local helper in the runner and return:

```js
return {
  category,
  retryable: RETRYABLE_FAILURE_CATEGORIES.has(category),
  ...safeFailureDiagnostics(error)
};
```

Do not spread `error` itself.

- [ ] **Step 5: Run both tests to verify GREEN**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillAdapter.js
node server/scripts/verifyDevelopmentVisualPrefillRunner.js
```

Expected: adapter reports 20 cases; runner reports 29 cases with `sanitized: true`.

- [ ] **Step 6: Commit**

```powershell
git add -- server/agents/visualAnnotationModelAdapter.js server/services/developmentVisualPrefillRunner.js server/scripts/verifyDevelopmentVisualPrefillAdapter.js server/scripts/verifyDevelopmentVisualPrefillRunner.js
git commit -m "feat: propagate safe visual failure diagnostics"
```

---

### Task 4: Sanitize, persist, and expose diagnostics from the service

**Files:**
- Modify: `server/services/developmentVisualPrefillService.js:162-168`
- Test: `server/scripts/verifyDevelopmentVisualPrefillService.js:199-217`

**Interfaces:**
- Consumes: the runner failure object from Task 3.
- Produces: persisted and public sample failures with the same bounded allowlist.

- [ ] **Step 1: Write the failing persistence test**

Change the existing failed-claim fixture to use a valid category and safe diagnostics plus injected secrets:

```js
failure: {
  category: "invalid_response",
  retryable: true,
  code: "INCOMPLETE_RESPONSE",
  finishReason: "length".repeat(20),
  providerRequestId: "r".repeat(300),
  providerCallCount: 2,
  responseKeys: ["SECRET response value", ...Array.from({ length: 40 }, (_, index) => `key-${index}`)],
  message: "SECRET upstream body",
  rawResponse: "SECRET provider response",
  apiKey: "SECRET key",
  unrestricted: "SECRET unrestricted"
}
```

Assert the public failure contains:

```js
{
  category: "invalid_response",
  retryable: true,
  code: "INCOMPLETE_RESPONSE",
  finishReason: "length".repeat(10) + "leng",
  providerRequestId: "r".repeat(256),
  providerCallCount: 2,
  responseKeys: Array.from({ length: 32 }, (_, index) => `key-${index}`)
}
```

Retain the database assertion that the serialized batch contains no `SECRET` string.

- [ ] **Step 2: Run the service test to verify RED**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillService.js
```

Expected: FAIL because `sanitizeFailure` currently returns only category and retryable.

- [ ] **Step 3: Implement persistence sanitization**

Update `sanitizeFailure` to build a new object and apply exactly the Global Constraints. Reuse no arbitrary keys from the input. Ensure report failures continue to call `sanitizeFailure`, so reports expose the same safe diagnostics without a second code path.

Use this local persistence-boundary normalizer rather than importing a less-trusted layer:

```js
const SAFE_FAILURE_CODES = new Set(["INCOMPLETE_RESPONSE", "PROVIDER_CALL_BUDGET_EXHAUSTED"]);

function sanitizeFailure(failure) {
  const category = text(failure?.category);
  const safe = {
    category: FAILURE_CATEGORIES.has(category) ? category : "unknown",
    retryable: failure?.retryable === true
  };
  if (SAFE_FAILURE_CODES.has(failure?.code)) safe.code = failure.code;
  if (failure?.finishReason === null) safe.finishReason = null;
  else if (typeof failure?.finishReason === "string") safe.finishReason = failure.finishReason.slice(0, 64);
  if (failure?.providerRequestId === null) safe.providerRequestId = null;
  else if (typeof failure?.providerRequestId === "string") safe.providerRequestId = failure.providerRequestId.slice(0, 256);
  if (Number.isInteger(failure?.providerCallCount) && failure.providerCallCount >= 0 && failure.providerCallCount <= 2) {
    safe.providerCallCount = failure.providerCallCount;
  }
  if (Array.isArray(failure?.responseKeys)) {
    safe.responseKeys = failure.responseKeys
      .filter((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
      .slice(0, 32);
  }
  return safe;
}
```

The existing report path already invokes `sanitizeFailure`; keep that single path unchanged.

- [ ] **Step 4: Run the service test to verify GREEN**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillService.js
```

Expected: exit `0` with 58 cases, lifecycle/idempotency/confirmation/report all true.

- [ ] **Step 5: Commit**

```powershell
git add -- server/services/developmentVisualPrefillService.js server/scripts/verifyDevelopmentVisualPrefillService.js
git commit -m "feat: persist safe visual failure diagnostics"
```

---

### Task 5: Render safe diagnostics for the development administrator

**Files:**
- Modify: `visualAnnotationWorkspace.js:790-820`
- Test: `server/scripts/verifyDevelopmentVisualPrefillUi.js:140-180,345-355`

**Interfaces:**
- Consumes: the sanitized public sample failure produced by Task 4.
- Produces: development-only failure text containing code, finish reason, provider request ID, call count, and structural keys.

- [ ] **Step 1: Write the failing UI test**

Extend the existing failed sample fixture with literal safe diagnostics:

```js
failure: {
  category: "invalid_response",
  retryable: true,
  code: "INCOMPLETE_RESPONSE",
  finishReason: "length",
  providerRequestId: "request-safe-1",
  providerCallCount: 2,
  responseKeys: ["code", "data"]
}
```

After the panel is rendered, add behavior assertions:

```js
assert.match(html, /INCOMPLETE_RESPONSE/);
assert.match(html, /finish: length/);
assert.match(html, /request: request-safe-1/);
assert.match(html, /calls: 2/);
assert.match(html, /keys: code, data/);
assert.doesNotMatch(html, /rawResponse|authorization|imageUrl/i);
```

Keep the UI verifier's `providerCalls: 0` contract unchanged.

- [ ] **Step 2: Run the UI test to verify RED**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillUi.js
```

Expected: FAIL because the panel currently renders only the category.

- [ ] **Step 3: Implement escaped diagnostic markup**

Add a development-only formatter next to the existing report/failure markup:

```js
function developmentFailureDiagnosticsMarkup(failure = {}) {
  const details = [];
  if (failure.code) details.push(failure.code);
  if (failure.finishReason !== undefined && failure.finishReason !== null) details.push(`finish: ${failure.finishReason}`);
  if (failure.providerRequestId) details.push(`request: ${failure.providerRequestId}`);
  if (Number.isInteger(failure.providerCallCount)) details.push(`calls: ${failure.providerCallCount}`);
  if (Array.isArray(failure.responseKeys) && failure.responseKeys.length) details.push(`keys: ${failure.responseKeys.join(", ")}`);
  return details.length ? `<small>${details.map(escapeHtml).join(" · ")}</small>` : "";
}
```

Render it inside each failed sample article immediately after the category span. Do not inspect or render any property outside the explicit fields above.

- [ ] **Step 4: Run the UI test to verify GREEN**

Run:

```powershell
node server/scripts/verifyDevelopmentVisualPrefillUi.js
```

Expected: exit `0`, accessibility and stale guards true, `providerCalls: 0`.

- [ ] **Step 5: Stage only the new UI hunk and test**

Run `git add -p -- visualAnnotationWorkspace.js` and answer `n` for every pre-existing hunk and `y` only for the new diagnostic formatter/render hunk. Then run:

```powershell
git add -- server/scripts/verifyDevelopmentVisualPrefillUi.js
git diff --cached -- visualAnnotationWorkspace.js server/scripts/verifyDevelopmentVisualPrefillUi.js
```

Expected: the cached diff contains only the diagnostic UI change and its test; import-refresh, field-class, and other pre-existing user hunks remain unstaged.

- [ ] **Step 6: Commit**

```powershell
git commit -m "feat: show safe visual failure diagnostics"
```

---

### Task 6: Verify integration and restart the local service

**Files:**
- Verify only: all files changed in Tasks 1-5.

**Interfaces:**
- Consumes: completed diagnostics pipeline and administrator display.
- Produces: a verified local server that will record safe details on a future user-approved retry.

- [ ] **Step 1: Run focused verification**

Run:

```powershell
npm.cmd run verify:development-visual-prefill
npm.cmd run verify:prompt-agent-provider
npm.cmd run encoding:check
git diff --check
```

Expected: every command exits `0`; development HTTP/UI summaries report `providerCalls: 0`.

- [ ] **Step 2: Run full verification**

Run:

```powershell
npm.cmd run verify
```

Expected: exit `0`; final workbench summary reports `providerCalls: 0`.

- [ ] **Step 3: Confirm working-tree scope**

Run:

```powershell
git status --short
git log -5 --oneline
```

Expected: diagnostic commits are present; the user's pre-existing unstaged and untracked files remain untouched.

- [ ] **Step 4: Restart only the main local server**

Identify the Node process listening on port 3000, stop only that PID, then start:

```powershell
Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory 'C:\Users\EDY\Desktop\project_demo-main' -WindowStyle Hidden -PassThru
```

Poll port 3000 for at most 15 seconds and verify `http://127.0.0.1:3000/` returns HTTP 200.

- [ ] **Step 5: Do not retry the provider**

Report that diagnostics are active for the next separately approved single-image retry. Do not click the retry button and do not approve the remaining batch.
