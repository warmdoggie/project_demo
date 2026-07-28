const assert = require("assert");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");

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
assert.ok(app.includes("const productLibraryState = {"), "Product library state should be centralized");
assert.ok(app.includes("expectedUpdatedAt"), "Versioned writes should carry expectedUpdatedAt");
assert.ok(app.includes('error.code === "PRODUCT_CARD_STALE"'), "Stale writes should have an explicit conflict path");
assert.ok(app.includes("productLibraryState.unsavedDraft"), "Conflict handling should retain unsaved values in memory");
assert.match(app, /if \(!form && !skuDraft\.id\)/, "Conflict rendering should retain an unsaved new SKU card");
assert.ok(app.includes("data-conflict-orphan"), "Conflict rendering should keep drafts for server-archived entities visible");
assert.ok(app.includes("openProductCard(productLibraryState.detail.id, { draft })"), "Local saves should preserve unrelated drafts while refreshing");
assert.ok(app.includes("if (!id) draft.skus = draft.skus.filter"), "A successfully created SKU should not remain as a duplicate new-SKU draft");
assert.ok(app.includes("const refreshDraft = { ...draft, skus:"), "SKU archive should filter the target only after success");
assert.ok(app.includes("const refreshDraft = { ...draft, images:"), "Image archive should filter the target only after success");
assert.ok(app.includes("productLibraryState.openToken += 1;"), "New/archive-filter actions should invalidate stale detail requests");
assert.ok(app.includes('if (token !== productLibraryState.openToken) return;\n    setProductLibraryStatus(`商品详情加载失败'), "Stale detail errors should not replace current feedback");
assert.ok(app.includes("token !== productLibraryState.listToken"), "List rendering should ignore stale search and paging responses");
assert.ok(app.includes('formData.append("metadata"'), "Image uploads should send aligned metadata");
assert.ok(app.includes('formData.append("files"'), "Image uploads should send each selected file");
assert.ok(app.includes("result.failures"), "Partial upload failures should remain visible per file");

console.log(JSON.stringify({ ok: true, cases: 33 }, null, 2));
