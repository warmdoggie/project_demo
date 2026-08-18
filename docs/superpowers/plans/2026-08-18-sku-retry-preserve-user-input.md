# SKU Retry Preserve User Input Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the SKU “safe simplified” retry with a visible, direct retry that preserves the current prompt and every SKU fact while retaining backend compatibility for old requests.

**Architecture:** Keep the existing SKU generation endpoint and two-slot job contract. Make the prompt compiler treat `safeSimplified` only as a legacy empty-prompt compatibility input, remove that flag from the new browser request path, and expose a `retryCurrentInput()` controller action. Render the policy recovery action beside the failure guidance and keep all provider, timeout, concurrency, and automatic-retry boundaries unchanged.

**Tech Stack:** Node.js 22 CommonJS, Express service layer, browser-native JavaScript, HTML/CSS, `node:assert/strict` verification scripts.

## Global Constraints

- Preserve `userPrompt`, `facts.productType`, `facts.skuName`, `facts.colorDescription`, `facts.colorValue`, `facts.textureType`, and `facts.notes`; only existing leading/trailing whitespace trimming is allowed.
- “按当前描述重试” submits immediately without a confirmation dialog.
- A user click creates one new SKU job group with `requestedCount=2`; no automatic follow-up job is allowed.
- Do not modify the current reference images, runtime model, `1:1`/`draft` configuration, three-minute timeout, provider transport, or concurrency settings.
- Keep accepting legacy `safeSimplified=true`, but never use it to remove or rewrite user input.
- Do not call a live APIMart generation API during automated implementation or verification.
- Limit changes to the SKU policy-recovery path, its tests, and its verified error-catalog entry.

---

## File Structure

- `server/services/skuImagePromptCompiler.js`: compile complete SKU input while retaining the legacy empty-prompt compatibility boundary.
- `server/services/skuImageService.js`: unchanged adapter that continues passing the legacy field into the compiler; covered to prove compatibility.
- `skuImageWorkspace.js`: submit current state through `retryCurrentInput()` and render policy-recovery state.
- `index.html`: place the current-input retry and fee/risk guidance directly below the failure header.
- `styles.css`: provide compact policy-recovery layout without overriding `[hidden]`.
- `server/scripts/verifySkuImagePromptCompiler.js`: compiler RED/GREEN contract.
- `server/scripts/verifySkuImageService.js`: service-level compatibility and two-slot contract.
- `server/scripts/verifySkuImageHttp.js`: HTTP-level compatibility and persisted prompt contract.
- `server/scripts/verifySkuImageUi.js`: controller payload, direct click, visibility, copy, disabled state, and static markup contracts.
- `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`: replace the obsolete “input deletion” recovery guidance after the repair is verified.

---

### Task 1: Preserve every input at the prompt compiler boundary

**Files:**
- Modify: `server/scripts/verifySkuImagePromptCompiler.js:40-61`
- Modify: `server/scripts/verifySkuImageService.js:77-101`
- Modify: `server/scripts/verifySkuImageHttp.js:164-188`
- Modify: `server/services/skuImagePromptCompiler.js:40-70`

**Interfaces:**
- Consumes: `compileSkuImagePrompt({ kind, userPrompt, facts, assetIds, safeSimplified })`.
- Produces: the same prompt object shape (`userPrompt`, `renderedPromptText`, `negativePrompt`, `preservedElements`, `assetManifest`) with complete input content even when `safeSimplified === true`.
- Preserves: legacy `safeSimplified=true` may still compile an empty `userPrompt`; normal requests still require a non-empty prompt.

- [ ] **Step 1: Change the compiler verifier to require complete legacy-input preservation**

Replace the old omission assertion with explicit positive assertions:

```js
assert.match(safeSimplified.userPrompt, /omit this free text/i);
assert.match(safeSimplified.userPrompt, /omit this SKU name/i);
assert.match(safeSimplified.userPrompt, /omit these notes/i);
assert.match(safeSimplified.userPrompt, /lip gloss|warm red|#D7193F|glossy liquid/i);
assert.match(safeSimplified.userPrompt, /Preserve the supplied product packaging/i);
assert.match(safeSimplified.userPrompt, /simple bright background/i);
```

Keep the existing `doesNotThrow` case for an empty legacy safe request so the compatibility boundary remains explicit.

- [ ] **Step 2: Change the service and HTTP verifiers to require all fields and two outputs**

In both verifier scripts, replace `doesNotMatch` with:

```js
const retryPrompt = safeStarted.jobs[0].job.prompt.userPrompt;
assert.match(retryPrompt, /omit this free text/i);
assert.match(retryPrompt, /omit this SKU name/i);
assert.match(retryPrompt, /omit these notes/i);
assert.equal(safeStarted.jobs[0].job.requestedCount, 2);
```

Use the corresponding HTTP response expression in `verifySkuImageHttp.js`:

```js
const retryJob = safeRetry.payload.data.jobs[0].job;
assert.match(retryJob.prompt.userPrompt, /omit this free text/i);
assert.match(retryJob.prompt.userPrompt, /omit this SKU name/i);
assert.match(retryJob.prompt.userPrompt, /omit these notes/i);
assert.equal(retryJob.requestedCount, 2);
```

- [ ] **Step 3: Run the focused tests to verify RED**

Run:

```powershell
npm.cmd run verify:sku-image-prompt
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
```

Expected: each changed preservation assertion fails because the current compiler omits free text, SKU name, and notes in legacy safe mode.

- [ ] **Step 4: Implement the minimum compiler change**

Keep the existing validation compatibility, but include all content unconditionally:

```js
const requestedPrompt = text(userPrompt);
if (!requestedPrompt && safeSimplified !== true) throw invalid("SKU image prompt is required");

const context = [
  facts.productType && `product type: ${facts.productType}`,
  facts.skuName && `SKU: ${facts.skuName}`,
  color && `color: ${color}`,
  facts.textureType && `texture: ${facts.textureType}`,
  facts.notes && `notes: ${facts.notes}`
].filter(Boolean).join("; ");

const renderedPromptText = [
  identity,
  requestedPrompt,
  context && `Optional product context: ${context}.`,
  task,
  safeSimplified === true ? background : ""
].filter(Boolean).join(" ");
```

Keep the existing return expression so normal prompt rendering remains byte-for-byte stable and legacy safe rendering still includes the background once:

```js
userPrompt: safeSimplified === true ? renderedPromptText : `${renderedPromptText} ${background}`
```

- [ ] **Step 5: Run the focused tests to verify GREEN**

Run the three commands from Step 3.

Expected: all three exit `0`; the compiler accepts the legacy field, preserves all supplied text, and the service/HTTP job remains a two-output group.

- [ ] **Step 6: Commit the backend contract change**

```powershell
git add -- server/services/skuImagePromptCompiler.js server/scripts/verifySkuImagePromptCompiler.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js
git commit -m "fix: preserve sku retry prompt input"
```

---

### Task 2: Submit current workspace state without the legacy flag

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js:410-443`
- Modify: `skuImageWorkspace.js:267-356`

**Interfaces:**
- Consumes: controller state `{ userPrompt, facts, assets, taskId }` restored from the active SKU task.
- Produces: `controller.retryCurrentInput(): Promise<void>`.
- Request contract: `POST /api/sku-images/:taskId/generations` with current `userPrompt`, a copied `facts` object, current `assetIds`, `kinds: ["texture"]`, `modelConfig: { size: "1:1", quality: "draft" }`, and a new `idempotencyKey`; no `safeSimplified` property.

- [ ] **Step 1: Replace the controller test with a complete current-input payload assertion**

In the restored content-policy scenario, assert the new interface and request:

```js
assert.equal(typeof controller.retryCurrentInput, "function");
await controller.retryCurrentInput();
assert.equal(requests.length, 1);
assert.equal(requests[0].body.userPrompt, "Artist free text that must be omitted by the safe compiler.");
assert.deepEqual(requests[0].body.facts, {
  productType: "lip gloss",
  skuName: "03 Coral",
  colorDescription: "warm coral",
  colorValue: "",
  textureType: "glossy",
  notes: "artist notes"
});
assert.deepEqual(requests[0].body.assetIds, ["product_policy"]);
assert.equal(Object.hasOwn(requests[0].body, "safeSimplified"), false);
assert.equal(typeof requests[0].body.idempotencyKey, "string");
```

Keep one compatibility assertion for the old controller name during this intermediate task:

```js
assert.equal(typeof controller.safeSimplifiedRetry, "function");
```

The alias must call the new current-input action and must not restore the old request flag.

- [ ] **Step 2: Run the UI verifier to verify RED**

Run:

```powershell
npm.cmd run verify:sku-image-ui
```

Expected: FAIL because `retryCurrentInput` is not exported and the current safe action sends `safeSimplified: true`.

- [ ] **Step 3: Remove the legacy mode from the browser request producer**

Change `runKinds(options = {})` to `runKinds()`, always require `state.userPrompt.trim()`, and remove `safeSimplified` from the request body:

```js
async function runKinds() {
  if (!state.taskId || !state.assets.length) throw new Error("请选择商品参考图后重新生成");
  if (!state.userPrompt.trim()) throw new Error("请填写 SKU 图生成要求");
  // existing submission, polling, and result handling stay unchanged
}
```

Add and export the explicit action, then temporarily retain the old controller name as an alias so the still-unmodified markup remains functional at this independently testable commit:

```js
function retryCurrentInput() {
  return runKinds();
}

function safeSimplifiedRetry() {
  return retryCurrentInput();
}
```

Keep `regenerate()` as the edit-first action. Export both names in this task; Task 3 removes the alias together with the obsolete button binding.

- [ ] **Step 4: Run the UI verifier to verify the controller contract is GREEN**

Run:

```powershell
npm.cmd run verify:sku-image-ui
```

Expected: the whole verifier exits `0`; the temporary alias keeps the old button functional while all requests already preserve current input.

- [ ] **Step 5: Commit the controller change**

```powershell
git add -- skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "fix: submit current sku retry input"
```

---

### Task 3: Put the direct retry and risk copy beside the policy failure

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js:1198-1220`
- Modify: `server/scripts/verifySkuImageUi.js:1442-1472`
- Modify: `index.html:1004-1015`
- Modify: `skuImageWorkspace.js:489-518`
- Modify: `skuImageWorkspace.js:546-553`
- Modify: `styles.css:10918-10945`

**Interfaces:**
- Consumes: `contentPolicyFailed` derived from persisted slot `failureCategory`.
- Produces: DOM IDs `skuImagePolicyRecovery`, `skuImagePolicyHelp`, and `skuImageRetryCurrentInput`.
- Click binding: `skuImageRetryCurrentInput` calls `controller.retryCurrentInput()` exactly once through the existing `run()` UI error wrapper.

- [ ] **Step 1: Write failing mounted-UI assertions for placement, copy, and visibility**

Update the content-policy harness assertions:

```js
assert.equal(byId("skuImageRetryTexture").hidden, false);
assert.equal(byId("skuImageRetryTexture").textContent, "编辑后重新生成");
assert.equal(byId("skuImagePolicyRecovery").hidden, false);
assert.equal(byId("skuImageRetryCurrentInput").hidden, false);
assert.equal(byId("skuImageRetryCurrentInput").textContent, "按当前描述重试");
assert.match(byId("skuImagePolicyHelp").textContent, /重新生成 2 张/);
assert.match(byId("skuImagePolicyHelp").textContent, /可能产生费用/);
assert.match(byId("skuImagePolicyHelp").textContent, /参考图未变.*仍可能失败/);
```

After restoring a timeout failure, assert:

```js
assert.equal(byId("skuImagePolicyRecovery").hidden, true);
```

Prove that the click path is direct and has no confirmation branch through the source contract:

```js
assert.ok(workspaceSource.includes(
  'bind("skuImageRetryCurrentInput", "click", () => run(() => controller.retryCurrentInput()'
));
assert.ok(!workspaceSource.includes("confirm("));
```

The controller request assertion from Task 2 proves the bound method sends one complete request without `safeSimplified`.

- [ ] **Step 2: Write failing static HTML/CSS/source assertions**

Require the new IDs and copy, remove the obsolete label, and require the new binding:

```js
for (const required of [
  'id="skuImagePolicyRecovery"',
  'id="skuImagePolicyHelp"',
  'id="skuImageRetryCurrentInput"'
]) assert.ok(html.includes(required), `Missing SKU policy recovery contract: ${required}`);

assert.ok(html.includes("按当前描述重试"));
assert.ok(!html.includes("安全精简描述重试"));
assert.ok(styles.includes(".sku-image-policy-recovery"));
assert.ok(styles.includes(".sku-image-policy-recovery[hidden]"));
assert.ok(workspaceSource.includes('bind("skuImageRetryCurrentInput", "click"'));
assert.ok(!workspaceSource.includes('bind("skuImageSafeRetryButton", "click"'));
assert.ok(!workspaceSource.includes("safeSimplifiedRetry"));
```

- [ ] **Step 3: Run the UI verifier to verify RED**

Run:

```powershell
npm.cmd run verify:sku-image-ui
```

Expected: FAIL on missing new policy-recovery DOM IDs, copy, CSS, and click binding.

- [ ] **Step 4: Move the policy action below the result header**

Remove `skuImageSafeRetryButton` from `.sku-image-retry-actions` and add:

```html
<div id="skuImagePolicyRecovery" class="sku-image-policy-recovery" hidden>
  <p id="skuImagePolicyHelp" class="sku-image-policy-help"></p>
  <button type="button" id="skuImageRetryCurrentInput" class="secondary-button small">按当前描述重试</button>
</div>
```

Keep `skuImageRetryTexture` in the header for the edit-first flow.

- [ ] **Step 5: Render and bind the new recovery action**

Replace the old safe-button block with:

```js
const policyRecovery = byId("skuImagePolicyRecovery");
if (policyRecovery) policyRecovery.hidden = !contentPolicyFailed;

const retryCurrentInput = byId("skuImageRetryCurrentInput");
if (retryCurrentInput) {
  retryCurrentInput.hidden = !contentPolicyFailed;
  retryCurrentInput.disabled = !state.taskId
    || !state.assets.length
    || !state.userPrompt.trim()
    || ["uploading", "submitting", "generating"].includes(state.phase);
}

const policyHelp = byId("skuImagePolicyHelp");
if (policyHelp) policyHelp.textContent = contentPolicyFailed
  ? "将按当前描述和参考图重新生成 2 张，可能产生费用；若参考图未变，内容审核仍可能失败。"
  : "";
```

Bind the direct action:

```js
bind("skuImageRetryCurrentInput", "click", () => (
  run(() => controller.retryCurrentInput(), "skuImageTextureStatus")
));
```

Remove the temporary `safeSimplifiedRetry()` alias and its export at the same time; no browser code retains the obsolete name after this task.

- [ ] **Step 6: Add compact policy-recovery styling**

Replace the standalone help margin with a bounded layout:

```css
.sku-image-policy-recovery {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin: -4px 0 14px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-soft);
}

.sku-image-policy-recovery[hidden] { display: none; }
.sku-image-policy-help { margin: 0; }
```

Reuse existing button and responsive wrapping styles; do not introduce new visual tokens.

- [ ] **Step 7: Run UI and focused recovery verification**

Run:

```powershell
npm.cmd run verify:sku-image-ui
npm.cmd run verify:apimart-failure-recovery
```

Expected: both commands exit `0`; the current-input button is visible only for policy failures, is disabled during active phases, and one click sends one two-output request without the legacy browser flag.

- [ ] **Step 8: Commit the UI recovery change**

```powershell
git add -- index.html styles.css skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "fix: expose current input sku retry"
```

---

### Task 4: Catalog the verified repair and run release-readiness checks

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md:214-225`

**Interfaces:**
- Consumes: verified behavior and commit hashes from Tasks 1-3.
- Produces: a corrected catalog entry that no longer recommends hidden input deletion.
- Does not produce: a deployment, live provider call, or production mutation.

- [ ] **Step 1: Update the existing content-policy catalog entry**

Keep its trigger, terminal classification, and non-automatic-retry evidence. Replace the misleading-wrapper, root-cause, recovery, and regression lines with:

```markdown
- Misleading wrapper: Treating the rejection as generic `upstream` caused automatic identical replacement submissions and exposed raw English provider text to artists. The later `安全精简描述重试` recovery label also hid that the compiler deleted free text, SKU name, and notes before creating a new potentially billable task.
- Root cause: The provider terminal classifier originally did not distinguish explicit policy rejection, while the runner's bounded replacement path allowed generic upstream failures to submit again. The recovery controller then overloaded `safeSimplified=true` as an implicit input-mutation instruction instead of preserving the artist's current state.
- Fix: Classify explicit policy text as terminal `content_policy`, localize it at provider and lifecycle boundaries, and exclude it from automatic replacement. SKU recovery preserves the current free text and every structured fact, labels the explicit action `按当前描述重试`, places it beside the failure guidance, and warns that it creates two potentially billable outputs and may fail again when the reference image is unchanged. Legacy `safeSimplified=true` remains accepted but cannot delete user input.
- Regression test: `server/scripts/verifyProviderContracts.js` and `server/scripts/verifyAsyncGeneration.js` prove one provider call and sanitized persistence; the SKU compiler, service, HTTP, and UI verifiers prove complete input preservation, one user-triggered two-slot group, direct UI submission, visible fee/risk copy, and no automatic retry.
```

Add the implementation commit hashes to the entry's `Evidence` line after Tasks 1-3 are committed.

- [ ] **Step 2: Run encoding, focused, and full verification**

Run:

```powershell
npm.cmd run encoding:check
npm.cmd run verify:apimart-failure-recovery
npm.cmd run verify
git diff --check
git status --short
```

Expected: every command exits `0`; `git diff --check` prints nothing; `git status --short` lists only the intended catalog edit before commit. No command contacts live APIMart.

- [ ] **Step 3: Review the final diff against the approved scope**

Run:

```powershell
git diff --stat HEAD~3
git diff -- . ":(exclude)docs/superpowers/specs/2026-08-18-sku-retry-preserve-user-input-design.md" ":(exclude)docs/superpowers/plans/2026-08-18-sku-retry-preserve-user-input.md"
```

Expected: changes are limited to the compiler, SKU workspace, SKU markup/style, four SKU verifiers, and the content-policy catalog entry. Confirm there are no provider, concurrency, timeout, database-schema, or deployment-artifact edits.

- [ ] **Step 4: Commit the verified catalog update**

```powershell
git add -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "docs: catalog preserved sku retry input"
```

- [ ] **Step 5: Record the exact release candidate without deploying it**

Run:

```powershell
git status --short
git rev-parse HEAD
git log -5 --oneline
```

Expected: the worktree is clean and `git rev-parse HEAD` returns the candidate SHA. Stop here. Pushing, backing up PostgreSQL, installing a root operations snapshot, changing production environment variables, and releasing to the ECS each require fresh explicit authorization naming that exact SHA.

---

## Definition of Done

- The browser never removes or rewrites current SKU input during a retry.
- A legacy `safeSimplified=true` request preserves every supplied input field.
- The content-policy recovery action is visible beside the failure guidance and is named “按当前描述重试”.
- The UI states that a click creates two potentially billable outputs and that an unchanged reference image may fail again.
- One click creates one two-slot group; no automatic retry is introduced.
- Targeted recovery verification, encoding verification, and the full project verifier pass without a live provider call.
- The error catalog records the verified behavior and the isolated worktree is clean at an exact candidate SHA.
