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

async function main() {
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
  assert.deepEqual(Object.keys(result).sort(), ["fieldValues", "images", "productCardSource", "productFacts", "skuFacts"]);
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
  refreshImageController.buildFillPlan({});
  refreshImageResolved = resolved({
    images: [{ id: newImage.id, updatedAt: newImage.updatedAt }],
    productImageIds: [newImage.id]
  });
  await refreshImageController.refresh();
  assert.equal(refreshImageController.getState().card.images[0].thumbnailUrl, "/new-detail.png", "changed refresh resynchronizes the latest image view");
  assert.equal(refreshDetailCalls, 3, "changed refresh fetches card detail again after the version fingerprint changes");

  let refreshedResolved = resolved({ productFacts: { brand: "A" } });
  const refreshController = createController({
    getCard: async () => detail(),
    resolveSelection: async () => refreshedResolved
  });
  await refreshController.open("card_1");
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

  console.log(JSON.stringify({ ok: true, cases: 40 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
