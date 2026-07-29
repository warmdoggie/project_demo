const assert = require("assert/strict");
const { createController } = require("../../productCardSelection");

assert.equal(globalThis.FrameProductCardSelection.createController, createController, "the controller is available to browser globals and CommonJS");

function detail(overrides = {}) {
  return {
    id: "card_1",
    status: "active",
    updatedAt: "2026-07-28T00:00:00.000Z",
    skus: [
      { id: "sku_03", status: "active", defaultImageId: "img_primary", updatedAt: "2026-07-28T00:00:00.000Z" }
    ],
    images: [
      { id: "img_primary", productSkuId: "sku_03", status: "active", updatedAt: "2026-07-28T00:00:00.000Z" },
      { id: "img_detail", productSkuId: null, status: "active", updatedAt: "2026-07-28T00:00:00.000Z" }
    ],
    ...overrides
  };
}

function resolved(overrides = {}) {
  return {
    card: { id: "card_1", updatedAt: "2026-07-28T00:00:00.000Z" },
    skus: [{ id: "sku_03", updatedAt: "2026-07-28T00:00:00.000Z" }],
    images: [
      { id: "img_primary", updatedAt: "2026-07-28T00:00:00.000Z" },
      { id: "img_detail", updatedAt: "2026-07-28T00:00:00.000Z" }
    ],
    productFacts: { brand: "RippleGlow", dimensions: "5 ml", claims: ["Glass-like shine", "Hydrating"] },
    skuFacts: [{ skuId: "sku_03", facts: { dimensions: "5 ml" } }],
    productImageIds: ["img_primary", "img_detail"],
    ...overrides
  };
}

function twoSkuDetail() {
  return detail({
    skus: [
      { id: "sku_03", skuCode: "03", label: "Rose", status: "active", updatedAt: "2026-07-28T00:00:00.000Z" },
      { id: "sku_04", skuCode: "04", label: "Coral", status: "active", updatedAt: "2026-07-28T00:00:00.000Z" }
    ],
    images: []
  });
}

function twoSkuResolved(selectedSkuIds = []) {
  const allSkuFacts = [
    {
      skuId: "sku_03", skuCode: "03", label: "Rose",
      facts: { productName: "Lip Oil", brand: "FRAME", dimensions: "5 ml", packageText: ["ROSE BOX"], claims: ["Rose shine"] }
    },
    {
      skuId: "sku_04", skuCode: "04", label: "Coral",
      facts: { productName: "Lip Oil", brand: "FRAME", dimensions: "5 ml", packageText: ["CORAL BOX"], claims: ["Coral shine"] }
    }
  ];
  const skuFacts = allSkuFacts.filter((entry) => selectedSkuIds.includes(entry.skuId));
  return {
    card: { id: "card_1", updatedAt: "2026-07-28T00:00:00.000Z" },
    skus: skuFacts.map((entry) => ({ id: entry.skuId, updatedAt: "2026-07-28T00:00:00.000Z" })),
    images: [],
    productFacts: {
      productName: "Lip Oil",
      brand: "FRAME",
      dimensions: "5 ml",
      packageText: ["SERIES BOX"],
      claims: ["Series shine"],
      skus: skuFacts.map((entry) => `${entry.skuCode} | ${entry.label}`)
    },
    skuFacts,
    productImageIds: []
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function main() {
  let zeroSkuResolveCalls = 0;
  const zeroSkuController = createController({
    getCard: async () => twoSkuDetail(),
    resolveSelection: async () => {
      zeroSkuResolveCalls += 1;
      return twoSkuResolved([]);
    }
  });
  await zeroSkuController.open("card_1");
  const zeroSkuRefresh = await zeroSkuController.refresh();
  assert.equal(zeroSkuResolveCalls, 0, "the controller does not send an invalid zero-SKU production selection");
  assert.match(zeroSkuRefresh.message, /at least one SKU/i, "the controller tells the user to select a SKU before review");

  let currentDetail = detail();
  let currentResolved = resolved();
  const controller = createController({
    resolveSelection: async () => currentResolved,
    getCard: async () => currentDetail
  });

  await controller.open("card_1");
  controller.toggleImage("img_detail");
  controller.toggleSku("sku_03");
  assert.deepEqual(controller.getState().selectedImageIds, ["img_detail", "img_primary"], "selecting a SKU also selects its default primary image");
  controller.toggleSku("sku_03");
  assert.deepEqual(controller.getState().selectedImageIds, ["img_detail"], "deselecting a SKU removes its SKU-owned images");
  assert.deepEqual(controller.getState().selectedImageIds, ["img_detail"], "common images remain optional");
  controller.toggleSku("sku_03");
  await controller.refresh();

  const plan = controller.buildFillPlan({
    brand: "Manual Brand",
    dimensions: "",
    claims: ["Hydrating", "Glass-like shine"]
  });
  assert.deepEqual(plan.direct.brand, undefined);
  assert.equal(plan.direct.dimensions, "5 ml");
  assert.equal(plan.conflicts.brand.current, "Manual Brand");
  assert.equal(plan.conflicts.brand.incoming, "RippleGlow");
  assert.deepEqual(plan.conflicts.claims.incoming, ["Glass-like shine", "Hydrating"], "trimmed array comparison remains order-sensitive");
  await assert.rejects(
    () => controller.confirm({ brand: "Manual Brand", dimensions: "", claims: ["Hydrating", "Glass-like shine"] }),
    /conflict/i,
    "unresolved conflicts block confirmation"
  );

  controller.resolveConflict("brand", "current");
  controller.resolveConflict("claims", "current");
  const result = await controller.confirm({
    brand: "Manual Brand",
    dimensions: "",
    claims: ["Hydrating", "Glass-like shine"]
  });
  assert.deepEqual(Object.keys(result).sort(), ["differingFields", "fieldValues", "images", "productCardSource", "productFacts", "skuFacts"]);
  assert.equal(result.fieldValues.brand, "Manual Brand");
  assert.equal(result.fieldValues.dimensions, "5 ml");
  assert.deepEqual(result.productCardSource, {
    productCardId: "card_1",
    productSkuIds: ["sku_03"],
    productImageIds: ["img_detail", "img_primary"]
  });

  let resolveCount = 0;
  const staleController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => {
      resolveCount += 1;
      return resolveCount === 1
        ? resolved()
        : resolved({
          card: { id: "card_1", updatedAt: "2026-07-28T00:30:00.000Z" },
          productFacts: { brand: "Updated RippleGlow", dimensions: "5 ml" }
        });
    }
  });
  await staleController.open("card_1");
  staleController.toggleSku("sku_03");
  await staleController.refresh();
  staleController.buildFillPlan({ brand: "" });
  assert.equal(await staleController.confirm({ brand: "" }), null, "a changed server selection returns to review instead of confirming stale data");
  assert.equal(staleController.getState().phase, "reviewing");
  assert.equal(staleController.getState().fillPlan.direct.brand, "Updated RippleGlow", "the stale review is rebuilt from the fresh server selection");

  const oldImage = {
    id: "img_primary",
    productSkuId: "sku_03",
    status: "active",
    role: "angle",
    thumbnailUrl: "/old-angle.png",
    updatedAt: "2026-07-28T00:00:00.000Z"
  };
  const newImage = {
    ...oldImage,
    role: "detail",
    thumbnailUrl: "/new-detail.png",
    updatedAt: "2026-07-28T00:05:00.000Z"
  };
  let imageDetail = detail({ images: [oldImage] });
  let imageResolved = resolved({
    images: [{ id: oldImage.id, updatedAt: oldImage.updatedAt }],
    productImageIds: [oldImage.id]
  });
  const imageReviewController = createController({
    getCard: async () => imageDetail,
    resolveSelection: async () => imageResolved
  });
  await imageReviewController.open("card_1");
  imageReviewController.toggleSku("sku_03");
  await imageReviewController.refresh();
  imageReviewController.buildFillPlan({});
  imageDetail = detail({ images: [newImage] });
  imageResolved = resolved({
    images: [{ id: newImage.id, updatedAt: newImage.updatedAt }],
    productImageIds: [newImage.id]
  });
  assert.equal(await imageReviewController.confirm({}), null, "an image-only version change requires a second review");
  const reviewedImage = imageReviewController.getState().card.images[0];
  assert.equal(reviewedImage.role, "detail", "the second review displays the fresh image role");
  assert.equal(reviewedImage.thumbnailUrl, "/new-detail.png", "the second review displays the fresh thumbnail");
  assert.equal(reviewedImage.updatedAt, newImage.updatedAt, "the second review displays the fresh image version");
  const imageReviewResult = await imageReviewController.confirm({});
  assert.notStrictEqual(imageReviewResult.images[0], oldImage, "the second confirmation returns a fresh image object");
  assert.deepEqual(imageReviewResult.images[0], newImage);

  let refreshDetailCalls = 0;
  let refreshImageResolved = resolved({
    images: [{ id: oldImage.id, updatedAt: oldImage.updatedAt }],
    productImageIds: [oldImage.id]
  });
  const refreshImageController = createController({
    getCard: async () => {
      refreshDetailCalls += 1;
      return detail({ images: [refreshDetailCalls < 3 ? oldImage : newImage] });
    },
    resolveSelection: async () => refreshImageResolved
  });
  await refreshImageController.open("card_1");
  refreshImageController.toggleSku("sku_03");
  await refreshImageController.refresh();
  refreshImageController.buildFillPlan({});
  refreshImageResolved = resolved({
    images: [{ id: newImage.id, updatedAt: newImage.updatedAt }],
    productImageIds: [newImage.id]
  });
  await refreshImageController.refresh();
  assert.equal(refreshImageController.getState().card.images[0].thumbnailUrl, "/new-detail.png", "changed refresh resynchronizes the latest image view");
  assert.equal(refreshDetailCalls, 4, "changed refresh fetches card detail again after the version fingerprint changes");

  let refreshedResolved = resolved({ productFacts: { brand: "A" } });
  const refreshController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => refreshedResolved
  });
  await refreshController.open("card_1");
  refreshController.toggleSku("sku_03");
  await refreshController.refresh();
  refreshController.buildFillPlan({ brand: "" });
  refreshedResolved = resolved({
    card: { id: "card_1", updatedAt: "2026-07-28T00:45:00.000Z" },
    productFacts: { brand: "B" }
  });
  await refreshController.refresh();
  assert.equal(refreshController.getState().phase, "reviewing", "refresh returns a changed plan to review");
  assert.equal(refreshController.getState().fillPlan.direct.brand, "B", "refresh replaces the old direct value with the new server fact");
  assert.equal((await refreshController.confirm({ brand: "" })).fieldValues.brand, "B", "the old server fact cannot be confirmed after refresh");

  const fieldController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => resolved()
  });
  await fieldController.open("card_1");
  fieldController.toggleSku("sku_03");
  await fieldController.refresh();
  fieldController.buildFillPlan({ brand: "" });
  assert.equal(await fieldController.confirm({ brand: "Manual" }), null, "changed local fields return to review instead of applying an old direct value");
  assert.equal(fieldController.getState().phase, "reviewing");
  assert.equal(fieldController.getState().fillPlan.direct.brand, undefined);
  assert.equal(fieldController.getState().fillPlan.conflicts.brand.current, "Manual");
  assert.equal(fieldController.getState().fillPlan.conflicts.brand.incoming, "RippleGlow");

  const mutableFields = { claims: [] };
  const arrayController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => resolved()
  });
  await arrayController.open("card_1");
  arrayController.toggleSku("sku_03");
  await arrayController.refresh();
  arrayController.buildFillPlan(mutableFields);
  mutableFields.claims.push("Manual claim");
  assert.equal(await arrayController.confirm(mutableFields), null, "an in-place array edit returns to review instead of applying the old direct value");
  assert.equal(arrayController.getState().phase, "reviewing");
  assert.equal(arrayController.getState().fillPlan.direct.claims, undefined);
  assert.deepEqual(arrayController.getState().fillPlan.conflicts.claims.current, ["Manual claim"]);

  const skuLineController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => resolved({
      productFacts: { skus: ["03 | 03 Rose"] }
    })
  });
  await skuLineController.open("card_1");
  skuLineController.toggleSku("sku_03");
  await skuLineController.refresh();
  const skuLinePlan = skuLineController.buildFillPlan({ skus: [] });
  assert.deepEqual(skuLinePlan.direct.skus, ["03 | 03 Rose"], "serialized SKU identity lines fill a blank workflow field");

  currentResolved = resolved({
    card: { id: "card_1", updatedAt: "2026-07-28T01:00:00.000Z" }
  });
  const refreshed = await controller.refresh();
  assert.equal(refreshed.resolved.card.updatedAt, "2026-07-28T01:00:00.000Z", "refresh uses the current server selection");
  assert.match(refreshed.message, /changed/i, "refresh reports a changed version");

  currentDetail = detail({ skus: [], images: [{ id: "img_detail", productSkuId: null, status: "active", updatedAt: "2026-07-28T00:00:00.000Z" }] });
  await controller.refresh();
  assert.deepEqual(controller.getState().selectedSkuIds, [], "archived SKU selections are removed");
  assert.deepEqual(controller.getState().selectedImageIds, ["img_detail"], "archived SKU-owned image selections are removed");
  assert.match(controller.getState().message, /archived/i, "archived selections produce a user-facing message");

  const singleSkuController = createController({
    getCard: async () => twoSkuDetail(),
    resolveSelection: async (cardId, selection) => twoSkuResolved(selection.productSkuIds)
  });
  await singleSkuController.open("card_1");
  singleSkuController.toggleSku("sku_03");
  await singleSkuController.refresh();
  const singleSkuPlan = singleSkuController.buildFillPlan({ dimensions: "", packageText: [], claims: [] });
  assert.deepEqual(singleSkuPlan.direct.packageText, ["ROSE BOX"], "one selected SKU fills its effective packaging override");
  assert.deepEqual(singleSkuPlan.direct.claims, ["Rose shine"], "one selected SKU fills its effective claim override");

  const explicitEmptyController = createController({
    getCard: async () => twoSkuDetail(),
    resolveSelection: async () => ({
      ...twoSkuResolved(["sku_03"]),
      skuFacts: [{
        skuId: "sku_03",
        skuCode: "03",
        label: "Rose",
        overrideFields: ["claims"],
        facts: { productName: "Lip Oil", brand: "FRAME", dimensions: "5 ml", packageText: ["SERIES BOX"], claims: [] }
      }]
    })
  });
  await explicitEmptyController.open("card_1");
  explicitEmptyController.toggleSku("sku_03");
  await explicitEmptyController.refresh();
  const explicitEmptyPlan = explicitEmptyController.buildFillPlan({ claims: ["Stale series claim"] });
  assert.deepEqual(explicitEmptyPlan.conflicts.claims.incoming, [], "an explicit empty SKU override conflicts with stale nonempty form content");
  explicitEmptyController.resolveConflict("claims", "incoming");
  const explicitEmptyResult = await explicitEmptyController.confirm({ claims: ["Stale series claim"] });
  assert.deepEqual(explicitEmptyResult.fieldValues.claims, [], "choosing the SKU's explicit empty override clears the workflow field");

  const multiSkuController = createController({
    getCard: async () => twoSkuDetail(),
    resolveSelection: async (cardId, selection) => twoSkuResolved(selection.productSkuIds)
  });
  await multiSkuController.open("card_1");
  multiSkuController.toggleSku("sku_03");
  multiSkuController.toggleSku("sku_04");
  await multiSkuController.refresh();
  const multiSkuCurrentFields = {
    dimensions: "",
    packageText: ["STALE SERIES BOX"],
    claims: ["Stale series claim"]
  };
  const multiSkuPlan = multiSkuController.buildFillPlan(multiSkuCurrentFields);
  assert.equal(multiSkuPlan.direct.dimensions, "5 ml", "values shared by every selected SKU are promoted to the common fill");
  assert.equal(multiSkuPlan.direct.packageText, undefined, "different SKU packaging is never flattened into a common field");
  assert.equal(multiSkuPlan.direct.claims, undefined, "different SKU claims are never flattened into a common field");
  assert.deepEqual(multiSkuPlan.skuGroups, [
    { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { packageText: ["ROSE BOX"], claims: ["Rose shine"] } },
    { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { packageText: ["CORAL BOX"], claims: ["Coral shine"] } }
  ], "different facts remain in explicit per-SKU review groups");
  assert.deepEqual(multiSkuPlan.differingFields, ["packageText", "claims"], "the plan identifies fields that must stay out of common submission facts");
  const multiSkuResult = await multiSkuController.confirm(multiSkuCurrentFields);
  assert.equal(multiSkuResult.productFacts.packageText, undefined, "confirmed common facts do not reintroduce series packaging for differing SKUs");
  assert.deepEqual(multiSkuResult.fieldValues.packageText, [], "confirming grouped SKU packaging clears a stale ambiguous common field");
  assert.deepEqual(multiSkuResult.fieldValues.claims, [], "confirming grouped SKU claims clears a stale ambiguous common field");
  assert.deepEqual(multiSkuResult.skuFacts, twoSkuResolved(["sku_03", "sku_04"]).skuFacts, "confirmed output carries the reviewed SKU groups");
  assert.deepEqual(multiSkuResult.differingFields, ["packageText", "claims"], "confirmed output carries the reviewed difference boundary");

  const confirmGate = deferred();
  const deferredDetail = twoSkuDetail();
  deferredDetail.images = [
    { id: "img_detail", productSkuId: null, status: "active", updatedAt: "2026-07-28T00:00:00.000Z" }
  ];
  let deferredResolveCalls = 0;
  let deferredSelection = null;
  const deferredController = createController({
    getCard: async () => deferredDetail,
    resolveSelection: async (cardId, selection) => {
      deferredResolveCalls += 1;
      const snapshot = {
        productSkuIds: [...selection.productSkuIds],
        productImageIds: [...selection.productImageIds]
      };
      const value = {
        ...twoSkuResolved(snapshot.productSkuIds),
        images: snapshot.productImageIds.map((id) => ({ id, updatedAt: "2026-07-28T00:00:00.000Z" })),
        productImageIds: snapshot.productImageIds
      };
      if (deferredResolveCalls === 1) return value;
      deferredSelection = snapshot;
      await confirmGate.promise;
      return value;
    }
  });
  await deferredController.open("card_1");
  deferredController.toggleSku("sku_03");
  deferredController.toggleImage("img_detail");
  await deferredController.refresh();
  deferredController.buildFillPlan({ dimensions: "", packageText: [], claims: [] });
  const pendingConfirmation = deferredController.confirm({ dimensions: "", packageText: [], claims: [] });
  deferredController.toggleSku("sku_04");
  deferredController.toggleImage("img_detail");
  assert.deepEqual(
    deferredController.getState().selectedSkuIds,
    ["sku_03"],
    "SKU selection cannot mutate while confirmation owns a deferred resolve"
  );
  assert.deepEqual(
    deferredController.getState().selectedImageIds,
    ["img_detail"],
    "image selection cannot mutate while confirmation owns a deferred resolve"
  );
  confirmGate.resolve();
  const deferredResult = await pendingConfirmation;
  assert.deepEqual(deferredSelection, {
    productSkuIds: ["sku_03"],
    productImageIds: ["img_detail"]
  }, "confirmation resolves one immutable selection snapshot");
  assert.deepEqual(deferredResult.productCardSource.productSkuIds, ["sku_03"]);
  assert.deepEqual(deferredResult.productCardSource.productImageIds, ["img_detail"]);
  assert.deepEqual(deferredResult.skuFacts.map((entry) => entry.skuId), ["sku_03"], "source IDs and grouped facts cannot diverge");

  console.log(JSON.stringify({ ok: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
