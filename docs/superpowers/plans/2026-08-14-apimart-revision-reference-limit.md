# APIMart Suite Revision Reference Expansion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Raise APIMart's default reference-image limit to 10 and guarantee that a suite revision sends its current target image as `image_urls[0]` even when other assets exceed the limit.

**Architecture:** Keep revision ownership in `revisionBatchService`: each non-precision revision Job records its own current version asset as `assetRoles.sourceImageId`. Keep request shaping in `openaiCompatibleProvider`: source-aware sorting runs before the existing limit is applied, while first-generation and precision ordering remain unchanged. The APIMart adapter retains an environment override but changes its fallback and documented deployment default to 10.

**Tech Stack:** Node.js CommonJS, existing script-based verification harnesses, APIMart OpenAI-compatible Provider, local object storage test doubles.

## Global Constraints

- The default maximum is exactly 10 reference images.
- `APIMART_MAX_REFERENCE_IMAGES` remains a positive-integer environment override.
- A suite revision's current target image is always the first submitted reference image.
- Multi-target revision Jobs must not receive one another's target images.
- Later revisions use the currently selected version rather than returning to V1.
- First-generation suite ordering and precision `exact_edit` ordering must not change.
- Do not edit the user's local `.env`; update the code fallback and `.env.example` only.

---

### Task 1: Persist the suite revision source role

**Files:**
- Modify: `server/scripts/verifyRevisionBatches.js:56-64`
- Modify: `server/services/revisionBatchService.js:43-52`

**Interfaces:**
- Consumes: `GeneratedVersion.assetId: string` for each selected current version.
- Produces: non-precision revision Jobs with `assetRoles.sourceImageId: string`; precision Jobs keep their existing `sourceImageId`, `replacementReferenceIds`, and `referenceIds` contract.

- [ ] **Step 1: Write the failing revision-role assertion**

Add this assertion inside the existing `batch.jobs.forEach((job, index) => { ... })` block in `server/scripts/verifyRevisionBatches.js`, immediately after the current `inputAssetIds[0]` assertion:

```js
expect(
  job.assetRoles?.sourceImageId === originalAssetIds[index],
  "Each suite revision must identify its selected generated image as the source"
);
```

- [ ] **Step 2: Run the revision test and verify RED**

Run: `npm.cmd run verify:revision-batches`

Expected: FAIL with `Each suite revision must identify its selected generated image as the source` because non-precision revision Jobs currently normalize an empty source role.

- [ ] **Step 3: Record the source role in the Job**

In `server/services/revisionBatchService.js`, change the non-precision side of `assetRoles` without altering the precision object:

```js
const assetRoles = isPrecision ? {
  sourceImageId: original.assetId,
  replacementReferenceIds: selectedReferenceAssets.filter((asset) => asset.type === "replacement_reference").map((asset) => asset.id),
  referenceIds: selectedReferenceAssets.filter((asset) => asset.type !== "replacement_reference").map((asset) => asset.id)
} : {
  sourceImageId: original.assetId
};
```

Keep the existing `inputAssetIds` construction unchanged.

- [ ] **Step 4: Run the revision test and verify GREEN**

Run: `npm.cmd run verify:revision-batches`

Expected: PASS with all existing cases, including multi-target isolation, later-version input, persisted status, and precision roles.

- [ ] **Step 5: Commit the source-role change**

```powershell
git add -- server/services/revisionBatchService.js server/scripts/verifyRevisionBatches.js
git commit -m "fix: mark suite revision source images"
```

---

### Task 2: Raise the APIMart default reference limit to 10

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:623-671`
- Modify: `server/providers/apimartProvider.js:52`
- Modify: `.env.example:83`

**Interfaces:**
- Consumes: optional `APIMART_MAX_REFERENCE_IMAGES` environment string.
- Produces: `maxReferenceImages: number`, using the configured positive integer or fallback `10`.

- [ ] **Step 1: Write the failing default-limit contract test**

After the existing basic APIMart assertions in `server/scripts/verifyProviderContracts.js`, add a request with 12 supported reference assets. Explicitly remove the environment override so the test exercises the code fallback:

```js
delete process.env.APIMART_MAX_REFERENCE_IMAGES;
const twelveReferences = Array.from({ length: 12 }, (_, index) => ({
  id: `asset_reference_${index + 1}`,
  type: "reference",
  fileName: `reference-${index + 1}.png`,
  mimeType: "image/png",
  storageType: "local",
  objectKey: "frame/tasks/provider-contracts/sources/style.png"
}));
await apimartProvider.generate({
  assets: twelveReferences,
  imageType: "main",
  requestedCount: 1,
  prompt: { userPrompt: "use up to the default reference limit" },
  modelConfig: { size: "1:1" }
});
expect(
  apimartRequest.body.image_urls.length === 10,
  "APIMart should send up to ten reference images by default"
);
```

The existing `global.fetch` capture at lines 632-635 supplies the response and stores the submitted body.

- [ ] **Step 2: Run the Provider test and verify RED**

Run: `npm.cmd run verify:providers`

Expected: FAIL with `APIMart should send up to ten reference images by default`; the actual length is 4.

- [ ] **Step 3: Change the fallback and deployment example**

In `server/providers/apimartProvider.js`, replace the fallback only:

```js
maxReferenceImages: numberFromEnv("APIMART_MAX_REFERENCE_IMAGES", 10),
```

In `.env.example`, set:

```dotenv
APIMART_MAX_REFERENCE_IMAGES=10
```

- [ ] **Step 4: Run the Provider test and verify GREEN**

Run: `npm.cmd run verify:providers`

Expected: PASS, including the new 10-image default assertion and all existing APIMart, Gemini, OpenAI-compatible, download, timeout, and precision contracts.

- [ ] **Step 5: Commit the default-limit change**

```powershell
git add -- server/providers/apimartProvider.js server/scripts/verifyProviderContracts.js .env.example
git commit -m "fix: expand APIMart reference image limit"
```

---

### Task 3: Pin the suite revision source before truncation

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:623-690`
- Modify: `server/providers/openaiCompatibleProvider.js:148-175`

**Interfaces:**
- Consumes: `input.assetRoles?.sourceImageId: string` and `input.assets: Asset[]`.
- Produces: `sortedInputAssets(input): Asset[]` with the matching source first for non-precision revision requests; the remaining assets retain manifest or type/sort-order ordering.

- [ ] **Step 1: Write the failing source-first truncation test**

After Task 2's default-limit assertion, submit 10 normal references plus a generated revision target placed last in the input array:

```js
const revisionTarget = {
  id: "asset_revision_target",
  type: "generated_output",
  fileName: "revision-target.png",
  mimeType: "image/png",
  storageType: "local",
  objectKey: "frame/tasks/provider-contracts/sources/source.png"
};
await apimartProvider.generate({
  assets: [...twelveReferences.slice(0, 10), revisionTarget],
  assetRoles: { sourceImageId: revisionTarget.id },
  imageType: "main",
  requestedCount: 1,
  prompt: { userPrompt: "revise the selected source image" },
  modelConfig: { size: "1:1" }
});
expect(
  apimartRequest.body.image_urls.length === 10,
  "APIMart should retain the ten-image revision limit"
);
expect(
  apimartRequest.body.image_urls[0] === "data:image/png;base64,c291cmNl",
  "APIMart should send the suite revision source first before truncation"
);
```

- [ ] **Step 2: Run the Provider test and verify RED**

Run: `npm.cmd run verify:providers`

Expected: FAIL with `APIMart should send the suite revision source first before truncation` because the existing general sorter ranks `generated_output` after references and truncates it.

- [ ] **Step 3: Add one source-first comparator**

Add this helper immediately before `sortedInputAssets` in `server/providers/openaiCompatibleProvider.js`:

```js
function sourceAssetOrder(left, right, sourceImageId) {
  if (!sourceImageId || left.id === right.id) return 0;
  if (left.id === sourceImageId) return -1;
  if (right.id === sourceImageId) return 1;
  return 0;
}
```

Keep the current `exact_edit` branch unchanged. In both general sort paths, prepend the source comparison:

```js
const sourceImageId = input.assetRoles?.sourceImageId;
```

For the manifest comparator:

```js
return assets.sort((a, b) => (
  sourceAssetOrder(a, b, sourceImageId)
  || (manifestOrder.has(a.id) ? manifestOrder.get(a.id) : referenceAssetPriority(a) + 1000)
    - (manifestOrder.has(b.id) ? manifestOrder.get(b.id) : referenceAssetPriority(b) + 1000)
  || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)
));
```

For the default comparator:

```js
return assets.sort((a, b) => (
  sourceAssetOrder(a, b, sourceImageId)
  || referenceAssetPriority(a) - referenceAssetPriority(b)
  || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)
));
```

- [ ] **Step 4: Run focused regression verification**

Run:

```powershell
npm.cmd run verify:providers
npm.cmd run verify:revision-batches
npm.cmd run verify:precision-provider
```

Expected: all three commands PASS. The Provider test proves the final `image_urls` order and truncation; revision tests prove each Job owns the correct current source; precision tests prove `exact_edit` ordering remains unchanged.

- [ ] **Step 5: Run repository-level static checks**

Run:

```powershell
npm.cmd run encoding:check
git diff --check
```

Expected: both commands exit 0 with no encoding or whitespace errors.

- [ ] **Step 6: Commit the source-priority change**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: prioritize suite revision source images"
```

---

## Final Verification

- [ ] Run `npm.cmd run verify:providers` and confirm exit 0.
- [ ] Run `npm.cmd run verify:revision-batches` and confirm exit 0.
- [ ] Run `npm.cmd run verify:precision-provider` and confirm exit 0.
- [ ] Run `npm.cmd run verify:async-generation` and confirm exit 0.
- [ ] Run `npm.cmd run encoding:check` and confirm exit 0.
- [ ] Run `git diff --check` and confirm exit 0.
- [ ] Inspect `git status --short` and verify only intentional project changes or pre-existing unrelated files remain.
