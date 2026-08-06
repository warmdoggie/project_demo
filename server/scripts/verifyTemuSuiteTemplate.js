const {
  DEFAULT_TEMU_SUITE_TYPES,
  createDefaultTemuSuiteSlots,
  normalizeTemuSuiteSlots,
  replaceTemuSuiteSlot
} = require("../services/temuSuiteTemplate");

let cases = 0;
function expect(condition, message) {
  cases += 1;
  if (!condition) throw new Error(message);
}

const facts = {
  productName: "Lip color",
  claims: ["verified color payoff"],
  dimensions: "10 ml; 12 × 24 × 85 mm"
};
const defaults = createDefaultTemuSuiteSlots();

expect(
  DEFAULT_TEMU_SUITE_TYPES.join(",") === "hero,core_selling_point,usage_scene,product_detail,comparison,dimensions",
  "Default types must be exact"
);
expect(defaults.length === 6, "Default suite must contain six positions");
expect(new Set(defaults.map((slot) => slot.slotInstanceId)).size === 6, "Position identity must be unique");
expect(defaults.every((slot, index) => slot.slotIndex === index + 1), "Positions must be ordered 1..6");

const replaced = replaceTemuSuiteSlot(defaults, "suite_slot_03", "core_selling_point", facts);
expect(replaced[2].slotType === "core_selling_point", "A position type must be replaceable");
expect(replaced[0] === defaults[0] && replaced[3] === defaults[3], "Replacement must preserve unrelated positions");
expect(
  replaced.filter((slot) => slot.slotType === "core_selling_point").length === 2,
  "Duplicate slot types must be allowed across distinct positions"
);

const legacy = normalizeTemuSuiteSlots({ selectedSlotIds: ["hero", "dimensions"] }, facts);
expect(legacy.map((slot) => slot.slotType).join(",") === "hero,dimensions", "Legacy slot ids must normalize in order");

const directed = normalizeTemuSuiteSlots({ suiteSlots: [
  { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "comparison", userDirection: "  同一模特、同一角度的使用前后对比  " }
] }, facts);
expect(directed[0].userDirection === "同一模特、同一角度的使用前后对比", "Per-slot user direction must be trimmed and preserved");

const groupedFacts = {
  productName: "Lip color",
  claims: [],
  dimensions: "",
  skuFacts: [
    { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { claims: ["Rose shine"], dimensions: "5 ml" } },
    { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { claims: ["Coral shine"], dimensions: "6 ml" } }
  ]
};
const groupedDefaults = normalizeTemuSuiteSlots({ suiteSlots: defaults }, groupedFacts);
expect(groupedDefaults.length === 6, "Default required slots accept reviewed facts that differ by SKU");

for (const [skuFacts, selectedSkus, expectedSkuId, label] of [
  [[groupedFacts.skuFacts[0]], [{ id: "03" }, { id: "04" }], "04", "missing"],
  [[groupedFacts.skuFacts[0], { ...groupedFacts.skuFacts[1], facts: { ...groupedFacts.skuFacts[1].facts, claims: [] } }], [{ id: "03" }, { id: "04" }], "04", "empty"],
  [[groupedFacts.skuFacts[0], { ...groupedFacts.skuFacts[0], skuId: "sku_03_duplicate" }, groupedFacts.skuFacts[1]], [{ id: "03" }, { id: "04" }], "03", "duplicate"],
  [[...groupedFacts.skuFacts, { skuId: "sku_05", skuCode: "05", facts: { claims: ["Unexpected"] } }], [{ id: "03" }, { id: "04" }], "05", "unexpected"],
  [[groupedFacts.skuFacts[0]], [{ id: "03" }, { id: "sku_03" }], "sku_03", "colliding"]
]) {
  let rejected = false;
  try {
    normalizeTemuSuiteSlots({ suiteSlots: defaults }, {
      ...groupedFacts,
      skus: selectedSkus,
      skuFacts
    });
  } catch (error) {
    rejected = error.code === "VALIDATION_ERROR"
      && error.details?.field === "claims"
      && error.details?.missingSkuIds?.includes(expectedSkuId);
  }
  expect(rejected, `Server preflight rejects ${label} grouped SKU facts`);
}

let oversizedDirection = false;
try {
  normalizeTemuSuiteSlots({ suiteSlots: [
    { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero", userDirection: "x".repeat(1001) }
  ] }, facts);
} catch (error) {
  oversizedDirection = error.code === "VALIDATION_ERROR";
}
expect(oversizedDirection, "Per-slot user direction must be capped at 1000 characters");

let missingDimensions = false;
try {
  normalizeTemuSuiteSlots({ suiteSlots: defaults }, { productName: "Lip color", claims: ["verified color payoff"] });
} catch (error) {
  missingDimensions = error.code === "VALIDATION_ERROR" && /dimensions/.test(error.message);
}
expect(missingDimensions, "Dimensions positions must require verified dimensions");

let duplicateInstances = false;
try {
  normalizeTemuSuiteSlots({ suiteSlots: [defaults[0], { ...defaults[1], slotInstanceId: defaults[0].slotInstanceId }] }, facts);
} catch (error) {
  duplicateInstances = error.code === "VALIDATION_ERROR";
}
expect(duplicateInstances, "Slot instance identities must remain unique");

console.log(JSON.stringify({ ok: true, cases }, null, 2));
