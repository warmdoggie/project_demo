const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const promptWorkspace = fs.readFileSync(path.join(projectRoot, "promptOptimizationWorkspace.js"), "utf8");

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
const promptOptimizationView = html.slice(html.indexOf('id="promptOptimizationView"'), html.indexOf('id="legacySuiteWorkspace"'));
const singleView = html.slice(html.indexOf('id="singleView"'), html.indexOf('id="precisionView"'));
assert.ok(promptOptimizationView.includes('data-product-card-workflow="promptOptimization"'), "The suite chooser entry belongs to the TEMU facts workflow");
assert.ok(singleView.includes('data-product-card-workflow="single"'), "The single chooser entry belongs to the single-image facts workflow");
for (const required of [
  "openProductCardChooser", "applyProductCardFill", "productCardAssetsForWorkflow",
  "productCardSource"
]) assert.ok(app.includes(required), `Missing chooser integration ${required}`);
assert.ok(html.includes('<script src="productCardSelection.js"></script>'), "The shared chooser loads its controller before app.js");
assert.ok(css.includes(".product-card-chooser-modal"), "The shared chooser has a visible modal layer");
assert.ok(app.includes("const PRODUCT_FACT_FIELD_MAPS ="), "Workflow fields use explicit adapters");
assert.ok(app.includes('detail: "product_angle"'), "Detail images use the backend-supported product-card task asset type");
assert.ok(app.includes("let productCardChooserOpenToken = 0;"), "Chooser focus is guarded against close/open races");
assert.ok(app.includes("token !== productCardChooserOpenToken"), "A closed chooser cannot steal focus after search completes");
assert.ok(app.includes("function productCardChooserRequestIsCurrent"), "Detail loads share one chooser ownership guard");
const chooserOwnershipBody = app.slice(
  app.indexOf("function productCardChooserRequestIsCurrent"),
  app.indexOf("async function openProductCardChooserCard")
);
assert.ok(chooserOwnershipBody.includes("!modal.hidden"), "Closing during a detail load invalidates its callback");
assert.ok(chooserOwnershipBody.includes("workflow === productCardChooserWorkflow"), "Switching workflow A to B invalidates A's callback");
assert.ok(chooserOwnershipBody.includes("controller === productCardChooserController"), "A newer card controller invalidates the older card callback");
const requestController = {};
function chooserOwnershipResult({
  requestToken = 7,
  currentToken = 7,
  requestWorkflow = "single",
  currentWorkflow = "single",
  currentController = requestController,
  hidden = false
} = {}) {
  const sandbox = {
    document: { querySelector: () => ({ hidden }) },
    productCardChooserOpenToken: currentToken,
    productCardChooserWorkflow: currentWorkflow,
    productCardChooserController: currentController,
    requestToken,
    requestWorkflow,
    requestController,
    result: null
  };
  vm.runInNewContext(`${chooserOwnershipBody}\nresult = productCardChooserRequestIsCurrent(requestToken, requestWorkflow, requestController);`, sandbox);
  return sandbox.result;
}
assert.equal(chooserOwnershipResult(), true, "the active detail request retains ownership");
assert.equal(chooserOwnershipResult({ hidden: true }), false, "closing during detail load releases ownership");
assert.equal(chooserOwnershipResult({ currentToken: 8 }), false, "reopening the modal invalidates the old token");
assert.equal(chooserOwnershipResult({ currentWorkflow: "promptOptimization" }), false, "switching workflow A to B releases A's ownership");
assert.equal(chooserOwnershipResult({ currentController: {} }), false, "an overlapping card load releases the older controller's ownership");
const chooserCardOpenBody = app.slice(
  app.indexOf("async function openProductCardChooserCard"),
  app.indexOf("function initProductCardChooser")
);
assert.ok(chooserCardOpenBody.includes("const token = productCardChooserOpenToken"), "Card detail loads capture the modal generation");
assert.ok(chooserCardOpenBody.includes("const workflow = productCardChooserWorkflow"), "Card detail loads capture their workflow");
assert.ok((chooserCardOpenBody.match(/productCardChooserRequestIsCurrent\(token, workflow, controller\)/g) || []).length >= 2, "Stale detail success and errors both exit silently");
assert.ok(app.includes("8 - productCardAssets.length"), "Selected product-card images are not silently truncated by the manual-asset limit");
assert.ok(app.includes('/api/tasks/from-product-card'), "Product-card task creation uses the atomic task-and-assets endpoint");
assert.ok(app.includes("Object.freeze"), "The reviewed product-card submission is frozen before task creation");
const backendAssetsBody = app.slice(app.indexOf("async function createBackendAssets"), app.indexOf("async function reuseLibraryAssets"));
assert.ok(!backendAssetsBody.includes("productImageId"), "Post-task asset creation handles only non-product-card assets");
const singleGenerationBody = app.slice(
  app.indexOf("async function generateSingle"),
  app.indexOf('document.querySelector("#generateSingle").addEventListener')
);
assert.ok(singleGenerationBody.includes("createBackendProductCardTask"), "Single-image product-card tasks use atomic creation");
assert.ok(singleGenerationBody.includes('workflowAssets("single", { includeProductCard: false })'), "Single-image follow-up assets cannot reread chooser product images");
assert.ok(promptWorkspace.includes("prepareProductCardSubmission"), "TEMU task creation performs a fresh product-card resolve");
assert.ok(promptWorkspace.includes("createBackendProductCardTask"), "TEMU product-card tasks use atomic creation");

console.log(JSON.stringify({ ok: true, cases: 92 }, null, 2));
