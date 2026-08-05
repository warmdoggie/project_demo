# AI SKU Prompt Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make AI SKU generation require uploaded product references plus a user-authored Prompt, without the current structured-facts confirmation gate.

**Architecture:** Keep the existing SKU task, upload, polling, candidate selection, and provider pipeline. Add `userPrompt` as the required generation input, make structured facts optional context in the compiler, and derive frontend readiness from uploaded task assets plus a non-empty Prompt.

**Tech Stack:** Browser JavaScript, Express 5, Node.js `assert`, existing generation job/provider services, CSS.

## Global Constraints

- Require 1–2 uploaded PNG, JPEG, or WebP product reference images before generation.
- Require a non-whitespace “SKU 图生成要求” Prompt.
- Keep product type, SKU name, color, color value, texture, and notes optional.
- Keep two product/texture candidates and, when enabled, two model-effect candidates.
- Continue using the runtime image provider; do not force `mock` from the frontend.
- Do not change candidate counts, image size controls, model selection, or other workflows.
- Preserve unrelated working-tree edits, especially the existing homepage assertions in `server/scripts/verifySkuImageUi.js`.

---

### Task 1: Prompt Compiler and Service Contract

**Files:**
- Modify: `server/scripts/verifySkuImagePromptCompiler.js`
- Modify: `server/scripts/verifySkuImageService.js`
- Modify: `server/scripts/verifySkuImageHttp.js`
- Modify: `server/services/skuImagePromptCompiler.js`
- Modify: `server/services/skuImageService.js`

**Interfaces:**
- Consumes: `generateSkuImages(taskId, input, actorId)` where `input.userPrompt` is a string, `input.facts` is optional context, and `input.assetIds` contains 1–2 task-owned assets.
- Produces: `compileSkuImagePrompt({ kind, userPrompt, facts, assetIds })` returning the existing generation prompt object with `userPrompt`, `renderedPromptText`, `negativePrompt`, `preservedElements`, and `assetManifest`.

- [ ] **Step 1: Write failing compiler tests for user Prompt and optional facts**

Replace the confirmation-gate assertion with behavior assertions equivalent to:

```js
const promptDriven = compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "Create a translucent watermelon-red swatch behind the product.",
  facts: { colorValue: "#D7193F" },
  assetIds: ["asset_primary"]
});
assert.match(promptDriven.userPrompt, /translucent watermelon-red swatch/i);
assert.match(promptDriven.userPrompt, /preserve.*packaging.*logo.*text/i);
assert.throws(() => compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "   ",
  assetIds: ["asset_primary"]
}), /prompt is required/i);
```

- [ ] **Step 2: Run the compiler test and verify RED**

Run: `npm.cmd run verify:sku-image-prompt`

Expected: FAIL because `compileSkuImagePrompt` does not yet accept or require `userPrompt` and still requires confirmed facts.

- [ ] **Step 3: Implement the minimal compiler contract**

In `server/services/skuImagePromptCompiler.js`:

```js
function compileSkuImagePrompt({ kind, userPrompt, facts: inputFacts = {}, assetIds = [] }) {
  if (!KINDS.has(kind)) throw invalid("SKU image kind must be texture or model");
  const requestedPrompt = text(userPrompt);
  if (!requestedPrompt) throw invalid("SKU image prompt is required");
  const facts = normalizeSkuImageFacts(inputFacts);
  // validate 1–2 asset IDs as today
  // combine identity preservation + requestedPrompt + optional non-empty facts + kind-specific instruction
}
```

Remove `requireConfirmedFacts`; keep `normalizeSkuImageFacts` for optional metadata. The final prompt must put the user text ahead of optional facts and must retain the current product identity and negative-prompt protections.

- [ ] **Step 4: Run the compiler test and verify GREEN**

Run: `npm.cmd run verify:sku-image-prompt`

Expected: PASS with zero assertion failures.

- [ ] **Step 5: Write failing service and HTTP tests for `userPrompt` propagation**

Update service and HTTP fixtures to include:

```js
userPrompt: "Create a clean SKU image with a watermelon-red translucent swatch."
```

Assert that a created job contains that text:

```js
assert.match(started.jobs[0].job.prompt.userPrompt, /watermelon-red translucent swatch/i);
```

Replace unconfirmed-facts rejection tests with empty-Prompt rejection tests, and assert task title fallback remains stable when `facts.skuName` is absent.

- [ ] **Step 6: Run service and HTTP tests and verify RED**

Run: `npm.cmd run verify:sku-image-service && npm.cmd run verify:sku-image-http`

Expected: FAIL because the service does not pass `input.userPrompt` to the compiler and still derives persisted task identity from required facts.

- [ ] **Step 7: Implement service propagation and safe optional metadata persistence**

In `server/services/skuImageService.js`, pass `input.userPrompt` into each compiler call. Persist `brief.skuImagePrompt` and normalized optional facts. Only replace `task.title` and `task.sku` when `facts.skuName` is non-empty; otherwise preserve existing values.

- [ ] **Step 8: Run Task 1 tests and verify GREEN**

Run: `npm.cmd run verify:sku-image-prompt && npm.cmd run verify:sku-image-service && npm.cmd run verify:sku-image-http`

Expected: all three scripts exit 0.

- [ ] **Step 9: Commit Task 1**

```powershell
git add -- server/scripts/verifySkuImagePromptCompiler.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js server/services/skuImagePromptCompiler.js server/services/skuImageService.js
git commit -m "feat: drive SKU generation from user prompts"
```

---

### Task 2: SKU Workspace Readiness and Request Payload

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js`
- Modify: `skuImageWorkspace.js`

**Interfaces:**
- Consumes: controller calls `setPrompt(value)` after changes to `#skuImageUserPrompt`.
- Produces: controller state includes `userPrompt: string`; generation request bodies include `userPrompt`; readiness requires `state.taskId`, at least one uploaded asset, and `state.userPrompt.trim()`.

- [ ] **Step 1: Write failing controller tests**

Update controller setup so successful generation uses:

```js
controller.setPrompt("Create a glossy red SKU swatch while preserving the package.");
await controller.generate();
const generationRequest = requests.find((item) => item.url.endsWith("/generations"));
assert.equal(generationRequest.body.userPrompt, "Create a glossy red SKU swatch while preserving the package.");
```

Add a focused rejection assertion:

```js
controller.setPrompt("   ");
await assert.rejects(controller.generate(), /填写 SKU 图生成要求/);
```

Remove calls and assertions tied to `confirmFacts()` and `factsConfirmed`. Preserve the pre-existing homepage-title assertions in this test file.

- [ ] **Step 2: Run the UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because `setPrompt` and `state.userPrompt` do not exist.

- [ ] **Step 3: Implement Prompt state and readiness**

In `skuImageWorkspace.js`:

```js
let state = {
  phase: "idle",
  taskId: null,
  assets: [],
  userPrompt: "",
  facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
  // existing groups, selected, and message
};

function setPrompt(value) {
  update({ userPrompt: String(value || "") });
}
```

Delete `factsConfirmed` and `confirmFacts` state transitions. In `runKinds`, reject missing task/assets first and blank Prompt second. Include `userPrompt: state.userPrompt.trim()` in `/generations` requests and stop adding `confirmed: true` to facts.

- [ ] **Step 4: Update rendering and event binding**

Bind `#skuImageUserPrompt` input to `controller.setPrompt`. Enable generation and regeneration only when uploaded assets exist and Prompt is non-empty. Set `#skuImageInputStatus` to one of these prerequisite messages when no active/error message exists:

```js
"请先上传并分析商品参考图"
"请填写 SKU 图生成要求"
""
```

Keep existing submitting, polling, candidate, retry, selection, and save behavior unchanged.

- [ ] **Step 5: Run the UI test and verify GREEN**

Run: `npm.cmd run verify:sku-image-ui`

Expected: PASS with zero assertion failures.

- [ ] **Step 6: Commit Task 2**

```powershell
git add -- server/scripts/verifySkuImageUi.js skuImageWorkspace.js
git commit -m "feat: enable prompt-driven SKU workspace"
```

---

### Task 3: Prompt-First Markup and Honest Disabled Styling

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js`
- Modify: `index.html`
- Modify: `styles.css`

**Interfaces:**
- Consumes: controller expects `#skuImageUserPrompt`, `#skuImageGenerate`, and `#skuImageInputStatus`.
- Produces: an accessible required Prompt textarea, optional fact labels, no confirmation button, and visibly disabled SKU generation controls.

- [ ] **Step 1: Write failing static UI contract assertions**

Add assertions equivalent to:

```js
assert.ok(html.includes('id="skuImageUserPrompt"'));
assert.ok(html.includes('SKU 图生成要求'));
assert.ok(!html.includes('id="skuImageConfirmFacts"'));
assert.ok(styles.includes("#skuImageGenerate:disabled"));
assert.ok(styles.includes(".sku-image-model-toggle:has(input:disabled)"));
```

- [ ] **Step 2: Run the UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because the Prompt textarea and scoped disabled styling do not exist and the confirmation button is still present.

- [ ] **Step 3: Update SKU markup**

In `index.html`, place the required Prompt immediately after the upload/analysis controls:

```html
<label class="sku-image-prompt-field">
  <span>SKU 图生成要求</span>
  <textarea id="skuImageUserPrompt" required placeholder="例如：保持商品包装、Logo 和瓶身结构不变，在产品后方生成通透的西瓜红水润质地色卡。"></textarea>
</label>
```

Remove `required` from all structured fact inputs, add “（可选）” to their labels, and remove `#skuImageConfirmFacts`.

- [ ] **Step 4: Add scoped disabled styles**

Add styles scoped to the SKU module:

```css
#skuImageGenerate:disabled,
.sku-image-model-toggle:has(input:disabled) {
  cursor: not-allowed;
  opacity: .48;
  box-shadow: none;
  transform: none;
}

#skuImageGenerate:disabled:hover {
  box-shadow: none;
}
```

Keep the enabled primary-button appearance unchanged.

- [ ] **Step 5: Run focused and aggregate verification**

Run:

```powershell
npm.cmd run verify:sku-image-prompt
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
npm.cmd run verify:sku-image-ui
npm.cmd run encoding:check
```

Expected: every command exits 0 with no assertion failures or encoding errors.

- [ ] **Step 6: Review the surgical diff**

Run:

```powershell
git diff --check
git diff -- index.html styles.css skuImageWorkspace.js server/services/skuImagePromptCompiler.js server/services/skuImageService.js server/scripts/verifySkuImagePromptCompiler.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js server/scripts/verifySkuImageUi.js
```

Expected: no whitespace errors; every changed line traces to Prompt-driven SKU generation or preserves pre-existing edits.

- [ ] **Step 7: Commit Task 3**

```powershell
git add -- index.html styles.css server/scripts/verifySkuImageUi.js
git commit -m "fix: clarify SKU generation readiness"
```
