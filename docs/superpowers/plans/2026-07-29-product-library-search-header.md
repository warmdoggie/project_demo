# Product Library Search Header Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reorder and restyle the product-library header so “新建商品” sits immediately left of a centered search field with a decorative magnifying-glass icon, while the archive filter is clearly labeled “已归档商品”.

**Architecture:** Keep all existing element IDs and JavaScript event wiring. Change only the product-library header markup and its scoped CSS, with one UI contract test proving the approved control order, accessible icon treatment, and archive label. Protect the unrelated precision-source working-tree changes before editing the overlapping HTML and CSS files, then restore them after the focused commit.

**Tech Stack:** Static HTML, scoped CSS, existing Node verification scripts.

## Global Constraints

- Desktop order is title, “新建商品”, search, “已归档商品”.
- The search field retains `id="productCardSearch"` and placeholder “商品名、品牌或 SKU”.
- The archive checkbox retains `id="productCardArchived"`; unchecked shows active products and checked shows archived products.
- The new-product button retains `id="newProductCard"`.
- The magnifying-glass icon is decorative and hidden from assistive technology.
- Narrow layouts preserve the control order and give the search field full width when wrapped.
- Do not change APIs, persistence, permissions, lifecycle behavior, or product-card JavaScript.
- Preserve and restore all pre-existing precision-source working-tree changes without including them in this feature commit.

---

### Task 1: Implement the approved product-library search header

**Files:**
- Modify: `server/scripts/verifyProductCardUi.js`
- Modify: `index.html:894-906`
- Modify: `styles.css:8373-8419,8530-8543`

**Interfaces:**
- Consumes: existing DOM IDs `newProductCard`, `productCardSearch`, and `productCardArchived` used by `app.js`.
- Produces: ordered `.product-library-filters` markup, `[data-product-library-search-icon]`, and the visible archive label `已归档商品`.

- [ ] **Step 1: Protect the unrelated working tree before touching overlapping files**

Record the exact current status, then create a recoverable stash containing tracked and untracked precision-source work:

```powershell
git status --short
git stash push --include-untracked -m "codex: preserve precision source work before product library header"
git status --short
```

Expected: the named stash exists and the working tree is clean. Do not drop it until Step 9 verifies restoration.

- [ ] **Step 2: Add the failing product-library header contract test**

In `server/scripts/verifyProductCardUi.js`, add the following assertions after the existing product-library HTML contract checks:

```js
const productLibraryHeader = html.slice(
  html.indexOf('<header class="product-library-head">'),
  html.indexOf('<div class="product-library-status"')
);
const newProductIndex = productLibraryHeader.indexOf('id="newProductCard"');
const searchIndex = productLibraryHeader.indexOf('id="productCardSearch"');
const archivedIndex = productLibraryHeader.indexOf('id="productCardArchived"');
assert.ok(
  newProductIndex >= 0 && newProductIndex < searchIndex && searchIndex < archivedIndex,
  "Product-library controls follow the approved new, search, archived order"
);
assert.ok(
  productLibraryHeader.includes('data-product-library-search-icon')
    && productLibraryHeader.includes('aria-hidden="true"'),
  "Product search exposes a decorative magnifying-glass cue"
);
assert.ok(productLibraryHeader.includes("已归档商品"), "The archived-product filter has an explicit label");
assert.ok(!productLibraryHeader.includes("查看已归档"), "The ambiguous archived filter label is removed");
```

- [ ] **Step 3: Run the test and verify the intended red failure**

Run:

```powershell
npm.cmd run verify:product-card-ui
```

Expected: FAIL because `newProductCard` still follows the search/archive controls and the icon/updated label are absent.

- [ ] **Step 4: Reorder the header markup and add the accessible icon**

Replace only `.product-library-filters` in `index.html` with:

```html
<div class="product-library-filters">
  <button type="button" class="primary-button" id="newProductCard">新建商品</button>
  <label class="product-library-search">
    <span class="product-library-search-label">搜索商品</span>
    <span class="product-library-search-control">
      <svg data-product-library-search-icon aria-hidden="true" viewBox="0 0 24 24" focusable="false">
        <circle cx="11" cy="11" r="6.5"></circle>
        <path d="m16 16 4 4"></path>
      </svg>
      <input id="productCardSearch" type="search" placeholder="商品名、品牌或 SKU">
    </span>
  </label>
  <label class="product-library-toggle"><input id="productCardArchived" type="checkbox"><span>已归档商品</span></label>
</div>
```

Do not change any IDs or add JavaScript.

- [ ] **Step 5: Implement the approved desktop and narrow layouts**

Update only the existing product-library header/search rules in `styles.css`:

```css
.product-library-head { display:grid; grid-template-columns:minmax(220px,1fr) minmax(0,2fr); gap:20px; }
.product-library-filters { display:grid; grid-template-columns:auto minmax(280px,520px) auto; justify-content:end; }
.product-library-search { display:block; min-width:0; }
.product-library-search-label {
  position:absolute;
  width:1px;
  height:1px;
  padding:0;
  margin:-1px;
  overflow:hidden;
  clip:rect(0,0,0,0);
  white-space:nowrap;
  border:0;
}
.product-library-search-control { display:block; position:relative; }
.product-library-search-control svg {
  position:absolute;
  left:13px;
  top:50%;
  width:18px;
  height:18px;
  transform:translateY(-50%);
  fill:none;
  stroke:var(--muted);
  stroke-width:1.8;
  stroke-linecap:round;
  pointer-events:none;
}
.product-library-search input { min-width:0; width:100%; padding-left:40px; border-radius:999px; }
```

Keep the existing surface colors, focus-visible rule, checkbox dimensions, and form typography. Replace the current responsive header rules with:

```css
@media (max-width: 900px) {
  .product-library-head { grid-template-columns:1fr; }
  .product-library-filters {
    grid-template-columns:auto minmax(0,1fr) auto;
    justify-content:stretch;
    width:100%;
  }
}

@media (max-width: 640px) {
  .product-library-filters {
    align-items:stretch;
    display:flex;
    flex-direction:column;
  }
  #newProductCard,
  .product-library-toggle { align-self:flex-start; }
  .product-library-search { width:100%; }
}
```

This preserves DOM order on narrow screens: new button, full-width search, archived filter.

- [ ] **Step 6: Run focused verification and confirm green**

Run:

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:ui-v2
npm.cmd run encoding:check
git diff --check
```

Expected: every command exits `0`; the product-card UI test reports `ok: true`.

- [ ] **Step 7: Visually verify desktop and narrow layouts**

Start the local app in a separate terminal with the existing PostgreSQL `.env`:

```powershell
npm.cmd run dev
```

Open `http://127.0.0.1:3000/`, enter the product library, and verify:

```text
Desktop: title | new product | centered search with icon | archived products
Narrow: title, then new product, full-width search, then archived products
```

Confirm keyboard focus remains visible for the button, search input, and archive checkbox. No control may overlap or truncate at the narrow breakpoint.

- [ ] **Step 8: Commit only the header feature**

Stage only `index.html`, `styles.css`, and `server/scripts/verifyProductCardUi.js`, then verify the cached diff contains no precision-source work:

```powershell
git add -- index.html styles.css server/scripts/verifyProductCardUi.js
git diff --cached --stat
git commit -m "feat: center product library search"
```

Expected: one focused feature commit containing the approved header and its regression test.

- [ ] **Step 9: Restore and verify the protected precision-source work**

Restore the named stash and resolve any overlap by retaining both the committed header changes and the stashed precision-source changes:

```powershell
git stash pop 'stash@{0}'
git status --short
npm.cmd run verify:precision-source-metadata
npm.cmd run verify:precision-ui
npm.cmd run verify:product-card-ui
git diff --check
```

Expected: the same precision-source files from Step 1 are present as unstaged/untracked work, the feature commit remains in `HEAD`, the index is empty, and all four checks pass. Drop the stash only after its file list and diff statistics match the pre-implementation snapshot:

```powershell
git stash drop 'stash@{0}'
```
