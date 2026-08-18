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
  packageText: [],
  status: "active"
});

assert.deepEqual(effectiveSkuFacts(card, coral).claims, ["Coral tint"]);
assert.deepEqual(effectiveSkuFacts(card, clear).claims, ["Glass-like shine"]);
assert.deepEqual(effectiveSkuFacts(card, clear).packageText, [], "an explicit empty SKU array overrides the card instead of inheriting it");
assert.equal(Object.prototype.hasOwnProperty.call(coral, "packageText"), false, "an omitted SKU field remains absent for inheritance");
assert.throws(() => normalizeProductImage({ role: "detail", isDefault: true }), /default/i);
const storedProductImage = normalizeProductImage({
  productCardId: "card_1",
  productSkuId: "sku_03",
  role: "primary",
  storageType: "oss",
  bucket: "private",
  objectKey: "frame/product-images/product_image_1/source.png",
  sha256: "a".repeat(64),
  width: 1200,
  height: 1200,
  status: "active"
});
assert.equal(storedProductImage.bucket, "private");
assert.equal(storedProductImage.objectKey, "frame/product-images/product_image_1/source.png");
assert.equal(storedProductImage.sha256, "a".repeat(64));
assert.equal(storedProductImage.width, 1200);
assert.equal(storedProductImage.height, 1200);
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
assert.deepEqual(selection.skuFacts[1].facts.packageText, [], "resolved SKU facts preserve an explicit empty override");
assert.deepEqual(selection.skuFacts[1].overrideFields, ["packageText"], "resolved SKU facts retain which fields were explicitly overridden");
assert.deepEqual(selection.productImageIds, ["img_03", "img_detail"]);
assert.throws(() => resolveProductSelection(
  { id: "card_1", ...card },
  [{ id: "sku_03", ...coral }],
  [],
  ["sku_03", "sku_03"],
  []
), /duplicate/i);
assert.throws(() => resolveProductSelection(
  { id: "card_1", ...card },
  [{ id: "sku_03", ...coral }],
  [],
  [],
  []
), /at least one/i, "production selection requires at least one active SKU");

const snapshot = normalizeProductFacts({
  ...selection.productFacts,
  sourceAssetIds: ["asset_1"],
  skuFacts: selection.skuFacts
});
assert.equal(snapshot.skuFacts[0].facts.claims[0], "Coral tint");
console.log(JSON.stringify({ ok: true }, null, 2));
