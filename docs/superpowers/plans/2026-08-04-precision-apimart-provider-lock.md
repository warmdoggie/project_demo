# Precision APIMart Provider Lock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure every newly created precision edit job persists and resumes with APIMart, with no Mock fallback caused by request or process configuration.

**Architecture:** The precision workflow service owns the production policy and overwrites only `modelConfig.provider` with `apimart`. The provider resolver treats the persisted Provider as authoritative for `guided_edit` and `exact_edit`, while retaining the current environment-first behavior for ordinary generation.

**Tech Stack:** Node.js, CommonJS, built-in `assert`, existing script-based verification suite.

## Global Constraints

- Only `guided_edit` and `exact_edit` are locked to APIMart.
- Ordinary generation and explicit provider contract tests retain their existing selection behavior.
- APIMart configuration or upstream failures must surface as failures or recovery states; no Mock image may replace them.
- Preserve all unrelated working-tree changes.

---

### Task 1: Make persisted precision Provider authoritative

**Files:**
- Modify: `server/scripts/verifyPrecisionProvider.js`
- Modify: `server/providers/generationProvider.js`

**Interfaces:**
- Consumes: `resolveProviderName(input)` where `input.operationMode`, `input.modelConfig.provider`, and `process.env.AI_PROVIDER` may be present.
- Produces: `resolveProviderName(input) -> string`, using the saved Provider first for precision operations and the environment first otherwise.

- [ ] **Step 1: Write the failing resolver assertions**

Add assertions after requiring `generationProvider`:

```js
process.env.AI_PROVIDER = "mock";
assert.equal(generationProvider.resolveProviderName({
  operationMode: "guided_edit",
  modelConfig: { provider: "apimart" }
}), "apimart");
assert.equal(generationProvider.resolveProviderName({
  operationMode: "exact_edit",
  modelConfig: { provider: "apimart" }
}), "apimart");
assert.equal(generationProvider.resolveProviderName({
  operationMode: "generate",
  modelConfig: { provider: "apimart" }
}), "mock");
delete process.env.AI_PROVIDER;
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:precision-provider`

Expected: FAIL because `guided_edit` and `exact_edit` currently resolve to the process-level `mock` value.

- [ ] **Step 3: Implement the minimal precision-aware resolver**

Change `resolveProviderName()` to:

```js
function resolveProviderName(input = {}) {
  const operationMode = String(input.operationMode || "").trim();
  if (["guided_edit", "exact_edit"].includes(operationMode)) {
    return input.modelConfig?.provider || process.env.AI_PROVIDER || "mock";
  }
  return process.env.AI_PROVIDER || input.modelConfig?.provider || "mock";
}
```

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm run verify:precision-provider`

Expected: PASS.

- [ ] **Step 5: Commit the resolver change**

```powershell
git add -- server/providers/generationProvider.js server/scripts/verifyPrecisionProvider.js
git commit -m "fix: preserve precision job provider during recovery"
```

### Task 2: Force new precision jobs to persist APIMart

**Files:**
- Modify: `server/scripts/verifyPrecisionProvider.js`
- Modify: `server/services/precisionWorkflowService.js`

**Interfaces:**
- Consumes: `createExactEditOperation(itemId, input, actorId)` and optional `input.modelConfig`.
- Produces: a generation job whose `modelConfig.provider` is always `apimart`, while retaining `model`, `size`, `quality`, and `seed` supplied by the caller.

- [ ] **Step 1: Write the failing workflow assertion**

For the existing guided edit fixture, deliberately submit Mock plus non-Provider settings and assert the stored job policy:

```js
modelConfig: { provider: "mock", size: "1:1", quality: "high" }
```

Then add:

```js
assert.equal(guided.job.modelConfig.provider, "apimart");
assert.equal(guided.job.modelConfig.size, "1:1");
assert.equal(guided.job.modelConfig.quality, "high");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:precision-provider`

Expected: FAIL because the service currently preserves the submitted `provider: "mock"`.

- [ ] **Step 3: Implement the service policy**

Replace the current default with:

```js
const modelConfig = { ...(input.modelConfig || {}), provider: "apimart" };
```

Do not modify the frontend request and do not add another configuration switch.

- [ ] **Step 4: Update existing precision fixtures to the new production policy**

Where existing domain/provider tests create exact precision operations, enable the existing APIMart exact-edit fixture contract before creation when needed. Keep direct Mock provider contract tests unchanged because they test the provider implementation independently of the production workflow service.

- [ ] **Step 5: Run focused precision verification**

Run:

```powershell
npm run verify:precision-provider
npm run verify:precision-domain
npm run verify:precision-http
```

Expected: all commands PASS and no created precision job asserts `provider: "mock"`.

- [ ] **Step 6: Commit the workflow policy**

```powershell
git add -- server/services/precisionWorkflowService.js server/scripts/verifyPrecisionProvider.js server/scripts/verifyPrecisionDomain.js server/scripts/verifyPrecisionHttp.js
git commit -m "fix: lock precision generation to APIMart"
```

### Task 3: Verify the combined regression boundary

**Files:**
- Verify only; modify a failing test only if it contradicts the approved APIMart precision policy.

**Interfaces:**
- Consumes: the provider resolver and precision workflow policy from Tasks 1 and 2.
- Produces: verification evidence that precision is locked without changing ordinary generation.

- [ ] **Step 1: Run the relevant regression suite**

Run:

```powershell
npm run verify:precision-provider
npm run verify:precision-domain
npm run verify:precision-http
npm run verify:async-generation
npm run verify:config
```

Expected: all commands PASS.

- [ ] **Step 2: Inspect the surgical diff**

Run:

```powershell
git diff --check
git diff -- server/providers/generationProvider.js server/services/precisionWorkflowService.js server/scripts/verifyPrecisionProvider.js server/scripts/verifyPrecisionDomain.js server/scripts/verifyPrecisionHttp.js
```

Expected: no whitespace errors; every changed line traces to the APIMart precision lock or its tests.

- [ ] **Step 3: Record final verification**

Report the exact commands and pass/fail results. Do not claim that a paid live APIMart request was executed unless the dedicated live smoke test was explicitly run with confirmation.
