# Remove Single Product Fact Fields Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove four confirmed product-fact inputs from the single-image brief and stop the single workflow from reading, restoring, or submitting them.

**Architecture:** Keep the existing single-workflow structure and surgically remove the four DOM controls and their front-end references. Update the existing static UI verifier first so the desired absence fails against the current page, then make the smallest HTML and JavaScript changes needed to pass.

**Tech Stack:** Static HTML, browser JavaScript, Node.js verification scripts

## Global Constraints

- Remove only `singleIngredients`, `singleAccessories`, `singleCraft`, and `singleAfterSales` from the single-image workflow.
- Preserve `singleUsageAdvice` and `singleModelProfile`.
- Do not change other workflows, back-end interfaces, or historical data structures.

---

### Task 1: Remove the four single-workflow fields

**Files:**
- Modify: `server/scripts/verifyGenerationUi.js:170`
- Modify: `index.html:584-588`
- Modify: `app.js:222-233,391-394,4175-4206`

**Interfaces:**
- Consumes: the existing single-workflow DOM IDs and `collectSingleProductFacts()` / `restoreSingleProductFacts()` behavior.
- Produces: a single workflow that retains `singleUsageAdvice` and `singleModelProfile` but contains no DOM or JavaScript references to `singleIngredients`, `singleAccessories`, `singleCraft`, or `singleAfterSales`.

- [ ] **Step 1: Write the failing UI structure assertions**

Replace the existing broad product-facts assertion in `server/scripts/verifyGenerationUi.js` with:

```js
expect(html.includes('id="singlePackageText"') && html.includes('id="singleSkus"'), "Single workflow collects retained product facts before generation");
expect(html.includes('id="singleUsageAdvice"') && html.includes('id="singleModelProfile"'), "Single workflow retains usage advice and model requirements");
expect(
  !["singleIngredients", "singleAccessories", "singleCraft", "singleAfterSales"]
    .some((id) => html.includes(`id="${id}"`) || app.includes(`"${id}"`) || app.includes(`#${id}`)),
  "Single workflow removes the four retired product fact fields and references"
);
```

- [ ] **Step 2: Run the focused verifier and confirm RED**

Run: `npm run verify:generation-ui`

Expected: FAIL with `Single workflow removes the four retired product fact fields and references`, because the current HTML and JavaScript still contain these IDs.

- [ ] **Step 3: Remove the four HTML controls**

Delete only these labels from the `single-facts-more` block in `index.html`:

```html
<label class="suite-field"><span>成分 / 材质事实</span><textarea id="singleIngredients" placeholder="每行一项；仅写可确认事实"></textarea></label>
<label class="suite-field"><span>包装内物品 / 配件</span><textarea id="singleAccessories" placeholder="每行一项"></textarea></label>
<label class="suite-field"><span>工艺事实</span><textarea id="singleCraft" placeholder="每行一项"></textarea></label>
<label class="suite-field"><span>售后政策</span><textarea id="singleAfterSales" placeholder="每行一项"></textarea></label>
```

Leave the `singleUsageAdvice` and `singleModelProfile` labels unchanged.

- [ ] **Step 4: Remove the matching JavaScript references**

In `app.js`, delete the four properties from `PRODUCT_CARD_FIELD_IDS.single`, delete their IDs from `generationMutationControlIds`, and remove the corresponding properties from both `collectSingleProductFacts()` and the `values` object in `restoreSingleProductFacts()`.

The retained collection fields must still include:

```js
usageAdvice: singleFactLines("#singleUsageAdvice"),
modelProfile: document.querySelector("#singleModelProfile").value.trim()
```

The retained restore mappings must still include:

```js
singleUsageAdvice: facts.usageAdvice,
singleModelProfile: facts.modelProfile
```

- [ ] **Step 5: Run focused verification and confirm GREEN**

Run: `npm run verify:generation-ui`

Expected: PASS, including the new absence assertion and retained-field assertion.

- [ ] **Step 6: Run adjacent regressions and encoding check**

Run:

```powershell
npm run verify:product-card-ui
npm run verify:single-prompt-draft
npm run encoding:check
git diff --check
```

Expected: every command exits with code 0 and produces no encoding or whitespace errors.

- [ ] **Step 7: Inspect the final diff and commit**

Run:

```powershell
git diff -- index.html app.js server/scripts/verifyGenerationUi.js
git add -- index.html app.js server/scripts/verifyGenerationUi.js
git commit -m "fix: remove redundant single product fact fields"
```

Expected: the diff contains only the four field removals, their JavaScript references, and the focused verifier changes.
