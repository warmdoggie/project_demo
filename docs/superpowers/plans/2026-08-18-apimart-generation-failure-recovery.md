# APIMart Generation Failure Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover safe pre-TLS failures, stop repeated policy-rejected calls, provide artist-controlled simplified retries, and end each APIMart slot after 180 seconds with a billing-safe retry path.

**Architecture:** Normalize transport and provider terminal errors before the runner decides whether another call is safe. Persist a three-minute user deadline per slot while retaining accepted upstream task IDs, so retry resumes polling instead of submitting again. SKU UI exposes editing and an explicit simplified-prompt action only for content-policy failures.

**Tech Stack:** Node.js native fetch, existing APIMart provider and generation runner, PostgreSQL/JSON repositories, vanilla browser UI and Node verification scripts.

## Global Constraints

- A pre-TLS retry is allowed only when evidence proves the HTTP request body was not sent.
- Unknown submission outcomes never auto-resubmit.
- `content_policy` never retries identical input automatically and never exposes the raw provider message.
- Each APIMart slot reaches a user-visible timeout at exactly 180000 ms from its first submission start.
- A timed-out accepted task keeps `upstreamTaskId`; retry only polls that task.
- “Safe simplified retry” requires an explicit user action and may create a billable new call; tests never invoke the live provider.
- Keep `GENERATION_GLOBAL_CONCURRENCY=12` and `GENERATION_TASK_CONCURRENCY=6` unchanged.

---

### Task 1: Precise provider failure taxonomy

**Files:**
- Modify: `server/providers/providerTransport.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/services/generationFailureDiagnostics.js`
- Test: `server/scripts/verifyProviderContracts.js`
- Test: `server/scripts/verifyAsyncGeneration.js`

**Interfaces:**
- Produces: `isPreTlsNetworkFailure(error): boolean`
- Produces: `providerFailureCategory(message, fallback)` returning `content_policy` for explicit safety rejection
- Preserves: sanitized `failureCategory` through `createFailureDiagnostic`

- [ ] **Step 1: Add RED classification assertions**

```js
const preTls = classifyTransportError(new Error(
  "Client network socket disconnected before secure TLS connection was established"
));
expect(preTls.failureCategory === "pre_tls_network", "pre-TLS disconnect is safe to retry");
expect(providerFailureCategory(
  "Your current call may be flagged as containing prohibited words or images."
) === "content_policy", "explicit policy rejection has a terminal category");
expect(classifyTransportError(new Error("fetch failed")).failureCategory === "network",
  "ambiguous fetch failure is not promoted to safe retry");
```

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProviderContracts.js && node server/scripts/verifyAsyncGeneration.js`

Expected: FAIL because both new categories are absent.

- [ ] **Step 3: Implement narrow classifiers and safe public copy**

```js
const PRE_TLS_NETWORK = /before secure TLS connection was established/i;
const CONTENT_POLICY = /prohibited words or images|flagged as containing|content policy|safety policy/i;

function isPreTlsNetworkFailure(error) {
  return PRE_TLS_NETWORK.test(String(error?.cause?.message || error?.message || ""));
}

function providerFailureCategory(message, fallback = "upstream") {
  if (CONTENT_POLICY.test(String(message || ""))) return "content_policy";
  return DETERMINISTIC_PROVIDER_FAILURE.test(String(message || "")) ? "validation" : fallback;
}
```

Map public messages to Chinese copies without persisting the raw content-policy response.

- [ ] **Step 4: Run and confirm GREEN**

Run: `node server/scripts/verifyProviderContracts.js && node server/scripts/verifyAsyncGeneration.js`

Expected: both scripts exit 0.

- [ ] **Step 5: Commit the taxonomy**

```bash
git add server/providers/providerTransport.js server/providers/openaiCompatibleProvider.js server/services/generationFailureDiagnostics.js server/scripts/verifyProviderContracts.js server/scripts/verifyAsyncGeneration.js
git commit -m "fix: classify apimart generation failures"
```

### Task 2: Safe pre-TLS submit retry without unknown-outcome retry

**Files:**
- Modify: `server/providers/openaiCompatibleProvider.js`
- Test: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: `failureCategory=pre_tls_network`
- Preserves: `APIMART_SUBMIT_MAX_ATTEMPTS`, `Retry-After`, one image per request

- [ ] **Step 1: Add a RED call-count test**

```js
let calls = 0;
global.fetch = async () => {
  calls += 1;
  if (calls === 1) {
    const error = new Error("fetch failed");
    error.cause = new Error("Client network socket disconnected before secure TLS connection was established");
    throw error;
  }
  return jsonResponse({ data: [{ b64_json: PNG_BASE64 }] });
};
await apimartProvider.generate({ prompt, requestedCount: 1, modelConfig: {} });
expect(calls === 2, "known pre-TLS failure retries once and produces one result");
```

Add a second case with generic `fetch failed` asserting `calls === 1`.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProviderContracts.js`

Expected: the pre-TLS test fails with one call.

- [ ] **Step 3: Extend only the submit retry predicate**

```js
shouldRetry: (_error, diagnostic) =>
  diagnostic.failureCategory === "rate_limit"
  || diagnostic.failureCategory === "pre_tls_network"
```

Do not add `network` or `timeout` to this predicate.

- [ ] **Step 4: Run and confirm GREEN**

Run: `node server/scripts/verifyProviderContracts.js`

Expected: exit 0; pre-TLS uses two calls and ambiguous failure uses one.

- [ ] **Step 5: Commit safe submit retry**

```bash
git add server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: retry apimart before tls submission"
```

### Task 3: Persisted 180-second slot deadline

**Files:**
- Create: `server/services/generationDeadline.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationState.js`
- Test: `server/scripts/verifyAsyncGeneration.js`
- Test: `server/scripts/verifyGenerationState.js`

**Interfaces:**
- Produces: `GENERATION_TIMEOUT_MS = 180000`
- Produces: `generationDeadlineTime(slot): number`
- Produces: `generationTimeoutError(slot): Error` carrying `failureCategory=timeout`, retained task identity, and Chinese copy

- [ ] **Step 1: Add RED clock-boundary tests**

```js
assert.equal(generationDeadlineTime({ startedAt: "2026-01-01T00:00:00.000Z" }),
  Date.parse("2026-01-01T00:03:00.000Z"));
assert.equal(isGenerationExpired(slot, Date.parse("2026-01-01T00:02:59.999Z")), false);
assert.equal(isGenerationExpired(slot, Date.parse("2026-01-01T00:03:00.000Z")), true);
```

Add a runner test where `onTaskAccepted` persists `task_accepted_1`, the provider never resolves, and the controlled timer reaches 180000 ms. Assert final slot status `failed`, category `timeout`, and retained `upstreamTaskId`.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyGenerationState.js && node server/scripts/verifyAsyncGeneration.js`

Expected: FAIL because the deadline module and accepted-task timeout behavior do not exist.

- [ ] **Step 3: Implement the deadline error and runner race**

```js
const GENERATION_TIMEOUT_MS = 180000;

function generationDeadlineTime(slot) {
  const startedAt = Date.parse(slot?.startedAt || "");
  return Number.isFinite(startedAt) ? startedAt + GENERATION_TIMEOUT_MS : Number.NaN;
}
```

Race Provider execution against the earlier of the revision deadline and generation deadline. When the generation deadline wins, reload the latest job/slot before calling `failSlot` so an `upstreamTaskId` persisted by `onTaskAccepted` is retained.

- [ ] **Step 4: Make timeout terminal but resumable**

Persist `providerStatus` from the latest slot and message `生成超过 3 分钟，请重试`. Keep the existing `retryGenerationSlot` branch:

```js
const shouldResumeAcceptedTask = Boolean(slot.upstreamTaskId)
  && slot.providerStatus !== "failed";
```

Thus retry changes the slot back to `polling` instead of clearing the task ID.

- [ ] **Step 5: Run and confirm GREEN**

Run: `node server/scripts/verifyGenerationState.js && node server/scripts/verifyAsyncGeneration.js`

Expected: exit 0; 179999 ms is active, 180000 ms is failed, accepted retry polls the same task.

- [ ] **Step 6: Commit the deadline**

```bash
git add server/services/generationDeadline.js server/services/generationRunner.js server/services/generationService.js server/services/generationState.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyGenerationState.js
git commit -m "fix: stop generation after three minutes"
```

### Task 4: Stop identical content-policy retries and localize UI copy

**Files:**
- Modify: `server/services/generationRunner.js`
- Modify: `generationLifecycle.js`
- Modify: `skuImageWorkspace.js`
- Test: `server/scripts/verifyAsyncGeneration.js`
- Test: `server/scripts/verifyGenerationUi.js`
- Test: `server/scripts/verifySkuImageUi.js`

**Interfaces:**
- Consumes: `failureCategory=content_policy`
- Produces: stable Chinese content-policy and timeout UI states

- [ ] **Step 1: Add RED no-retry and copy assertions**

```js
await providerRejects({ providerStatus: "failed", failureCategory: "content_policy" });
assert.equal(providerCalls, 1);
assert.equal(finalSlot.status, "failed");
assert.equal(finalSlot.failureCategory, "content_policy");
assert.equal(lifecycle.slotStatusCopy(finalSlot),
  "输入图片或描述可能触发供应商内容审核，请调整后重试");
```

Add timeout copy assertion `生成超过 3 分钟，请重试` and assert raw English safety text is absent from rendered SKU status.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyAsyncGeneration.js && node server/scripts/verifyGenerationUi.js && node server/scripts/verifySkuImageUi.js`

Expected: FAIL because content-policy errors are not localized and the SKU UI renders raw error text.

- [ ] **Step 3: Implement category-specific copies**

```js
if (slot.failureCategory === "content_policy") {
  return "输入图片或描述可能触发供应商内容审核，请调整后重试";
}
if (slot.failureCategory === "timeout") return "生成超过 3 分钟，请重试";
```

Ensure `mayStartNewAttempt` remains limited to `upstream` and `rate_limit`; never add `content_policy`.

- [ ] **Step 4: Run and confirm GREEN**

Run: `node server/scripts/verifyAsyncGeneration.js && node server/scripts/verifyGenerationUi.js && node server/scripts/verifySkuImageUi.js`

Expected: all scripts exit 0.

- [ ] **Step 5: Commit terminal UX**

```bash
git add server/services/generationRunner.js generationLifecycle.js skuImageWorkspace.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyGenerationUi.js server/scripts/verifySkuImageUi.js
git commit -m "fix: explain apimart policy and timeout failures"
```

### Task 5: Artist-controlled safe simplified retry

**Files:**
- Modify: `server/services/skuImagePromptCompiler.js`
- Modify: `server/services/skuImageService.js`
- Modify: `server/routes/skuImages.js`
- Modify: `skuImageWorkspace.js`
- Modify: `index.html`
- Test: `server/scripts/verifySkuImagePromptCompiler.js`
- Test: `server/scripts/verifySkuImageService.js`
- Test: `server/scripts/verifySkuImageHttp.js`
- Test: `server/scripts/verifySkuImageUi.js`

**Interfaces:**
- Extends: `compileSkuImagePrompt({ kind, userPrompt, facts, assetIds, safeSimplified })`
- Extends: SKU generate request with `safeSimplified: true`
- Produces: explicit UI actions `编辑后重新生成` and `安全精简描述重试`

- [ ] **Step 1: Add RED compiler and service assertions**

```js
const safe = compileSkuImagePrompt({
  kind: "texture", userPrompt: "free text", safeSimplified: true,
  facts: { skuName: "omit", notes: "omit", colorDescription: "warm red", textureType: "gloss" },
  assetIds: ["asset_1"]
});
assert.doesNotMatch(safe.renderedPromptText, /free text|omit/);
assert.match(safe.renderedPromptText, /warm red|gloss/);
assert.match(safe.renderedPromptText, /Preserve the supplied product packaging/);
```

Assert normal mode still requires and retains `userPrompt`. In service/HTTP tests assert `safeSimplified` is false by default and only true when explicitly sent.

- [ ] **Step 2: Run compiler/service/HTTP checks and confirm RED**

Run: `npm run verify:sku-image-prompt && npm run verify:sku-image-service && npm run verify:sku-image-http`

Expected: FAIL because safe simplified mode is not defined.

- [ ] **Step 3: Implement the minimal simplified prompt branch**

When `safeSimplified === true`, omit `userPrompt`, `facts.skuName`, and `facts.notes`. Retain only `productType`, `colorDescription`, `colorValue`, `textureType`, the fixed identity sentence, the selected texture/model task sentence, and the fixed bright-background constraint.

Pass the boolean from the authenticated route to `generateSkuImages`; do not infer it from previous errors server-side.

- [ ] **Step 4: Run compiler/service/HTTP checks and confirm GREEN**

Run: `npm run verify:sku-image-prompt && npm run verify:sku-image-service && npm run verify:sku-image-http`

Expected: all three commands exit 0.

- [ ] **Step 5: Add RED UI interaction assertions**

```js
assert.equal(byId("skuImageSafeRetryButton").hidden, false);
await byId("skuImageSafeRetryButton").onclick();
assert.equal(lastGeneratePayload.safeSimplified, true);
assert.equal(byId("skuImagePolicyHelp").textContent.includes("更换底图"), true);
```

The button must remain hidden for network, timeout, authentication, and ordinary upstream failures.

- [ ] **Step 6: Add the two content-policy actions and confirm GREEN**

Run: `npm run verify:sku-image-ui`

Expected: exit 0; clicking safe retry sends `safeSimplified: true`, while ordinary submit sends false/omits the field.

- [ ] **Step 7: Commit artist-controlled recovery**

```bash
git add server/services/skuImagePromptCompiler.js server/services/skuImageService.js server/routes/skuImages.js skuImageWorkspace.js index.html server/scripts/verifySkuImagePromptCompiler.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js server/scripts/verifySkuImageUi.js
git commit -m "feat: add safe sku image retry"
```

### Task 6: Generation failure catalog and verification gate

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Modify: `package.json`

**Interfaces:**
- Produces: `npm run verify:apimart-failure-recovery`

- [ ] **Step 1: Add evidence-backed catalog entries**

Document separately: pre-TLS submit failure, explicit content-policy rejection, and 180-second timeout. Include visible symptom, root cause, safe retry boundary, user action, regression commands, and the rule that accepted-task retries only poll the original ID. Do not include live task IDs or raw prompt/image content.

- [ ] **Step 2: Add the focused aggregate command**

```json
"verify:apimart-failure-recovery": "npm run verify:providers && npm run verify:async-generation && npm run verify:generation-state && npm run verify:generation-ui && npm run verify:sku-image-prompt && npm run verify:sku-image-service && npm run verify:sku-image-http && npm run verify:sku-image-ui"
```

- [ ] **Step 3: Run focused, encoding, and PostgreSQL verification**

Run: `npm run verify:apimart-failure-recovery`

Expected: exit 0.

Run: `npm run encoding:check && npm run verify:postgres`

Expected: exit 0.

- [ ] **Step 4: Run the repository production gate**

Run: `npm run verify:production`

Expected: exit 0. This is offline and must not call the live APIMart generation endpoint.

- [ ] **Step 5: Commit the catalog and gate**

```bash
git add .agents/skills/diagnosing-frame-errors/references/error-catalog.md package.json
git commit -m "docs: catalog apimart recovery failures"
```

### Task 7: Exact-SHA release preparation without paid smoke

**Files:**
- No application file changes

**Interfaces:**
- Consumes: final verified Git SHA
- Produces: deployment evidence and a new authorization request scoped to that SHA

- [ ] **Step 1: Verify the final tree and SHA**

Run: `git status --short && git rev-parse HEAD && git log -1 --oneline`

Expected: only the user's known unrelated untracked files remain; capture the full 40-character SHA.

- [ ] **Step 2: Request exact deployment authorization**

Request approval for: fast-forward push of the new SHA to GitLab `main`, private OSS PostgreSQL backup under `frame/backups/postgres/...`, root-only operations snapshot installation for that SHA, and the single-ECS release. Do not reuse authorization for `1f8a6dc931faec848b9c10386d497633861a1820`.

- [ ] **Step 3: Keep paid validation separate**

After deployment, run health, authenticated product-image upload/read, and non-paid state checks. Request a separate explicit authorization before one real APIMart single-image smoke because it may incur charges.
