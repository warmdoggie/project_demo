const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const assert = require("assert/strict");

async function main() {
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-product-card-"));

  const { readDatabase } = require("../repositories/storageRepository");
  const productCardService = require("../services/productCardService");
  const productImageService = require("../services/productImageService");

  const card = await productCardService.createProductCard({ productName: "Lip Oil", brand: "FRAME" }, "designer_1");
  const coral = await productCardService.createProductSku(card.id, { skuCode: "03", label: "Coral" }, "designer_1");
  await assert.rejects(
    () => productCardService.createProductSku(card.id, { skuCode: "03" }, "designer_1"),
    (error) => error.code === "PRODUCT_SKU_DUPLICATE"
  );

  const explicitEmptySku = await productCardService.createProductSku(card.id, {
    skuCode: "EMPTY",
    claims: []
  }, "designer_1");
  assert.equal(Object.prototype.hasOwnProperty.call(explicitEmptySku, "claims"), true, "create preserves an explicit empty override");
  const inheritedAgainSku = await productCardService.updateProductSku(explicitEmptySku.id, {
    inheritFields: ["claims"],
    expectedUpdatedAt: explicitEmptySku.updatedAt
  }, "designer_1");
  assert.equal(Object.prototype.hasOwnProperty.call(inheritedAgainSku, "claims"), false, "update can remove an override and restore inheritance");

  const [primary, detail] = await productImageService.createProductImages(card.id, {
    images: [
      { productSkuId: coral.id, role: "primary", fileName: "03.png", url: "/uploads/03.png", mimeType: "image/png" },
      { productSkuId: null, role: "detail", fileName: "texture.png", url: "/uploads/texture.png", mimeType: "image/png" }
    ]
  }, "designer_1");
  await productImageService.setDefaultProductImage(primary.id, { expectedUpdatedAt: primary.updatedAt }, "designer_1");
  let detailView = await productCardService.getProductCardDetail(card.id);
  assert.equal(detailView.skus.find((item) => item.id === coral.id).defaultImageId, primary.id);
  assert.equal(detailView.images.length, 2);
  await assert.rejects(
    () => productCardService.updateProductCard(card.id, { productName: "Stale", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }, "designer_1"),
    (error) => error.code === "PRODUCT_CARD_STALE" && error.status === 409
  );
  const resolved = await productCardService.resolveSelection(card.id, {
    productSkuIds: [coral.id],
    productImageIds: [primary.id, detail.id]
  });
  assert.deepEqual(resolved.productImageIds, [primary.id, detail.id]);

  const secondPrimary = (await productImageService.createProductImages(card.id, {
    images: [{ productSkuId: coral.id, role: "primary", fileName: "03-b.png", url: "/uploads/03-b.png", mimeType: "image/png" }]
  }, "designer_1"))[0];
  const defaulted = await productImageService.setDefaultProductImage(secondPrimary.id, {
    expectedUpdatedAt: secondPrimary.updatedAt
  }, "designer_1");
  detailView = await productCardService.getProductCardDetail(card.id);
  assert.equal(defaulted.isDefault, true);
  assert.equal(detailView.images.find((image) => image.id === primary.id).isDefault, false);
  assert.equal(detailView.skus.find((item) => item.id === coral.id).defaultImageId, secondPrimary.id);

  const rose = await productCardService.createProductSku(card.id, { skuCode: "04", label: "Rose" }, "designer_1");
  const rosePrimary = (await productImageService.createProductImages(card.id, {
    images: [{ productSkuId: rose.id, role: "primary", fileName: "04.png", url: "/uploads/04.png" }]
  }, "designer_1"))[0];
  await productImageService.setDefaultProductImage(rosePrimary.id, {
    expectedUpdatedAt: rosePrimary.updatedAt
  }, "designer_1");
  await assert.rejects(
    () => productImageService.updateProductImage(secondPrimary.id, {
      status: "archived",
      expectedUpdatedAt: defaulted.updatedAt
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => productImageService.updateProductImage(secondPrimary.id, {
      productSkuId: rose.id,
      expectedUpdatedAt: defaulted.updatedAt
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR"
  );
  detailView = await productCardService.getProductCardDetail(card.id);
  assert.equal(detailView.images.find((image) => image.id === secondPrimary.id).status, "active");
  assert.equal(detailView.skus.find((sku) => sku.id === coral.id).defaultImageId, secondPrimary.id);
  assert.equal(detailView.skus.find((sku) => sku.id === rose.id).defaultImageId, rosePrimary.id);

  const otherCard = await productCardService.createProductCard({ productName: "Brow Gel", brand: "OTHER" }, "designer_1");
  const otherSku = await productCardService.createProductSku(otherCard.id, { skuCode: "B01", label: "Brown" }, "designer_1");
  const otherImage = (await productImageService.createProductImages(otherCard.id, {
    images: [{ productSkuId: otherSku.id, role: "primary", fileName: "b01.png", url: "/uploads/b01.png" }]
  }, "designer_1"))[0];
  await assert.rejects(
    () => productImageService.createProductImages(card.id, {
      images: [{ productSkuId: otherSku.id, role: "primary", fileName: "wrong.png", url: "/uploads/wrong.png" }]
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR"
  );
  const imageCountBeforeInvalidBatch = (await readDatabase()).productImages.length;
  await assert.rejects(
    () => productImageService.createProductImages(card.id, {
      images: [
        { productSkuId: coral.id, role: "detail", fileName: "valid.png", url: "/uploads/valid.png" },
        { productSkuId: coral.id, role: "invalid", fileName: "invalid.png", url: "/uploads/invalid.png" }
      ]
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR"
  );
  assert.equal((await readDatabase()).productImages.length, imageCountBeforeInvalidBatch);

  assert.deepEqual((await productCardService.listProductCards({ query: "lip" })).items.map((item) => item.id), [card.id]);
  assert.deepEqual((await productCardService.listProductCards({ query: "frame" })).items.map((item) => item.id), [card.id]);
  assert.deepEqual((await productCardService.listProductCards({ query: "03" })).items.map((item) => item.id), [card.id]);
  assert.deepEqual((await productCardService.listProductCards({ query: "brown" })).items.map((item) => item.id), [otherCard.id]);

  const thirdCard = await productCardService.createProductCard({ productName: "Mascara", brand: "FRAME" }, "designer_1");
  const firstPage = await productCardService.listProductCards({ limit: 2 });
  assert.equal(firstPage.items.length, 2);
  assert.equal(firstPage.nextCursor, firstPage.items[1].id);
  const secondPage = await productCardService.listProductCards({ limit: 2, cursor: firstPage.nextCursor });
  assert.equal(secondPage.items.length, 1);
  assert.equal(secondPage.nextCursor, null);
  assert.equal(new Set([...firstPage.items, ...secondPage.items].map((item) => item.id)).size, 3);

  const updatedOtherSku = await productCardService.updateProductSku(otherSku.id, {
    label: "Ash Brown",
    expectedUpdatedAt: otherSku.updatedAt
  }, "designer_1");
  await assert.rejects(
    () => productCardService.updateProductSku(otherSku.id, {
      status: "archived",
      expectedUpdatedAt: updatedOtherSku.updatedAt
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR",
    "ordinary SKU PATCH cannot transition lifecycle status"
  );
  const archivedOtherSku = await productCardService.archiveProductSku(otherSku.id, {
    expectedUpdatedAt: updatedOtherSku.updatedAt
  }, "designer_1");
  assert.equal(archivedOtherSku.status, "archived");
  await assert.rejects(
    () => productCardService.updateProductSku(otherSku.id, {
      label: "Restored through PATCH",
      expectedUpdatedAt: archivedOtherSku.updatedAt
    }, "designer_1"),
    (error) => error.code === "PRODUCT_CARD_ARCHIVED",
    "archived SKUs reject ordinary edits"
  );
  assert.equal((await productCardService.getProductCardDetail(otherCard.id)).skus.length, 0);
  assert.equal((await readDatabase()).productImages.find((image) => image.id === otherImage.id).status, "archived");

  const updatedDetail = await productImageService.updateProductImage(detail.id, {
    role: "angle",
    expectedUpdatedAt: detail.updatedAt
  }, "designer_1");
  assert.equal(updatedDetail.role, "angle", "image PATCH permits classification changes");
  const archivedDetail = await productImageService.archiveProductImage(detail.id, {
    expectedUpdatedAt: updatedDetail.updatedAt
  }, "designer_1");
  assert.equal(archivedDetail.status, "archived");
  await assert.rejects(
    () => productImageService.updateProductImage(detail.id, {
      role: "angle",
      expectedUpdatedAt: archivedDetail.updatedAt
    }, "designer_1"),
    (error) => error.code === "PRODUCT_CARD_ARCHIVED",
    "archived images reject ordinary edits"
  );
  assert.equal((await productCardService.getProductCardDetail(card.id)).images.some((image) => image.id === detail.id), false);

  const updatedThird = await productCardService.updateProductCard(thirdCard.id, {
    category: "eyes",
    expectedUpdatedAt: thirdCard.updatedAt
  }, "designer_1");
  await assert.rejects(
    () => productCardService.updateProductCard(thirdCard.id, {
      status: "archived",
      expectedUpdatedAt: updatedThird.updatedAt
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR",
    "ordinary card PATCH cannot transition lifecycle status"
  );
  const thirdSku = await productCardService.createProductSku(thirdCard.id, { skuCode: "M01" }, "designer_1");
  const thirdImage = (await productImageService.createProductImages(thirdCard.id, {
    images: [{ productSkuId: thirdSku.id, role: "primary", fileName: "m01.png", url: "/uploads/m01.png" }]
  }, "designer_1"))[0];
  const archivedThird = await productCardService.archiveProductCard(thirdCard.id, {
    expectedUpdatedAt: updatedThird.updatedAt
  }, "designer_1");
  assert.equal(archivedThird.status, "archived");
  await assert.rejects(
    () => productCardService.updateProductCard(thirdCard.id, {
      productName: "Restored through PATCH",
      expectedUpdatedAt: archivedThird.updatedAt
    }, "designer_1"),
    (error) => error.code === "PRODUCT_CARD_ARCHIVED",
    "archived cards reject ordinary edits"
  );
  assert.equal((await productCardService.listProductCards()).items.some((item) => item.id === thirdCard.id), false);
  assert.deepEqual(
    (await productCardService.listProductCards({ status: "archived", query: "M01" })).items.map((item) => item.id),
    [thirdCard.id]
  );
  const archivedDb = await readDatabase();
  assert.equal(archivedDb.productSkus.find((item) => item.id === thirdSku.id).status, "archived");
  assert.equal(archivedDb.productImages.find((item) => item.id === thirdImage.id).status, "archived");

  const primaryBeforeImmutablePatch = detailView.images.find((image) => image.id === primary.id);
  await assert.rejects(
    () => productImageService.updateProductImage(primary.id, {
      fileName: "03-renamed.png",
      url: "/uploads/redirected.png",
      expectedUpdatedAt: primaryBeforeImmutablePatch.updatedAt
    }, "designer_1"),
    (error) => error.code === "VALIDATION_ERROR",
    "image PATCH cannot rewrite uploaded-file identity"
  );
  assert.equal((await readDatabase()).productImages.find((image) => image.id === primary.id).fileName, primaryBeforeImmutablePatch.fileName);

  const db = await readDatabase();
  const expectedActions = [
    "product_card.created", "product_card.updated", "product_card.archived",
    "product_sku.created", "product_sku.updated", "product_sku.archived",
    "product_image.created", "product_image.updated", "product_image.defaulted", "product_image.archived"
  ];
  assert.ok(expectedActions.every((action) => db.auditLogs.some((item) => item.action === action)));

  console.log(JSON.stringify({ ok: true, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
