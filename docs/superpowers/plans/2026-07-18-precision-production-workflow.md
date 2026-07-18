# Precision Production Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the complete “手工精确需求做图 + AI 辅助” workflow for new briefs, FRAME versions, external source images, exact edits, manual deliveries, fidelity gates, reviews, branches, and performance feedback.

**Architecture:** Extend the existing modular monolith. A focused precision service owns production items and operations; durable generation jobs gain an explicit `exact_edit` contract and Provider capability gate; AI and manual outputs reuse assets, versions, reviews, audit logs, and history. A separate frontend module reuses the suite/single creator shell and visual tokens.

**Tech Stack:** Node.js, Express 5, vanilla JavaScript, HTML/CSS, PostgreSQL/SQLite/JSON collection repositories, existing Provider adapters, script-based verification through `npm run verify`.

## Global Constraints

- Preserve `suite` and `single` behavior.
- Do not build a browser layer editor or automatic precision-layout engine.
- Never overwrite versions; retries create sibling candidates and revisions create children.
- Block unsupported exact edits before job creation and before a paid request; never fall back to ordinary generation.
- Asset roles are `source_image`, `product_standard`, `product_angle`, `layout_reference`, `style_reference`, `model_reference`, `replacement_reference`, `manual_delivery`, or `generated_output`.
- AI output is only a candidate. Precision adoption requires fidelity `passed` plus human approval.
- Reuse `suite-page-head`, `creator-shell`, `brief-inspector`, `canvas-workspace`, `ai-assistant`, shared controls, variables, and breakpoints.
- Keep Chinese files UTF-8 and pass `npm run encoding:check`.

## File Map

**Create:**

- `server/services/precisionWorkflowService.js`: items, operations, manual versions, feedback.
- `server/providers/precisionProviderCapabilities.js`: capability declarations and preflight.
- `server/services/precisionFidelityService.js`: precision verification context and reports.
- `server/routes/precisionWorkflows.js`: HTTP endpoints.
- `precisionWorkspace.js`: isolated frontend state and interactions.
- `server/scripts/verifyPrecisionDomain.js`, `verifyPrecisionProvider.js`, `verifyPrecisionHttp.js`, `verifyPrecisionUi.js`: verification.

**Modify:**

- `server/repositories/jsonRepository.js`, `server/services/taskService.js`, `assetService.js`, `generationService.js`, `generationRunner.js`, `revisionBatchService.js`, `versionService.js`.
- `server/providers/generationProvider.js`, `openaiCompatibleProvider.js`, `mockProvider.js`, `fidelityProvider.js`.
- `server/index.js`, `index.html`, `app.js`, `styles.css`, `package.json`, `.env.example`.
- `README.md`, `PROVIDER_INTEGRATION_RUNBOOK.md`, `docs/PROJECT_DAILY_PROGRESS.md`.

---

### Task 1: Precision domain and complete briefs

**Files:**
- Create: `server/services/precisionWorkflowService.js`
- Create: `server/scripts/verifyPrecisionDomain.js`
- Modify: `server/repositories/jsonRepository.js`
- Modify: `server/services/taskService.js`
- Modify: `package.json`

**Interfaces:**
- `createPrecisionItem(taskId, input, actorId) -> PrecisionItem`
- `getPrecisionWorkspace(taskId) -> { task, items, assets, versions, operations, reviews, feedback }`
- `updatePrecisionItem(itemId, patch, actorId) -> PrecisionItem`
- States: `draft | awaiting_assets | ready | ai_processing | designer_review | manual_in_progress | awaiting_review | revision_needed | adopted | rejected | failed`.

- [ ] **Step 1: Write the failing domain test**

Create an isolated SQLite test that creates a precision task, rejects an incomplete item, creates a valid item, and checks audit/collections:

```js
process.env.STORAGE_DRIVER = "sqlite";
process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-"));
const task = await taskService.createTask({
  title: "LIP-024 精确详情图", workflowType: "precision", imageTypes: ["detail"],
  brief: { layoutRequirement: "exact", productAngle: "俯拍 15 度",
    copyPlacement: "标题左上", modelProfile: "25-30 岁成年女性", outputSize: "1500x1500" }
});
await assert.rejects(
  precision.createPrecisionItem(task.id, { title: "缺失目标" }, "designer-1"),
  (error) => error.code === "VALIDATION_ERROR"
);
const item = await precision.createPrecisionItem(task.id, {
  title: "D-01 核心卖点图", imageType: "detail", outputSize: "1500x1500",
  productionGoal: "严格按参考版式突出持久卖点", operationType: "manual"
}, "designer-1");
assert.equal(item.status, "awaiting_assets");
assert.equal((await precision.getPrecisionWorkspace(task.id)).items[0].id, item.id);
```

- [ ] **Step 2: Run and confirm failure**

Run: `node server/scripts/verifyPrecisionDomain.js`

Expected: FAIL because `precisionWorkflowService` does not exist.

- [ ] **Step 3: Add storage collections and brief fields**

Add `precisionItems`, `precisionOperations`, and `performanceFeedback` arrays to `emptyDatabase`; all repositories inherit `Object.keys(emptyDatabase)`. Extend `normalizeBrief()` with:

```js
productAngle: normalizeString(brief.productAngle),
copyPlacement: normalizeString(brief.copyPlacement),
modelProfile: normalizeString(brief.modelProfile),
outputSize: normalizeString(brief.outputSize),
deliveryDeadline: normalizeString(brief.deliveryDeadline)
```

- [ ] **Step 4: Implement the service minimally**

Validate that the task exists and is `precision`; require `title`, `imageType`, `outputSize`, and `productionGoal`; persist `precision_item` IDs and `precision_item.created` audit entries. Join only task-owned relations in `getPrecisionWorkspace()`.

- [ ] **Step 5: Verify and commit**

Run: `node server/scripts/verifyPrecisionDomain.js`

Expected: `Precision domain verification passed`.

Add `verify:precision-domain` to `package.json`, then:

```powershell
git add package.json server/repositories/jsonRepository.js server/services/taskService.js server/services/precisionWorkflowService.js server/scripts/verifyPrecisionDomain.js
git commit -m "feat: add precision production domain"
```

---

### Task 2: Role-aware sources and manual version branches

**Files:**
- Modify: `server/services/assetService.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/services/versionService.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`

**Interfaces:**
- `registerManualVersion(itemId, { assetId, parentVersionId, title }, actorId) -> GeneratedVersion`
- Asset metadata: `{ precisionItemId, role, sourceVersionId? }`.

- [ ] **Step 1: Add failing assertions**

```js
await assert.rejects(
  assetService.createAsset(task.id, { type: "bad_role", fileName: "x.png", url: "/uploads/x.png" }),
  (error) => error.code === "VALIDATION_ERROR"
);
const source = await assetService.createAsset(task.id, {
  type: "source_image", fileName: "external-v1.png", url: "/uploads/external-v1.png",
  metadata: { precisionItemId: item.id, role: "source_image" }
});
const delivery = await assetService.createAsset(task.id, {
  type: "manual_delivery", fileName: "manual-v2.png", url: "/uploads/manual-v2.png",
  metadata: { precisionItemId: item.id, role: "manual_delivery" }
});
const version = await precision.registerManualVersion(item.id, { assetId: delivery.id, title: "人工 V2" }, "designer-1");
assert.equal(version.sourceType, "manual");
assert.equal(version.verificationStatus, "manual_review_required");
```

- [ ] **Step 2: Run and confirm failure**

Run: `node server/scripts/verifyPrecisionDomain.js`

Expected: FAIL because role validation/manual registration is absent.

- [ ] **Step 3: Implement roles and metadata**

Allow existing general asset types plus the exact precision roles in Global Constraints. Preserve normalized metadata. Precision-only roles require a precision task and matching `precisionItemId`.

- [ ] **Step 4: Implement manual versions**

Validate item/asset/parent ownership and create:

```js
{
  id: createId("version"), taskId: item.taskId, precisionItemId: item.id,
  parentVersionId, versionNumber, imageType: item.imageType, assetId,
  sourceType: "manual", status: "generated", isSelected: false,
  verificationStatus: "manual_review_required", title, createdBy: actorId, createdAt: now
}
```

Set the item to `awaiting_review` and audit `precision.manual_version_created`.

- [ ] **Step 5: Verify regressions and commit**

Run: `node server/scripts/verifyPrecisionDomain.js`

Run: `npm run verify:phase3`

Expected: both PASS.

```powershell
git add server/services/assetService.js server/services/precisionWorkflowService.js server/services/versionService.js server/scripts/verifyPrecisionDomain.js
git commit -m "feat: add precision sources and manual versions"
```

---

### Task 3: Provider capability gate

**Files:**
- Create: `server/providers/precisionProviderCapabilities.js`
- Create: `server/scripts/verifyPrecisionProvider.js`
- Modify: `server/providers/generationProvider.js`
- Modify: `server/providers/mockProvider.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `package.json`

**Interfaces:**
- `getPrecisionCapabilities(name) -> { exactEdit, multipleReferences, roleAwareInputs, editRegion }`
- `assertPrecisionCapabilities(name, requirement) -> capabilities | HttpError`.
- Mock supports all offline capabilities. APIMart requires `APIMART_EXACT_EDIT_ENABLED=true`. Current OpenAI/Gemini transports report `exactEdit: false` until they send the dedicated edit contract.

- [ ] **Step 1: Write the failing capability test**

```js
assert.equal(getPrecisionCapabilities("mock").exactEdit, true);
assert.throws(
  () => assertPrecisionCapabilities("gemini", { multipleReferences: true, editRegion: true }),
  (error) => error.status === 409 && error.code === "PROVIDER_CAPABILITY_UNSUPPORTED"
);
delete process.env.APIMART_EXACT_EDIT_ENABLED;
assert.equal(getPrecisionCapabilities("apimart").exactEdit, false);
process.env.APIMART_EXACT_EDIT_ENABLED = "true";
assert.equal(getPrecisionCapabilities("apimart").exactEdit, true);
```

- [ ] **Step 2: Run and confirm module failure**

Run: `node server/scripts/verifyPrecisionProvider.js`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement registry, preflight, and mock metadata**

Missing capabilities must be returned in `error.details.missingCapabilities`. Export `assertSupports(input)` from `generationProvider.js` and call it before `generate()`. Mock output metadata must echo `operationMode`, source ID, replacement IDs, and edit region.

- [ ] **Step 4: Add safe configuration rules**

Document `APIMART_EXACT_EDIT_ENABLED=false` and `PRECISION_FIDELITY_PROVIDER=mock`. Production config rejects enabled APIMart exact editing without its URL, key, and model.

- [ ] **Step 5: Verify and commit**

Run: `node server/scripts/verifyPrecisionProvider.js`

Run: `npm run verify:providers`

Expected: both PASS. Register `verify:precision-provider`, then:

```powershell
git add .env.example package.json server/config/validateRuntimeConfig.js server/providers/generationProvider.js server/providers/mockProvider.js server/providers/precisionProviderCapabilities.js server/scripts/verifyPrecisionProvider.js
git commit -m "feat: gate precision edits by provider capability"
```

---

### Task 4: Durable exact-edit operations

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/services/revisionBatchService.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/scripts/verifyPrecisionProvider.js`
- Modify: `server/scripts/verifyRevisionBatches.js`

**Interfaces:**
- `createExactEditOperation(itemId, input, actorId) -> { operation, job }`.
- Job adds `operationMode`, `precisionOperationId`, `assetRoles`, `editRegion`, `lockedElements`, `allowedChanges`.
- `assetRoles = { sourceImageId, replacementReferenceIds, referenceIds }`.
- Region is normalized `{ x, y, width, height }`, each value within `[0,1]`.

- [ ] **Step 1: Write a failing apple-replacement contract test**

```js
const result = await precision.createExactEditOperation(item.id, {
  sourceImageId: source.id, replacementReferenceIds: [apple.id],
  instruction: "只把模特右手中的苹果替换为参考苹果",
  editRegion: { x: .58, y: .38, width: .24, height: .31 },
  lockedElements: ["模特身份", "脸部", "手势", "服装", "背景", "构图"],
  allowedChanges: ["右手中的苹果", "苹果边缘", "苹果环境光影"],
  modelConfig: { provider: "mock", size: "1:1" }
}, "designer-1");
assert.deepEqual(result.job.inputAssetIds, [source.id, apple.id]);
assert.equal(result.job.operationMode, "exact_edit");
assert.equal(result.job.assetRoles.sourceImageId, source.id);
```

- [ ] **Step 2: Run and confirm orchestration failure**

Run: `node server/scripts/verifyPrecisionProvider.js`

Expected: FAIL because `createExactEditOperation` is absent.

- [ ] **Step 3: Extend durable generation input**

Validate role IDs belong to the task and occur in `inputAssetIds`; source is mandatory and first. Persist the six exact-edit fields on the job before enqueue.

- [ ] **Step 4: Implement operation creation**

Preflight Provider capabilities before persisting. Store a `precision_operation` record with instruction, roles, region, locks, allowed changes, actor, timestamps, and `queued` status. Create one generation candidate with an idempotency key containing the operation ID.

- [ ] **Step 5: Pass roles through runner/Provider**

Pass job fields unchanged. Order source, replacement references, then other references. Add this manifest to the Provider prompt:

```text
Operation: exact_edit
Image 1: source_image; this is the only image to edit.
Image 2: replacement_reference; match object identity and details.
Locked: 模特身份, 脸部, 手势, 服装, 背景, 构图
Allowed changes: 右手中的苹果, 苹果边缘, 苹果环境光影
```

- [ ] **Step 6: Fix precision revisions**

For precision tasks, `revisionBatchService` always sends `original.assetId` as source, then only explicitly selected references. Keep suite/single behavior intact. Add a regression proving a parent image is never dropped.

- [ ] **Step 7: Verify and commit**

Run: `node server/scripts/verifyPrecisionProvider.js`

Run: `npm run verify:revision-batches`

Expected: both PASS.

```powershell
git add server/services/generationService.js server/services/generationRunner.js server/services/precisionWorkflowService.js server/services/revisionBatchService.js server/providers/openaiCompatibleProvider.js server/scripts/verifyPrecisionProvider.js server/scripts/verifyRevisionBatches.js
git commit -m "feat: add role-aware exact edit jobs"
```

---

### Task 5: Precision fidelity and adoption gate

**Files:**
- Create: `server/services/precisionFidelityService.js`
- Modify: `server/providers/fidelityProvider.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/versionService.js`
- Modify: `server/routes/verificationReports.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`

**Interfaces:**
- `verifyPrecisionVersion(versionId, actorId) -> { report, version }`.
- Checks: `source_preservation`, `product_facts`, `replacement_match`, `local_blend`.
- Statuses: `passed | manual_review_required | failed`.

- [ ] **Step 1: Add failing verification tests**

```js
assert.equal(failed.version.verificationStatus, "failed");
await assert.rejects(
  versionService.selectVersion(failed.version.id),
  (error) => error.code === "FIDELITY_NOT_PASSED"
);
assert.deepEqual(passed.report.checks.map((check) => check.key), [
  "source_preservation", "product_facts", "replacement_match", "local_blend"
]);
```

- [ ] **Step 2: Run and confirm verifier failure**

Run: `node server/scripts/verifyPrecisionDomain.js`

Expected: FAIL because `verifyPrecisionVersion` is absent.

- [ ] **Step 3: Implement verification context**

Load candidate, parent/source asset, product standards, replacement references, edit region, locked elements, and allowed changes from the linked operation. Normalize missing Provider checks to `unknown`, never `match`.

- [ ] **Step 4: Hook exact-edit completion**

For `exact_edit`, move the slot to `verifying`, call `verifyPrecisionVersion()`, then finish as `succeeded`. Leave ordinary generation and TEMU verification paths unchanged.

- [ ] **Step 5: Gate adoption and expose reports**

Any version with `precisionOperationId` requires verification `passed`. Human `approve` review is also required before its item becomes `adopted`. Return summarized source, replacement, product-standard, and generated assets plus region/check reasons through the existing report route.

- [ ] **Step 6: Verify and commit**

Run: `node server/scripts/verifyPrecisionDomain.js`

Run: `npm run verify:fidelity-provider`

Expected: both PASS.

```powershell
git add server/services/precisionFidelityService.js server/providers/fidelityProvider.js server/services/generationService.js server/services/versionService.js server/routes/verificationReports.js server/scripts/verifyPrecisionDomain.js
git commit -m "feat: verify precision edit fidelity"
```

---

### Task 6: Precision HTTP lifecycle and performance branches

**Files:**
- Create: `server/routes/precisionWorkflows.js`
- Create: `server/scripts/verifyPrecisionHttp.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- `GET /api/tasks/:taskId/precision-workspace`
- `POST /api/tasks/:taskId/precision-items`
- `PATCH /api/precision-items/:itemId`
- `POST /api/precision-items/:itemId/exact-edits`
- `POST /api/precision-items/:itemId/manual-versions`
- `POST /api/precision-items/:itemId/performance-feedback`

- [ ] **Step 1: Write failing HTTP tests**

Use the isolated session pattern in `verifyHttpApi.js`. Assert role permissions, create/load/update, exact edit, manual delivery, review, feedback, and that an unsupported Provider returns 409 without creating a job:

```js
const response = await request("POST", `/api/precision-items/${item.id}/exact-edits`, {
  sourceImageId: source.id, instruction: "只修改苹果",
  lockedElements: ["模特", "背景"], allowedChanges: ["苹果"],
  modelConfig: { provider: "gemini" }
}, designerCookie);
assert.equal(response.status, 409);
assert.equal(response.body.error.code, "PROVIDER_CAPABILITY_UNSUPPORTED");
```

- [ ] **Step 2: Run and confirm 404**

Run: `node server/scripts/verifyPrecisionHttp.js`

Expected: FAIL because routes are absent.

- [ ] **Step 3: Implement routes and authorization**

Allow operator/designer/admin to create items; designer/admin to edit and register manual versions; operator/designer/admin to record performance. Delegate validation to the service and respond through `sendSuccess()`.

- [ ] **Step 4: Implement feedback branches**

Persist `{ id, taskId, precisionItemId, versionId, clickRate, conversionRate, inquiryResult, conclusion, action, createdBy, createdAt }`. For `action: "change_expression"`, create a sibling item with `sourceItemId`, `sourceVersionId`, status `ready`, and audit `precision.expression_branch_created`.

- [ ] **Step 5: Mount and verify**

Mount `app.use("/api", precisionWorkflowRoutes)` and serve `/precisionWorkspace.js`.

Run: `node server/scripts/verifyPrecisionHttp.js`

Run: `npm run verify:http`

Expected: both PASS. Register `verify:precision-http`, then:

```powershell
git add package.json server/index.js server/routes/precisionWorkflows.js server/services/precisionWorkflowService.js server/scripts/verifyPrecisionHttp.js
git commit -m "feat: expose precision workflow api"
```

---

### Task 7: Precision workspace matching methods 01 and 02

**Files:**
- Create: `precisionWorkspace.js`
- Create: `server/scripts/verifyPrecisionUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `package.json`

**Interfaces:**
- `window.PrecisionWorkspace = { open, refresh, reset }`.
- Root `#precisionView`; shell `.creator-shell.precision-creator-shell`.

- [ ] **Step 1: Write the failing UI contract test**

```js
assert.ok(html.includes('id="precisionView"'));
assert.ok(html.includes('class="creator-shell precision-creator-shell"'));
assert.ok(html.includes('<script src="precisionWorkspace.js"></script>'));
assert.ok(app.includes('precision: {'));
assert.ok(app.includes('PrecisionWorkspace.open'));
assert.ok(workspace.includes('window.PrecisionWorkspace'));
assert.ok(css.includes('.precision-creator-shell'));
assert.ok(!css.includes('--precision-accent:'));
```

- [ ] **Step 2: Run and confirm missing view**

Run: `node server/scripts/verifyPrecisionUi.js`

Expected: FAIL on `precisionView`.

- [ ] **Step 3: Add shared-shell HTML**

Use the existing structure:

```html
<section class="view canvas-view" id="precisionView">
  <div class="suite-page-head">
    <button type="button" class="back-link" data-back="request">← 返回制作方式</button>
    <div><span class="tag">方式 03</span><strong>手工精确需求做图 + AI 辅助</strong></div>
  </div>
  <div class="creator-shell precision-creator-shell">
    <aside class="brief-inspector"><div class="inspector-scroll" id="precisionBrief"></div></aside>
    <section class="canvas-workspace precision-workspace">
      <div class="canvas-toolbar"><strong>精确制作工作台</strong><small id="precisionStatus">等待资料</small></div>
      <div id="precisionItemList"></div><div class="precision-compare-grid" id="precisionCompare"></div>
    </section>
    <aside class="ai-assistant"><div class="assistant-thread" id="precisionActions"></div></aside>
  </div>
</section>
```

Reuse `suite-field`, `mini-upload`, `canvas-toolbar`, buttons, tags, empty/loading/error/feedback classes. New classes only cover item list, comparison, region overlay, and branch list.

- [ ] **Step 4: Implement isolated frontend state**

```js
window.PrecisionWorkspace = (() => {
  const state = { taskId: null, itemId: null, workspace: null, editRegion: null };
  async function open({ taskId } = {}) {
    if (taskId) state.taskId = taskId;
    if (!state.taskId) throw new Error("precision taskId is required");
    return refresh();
  }
  async function refresh() {
    const response = await fetch(`${window.FRAME_API_BASE_URL || ""}/api/tasks/${state.taskId}/precision-workspace`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error?.message || "无法读取精确制作任务");
    state.workspace = payload.data;
    document.querySelector("#precisionStatus").textContent = `${state.workspace.items.length} 个制作项`;
    return state.workspace;
  }
  function reset() { Object.assign(state, { taskId: null, itemId: null, workspace: null, editRegion: null }); }
  return { open, refresh, reset };
})();
```

Add handlers for classified uploads, item creation/selection, normalized rectangle selection, exact edit, manual delivery, version comparison, review handoff, and performance feedback. Disable submission until source, instruction, locks, allowed changes, and capability are valid.

- [ ] **Step 5: Register navigation and scoped CSS**

Add `views.precision`, include it in canvas mode, route method 03 to it, call `PrecisionWorkspace.open()`, and remove “待开发”. Use existing variables and breakpoints; add only precision geometry:

```css
.precision-creator-shell { grid-template-columns: minmax(260px, 15vw) minmax(560px, 1fr) minmax(320px, 18vw); }
.precision-compare-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.precision-edit-region { position: absolute; border: 2px solid var(--accent); background: var(--accent-soft); }
@media (max-width: 1180px) { .precision-creator-shell { grid-template-columns: 250px minmax(0, 1fr); } }
```

- [ ] **Step 6: Verify and commit**

Run: `node server/scripts/verifyPrecisionUi.js`

Run: `npm run verify:ui-v2`

Run: `npm run verify:generation-ui`

Expected: all PASS. Register `verify:precision-ui`, then:

```powershell
git add package.json index.html app.js styles.css precisionWorkspace.js server/scripts/verifyPrecisionUi.js
git commit -m "feat: add precision production workspace"
```

---

### Task 8: End-to-end, visual, and live-readiness verification

**Files:**
- Modify: `server/scripts/verifyPrecisionHttp.js`
- Modify: `README.md`
- Modify: `PROVIDER_INTEGRATION_RUNBOOK.md`
- Modify: `docs/PROJECT_DAILY_PROGRESS.md`

**Interfaces:** No new runtime interface.

- [ ] **Step 1: Complete the acceptance scenario**

Extend HTTP verification through: new task → multiple items → external source → FRAME source version → role references → exact-edit candidate → fidelity → manual branch → review → adoption → performance feedback → expression branch. Assert audit coverage and unchanged historical versions.

- [ ] **Step 2: Run the complete offline gate**

Run: `npm run verify`

Expected: every check passes without a real AI call.

- [ ] **Step 3: Start an isolated mock environment**

```powershell
$env:STORAGE_DRIVER='sqlite'
$env:AI_PROVIDER='mock'
$env:PRECISION_FIDELITY_PROVIDER='mock'
$env:PORT='3002'
npm run dev
```

Expected: `http://localhost:3002` is ready.

- [ ] **Step 4: Perform browser visual QA**

At the same viewport, capture methods 01, 02, and 03 in dark and day themes. Check shared header, shell geometry, controls, upload blocks, buttons, status feedback, and narrow-screen behavior. Complete the apple replacement and an external-image/manual-delivery flow. Method 03 must visibly belong to the same product.

- [ ] **Step 5: Document safe live smoke testing**

Require explicit `APIMART_EXACT_EDIT_ENABLED=true`, one non-sensitive source, one replacement reference, and a low-cost edit-capable model. Record operation/job/version IDs, model, elapsed time, fidelity result, and sanitized failure. Do not run the paid smoke test without explicit user authorization.

- [ ] **Step 6: Update documentation and commit**

README describes all three methods and the capability gate. Daily progress records test evidence, visual QA, paid-smoke status, limitations, and the next action.

```powershell
git add README.md PROVIDER_INTEGRATION_RUNBOOK.md docs/PROJECT_DAILY_PROGRESS.md server/scripts/verifyPrecisionHttp.js
git commit -m "docs: record precision workflow acceptance"
```

- [ ] **Step 7: Final verification**

Run: `npm run verify`

Expected: PASS. Do not claim live exact-edit quality unless an authorized live smoke also passed.

---

## Spec Coverage

- Three entrances: Tasks 2, 6, 7.
- Complete briefs and per-image production: Tasks 1, 7.
- Exact edits, role-aware assets, product cleanup/background/model/local-effect operations: Tasks 2–4.
- Manual production and deliveries: Task 2.
- Fidelity, locked content, review: Task 5.
- Version branches and no overwrite: Tasks 2, 4, 5, 8.
- Data feedback and expression branches: Task 6.
- Provider preflight/no paid fallback: Task 3.
- Interface consistency and screenshot QA: Tasks 7, 8.
- Audit and acceptance documentation: Tasks 1, 6, 8.
