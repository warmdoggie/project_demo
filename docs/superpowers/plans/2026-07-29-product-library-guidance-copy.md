# Product Library Guidance Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Explain that a new product must be saved before SKU/image actions are available, and explain Ctrl-based multi-image selection.

**Architecture:** Keep the existing static HTML and JavaScript behavior unchanged. Add the two approved guidance sentences to the existing section descriptions and protect them with the repository's focused product-card UI contract verification.

**Tech Stack:** Static HTML, Node.js `assert` verification script, npm scripts

## Global Constraints

- Use exactly `新建商品请先保存商品，保存后才能添加 SKU 和图片。`
- Use exactly `按住 Ctrl 可选择多张图片，单次最多 8 张。`
- Keep all existing control IDs, disabled-state behavior, upload limits, and JavaScript wiring unchanged.
- Preserve unrelated working-tree changes in `index.html` and other files.

---

### Task 1: Add Product-Library Guidance

**Files:**
- Modify: `server/scripts/verifyProductCardUi.js:29-43`
- Modify: `index.html:943-950`

**Interfaces:**
- Consumes: existing SKU and product-image section descriptions in `index.html`
- Produces: persistent, visible guidance beside the existing disabled controls

- [ ] **Step 1: Write the failing UI contract checks**

Add these assertions after the existing required-element checks in `server/scripts/verifyProductCardUi.js`:

```js
assert.ok(
  html.includes("新建商品请先保存商品，保存后才能添加 SKU 和图片。"),
  "The product editor explains that SKU and image actions require a saved product"
);
assert.ok(
  html.includes("按住 Ctrl 可选择多张图片，单次最多 8 张。"),
  "The product image picker explains multi-selection and the batch limit"
);
```

- [ ] **Step 2: Run the focused check and verify RED**

Run: `npm run verify:product-card-ui`

Expected: FAIL at the first new assertion because the save-first guidance is absent.

- [ ] **Step 3: Add the minimal approved copy**

Change only the two existing descriptions in `index.html`:

```html
<header><div><h3 id="productSkuTitle">SKU</h3><p>维护色号、规格与 SKU 专属事实。新建商品请先保存商品，保存后才能添加 SKU 和图片。</p></div><button type="button" class="secondary-button small" id="newProductSku">添加 SKU</button></header>
```

```html
<header><div><h3 id="productImageTitle">商品图片</h3><p>上传前逐张选择图片角色与商品/SKU 归属。按住 Ctrl 可选择多张图片，单次最多 8 张。</p></div></header>
```

- [ ] **Step 4: Run focused and encoding verification**

Run: `npm run verify:product-card-ui`

Expected: PASS.

Run: `npm run encoding:check`

Expected: PASS with no encoding violations.

- [ ] **Step 5: Review the surgical diff**

Run: `git diff --check -- index.html server/scripts/verifyProductCardUi.js`

Expected: no whitespace errors. Confirm only the two description lines and two assertions trace to this request; preserve all unrelated `index.html` changes.

Do not commit these overlapping working-tree files automatically; the user has unrelated uncommitted edits in `index.html`.
