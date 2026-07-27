# Product Card Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a reusable product-card library containing shared product facts, SKU-specific overrides, and categorized product images, then safely fill the existing TEMU suite and single-image workflows from a saved card.

**Architecture:** Add three persisted collections—`productCards`, `productSkus`, and `productImages`—behind focused domain services and authenticated Express routes. A framework-independent browser controller resolves card/SKU selections into common `productFacts`, per-SKU `skuFacts`, selected product images, and field conflicts; thin DOM adapters apply that result to the two existing forms and task creation snapshots it.

**Tech Stack:** Node.js 22, CommonJS, Express 5, PostgreSQL JSONB record repository, JSON repository for offline verification, vanilla JavaScript, HTML, CSS, Multer, existing script-based verification harness.

## Global Constraints

- Do not call or depend on the product-image standardization or background-removal workflow.
- Treat every uploaded product image as user-approved input; image roles are assigned manually.
- Keep product-card images separate from `/api/reference-assets` and the reference-material UI.
- Use exactly `active` and `archived` for product card, SKU, and product image status.
- Use exactly `primary`, `angle`, and `detail` for product image roles.
- A SKU inherits an omitted fact field from its product card; a present SKU field replaces the entire corresponding card field, including arrays.
- Do not silently overwrite a nonempty form field; the user must resolve each differing value.
- Persist common `productFacts`, per-SKU `skuFacts`, selected source IDs, and task asset copies so later card edits cannot change task history.
- Administrators, operators, and designers may write; other authenticated roles are read-only.
- Archive records referenced by tasks; do not physically delete their business records or shared files.
- Preserve existing direct upload and manual fact-entry paths.

---

## File Structure

- Create `server/services/productCardDomain.js`: normalization, inheritance, selection resolution, and invariant helpers without persistence.
- Create `server/services/productCardService.js`: product-card and SKU persistence, search, optimistic concurrency, archive, and audit behavior.
- Create `server/services/productImageService.js`: image record persistence, role/ownership checks, default-primary rules, batch upload result handling, and archive behavior.
- Create `server/routes/productCards.js`: authenticated product-card, SKU, image, and resolved-selection HTTP routes.
- Create `productCardSelection.js`: framework-independent selection/conflict state and fill-plan creation.
- Modify `server/repositories/jsonRepository.js`: add the three collections.
- Modify `server/services/productFacts.js`: preserve normalized per-SKU effective facts in task snapshots.
- Modify `server/services/taskService.js`: normalize and retain product-card source metadata in `brief`.
- Modify `server/services/assetService.js`: atomically copy active product images into task-owned asset records.
- Modify `server/routes/assets.js`: expose product-image-to-task reuse.
- Modify `server/index.js`: mount routes and serve the new browser module.
- Modify `index.html`: add the product-library view, editor, upload controls, and shared chooser modal.
- Modify `styles.css`: add scoped product-library and chooser styles.
- Modify `app.js`: wire library CRUD and thin TEMU/single form adapters.
- Create `server/scripts/verifyProductCardDomain.js`: domain and inheritance verification.
- Create `server/scripts/verifyProductCardService.js`: persistence, archive, concurrency, and image verification.
- Create `server/scripts/verifyProductCardHttp.js`: authenticated API and task-copy integration verification.
- Create `server/scripts/verifyProductCardSelection.js`: browser-controller verification.
- Create `server/scripts/verifyProductCardUi.js`: static UI integration contract verification.
- Modify `package.json`: add focused scripts and include them in `npm run verify`.
- Modify `README.md`: document the product-card workflow and first-release exclusions.

---

### Task 1: Product-card domain model and persisted collections

**Files:**
- Create: `server/services/productCardDomain.js`
- Modify: `server/repositories/jsonRepository.js`
- Modify: `server/services/productFacts.js`
- Create: `server/scripts/verifyProductCardDomain.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `normalizeProductCard(input)`, `normalizeProductSku(input)`, `normalizeProductImage(input)`, `effectiveSkuFacts(card, sku)`, and `resolveProductSelection(card, skus, images, selectedSkuIds, selectedImageIds)`.
- Produces: storage collections `productCards`, `productSkus`, and `productImages` in both JSON and PostgreSQL drivers through `emptyDatabase`.
- Produces: `normalizeProductFacts(input)` retaining `skuFacts[]` with each entry shaped as `{ skuId, skuCode, label, color, specification, facts }`.

- [ ] **Step 1: Write the failing domain verification**

Create `server/scripts/verifyProductCardDomain.js` with assertions equivalent to:

```js
const assert = require("assert/strict");
const {
  normalizeProductCard,
  normalizeProductSku,
  normalizeProductImage,
  effectiveSkuFacts,
  resolveProductSelection
} = require("../services/productCardDomain");
const { normalizeProductFacts } = require("../services/productFacts");
const { emptyDatabase } = require("../repositories/jsonRepository");

const card = normalizeProductCard({
  productName: "RippleGlow Glass Lip Oil",
  brand: "RippleGlow",
  claims: ["Glass-like shine"],
  packageText: ["RIPPLEGLOW"],
  status: "active"
});
const coral = normalizeProductSku({
  productCardId: "card_1",
  skuCode: "03",
  label: "Coral Splash",
  color: "coral",
  claims: ["Coral tint"],
  status: "active"
});
const clear = normalizeProductSku({
  productCardId: "card_1",
  skuCode: "00",
  label: "Clear Wave",
  status: "active"
});

assert.deepEqual(effectiveSkuFacts(card, coral).claims, ["Coral tint"]);
assert.deepEqual(effectiveSkuFacts(card, clear).claims, ["Glass-like shine"]);
assert.throws(() => normalizeProductImage({ role: "detail", isDefault: true }), /default/i);
assert.ok(["productCards", "productSkus", "productImages"].every((key) => Array.isArray(emptyDatabase[key])));

const selection = resolveProductSelection(
  { id: "card_1", ...card },
  [{ id: "sku_03", ...coral }, { id: "sku_00", ...clear }],
  [
    { id: "img_03", productCardId: "card_1", productSkuId: "sku_03", role: "primary", isDefault: true, status: "active" },
    { id: "img_detail", productCardId: "card_1", productSkuId: null, role: "detail", isDefault: false, status: "active" }
  ],
  ["sku_03", "sku_00"],
  ["img_03", "img_detail"]
);
assert.equal(selection.productFacts.productName, "RippleGlow Glass Lip Oil");
assert.deepEqual(selection.productFacts.skus.map((sku) => sku.id), ["03", "00"]);
assert.equal(selection.skuFacts.length, 2);
assert.deepEqual(selection.productImageIds, ["img_03", "img_detail"]);

const snapshot = normalizeProductFacts({
  ...selection.productFacts,
  sourceAssetIds: ["asset_1"],
  skuFacts: selection.skuFacts
});
assert.equal(snapshot.skuFacts[0].facts.claims[0], "Coral tint");
console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
```

- [ ] **Step 2: Run the domain verification and confirm it fails**

Run: `node server/scripts/verifyProductCardDomain.js`

Expected: FAIL with `Cannot find module '../services/productCardDomain'`.

- [ ] **Step 3: Add the storage collections**

Add these arrays to both `emptyDatabase` and `normalizeDatabase` in `server/repositories/jsonRepository.js`:

```js
productCards: [],
productSkus: [],
productImages: [],
```

No PostgreSQL schema edit is needed: `server/repositories/postgresRepository.js` derives its collection list from `emptyDatabase`.

- [ ] **Step 4: Implement normalized domain values and override semantics**

In `productCardDomain.js`, define exact fact fields:

```js
const ARRAY_FACT_FIELDS = [
  "packageText", "claims", "ingredients", "accessories",
  "craft", "usageAdvice", "afterSales"
];
const TEXT_FACT_FIELDS = ["dimensions"];
const STATUS_VALUES = new Set(["active", "archived"]);
const IMAGE_ROLES = new Set(["primary", "angle", "detail"]);
```

Use `Object.prototype.hasOwnProperty.call(sku, field)` to distinguish an omitted inherited field from a deliberately supplied empty array. `resolveProductSelection` must reject archived/cross-card records, preserve the selected SKU order, include SKU identity rows in `productFacts.skus`, include every effective SKU fact object in `skuFacts`, and include only explicitly selected active images belonging to the card or selected SKUs.

- [ ] **Step 5: Extend task fact normalization for `skuFacts`**

In `server/services/productFacts.js`, normalize `skuFacts` without flattening SKU-specific fields into the common fact arrays:

```js
skuFacts: Array.isArray(safeInput.skuFacts)
  ? safeInput.skuFacts.map((entry) => ({
      skuId: text(entry?.skuId),
      skuCode: text(entry?.skuCode),
      label: text(entry?.label),
      color: text(entry?.color),
      specification: text(entry?.specification),
      facts: normalizeOptionalFacts(entry?.facts)
    })).filter((entry) => entry.skuId && entry.skuCode)
  : []
```

Implement `normalizeOptionalFacts` with the same text/array normalization as the main object but without requiring `productName` or `sourceAssetIds`.

- [ ] **Step 6: Register and run the focused verification**

Add:

```json
"verify:product-card-domain": "node server/scripts/verifyProductCardDomain.js"
```

Run: `npm run verify:product-card-domain`

Expected: PASS with `{ "ok": true, "cases": 10 }`.

- [ ] **Step 7: Commit the domain model**

```powershell
git add -- server/services/productCardDomain.js server/repositories/jsonRepository.js server/services/productFacts.js server/scripts/verifyProductCardDomain.js package.json
git commit -m "feat: add product card domain model"
```

---

### Task 2: Product card, SKU, and image persistence services

**Files:**
- Create: `server/services/productCardService.js`
- Create: `server/services/productImageService.js`
- Create: `server/scripts/verifyProductCardService.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1 domain normalizers and selection resolver.
- Produces: `createProductCard`, `listProductCards`, `getProductCardDetail`, `updateProductCard`, `archiveProductCard`, `createProductSku`, `updateProductSku`, `archiveProductSku`, and `resolveSelection`.
- Produces: `createProductImages`, `updateProductImage`, `setDefaultProductImage`, and `archiveProductImage`.
- Every update consumes `expectedUpdatedAt`; mismatch throws HTTP 409 code `PRODUCT_CARD_STALE`.

- [ ] **Step 1: Write the failing service verification**

Create an isolated JSON fixture in `verifyProductCardService.js`, then assert this lifecycle:

```js
process.env.STORAGE_DRIVER = "sqlite";
process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-product-card-"));
const card = await productCardService.createProductCard({ productName: "Lip Oil", brand: "FRAME" }, "designer_1");
const coral = await productCardService.createProductSku(card.id, { skuCode: "03", label: "Coral" }, "designer_1");
await assert.rejects(
  () => productCardService.createProductSku(card.id, { skuCode: "03" }, "designer_1"),
  (error) => error.code === "PRODUCT_SKU_DUPLICATE"
);
const [primary, detail] = await productImageService.createProductImages(card.id, {
  images: [
    { productSkuId: coral.id, role: "primary", fileName: "03.png", url: "/uploads/03.png", mimeType: "image/png" },
    { productSkuId: null, role: "detail", fileName: "texture.png", url: "/uploads/texture.png", mimeType: "image/png" }
  ]
}, "designer_1");
await productImageService.setDefaultProductImage(primary.id, { expectedUpdatedAt: primary.updatedAt }, "designer_1");
const detailView = await productCardService.getProductCardDetail(card.id);
assert.equal(detailView.skus[0].defaultImageId, primary.id);
assert.equal(detailView.images.length, 2);
await assert.rejects(
  () => productCardService.updateProductCard(card.id, { productName: "Stale", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }, "designer_1"),
  (error) => error.code === "PRODUCT_CARD_STALE"
);
const resolved = await productCardService.resolveSelection(card.id, {
  productSkuIds: [coral.id],
  productImageIds: [primary.id, detail.id]
});
assert.deepEqual(resolved.productImageIds, [primary.id, detail.id]);
```

Also verify card/SKU/image archive exclusion, keyword search by product name/brand/SKU, limit/cursor paging, audit actions, cross-card image rejection, and atomic replacement of a previous default image.

- [ ] **Step 2: Run the service verification and confirm it fails**

Run: `node server/scripts/verifyProductCardService.js`

Expected: FAIL because `productCardService.js` does not exist.

- [ ] **Step 3: Implement product-card and SKU persistence**

Use a single `updateDatabase` call for every write. Store audit actions exactly:

```text
product_card.created
product_card.updated
product_card.archived
product_sku.created
product_sku.updated
product_sku.archived
```

`listProductCards({ query, status = "active", limit = 30, cursor })` searches normalized lowercase product name, brand, and child SKU code/label. Return `{ items, nextCursor }`; cursor is the last returned `id`, and ordering is `updatedAt DESC, id DESC`.

Archiving a card marks the card, all child SKUs, and all product images archived in one write. Archiving a SKU marks that SKU and its SKU-owned images archived. Neither operation removes files.

- [ ] **Step 4: Implement image persistence and default-primary invariants**

`createProductImages` validates the entire metadata batch before writing any records. Each saved record includes `updatedAt` so later role/default updates participate in optimistic concurrency.

`setDefaultProductImage` must require an active SKU-owned `primary` image and update every image for that SKU atomically:

```js
productImages: db.productImages.map((image) => image.productSkuId === target.productSkuId
  ? { ...image, isDefault: image.id === target.id, updatedAt: now }
  : image)
```

Store audit actions `product_image.created`, `product_image.updated`, `product_image.defaulted`, and `product_image.archived`.

- [ ] **Step 5: Run focused and regression verifications**

Add:

```json
"verify:product-card-service": "node server/scripts/verifyProductCardService.js"
```

Run:

```powershell
npm run verify:product-card-domain
npm run verify:product-card-service
npm run verify:product-facts
npm run verify:postgres
```

Expected: all PASS. PostgreSQL verification must see the new empty collections through `emptyDatabase` without a migration failure.

- [ ] **Step 6: Commit the persistence services**

```powershell
git add -- server/services/productCardService.js server/services/productImageService.js server/scripts/verifyProductCardService.js package.json
git commit -m "feat: persist product cards and images"
```

---

### Task 3: Authenticated product-card HTTP API and task image snapshots

**Files:**
- Create: `server/routes/productCards.js`
- Modify: `server/routes/assets.js`
- Modify: `server/services/assetService.js`
- Modify: `server/services/taskService.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyProductCardHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 2 services.
- Produces: REST endpoints under `/api/product-cards` and `POST /api/tasks/:taskId/assets/from-product-card`.
- Produces: `createAssetsFromProductCard(taskId, { productImageIds, productCardId, productSkuIds }, actorId)`.
- Produces: task `brief.productCardSource` shaped as `{ productCardId, productSkuIds, productImageIds }` and `brief.productFacts.skuFacts` snapshot.

- [ ] **Step 1: Write the failing authenticated HTTP verification**

Start the exported Express app with isolated JSON storage and authenticated test users. Verify these exact routes:

```text
GET    /api/product-cards?query=&status=active&limit=30&cursor=
POST   /api/product-cards
GET    /api/product-cards/:id
PATCH  /api/product-cards/:id
POST   /api/product-cards/:id/archive
POST   /api/product-cards/:id/skus
PATCH  /api/product-skus/:id
POST   /api/product-skus/:id/archive
POST   /api/product-cards/:id/images
PATCH  /api/product-images/:id
POST   /api/product-images/:id/default
POST   /api/product-images/:id/archive
POST   /api/product-cards/:id/resolve-selection
POST   /api/tasks/:taskId/assets/from-product-card
```

For multipart image upload, send fields `metadata` as JSON and `files` in matching array order:

```js
metadata: [
  { productSkuId: sku.id, role: "primary" },
  { productSkuId: null, role: "detail" }
]
```

Assert a reviewer can list/read but receives 403 on write; designer writes succeed; stale PATCH returns 409; partial Multer/metadata errors identify the failed filename; and selection resolution excludes an image archived after the modal first loaded.

- [ ] **Step 2: Run the HTTP verification and confirm it fails**

Run: `node server/scripts/verifyProductCardHttp.js`

Expected: FAIL with 404 for `POST /api/product-cards`.

- [ ] **Step 3: Implement the product-card routes**

Mount read routes for authenticated users and apply:

```js
const writeRoles = ["admin", "operator", "designer"];
```

Use `uploadImages.array("files", 8)` for image upload. Convert each successful file into `/uploads/<basename>` metadata, align it with parsed `req.body.metadata[index]`, and return:

```js
sendSuccess(res, { images: created, failures }, failures.length ? 207 : 201);
```

If Multer rejects the whole request before files are stored, use the existing error middleware. If metadata validation fails after files are written, unlink only files created by that request and return a validation error; do not leave orphan uploads.

- [ ] **Step 4: Copy selected product images into task-owned assets atomically**

Add `createAssetsFromProductCard`. Validate the task, active card, selected active SKUs, and every selected active image before creating anything. Map roles:

```js
const PRODUCT_IMAGE_ASSET_TYPES = {
  primary: "product_white_bg",
  angle: "product_angle",
  detail: "product_angle"
};
```

Every task asset metadata must retain:

```js
metadata: {
  productCardId,
  productSkuId: image.productSkuId || null,
  productImageId: image.id,
  productImageRole: image.role
}
```

This creates task-owned records referencing the same immutable URL. Later archive operations do not remove a physical file while `db.assets` still references its URL.

- [ ] **Step 5: Normalize product-card source metadata on tasks**

Extend `normalizeBrief` in `taskService.js`:

```js
productCardSource: brief.productCardSource && typeof brief.productCardSource === "object"
  ? {
      productCardId: normalizeString(brief.productCardSource.productCardId),
      productSkuIds: normalizeStringArray(brief.productCardSource.productSkuIds),
      productImageIds: normalizeStringArray(brief.productCardSource.productImageIds)
    }
  : null
```

The task creation body contains the final user-edited `productFacts`, including `skuFacts`; never re-resolve facts inside `createTask` because that would discard the approved fill result.

- [ ] **Step 6: Mount and serve the API**

In `server/index.js` import and mount:

```js
app.use("/api", productCardRoutes);
```

Use the `/api` mount because the route module includes both `/product-cards` and `/product-skus` paths.

- [ ] **Step 7: Run HTTP and existing asset/task regressions**

Add `verify:product-card-http`, then run:

```powershell
npm run verify:product-card-http
npm run verify:reference-library
npm run verify:http
npm run verify:phase3
```

Expected: all PASS; the HTTP verification confirms task assets and task facts remain unchanged after card edits and archive.

- [ ] **Step 8: Commit the API and snapshots**

```powershell
git add -- server/routes/productCards.js server/routes/assets.js server/services/assetService.js server/services/taskService.js server/index.js server/scripts/verifyProductCardHttp.js package.json
git commit -m "feat: expose product card APIs"
```

---

### Task 4: Framework-independent selection and safe-fill controller

**Files:**
- Create: `productCardSelection.js`
- Create: `server/scripts/verifyProductCardSelection.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Produces: global `FrameProductCardSelection.createController(options)` and CommonJS export for verification.
- Controller methods: `open(cardId)`, `toggleSku(skuId)`, `toggleImage(imageId)`, `refresh()`, `buildFillPlan(currentFields)`, `resolveConflict(field, choice)`, `confirm(currentFields)`, `getState()`, `subscribe(listener)`, `close()`.
- `confirm` returns `{ productFacts, skuFacts, productCardSource, images, fieldValues }` only after a fresh server resolve.

- [ ] **Step 1: Write the failing controller verification**

Use an injected async API function so the controller is DOM-free:

```js
const controller = createController({
  resolveSelection: async () => resolved,
  getCard: async () => detail
});
await controller.open("card_1");
controller.toggleSku("sku_03");
controller.toggleImage("img_detail");
const plan = controller.buildFillPlan({ brand: "Manual Brand", dimensions: "" });
assert.deepEqual(plan.direct.brand, undefined);
assert.equal(plan.direct.dimensions, "5 ml");
assert.equal(plan.conflicts.brand.current, "Manual Brand");
assert.equal(plan.conflicts.brand.incoming, "RippleGlow");
controller.resolveConflict("brand", "current");
const result = await controller.confirm({ brand: "Manual Brand", dimensions: "" });
assert.equal(result.fieldValues.brand, "Manual Brand");
assert.equal(result.fieldValues.dimensions, "5 ml");
```

Also assert default primary images are auto-selected when a SKU becomes selected, deselecting a SKU removes its SKU-owned images, common images remain optional, array comparison is order-sensitive after trimming, unresolved conflicts block confirmation, refresh detects a changed `updatedAt`, and archived selections are removed with a user-facing message.

- [ ] **Step 2: Run the controller verification and confirm it fails**

Run: `node server/scripts/verifyProductCardSelection.js`

Expected: FAIL with `Cannot find module '../../productCardSelection'`.

- [ ] **Step 3: Implement deterministic controller state**

State is exactly:

```js
{
  phase: "idle" | "loading" | "selecting" | "reviewing" | "confirming" | "confirmed" | "failed",
  card: null,
  selectedSkuIds: [],
  selectedImageIds: [],
  resolved: null,
  fillPlan: null,
  conflictChoices: {},
  message: ""
}
```

Treat empty string and empty array as blank. Treat normalized unequal nonempty values as conflicts. Default every conflict choice to `current`, but require the review screen to display it before `confirm` succeeds. `confirm` calls `resolveSelection` again, compares the returned card/SKU/image `updatedAt` fingerprint to the reviewed fingerprint, and if changed rebuilds the plan and returns to `reviewing`.

- [ ] **Step 4: Serve the controller and register verification**

Add `/productCardSelection.js` to the static script allowlist in `server/index.js` and add:

```json
"verify:product-card-selection": "node server/scripts/verifyProductCardSelection.js"
```

Run: `npm run verify:product-card-selection`

Expected: PASS.

- [ ] **Step 5: Commit the safe-fill controller**

```powershell
git add -- productCardSelection.js server/scripts/verifyProductCardSelection.js server/index.js package.json
git commit -m "feat: add safe product card selection"
```

---

### Task 5: Product library management page

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Create: `server/scripts/verifyProductCardUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 3 CRUD/image API.
- Produces: `data-view="productLibrary"`, `#productLibraryView`, `#productCardList`, `#productCardEditor`, `#productSkuList`, and `#productImageGrid`.
- Produces: UI functions `loadProductCards`, `openProductCard`, `saveProductCard`, `saveProductSku`, `uploadProductImages`, `updateProductImageRole`, `setDefaultProductImage`, and archive handlers.

- [ ] **Step 1: Write the failing static UI contract verification**

In `verifyProductCardUi.js`, read `index.html`, `app.js`, `styles.css`, and assert:

```js
for (const required of [
  'data-view="productLibrary"', 'id="productLibraryView"', 'id="productCardSearch"',
  'id="productCardList"', 'id="productCardEditor"', 'id="productSkuList"',
  'id="productImageUpload"', 'id="productImageGrid"'
]) assert.ok(html.includes(required), `Missing ${required}`);
for (const required of [
  "loadProductCards", "openProductCard", "saveProductCard", "saveProductSku",
  "uploadProductImages", "setDefaultProductImage"
]) assert.ok(app.includes(required), `Missing ${required}`);
assert.ok(css.includes(".product-library-view"));
assert.ok(css.includes(".product-image-card"));
assert.ok(css.includes(".product-sku-card"));
```

- [ ] **Step 2: Run the UI contract and confirm it fails**

Run: `node server/scripts/verifyProductCardUi.js`

Expected: FAIL with the missing `data-view="productLibrary"` assertion.

- [ ] **Step 3: Add the management-page semantic HTML**

Add “商品库” to the primary navigation. The view follows the approved two-column structure:

```text
header: title, search, archived toggle, new product button
left: paged product-card list with brand and SKU count
right: main facts editor, SKU cards, image upload/classification grid
```

Every form control has a visible Chinese label. Status and save feedback use `aria-live="polite"`. Archive buttons require the existing `window.confirm` pattern. Do not display the product-standardization action in this view.

- [ ] **Step 4: Wire product card and SKU management**

Keep page state in one object:

```js
const productLibraryState = {
  query: "",
  includeArchived: false,
  cards: [],
  nextCursor: null,
  detail: null,
  saving: false
};
```

Send `expectedUpdatedAt` on every PATCH/default/archive request. On `PRODUCT_CARD_STALE`, reload the detail, retain the user's unsaved values in memory, and show a comparison notice instead of retrying automatically.

- [ ] **Step 5: Wire batch image upload and classification**

Before upload, require a role and ownership choice for every selected file. Build matching `metadata[]` and `files[]`. Render per-file failures without removing successful cards. Each image card exposes role, owner, default action for eligible primary images, and archive action.

- [ ] **Step 6: Add scoped responsive styling**

Desktop uses a fixed-width list plus flexible editor. At widths below 900 px, stack list above editor. Reuse existing colors, button classes, focus rings, spacing, and modal conventions; do not introduce a second design system.

- [ ] **Step 7: Run focused UI and encoding verification**

Add `verify:product-card-ui`, then run:

```powershell
npm run verify:product-card-ui
npm run encoding:check
npm run verify:ui-v2
```

Expected: all PASS.

- [ ] **Step 8: Commit the product library page**

```powershell
git add -- index.html styles.css app.js server/scripts/verifyProductCardUi.js package.json
git commit -m "feat: add product library workspace"
```

---

### Task 6: Shared chooser integration for TEMU suite and single-image workflows

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Modify: `server/scripts/verifyProductCardUi.js`
- Modify: `server/scripts/verifyProductCardHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 4 `FrameProductCardSelection.createController`.
- Produces: one `#productCardChooserModal` shared by both workflows.
- Produces: `openProductCardChooser(workflow)`, `applyProductCardFill(workflow, result)`, `productCardAssetsForWorkflow(workflow)`, and source snapshot passed through `createBackendTask`.

- [ ] **Step 1: Extend failing UI assertions for the chooser and both entry points**

Require:

```js
for (const required of [
  'data-product-card-workflow="promptOptimization"',
  'data-product-card-workflow="single"',
  'id="productCardChooserModal"',
  'id="productCardChooserSearch"',
  'id="productCardChooserSkus"',
  'id="productCardChooserImages"',
  'id="productCardConflictList"',
  'id="productCardChooserConfirm"'
]) assert.ok(html.includes(required), `Missing chooser contract ${required}`);
for (const required of [
  "openProductCardChooser", "applyProductCardFill", "productCardAssetsForWorkflow",
  "productCardSource"
]) assert.ok(app.includes(required), `Missing chooser integration ${required}`);
```

Extend HTTP integration to assert task creation receives `brief.productCardSource` and product-image task assets contain `metadata.productImageId`.

- [ ] **Step 2: Run the UI verification and confirm the new assertions fail**

Run: `npm run verify:product-card-ui`

Expected: FAIL on the first missing chooser contract.

- [ ] **Step 3: Add the shared chooser modal and workflow entry buttons**

The modal has four screens in one accessible dialog: card search, SKU selection, image selection, and fill/conflict review. Escape closes it, focus returns to its trigger, and opening resets state for that workflow only.

Default each selected SKU's active default primary image. Series detail/angle images are optional. Show image role and SKU owner on every thumbnail.

- [ ] **Step 4: Implement thin field adapters**

Define explicit maps rather than querying by label text:

```js
const PRODUCT_FACT_FIELD_MAPS = {
  promptOptimization: {
    productName: "temuProductName",
    brand: "temuBrand",
    dimensions: "temuDimensions",
    packageText: "temuPackageText",
    skus: "temuSkus",
    claims: "temuClaims",
    ingredients: "temuIngredients",
    accessories: "temuAccessories",
    craft: "temuCraft",
    usageAdvice: "temuUsageAdvice",
    afterSales: "temuAfterSales"
  },
  single: {
    productName: "singleProduct",
    brand: "singleBrand",
    dimensions: "singleDimensions",
    packageText: "singlePackageText",
    skus: "singleSkus",
    claims: "singleSellingPoint",
    ingredients: "singleIngredients",
    accessories: "singleAccessories",
    craft: "singleCraft",
    usageAdvice: "singleUsageAdvice",
    afterSales: "singleAfterSales"
  }
};
```

Serialize arrays as newline-separated text. Serialize SKU identity lines as `skuCode | label`; keep full `skuFacts` only in the controller result/task snapshot. Add a visible “来自商品卡 · <SKU labels>” badge next to the workflow facts section.

- [ ] **Step 5: Merge product-card images into workflow assets**

Keep selected product-card image state separate from `assetLibrarySelection`. `productCardAssetsForWorkflow` returns records containing `productImageId`, role-derived task type, and preview metadata. In `createBackendAssets`, group those IDs and call `/api/tasks/:taskId/assets/from-product-card` once before handling direct uploads/reference assets.

Before task creation, call resolve-selection again through the controller. If any selected SKU/image is archived or changed, return to review and do not create a partial task.

- [ ] **Step 6: Persist source and final snapshots in both workflows**

Extend `createBackendTask` input mapping:

```js
brief: {
  ...existingBrief,
  productFacts: input.productFacts || null,
  productCardSource: input.productCardSource || null
}
```

For TEMU suite and single-image creation, pass the controller's final common facts plus `skuFacts`. Preserve subsequent manual edits by recollecting current form fields immediately before submission and attaching the controller's unchanged `skuFacts` and source IDs.

- [ ] **Step 7: Verify both end-to-end offline flows**

Run:

```powershell
npm run verify:product-card-selection
npm run verify:product-card-ui
npm run verify:product-card-http
npm run verify:prompt-optimization-ui
npm run verify:single-prompt-draft
npm run verify:generation-ui
```

Expected: all PASS. The product-card HTTP verification must create one suite task and one single task from the same card, then edit/archive the card and prove both task snapshots and task asset URLs remain unchanged.

- [ ] **Step 8: Commit chooser integration**

```powershell
git add -- index.html styles.css app.js server/scripts/verifyProductCardUi.js server/scripts/verifyProductCardHttp.js package.json
git commit -m "feat: fill workflows from product cards"
```

---

### Task 7: Documentation, aggregate verification, and manual acceptance

**Files:**
- Modify: `README.md`
- Modify: `package.json`
- Create: `docs/verification/product-card-library-acceptance.md`

**Interfaces:**
- Consumes: completed Tasks 1–6.
- Produces: reproducible product-card workflow documentation and a dated acceptance record.

- [ ] **Step 1: Add every product-card verification to the aggregate chain**

Ensure `npm run verify` includes, before broad HTTP/UI checks:

```text
verify:product-card-domain
verify:product-card-service
verify:product-card-http
verify:product-card-selection
verify:product-card-ui
```

- [ ] **Step 2: Document user and operator behavior**

Add a README section describing:

```text
商品库 -> 新建系列 -> 添加 SKU -> 上传并分类商品图 -> 设置 SKU 默认主图
制作页面 -> 选择已有商品 -> 选择 SKU/图片 -> 审核冲突 -> 填充 -> 创建任务快照
```

Explicitly state that the first release does not standardize backgrounds, classify images with AI, extract facts with AI, or synchronize ERP/PIM data.

- [ ] **Step 3: Run the complete automated verification**

Run: `npm run verify`

Expected: exit code 0 with every existing and new verification passing. If an unrelated live-provider script requires credentials, confirm it is not part of the zero-cost aggregate chain; do not weaken product-card assertions.

- [ ] **Step 4: Perform local manual acceptance**

Record exact results in `docs/verification/product-card-library-acceptance.md` for:

1. Create a series with public facts and two SKUs with different packaging/claim overrides.
2. Upload two primary images, one angle image, and one series detail image; set both SKU defaults.
3. Open the TEMU chooser, select both SKUs, confirm defaults, add the detail image, and verify SKU facts stay grouped.
4. Put manual text in one fact field, reopen the chooser, and verify the conflict defaults to keeping current content.
5. Create a TEMU task and record task ID, source IDs, fact snapshot, and task asset IDs.
6. Repeat with one SKU in the single-image workflow.
7. Edit then archive the card and verify both historical task pages still show the original facts/images.
8. Log in as reviewer and verify read access plus write denial.
9. Test keyboard operation, Escape close, focus return, and the below-900-pixel stacked management layout.

- [ ] **Step 5: Inspect the final diff and repository state**

Run:

```powershell
git diff --check
git status --short
git log -8 --oneline
```

Expected: no whitespace errors; only intended product-card files and the user's pre-existing unrelated changes remain.

- [ ] **Step 6: Commit documentation and acceptance evidence**

```powershell
git add -- README.md package.json docs/verification/product-card-library-acceptance.md
git commit -m "docs: record product card acceptance"
```

---

## Final Verification Checklist

- [ ] `npm run verify:product-card-domain`
- [ ] `npm run verify:product-card-service`
- [ ] `npm run verify:product-card-http`
- [ ] `npm run verify:product-card-selection`
- [ ] `npm run verify:product-card-ui`
- [ ] `npm run verify`
- [ ] Manual acceptance covers multi-SKU overrides, safe conflict handling, archive behavior, permissions, keyboard access, and historical snapshots.
- [ ] No product-card path calls product-image standardization or background removal.
- [ ] Reference assets and product-card images remain separate collections and UI concepts.
