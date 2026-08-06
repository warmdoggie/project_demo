# Main Production Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local candidate that preserves committed `main` functionality, merges the complete production-deployment history, ports the still-valid Product Card safety/orchestration semantics, and removes only the explicitly authorized obsolete branches after verification.

**Architecture:** `codex/main-production-integration` remains based on committed `main` and receives `codex/single-ecs-public-deployment` through a two-parent merge commit. Conflicts are resolved semantically: current `main` owns product behavior while deployment tests define the workspace, private-object, release, backup, and ingress contracts. Product Card audit behavior is then ported test-first into the merged architecture instead of cherry-picking its old UI snapshot.

**Tech Stack:** Node.js >=20.15.0, Express 5, PostgreSQL, Multer, Sharp, Docker Compose, PowerShell/Git, repository verification scripts.

## Global Constraints

- Keep `main@f603674ec1e7f82df85df6f611a67745afe03b4b` and `codex/single-ecs-public-deployment@469908fea8a76d1335e5ff9fe0b5b42474928458` as ancestors of the candidate.
- Do not modify, stage, commit, clean, or switch the dirty primary worktree at `C:\Users\EDY\Desktop\project_demo-main`.
- Keep `a.md`, `baozhen.md`, and `prompt.md` byte-identical to committed `main` with blob IDs `e69de29bb2d1d6434b8b29ae775ad8c2e48c5391`, `a75e29f95fe2ebea2d950ff8b682d69536c185d8`, and `301fb0cd1f6b470eda4f42d8ff2e18653e58e353`.
- Do not import salary-research artifacts, temporary scripts, real Provider activation, credentials, public IP addresses, signed URLs, or unrelated files.
- Keep mock Providers, PostgreSQL-only storage, private OSS scope, and `BACKGROUND_REMOVAL_ENABLED=false` production defaults.
- Do not push the integration branch, update ECS, change Docker daemon configuration, restart production services, or operate existing OSS objects.
- Record exact branch SHAs before deletion; if a remote `audio-first-video-demo` SHA differs from `03b6c8354fd68c4948c008469d1650ca37c87bae`, stop without deleting it.
- Do not delete `codex/product-card-final-audit` until its effective semantics pass focused tests, full verification, and review.

---

### Task 1: Capture the immutable merge and deletion baseline

**Files:**
- Create: `.superpowers/sdd/2026-08-06-main-production-integration/progress.md` (local evidence ledger; do not force-add if ignored)
- Verify only: primary worktree status and Git refs

**Interfaces:**
- Consumes: the approved design and exact source SHAs.
- Produces: a recovery table of refs, protected blobs, dirty-primary status, and patch-equivalence evidence used by Tasks 2 and 8.

- [ ] **Step 1: Record refs and the primary-worktree boundary**

Run from the integration worktree:

```powershell
git status --short --branch
git rev-parse HEAD main codex/single-ecs-public-deployment codex/product-card-final-audit codex/sku-auto-generation codex/sku-confirmation-feedback codex/workspace-isolation-migration
git -C 'C:\Users\EDY\Desktop\project_demo-main' status --short --branch
git ls-tree main -- a.md baozhen.md prompt.md
git branch -r --format='%(refname:short) %(objectname)' --list 'origin/codex/audio-first-video-demo' 'gitlab/codex/audio-first-video-demo'
```

Expected: integration HEAD contains the design/plan commits based on `f603674ec1e7f82df85df6f611a67745afe03b4b`; deployment is `469908fea8a76d1335e5ff9fe0b5b42474928458`; Product Card is `d88f88ac4b034d7048fdb22d76d3632a77cf4031`; the primary worktree lists exactly its pre-existing user changes; both remote audio refs are `03b6c8354fd68c4948c008469d1650ca37c87bae`.

- [ ] **Step 2: Re-prove workspace migration coverage and inspect SKU-only deltas**

```powershell
git cherry codex/single-ecs-public-deployment codex/workspace-isolation-migration
git cherry main codex/sku-auto-generation
git log --format='%H %s' main..codex/sku-auto-generation
git diff --name-status main...codex/sku-auto-generation
```

Expected: both workspace patches are marked `-`; SKU inspection confirms effective SKU behavior is already in current `main` and the mixed research commit must not be imported.

- [ ] **Step 3: Write the exact recovery ledger**

Create the ledger with these keys and observed full values:

```markdown
# Main production integration progress

- baseline_design_commit: 020baded0e1bc57f9cfe53df71cceb9fbf732b6a
- committed_main: f603674ec1e7f82df85df6f611a67745afe03b4b
- deployment: 469908fea8a76d1335e5ff9fe0b5b42474928458
- product_card_audit: d88f88ac4b034d7048fdb22d76d3632a77cf4031
- sku_auto_generation: d7d3a447fb2693c071ae7e8bb9fb6db0b26932ff
- sku_confirmation_feedback: a7c2b479a77fdf0bcdbc203043e022614c110d17
- workspace_isolation_migration: bf01c8fd490bd9049be9fa582b95e74415c31c70
- audio_first_video_demo: 03b6c8354fd68c4948c008469d1650ca37c87bae
- protected_blobs: a.md=e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 baozhen.md=a75e29f95fe2ebea2d950ff8b682d69536c185d8 prompt.md=301fb0cd1f6b470eda4f42d8ff2e18653e58e353
- primary_worktree_status: preserved outside this integration worktree
```

Append the plan commit SHA printed by `git rev-parse HEAD` as a separate progress entry after this plan is committed. Never copy primary-worktree file contents into the ledger.

### Task 2: Merge deployment history and resolve contracts semantically

**Files:**
- Add from deployment: `.dockerignore`, `Dockerfile`, `deploy/**`, `docs/operations/**`, deployment specs/plans, object-storage/workspace-isolation modules and verification scripts
- Modify: `.env.example`, `app.js`, `index.html`, `package.json`, `package-lock.json`, `precisionWorkspace.js`, `promptOptimizationWorkspace.js`
- Modify: conflicting `server/config/**`, `server/index.js`, `server/middleware/**`, `server/providers/**`, `server/routes/**`, `server/services/**`, `server/scripts/**`
- Preserve: `a.md`, `baozhen.md`, `prompt.md`

**Interfaces:**
- Consumes: current `main` behavior plus deployment's production/workspace/private-object contracts.
- Produces: a two-parent merge commit whose tree exposes the union of current product features and production operations.

- [ ] **Step 1: Start a non-fast-forward merge without committing**

```powershell
git merge --no-ff --no-commit codex/single-ecs-public-deployment
git diff --name-only --diff-filter=U
```

Expected: conflicts are limited to files changed independently on both histories; deployment-only files are staged automatically. Do not abort merely because conflicts exist.

- [ ] **Step 2: Resolve configuration and dependency manifests as unions**

For `.env.example`, preserve every current-main key and add the deployment keys for PostgreSQL, sessions, private object storage, workspace roots, production limits, mock Providers, and disabled background removal. Do not add values from `/etc/frame/production.env`.

For `package.json`, retain all current-main scripts and dependencies, then add these deployment script families without removing newer SKU/history/visual-ontology verification:

```json
{
  "verify:workspace-isolation": "npm run verify:workspace-policy && npm run verify:workspace-roots && npm run verify:workspace-reads && npm run verify:workspace-writes && npm run verify:workspace-secondary && npm run verify:workspace-ui && npm run verify:workspace-migration && npm run verify:workspace-http",
  "verify:production-security": "node server/scripts/verifyProductionSecurity.js",
  "verify:production-artifacts": "node server/scripts/verifyProductionArtifacts.js",
  "verify:operations-artifacts": "node server/scripts/verifyOperationsArtifacts.js",
  "verify:production": "npm run verify && npm run verify:workspace-isolation && node server/scripts/verifyObjectKeys.js && node server/scripts/verifyObjectStorage.js && node server/scripts/verifyStoredImageUpload.js && node server/scripts/verifyPrivateObjectHttp.js && node server/scripts/verifyGeneratedObjectPersistence.js && node server/scripts/verifyPrivateImageConsumers.js && node server/scripts/verifyImageStorageMigration.js && node server/scripts/verifyPostgresSessions.js && node server/scripts/verifyProductionSecurity.js && node server/scripts/verifyProductionArtifacts.js && node server/scripts/verifyOperationsArtifacts.js && npm run verify:cohost-ingress"
}
```

Keep the existing `verify` chain and insert the deployment-required focused checks without dropping any current-main command. Generate `package-lock.json` from the resolved manifest with:

```powershell
npm.cmd install --package-lock-only --ignore-scripts
```

Expected: lockfile matches the manifest and no application/test scripts disappear.

- [ ] **Step 3: Resolve application and server conflicts by behavior**

For each unmerged file, inspect the three stages before editing:

```powershell
$integrationUnmergedPaths = git diff --name-only --diff-filter=U
foreach ($integrationPath in $integrationUnmergedPaths) {
  git show ":1:$integrationPath"
  git show ":2:$integrationPath"
  git show ":3:$integrationPath"
}
```

Apply these ownership rules:

- `app.js`, `index.html`, `precisionWorkspace.js`, `promptOptimizationWorkspace.js`: keep current-main SKU/history/visual-ontology/UI behavior; add only deployment workspace isolation and private-object URL behavior required by deployment tests.
- `server/index.js`, routes and services: keep current-main APIs and generation behavior; thread authenticated `workspaceRootId` through reads/writes and stored-object access as deployment tests require.
- `server/middleware/upload.js`: keep current-main byte validation for this merge; Product Card decode hardening is isolated to Task 5.
- `server/providers/**`: keep current-main provider features while retaining deployment's private-image loading and workspace boundaries; do not change mock defaults.
- verification scripts: retain assertions from both sides, renaming only colliding local variables or fixtures—not deleting assertions to make tests pass.
- `migrateWorkspaceOwnership.js` and `verifyWorkspaceOwnershipMigration.js`: use the deployment-hardened patch-equivalent implementation while preserving any newer invocation contract already present in main.

After each resolution:

```powershell
git add -- $integrationPath
git diff --name-only --diff-filter=U
```

Expected: the unresolved list reaches empty without blanket `git checkout --ours` or `--theirs` on application, server, dependency, or test files.

- [ ] **Step 4: Run focused merge-contract tests before committing**

```powershell
npm.cmd run verify:sku-image-prompt
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
npm.cmd run verify:sku-image-ui
npm.cmd run verify:workspace-isolation
npm.cmd run verify:object-keys
npm.cmd run verify:object-storage
npm.cmd run verify:stored-image-upload
npm.cmd run verify:private-object-http
npm.cmd run verify:private-image-consumers
npm.cmd run verify:postgres-sessions
npm.cmd run verify:production-security
npm.cmd run verify:production-artifacts
npm.cmd run verify:operations-artifacts
npm.cmd run verify:cohost-ingress
```

Expected: every command exits `0`. Fix implementation/configuration; do not weaken failing assertions.

- [ ] **Step 5: Verify history and protected files, then commit the merge**

```powershell
git diff --cached --check
git diff --name-only --diff-filter=U
git ls-files -u
git ls-tree --full-tree HEAD -- a.md baozhen.md prompt.md
git diff --quiet main -- a.md baozhen.md prompt.md
git commit -m "merge: integrate production deployment with main"
git merge-base --is-ancestor f603674ec1e7f82df85df6f611a67745afe03b4b HEAD
git merge-base --is-ancestor 469908fea8a76d1335e5ff9fe0b5b42474928458 HEAD
git rev-list --parents -n 1 HEAD
```

Expected: no unmerged entries; protected files match main; both source SHAs are ancestors; merge commit has two parents.

### Task 3: Prove the merged baseline before Product Card changes

**Files:**
- Modify only if a merged contract test exposes a real integration defect
- Update local evidence ledger with command names and exit codes

**Interfaces:**
- Consumes: Task 2 merge commit.
- Produces: a green merged baseline so later RED tests can only be attributed to missing Product Card audit behavior.

- [ ] **Step 1: Run the complete main verification**

```powershell
npm.cmd run verify
```

Expected: exit `0`, including current-main SKU, history, fidelity repair, precision source metadata, and visual ontology checks.

- [ ] **Step 2: Run the complete production verification**

```powershell
npm.cmd run verify:production
```

Expected: exit `0`; production artifact checks still enforce loopback-only app/PostgreSQL bindings, scoped object storage, exact-release tooling, backup/restore safeguards, and shared ingress behavior.

- [ ] **Step 3: Commit only if baseline fixes were required**

```powershell
git diff --check
git add -u
git commit -m "fix: reconcile main and production contracts"
```

If no fixes were needed, do not create an empty commit.

### Task 4: Enforce one-to-one required facts per selected SKU

**Files:**
- Modify: `productCardUiAdapters.js`
- Modify: `server/services/temuSlotCatalog.js`
- Test: `server/scripts/verifyProductCardUi.js`
- Test: `server/scripts/verifyTemuSuiteTemplate.js`

**Interfaces:**
- Consumes: `facts.skus: Array<{id:string}>` and `facts.skuFacts: Array<{skuCode:string, skuId?:string, label?:string, facts:object}>`.
- Produces: `invalidGroupedFactSkuIds(facts, field): string[]` server helper and equivalent client validation; a required field is satisfied only by one valid fact group for every selected SKU, with no unexpected group.

- [ ] **Step 1: Add client and server failing cases**

Add assertions covering missing, empty, duplicate, unexpected, and colliding identities:

```javascript
assert.throws(() => validatePromptOptimizationRequiredFacts(
  ["core_selling_point"],
  {
    skus: [{ id: "03" }, { id: "04" }],
    skuFacts: [{ skuCode: "03", facts: { claims: ["Rose shine"] } }]
  }
), /04/);

assert.throws(() => validateSelectedSlots(
  ["core_selling_point"],
  {
    skus: [{ id: "03" }, { id: "sku_03" }],
    skuFacts: [{ skuId: "sku_03", skuCode: "03", facts: { claims: ["Rose shine"] } }]
  }
), /sku_03/);
```

`core_selling_point` is the existing catalog slot whose `requiredFacts` contains `claims`.

- [ ] **Step 2: Run focused tests and capture RED**

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:temu-suite-template
```

Expected: the new missing/collision assertions fail because one grouped fact currently satisfies the entire field.

- [ ] **Step 3: Implement minimal one-to-one validation**

In `server/services/temuSlotCatalog.js`, add `hasValue(value)` and `invalidGroupedFactSkuIds(facts, field)` that groups strictly by trimmed `skuCode`, requires exactly one group per selected `facts.skus[].id`, checks the requested field, and returns unexpected group identities. Use it from `hasRequiredFact` and include `{ field, missingSkuIds }` in the existing `VALIDATION_ERROR` details.

Mirror the same identity rules inside `validatePromptOptimizationRequiredFacts` in `productCardUiAdapters.js`; include failing SKU IDs in the thrown message.

- [ ] **Step 4: Run focused tests and capture GREEN**

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:temu-suite-template
npm.cmd run verify:prompt-optimization
```

Expected: all exit `0`, and common top-level facts continue to satisfy the field without grouped SKU facts.

- [ ] **Step 5: Commit the identity contract**

```powershell
git add productCardUiAdapters.js server/services/temuSlotCatalog.js server/scripts/verifyProductCardUi.js server/scripts/verifyTemuSuiteTemplate.js
git commit -m "fix: validate required facts for every selected SKU"
```

### Task 5: Preserve reviewed submission and plan progress through orchestration failures

**Files:**
- Modify: `productCardUiAdapters.js`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Test: `server/scripts/verifyProductCardUi.js`
- Test: `server/scripts/verifyPromptOptimization.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Produces: `prepareReviewedProductCardSubmission(options): Promise<Readonly<ProductCardSubmission>>`.
- Produces: `runPromptOptimizationPlanCreation(options): Promise<{productCardSubmission,task,standardAssets,styleAssets,productFacts,plan}>`.
- Preserves: `onTaskCreated(task)`, `onAssetsReady({standardAssets,styleAssets})`, and `onPlanCreated(plan)` callbacks before later operations can fail.

- [ ] **Step 1: Add failing behavior tests for stale review and analyzed-plan failure**

Add an adapter test that freezes the reviewed submission and forces `/analyze` to reject after plan creation:

```javascript
const progress = { taskId: "", standardAssetIds: [], styleAssetIds: [], planId: "" };
await assert.rejects(() => runPromptOptimizationPlanCreation({
  collectInput: () => ({
    productName: "Audit Product", brand: "FRAME", dimensions: "", packageText: [],
    skus: [], claims: [], ingredients: [], accessories: [], craft: [],
    usageAdvice: [], afterSales: [], standardFiles: [], standardLibraryAssets: [],
    styleFiles: [], styleLibraryAssets: [],
    suiteSlots: [{ slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" }],
    selectedSlotIds: ["hero"], visualStyle: ""
  }),
  productCardChooser: {
    prepareProductCardSubmission: async (_workflow, currentFacts) => ({
      productFacts: currentFacts(), productCardSource: null, expectedSelection: null
    }),
    createBackendTask: async () => ({ id: "task_creation_progress" })
  },
  uploadAssets: async (_taskId, _files, type) => type === "product_standard"
    ? [{ id: "asset_creation_progress" }]
    : [],
  reuseAssets: async () => [],
  apiRequest: async (path) => {
    if (path === "/api/prompt-optimizations") return { plan: { id: "plan_creation_progress" } };
    throw new Error("analyze failed");
  },
  onTaskCreated: (task) => { progress.taskId = task.id; },
  onAssetsReady: ({ standardAssets, styleAssets }) => {
    progress.standardAssetIds = standardAssets.map((asset) => asset.id);
    progress.styleAssetIds = styleAssets.map((asset) => asset.id);
  },
  onPlanCreated: (plan) => { progress.planId = plan.id; }
}), /analyze failed/);
assert.deepEqual(progress, {
  taskId: "task_creation_progress",
  standardAssetIds: ["asset_creation_progress"],
  styleAssetIds: [],
  planId: "plan_creation_progress"
});
```

Use existing valid input/chooser fixtures and assert a refreshed stale/archived card marks `needsReview` and blocks task creation.

- [ ] **Step 2: Run focused tests and capture RED**

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-optimization-ui
```

Expected: new tests fail because the reviewed-submission seam and orchestration helper are absent.

- [ ] **Step 3: Implement reviewed submission preparation**

Add recursive `freezeProductCardSubmission(value)` and `prepareReviewedProductCardSubmission(options)` to `productCardUiAdapters.js`. Refresh the chooser immediately before submission, route `NOT_FOUND`/`PRODUCT_CARD_ARCHIVED` back to review/search, compare with `reviewStepAfterRefresh`, and return a deeply frozen snapshot containing `productFacts`, `productCardSource`, and `expectedSelection`.

Wire `app.js`'s existing chooser method to this adapter instead of duplicating the refresh boundary.

- [ ] **Step 4: Implement the orchestration seam**

Add `runPromptOptimizationPlanCreation(options)` to perform, in order: collect input, prepare reviewed submission, create atomic or ordinary task, emit task callback, upload/reuse assets, emit asset callback, build/validate facts, create plan, emit plan callback, then analyze. Replace only the equivalent inline block in `promptOptimizationWorkspace.js` and preserve current UI stage/progress rendering.

- [ ] **Step 5: Run focused tests and capture GREEN**

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:product-card-http
```

Expected: all exit `0`; a plan ID remains observable when analyze fails, and stale reviewed content cannot create a task.

- [ ] **Step 6: Commit the orchestration contract**

```powershell
git add productCardUiAdapters.js app.js promptOptimizationWorkspace.js server/scripts/verifyProductCardUi.js server/scripts/verifyPromptOptimization.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: preserve reviewed product card orchestration"
```

### Task 6: Fully decode images and enforce aggregate upload limits

**Files:**
- Modify: `server/middleware/upload.js`
- Modify: `.env.example`
- Modify: `package.json`
- Modify: `package-lock.json`
- Test: `server/scripts/verifyProductCardHttp.js`

**Interfaces:**
- Produces: `detectedImageType(buffer): Promise<null|{mimeType:string,extension:string,pixelCount:number,pages:number}>`.
- Consumes: `UPLOAD_MAX_TOTAL_SIZE` default `26214400`, `UPLOAD_MAX_TOTAL_PIXELS` default `40000000`, and `UPLOAD_MAX_TOTAL_PAGES` default `100`.
- Preserves: cleanup of every request file before forwarding a validation error.

- [ ] **Step 1: Add truncated/CRC and aggregate-limit HTTP tests**

Extend existing image fixtures with corrupted PNG CRC, bytes after PNG IEND/JPEG EOI/GIF trailer/WebP RIFF boundary, truncated valid-format images, two one-pixel PNG files, and a valid image whose decoder must yield to the event loop.

Add a reusable limit assertion:

```javascript
async function assertUploadLimit(envName, limit, fixtures, label) {
  const previous = process.env[envName];
  process.env[envName] = String(limit);
  try {
    const result = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      body: imageForm(fixtures, fixtures.map(() => ({ productSkuId: sku.id, role: "angle" })))
    });
    assert.equal(result.response.status, 400, label);
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBefore, `${label} leaves no upload files`);
  } finally {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
  }
}
```

Call it for total bytes, pixels, and pages with the limit set to one less than the two-file aggregate.

- [ ] **Step 2: Run the HTTP test and capture RED**

```powershell
npm.cmd run verify:product-card-http
```

Expected: malformed boundary/CRC or aggregate-limit cases fail against the current synchronous header-only checks.

- [ ] **Step 3: Add the minimum dependency/security floor**

Set:

```json
{
  "engines": { "node": ">=20.15.0" },
  "dependencies": {
    "adm-zip": "^0.6.0",
    "sharp": "^0.35.3"
  }
}
```

Preserve all other resolved dependencies and scripts, then run:

```powershell
npm.cmd install --package-lock-only --ignore-scripts
npm.cmd install --ignore-scripts
```

Expected: resolved lockfile includes Sharp platform packages and `adm-zip` 0.6.x; no unrelated dependency is removed.

- [ ] **Step 4: Implement decode, structure, and aggregate validation**

In `server/middleware/upload.js`:

- use `sharp(buffer, { animated: true, failOn: "warning", limitInputPixels, sequentialRead: true })`;
- await both `metadata()` and `stats()` so compressed payloads are fully decoded;
- validate PNG chunks and CRC with `zlib.crc32`, require IEND at EOF;
- require JPEG EOI, GIF trailer with valid frame bounds/sub-blocks, and WebP RIFF length at EOF;
- derive MIME/extension only from decoded format;
- accumulate request bytes before decode and decoded pixels/pages while iterating;
- on any limit/format error, reuse `removeRequestFiles(files)` before `next(error)`.

Add the three non-secret limits to `.env.example`.

- [ ] **Step 5: Run focused tests and capture GREEN**

```powershell
npm.cmd run verify:product-card-http
npm.cmd run verify:multi-upload
npm.cmd run verify:http
```

Expected: all exit `0`; valid PNG/JPEG/GIF/WebP upload, malformed rejection, aggregate rejection, and cleanup assertions pass.

- [ ] **Step 6: Commit upload hardening**

```powershell
git add server/middleware/upload.js server/scripts/verifyProductCardHttp.js .env.example package.json package-lock.json
git commit -m "fix: fully validate aggregate image uploads"
```

### Task 7: Synchronize production artifacts with the integrated application

**Files:**
- Modify if required: `Dockerfile`, `deploy/env/production.env.example`, `deploy/docker-compose.production.yml`
- Modify if required: `server/scripts/verifyProductionArtifacts.js`, `server/scripts/verifyProductionSecurity.js`, `server/scripts/verifyOperationsArtifacts.js`
- Modify if required: production runbooks that list runtime keys or Node requirements

**Interfaces:**
- Consumes: Node >=20.15.0 and the three upload aggregate environment keys.
- Produces: production image/config verification aligned with the integrated package and without changing the approved topology or Provider defaults.

- [ ] **Step 1: Add failing production assertions before artifact edits**

Add exact assertions that the Docker base satisfies Node 20.15+ (the existing `node:22-bookworm-slim` is valid), production env examples contain all three aggregate limits, Compose passes them to `frame-app`, and no public `3000`/`5432` binding or real Provider default appears.

- [ ] **Step 2: Run production artifact tests and capture RED if synchronization is missing**

```powershell
npm.cmd run verify:production-artifacts
npm.cmd run verify:production-security
npm.cmd run verify:operations-artifacts
```

Expected: any missing new environment contract fails with a named assertion; existing topology/security assertions remain green.

- [ ] **Step 3: Make the minimum production synchronization**

Add only:

```dotenv
UPLOAD_MAX_TOTAL_SIZE=26214400
UPLOAD_MAX_TOTAL_PIXELS=40000000
UPLOAD_MAX_TOTAL_PAGES=100
```

to the reviewed example/Compose contract where the application consumes it. Do not edit live ECS configuration or add secrets to repository files.

- [ ] **Step 4: Run production tests and commit**

```powershell
npm.cmd run verify:production-artifacts
npm.cmd run verify:production-security
npm.cmd run verify:operations-artifacts
npm.cmd run verify:cohost-ingress
git add Dockerfile deploy docs/operations server/scripts/verifyProductionArtifacts.js server/scripts/verifyProductionSecurity.js server/scripts/verifyOperationsArtifacts.js
git diff --cached --check
git commit -m "ops: align production artifacts with integrated runtime"
```

Stage only files actually changed. If the existing artifacts already satisfy all assertions, do not create an empty commit.

### Task 8: Full verification and independent review gate

**Files:**
- Create: `.superpowers/sdd/2026-08-06-main-production-integration/final-review.md` (local evidence unless the existing SDD convention requires committing it)
- Do not modify implementation unless a verified finding requires a fix round

**Interfaces:**
- Consumes: complete candidate from Tasks 2–7.
- Produces: evidence that branch deletion conditions are met.

- [ ] **Step 1: Run repository-wide verification from a clean dependency state**

```powershell
npm.cmd run encoding:check
npm.cmd run verify
npm.cmd run verify:production
git diff --check
git status --short --branch
```

Expected: all commands exit `0`; only ignored SDD evidence may be absent from status; no uncommitted source changes remain.

- [ ] **Step 2: Verify history, scope, and protected blobs mechanically**

```powershell
git merge-base --is-ancestor f603674ec1e7f82df85df6f611a67745afe03b4b HEAD
git merge-base --is-ancestor 469908fea8a76d1335e5ff9fe0b5b42474928458 HEAD
git ls-tree HEAD -- a.md baozhen.md prompt.md
git diff --quiet main -- a.md baozhen.md prompt.md
git diff --name-only main...HEAD | Select-String -Pattern 'salary|boss|tmp/'
git -C 'C:\Users\EDY\Desktop\project_demo-main' status --short --branch
```

Expected: both ancestor checks exit `0`; protected blobs match exact global values; forbidden-artifact search returns no match; dirty-primary status is unchanged.

- [ ] **Step 3: Perform an independent review of the full range**

Review `f603674ec1e7f82df85df6f611a67745afe03b4b..HEAD` against the design and record findings by severity. Reject the candidate for any unresolved finding that:

- drops a current-main feature or verification script;
- exposes FRAME/PostgreSQL directly or weakens GitLab cohost rollback;
- bypasses workspace/object authorization or accepts identity override headers;
- weakens image cleanup/limits or Product Card one-to-one identity checks;
- prints credentials, signed URLs, public IP, or enables a billed Provider;
- modifies protected Markdown or imports unrelated artifacts.

For each finding, add a focused failing test, run RED, implement the minimum fix, run GREEN, commit, and repeat Steps 1–3. Stop after five fix rounds and ask for direction if a finding remains.

- [ ] **Step 4: Record final candidate evidence**

Record candidate SHA, verification commands/exit codes, review result, protected blobs, source ancestor checks, and unchanged primary-worktree status. Do not record secrets or live infrastructure identifiers.

### Task 9: Delete only authorized obsolete branches

**Files:**
- Remove worktrees only: `.worktrees/sku-confirmation-feedback`, `.worktrees/product-card-final-audit`
- Delete refs only: authorized local/remote branches listed below
- Preserve: `main`, `codex/single-ecs-public-deployment`, `codex/main-production-integration`

**Interfaces:**
- Consumes: Task 8 green verification/review evidence and exact recovery SHAs from Task 1.
- Produces: simplified branch/worktree inventory while all deleted tips remain recoverable from the ledger.

- [ ] **Step 1: Revalidate every deletion target immediately before mutation**

```powershell
git status --short --branch
git worktree list --porcelain
git branch --format='%(refname:short) %(objectname)' --list 'codex/workspace-isolation-migration' 'codex/sku-auto-generation' 'codex/sku-confirmation-feedback' 'codex/product-card-final-audit'
git branch -r --format='%(refname:short) %(objectname)' --list 'origin/codex/audio-first-video-demo' 'gitlab/codex/audio-first-video-demo'
git -C '..\sku-confirmation-feedback' status --porcelain
git -C '..\product-card-final-audit' status --porcelain
```

Expected: exact SHAs equal the Task 1 ledger; both removable worktrees are clean; audio remote refs both equal `03b6c8354fd68c4948c008469d1650ca37c87bae`.

- [ ] **Step 2: Delete the two authorized remote audio branches**

```powershell
git push origin --delete codex/audio-first-video-demo
git push gitlab --delete codex/audio-first-video-demo
git ls-remote --heads origin codex/audio-first-video-demo
git ls-remote --heads gitlab codex/audio-first-video-demo
```

Expected: both pushes succeed and both readbacks are empty. This does not push the integration branch.

- [ ] **Step 3: Remove obsolete clean worktrees without force**

```powershell
git worktree remove 'C:\Users\EDY\Desktop\project_demo-main\.worktrees\sku-confirmation-feedback'
git worktree remove 'C:\Users\EDY\Desktop\project_demo-main\.worktrees\product-card-final-audit'
git worktree list --porcelain
```

Expected: both paths disappear from the worktree list. If Git refuses because either is dirty, stop and inspect; do not use `--force`.

- [ ] **Step 4: Delete exact authorized local branch refs**

After confirming each ref still equals its ledger SHA:

```powershell
git branch -D codex/workspace-isolation-migration
git branch -D codex/sku-auto-generation
git branch -D codex/sku-confirmation-feedback
git branch -D codex/product-card-final-audit
```

Expected: only these four refs are deleted. `sku-confirmation-feedback` is not merged because its old confirmation state machine is intentionally obsolete; Product Card has already been semantically ported and verified.

- [ ] **Step 5: Run final non-regression and inventory checks**

```powershell
npm.cmd run verify:production
git status --short --branch
git branch --format='%(refname:short) %(objectname)'
git worktree list --porcelain
git -C 'C:\Users\EDY\Desktop\project_demo-main' status --short --branch
git ls-remote --heads origin codex/main-production-integration
git ls-remote --heads gitlab codex/main-production-integration
```

Expected: production verification exits `0`; integration worktree is clean; protected branches remain; primary dirty worktree is unchanged; both integration-branch remote lookups are empty; ECS has not been contacted or changed.
