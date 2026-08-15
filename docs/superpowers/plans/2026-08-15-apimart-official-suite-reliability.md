# APIMart Official Suite Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `gemini-3-pro-image-preview-official` suite generation send APIMart-compatible options, stop deterministic resubmissions, prevent cross-process slot races, and remove the one confirmed Mock artifact safely.

**Architecture:** Give Nano Banana Pro an explicit APIMart request profile instead of reusing GPT pixel-size normalization. Classify deterministic asynchronous provider rejections as validation failures, and wrap every generation slot execution in a renewable repository-backed lease so only one process can run it. Deliver the historical cleanup as a guarded, dry-run-first repair script.

**Tech Stack:** Node.js 22, CommonJS, Express services, PostgreSQL JSONB record repository, `pg`, existing script-based verification, local/OSS object-storage abstraction.

## Global Constraints

- Keep `APIMART_IMAGE_MODEL=gemini-3-pro-image-preview-official` unchanged.
- Do not run a billed live image-generation request.
- Preserve GPT Image request behavior.
- Preserve accepted-task recovery by polling the same APIMart task ID.
- Do not remove the repository Mock Provider or bulk-delete historical Mock fixtures.
- Repair only task `task_1786783837189_416b4e6dd82a` and the four confirmed record IDs from the design.
- Preserve unrelated working-tree changes.

---

## File Structure

- Modify `server/providers/openaiCompatibleProvider.js`: expose aspect-ratio normalization and classify deterministic async task messages.
- Modify `server/providers/apimartProvider.js`: select a Nano Banana Pro request profile with ratio `size` and `resolution`.
- Modify `server/providers/providerTransport.js`: centralize deterministic provider-message classification.
- Modify `server/services/generationRunner.js`: acquire, renew, and release a slot execution lease around all provider work.
- Modify `server/repositories/storageRepository.js`: expose generation-slot lease operations through the selected driver.
- Modify `server/repositories/postgresRepository.js`: persist atomic cross-process leases in a dedicated table.
- Modify `server/repositories/jsonRepository.js`: provide the same lease interface for offline verification aliases.
- Create `server/scripts/verifyGenerationSlotClaims.js`: prove one claimant, renewal, expiry takeover, and release.
- Create `server/scripts/repairMockSuiteArtifact.js`: guarded dry-run/apply repair for the confirmed records.
- Create `server/scripts/verifyMockSuiteArtifactRepair.js`: fixture verification for guard failures and exact cleanup.
- Modify `server/scripts/verifyProviderContracts.js`: request-profile and async-classification regressions.
- Modify `server/scripts/verifyAsyncGeneration.js`: prove unsupported options submit once while transient upstream failures remain bounded.
- Modify `package.json`: add focused verification commands.

---

### Task 1: Nano Banana Pro Request Profile

**Files:**
- Modify: `server/providers/openaiCompatibleProvider.js:110-122,1060-1070,1158-1163`
- Modify: `server/providers/apimartProvider.js:1-65`
- Test: `server/scripts/verifyProviderContracts.js:620-900`

**Interfaces:**
- Consumes: `normalizeAspectRatio(size): string` and the existing `generateWithConfig(input, config)` callback `buildAdditionalBody(input, context)`.
- Produces: `isNanoBananaProModel(model): boolean` and `buildNanoBananaProFields(input): { size: string, resolution: "1K"|"2K"|"4K" }` inside `apimartProvider.js`; exports `normalizeAspectRatio` from `openaiCompatibleProvider.js`.

- [ ] **Step 1: Add a failing Provider contract case**

Add a case immediately after the existing APIMart request assertions:

```js
process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview-official";
process.env.APIMART_IMAGE_SIZE_PARAMETER = "size";
await apimartProvider.generate({
  assets: [{
    id: "asset_nano_reference",
    type: "product",
    fileName: "product.png",
    mimeType: "image/png",
    storageType: "local",
    objectKey: "frame/tasks/provider-contracts/sources/product.png"
  }],
  prompt: { userPrompt: "official Nano Banana Pro contract" },
  modelConfig: { size: "1:1", quality: "high" },
  requestedCount: 1
});
expect(apimartRequest.body.model === "gemini-3-pro-image-preview-official",
  "Official Nano Banana Pro keeps the configured model");
expect(apimartRequest.body.size === "1:1",
  "Official Nano Banana Pro sends an aspect ratio instead of GPT pixel dimensions");
expect(apimartRequest.body.resolution === "1K",
  "Official Nano Banana Pro sends the documented default resolution");
expect(apimartRequest.body.n === 1 && apimartRequest.body.image_urls.length === 1,
  "Official Nano Banana Pro keeps one output and its product reference");
```

- [ ] **Step 2: Run the Provider verifier and confirm the expected red failure**

Run: `npm run verify:providers`

Expected: FAIL at `Official Nano Banana Pro sends an aspect ratio instead of GPT pixel dimensions`, with actual `size` equal to `1024x1024`.

- [ ] **Step 3: Export the existing aspect-ratio normalizer**

Extend the module export without changing the function body:

```js
module.exports = {
  downloadGeneratedImage,
  generateWithConfig,
  normalizeAspectRatio,
  validatedRequestedCount
};
```

- [ ] **Step 4: Add the minimal APIMart model profile**

In `apimartProvider.js`, import `normalizeAspectRatio` and add:

```js
const NANO_BANANA_PRO_MODELS = new Set([
  "gemini-3-pro-image-preview",
  "gemini-3-pro-image-preview-official",
  "nano-banana-pro-ext",
  "nano-banana-pro"
]);

function normalizedResolution(value) {
  const normalized = String(value || "").trim().toUpperCase();
  return new Set(["1K", "2K", "4K"]).has(normalized) ? normalized : "1K";
}

function isNanoBananaProModel(model) {
  return NANO_BANANA_PRO_MODELS.has(String(model || "").trim().toLowerCase());
}

function buildNanoBananaProFields(input) {
  return {
    size: normalizeAspectRatio(input.modelConfig?.size),
    resolution: normalizedResolution(input.modelConfig?.resolution)
  };
}
```

Before calling `generateWithConfig`, resolve the effective model and choose the ordinary callback only for this family:

```js
const effectiveModel = String(input.modelConfig?.model || process.env.APIMART_IMAGE_MODEL || "").trim();
const ordinaryFields = isNanoBananaProModel(effectiveModel) ? buildNanoBananaProFields : undefined;
```

Change the final `buildAdditionalBody` branch from `undefined` to `ordinaryFields`. Do not change precision or guided-edit branches.

- [ ] **Step 5: Run focused Provider verification**

Run: `npm run verify:providers`

Expected: PASS with JSON output containing `"ok": true`; existing `gpt-image-2` assertion still proves `size: "1536x1024"` for `16:9`.

- [ ] **Step 6: Commit the request profile**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/providers/apimartProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: send Nano Banana Pro ratio options"
```

---

### Task 2: Deterministic APIMart Failure Classification

**Files:**
- Modify: `server/providers/providerTransport.js:1-31,85-91`
- Modify: `server/providers/openaiCompatibleProvider.js:708-731`
- Modify: `server/scripts/verifyProviderContracts.js:910-935`
- Modify: `server/scripts/verifyAsyncGeneration.js:500-560`

**Interfaces:**
- Produces: `providerFailureCategory(message, fallback = "upstream"): "validation"|string` from `providerTransport.js`.
- Consumes: `providerFailureCategory` in async task failure construction; `generationRunner.mayStartNewAttempt` already refuses `validation`.

- [ ] **Step 1: Add the failing async Provider classification case**

After the existing asynchronous task failure contract, add:

```js
let unsupportedRequestCount = 0;
global.fetch = async () => {
  unsupportedRequestCount += 1;
  return unsupportedRequestCount === 1
    ? jsonResponse({ data: [{ status: "submitted", task_id: "task_unsupported_option" }] })
    : jsonResponse({
        data: {
          id: "task_unsupported_option",
          status: "failed",
          error: { message: "The requested option isn't supported by the provider." }
        }
      });
};
const unsupportedFailure = await apimartProvider.generate({
  prompt: { userPrompt: "unsupported option" }, modelConfig: {}, requestedCount: 1
}).then(() => { throw new Error("Unsupported option must fail"); }, (error) => error);
expect(unsupportedFailure.failureCategory === "validation",
  "Unsupported APIMart options are deterministic validation failures");
```

- [ ] **Step 2: Run the Provider verifier and confirm red**

Run: `npm run verify:providers`

Expected: FAIL because `unsupportedFailure.failureCategory` is currently `upstream`.

- [ ] **Step 3: Add the deterministic message classifier**

In `providerTransport.js` add and export:

```js
const DETERMINISTIC_PROVIDER_FAILURE = /(?:requested option|unsupported (?:option|parameter|capability)|invalid request|isn't supported|is not supported)/i;

function providerFailureCategory(message, fallback = "upstream") {
  return DETERMINISTIC_PROVIDER_FAILURE.test(String(message || "")) ? "validation" : fallback;
}
```

In `resolveAsyncImageTask`, change only the terminal failed-task error details:

```js
failureCategory: providerFailureCategory(taskError, "upstream")
```

- [ ] **Step 4: Run the Provider verifier and confirm green**

Run: `npm run verify:providers`

Expected: PASS.

- [ ] **Step 5: Add a runner regression proving one submission**

In `verifyAsyncGeneration.js`, add a generation provider fixture that always throws:

```js
const error = new Error("The requested option isn't supported by the provider.");
Object.assign(error, {
  provider: "apimart",
  upstreamTaskId: "task_deterministic_rejection",
  providerStatus: "failed",
  failureCategory: "validation"
});
throw error;
```

Count calls, wait for the job to become `failed`, and assert:

```js
expect(deterministicCalls === 1,
  "A deterministic unsupported option must not create a replacement submission");
expect(deterministicDetail.job.slots[0].attemptCount === 1,
  "A deterministic unsupported option persists one attempt");
```

Retain the existing replenishment test, which proves a generic transient `upstream` failure still succeeds on its second bounded attempt.

- [ ] **Step 6: Run the async verifier**

Run: `npm run verify:async-generation`

Expected before the runner fixture is wired to `validation`: FAIL with more than one call. Expected after using the Provider classifier: PASS, including the existing replenishment assertion.

- [ ] **Step 7: Commit the failure classification**

```powershell
git add -- server/providers/providerTransport.js server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js server/scripts/verifyAsyncGeneration.js
git commit -m "fix: stop retrying unsupported APIMart options"
```

---

### Task 3: Cross-Process Generation Slot Lease

**Files:**
- Modify: `server/repositories/postgresRepository.js:17-36,120-235`
- Modify: `server/repositories/jsonRepository.js:1-20,190-275`
- Modify: `server/repositories/storageRepository.js:1-75`
- Modify: `server/services/generationRunner.js:1-45,170-230,382`
- Create: `server/scripts/verifyGenerationSlotClaims.js`
- Modify: `package.json`

**Interfaces:**
- Produces repository methods:
  - `claimGenerationSlot(jobId, slotId, { claimId, workerId, now, leaseExpiresAt }): Promise<{ claimed: boolean, leaseExpiresAt?: string }>`
  - `renewGenerationSlotClaim(jobId, slotId, { claimId, leaseExpiresAt }): Promise<boolean>`
  - `releaseGenerationSlotClaim(jobId, slotId, { claimId }): Promise<boolean>`
- Produces runner wrapper `runClaimedWork(value): Promise<void>`.

- [ ] **Step 1: Write the failing repository verifier**

Create `verifyGenerationSlotClaims.js`. Use `createTemporaryPostgresDatabase`, point `DATABASE_URL` at it before requiring the repository, call `ensureDatabase`, then concurrently request the same claim:

```js
const [left, right] = await Promise.all([
  repository.claimGenerationSlot("job-1", "slot-1", {
    claimId: "claim-left", workerId: "worker-left",
    now: "2026-08-15T10:00:00.000Z", leaseExpiresAt: "2026-08-15T10:02:00.000Z"
  }),
  repository.claimGenerationSlot("job-1", "slot-1", {
    claimId: "claim-right", workerId: "worker-right",
    now: "2026-08-15T10:00:00.000Z", leaseExpiresAt: "2026-08-15T10:02:00.000Z"
  })
]);
assert.equal([left, right].filter((result) => result.claimed).length, 1);
```

Then assert the loser can claim after expiry, only the owner can renew, release rejects the wrong `claimId`, and release by the owner allows an immediate new claim.

- [ ] **Step 2: Add the package command and run red**

Add:

```json
"verify:generation-slot-claims": "node server/scripts/verifyGenerationSlotClaims.js"
```

Run: `npm run verify:generation-slot-claims`

Expected: FAIL because `claimGenerationSlot` is not exported.

- [ ] **Step 3: Create the PostgreSQL lease table and atomic operations**

Extend `ensureDatabase()` with:

```sql
CREATE TABLE IF NOT EXISTS generation_slot_claims (
  job_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  lease_expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (job_id, slot_id)
);
```

Implement claim with one `INSERT ... ON CONFLICT ... DO UPDATE` whose update has:

```sql
WHERE generation_slot_claims.lease_expires_at <= $5::timestamptz
RETURNING lease_expires_at
```

Return `{ claimed: true, leaseExpiresAt }` when a row returns. When it does not, query only `lease_expires_at` and return `{ claimed: false, leaseExpiresAt }`. Renew and release must include `job_id`, `slot_id`, and `claim_id` in their `WHERE` clauses.

- [ ] **Step 4: Implement the file-backed equivalent**

Use a module-local `Map` keyed by `${jobId}:${slotId}`. Claim only when no entry exists or its parsed expiry is at or before `now`; renew and release only when `claimId` matches. This path supports offline verification aliases and must not touch application records.

- [ ] **Step 5: Expose the methods through `storageRepository.js`**

Add thin selected-driver wrappers and export all three names:

```js
function claimGenerationSlot(jobId, slotId, claim) {
  return getRepository().claimGenerationSlot(jobId, slotId, claim);
}
```

Repeat for renew and release.

- [ ] **Step 6: Run the repository verifier and confirm green**

Run: `npm run verify:generation-slot-claims`

Expected: PASS with a JSON summary containing `"ok": true` and `"claimed": 1`.

- [ ] **Step 7: Add a failing runner ownership regression**

In `verifyAsyncGeneration.js`, temporarily wrap `generationProvider.generate` with a deferred Promise, invoke `generationRunner.enqueueGenerationJob(jobId)` twice while the first call is blocked, release it, and assert `generateCalls === 1`.

Run: `npm run verify:async-generation`

Expected: FAIL because polling/runnable work currently has no lease around the whole provider call.

- [ ] **Step 8: Wrap every runner invocation in a renewable lease**

In `generationRunner.js` add:

```js
const crypto = require("crypto");
const {
  claimGenerationSlot,
  renewGenerationSlotClaim,
  releaseGenerationSlotClaim
} = require("../repositories/storageRepository");

const generationWorkerId = `generation-worker-${process.pid}-${crypto.randomUUID()}`;
```

`runClaimedWork(value)` must:

1. create a unique `claimId`;
2. claim for `GENERATION_SLOT_LEASE_MS` (default `120000`);
3. if denied and an expiry exists, call `scheduleSlot(jobId, slotId, leaseExpiresAt)` and return;
4. renew every `GENERATION_SLOT_LEASE_RENEW_MS` (default `30000`);
5. call existing `runSlot(jobId, slotId)`;
6. clear the renewal timer and release in `finally`.

Use `runClaimedWork` from `runWork`; do not put a lease only around `markSlotSubmitting`, because polling and verification were the observed race paths.

- [ ] **Step 9: Run runner and restart/recovery verification**

Run:

```powershell
npm run verify:async-generation
npm run verify:generation-slot-claims
npm run verify:generation-scheduler
```

Expected: all three PASS. Accepted-task recovery still reports one durable submission and one resume.

- [ ] **Step 10: Commit slot ownership**

```powershell
git add -- server/repositories/postgresRepository.js server/repositories/jsonRepository.js server/repositories/storageRepository.js server/services/generationRunner.js server/scripts/verifyGenerationSlotClaims.js server/scripts/verifyAsyncGeneration.js package.json
git commit -m "fix: lease generation slots across backend processes"
```

---

### Task 4: Guarded Mock Artifact Repair

**Files:**
- Create: `server/scripts/repairMockSuiteArtifact.js`
- Create: `server/scripts/verifyMockSuiteArtifactRepair.js`
- Modify: `package.json`

**Interfaces:**
- Produces `repairDatabase(db, target): { database, objectKey, changed, summary }`.
- Produces CLI behavior: default dry run; `--apply` performs the PostgreSQL mutation and object deletion.

- [ ] **Step 1: Write the failing pure repair verifier**

Build a fixture with the exact target records and assert:

```js
const result = repairDatabase(fixture, TARGET);
assert.equal(result.changed, true);
assert.equal(result.database.assets.some((item) => item.id === TARGET.assetId), false);
assert.equal(result.database.generatedVersions.some((item) => item.id === TARGET.versionId), false);
const repairedJob = result.database.generationJobs.find((item) => item.id === TARGET.jobId);
const repairedSlot = repairedJob.slots.find((item) => item.id === TARGET.slotId);
assert.equal(repairedSlot.status, "failed");
assert.equal(repairedSlot.assetId, undefined);
assert.equal(repairedSlot.versionId, undefined);
assert.equal(repairedSlot.errorMessage, repairedSlot.lastErrorMessage);
assert.equal(repairedJob.status, "failed");
```

For separate cloned fixtures, change provider, size, task ID, asset ID, version ID, job ID, and slot ID one at a time; every mismatch must throw before returning a database.

- [ ] **Step 2: Add the package verifier and run red**

Add:

```json
"verify:mock-suite-repair": "node server/scripts/verifyMockSuiteArtifactRepair.js"
```

Run: `npm run verify:mock-suite-repair`

Expected: FAIL because the repair module does not exist.

- [ ] **Step 3: Implement exact guarded transformation**

Define immutable IDs:

```js
const TARGET = Object.freeze({
  taskId: "task_1786783837189_416b4e6dd82a",
  jobId: "job_1786784513816_eafcfd2f56d8",
  slotId: "slot_1786784513816_a233f2ef0c7b",
  assetId: "asset_1786784642227_23d428fd9638",
  versionId: "version_1786784642227_eab6fa07d6ca",
  provider: "mock",
  size: 70
});
```

Validate every relationship before cloning. Remove the asset and version, clear generated IDs and success timestamps, set `status: "failed"`, `providerStatus: "failed"`, and `failureCategory: "validation"`, and set `errorMessage` from the existing non-empty `lastErrorMessage`. Recompute the job with `summarizeSlots`. Recompute the task status as `generation_failed` because every current prompt-suite item job is terminal and no valid successful version remains.

- [ ] **Step 4: Implement dry-run/apply CLI**

Default behavior reads the database, calls `repairDatabase`, prints only IDs and the projected summary, and exits without mutation. `--apply` must call `updateDatabase` and re-run all guards inside the transaction. After commit, call `createObjectStorage().deleteObject({ key: objectKey })`; local deletion is safe because `resolveKey` enforces the `frame/` prefix and root containment. Treat missing local object as already absent, but surface other storage errors.

- [ ] **Step 5: Run repair fixture verification**

Run: `npm run verify:mock-suite-repair`

Expected: PASS with all mismatch guards exercised.

- [ ] **Step 6: Run the real dry run**

Run: `node server/scripts/repairMockSuiteArtifact.js`

Expected: exit `0`, `changed: true`, and output naming only the four confirmed record IDs. PostgreSQL counts remain unchanged.

- [ ] **Step 7: Apply once and verify persisted state**

Run: `node server/scripts/repairMockSuiteArtifact.js --apply`

Expected: exit `0`, `applied: true`.

Then run: `node server/scripts/repairMockSuiteArtifact.js`

Expected: guarded `already repaired` result, with the asset and version absent and the slot failed; it must not mutate anything further.

- [ ] **Step 8: Commit the repair tooling**

```powershell
git add -- server/scripts/repairMockSuiteArtifact.js server/scripts/verifyMockSuiteArtifactRepair.js package.json
git commit -m "fix: remove confirmed mock suite artifact safely"
```

---

### Task 5: Integrated Verification

**Files:**
- Verify only; modify files only if a regression directly caused by Tasks 1-4 is found.

**Interfaces:**
- Consumes all preceding task outputs.
- Produces fresh verification evidence for completion.

- [ ] **Step 1: Confirm the model configuration is untouched**

Run:

```powershell
$taskModel = Get-Content .env | Where-Object { $_ -match '^APIMART_IMAGE_MODEL=' }
if ($taskModel -ne 'APIMART_IMAGE_MODEL=gemini-3-pro-image-preview-official') { throw $taskModel }
```

Expected: exit `0`.

- [ ] **Step 2: Run focused verification**

```powershell
npm run verify:providers
npm run verify:async-generation
npm run verify:generation-slot-claims
npm run verify:mock-suite-repair
npm run verify:prompt-suite-generation
npm run verify:generation-ui
```

Expected: every command exits `0`; no live APIMart generation is invoked.

- [ ] **Step 3: Run repository and storage regression verification**

```powershell
npm run verify:postgres
npm run verify:object-storage
npm run verify:generated-object-persistence
npm run verify:generation-scheduler
```

Expected: every command exits `0`.

- [ ] **Step 4: Inspect the surgical diff**

Run:

```powershell
git diff --check HEAD~4..HEAD
git status --short
git log -5 --oneline
```

Expected: no whitespace errors; unrelated pre-existing working-tree changes remain unstaged and untouched; four implementation commits plus the plan/docs commit are visible.

- [ ] **Step 5: Verify the runtime boundary without generating**

Run:

```powershell
$taskHealth = Invoke-RestMethod 'http://127.0.0.1:3000/api/health' -TimeoutSec 5
if (-not $taskHealth.success -or $taskHealth.data.authRequired -ne $true) { throw 'health failed' }
if (Get-NetTCPConnection -State Listen -LocalPort 3012 -ErrorAction SilentlyContinue) { throw 'mock backend returned' }
```

Expected: port 3000 is healthy and authenticated; port 3012 is closed.

- [ ] **Step 6: Report completion with evidence**

Report the request shape, one-attempt deterministic failure behavior, lease semantics, exact repaired IDs, verification commands, and the fact that no billed smoke request ran. Do not claim real image generation success until the user initiates a normal generation after the fix.
