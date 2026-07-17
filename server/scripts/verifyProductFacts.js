const { normalizeProductFacts } = require("../services/productFacts");
const { SLOT_CATALOG, validateSelectedSlots } = require("../services/temuSlotCatalog");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectReject(action, message) {
  try {
    action();
  } catch (error) {
    expect(error?.code === "VALIDATION_ERROR", `${message}: expected VALIDATION_ERROR`);
    return;
  }
  throw new Error(`${message}: expected rejection`);
}

const facts = normalizeProductFacts({
  productName: "Velvet Lip Gloss",
  brand: "FRAME",
  packageText: ["FRAME", "03"],
  skus: [{ id: "03", label: "03 Rose" }],
  dimensions: "12 × 2 cm",
  claims: ["High shine finish"],
  ingredients: ["Vitamin E"],
  accessories: ["Lip applicator"],
  craft: ["Precision molded applicator"],
  usageAdvice: ["Apply to clean lips"],
  afterSales: ["30-day support"],
  sourceAssetIds: ["asset_standard"]
});

expect(SLOT_CATALOG.length === 17, "catalog contains every requested slot");
expect(new Set(SLOT_CATALOG.map((slot) => slot.id)).size === 17, "slot IDs are unique");
expect(SLOT_CATALOG.filter((slot) => slot.group === "main").length === 5, "main group contains five slots");
expect(SLOT_CATALOG.filter((slot) => slot.group === "detail").length === 12, "detail group contains twelve slots");
expect(validateSelectedSlots(["hero", "product_detail"], facts).length === 2, "selected slots are retained");
expect(facts.lockedText.includes("FRAME") && facts.lockedText.includes("03"), "brand and package text are locked");
expect(facts.skus[0].label === "03 Rose", "SKU facts are retained");
expectReject(() => validateSelectedSlots(["sku_series"], { ...facts, skus: [] }), "SKU slot requires SKU facts");
expectReject(() => validateSelectedSlots(["dimensions"], { ...facts, dimensions: "" }), "dimension slot requires dimensions");
expectReject(() => validateSelectedSlots(["core_selling_point"], { ...facts, claims: [] }), "selling-point slot requires proven claims");
expectReject(() => validateSelectedSlots(["ingredients"], { ...facts, ingredients: [] }), "ingredient slot requires registered ingredients");
expectReject(() => validateSelectedSlots(["accessories"], { ...facts, accessories: [] }), "accessory slot requires registered package contents");
expectReject(() => validateSelectedSlots(["craft"], { ...facts, craft: [] }), "craft slot requires registered process facts");
expectReject(() => validateSelectedSlots(["usage_advice"], { ...facts, usageAdvice: [] }), "usage-advice slot requires confirmed directions");
expectReject(() => validateSelectedSlots(["after_sales"], { ...facts, afterSales: [] }), "after-sales slot requires a confirmed policy");
expectReject(() => validateSelectedSlots(["hero", "hero"], facts), "duplicate slots are rejected");
expectReject(() => validateSelectedSlots(["unknown"], facts), "unknown slots are rejected");
expectReject(() => normalizeProductFacts({ productName: "", sourceAssetIds: [] }), "product name and standard asset are required");
expectReject(
  () => normalizeProductFacts({ productName: "Gloss", sourceAssetIds: ["asset"], skus: [{ id: "03" }, { id: "03" }] }),
  "duplicate SKU IDs are rejected"
);

console.log(JSON.stringify({ ok: true, cases: 19 }, null, 2));
