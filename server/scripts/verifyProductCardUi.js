const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  appendSkuFactsToPrompt,
  buildProductCardMaterialFeedback,
  buildUploadFeedback,
  buildReviewedSubmissionFacts,
  buildSkuReviewRows,
  buildPromptOptimizationFacts,
  chooserOwnerIsCurrent,
  mergeCommittedProductCardDetail,
  mergeProductCardMaterialFeedback,
  prepareReviewedProductCardSubmission,
  resetChooserOperationControls,
  reviewStepAfterRefresh,
  runCommittedMutation,
  runOwnedChooserConfirm,
  runOwnedChooserReview,
  runPromptOptimizationPlanCreation,
  serializeSkuFormEntries,
  validatePromptOptimizationRequiredFacts
} = require("../../productCardUiAdapters");
const appModule = require("../../app");
const { createProductCardWorkspaceState } = appModule;
const { buildFallbackPrompt } = require("../services/singlePromptDraftService");
const { buildFactRegistry } = require("../services/promptFactRegistry");

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const promptWorkspace = fs.readFileSync(path.join(projectRoot, "promptOptimizationWorkspace.js"), "utf8");

let productCardEpoch = 1;
let productCardWorkspaceRef = { source: "local-draft", id: "draft_a" };
const partitionedProductCards = createProductCardWorkspaceState({
  getAuthEpoch: () => productCardEpoch,
  getWorkspaceRef: () => productCardWorkspaceRef
});
const ownerA = partitionedProductCards.keyFor("promptOptimization");
partitionedProductCards.set("promptOptimization", { result: { id: "result_a" } }, ownerA);
productCardWorkspaceRef = { source: "local-draft", id: "draft_b" };
assert.equal(partitionedProductCards.get("promptOptimization").result, null,
  "A blank workspace must not inherit another workspace's product-card selection");
assert.equal(partitionedProductCards.isCurrent(ownerA, "promptOptimization"), false,
  "A delayed chooser owner must expire after a workspace switch");
productCardEpoch += 1;
productCardWorkspaceRef = { source: "local-draft", id: "draft_a" };
assert.equal(partitionedProductCards.get("promptOptimization").result, null,
  "A new auth epoch must not restore the prior session's selection");
partitionedProductCards.clear();
const captureProductCardSelection = appModule.captureProductCardSelection || ((getSelection) => getSelection);
let currentSingleSelection = { result: { id: "card_a" } };
let currentSingleOwnerKey = "user_a:draft_a:single";
const capturedSingleSelection = captureProductCardSelection(() => currentSingleSelection, () => currentSingleOwnerKey);
currentSingleSelection = { result: { id: "card_b" } };
currentSingleOwnerKey = "user_a:draft_b:single";
assert.equal(capturedSingleSelection.selection?.result.id, "card_a",
  "Single submission must retain A's product-card selection across its first await");
assert.equal(capturedSingleSelection.stateKey, "user_a:draft_a:single",
  "Single submission must retain A's product-card owner key across its first await");

const confirmedImages = [
  { id: "image_primary", fileName: "primary.png", url: "/uploads/primary.png", thumbnailUrl: "/uploads/thumb-primary.png" },
  { id: "image_angle", fileName: "angle.png", url: "/uploads/angle.png" }
];
const confirmedResult = { images: confirmedImages };

assert.deepEqual(buildProductCardMaterialFeedback("promptOptimization", confirmedResult), {
  inputId: "temuProductIdentityFiles",
  items: [
    { id: "image_primary", fileName: "primary.png", thumbnailUrl: "/uploads/thumb-primary.png", sourceLabel: "来自商品卡", removable: false },
    { id: "image_angle", fileName: "angle.png", thumbnailUrl: "/uploads/angle.png", sourceLabel: "来自商品卡", removable: false }
  ]
});
assert.equal(buildProductCardMaterialFeedback("single", confirmedResult).inputId, "singleProductFile");
assert.deepEqual(buildProductCardMaterialFeedback("single", confirmedResult).items.map((item) => item.id), ["image_primary", "image_angle"]);
assert.deepEqual(buildProductCardMaterialFeedback("precision", confirmedResult), { inputId: "", items: [] });
assert.deepEqual(buildProductCardMaterialFeedback("single", null), { inputId: "singleProductFile", items: [] });
assert.deepEqual(confirmedImages, [
  { id: "image_primary", fileName: "primary.png", url: "/uploads/primary.png", thumbnailUrl: "/uploads/thumb-primary.png" },
  { id: "image_angle", fileName: "angle.png", url: "/uploads/angle.png" }
]);

assert.deepEqual(mergeProductCardMaterialFeedback(
  [{ id: "reference_1", fileName: "library.png", thumbnailUrl: "/library.png" }],
  buildProductCardMaterialFeedback("single", confirmedResult).items
), [
  { id: "reference_1", fileName: "library.png", thumbnailUrl: "/library.png", sourceLabel: "来自素材库", removable: true, origin: "library" },
  { id: "image_primary", fileName: "primary.png", thumbnailUrl: "/uploads/thumb-primary.png", sourceLabel: "来自商品卡", removable: false, origin: "productCard" },
  { id: "image_angle", fileName: "angle.png", thumbnailUrl: "/uploads/angle.png", sourceLabel: "来自商品卡", removable: false, origin: "productCard" }
]);

for (const required of [
  'data-view="productLibrary"', 'id="productLibraryView"', 'id="productCardSearch"',
  'id="productCardList"', 'id="productCardEditor"', 'id="productSkuList"',
  'id="productImageUpload"', 'id="productImageGrid"'
]) assert.ok(html.includes(required), `Missing ${required}`);
assert.ok(
  html.includes("新建商品请先保存商品，保存后才能添加 SKU 和图片。"),
  "The product editor explains that SKU and image actions require a saved product"
);
assert.ok(
  html.includes("按住 Ctrl 可选择多张图片，单次最多 8 张。"),
  "The product image picker explains multi-selection and the batch limit"
);
for (const required of [
  "loadProductCards", "openProductCard", "saveProductCard", "saveProductSku",
  "uploadProductImages", "setDefaultProductImage"
]) assert.ok(app.includes(required), `Missing ${required}`);
assert.ok(css.includes(".product-library-view"));
assert.ok(css.includes(".product-image-card"));
assert.ok(css.includes(".product-sku-card"));
assert.ok(app.includes("FrameProductCardUiAdapters.runCommittedMutation"), "Product mutations delegate commit/refresh separation to the behavior-tested adapter");
assert.ok(html.includes('id="reloadProductCardAfterRefreshFailure"'), "The management page offers a refresh-only recovery action");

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
assert.match(
  productLibraryHeader,
  /<svg\b(?=[^>]*\bdata-product-library-search-icon\b)(?=[^>]*\baria-hidden="true")[^>]*>/,
  "Product search exposes a decorative magnifying-glass cue"
);
assert.ok(productLibraryHeader.includes("已归档商品"), "The archived-product filter has an explicit label");
assert.ok(!productLibraryHeader.includes("查看已归档"), "The ambiguous archived filter label is removed");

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
const singleConversationView = html.slice(html.indexOf('id="singleConversationView"'), html.indexOf('id="precisionView"'));
assert.ok(promptOptimizationView.includes('data-product-card-workflow="promptOptimization"'), "The suite chooser entry belongs to the TEMU facts workflow");
assert.ok(singleView.includes('data-product-card-workflow="single"'), "The single chooser entry belongs to the single-image facts workflow");
assert.ok(!singleConversationView.includes('data-product-card-workflow="singleConversation"'), "The conversational workspace should use direct image uploads without a product-card chooser");
for (const required of [
  "openProductCardChooser", "applyProductCardFill", "productCardAssetsForWorkflow",
  "productCardSource"
]) assert.ok(app.includes(required), `Missing chooser integration ${required}`);
assert.ok(html.includes('<script src="productCardSelection.js"></script>'), "The shared chooser loads its controller before app.js");
assert.ok(html.indexOf('<script src="productCardUiAdapters.js"></script>') < html.indexOf('<script src="app.js"></script>'), "The behavior-tested UI adapters load before app.js");
assert.ok(css.includes(".product-card-chooser-modal"), "The shared chooser has a visible modal layer");
assert.ok(app.includes("FrameProductCardUiAdapters.runOwnedChooserReview"), "The review handler delegates its asynchronous ownership boundary");
assert.ok(app.includes("FrameProductCardUiAdapters.runOwnedChooserConfirm"), "The confirm handler delegates its asynchronous ownership boundary");
assert.ok(app.includes("syncProductCardWorkspaceUi(context.workspaceRef.workflowType)"), "Workspace activation refreshes the visible product-card partition");
assert.ok(app.includes("syncProductCardWorkspaceUi();"), "Session purge clears visible product-card badges and chooser ownership");
assert.ok(app.includes('updateProductCardSourceBadge("promptOptimization", productCardWorkflowState.promptOptimization.result)'), "Workspace sync reconciles the suite product-card source badge");
assert.ok(app.includes('updateProductCardSourceBadge("single", productCardWorkflowState.single.result)'), "Workspace sync reconciles the single product-card source badge");
assert.ok(app.includes("FrameProductCardUiAdapters.prepareReviewedProductCardSubmission"), "Task submission delegates to the behavior-tested chooser refresh flow");
assert.ok(app.includes("FrameProductCardUiAdapters.appendSkuFactsToPrompt"), "Single generation is wired to the behavior-tested grouped-fact formatter");
assert.ok(promptWorkspace.includes("FrameProductCardUiAdapters.runPromptOptimizationPlanCreation"), "TEMU planning delegates to the behavior-tested production flow");

const serializedSku = serializeSkuFormEntries({
  skuCode: "03",
  label: "Rose",
  dimensions__mode: "override",
  dimensions: "",
  packageText__mode: "inherit",
  packageText: "SHOULD NOT LEAK",
  claims__mode: "override",
  claims: "",
  ingredients__mode: "inherit",
  accessories__mode: "inherit",
  craft__mode: "inherit",
  usageAdvice__mode: "inherit",
  afterSales__mode: "inherit"
});
assert.deepEqual(serializedSku.claims, [], "an enabled blank array is serialized as an explicit empty override");
assert.equal(serializedSku.dimensions, "", "an enabled blank text field remains an explicit empty override");
assert.equal(Object.prototype.hasOwnProperty.call(serializedSku, "packageText"), false, "an inherited field is omitted from the SKU DTO");
assert.ok(serializedSku.inheritFields.includes("packageText"), "updates explicitly identify fields that return to inheritance");

assert.deepEqual(buildUploadFeedback({
  images: [{ id: "img_ok" }],
  failures: [{ fileName: "bad.png", message: "invalid owner" }]
}, ["ok.png", "bad.png"]), {
  rows: [
    { fileName: "ok.png", status: "succeeded", message: "上传成功，已加入图片库。" },
    { fileName: "bad.png", status: "failed", message: "上传失败：invalid owner" }
  ],
  summary: "1 个成功，1 个失败；成功图片已保留。",
  clearInput: false,
  disableSubmit: true
}, "partial upload feedback remains accurate after a detail refresh");
assert.deepEqual(buildUploadFeedback({ images: [{ id: "img_1" }, { id: "img_2" }], failures: [] }, ["a.png", "b.png"]), {
  rows: [
    { fileName: "a.png", status: "succeeded", message: "上传成功，已加入图片库。" },
    { fileName: "b.png", status: "succeeded", message: "上传成功，已加入图片库。" }
  ],
  summary: "已上传 2 个图片。",
  clearInput: true,
  disableSubmit: true
}, "complete upload feedback clears the submitted input without offering a duplicate retry");

const reviewedSubmissionFacts = buildReviewedSubmissionFacts({
  productName: "Lip Oil",
  packageText: ["STALE SERIES BOX"],
  claims: ["Stale series claim"]
}, {
  differingFields: ["packageText", "claims"],
  skuFacts: [
    { skuId: "sku_03", facts: { packageText: ["ROSE BOX"], claims: [] } },
    { skuId: "sku_04", facts: { packageText: ["CORAL BOX"], claims: ["Coral shine"] } }
  ]
});
assert.deepEqual(reviewedSubmissionFacts.packageText, [], "differing SKU packaging cannot leak back as a common submission fact");
assert.deepEqual(reviewedSubmissionFacts.claims, [], "differing SKU claims cannot leak back as a common submission fact");
assert.equal(reviewedSubmissionFacts.skuFacts.length, 2, "the reviewed per-SKU facts remain available to generation");

const differingSkuFacts = [
  { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { packageText: ["ROSE BOX"], claims: ["Rose shine"] } },
  { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { packageText: ["CORAL BOX"], claims: ["Coral shine"] } }
];
assert.deepEqual(buildSkuReviewRows([
  { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { packageText: ["ROSE BOX"], claims: [] } },
  { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { packageText: ["CORAL BOX"], claims: ["Coral shine"] } }
]), [
  {
    skuId: "sku_03",
    identity: "03 | Rose",
    fields: [
      { field: "packageText", value: ["ROSE BOX"], displayValue: "ROSE BOX" },
      { field: "claims", value: [], displayValue: "（显式空）" }
    ]
  },
  {
    skuId: "sku_04",
    identity: "04 | Coral",
    fields: [
      { field: "packageText", value: ["CORAL BOX"], displayValue: "CORAL BOX" },
      { field: "claims", value: ["Coral shine"], displayValue: "Coral shine" }
    ]
  }
], "the review view-model keeps each SKU group and renders explicit empty overrides accurately");
const optimizationFacts = buildPromptOptimizationFacts({
  productName: "Lip Oil",
  brand: "FRAME",
  dimensions: "5 ml",
  packageText: [],
  skus: ["03 | Rose", "04 | Coral"],
  claims: [],
  ingredients: [],
  accessories: [],
  craft: [],
  usageAdvice: [],
  afterSales: [],
  modelProfile: ""
}, { productFacts: { ...reviewedSubmissionFacts, skuFacts: differingSkuFacts } }, ["asset_primary"]);
assert.deepEqual(optimizationFacts.skuFacts, differingSkuFacts, "TEMU planning input carries reviewed grouped SKU facts");
assert.deepEqual(optimizationFacts.claims, [], "TEMU planning uses reviewed common facts instead of recollecting a stale differing field");
assert.doesNotThrow(() => validatePromptOptimizationRequiredFacts(
  ["core_selling_point", "comparison", "dimensions"],
  {
    ...optimizationFacts,
    dimensions: "",
    skuFacts: differingSkuFacts.map((entry, index) => ({
      ...entry,
      facts: { ...entry.facts, dimensions: index ? "6 ml" : "5 ml" }
    }))
  }
), "TEMU client preflight accepts required facts that remain grouped by reviewed SKU");
for (const [facts, expectedSkuId, label] of [
  [{
    skus: [{ id: "03" }, { id: "04" }],
    skuFacts: [{ skuCode: "03", facts: { claims: ["Rose shine"] } }]
  }, "04", "missing"],
  [{
    skus: [{ id: "03" }, { id: "04" }],
    skuFacts: [
      { skuCode: "03", facts: { claims: ["Rose shine"] } },
      { skuCode: "04", facts: { claims: [] } }
    ]
  }, "04", "empty"],
  [{
    skus: [{ id: "03" }, { id: "04" }],
    skuFacts: [
      { skuCode: "03", facts: { claims: ["Rose shine"] } },
      { skuCode: "03", facts: { claims: ["Duplicate rose"] } },
      { skuCode: "04", facts: { claims: ["Coral shine"] } }
    ]
  }, "03", "duplicate"],
  [{
    skus: [{ id: "03" }, { id: "04" }],
    skuFacts: [
      { skuCode: "03", facts: { claims: ["Rose shine"] } },
      { skuCode: "04", facts: { claims: ["Coral shine"] } },
      { skuCode: "05", facts: { claims: ["Unexpected"] } }
    ]
  }, "05", "unexpected"],
  [{
    skus: [{ id: "03" }, { id: "sku_03" }],
    skuFacts: [{ skuId: "sku_03", skuCode: "03", facts: { claims: ["Rose shine"] } }]
  }, "sku_03", "colliding"]
]) {
  assert.throws(
    () => validatePromptOptimizationRequiredFacts(["core_selling_point"], { claims: [], ...facts }),
    new RegExp(expectedSkuId),
    `TEMU client preflight rejects ${label} grouped SKU facts`
  );
}
assert.throws(() => validatePromptOptimizationRequiredFacts(
  ["core_selling_point"],
  { claims: [], skuFacts: differingSkuFacts.map((entry) => ({ ...entry, facts: { ...entry.facts, claims: [] } })) }
), /卖点|claims/i, "TEMU client preflight still rejects a slot when neither common nor grouped facts supply its requirement");
const registryValues = buildFactRegistry(optimizationFacts).facts.map((entry) => entry.value);
assert.ok(registryValues.some((value) => value.includes("03") && value.includes("Rose shine")), "TEMU compiler registry receives the first SKU claim group");
assert.ok(registryValues.some((value) => value.includes("04") && value.includes("CORAL BOX")), "TEMU compiler registry receives the second SKU packaging group");
const singlePrompt = appendSkuFactsToPrompt("Base reviewed prompt", differingSkuFacts);
assert.ok(singlePrompt.includes("Rose shine") && singlePrompt.includes("CORAL BOX"), "single generation prompt receives reviewed grouped SKU facts");
const fallbackPrompt = buildFallbackPrompt({ productFacts: optimizationFacts, imageType: "main" });
assert.ok(fallbackPrompt.includes("Rose shine") && fallbackPrompt.includes("CORAL BOX"), "single prompt drafting receives grouped SKU facts");
const explicitEmptySkuFacts = [
  { skuId: "sku_03", skuCode: "03", label: "Clear", facts: { claims: [], packageText: ["CLEAR BOX"] } },
  { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { claims: ["Coral shine"], packageText: ["CORAL BOX"] } }
];
assert.match(
  appendSkuFactsToPrompt("Base", explicitEmptySkuFacts),
  /SKU 03 \| Clear:.*claims: explicitly empty/,
  "single generation explicitly tells the model when one SKU clears a fact used by another SKU"
);
const explicitEmptyRegistry = buildFactRegistry({ skuFacts: explicitEmptySkuFacts }).facts.map((entry) => entry.value);
assert.ok(
  explicitEmptyRegistry.some((value) => value.includes("03 | Clear") && value.includes("claims: explicitly empty")),
  "TEMU planning preserves a differing explicit-empty SKU fact"
);
assert.match(
  buildFallbackPrompt({ productFacts: { productName: "Lip Oil", skuFacts: explicitEmptySkuFacts }, imageType: "main" }),
  /SKU 03 \| Clear.*claims: explicitly empty/,
  "single draft fallback preserves a differing explicit-empty SKU fact"
);

const existingDetail = {
  id: "card_1",
  productName: "Before",
  updatedAt: "v1",
  skus: [{ id: "sku_1" }],
  images: [{ id: "img_1" }]
};
assert.deepEqual(mergeCommittedProductCardDetail(existingDetail, {
  id: "card_1",
  productName: "After",
  updatedAt: "v2"
}), {
  id: "card_1",
  productName: "After",
  updatedAt: "v2",
  skus: [{ id: "sku_1" }],
  images: [{ id: "img_1" }]
}, "a committed card update preserves hydrated child collections before refresh");
assert.deepEqual(mergeCommittedProductCardDetail(null, {
  id: "card_new",
  productName: "Created",
  updatedAt: "v1"
}), {
  id: "card_new",
  productName: "Created",
  updatedAt: "v1",
  skus: [],
  images: []
}, "a committed card create supplies empty hydrated child collections before refresh");

const chooserControls = [{ disabled: true }, { disabled: true }];
resetChooserOperationControls(chooserControls);
assert.deepEqual(chooserControls.map((control) => control.disabled), [false, false], "changing chooser ownership restores shared operation controls");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function chooserState(overrides = {}) {
  return {
    card: {
      id: "card_1",
      status: "active",
      images: [{ id: "img_1", role: "primary", thumbnailUrl: "/uploads/old.png", updatedAt: "v1" }]
    },
    selectedSkuIds: ["sku_1"],
    selectedImageIds: ["img_1"],
    fillPlan: null,
    message: "",
    ...overrides
  };
}

async function verifyBehavior() {
  const createReviewHandler = appModule.createCapturedProductCardReviewHandler
    || (({ showReview }) => showReview);
  const staleSelection = {
    result: { productCardSource: { productCardId: "card_a" } },
    needsReview: false,
    controller: {
      getState: () => ({ card: { status: "active" }, selectedSkuIds: ["sku_a"], selectedImageIds: ["image_a"] }),
      refresh: async () => ({ card: null, selectedSkuIds: [], selectedImageIds: [], message: "archived" })
    }
  };
  const staleCapture = { selection: staleSelection, stateKey: "user_a:draft_a:single" };
  let currentReviewKey = "user_a:draft_b:single";
  let shownReviews = 0;
  const staleReviewHandler = createReviewHandler({
    captured: staleCapture,
    isCurrent: (stateKey) => stateKey === currentReviewKey,
    showReview: () => { shownReviews += 1; }
  });
  await assert.rejects(() => prepareReviewedProductCardSubmission({
    selection: staleSelection,
    currentProductFacts: {},
    onReviewRequired: staleReviewHandler
  }));
  assert.equal(staleSelection.needsReview, true);
  assert.equal(shownReviews, 0, "A stale A review callback must not open or mutate B's chooser");

  let postSwitchNetworkCalls = 0;
  const switchedCreation = await runPromptOptimizationPlanCreation({
    collectInput: () => ({
      productName: "Auth A", brand: "", dimensions: "", packageText: [], skus: [], claims: [],
      ingredients: [], accessories: [], craft: [], usageAdvice: [], afterSales: [],
      clientSubmissionId: "auth-switch-submission", existingTask: null,
      standardFiles: [], standardLibraryAssets: [], styleFiles: [], styleLibraryAssets: [],
      suiteSlots: [{ slotInstanceId: "auth_slot", slotIndex: 1, slotType: "hero" }],
      selectedSlotIds: ["hero"], visualStyle: ""
    }),
    productCardChooser: {
      prepareProductCardSubmission: async () => ({ productFacts: { productName: "Auth A", claims: [] }, productCardSource: null }),
      createBackendTask: async () => ({ id: "task_auth_switch" })
    },
    onTaskCreated: async () => ({ sessionExpired: true }),
    uploadAssets: async () => { postSwitchNetworkCalls += 1; return []; },
    reuseAssets: async () => { postSwitchNetworkCalls += 1; return []; },
    apiRequest: async () => { postSwitchNetworkCalls += 1; return { plan: {} }; }
  });
  assert.equal(switchedCreation.sessionExpired, true);
  assert.equal(postSwitchNetworkCalls, 0, "No A task network work may continue with B's authenticated session");

  const owner = { token: 7, workflow: "single", controller: null };
  const current = { token: 7, workflow: "single", controller: null, visible: true };

  const reviewGate = deferred();
  let reviewPlanBuilds = 0;
  let reviewCallbacks = 0;
  const reviewController = {
    getState: () => chooserState(),
    refresh: () => reviewGate.promise,
    buildFillPlan: () => {
      reviewPlanBuilds += 1;
      return { direct: { brand: "FRAME" }, conflicts: {} };
    }
  };
  owner.controller = reviewController;
  current.controller = reviewController;
  const pendingClosedReview = runOwnedChooserReview({
    owner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: reviewController,
    currentFields: { brand: "" },
    onReview: () => { reviewCallbacks += 1; }
  });
  current.visible = false;
  reviewGate.resolve(chooserState());
  const closedReview = await pendingClosedReview;
  assert.equal(closedReview.status, "stale", "closing the chooser invalidates an in-flight review");
  assert.equal(reviewPlanBuilds, 0, "a closed chooser never builds a late fill plan");
  assert.equal(reviewCallbacks, 0, "a closed chooser never renders a late review");

  const workflowGate = deferred();
  let confirmedWorkflow = "";
  const workflowController = { confirm: () => workflowGate.promise, getState: () => chooserState() };
  const workflowOwner = { token: 8, workflow: "single", controller: workflowController };
  Object.assign(current, { token: 8, workflow: "single", controller: workflowController, visible: true });
  const pendingWorkflowConfirm = runOwnedChooserConfirm({
    owner: workflowOwner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: workflowController,
    currentFields: {},
    onConfirmed: () => { confirmedWorkflow = workflowOwner.workflow; }
  });
  current.workflow = "promptOptimization";
  workflowGate.resolve({ productCardSource: { productCardId: "card_1" } });
  assert.equal((await pendingWorkflowConfirm).status, "stale", "switching workflow A to B invalidates A's confirmation");
  assert.equal(confirmedWorkflow, "", "a late workflow A confirmation is never applied to workflow B");

  const cardGate = deferred();
  let appliedCard = "";
  const firstCardController = { confirm: () => cardGate.promise, getState: () => chooserState() };
  const secondCardController = { confirm: async () => null, getState: () => chooserState() };
  const cardOwner = { token: 9, workflow: "single", controller: firstCardController };
  Object.assign(current, { token: 9, workflow: "single", controller: firstCardController, visible: true });
  const pendingCardConfirm = runOwnedChooserConfirm({
    owner: cardOwner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: firstCardController,
    currentFields: {},
    onConfirmed: () => { appliedCard = "card_1"; }
  });
  current.controller = secondCardController;
  cardGate.resolve({ productCardSource: { productCardId: "card_1" } });
  assert.equal((await pendingCardConfirm).status, "stale", "selecting a second card invalidates the first card confirmation");
  assert.equal(appliedCard, "", "the first card result cannot overwrite the second card selection");

  const stableBefore = chooserState();
  assert.equal(reviewStepAfterRefresh(stableBefore, chooserState({ card: null, selectedSkuIds: [], selectedImageIds: [] })).step, "search");
  assert.equal(reviewStepAfterRefresh(stableBefore, chooserState({ selectedSkuIds: [], selectedImageIds: [] })).step, "skus");
  assert.equal(reviewStepAfterRefresh(stableBefore, chooserState({ selectedImageIds: [] })).step, "images");
  assert.equal(reviewStepAfterRefresh(stableBefore, chooserState({
    card: {
      ...stableBefore.card,
      images: [{ ...stableBefore.card.images[0], role: "detail", thumbnailUrl: "/uploads/new.png", updatedAt: "v2" }]
    },
    message: "Product image changed."
  })).step, "images", "changed selected-image metadata returns to image review");
  assert.equal(reviewStepAfterRefresh(stableBefore, chooserState({ message: "Product facts changed." })).step, "review");

  let fallbackStep = "";
  const removedImageController = {
    getState: () => stableBefore,
    refresh: async () => chooserState({ selectedImageIds: [], message: "Archived selections were removed." }),
    buildFillPlan: () => { throw new Error("removed images must not advance to fact review"); }
  };
  const removedOwner = { token: 10, workflow: "single", controller: removedImageController };
  Object.assign(current, { ...removedOwner, visible: true });
  const removedOutcome = await runOwnedChooserReview({
    owner: removedOwner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: removedImageController,
    currentFields: {},
    onFallback: (outcome) => { fallbackStep = outcome.step; }
  });
  assert.equal(removedOutcome.status, "fallback");
  assert.equal(fallbackStep, "images", "an archived image returns the UI to image selection");
  assert.match(removedOutcome.message, /removed/i, "the removal warning survives the step fallback");

  const missingError = Object.assign(new Error("Product card was not found"), { code: "NOT_FOUND" });
  let missingFallback = "";
  const missingController = {
    getState: () => stableBefore,
    refresh: async () => { throw missingError; },
    buildFillPlan: () => { throw new Error("a missing card must not build a fill plan"); }
  };
  const missingOwner = { token: 11, workflow: "single", controller: missingController };
  Object.assign(current, { ...missingOwner, visible: true });
  const missingOutcome = await runOwnedChooserReview({
    owner: missingOwner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: missingController,
    currentFields: {},
    onFallback: (outcome) => { missingFallback = outcome.step; }
  });
  assert.equal(missingOutcome.status, "fallback", "a missing card is handled as a chooser fallback");
  assert.equal(missingFallback, "search", "a missing card returns the chooser to search");

  const changedConfirmGate = deferred();
  let changedConfirmState = stableBefore;
  let changedConfirmFallback = "";
  const changedConfirmController = {
    getState: () => changedConfirmState,
    confirm: () => changedConfirmGate.promise
  };
  const changedConfirmOwner = { token: 12, workflow: "single", controller: changedConfirmController };
  Object.assign(current, { ...changedConfirmOwner, visible: true });
  const pendingChangedConfirm = runOwnedChooserConfirm({
    owner: changedConfirmOwner,
    isCurrent: (requestOwner) => chooserOwnerIsCurrent(requestOwner, current),
    controller: changedConfirmController,
    currentFields: {},
    onFallback: (outcome) => { changedConfirmFallback = outcome.step; }
  });
  changedConfirmState = chooserState({
    card: {
      ...stableBefore.card,
      images: [{ ...stableBefore.card.images[0], role: "detail", thumbnailUrl: "/uploads/confirmed-new.png", updatedAt: "v3" }]
    },
    message: "Product card data changed. Please review."
  });
  changedConfirmGate.resolve(null);
  const changedConfirmOutcome = await pendingChangedConfirm;
  assert.equal(changedConfirmOutcome.status, "fallback", "an image change during confirmation blocks confirmation");
  assert.equal(changedConfirmFallback, "images", "an image change during confirmation returns to image review");

  for (const kind of ["card", "sku", "upload"]) {
    let mutationCalls = 0;
    let committedValue = null;
    let refreshCalls = 0;
    const refreshError = new Error(`${kind} detail refresh failed`);
    const outcome = await runCommittedMutation({
      mutate: async () => {
        mutationCalls += 1;
        return { id: `${kind}_saved` };
      },
      onCommitted: (value) => { committedValue = value; },
      refresh: async () => {
        refreshCalls += 1;
        throw refreshError;
      }
    });
    assert.equal(outcome.committed, true, `${kind} mutation remains committed when detail refresh fails`);
    assert.equal(outcome.refreshed, false, `${kind} reports its refresh failure separately`);
    assert.equal(outcome.refreshError, refreshError);
    assert.deepEqual(committedValue, { id: `${kind}_saved` }, `${kind} applies the server identity before refresh`);
    assert.equal(mutationCalls, 1, `${kind} mutation runs exactly once`);
    await assert.rejects(() => outcome.reload(), refreshError, `${kind} reload exposes the GET failure without resending the write`);
    assert.equal(mutationCalls, 1, `${kind} reload never repeats the mutation`);
    assert.equal(refreshCalls, 2, `${kind} reload only retries the refresh`);
  }

  const archivedSelection = {
    result: { productCardSource: { productCardId: "card_1" } },
    controller: {
      getState: () => stableBefore,
      refresh: async () => {
        throw Object.assign(new Error("Product card is archived"), { code: "PRODUCT_CARD_ARCHIVED" });
      }
    },
    needsReview: false
  };
  let archivedReviewStep = "";
  await assert.rejects(() => prepareReviewedProductCardSubmission({
    selection: archivedSelection,
    currentProductFacts: () => ({ productName: "Stale product" }),
    onReviewRequired: (_message, step) => { archivedReviewStep = step; }
  }), /重新审核|review/i);
  assert.equal(archivedSelection.needsReview, true, "an archived reviewed card is marked for another review");
  assert.equal(archivedReviewStep, "search", "an archived reviewed card returns to product search");

  let retryTaskCreations = 0;
  const existingTask = {
    id: "task_existing_retry",
    clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
  };
  const mergeReferenceLibrarySelection = appModule.mergeReferenceLibrarySelection
    || ((_current, available, selectedIds) => available.filter((asset) => selectedIds.has(asset.id)));
  const hydratedTaskAssets = [{ id: "asset_task_owned", workspaceAssetSource: "task" }];
  const confirmedAssets = mergeReferenceLibrarySelection(
    hydratedTaskAssets,
    [{ id: "asset_reference" }],
    new Set(["asset_reference"])
  );
  const retryInput = {
    productName: "Retry Product",
    brand: "FRAME",
    dimensions: "",
    packageText: [],
    skus: [],
    claims: ["Visible payoff"],
    ingredients: [], accessories: [], craft: [], usageAdvice: [], afterSales: [],
    clientSubmissionId: existingTask.clientSubmissionId,
    existingTask,
    standardFiles: [], standardLibraryAssets: confirmedAssets,
    styleFiles: [], styleLibraryAssets: [],
    suiteSlots: [{ slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" }],
    selectedSlotIds: ["hero"],
    visualStyle: "clean"
  };
  const retryOptions = {
    collectInput: () => retryInput,
    productCardChooser: {
      async prepareProductCardSubmission(_workflow, currentProductFacts) {
        return { productFacts: currentProductFacts(), productCardSource: null, expectedSelection: null };
      },
      async createBackendTask() {
        retryTaskCreations += 1;
        return { id: "task_duplicate" };
      }
    },
    uploadAssets: async () => [],
    reuseAssets: async (taskId, assets, type) => {
      assert.equal(taskId, existingTask.id);
      assert.deepEqual(assets.map((asset) => asset.id), type === "product_standard" ? ["asset_reference"] : []);
      return assets;
    },
    apiRequest: async (apiPath, options) => {
      if (apiPath === "/api/prompt-optimizations") {
        assert.equal(options.body.taskId, existingTask.id);
        assert.equal(options.body.preparationKey, existingTask.clientSubmissionId,
          "Prompt plan creation carries the workspace submission identity for server idempotency");
        return { plan: { id: "plan_existing_retry" } };
      }
      return { plan: { id: "plan_existing_retry", status: "analyzed" } };
    }
  };
  const retriedPlan = await runPromptOptimizationPlanCreation(retryOptions);
  assert.equal(retryTaskCreations, 0, "A server-task retry must not reserve a duplicate task");
  assert.equal(retriedPlan.task.id, existingTask.id);
  assert.deepEqual(retriedPlan.standardAssets.map((asset) => asset.id), ["asset_task_owned", "asset_reference"]);
  let retriedUnmarkedAssets;
  await runPromptOptimizationPlanCreation({
    ...retryOptions,
    collectInput: () => ({
      ...retryInput,
      standardLibraryAssets: [{ id: "asset_task_identity_lost", taskId: existingTask.id }]
    }),
    reuseAssets: async (_taskId, assets, type) => {
      if (type === "product_standard") retriedUnmarkedAssets = assets;
      return assets;
    }
  });
  assert.deepEqual(retriedUnmarkedAssets, [],
    "A restored task asset remains task-owned even when its transient workspace marker was lost");
  await assert.rejects(() => runPromptOptimizationPlanCreation({
    ...retryOptions,
    collectInput: () => ({ ...retryInput, clientSubmissionId: "88b7445e-7b5d-47c2-a976-4ab501679357" })
  }), /submission/i, "A server-task retry must reject a mismatched submission identity");

  let identityTaskRequest;
  let identityPlanRequest;
  await runPromptOptimizationPlanCreation({
    collectInput: () => ({
      pipelineVersion: "identity_creative_v1",
      productName: "UNVERIFIED NAME",
      brand: "UNVERIFIED BRAND", dimensions: "99 cm", packageText: ["UNVERIFIED PACKAGE"],
      skus: [{ id: "UNVERIFIED SKU", label: "UNVERIFIED LABEL" }], claims: ["UNVERIFIED CLAIM"],
      ingredients: ["UNVERIFIED INGREDIENT"], accessories: ["UNVERIFIED ACCESSORY"],
      craft: ["UNVERIFIED CRAFT"], usageAdvice: ["UNVERIFIED USAGE"], afterSales: ["UNVERIFIED AFTER SALES"],
      modelProfile: "UNVERIFIED MODEL",
      clientSubmissionId: "identity-standard-submission",
      existingTask: null,
      standardFiles: [{ name: "front.png" }, { name: "detail.png" }], standardLibraryAssets: [],
      styleFiles: [{ name: "reference.png" }], styleLibraryAssets: [], productCardAssets: [],
      suiteSlots: [{ slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" }],
      selectedSlotIds: ["hero"], visualStyle: "UNVERIFIED STYLE", userDirection: "整体更年轻大胆"
    }),
    productCardChooser: {
      async prepareProductCardSubmission(_workflow, currentProductFacts) {
        return { productFacts: currentProductFacts(), productCardSource: null, expectedSelection: null };
      },
      async createBackendTask(_workflow, input) {
        assert.equal(input.productName, "待识别产品", "Task metadata uses a neutral label without creating a verified product fact");
        identityTaskRequest = input;
        return { id: "task_identity_standard" };
      }
    },
    uploadAssets: async (_taskId, _files, type) => type === "product_standard"
      ? [{ id: "identity_front", type }, { id: "identity_detail", type }]
      : [{ id: "creative_reference", type }],
    reuseAssets: async () => [],
    apiRequest: async (apiPath, options) => {
      if (apiPath === "/api/prompt-optimizations") {
        identityPlanRequest = options.body;
        return { plan: { id: "plan_identity_standard" } };
      }
      return { plan: { id: "plan_identity_standard", pipelineVersion: "identity_creative_v1", status: "analyzed" } };
    }
  });
  assert.deepEqual(identityPlanRequest.productIdentityAssetIds, ["identity_front", "identity_detail"],
    "Product upload order reaches the identity API role unchanged");
  assert.deepEqual(identityPlanRequest.creativeReferenceAssetIds, ["creative_reference"],
    "Creative references remain a separate optional API role");
  assert.equal(identityPlanRequest.userDirection, "整体更年轻大胆");
  assert.equal(Object.prototype.hasOwnProperty.call(identityPlanRequest, "productFacts"), false,
    "Identity standard creation does not send hidden legacy facts to the server boundary");
  assert.equal(identityPlanRequest.visualStyle, "",
    "Identity standard creation does not use the hidden classic visual style as a creative fallback");
  assert.equal(JSON.stringify(identityTaskRequest).includes("UNVERIFIED"), false,
    "Identity standard creation does not persist hidden legacy facts through Task metadata");
  assert.equal(identityTaskRequest.sellingPoints, "");
  assert.equal(identityTaskRequest.visualStyle, "");
  assert.equal(Object.prototype.hasOwnProperty.call(identityTaskRequest, "productFacts"), false);

  const templateApiPaths = [];
  await runPromptOptimizationPlanCreation({
    collectInput: () => ({
      pipelineVersion: "identity_creative_v1",
      creativeInputMode: "curated_template",
      productName: "Template Product",
      clientSubmissionId: "template-direct-submission",
      existingTask: null,
      standardFiles: [{ name: "template-product.png" }], standardLibraryAssets: [],
      styleFiles: [], styleLibraryAssets: [], productCardAssets: [],
      suiteSlots: [{ slotInstanceId: "template_slot_01", slotIndex: 1, slotType: "hero" }],
      selectedSlotIds: ["hero"], visualStyle: "", userDirection: "直接构思不同图位文案"
    }),
    productCardChooser: {
      async prepareProductCardSubmission() {
        return { productFacts: {}, productCardSource: null, expectedSelection: null };
      },
      async createBackendTask() {
        return { id: "task_template_direct" };
      }
    },
    uploadAssets: async () => [{ id: "asset_template_direct", type: "product_standard" }],
    reuseAssets: async () => [],
    apiRequest: async (apiPath, options) => {
      templateApiPaths.push(apiPath);
      if (apiPath === "/api/prompt-optimizations") {
        assert.equal(options.body.creativeInputMode, "curated_template");
        return { plan: { id: "plan_template_direct", pipelineVersion: "identity_creative_v1", status: "analyzed" } };
      }
      return { plan: { id: "plan_template_direct", pipelineVersion: "identity_creative_v1", status: "analyzed" } };
    }
  });
  assert.deepEqual(templateApiPaths, ["/api/prompt-optimizations"],
    "Curated template preparation must not call the visual analysis endpoint");

  const creationProgress = { taskId: "", standardAssetIds: [], styleAssetIds: [], planId: "" };
  await assert.rejects(() => runPromptOptimizationPlanCreation({
    collectInput: () => ({
      productName: "Audit Product",
      brand: "FRAME",
      dimensions: "",
      packageText: [],
      skus: [],
      claims: [],
      ingredients: [],
      accessories: [],
      craft: [],
      usageAdvice: [],
      afterSales: [],
      standardFiles: [],
      standardLibraryAssets: [],
      styleFiles: [],
      styleLibraryAssets: [],
      suiteSlots: [{ slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" }],
      selectedSlotIds: ["hero"],
      visualStyle: ""
    }),
    productCardChooser: {
      async prepareProductCardSubmission(_workflow, currentProductFacts) {
        return { productFacts: currentProductFacts(), productCardSource: null, expectedSelection: null };
      },
      async createBackendTask() {
        return { id: "task_creation_progress" };
      }
    },
    uploadAssets: async (_taskId, _files, type) => type === "product_standard"
      ? [{ id: "asset_creation_progress" }]
      : [],
    reuseAssets: async () => [],
    apiRequest: async (apiPath) => {
      if (apiPath === "/api/prompt-optimizations") return { plan: { id: "plan_creation_progress" } };
      throw new Error("analysis failed after plan persistence");
    },
    onTaskCreated: (task) => { creationProgress.taskId = task.id; },
    onAssetsReady: ({ standardAssets, styleAssets }) => {
      creationProgress.standardAssetIds = standardAssets.map((asset) => asset.id);
      creationProgress.styleAssetIds = styleAssets.map((asset) => asset.id);
    },
    onPlanCreated: (plan) => { creationProgress.planId = plan.id; }
  }), /analysis failed after plan persistence/);
  assert.deepEqual(creationProgress, {
    taskId: "task_creation_progress",
    standardAssetIds: ["asset_creation_progress"],
    styleAssetIds: [],
    planId: "plan_creation_progress"
  }, "task, asset, and persisted plan progress survive an analysis failure");

  console.log(JSON.stringify({ ok: true }, null, 2));
}

verifyBehavior().catch((error) => {
  console.error(error);
  process.exit(1);
});
