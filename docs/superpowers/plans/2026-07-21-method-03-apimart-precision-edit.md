# Method 03 APIMart Precision Edit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Method 03 submit one role-aware, region-constrained APIMart edit and produce an auditable visual fidelity result.

**Architecture:** Add a small APIMart precision contract module that declares model-family capabilities and maps normalized FRAME edit inputs to vendor fields. Keep HTTP transport and async polling in the existing APIMart provider, while the precision service continues to own validation, jobs, versions, and audits.

**Tech Stack:** Node.js CommonJS, Express 5, native `fetch` through the existing provider transport, vanilla browser JavaScript, repository verification scripts.

## Global Constraints

- One real APIMart request and one output only.
- Never silently fall back to mock.
- Do not retry authentication, credit, or validation failures.
- Do not commit `.env`, API keys, test images, generated images, databases, or runtime logs.
- Do not enable exact editing for a model family whose official contract cannot express the required region constraint.
- Preserve the upstream task ID before polling and never resubmit an accepted task of unknown status.
- Do not modify Prompt Agent, TEMU suite generation, or ordinary single-image generation behavior.

---

### Task 1: Define the APIMart precision capability contract

**Files:**
- Create: `server/providers/apimartPrecisionContract.js`
- Modify: `server/providers/precisionProviderCapabilities.js`
- Modify: `server/scripts/verifyPrecisionProvider.js`

**Interfaces:**
- Consumes: `providerName`, `APIMART_IMAGE_MODEL`, `APIMART_EXACT_EDIT_ENABLED`, normalized `{ x, y, width, height }` region.
- Produces: `getApimartPrecisionContract(env)` returning `{ enabled, modelFamily, multipleReferences, roleAwareInputs, editRegion, regionMode }` and `assertPrecisionCapabilities()` using that contract.

- [ ] **Step 1: Add failing capability tests**

Add cases to `server/scripts/verifyPrecisionProvider.js` that set an unsupported Gemini model, an explicitly supported model fixture, and a disabled switch. Assert that the disabled and unsupported cases report all precision capabilities as false, while the supported fixture reports all four as true.

```js
process.env.APIMART_EXACT_EDIT_ENABLED = "true";
process.env.APIMART_IMAGE_MODEL = "unsupported-gemini-fixture";
assert.equal(getPrecisionCapabilities("apimart").editRegion, false);

process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
assert.deepEqual(getPrecisionCapabilities("apimart"), {
  exactEdit: true,
  multipleReferences: true,
  roleAwareInputs: true,
  editRegion: true
});
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm run verify:precision-provider`

Expected: FAIL because the existing boolean gate incorrectly enables the unsupported model.

- [ ] **Step 3: Implement the minimal contract**

Create a frozen model-family table. Start with only officially documented region-aware families; do not add the configured Gemini family until its APIMart contract is proven.

```js
const REGION_AWARE_MODELS = Object.freeze([
  { test: /^wan2\.7-image(?:-pro)?$/i, regionMode: "bbox_list" },
  { test: /^gpt-(?:4o-image|image-(?:1(?:\.5)?-official))$/i, regionMode: "mask_url" }
]);

function getApimartPrecisionContract(env = process.env) {
  const model = String(env.APIMART_IMAGE_MODEL || "").trim();
  const match = REGION_AWARE_MODELS.find((entry) => entry.test.test(model));
  const enabled = String(env.APIMART_EXACT_EDIT_ENABLED || "").toLowerCase() === "true" && Boolean(match);
  return Object.freeze({
    enabled,
    modelFamily: match?.regionMode || "unsupported",
    multipleReferences: enabled,
    roleAwareInputs: enabled,
    editRegion: enabled,
    regionMode: match?.regionMode || null
  });
}
```

Update `precisionProviderCapabilities.js` to derive APIMart flags from this function.

- [ ] **Step 4: Run focused verification and confirm GREEN**

Run: `npm run verify:precision-provider`

Expected: PASS with capability gating assertions.

- [ ] **Step 5: Commit the capability contract**

```powershell
git add server/providers/apimartPrecisionContract.js server/providers/precisionProviderCapabilities.js server/scripts/verifyPrecisionProvider.js
git commit -m "feat: gate APIMart precision models"
```

### Task 2: Build role-aware, region-aware APIMart requests

**Files:**
- Modify: `server/providers/apimartPrecisionContract.js`
- Modify: `server/providers/apimartProvider.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: exact-edit generation input with `assetRoles`, ordered `assets`, `editRegion`, `lockedElements`, and `allowedChanges`.
- Produces: `buildApimartPrecisionFields(input, resolvedImages, imageDimensions)` returning model-specific fields such as `{ image_urls, bbox_list }` or `{ image_urls, mask_url }`.

- [ ] **Step 1: Add failing request-shape tests**

Capture the APIMart request body in `verifyProviderContracts.js`. Assert source-first ordering, `n === 1`, no prompt upsampling, and region fields. For the bbox fixture:

```js
expect(request.body.image_urls[0].includes("source.png"), "Source image must be first");
expect(request.body.image_urls[1].includes("replacement.png"), "Replacement reference must be second");
expect(request.body.n === 1, "Precision edits must request one output");
expect(request.body.bbox_list.length === 2, "Each reference needs a bbox entry");
expect(request.body.bbox_list[0][0].length === 4, "Source edit region becomes an absolute bbox");
expect(request.body.bbox_list[1].length === 0, "Replacement reference has no edit bbox");
```

- [ ] **Step 2: Run provider contracts and confirm RED**

Run: `npm run verify:providers`

Expected: FAIL because the generic request has no model-specific region field.

- [ ] **Step 3: Implement vendor-field injection**

Extend `generateWithConfig()` with an optional `buildAdditionalBody(input, context)` callback. Invoke it only after reference images and dimensions are resolved, then merge returned fields into the request body without changing ordinary calls.

```js
const additionalBody = options.buildAdditionalBody
  ? await options.buildAdditionalBody(input, { referenceImages, sourceDimensions })
  : {};
const body = { model, prompt, n: requestedCount, ...baseImageFields, ...additionalBody };
```

In `apimartProvider.js`, supply the callback only when `operationMode === "exact_edit"`. For `bbox_list`, convert normalized coordinates using the source pixel dimensions and return one bbox list per image. For `mask_url`, generate or upload a same-size PNG mask through a focused helper and pass its data URI or stable URL according to the model contract.

- [ ] **Step 4: Strengthen the exact-edit prompt contract**

Ensure `buildPrompt()` labels images by stable ordinal rather than internal IDs and repeats the preservation boundary once:

```text
Image 1 is the source canvas and the only image to edit.
Image 2 is the replacement identity reference; do not copy its background.
Change only the declared region. Preserve every locked element outside it pixel-close to Image 1.
```

- [ ] **Step 5: Run focused contracts and confirm GREEN**

Run: `npm run verify:providers`

Expected: PASS, including ordinary APIMart generation assertions.

- [ ] **Step 6: Commit request mapping**

```powershell
git add server/providers/apimartPrecisionContract.js server/providers/apimartProvider.js server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "feat: map APIMart precision edit requests"
```

### Task 3: Persist precision diagnostics and expose actionable UI state

**Files:**
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/services/generationService.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`
- Modify: `server/scripts/verifyPrecisionHttp.js`
- Modify: `precisionWorkspace.js`
- Modify: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: provider metadata `{ provider, model, upstreamTaskId, providerLatencyMs, storageType }` and capability errors with `missingCapabilities`.
- Produces: precision workspace operation/version diagnostics and a user-visible preflight/failure message without secrets.

- [ ] **Step 1: Add failing persistence and UI tests**

Assert the precision workspace response exposes a sanitized diagnostic object and the client renders capability failures without creating a polling loop.

```js
assert.deepEqual(version.providerDiagnostics, {
  provider: "apimart",
  modelFamily: "wan2.7",
  upstreamTaskId: "task_fixture",
  storageType: "external"
});
expect(workspace.includes("PROVIDER_CAPABILITY_UNSUPPORTED"), "UI explains precision capability failures");
```

- [ ] **Step 2: Run focused tests and confirm RED**

Run: `npm run verify:precision-domain`

Run: `npm run verify:precision-http`

Run: `npm run verify:precision-ui`

Expected: at least one FAIL because diagnostics are not yet projected to the workspace.

- [ ] **Step 3: Persist only sanitized diagnostics**

Copy allow-listed metadata into the generated precision version. Never persist request headers, keys, full base64 inputs, or complete provider payloads.

```js
const providerDiagnostics = pickProviderDiagnostics(output.metadata, [
  "provider", "modelFamily", "upstreamTaskId", "providerLatencyMs", "storageType"
]);
```

- [ ] **Step 4: Render capability and terminal failures**

In `precisionWorkspace.js`, map `PROVIDER_CAPABILITY_UNSUPPORTED`, authentication/credit, validation, and unknown-terminal errors to concise Chinese messages. Keep the operation visible as failed and do not replace it with a mock result.

- [ ] **Step 5: Run focused tests and confirm GREEN**

Run the three focused commands from Step 2.

Expected: PASS for domain, HTTP, and UI precision gates.

- [ ] **Step 6: Commit diagnostics**

```powershell
git add server/services/precisionWorkflowService.js server/services/generationService.js server/scripts/verifyPrecisionDomain.js server/scripts/verifyPrecisionHttp.js precisionWorkspace.js server/scripts/verifyPrecisionUi.js
git commit -m "feat: expose precision provider diagnostics"
```

### Task 4: Document safe configuration and pass the offline release gate

**Files:**
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `PROVIDER_INTEGRATION_RUNBOOK.md`
- Modify: `server/scripts/verifyRuntimeConfig.js`

**Interfaces:**
- Consumes: new exact-edit model allow-list and region strategy.
- Produces: startup validation and operator instructions matching implemented behavior.

- [ ] **Step 1: Add failing runtime configuration tests**

Add assertions that production rejects `APIMART_EXACT_EDIT_ENABLED=true` for an unsupported/missing model and accepts it for a documented fixture with all required region settings.

- [ ] **Step 2: Run runtime verification and confirm RED**

Run: `npm run verify:config`

Expected: FAIL because runtime validation does not yet enforce the model contract.

- [ ] **Step 3: Implement runtime validation and docs**

Document safe defaults:

```env
APIMART_EXACT_EDIT_ENABLED=false
APIMART_REFERENCE_IMAGES_PARAMETER=image_urls
PRECISION_FIDELITY_PROVIDER=mock
```

Explain that `PRECISION_FIDELITY_PROVIDER=mock` validates workflow evidence only, not real visual fidelity. Add the one-request limit, supported model families, and rollback instruction (`APIMART_EXACT_EDIT_ENABLED=false`).

- [ ] **Step 4: Run the complete offline suite**

Run: `npm run verify`

Expected: every command exits 0; no external provider request occurs.

- [ ] **Step 5: Inspect the diff for secrets and runtime artifacts**

Run: `git status --short`

Run: `git diff --check`

Expected: no `.env`, image, database, upload, or log is staged; pre-existing user changes remain untouched.

- [ ] **Step 6: Commit configuration and documentation**

```powershell
git add .env.example README.md PROVIDER_INTEGRATION_RUNBOOK.md server/scripts/verifyRuntimeConfig.js
git commit -m "docs: define APIMart precision edit gate"
```

### Task 5: Execute one real precision edit and complete visual QA

**Files:**
- Create: `server/scripts/smokePrecisionProviderLive.js`
- Modify: `package.json`
- Test artifacts: isolated OS temporary directory only; never stage them.

**Interfaces:**
- Consumes: two synthetic/non-sensitive local images, one normalized edit region, configured APIMart environment.
- Produces: one output image and `precision-smoke-report.json` containing only sanitized evidence.

- [ ] **Step 1: Add the guarded live smoke runner**

Require `AI_PROVIDER=apimart`, a supported precision contract, explicit exact-edit enablement, two fixture paths, and `PRECISION_LIVE_CONFIRMED=true`. Force `requestedCount: 1` and isolated storage. Write the report before submission with `status: "requesting"` and update it after completion.

```js
if (process.env.PRECISION_LIVE_CONFIRMED !== "true") {
  throw new Error("PRECISION_LIVE_CONFIRMED=true is required for the billable precision smoke test");
}
```

- [ ] **Step 2: Verify syntax without making an external request**

Run: `node --check server/scripts/smokePrecisionProviderLive.js`

Expected: exit 0 and no report indicating a submitted request.

- [ ] **Step 3: Reconfirm safe readiness**

Report only CONFIGURED/MISSING for required variables. Confirm the two images are non-sensitive, one output is requested, and the configured model is supported. If the configured Gemini contract still lacks an official region field, stop here with `PROVIDER_CAPABILITY_UNSUPPORTED`; do not set the enable flag and do not call APIMart.

- [ ] **Step 4: Run exactly one billable request**

Run with the guarded environment: `npm run smoke:precision-provider-live`

Expected: one accepted upstream task and exactly one output; no secrets or full payloads printed. Do not rerun a failed authentication, credit, validation, or unknown-terminal request.

- [ ] **Step 5: Perform visual fidelity review**

Open the source and output side-by-side. Record:

```json
{
  "replacementCorrect": true,
  "changesMostlyInsideRegion": true,
  "lockedCompositionPreserved": true,
  "verdict": "passed"
}
```

Use `manual_review_required` for ambiguous evidence and `failed` for a clear violation.

- [ ] **Step 6: Rerun offline regression after the live result**

Run: `npm run verify`

Expected: all offline gates pass.

- [ ] **Step 7: Commit only the reusable smoke runner**

```powershell
git add server/scripts/smokePrecisionProviderLive.js package.json
git commit -m "test: add guarded APIMart precision smoke"
```

- [ ] **Step 8: Deliver the release report**

Report provider, model family, elapsed time, output count, storage type, sanitized failure category if any, whether billing occurred, visual verdict, offline gate result, and remaining deployment blockers. Do not report keys, proxy credentials, private paths, or full provider payloads.
