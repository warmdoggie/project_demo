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
assert.ok(app.includes("productLibraryState.editorGeneration"), "The editor should expose a navigation generation");
assert.ok(app.includes("function captureProductMutationContext()"), "Mutations should capture their originating editor context");
assert.ok(app.includes("function productMutationContextIsCurrent(mutationContext)"), "Mutation completion should share one context guard");
assert.ok(app.includes("async function refreshProductCardForMutation(mutationContext, draft"), "Mutation refresh should use a guarded helper");
assert.ok(app.includes("async function handleProductLibraryStale(mutationContext, draft)"), "Stale refresh should receive its originating context");
assert.ok((app.match(/const mutationContext = captureProductMutationContext\(\);/g) || []).length >= 8, "Every product mutation should capture its context before awaiting");
for (const [name, next] of [
  ["saveProductCard", "archiveProductCard"],
  ["archiveProductCard", "saveProductSku"],
  ["saveProductSku", "archiveProductSku"],
  ["archiveProductSku", "renderProductImageUploadDrafts"],
  ["uploadProductImages", "updateProductImageRole"],
  ["updateProductImageRole", "setDefaultProductImage"],
  ["setDefaultProductImage", "archiveProductImage"],
  ["archiveProductImage", "initProductLibrary"]
]) {
  const mutationBody = app.slice(app.indexOf(`async function ${name}`), app.indexOf(`function ${next}`));
  assert.ok(mutationBody.includes("captureProductMutationContext()"), `${name} should capture its originating card and generation`);
}
const guardedRefresh = app.slice(
  app.indexOf("async function refreshProductCardForMutation"),
  app.indexOf("async function handleProductLibraryStale")
);
assert.ok((guardedRefresh.match(/productMutationContextIsCurrent\(mutationContext\)/g) || []).length >= 2, "Mutation refresh should guard before and after its request");
assert.ok(guardedRefresh.includes("mutationContext.originatingCardId"), "Mutation refresh should not derive its card from global detail after awaiting");
assert.ok(!app.includes("handleProductLibraryStale(draft)"), "Stale handlers should not omit the mutation context");
assert.ok(!app.includes("openProductCard(productLibraryState.detail.id, { draft"), "Mutation refresh should not target the current global detail");
assert.ok(app.includes("if (!id) draft.skus = draft.skus.filter"), "A successfully created SKU should not remain as a duplicate new-SKU draft");
assert.ok(app.includes("const refreshDraft = { ...draft, skus:"), "SKU archive should filter the target only after success");
assert.ok(app.includes("const refreshDraft = { ...draft, images:"), "Image archive should filter the target only after success");
assert.ok(app.includes("productLibraryState.openToken += 1;"), "New/archive-filter actions should invalidate stale detail requests");
assert.ok((app.match(/navigation\.openToken !== productLibraryState\.openToken/g) || []).length >= 2, "Stale detail success and errors should not replace the current editor");
assert.ok(app.includes("token !== productLibraryState.listToken"), "List rendering should ignore stale search and paging responses");
assert.ok(app.includes('formData.append("metadata"'), "Image uploads should send aligned metadata");
assert.ok(app.includes('formData.append("files"'), "Image uploads should send each selected file");
assert.ok(app.includes("result.failures"), "Partial upload failures should remain visible per file");

console.log(JSON.stringify({ ok: true, cases: 50 }, null, 2));
